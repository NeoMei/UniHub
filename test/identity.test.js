import { mockExperience, startLogin } from '../test-support/experience.js';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { test } from 'node:test';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { readConfig } from '../src/config.js';

async function testDatabase(t) {
  const connectionString = process.env.UNIHUB_TEST_DATABASE_URL;
  assert.ok(connectionString, 'set UNIHUB_TEST_DATABASE_URL to a dedicated PostgreSQL test database');
  const control = new pg.Pool({ connectionString });
  const schema = `unihub_test_${randomBytes(8).toString('hex')}`;
  await control.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({ connectionString, options: `-c search_path=${schema}` });
  t.after(async () => {
    await pool.end();
    try { await control.query(`DROP SCHEMA ${schema} CASCADE`); }
    finally { await control.end(); }
  });
  return pool;
}

async function fixture(t, options = {}) {
  const pool = await testDatabase(t);
  const clientId = 'unihub-test';
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
  let attempt;
  let exchanges = 0;
  let issuer;
  let subject = 'logto-user';
  const experience = mockExperience((url) => { attempt = url; }, 'valid-code');
  const provider = createServer(async (request, response) => {
    if (await experience(request, response)) return;
    function send(status, value) {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(value));
    }

    if (request.url === '/oidc/.well-known/openid-configuration') {
      return send(200, {
        issuer, authorization_endpoint: `${issuer}/auth`, token_endpoint: `${issuer}/token`,
        end_session_endpoint: `${issuer}/session/end`, jwks_uri: `${issuer}/jwks`,
        id_token_signing_alg_values_supported: ['ES384'], code_challenge_methods_supported: ['S256'],
      });
    }
    if (request.url === '/oidc/jwks') {
      return send(200, { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'fixture', alg: 'ES384' }] });
    }
    if (request.url === '/oidc/token' && request.method === 'POST') {
      exchanges++;
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = new URLSearchParams(Buffer.concat(chunks).toString());
      const challenge = createHash('sha256').update(body.get('code_verifier') ?? '').digest('base64url');
      if (body.get('code') !== 'valid-code' || challenge !== attempt?.searchParams.get('code_challenge')) {
        return send(400, { error: 'invalid_grant' });
      }
      const now = Math.floor(Date.now() / 1000);
      const payload = {
        iss: issuer, aud: clientId, sub: subject, iat: now, exp: now + 600,
        nonce: attempt.searchParams.get('nonce'), name: '<成员>', email: 'same@example.test',
      };
      const header = { alg: 'ES384', kid: 'fixture' };
      const parts = [header, payload].map((item) => Buffer.from(JSON.stringify(item)).toString('base64url'));
      const unsigned = parts.join('.');
      const signature = sign('sha384', Buffer.from(unsigned), { key: privateKey, dsaEncoding: 'ieee-p1363' });
      return send(200, { token_type: 'Bearer', access_token: 'fixture-token', id_token: `${unsigned}.${signature.toString('base64url')}` });
    }
    return send(404, { error: 'not_found' });
  });
  await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => provider.close(resolve)));
  issuer = `http://127.0.0.1:${provider.address().port}/oidc`;
  const config = {
    origin: new URL('http://127.0.0.1:14000'), issuer: new URL(issuer), clientId,
    clientSecret: 'fixture-client-secret', sessionKey: randomBytes(32),
    pool, region: 'cn', currency: 'CNY', operatorSubjects: new Set(['operator']), ...options,
  };
  const app = await buildApp(config);
  t.after(() => app.close());
  return {
    app, issuer, config, pool,
    get exchangeCount() { return exchanges; },
    async login(user = 'logto-user', loginUrl = '/login') {
      subject = user;
      const result = await startLogin(app, loginUrl);
      assert.equal(attempt.pathname, '/oidc/auth');
      assert.equal(attempt.searchParams.get('code_challenge_method'), 'S256');
      assert.ok(attempt.searchParams.get('nonce'));
      const cookie = result.cookies[0];
      return { callback: result.headers.location, cookies: { [cookie.name]: cookie.value } };
    },
  };
}

async function signIn(context, subject) {
  const attempt = await context.login(subject);
  const result = await context.app.inject({ url: attempt.callback, cookies: attempt.cookies });
  assert.equal(result.headers.location, '/');
  const cookie = result.cookies[0];
  const cookies = { [cookie.name]: cookie.value };
  const state = await context.app.inject({ url: '/api/session', cookies });
  assert.equal(state.statusCode, 200);
  return { cookies, ...state.json() };
}

function change(app, session, method, url, payload) {
  return app.inject({ method, url, cookies: session.cookies, payload, headers: { 'x-csrf-token': session.csrf } });
}

test('门户用 OIDC 授权码建立会话，校验退出并清除会话', async (t) => {
  const { app, login, issuer } = await fixture(t);
  const homeBefore = await app.inject('/');
  assert.match(homeBefore.body, /登录归一（UniHub）/);
  assert.equal((await app.inject('/auth/callback?code=valid-code')).statusCode, 303);
  const attempt = await login();
  const callback = await app.inject({ url: attempt.callback, cookies: attempt.cookies });
  assert.equal(callback.statusCode, 303);
  assert.equal(callback.headers.location, '/');
  const cookie = callback.cookies[0];
  assert.equal(cookie.httpOnly, true);
  const cookies = { [cookie.name]: cookie.value };
  const home = await app.inject({ url: '/', cookies });
  assert.match(home.body, /&lt;成员&gt;/);
  const token = home.body.match(/name="csrf" value="([^"]+)"/)[1];
  assert.equal((await app.inject({ method: 'POST', url: '/logout', cookies })).statusCode, 403);
  const logout = await app.inject({
    method: 'POST', url: '/logout', cookies,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: new URLSearchParams({ csrf: token }).toString(),
  });
  assert.equal(logout.statusCode, 303);
  assert.equal(logout.headers.location, '/');
  assert.equal(logout.cookies[0].value, '');
  assert.equal((await app.inject({ url: '/api/session', cookies })).statusCode, 401);
});

test('回调的登录状态不匹配时不向认证服务兑换令牌', async (t) => {
  const context = await fixture(t);
  const attempt = await context.login();
  const result = await context.app.inject({ url: '/auth/callback?code=valid-code&state=wrong', cookies: attempt.cookies });
  assert.equal(result.statusCode, 303);
  assert.equal(result.headers.location, '/?login=failed');
  assert.equal((await context.app.inject({
    url: `${attempt.callback}&state=extra`, cookies: attempt.cookies,
  })).headers.location, '/?login=failed');
  assert.equal(context.exchangeCount, 0);
});

test('区域配置只接受 CN/CNY 或 US/USD，迁移可重复运行并拒绝重用其他区账库', async (t) => {
  const env = {
    UNIHUB_ORIGIN: 'http://127.0.0.1:14000', LOGTO_ISSUER: 'http://localhost:13001/oidc',
    LOGTO_CLIENT_ID: 'test', LOGTO_CLIENT_SECRET: 'fixture', UNIHUB_SESSION_KEY: randomBytes(32).toString('base64url'),
    DATABASE_URL: 'postgresql://localhost/unihub', UNIHUB_REGION: 'cn', UNIHUB_CURRENCY: 'CNY',
  };
  assert.equal(readConfig(env).deviceAppId, '909e1319-20f9-492c-a659-5d3d24bdcf9a');
  const privateId = randomUUID();
  assert.equal(readConfig({ ...env, UNIHUB_DEVICE_APP_ID: privateId.toUpperCase() }).deviceAppId, privateId);
  assert.throws(() => readConfig({ ...env, UNIHUB_DEVICE_APP_ID: 'SuperWagie' }), /UNIHUB_DEVICE_APP_ID/);
  assert.equal(readConfig(env).host, '127.0.0.1');
  assert.throws(() => readConfig({ ...env, UNIHUB_CURRENCY: 'USD' }), /region|currency/i);
  assert.throws(() => readConfig({ ...env, UNIHUB_REGION: undefined }), /region|currency/i);
  assert.equal(readConfig({ ...env, UNIHUB_REGION: 'us', UNIHUB_CURRENCY: 'USD' }).currency, 'USD');

  const context = await fixture(t);
  const second = await buildApp(context.config);
  t.after(() => second.close());
  assert.equal((await second.inject('/health')).statusCode, 200);
  const migrations = await readdir(new URL('../migrations/', import.meta.url));
  const applied = await context.pool.query('SELECT name FROM schema_migrations ORDER BY name');
  assert.deepEqual(applied.rows.map(row => row.name), migrations.filter(name => /^\d{3}_.+\.sql$/.test(name)).sort());
  await assert.rejects(buildApp({ ...context.config, region: 'us', currency: 'USD' }), /region|currency/i);
});

test('OIDC 同身份重登复用用户和个人账户，同邮箱的不同主体保持隔离', async (t) => {
  const context = await fixture(t);
  const first = await signIn(context, 'same-subject');
  const again = await signIn(context, 'same-subject');
  const other = await signIn(context, 'other-subject');
  assert.equal(first.user.id, again.user.id);
  assert.equal(first.activeAccountId, again.activeAccountId);
  assert.notEqual(other.user.id, first.user.id);
  assert.notEqual(other.activeAccountId, first.activeAccountId);
});

test('应用登记隔离运营权限，并用注册回调和客户端凭证完成一次性登录交接', async (t) => {
  const context = await fixture(t);
  const { app } = context;
  const operator = await signIn(context, 'operator');
  const member = await signIn(context, 'app-operator');
  const create = (name, redirectUri, session = operator) => change(app, session, 'POST', '/api/admin/apps', {
    name, redirectUris: [redirectUri],
  });
  const redirect = 'https://a.example.test/callback';
  assert.equal((await create('bad', 'http://a.example.test/callback')).statusCode, 400);
  assert.equal((await create('forbidden', redirect, member)).statusCode, 403);
  const [createdA, createdB] = await Promise.all([create('应用 A', redirect), create('应用 B', 'https://b.example.test/callback')]);
  assert.equal(createdA.statusCode, 201);
  assert.equal(createdB.statusCode, 201);
  const a = createdA.json();
  const b = createdB.json();
  assert.notEqual(a.app.id, b.app.id);
  assert.ok(a.clientSecret);
  assert.equal((await change(app, operator, 'PUT', `/api/admin/apps/${a.app.id}/operators/${member.user.id}`)).statusCode, 204);
  const allowed = await app.inject({ url: `/api/admin/apps/${a.app.id}`, cookies: member.cookies });
  assert.equal(allowed.statusCode, 200);
  assert.equal(allowed.json().app.id, a.app.id);
  assert.equal(allowed.json().clientSecret, undefined);
  assert.equal((await app.inject({ url: `/api/admin/apps/${b.app.id}`, cookies: member.cookies })).statusCode, 403);
  const settings = { name: '应用 A', redirectUris: [redirect], enabled: true };
  assert.equal((await change(app, member, 'PUT', `/api/admin/apps/${a.app.id}`, settings)).statusCode, 403);
  assert.equal((await change(app, operator, 'DELETE', `/api/admin/apps/${a.app.id}/operators/${member.user.id}`)).statusCode, 204);
  assert.equal((await app.inject({ url: `/api/admin/apps/${a.app.id}`, cookies: member.cookies })).statusCode, 403);

  const loginUrl = (uri) => `/login?${new URLSearchParams({ app_id: a.app.id, redirect_uri: uri, state: 'app-state' })}`;
  assert.equal((await app.inject(loginUrl(`${redirect}/elsewhere`))).statusCode, 400);
  const attempt = await context.login('app-operator', loginUrl(redirect));
  const callback = await app.inject({ url: attempt.callback, cookies: attempt.cookies });
  const result = new URL(callback.headers.location);
  assert.equal(result.origin + result.pathname, redirect);
  assert.equal(result.searchParams.get('state'), 'app-state');
  const code = result.searchParams.get('code');
  assert.ok(code);

  const exchange = (client, redirectUri = redirect, loginCode = code) => app.inject({
    method: 'POST', url: '/api/apps/login/exchange',
    headers: { authorization: `Basic ${Buffer.from(`${client.app.id}:${client.clientSecret}`).toString('base64')}` },
    payload: { code: loginCode, redirectUri },
  });
  assert.equal((await exchange({ ...a, clientSecret: 'wrong' })).statusCode, 401);
  assert.equal((await exchange(b)).statusCode, 400);
  assert.equal((await exchange(a, `${redirect}/elsewhere`)).statusCode, 400);
  await context.pool.query(`INSERT INTO agentwiki_login_bindings
    (app_id,issuer,local_id,display_name,subject)
    SELECT $1,issuer,'original-wiki-user','Original user',subject
    FROM oidc_identities WHERE user_id=$2`, [a.app.id, member.user.id]);
  const outcomes = await Promise.all([exchange(a), exchange(a)]);
  assert.deepEqual(outcomes.map(({ statusCode }) => statusCode).sort(), [200, 400]);
  const accepted = outcomes.find(({ statusCode }) => statusCode === 200);
  assert.deepEqual(accepted.json(), { userId: member.user.id, localUserId: 'original-wiki-user' });
  const bRedirect = 'https://b.example.test/callback';
  const separate = await app.inject({ url: '/login?' + new URLSearchParams({
    app_id: b.app.id, redirect_uri: bRedirect, state: 'other-app-state',
  }), cookies: member.cookies });
  const bCode = new URL(separate.headers.location).searchParams.get('code');
  assert.deepEqual((await exchange(b, bRedirect, bCode)).json(), { userId: member.user.id });
  assert.equal((await exchange(a)).statusCode, 400);

  const newHandoff = await app.inject({ url: loginUrl(redirect), cookies: member.cookies });
  assert.equal(newHandoff.statusCode, 303);
  const nextCode = new URL(newHandoff.headers.location).searchParams.get('code');
  assert.ok(nextCode);
  assert.equal((await change(app, operator, 'PUT', `/api/admin/apps/${a.app.id}`, {
    ...settings, redirectUris: ['https://a.example.test/new-callback'],
  })).statusCode, 200);
  assert.equal((await exchange(a, redirect, nextCode)).statusCode, 400);
  assert.equal((await change(app, operator, 'PUT', `/api/admin/apps/${a.app.id}`, settings)).statusCode, 200);
  assert.equal((await exchange(a, redirect, nextCode)).statusCode, 400);
  const finalHandoff = await app.inject({ url: loginUrl(redirect), cookies: member.cookies });
  const finalCode = new URL(finalHandoff.headers.location).searchParams.get('code');
  assert.ok(finalCode);
  assert.equal((await change(app, member, 'POST', '/logout', { csrf: member.csrf })).statusCode, 303);
  assert.equal((await exchange(a, redirect, finalCode)).statusCode, 400);
});

test('外部应用 handoff 严格校验登记回调并把三种业务上下文送到对应页面', async (t) => {
  const context = await fixture(t);
  const { app, pool } = context;
  const operator = await signIn(context, 'operator');
  const member = await signIn(context, 'handoff-member');
  const redirect = 'https://a.example.test/callback?tenant=one';
  const created = await change(app, operator, 'POST', '/api/admin/apps', {
    name: '交接应用', redirectUris: [redirect],
  });
  assert.equal(created.statusCode, 201);
  const registered = created.json().app;
  const handoffPath = ({ action = 'checkout', appId = registered.id, uri = redirect, ...context } = {}) => (
    `/handoff?${new URLSearchParams({
      app_id: appId, redirect_uri: uri, action, state: 'client-state-1',
      sku_id: 'sku-pro', tier_id: 'pro_monthly', ...context,
    })}`
  );

  for (const [action, pathname] of [
    ['checkout', '/console/store'],
    ['recharge', '/console/wallet'],
    ['issue_key', '/console/keys'],
  ]) {
    const response = await app.inject({ url: handoffPath({ action }), cookies: member.cookies });
    assert.equal(response.statusCode, 303);
    const target = new URL(response.headers.location, 'http://unihub.test');
    assert.equal(target.origin, 'http://unihub.test');
    assert.equal(target.pathname, pathname);
    assert.equal(target.searchParams.get('app_id'), registered.id);
    assert.equal(target.searchParams.get('redirect_uri'), redirect);
    assert.equal(target.searchParams.get('action'), action);
    assert.equal(target.searchParams.get('state'), 'client-state-1');
    assert.equal(target.searchParams.get('sku_id'), 'sku-pro');
    assert.equal(target.searchParams.get('tier_id'), 'pro_monthly');
    assert.equal(target.searchParams.has('code'), false);
  }

  const resolved = await app.inject(`${handoffPath()}`.replace('/handoff?', '/api/handoff?'));
  assert.equal(resolved.statusCode, 200);
  assert.deepEqual(resolved.json().handoff, {
    appId: registered.id,
    appName: '交接应用',
    action: 'checkout',
    redirectUri: redirect,
    state: 'client-state-1',
    skuId: 'sku-pro',
    tierId: 'pro_monthly',
    returnUrl: `${redirect}&state=client-state-1`,
  });

  for (const invalid of [
    handoffPath({ action: 'wallet' }),
    handoffPath({ uri: `${redirect}/elsewhere` }),
    handoffPath({ uri: 'https://evil.example.test/callback' }),
    handoffPath({ appId: randomUUID() }),
    `/handoff?${new URLSearchParams({ app_id: registered.id, redirect_uri: redirect, state: 'client-state-1' })}`,
    `/handoff?${new URLSearchParams({ app_id: registered.id, redirect_uri: redirect, action: 'checkout' })}`,
  ]) {
    const response = await app.inject({ url: invalid, cookies: member.cookies });
    assert.equal(response.statusCode, 400, invalid);
  }

  assert.equal((await change(app, operator, 'PUT', `/api/admin/apps/${registered.id}`, {
    name: '交接应用', redirectUris: [redirect], enabled: false,
  })).statusCode, 200);
  assert.equal((await app.inject({ url: handoffPath(), cookies: member.cookies })).statusCode, 400);
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM app_login_codes')).rows[0].count, 0);
});

test('企业撤权立即约束旧会话和付款账户，用户仍可切回个人', async (t) => {
  const context = await fixture(t);
  const { app } = context;
  const owner = await signIn(context, 'enterprise-owner');
  const member = await signIn(context, 'enterprise-member');
  const outsider = await signIn(context, 'enterprise-outsider');
  const company = await change(app, owner, 'POST', '/api/accounts/enterprises', { name: '星河企业' });
  assert.equal(company.statusCode, 201);
  const companyId = company.json().accountId;
  assert.equal((await app.inject({
    method: 'POST', url: '/api/session/account', cookies: owner.cookies, payload: { accountId: companyId },
  })).statusCode, 403);
  const memberUrl = `/api/accounts/${companyId}/members/${member.user.id}`;
  const update = (hasSeat) => change(app, owner, 'PUT', memberUrl, { role: 'member', canRecharge: false, canPurchase: true, hasSeat });
  assert.equal((await update(true)).statusCode, 204);
  assert.equal((await change(app, outsider, 'POST', '/api/session/account', { accountId: companyId })).statusCode, 403);
  assert.equal((await change(app, member, 'POST', '/api/session/account', { accountId: companyId })).statusCode, 200);
  const current = await app.inject({ url: '/api/session', cookies: member.cookies });
  assert.equal(current.json().activeAccountId, companyId);
  assert.match((await app.inject({ url: '/', cookies: member.cookies })).body, /星河企业/);

  const can = (action) => app.inject({ url: `/api/active-account/permissions/${action}`, cookies: member.cookies });
  assert.equal((await can('purchase')).statusCode, 200);
  assert.equal((await can('recharge')).statusCode, 403);
  assert.equal((await can('issue-key')).statusCode, 200);
  assert.equal((await update(false)).statusCode, 204);
  assert.equal((await can('issue-key')).statusCode, 403);
  assert.equal((await can('purchase')).statusCode, 403);
  assert.equal((await update(true)).statusCode, 204);
  assert.equal((await can('purchase')).statusCode, 200);
  assert.equal((await change(app, owner, 'DELETE', memberUrl)).statusCode, 204);
  assert.equal((await can('purchase')).statusCode, 403);
  assert.equal((await app.inject({ url: '/api/session', cookies: member.cookies })).json().activeAccount, null);
  assert.match((await app.inject({ url: '/', cookies: member.cookies })).body, /当前付款账户已不可用/);
  const personal = await app.inject({
    method: 'POST', url: '/api/session/account', cookies: member.cookies,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: new URLSearchParams({ accountId: member.activeAccountId, csrf: member.csrf }).toString(),
  });
  assert.equal(personal.statusCode, 303);
  assert.equal(personal.headers.location, '/');
  assert.equal((await can('purchase')).statusCode, 200);
});

function payerConfirmation(review) {
  assert.equal(review.statusCode, 200, review.body);
  return review.body.match(/name="payerConfirmation" value="([^"]+)"/)[1];
}

async function deviceFixture(t) {
  const appId = randomUUID();
  const { app, pool, login, config } = await fixture(t, { deviceAppId: appId });
  const otherApp = '909e1319-20f9-492c-a659-5d3d24bdcf9a';
  for (const id of [appId, otherApp]) {
    await pool.query(`INSERT INTO apps (id, name, client_secret_hash, redirect_uris)
      VALUES ($1, 'SuperWagie', $2, ARRAY['https://client.example.test/callback'])`, [id, randomBytes(32)]);
  }
  const session = await signIn({ app, login }, 'device-owner');
  const start = (intent = 'login', id = appId, headers = {}) => app.inject({
    method: 'POST', url: '/api/device/start', headers, payload: { appId: id, intent },
  });
  async function begin(intent) {
    const response = await start(intent);
    assert.equal(response.statusCode, 200, response.body);
    return response.json();
  }
  const poll = (device, id = appId) => app.inject({
    method: 'POST', url: '/api/device/token', payload: { appId: id, deviceCode: device.deviceCode },
  });
  const decide = (device, decision, extra = {}) => change(app, session, 'POST', new URL(device.verificationUrl).pathname,
    { userCode: device.userCode, accountId: session.activeAccountId, decision, ...extra });
  async function approve(device, accountId = session.activeAccountId) {
    const review = await decide(device, 'review', { accountId });
    return decide(device, 'approve', { accountId, payerConfirmation: payerConfirmation(review) });
  }
  const bearer = (accessToken, url = '/api/device/session', method = 'GET') =>
    app.inject({ method, url, headers: { authorization: 'Bearer ' + accessToken } });
  return { app, pool, config, login, session, appId, otherApp, start, begin, poll, decide, approve, bearer };
}

test('device login returns to consent, binds the payer and issues one bearer under parallel exchange', async t => {
  const { app, pool, appId, otherApp, session, begin, start, poll, decide, bearer } = await deviceFixture(t);
  assert.equal((await start('login', otherApp)).statusCode, 400);
  assert.equal((await start('invalid')).statusCode, 400);
  const device = await begin();
  assert.deepEqual(Object.keys(device).sort(), ['deviceCode', 'expiresIn', 'interval', 'userCode', 'verificationUrl']);
  assert.equal(device.expiresIn, 600);
  assert.equal(device.interval, 5);
  assert.match(device.userCode, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  const url = new URL(device.verificationUrl);
  assert.equal(url.origin, 'http://127.0.0.1:14000');
  assert.ok(!device.verificationUrl.includes(device.deviceCode) && !device.verificationUrl.includes(device.userCode));
  const entry = await app.inject(url.pathname);
  assert.equal(entry.headers.location, '/login?' + new URLSearchParams({ return_to: url.pathname }));
  const form = await app.inject(entry.headers.location);
  const signupUrl = '/register?' + new URLSearchParams({ return_to: url.pathname });
  assert.ok(form.body.includes('href="' + signupUrl + '"'));
  for (const bad of ['//other.test', url.pathname + '?next=https://other.test', url.pathname + '/..']) {
    assert.equal((await app.inject('/login?' + new URLSearchParams({ return_to: bad }))).statusCode, 400);
  }
  const codeForm = await app.inject({ url: url.pathname, cookies: session.cookies });
  assert.equal(codeForm.headers['referrer-policy'], 'strict-origin');
  assert.ok(codeForm.body.includes('href="' + signupUrl + '"'));
  assert.ok(!codeForm.body.includes('name="accountId"'));
  assert.ok(!codeForm.body.includes(device.userCode));
  assert.ok(!codeForm.body.includes(device.deviceCode));
  assert.deepEqual((await poll(device, otherApp)).json(), { error: 'expired_token' });
  assert.deepEqual((await poll(device)).json(), { error: 'authorization_pending' });
  const overpoll = await poll(device);
  assert.equal(overpoll.statusCode, 429);
  assert.deepEqual(overpoll.json(), { error: 'slow_down' });

  const review = await decide(device, 'review');
  assert.equal(review.statusCode, 200);
  assert.equal(review.headers['referrer-policy'], 'strict-origin');
  for (const text of ['&lt;成员&gt;', 'same@example.test', session.activeAccountId, '个人账户', 'SuperWagie',
    '钱包余额', '购买', device.userCode, '确认授权', '拒绝', 'href="' + signupUrl + '"']) assert.ok(review.body.includes(text), text);
  assert.ok(!review.body.includes(device.deviceCode));
  const enterprise = (await change(app, session, 'POST', '/api/accounts/enterprises', { name: 'Finance' })).json().accountId;
  const switchAccount = accountId => change(app, session, 'POST', '/api/session/account', { accountId });
  const authorizedApps = async () => (await app.inject({ url: '/api/me/authorized-apps', cookies: session.cookies })).json().authorizedApps;
  assert.deepEqual(await authorizedApps(), []);
  await switchAccount(enterprise);
  assert.equal((await decide(device, 'approve', { payerConfirmation: payerConfirmation(review) })).statusCode, 409);
  const enterpriseReview = await decide(device, 'review', { accountId: enterprise });
  assert.ok(enterpriseReview.body.includes('Finance'));
  assert.equal((await decide(device, 'approve', {
    accountId: enterprise, payerConfirmation: payerConfirmation(enterpriseReview),
  })).statusCode, 200);
  assert.deepEqual((await authorizedApps()).map(app => app.appId), [appId]);
  await switchAccount(session.activeAccountId);
  await pool.query('UPDATE device_authorizations SET next_poll_at = NULL');
  const exchanges = await Promise.all(Array.from({ length: 8 }, () => poll(device)));
  assert.deepEqual(exchanges.map(r => r.statusCode).sort(), [200, 400, 400, 400, 400, 400, 400, 400]);
  assert.ok(exchanges.filter(r => r.statusCode === 400).every(r => r.json().error === 'expired_token'));
  const { accessToken, expiresAt } = exchanges.find(r => r.statusCode === 200).json();
  assert.equal(new Date(expiresAt).toISOString(), expiresAt);
  assert.ok(Date.parse(expiresAt) > Date.now() && Date.parse(expiresAt) <= Date.now() + 8 * 3600000);
  const { rows: [stored] } = await pool.query('SELECT * FROM device_authorizations');
  assert.deepEqual(stored.device_code_hash, createHash('sha256').update(device.deviceCode).digest());
  assert.deepEqual(stored.access_token_hash, createHash('sha256').update(accessToken).digest());
  assert.equal(stored.app_id, appId);
  assert.deepEqual((await bearer(accessToken)).json(), {
    user: session.user, provider: { id: 'superwagie', name: 'SuperWagie' },
    accountId: enterprise, accountKind: 'enterprise', accountName: 'Finance', memberRole: 'owner',
    accessTier: 'paid', usageMode: 'paid', expiresAt,
  });
  assert.equal((await change(app, session, 'PUT', '/api/accounts/' + enterprise + '/members/' + session.user.id, {
    role: 'owner', canRecharge: true, canPurchase: true, hasSeat: true, accessTier: 'free',
  })).statusCode, 204);
  assert.deepEqual((await bearer(accessToken)).json(), {
    user: session.user, provider: { id: 'superwagie', name: 'SuperWagie' },
    accountId: enterprise, accountKind: 'enterprise', accountName: 'Finance', memberRole: 'owner',
    accessTier: 'free', usageMode: 'included', expiresAt,
  });
  const store = await bearer(accessToken, '/api/device/store');
  assert.equal(store.json().account.accessTier, 'free');
  assert.equal(store.statusCode, 200);
  assert.equal(store.json().account.id, enterprise);
  assert.equal(store.json().appId, appId);
  assert.equal((await app.inject({ url: '/api/device/session', cookies: session.cookies })).statusCode, 401);
  assert.equal((await bearer(device.deviceCode)).statusCode, 401);
  assert.equal((await bearer(accessToken, '/api/session')).statusCode, 401);
  await pool.query('DELETE FROM enterprise_members WHERE account_id = $1 AND user_id = $2', [enterprise, session.user.id]);
  assert.equal((await bearer(accessToken)).statusCode, 401);
  assert.equal((await bearer(accessToken, '/api/device/store')).statusCode, 401);
});

test('shared profile writes use the live device grant without revoking its session', async t => {
  const { app, begin, decide, poll, bearer, pool } = await deviceFixture(t);
  const device = await begin();
  const review = await decide(device, 'review');
  assert.match(review.body, /shareProfile/);
  assert.equal((await decide(device, 'approve', { payerConfirmation: payerConfirmation(review), shareProfile: 'true' })).statusCode, 200);
  const { accessToken } = (await poll(device)).json();
  const request = (method, path, payload) => app.inject({ method, url: '/api/device/profile' + path, payload, headers: { authorization: 'Bearer ' + accessToken } });
  const read = await request('GET', '');
  assert.equal(read.statusCode, 200, read.body);
  const write = await request('PATCH', '', { displayName: 'Shared profile' });
  assert.equal(write.statusCode, 200, write.body);
  assert.equal(write.json().displayName, 'Shared profile');
  assert.equal((await bearer(accessToken)).statusCode, 200);
  const { rows: [grant] } = await pool.query('SELECT user_id,app_id FROM device_profile_grants');
  assert.ok(grant);
  const olderToken = accessToken;
  const declined = await begin();
  const declinedReview = await decide(declined, 'review');
  await decide(declined, 'approve', { payerConfirmation: payerConfirmation(declinedReview) });
  const declinedToken = (await poll(declined)).json().accessToken;
  const refused = await app.inject({ method: 'PATCH', url: '/api/device/profile', payload: { displayName: 'Must not write' }, headers: { authorization: 'Bearer ' + declinedToken } });
  assert.equal(refused.statusCode, 403);
  assert.equal(refused.json().error, 'profile_sharing_required');
  const oldRead = await app.inject({ url: '/api/device/profile', headers: { authorization: 'Bearer ' + accessToken } });
  assert.equal(oldRead.statusCode, 200);
  const stillAllowed = await app.inject({ method: 'PATCH', url: '/api/device/profile', payload: { displayName: 'Original device still allowed' }, headers: { authorization: 'Bearer ' + accessToken } });
  assert.equal(stillAllowed.statusCode, 200, stillAllowed.body);
});

test('fresh portal session selects an eligible enterprise on the device form and receives its catalog', async t => {
  const { app, pool, config, login, appId, session: member, begin, poll, bearer } = await deviceFixture(t);
  const owner = await signIn({ app, login }, 'enterprise-owner');
  const enterprise = (await change(app, owner, 'POST', '/api/accounts/enterprises', { name: 'Design & Finance' })).json().accountId;
  const membership = '/api/accounts/' + enterprise + '/members/' + member.user.id;
  assert.equal((await change(app, owner, 'PUT', membership, {
    role: 'member', canRecharge: false, canPurchase: false, hasSeat: false,
  })).statusCode, 204);
  const session = await signIn({ app, login }, 'device-owner');
  assert.equal(session.activeAccountId, member.activeAccountId);
  for (const kind of ['personal', 'enterprise']) {
    await pool.query(`INSERT INTO commerce_versions
      (id, version_code, app_id, account_kind, region, currency, effective_at, cards_snapshot, published_by)
      VALUES ($1, $2, $3, $2, 'cn', 'CNY', now(), $4, $5)`,
    [randomUUID(), kind, appId, JSON.stringify([{ tierId: kind + '-plan' }]), owner.user.id]);
  }

  const device = await begin();
  const path = new URL(device.verificationUrl).pathname;
  const form = await app.inject({ url: path, cookies: session.cookies });
  assert.equal(form.headers['referrer-policy'], 'strict-origin');
  assert.match(form.body, /<select id="payer" name="accountId" required>/);
  assert.ok(form.body.includes('<option value="' + session.activeAccountId + '" selected>个人账户</option>'));
  assert.ok(form.body.includes('<option value="' + enterprise + '">企业 · Design &amp; Finance</option>'));
  assert.ok(!form.body.includes(owner.activeAccountId));

  const hiddenFields = page => Object.fromEntries(Array.from(
    page.body.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g), m => [m[1], m[2]]));
  const submit = fields => app.inject({ method: 'POST', url: path, cookies: session.cookies,
    headers: { origin: config.origin.origin, 'content-type': 'application/x-www-form-urlencoded' },
    payload: new URLSearchParams(fields).toString() });
  const select = { ...hiddenFields(form), decision: 'review', userCode: device.userCode, accountId: enterprise };
  assert.equal((await submit({ ...select, accountId: owner.activeAccountId })).statusCode, 403);
  const retry = await submit({ ...select, userCode: 'wrong' });
  assert.equal(retry.statusCode, 422);
  assert.ok(retry.body.includes('<option value="' + enterprise + '" selected>'));
  const review = await submit(select);
  assert.equal(review.statusCode, 200);
  assert.equal(review.headers['referrer-policy'], 'strict-origin');
  assert.ok(review.body.includes('<dt>付款账户</dt><dd>企业 · Design &amp; Finance<br><small>' + enterprise + '</small>'));
  const confirmation = { ...hiddenFields(review), decision: 'approve' };
  assert.equal(confirmation.accountId, enterprise);
  assert.equal((await submit({ ...confirmation, csrf: '' })).statusCode, 403);
  assert.equal((await submit({ ...confirmation, accountId: session.activeAccountId })).statusCode, 409);
  assert.equal((await submit({ ...confirmation, accountId: owner.activeAccountId })).statusCode, 403);
  assert.equal((await submit({ ...confirmation, payerConfirmation: '' })).statusCode, 409);
  assert.equal((await pool.query('SELECT state FROM device_authorizations')).rows[0].state, 'pending');
  const approved = await submit(confirmation);
  assert.equal(approved.statusCode, 200);
  const { accessToken } = (await poll(device)).json();
  assert.equal((await bearer(accessToken)).json().accountId, enterprise);
  const store = (await bearer(accessToken, '/api/device/store')).json();
  assert.equal(store.account.id, enterprise);
  assert.deepEqual(store.catalog.cards, [{ tierId: 'enterprise-plan' }]);
  assert.equal((await app.inject({ url: '/api/session', cookies: session.cookies })).json().activeAccountId, member.activeAccountId);
});

test('device approval racing a committed membership removal or portal payer switch requires another review', async t => {
  const { app, pool, session, begin, decide } = await deviceFixture(t);
  const enterprise = (await change(app, session, 'POST', '/api/accounts/enterprises', { name: 'Finance' })).json().accountId;
  for (const changeInFlight of ['switch', 'remove']) {
    const device = await begin();
    const review = await decide(device, 'review', { accountId: enterprise });
    const confirmation = { accountId: enterprise, payerConfirmation: payerConfirmation(review) };
    const writer = await pool.connect();
    let approval;
    try {
      await writer.query('BEGIN');
      if (changeInFlight === 'switch') {
        await writer.query('UPDATE portal_sessions SET active_account_id = $1', [enterprise]);
      } else {
        // The member-management route serializes membership edits on the account.
        await writer.query('SELECT id FROM accounts WHERE id = $1 FOR UPDATE', [enterprise]);
        await writer.query('DELETE FROM enterprise_members WHERE account_id = $1 AND user_id = $2', [enterprise, session.user.id]);
      }
      approval = decide(device, 'approve', confirmation);
      // Commit only once the approving connection actually waits on the uncommitted change.
      const deadline = Date.now() + 5000;
      while (true) {
        const { rows: [wait] } = await writer.query(`SELECT EXISTS (
          SELECT 1 FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))) AS blocked`);
        if (wait.blocked) break;
        assert.ok(Date.now() < deadline, 'approval did not wait on the payer change');
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      await writer.query('COMMIT');
    } catch (error) {
      await writer.query('ROLLBACK');
      throw error;
    } finally {
      writer.release();
    }
    assert.equal((await approval).statusCode, 409);
    assert.equal((await pool.query('SELECT state FROM device_authorizations WHERE id = $1',
      [new URL(device.verificationUrl).pathname.split('/').pop()])).rows[0].state, 'pending');
  }
});

test('device consent requires the browser session, CSRF and matching user code and enforces bounded starts', async t => {
  const { app, pool, appId, session, begin, start, poll, decide } = await deviceFixture(t);
  const device = await begin();
  const url = new URL(device.verificationUrl).pathname;
  const payload = { decision: 'approve', accountId: session.activeAccountId, userCode: device.userCode };
  assert.equal((await app.inject({ method: 'POST', url, payload })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url, cookies: session.cookies, payload })).statusCode, 403);
  assert.equal((await app.inject({ method: 'POST', url, cookies: session.cookies, payload: { ...payload, csrf: session.csrf },
    headers: { origin: 'https://other.example.test' } })).statusCode, 403);
  const wrong = await Promise.all(Array.from({ length: 5 }, () => decide(device, 'approve', { userCode: 'wrong' })));
  assert.deepEqual(wrong.map(r => r.statusCode).sort(), [422, 422, 422, 422, 429]);
  assert.equal((await decide(device, 'approve')).statusCode, 410);
  assert.deepEqual((await poll(device)).json(), { error: 'access_denied' });

  const declined = await begin();
  assert.equal((await decide(declined, 'deny')).statusCode, 200);
  assert.deepEqual((await poll(declined)).json(), { error: 'access_denied' });
  const expired = await begin();
  await pool.query("UPDATE device_authorizations SET expires_at = now() WHERE state = 'pending'");
  assert.equal((await decide(expired, 'approve')).statusCode, 410);
  assert.deepEqual((await poll(expired)).json(), { error: 'expired_token' });

  await pool.query('UPDATE apps SET enabled = false WHERE id = $1', [appId]);
  assert.deepEqual((await start()).json(), { error: 'invalid_app' });
  await pool.query('UPDATE apps SET enabled = true WHERE id = $1', [appId]);
  const starts = await Promise.all(Array.from({ length: 35 }, (_, i) => start('login', appId, {
    'x-forwarded-for': '192.0.2.' + i, forwarded: 'for=192.0.2.' + i,
  })));
  assert.equal(starts.filter(r => r.statusCode === 200).length, 28);
  assert.equal(starts.filter(r => r.statusCode === 429).length, 7);
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM device_authorizations')).rows[0].count, 30);
});

test('device logout, app revocation, disabling the app and portal logout protect existing and unexchanged grants', async t => {
  const { app, pool, appId, session, begin, poll, approve, bearer } = await deviceFixture(t);
  async function approved() {
    const device = await begin();
    assert.equal((await approve(device)).statusCode, 200);
    return device;
  }
  async function issued() {
    const response = await poll(await approved());
    assert.equal(response.statusCode, 200, response.body);
    return response.json().accessToken;
  }
  const first = await issued();
  const second = await issued();
  assert.equal((await bearer(first, '/api/device/logout', 'POST')).statusCode, 204);
  assert.equal((await bearer(first)).statusCode, 401);
  assert.equal((await bearer(second)).statusCode, 200);
  await change(app, session, 'DELETE', '/api/me/authorized-apps/' + appId);
  assert.equal((await bearer(second)).statusCode, 401);
  const third = await issued();
  const signOutWhileDisabled = await issued();
  assert.equal((await bearer(second)).statusCode, 401);
  const unexchanged = await approved();
  await pool.query('UPDATE apps SET enabled = false WHERE id = $1', [appId]);
  assert.equal((await bearer(third)).statusCode, 401);
  assert.equal((await bearer(signOutWhileDisabled, '/api/device/logout', 'POST')).statusCode, 204);
  assert.equal((await poll(unexchanged)).json().error, 'access_denied');
  await pool.query('UPDATE apps SET enabled = true WHERE id = $1', [appId]);
  assert.equal((await bearer(signOutWhileDisabled)).statusCode, 401);
  await change(app, session, 'POST', '/logout', { csrf: session.csrf });
  assert.equal((await bearer(third)).statusCode, 401);
  assert.equal((await poll(unexchanged)).json().error, 'access_denied');
});

test('queued device checkout revalidates a revoked bearer before debiting', async t => {
  const { app, pool, session, appId, begin, approve, poll, bearer } = await deviceFixture(t);
  const device = await begin();
  await approve(device);
  const token = (await poll(device)).json().accessToken;
  const versionId = randomUUID();
  await pool.query(`INSERT INTO commerce_versions (id, version_code, app_id, account_kind, region, currency,
    effective_at, cards_snapshot, published_by) VALUES ($1, 'queue', $2, 'personal', 'cn', 'CNY', now(), $3, $4)`,
  [versionId, appId, JSON.stringify([{ tierId: 'plan', tierRank: 10, productType: 'membership',
    rule: { priceMinor: 100, billingCycle: 'monthly' } }]), session.user.id]);
  await pool.query('UPDATE wallet_accounts SET available_minor = 1000 WHERE account_id = $1', [session.activeAccountId]);
  const writer = await pool.connect();
  let checkout;
  try {
    await writer.query('BEGIN');
    await writer.query('SELECT id FROM accounts WHERE id = $1 FOR UPDATE', [session.activeAccountId]);
    checkout = app.inject({ method: 'POST', url: '/api/device/checkout', headers: { authorization: 'Bearer ' + token },
      payload: { versionId, tierId: 'plan', idempotencyKey: randomUUID() } });
    const deadline = Date.now() + 5000;
    while (true) {
      const { rows: [wait] } = await writer.query(`SELECT EXISTS (
        SELECT 1 FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))) AS blocked`);
      if (wait.blocked) break;
      assert.ok(Date.now() < deadline, 'checkout did not wait for the payer lock');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal((await bearer(token, '/api/device/logout', 'POST')).statusCode, 204);
  } finally {
    await writer.query('ROLLBACK');
    writer.release();
  }
  assert.equal((await checkout).statusCode, 401);
  assert.equal((await pool.query('SELECT available_minor FROM wallet_accounts WHERE account_id = $1', [session.activeAccountId])).rows[0].available_minor, '1000');
  assert.equal((await pool.query('SELECT id FROM commerce_orders')).rowCount, 0);
});

test('device grants honor a new deployment pin, portal expiry and membership loss before exchange', async t => {
  const { app, pool, config, otherApp, session, begin, poll, decide, approve, bearer } = await deviceFixture(t);
  const enterprise = (await change(app, session, 'POST', '/api/accounts/enterprises', { name: 'Enterprise' })).json().accountId;
  await change(app, session, 'POST', '/api/session/account', { accountId: enterprise });
  const device = await begin();
  const pending = await begin();
  const unapproved = await begin();
  for (const d of [device, pending]) assert.equal((await approve(d, enterprise)).statusCode, 200);
  await pool.query("UPDATE portal_sessions SET expires_at = statement_timestamp() + interval '5 minutes'");
  const issued = (await poll(device)).json();
  const { rows: [portal] } = await pool.query('SELECT expires_at FROM portal_sessions');
  assert.equal(issued.expiresAt, portal.expires_at.toISOString());
  const repinned = await buildApp({ ...config, deviceAppId: otherApp });
  t.after(() => repinned.close());
  assert.equal((await repinned.inject(new URL(unapproved.verificationUrl).pathname)).statusCode, 410);
  assert.equal((await repinned.inject({ method: 'POST', url: '/api/device/token',
    payload: { appId: otherApp, deviceCode: pending.deviceCode } })).json().error, 'expired_token');
  assert.equal((await repinned.inject({ url: '/api/device/session',
    headers: { authorization: 'Bearer ' + issued.accessToken } })).statusCode, 401);
  assert.equal((await bearer(issued.accessToken)).statusCode, 200);
  const reviewed = await decide(unapproved, 'review', { accountId: enterprise });
  await pool.query('DELETE FROM enterprise_members WHERE account_id = $1', [enterprise]);
  assert.equal((await decide(unapproved, 'approve', {
    accountId: enterprise, payerConfirmation: payerConfirmation(reviewed),
  })).statusCode, 403);
  assert.deepEqual((await poll(pending)).json(), { error: 'access_denied' });
  await change(app, session, 'POST', '/api/session/account', { accountId: session.activeAccountId });
  const personal = await begin();
  await approve(personal);
  const token = (await poll(personal)).json().accessToken;
  assert.equal((await bearer(token)).statusCode, 200);
  await pool.query('UPDATE portal_sessions SET expires_at = statement_timestamp()');
  assert.equal((await bearer(token)).statusCode, 401);
});

test('device admission counts unresolved live challenges and releases capacity on denial or issuance', async t => {
  const { pool, appId, start, begin, decide, approve, poll, bearer } = await deviceFixture(t);
  const approved = await begin();
  await approve(approved);
  // Keep one approved challenge at the limit to verify that awaiting exchange occupies a slot.
  await pool.query(`
    INSERT INTO device_authorizations
      (id, app_id, intent, device_code_hash, user_code_hash, source_hash, expires_at)
    SELECT gen_random_uuid(), $1, 'login', sha256(convert_to(n::text, 'UTF8')), $2, $2, now() + interval '10 minutes'
    FROM generate_series(1, 9998) n`, [appId, randomBytes(32)]);
  const last = await begin();
  assert.equal((await start()).statusCode, 429);
  const issued = await poll(approved);
  assert.equal(issued.statusCode, 200);
  await begin();
  assert.equal((await start()).statusCode, 429);
  await decide(last, 'deny');
  await begin();
  assert.equal((await start()).statusCode, 429);
  assert.equal((await bearer(issued.json().accessToken)).statusCode, 200);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM device_authorizations')).rows[0].n, 10002);
});

test('device session represents missing profile fields as strings, including legacy null values', async t => {
  const { pool, session, begin, approve, poll, bearer } = await deviceFixture(t);
  const device = await begin();
  await approve(device);
  const { accessToken } = (await poll(device)).json();
  // Exercise a nullable legacy profile in this test's private schema.
  await pool.query('ALTER TABLE users ALTER COLUMN name DROP NOT NULL, ALTER COLUMN email DROP NOT NULL');
  for (const value of ['', null]) {
    await pool.query('UPDATE users SET name = $2, email = $2 WHERE id = $1', [session.user.id, value]);
    const response = await bearer(accessToken);
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json().user, { id: session.user.id, name: '', email: '', phone: '' });
  }
});

test('平台企业管理以指定用户开户，跨企业查询与改名独立于付款账户和成员授权', async t => {
  const context = await fixture(t);
  const { app } = context;
  const operator = await signIn(context, 'operator');
  const owner = await signIn(context, 'company-owner');
  const admin = await signIn(context, 'company-admin');
  const member = await signIn(context, 'company-member');
  const path = '/api/admin/enterprises';
  const get = url => app.inject({ url, cookies: operator.cookies });
  const create = payload => change(app, operator, 'POST', path, payload);
  const payer = (await change(app, operator, 'POST', '/api/accounts/enterprises', { name: '当前付款企业' })).json().accountId;
  assert.equal((await change(app, operator, 'POST', '/api/session/account', { accountId: payer })).statusCode, 200);

  assert.equal((await app.inject({ method: 'POST', url: path, cookies: operator.cookies,
    payload: { name: '测试', ownerId: owner.user.id } })).statusCode, 403);
  for (const name of ['', '   ', 'a'.repeat(161), 'x\0y', 7]) {
    assert.equal((await create({ name, ownerId: owner.user.id })).json().error, 'invalid_name');
  }
  for (const ownerId of [undefined, 'missing', randomUUID()]) {
    const res = await create({ name: '不可创建', ownerId });
    assert.ok([400, 404].includes(res.statusCode));
  }
  assert.deepEqual((await get(path + '?q=不可创建')).json().enterprises, []);
  const created = await create({ name: ' 星河_研发% ', ownerId: owner.user.id });
  assert.equal(created.statusCode, 201, created.body);
  const id = created.json().accountId;
  const detail = path + '/' + id;
  assert.deepEqual((await get(path + '?q=%25')).json(), {
    enterprises: [{ id, name: '星河_研发%', owner: owner.user, memberCount: 1 }], hasNext: false,
  });
  assert.deepEqual((await get(detail)).json().members, [{ ...owner.user, role: 'owner', accessTier: 'paid' }]);
  for (const url of [path, detail, '/api/admin/operations/users?q=' + owner.user.id]) {
    assert.equal((await get(url)).headers['cache-control'], 'private, no-store');
  }
  assert.equal((await get('/api/accounts/' + id + '/members')).statusCode, 403);

  for (const [session, role] of [[admin, 'admin'], [member, 'member']]) {
    const res = await change(app, owner, 'PUT', '/api/accounts/' + id + '/members/' + session.user.id,
      { role, canPurchase: false, canRecharge: false, hasSeat: false });
    assert.equal(res.statusCode, 204);
  }
  for (const [method, url, payload] of [['GET', path], ['GET', detail], ['POST', path, { name: '禁止', ownerId: admin.user.id }],
    ['PATCH', detail, { name: '禁止' }]]) {
    assert.equal((await app.inject({ method, url, payload })).statusCode, 401);
    assert.equal((await change(app, owner, method, url, payload)).statusCode, 403);
  }
  const scoped = (await change(app, operator, 'POST', '/api/admin/apps', {
    name: '授权测试', redirectUris: ['https://app.example.test/cb'],
  })).json().app;
  assert.equal((await change(app, operator, 'PUT', '/api/admin/apps/' + scoped.id + '/operators/' + member.user.id)).statusCode, 204);
  assert.equal((await change(app, member, 'GET', detail)).statusCode, 403);
  assert.equal((await change(app, member, 'PATCH', detail, { name: '禁止' })).statusCode, 403);
  assert.equal((await app.inject({ method: 'PATCH', url: detail, cookies: operator.cookies, payload: { name: '禁止' } })).statusCode, 403);
  const rename = (accountId, name) => change(app, operator, 'PATCH', path + '/' + accountId, { name });
  assert.equal((await rename(id, '  ')).statusCode, 400);
  assert.equal((await rename(id, ' 星河上海 ')).statusCode, 204);
  for (const other of [randomUUID(), owner.activeAccountId]) {
    assert.equal((await get(path + '/' + other)).statusCode, 404);
    assert.equal((await rename(other, '禁止改名')).statusCode, 404);
  }
  for (const url of [path + '?page=0', path + '?q=%00', detail + '?page=no', path + '/bad-id']) {
    assert.equal((await get(url)).statusCode, 400);
  }
  const data = (await get(detail)).json();
  assert.deepEqual(data.enterprise, { id, name: '星河上海', owner: owner.user, memberCount: 3 });
  assert.deepEqual(data.members.map(m => m.role).sort(), ['admin', 'member', 'owner']);
  const byId = (await get(path + '?q=' + id.toUpperCase())).json().enterprises;
  assert.deepEqual(byId, [data.enterprise]);
  assert.deepEqual((await get(path + '?q=星河_研发')).json().enterprises, []);
  assert.equal((await get(path + '?q=SAME%40EXAMPLE.TEST')).json().enterprises.length, 2);
  assert.equal((await get(path + '?q=' + owner.activeAccountId)).json().enterprises.length, 0);
  const operatorContext = (await get('/api/session')).json();
  assert.equal(operatorContext.activeAccountId, payer);
  assert.ok(!operatorContext.accounts.some(a => a.id === id));
  const ownerContext = (await app.inject({ url: '/api/session', cookies: owner.cookies })).json();
  assert.equal(ownerContext.activeAccountId, owner.activeAccountId);
  assert.deepEqual(ownerContext.accounts.find(a => a.id === id), { id, name: '星河上海', kind: 'enterprise',
    role: 'owner', accessTier: 'paid', canPurchase: true, canRecharge: true, canIssueKey: false });

  const self = await create({ name: '主动选择自己', ownerId: operator.user.id });
  assert.equal(self.statusCode, 201);
  const selfDetail = (await get(path + '/' + self.json().accountId)).json();
  assert.deepEqual(selfDetail.members, [{ ...operator.user, role: 'owner', accessTier: 'paid' }]);
  assert.equal((await get('/api/session')).json().activeAccountId, payer);
});

test('企业分组隔离成员归属、保留企业权限并随成员离开清理', async t => {
  const context = await fixture(t);
  const { app, pool } = context;
  const owner = await signIn(context, 'owner');
  const admin = await signIn(context, 'admin');
  const member = await signIn(context, 'member');
  const platform = await signIn(context, 'operator');
  const enterprise = async (who, name) => (await change(app, who, 'POST', '/api/accounts/enterprises', { name })).json().accountId;
  const first = await enterprise(owner, '第一家企业');
  const second = await enterprise(platform, '第二家企业');
  const base = '/api/accounts/' + first;
  const groups = base + '/groups';
  const operations = '/api/admin/enterprises/' + first + '/groups';
  const read = (actor, path) => app.inject({ url: path, cookies: actor.cookies });
  async function addEnterpriseMember(actor, role) {
    const result = await change(app, owner, 'PUT', base + '/members/' + actor.user.id,
      { role, canRecharge: false, canPurchase: false, hasSeat: false });
    assert.equal(result.statusCode, 204, result.body);
  }
  await addEnterpriseMember(admin, 'admin');
  await addEnterpriseMember(member, 'member');
  await change(app, member, 'POST', '/api/session/account', { accountId: first });
  const before = (await read(member, '/api/session')).json();
  const make = (actor, name, path = groups, parentId) => change(app, actor, 'POST', path, { name, parentId });
  assert.equal((await read(admin, groups)).json().groups.length, 0);
  assert.equal((await app.inject(groups)).statusCode, 401);
  assert.equal((await read(platform, groups)).statusCode, 403);
  assert.equal((await read(admin, operations)).statusCode, 403);
  assert.equal((await make(member, '甲部')).statusCode, 403);
  assert.equal((await app.inject({ method: 'POST', url: groups, cookies: owner.cookies, payload: { name: '甲' } })).statusCode, 403);
  assert.equal((await make(owner, '   ')).statusCode, 400);
  assert.equal((await make(owner, '新组', groups, 'invalid-parent')).statusCode, 400);
  assert.equal((await make(owner, '个人', '/api/accounts/' + owner.activeAccountId + '/groups')).statusCode, 403);
  assert.equal((await make(platform, '个人', '/api/admin/enterprises/' + owner.activeAccountId + '/groups')).statusCode, 404);
  const department = await make(admin, '研发');
  const team = await make(platform, 'Docs', operations);
  assert.equal(department.statusCode, 201);
  assert.equal(team.statusCode, 201);
  const deptId = department.json().id, teamId = team.json().id;
  assert.equal((await make(owner, ' docs ')).statusCode, 409);
  const secondPath = '/api/accounts/' + second + '/groups';
  const other = await make(platform, 'Docs', secondPath);
  assert.equal(other.statusCode, 201);
  const assign = (actor, groupId, userId, method = 'PUT') => change(app, actor, method, groups + '/' + groupId + '/members/' + userId);
  assert.equal((await assign(owner, other.json().id, member.user.id)).statusCode, 404);
  assert.equal((await assign(owner, deptId, platform.user.id)).statusCode, 404);
  for (const id of [deptId, teamId, teamId]) assert.equal((await assign(admin, id, member.user.id)).statusCode, 204);
  assert.deepEqual((await read(admin, groups)).json().groups.map(g => g.memberIds), [[member.user.id], [member.user.id]]);
  assert.deepEqual((await read(member, groups)).json(), { canManage: false, groups: [team.json(), department.json()].map(g => ({ ...g, joined: true })) });
  assert.deepEqual((await read(member, '/api/session')).json(), before);
  assert.equal((await assign(member, deptId, member.user.id, 'DELETE')).statusCode, 403);
  assert.equal((await assign(owner, deptId, member.user.id, 'DELETE')).statusCode, 204);
  assert.equal((await read(member, groups)).json().groups.length, 1);
  assert.equal((await change(app, platform, 'PUT', operations + '/' + teamId, { name: '文档组' })).statusCode, 204);
  assert.equal((await read(member, groups)).json().groups[0].name, '文档组');
  assert.equal((await change(app, owner, 'DELETE', groups + '/' + teamId)).statusCode, 204);
  assert.deepEqual((await read(member, groups)).json().groups, []);
  assert.equal((await assign(owner, deptId, member.user.id)).statusCode, 204);
  assert.equal((await change(app, owner, 'DELETE', base + '/members/' + member.user.id)).statusCode, 204);
  assert.equal((await read(member, groups)).statusCode, 403);
  assert.deepEqual((await read(admin, groups)).json().groups[0].memberIds, []);

  const chain = [deptId];
  const depth = 32;
  for (let level = 1; level < depth; level++) {
    const child = await make(owner, '自定义组名', groups, chain.at(-1));
    assert.equal(child.statusCode, 201);
    chain.push(child.json().id);
  }
  assert.equal((await make(owner, '自定义组名', groups, chain[0])).statusCode, 409);
  assert.equal((await make(owner, '跨企业上级', groups, other.json().id)).statusCode, 404);
  const move = (id, parentId, name = '移动后的组名') => change(app, owner, 'PUT', groups + '/' + id, { name, parentId });
  assert.equal((await move(chain[0], chain.at(-1))).statusCode, 409);
  assert.equal((await move(chain[0], chain[0])).statusCode, 409);
  assert.equal((await move(chain[1], other.json().id)).statusCode, 404);
  assert.equal((await change(app, owner, 'DELETE', groups + '/' + chain[0])).statusCode, 409);
  await addEnterpriseMember(member, 'member');
  assert.equal((await assign(owner, chain.at(-1), member.user.id)).statusCode, 204);
  const visible = (await read(member, groups)).json().groups;
  assert.equal(visible.length, depth);
  assert.deepEqual(visible.filter(g => g.joined).map(g => g.id), [chain.at(-1)]);
  assert.ok(visible.every(g => !Object.hasOwn(g, 'memberIds')));
  assert.equal((await move(chain[1], null)).statusCode, 204);
  assert.equal((await read(member, groups)).json().groups.length, depth - 1);
  const concurrent = await Promise.all([make(owner, ' 项目交付 ', groups, chain[0]), make(admin, '项目交付', groups, chain[0])]);
  assert.deepEqual(concurrent.map(r => r.statusCode).sort(), [201, 409]);
  const independent = await make(admin, '项目交付', groups, chain[1]);
  assert.equal(independent.statusCode, 201);
  assert.equal((await move(independent.json().id, chain[0], '项目交付')).json().error, 'group_name_taken');
  const otherChild = (await make(owner, '业务组', groups, chain[0])).json();
  assert.equal((await move(otherChild.id, chain[0], '项目交付')).json().error, 'group_name_taken');
  const afterConflict = (await read(owner, groups)).json().groups;
  assert.equal(afterConflict.find(g => g.id === independent.json().id).parentId, chain[1]);
  assert.equal(afterConflict.find(g => g.id === otherChild.id).name, '业务组');
  const siblings = await Promise.all([make(owner, '临时项目'), make(owner, '内部支持')]);
  const [left, right] = siblings.map(r => r.json().id);
  const moves = await Promise.all([move(left, right), move(right, left)]);
  assert.deepEqual(moves.map(r => r.statusCode).sort(), [204, 409]);

  const writer = await pool.connect();
  try {
    await writer.query('BEGIN');
    await writer.query('SELECT id FROM accounts WHERE id=$1 FOR UPDATE', [first]);
    await writer.query("UPDATE enterprise_members SET role='member' WHERE account_id=$1 AND user_id=$2", [first, admin.user.id]);
    const queued = make(admin, '排队中的分组');
    await writer.query('COMMIT');
    assert.equal((await queued).statusCode, 403);
  } finally { await writer.query('ROLLBACK'); writer.release(); }
});

test('device session exposes memberRole and device enterprise groups enforces role-scoped directory access', async t => {
  const { app, pool, login, session: owner, begin, approve, poll, bearer } = await deviceFixture(t);
  const admin = await login('admin');
  const member = await login('member');
  const enterprise = (await change(app, owner, 'POST', '/api/accounts/enterprises', { name: '灵犀科技' })).json().accountId;
  const otherEnterprise = (await change(app, owner, 'POST', '/api/accounts/enterprises', { name: '兄弟公司' })).json().accountId;

  const setRole = (actor, role) => change(app, owner, 'PUT', '/api/accounts/' + enterprise + '/members/' + actor.user.id,
    { role, canRecharge: false, canPurchase: false, hasSeat: false });
  assert.equal((await setRole(admin, 'admin')).statusCode, 204);
  assert.equal((await setRole(member, 'member')).statusCode, 204);

  const groupsBase = '/api/accounts/' + enterprise + '/groups';
  const makeGroup = (name, parentId, base = groupsBase) => change(app, owner, 'POST', base, { name, parentId });
  const rd = (await makeGroup('研发部')).json();
  const sales = (await makeGroup('市场部')).json();
  const aiTeam = (await makeGroup('AI 组', rd.id)).json();
  await makeGroup('外部部门', undefined, '/api/accounts/' + otherEnterprise + '/groups');
  assert.equal((await change(app, owner, 'PUT', groupsBase + '/' + aiTeam.id + '/members/' + member.user.id)).statusCode, 204);
  assert.equal((await change(app, owner, 'PUT', groupsBase + '/' + sales.id + '/members/' + admin.user.id)).statusCode, 204);

  async function issueFor(actorSession, accountId) {
    const device = await begin();
    const review = await app.inject({
      method: 'POST',
      url: new URL(device.verificationUrl).pathname,
      cookies: actorSession.cookies,
      headers: { origin: 'http://127.0.0.1:14000' },
      payload: { _csrf: actorSession.csrf, userCode: device.userCode, accountId, decision: 'review' },
    });
    assert.equal(review.statusCode, 200);
    const approved = await app.inject({
      method: 'POST',
      url: new URL(device.verificationUrl).pathname,
      cookies: actorSession.cookies,
      headers: { origin: 'http://127.0.0.1:14000' },
      payload: { _csrf: actorSession.csrf, userCode: device.userCode, accountId, decision: 'approve', payerConfirmation: payerConfirmation(review) },
    });
    assert.equal(approved.statusCode, 200);
    await pool.query('UPDATE device_authorizations SET next_poll_at = NULL');
    const exchanged = await poll(device);
    assert.equal(exchanged.statusCode, 200, exchanged.body);
    return exchanged.json().accessToken;
  }

  // Personal account token: memberRole is null and enterprise groups returns 403 enterprise_unavailable
  const personalToken = await issueFor(owner, owner.activeAccountId);
  const personalSession = (await bearer(personalToken)).json();
  assert.equal(personalSession.accountKind, 'personal');
  assert.equal(personalSession.accountName, '个人账户');
  assert.equal(personalSession.memberRole, null);
  const personalGroups = await bearer(personalToken, '/api/device/enterprise/groups');
  assert.equal(personalGroups.statusCode, 403);
  assert.deepEqual(personalGroups.json(), { error: 'enterprise_unavailable' });

  // Unauthenticated access returns 401
  assert.equal((await app.inject('/api/device/enterprise/groups')).statusCode, 401);

  // Owner & admin get full enterprise tree, memberIds, and members with roles (no email/phone)
  const ownerToken = await issueFor(owner, enterprise);
  const adminToken = await issueFor(admin, enterprise);
  const memberToken = await issueFor(member, enterprise);

  assert.equal((await bearer(ownerToken)).json().memberRole, 'owner');
  assert.equal((await bearer(ownerToken)).json().accountKind, 'enterprise');
  assert.equal((await bearer(ownerToken)).json().accountName, '灵犀科技');
  assert.equal((await bearer(adminToken)).json().memberRole, 'admin');
  assert.equal((await bearer(memberToken)).json().memberRole, 'member');

  const adminDirRes = await bearer(adminToken, '/api/device/enterprise/groups');
  assert.equal(adminDirRes.statusCode, 200, adminDirRes.body);
  assert.equal(adminDirRes.headers['cache-control'], 'private, no-store');
  const adminDir = adminDirRes.json();
  assert.equal(adminDir.accountId, enterprise);
  assert.equal(adminDir.accountName, '灵犀科技');
  assert.equal(adminDir.memberRole, 'admin');
  assert.equal(adminDir.canManage, true);
  assert.deepEqual(
    adminDir.groups.map(g => ({ id: g.id, name: g.name, parentId: g.parentId, memberIds: g.memberIds })).sort((a, b) => a.id.localeCompare(b.id)),
    [
      { id: aiTeam.id, name: 'AI 组', parentId: rd.id, memberIds: [member.user.id] },
      { id: sales.id, name: '市场部', parentId: null, memberIds: [admin.user.id] },
      { id: rd.id, name: '研发部', parentId: null, memberIds: [] },
    ].sort((a, b) => a.id.localeCompare(b.id)),
  );
  assert.equal(adminDir.members.length, 3);
  assert.deepEqual(
    adminDir.members.map(m => ({ id: m.id, role: m.role })).sort((a, b) => a.id.localeCompare(b.id)),
    [
      { id: owner.user.id, role: 'owner' },
      { id: admin.user.id, role: 'admin' },
      { id: member.user.id, role: 'member' },
    ].sort((a, b) => a.id.localeCompare(b.id)),
  );
  assert.ok(adminDir.members.every(m => !Object.hasOwn(m, 'email') && !Object.hasOwn(m, 'phone')));

  // Regular member only sees joined groups + ancestor chain up to top-level department; no memberIds, no members, no unrelated departments
  const memberDirRes = await bearer(memberToken, '/api/device/enterprise/groups');
  assert.equal(memberDirRes.statusCode, 200, memberDirRes.body);
  const memberDir = memberDirRes.json();
  assert.equal(memberDir.accountId, enterprise);
  assert.equal(memberDir.accountName, '灵犀科技');
  assert.equal(memberDir.memberRole, 'member');
  assert.equal(memberDir.canManage, false);
  assert.equal(Object.hasOwn(memberDir, 'members'), false);
  assert.deepEqual(
    [...memberDir.groups].sort((a, b) => a.id.localeCompare(b.id)),
    [
      { id: aiTeam.id, name: 'AI 组', parentId: rd.id, joined: true },
      { id: rd.id, name: '研发部', parentId: null, joined: false },
    ].sort((a, b) => a.id.localeCompare(b.id)),
  );

  // Demoting admin -> member immediately takes effect on both /api/device/session and /api/device/enterprise/groups
  assert.equal((await setRole(admin, 'member')).statusCode, 204);
  assert.equal((await bearer(adminToken)).json().memberRole, 'member');
  const demotedDir = (await bearer(adminToken, '/api/device/enterprise/groups')).json();
  assert.equal(demotedDir.canManage, false);
  assert.equal(demotedDir.memberRole, 'member');
  assert.equal(Object.hasOwn(demotedDir, 'members'), false);
  assert.deepEqual(demotedDir.groups, [{ id: sales.id, name: '市场部', parentId: null, joined: true }]);

  // Removing member from enterprise revokes device grant access
  assert.equal((await change(app, owner, 'DELETE', '/api/accounts/' + enterprise + '/members/' + member.user.id)).statusCode, 204);
  assert.equal((await bearer(memberToken, '/api/device/enterprise/groups')).statusCode, 401);
});
