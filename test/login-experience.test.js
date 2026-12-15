import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { clearSignInExperienceCache } from '../src/logto-experience.js';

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

function cookiePair(response) {
  const cookie = response.cookies[0];
  return { [cookie.name]: cookie.value };
}

function extractCsrf(html) {
  return html.match(/name="csrf" value="([^"]+)"/)[1];
}

async function createExperienceEnv(t, behavior = {}) {
  const pool = await testDatabase(t);
  const clientId = 'unihub-test';
  const origin = new URL('http://127.0.0.1:14000');
  const callbackHref = new URL('/auth/callback', origin).href;
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
  let attempt;
  let issuer;
  let tokenExchanges = 0;
  let subject = 'experience-user';
  const calls = [];
  const state = { behavior };

  const provider = createServer(async (request, response) => {
    const url = new URL(request.url, `http://${request.headers.host}`);
    const send = (status, value, headers = {}) => {
      response.writeHead(status, { 'content-type': 'application/json', ...headers });
      response.end(value === undefined ? '' : JSON.stringify(value));
    };
    const readJson = async () => {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      return chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
    };

    if (url.pathname === '/oidc/.well-known/openid-configuration') {
      return send(200, {
        issuer, authorization_endpoint: `${issuer}/auth`, token_endpoint: `${issuer}/token`,
        userinfo_endpoint: `${issuer}/me`, end_session_endpoint: `${issuer}/session/end`, jwks_uri: `${issuer}/jwks`,
        id_token_signing_alg_values_supported: ['ES384'], code_challenge_methods_supported: ['S256'],
      });
    }
    if (url.pathname === '/oidc/me') {
      return send(200, { sub: subject, email: 'fresh@example.test', email_verified: true });
    }
    if (url.pathname === '/oidc/jwks') {
      return send(200, { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'fixture', alg: 'ES384' }] });
    }
    if (url.pathname === '/oidc/auth') {
      calls.push(url.pathname);
      attempt = url;
      if (state.behavior.startStatus) {
        return send(state.behavior.startStatus, {}, state.behavior.startLocation ? { location: state.behavior.startLocation } : {});
      }
      response.writeHead(303, { location: '/sign-in', 'set-cookie': 'interaction=exp1; Path=/; HttpOnly' }).end();
      return;
    }
    if (url.pathname === '/oidc/auth/resume') {
      calls.push(url.pathname);
      assert.equal(request.headers.cookie, 'interaction=exp1');
      if (state.behavior.needsConsent) {
        state.behavior.needsConsent = false;
        const appId = state.behavior.consentRedirectAppId ?? clientId;
        response.writeHead(303, { location: `/consent?app_id=${encodeURIComponent(appId)}` }).end();
        return;
      }
      if (state.behavior.finalLocation) {
        response.writeHead(303, { location: state.behavior.finalLocation(attempt) }).end();
        return;
      }
      const target = new URL(attempt.searchParams.get('redirect_uri'));
      target.search = new URLSearchParams({ state: attempt.searchParams.get('state'), code: 'valid-code' });
      response.writeHead(303, { location: target.href }).end();
      return;
    }
    if (url.pathname === '/api/interaction/consent') {
      calls.push(`${request.method} ${url.pathname}`);
      assert.equal(request.headers.cookie, 'interaction=exp1');
      if (request.method === 'GET') {
        if (state.behavior.consentGetStatus) return send(state.behavior.consentGetStatus, {});
        const payload = state.behavior.consentPayload ?? {
          application: { id: clientId },
          redirectUri: callbackHref,
          missingOIDCScope: ['openid', 'profile', 'email'],
          missingResourceScopes: [],
          organizations: [],
        };
        return send(200, payload);
      }
      if (request.method === 'POST') {
        return send(200, { redirectTo: new URL('/oidc/auth/resume', url).href });
      }
    }
    if (url.pathname === '/api/.well-known/sign-in-exp') {
      if (state.behavior.signInExp) return send(200, state.behavior.signInExp);
      return send(404, { error: 'not_found' });
    }
    if (url.pathname.startsWith('/api/experience')) {
      calls.push(`${request.method} ${url.pathname}`);
      assert.equal(request.headers.cookie, 'interaction=exp1');
      const body = await readJson();
      if (url.pathname === '/api/experience') {
        assert.equal(request.method, 'PUT');
        assert.ok(['Register', 'SignIn', 'ForgotPassword'].includes(body.interactionEvent));
        state.lastEvent = body.interactionEvent;
        return send(204);
      }
      if (url.pathname === '/api/experience/verification/password' || url.pathname === '/api/experience/verification/new-password-identity') {
        if (state.behavior.verifyError) {
          return send(state.behavior.verifyError.status, state.behavior.verifyError.body);
        }
        if (body.password !== 'correct-password') {
          return send(422, { code: 'session.invalid_credentials' });
        }
        return send(200, { verificationId: 'vid-1' });
      }
      if (url.pathname === '/api/experience/verification/verification-code') {
        if (state.behavior.codeSendError) {
          return send(state.behavior.codeSendError.status, state.behavior.codeSendError.body);
        }
        return send(200, { verificationId: 'vid-code-1' });
      }
      if (url.pathname === '/api/experience/verification/verification-code/verify') {
        if (body.code !== '123456') {
          return send(400, { code: 'verification_code.code_mismatch' });
        }
        return send(200, { verificationId: 'vid-code-verified' });
      }
      if (url.pathname === '/api/experience/identification') {
        assert.ok(['vid-1', 'vid-code-verified'].includes(body.verificationId));
        return send(204);
      }
      if (url.pathname === '/api/experience/profile') {
        return send(204);
      }
      if (url.pathname === '/api/experience/profile/password' && request.method === 'PUT') {
        return send(204);
      }
      if (url.pathname === '/api/experience/verification/totp/verify') {
        if (body.code !== '654321') return send(400, { code: 'session.mfa.invalid_totp_code' });
        state.behavior.mfaRequired = false;
        return send(200, { verificationId: 'vid-totp' });
      }
      if (url.pathname === '/api/experience/verification/backup-code/verify') {
        if (body.code !== 'BACKUP-1') return send(400, { code: 'session.verification_failed' });
        state.behavior.mfaRequired = false;
        return send(200, { verificationId: 'vid-backup' });
      }
      if (url.pathname === '/api/experience/submit') {
        if (state.lastEvent === 'ForgotPassword') {
          return send(204);
        }
        if (state.behavior.submit403) {
          return send(403, state.behavior.submit403);
        }
        if (state.behavior.mfaRequired) {
          return send(403, {
            code: 'session.mfa.require_mfa_verification',
            data: { availableFactors: state.behavior.mfaFactors ?? ['Totp', 'BackupCode'] },
          });
        }
        const redirectTo = state.behavior.submitRedirectTo
          ? state.behavior.submitRedirectTo(url)
          : new URL('/oidc/auth/resume', url).href;
        return send(200, { redirectTo });
      }
    }
    if (url.pathname === '/oidc/token' && request.method === 'POST') {
      tokenExchanges++;
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = new URLSearchParams(Buffer.concat(chunks).toString());
      const challenge = createHash('sha256').update(body.get('code_verifier') ?? '').digest('base64url');
      if (body.get('code') !== 'valid-code' || challenge !== attempt?.searchParams.get('code_challenge')) {
        return send(400, { error: 'invalid_grant' });
      }
      const now = Math.floor(Date.now() / 1000);
      const header = { alg: 'ES384', kid: 'fixture' };
      const extraClaims = state.behavior.idTokenClaims ?? { name: 'Test User', email: 'test@example.test' };
      const payload = {
        iss: issuer, aud: clientId, sub: subject, iat: now, exp: now + 600,
        nonce: attempt.searchParams.get('nonce'), ...extraClaims,
      };
      const unsigned = [header, payload].map((item) => Buffer.from(JSON.stringify(item)).toString('base64url')).join('.');
      const signature = sign('sha384', Buffer.from(unsigned), { key: privateKey, dsaEncoding: 'ieee-p1363' });
      return send(200, { token_type: 'Bearer', access_token: 'tok', id_token: `${unsigned}.${signature.toString('base64url')}` });
    }
    return send(404, { error: 'not_found' });
  });

  await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => provider.close(resolve)));
  issuer = `http://127.0.0.1:${provider.address().port}/oidc`;

  const app = await buildApp({
    origin, issuer: new URL(issuer), clientId, clientSecret: 'fixture-client-secret',
    sessionKey: randomBytes(32), pool, region: 'cn', currency: 'CNY',
    operatorSubjects: new Set(['operator']), agentWikiConfig: behavior.agentWikiConfig,
  });
  t.after(() => app.close());

  return {
    app,
    pool,
    origin,
    clientId,
    callbackHref,
    calls,
    setBehavior(next) { state.behavior = next; },
    setSubject(next) { subject = next; },
    get tokenExchanges() { return tokenExchanges; },
  };
}

async function insertHandoffApp(env) {
  const appId = randomUUID();
  const redirectUri = 'https://handoff.example.test/callback?tenant=one';
  await env.pool.query(
    'INSERT INTO apps (id, name, client_secret_hash, redirect_uris) VALUES ($1, $2, $3, $4)',
    [appId, '交接应用', createHash('sha256').update('unused-secret').digest(), [redirectUri]],
  );
  const handoffUrl = `/handoff?${new URLSearchParams({
    app_id: appId, redirect_uri: redirectUri, action: 'checkout', state: 'handoff-state',
    sku_id: 'sku-pro', tier_id: 'pro_monthly',
  })}`;
  return { appId, handoffUrl };
}

async function completeExperienceForm(env, form, mode) {
  const submit = await env.app.inject({
    method: 'POST', url: `/${mode}`, cookies: cookiePair(form),
    payload: { csrf: extractCsrf(form.body), username: `${mode}-user`, password: 'correct-password' },
  });
  assert.equal(submit.statusCode, 303);
  const callback = await env.app.inject({ url: submit.headers.location, cookies: cookiePair(submit) });
  assert.equal(callback.statusCode, 303);
  return callback;
}

test('首次登录完成最小范围 /consent 授权并拒绝越权或异常 consent 响应', async (t) => {
  const env = await createExperienceEnv(t);
  env.setBehavior({ needsConsent: true });

  const form = await env.app.inject('/register');
  assert.equal(form.statusCode, 200);
  const csrf = extractCsrf(form.body);
  let cookies = cookiePair(form);

  const submit = await env.app.inject({
    method: 'POST', url: '/register', cookies,
    headers: { origin: env.origin.origin },
    payload: { csrf, username: 'alice', password: 'correct-password' },
  });
  assert.equal(submit.statusCode, 303);
  assert.match(submit.headers.location, /^\/auth\/callback\?/);
  assert.ok(env.calls.includes('GET /api/interaction/consent'));
  assert.ok(env.calls.includes('POST /api/interaction/consent'));
  assert.ok(env.calls.includes('POST /api/experience/verification/new-password-identity'));

  cookies = cookiePair(submit);
  const cb = await env.app.inject({ url: submit.headers.location, cookies });
  assert.equal(cb.statusCode, 303);
  assert.equal(cb.headers.location, '/');
  const session = await env.app.inject({ url: '/api/session', cookies: cookiePair(cb) });
  assert.equal(session.statusCode, 200);
  assert.equal(env.tokenExchanges, 1);

  const badConsents = [
    { needsConsent: true, consentRedirectAppId: 'other-app' },
    { needsConsent: true, consentGetStatus: 500 },
    { needsConsent: true, consentPayload: { application: { id: 'other-app' }, redirectUri: env.callbackHref, missingOIDCScope: ['openid'], missingResourceScopes: [], organizations: [] } },
    { needsConsent: true, consentPayload: { application: { id: env.clientId }, redirectUri: 'https://evil.example/cb', missingOIDCScope: ['openid'], missingResourceScopes: [], organizations: [] } },
    { needsConsent: true, consentPayload: { application: { id: env.clientId }, redirectUri: env.callbackHref, missingOIDCScope: ['openid', 'offline_access'], missingResourceScopes: [], organizations: [] } },
    { needsConsent: true, consentPayload: { application: { id: env.clientId }, redirectUri: env.callbackHref, missingOIDCScope: ['openid'], missingResourceScopes: ['api:read'], organizations: [] } },
    { needsConsent: true, consentPayload: { application: { id: env.clientId }, redirectUri: env.callbackHref, missingOIDCScope: ['openid'], missingResourceScopes: [], organizations: ['org-1'] } },
    { needsConsent: true, consentPayload: { application: { id: env.clientId }, redirectUri: env.callbackHref, missingOIDCScope: null, missingResourceScopes: [], organizations: [] } },
  ];

  for (const bad of badConsents) {
    env.setBehavior(bad);
    const nextForm = await env.app.inject('/login');
    const rejected = await env.app.inject({
      method: 'POST', url: '/login', cookies: cookiePair(nextForm),
      payload: { csrf: extractCsrf(nextForm.body), username: 'alice', password: 'correct-password' },
    });
    assert.equal(rejected.statusCode, 502);
    assert.match(rejected.body, /暂时无法连接认证服务/);
  }
  assert.equal(env.tokenExchanges, 1);
});

test('登录注册失败路径与错密码后原表重试', async (t) => {
  const env = await createExperienceEnv(t);
  const regForm = await env.app.inject('/register');
  const regCookies = cookiePair(regForm);
  const regCsrf = extractCsrf(regForm.body);

  const blank = await env.app.inject({
    method: 'POST', url: '/register', cookies: regCookies,
    payload: { csrf: regCsrf, username: '   ', password: 'correct-password' },
  });
  assert.equal(blank.statusCode, 422);
  assert.match(blank.body, /请输入用户名和密码/);
  assert.equal(env.calls.length, 0);

  env.setBehavior({ verifyError: { status: 422, body: { code: 'user.username_already_in_use' } } });
  const duplicate = await env.app.inject({
    method: 'POST', url: '/register', cookies: regCookies,
    payload: { csrf: regCsrf, username: 'alice', password: 'correct-password' },
  });
  assert.equal(duplicate.statusCode, 422);
  assert.match(duplicate.body, /该用户名已被使用/);

  env.setBehavior({ verifyError: { status: 429, body: { code: 'session.verification_blocked' } } });
  const blocked = await env.app.inject({
    method: 'POST', url: '/register', cookies: regCookies,
    payload: { csrf: regCsrf, username: 'alice', password: 'correct-password' },
  });
  assert.equal(blocked.statusCode, 429);
  assert.match(blocked.body, /尝试次数过多/);

  env.setBehavior({});
  const loginForm = await env.app.inject('/login');
  const loginCookies = cookiePair(loginForm);
  const loginCsrf = extractCsrf(loginForm.body);

  const wrongPass = await env.app.inject({
    method: 'POST', url: '/login', cookies: loginCookies,
    payload: { csrf: loginCsrf, username: 'alice', password: 'wrong-password' },
  });
  assert.equal(wrongPass.statusCode, 422);
  assert.match(wrongPass.body, /用户名或密码不匹配/);

  const retryOk = await env.app.inject({
    method: 'POST', url: '/login', cookies: loginCookies,
    payload: { csrf: loginCsrf, username: 'alice', password: 'correct-password' },
  });
  assert.equal(retryOk.statusCode, 303);
  assert.match(retryOk.headers.location, /^\/auth\/callback\?/);

  for (const upstreamBad of [
    { startStatus: 302, startLocation: 'https://evil.example/sign-in' },
    { submitRedirectTo: () => 'https://evil.example/oidc/auth/resume' },
    { submitRedirectTo: (u) => new URL('/wrong-path/resume', u).href },
    { finalLocation: () => `${env.callbackHref}?state=wrong&code=c` },
    { finalLocation: (a) => `${env.callbackHref}?state=${encodeURIComponent(a.searchParams.get('state'))}` },
  ]) {
    env.setBehavior(upstreamBad);
    const f = await env.app.inject('/login');
    const r = await env.app.inject({
      method: 'POST', url: '/login', cookies: cookiePair(f),
      payload: { csrf: extractCsrf(f.body), username: 'alice', password: 'correct-password' },
    });
    assert.equal(r.statusCode, 502);
  }
});

test('登录注册表单校验 CSRF、Origin、跨模式提交与过期状态', async (t) => {
  const env = await createExperienceEnv(t);
  const noSession = await env.app.inject({ method: 'POST', url: '/login', payload: { csrf: 'none', username: 'a', password: 'b' } });
  assert.equal(noSession.statusCode, 303);
  assert.equal(noSession.headers.location, '/login');

  const noSessionReg = await env.app.inject({ method: 'POST', url: '/register', payload: { csrf: 'none', username: 'a', password: 'b' } });
  assert.equal(noSessionReg.statusCode, 303);
  assert.equal(noSessionReg.headers.location, '/register');

  const form = await env.app.inject('/login');
  const cookies = cookiePair(form);
  const csrf = extractCsrf(form.body);

  assert.equal((await env.app.inject({
    method: 'POST', url: '/login', cookies, payload: { csrf: 'wrong', username: 'alice', password: 'correct-password' },
  })).statusCode, 403);

  assert.equal((await env.app.inject({
    method: 'POST', url: '/login', cookies, headers: { origin: 'https://evil.example' },
    payload: { csrf, username: 'alice', password: 'correct-password' },
  })).statusCode, 403);

  assert.equal((await env.app.inject({
    method: 'POST', url: '/register', cookies, payload: { csrf, username: 'alice', password: 'correct-password' },
  })).statusCode, 403);

  const ok = await env.app.inject({
    method: 'POST', url: '/login', cookies, headers: { origin: env.origin.origin },
    payload: { csrf, username: 'alice', password: 'correct-password' },
  });
  assert.equal(ok.statusCode, 303);
});

test('保留运营入口与接入应用在登录、错密码重试及注册切换中的返回目标', async (t) => {
  const env = await createExperienceEnv(t);
  env.setSubject('operator');

  const opForm = await env.app.inject('/login?portal=llmrouter');
  assert.match(opForm.body, /href="\/register\?portal=llmrouter"/);
  const opCookies = cookiePair(opForm);
  const opCsrf = extractCsrf(opForm.body);

  const opRetry = await env.app.inject({
    method: 'POST', url: '/login', cookies: opCookies,
    payload: { csrf: opCsrf, username: 'op', password: 'wrong-password' },
  });
  assert.equal(opRetry.statusCode, 422);
  assert.match(opRetry.body, /href="\/register\?portal=llmrouter"/);

  const opSubmit = await env.app.inject({
    method: 'POST', url: '/login', cookies: opCookies,
    payload: { csrf: opCsrf, username: 'op', password: 'correct-password' },
  });
  const opCb = await env.app.inject({ url: opSubmit.headers.location, cookies: cookiePair(opSubmit) });
  assert.equal(opCb.statusCode, 303);
  assert.equal(opCb.headers.location, '/llmrouter');

  const sessionCookies = cookiePair(opCb);
  const alreadyPaylab = await env.app.inject({ url: '/login?portal=paylab', cookies: sessionCookies });
  assert.equal(alreadyPaylab.statusCode, 302);
  assert.equal(alreadyPaylab.headers.location, '/paylab');
  const alreadyAuth = await env.app.inject({ url: '/login?portal=auth', cookies: sessionCookies });
  assert.equal(alreadyAuth.statusCode, 302);
  assert.equal(alreadyAuth.headers.location, '/auth');
  const unknownPortal = await env.app.inject({ url: '/login?portal=other', cookies: sessionCookies });
  assert.equal(unknownPortal.statusCode, 302);
  assert.equal(unknownPortal.headers.location, '/');

  const sessionRes = await env.app.inject({ url: '/api/session', cookies: sessionCookies });
  const opSession = sessionRes.json();
  const redirectUri = 'https://app.example.test/cb';
  const created = await env.app.inject({
    method: 'POST', url: '/api/admin/apps', cookies: sessionCookies,
    headers: { 'x-csrf-token': opSession.csrf },
    payload: { name: '接入应用', redirectUris: [redirectUri] },
  });
  assert.equal(created.statusCode, 201);
  const { app: registeredApp, clientSecret } = created.json();

  env.setSubject('end-user');
  const appQuery = new URLSearchParams({ app_id: registeredApp.id, redirect_uri: redirectUri, state: 'client-state-1' }).toString();
  const appLogin = await env.app.inject(`/login?${appQuery}`);
  assert.match(appLogin.body, /href="\/register\?app_id=/);

  const appReg = await env.app.inject(`/register?${appQuery}`);
  assert.match(appReg.body, /href="\/login\?app_id=/);
  const appCookies = cookiePair(appReg);
  const appCsrf = extractCsrf(appReg.body);

  const appFail = await env.app.inject({
    method: 'POST', url: '/register', cookies: appCookies,
    payload: { csrf: appCsrf, username: 'enduser', password: 'wrong-password' },
  });
  assert.equal(appFail.statusCode, 422);

  const appSubmit = await env.app.inject({
    method: 'POST', url: '/register', cookies: appCookies,
    payload: { csrf: appCsrf, username: 'enduser', password: 'correct-password' },
  });
  assert.equal(appSubmit.statusCode, 303);
  const appCb = await env.app.inject({ url: appSubmit.headers.location, cookies: cookiePair(appSubmit) });
  assert.equal(appCb.statusCode, 303);
  const finalTarget = new URL(appCb.headers.location);
  assert.equal(finalTarget.origin + finalTarget.pathname, redirectUri);
  assert.equal(finalTarget.searchParams.get('state'), 'client-state-1');
  const loginCode = finalTarget.searchParams.get('code');
  assert.ok(loginCode);

  const exchange = await env.app.inject({
    method: 'POST', url: '/api/apps/login/exchange',
    headers: { authorization: `Basic ${Buffer.from(`${registeredApp.id}:${clientSecret}`).toString('base64')}` },
    payload: { code: loginCode, redirectUri },
  });
  assert.equal(exchange.statusCode, 200);
  assert.ok(exchange.json().userId);
});

test('未登录 handoff 经登录和注册切换后回到原请求且不提前签发应用登录 code', async (t) => {
  const env = await createExperienceEnv(t);
  const { handoffUrl } = await insertHandoffApp(env);
  env.setSubject('handoff-login');

  const entry = await env.app.inject(handoffUrl);
  assert.equal(entry.statusCode, 303);
  assert.equal(entry.headers.location, `/login?return_to=${encodeURIComponent(handoffUrl)}`);
  const form = await env.app.inject(entry.headers.location);
  assert.equal(form.statusCode, 200);
  assert.ok(form.body.includes(`href="/register?return_to=${encodeURIComponent(handoffUrl)}"`));

  const callback = await completeExperienceForm(env, form, 'login');
  assert.equal(callback.headers.location, handoffUrl);
  const business = await env.app.inject({ url: callback.headers.location, cookies: cookiePair(callback) });
  assert.equal(business.statusCode, 303);
  assert.equal(new URL(business.headers.location, env.origin).pathname, '/console/store');
  assert.equal((await env.pool.query('SELECT count(*)::int AS count FROM app_login_codes')).rows[0].count, 0);
});

test('注册入口保留 handoff 返回目标且不经过应用授权码交接', async (t) => {
  const env = await createExperienceEnv(t);
  const { handoffUrl } = await insertHandoffApp(env);
  env.setSubject('handoff-register');
  const returnTo = encodeURIComponent(handoffUrl);

  const form = await env.app.inject(`/register?return_to=${returnTo}`);
  assert.equal(form.statusCode, 200);
  assert.ok(form.body.includes(`href="/login?return_to=${returnTo}"`));
  const callback = await completeExperienceForm(env, form, 'register');
  assert.equal(callback.headers.location, handoffUrl);
  assert.equal((await env.pool.query('SELECT count(*)::int AS count FROM app_login_codes')).rows[0].count, 0);
});

test('支持保留同一交互 CookieJar 完成 TOTP 与备用码两步验证并拦截异常提交', async (t) => {
  const env = await createExperienceEnv(t);
  env.setSubject('operator');

  const noSessionMfa = await env.app.inject({
    method: 'POST', url: '/login/mfa',
    payload: { csrf: 'none', factor: 'Totp', code: '654321' },
  });
  assert.equal(noSessionMfa.statusCode, 303);
  assert.equal(noSessionMfa.headers.location, '/login');

  env.setBehavior({ submit403: { code: 'session.forbidden' } });
  const nonMfaForm = await env.app.inject('/login');
  const nonMfaSubmit = await env.app.inject({
    method: 'POST', url: '/login', cookies: cookiePair(nonMfaForm),
    payload: { csrf: extractCsrf(nonMfaForm.body), username: 'op', password: 'correct-password' },
  });
  assert.equal(nonMfaSubmit.statusCode, 422);

  env.setBehavior({ mfaRequired: true, mfaFactors: ['WebAuthn'] });
  const unsupportedForm = await env.app.inject('/login');
  const unsupportedSubmit = await env.app.inject({
    method: 'POST', url: '/login', cookies: cookiePair(unsupportedForm),
    payload: { csrf: extractCsrf(unsupportedForm.body), username: 'op', password: 'correct-password' },
  });
  assert.equal(unsupportedSubmit.statusCode, 422);
  assert.match(unsupportedSubmit.body, /暂不支持网页验证/);

  env.setBehavior({ mfaRequired: true, mfaFactors: ['Totp', 'BackupCode'] });
  const form = await env.app.inject('/login?portal=llmrouter');
  const step1 = await env.app.inject({
    method: 'POST', url: '/login', cookies: cookiePair(form),
    headers: { origin: env.origin.origin },
    payload: { csrf: extractCsrf(form.body), username: 'op', password: 'correct-password' },
  });
  assert.equal(step1.statusCode, 200);
  assert.match(step1.body, /action="\/login\/mfa"/);
  const mfaCsrf = extractCsrf(step1.body);
  const mfaCookies = cookiePair(step1);

  assert.equal((await env.app.inject({
    method: 'POST', url: '/login/mfa', cookies: mfaCookies,
    payload: { csrf: 'wrong', factor: 'Totp', code: '654321' },
  })).statusCode, 403);
  assert.equal((await env.app.inject({
    method: 'POST', url: '/login/mfa', cookies: mfaCookies,
    headers: { origin: 'https://evil.example' },
    payload: { csrf: mfaCsrf, factor: 'Totp', code: '654321' },
  })).statusCode, 403);
  assert.equal((await env.app.inject({
    method: 'POST', url: '/login/mfa', cookies: mfaCookies,
    payload: { csrf: mfaCsrf, factor: 'WebAuthn', code: '654321' },
  })).statusCode, 403);

  const badCode = await env.app.inject({
    method: 'POST', url: '/login/mfa', cookies: mfaCookies,
    payload: { csrf: mfaCsrf, factor: 'Totp', code: '000000' },
  });
  assert.equal(badCode.statusCode, 422);
  assert.match(badCode.body, /两步验证码或备用码无效/);

  const backupOk = await env.app.inject({
    method: 'POST', url: '/login/mfa', cookies: mfaCookies,
    headers: { origin: env.origin.origin },
    payload: { csrf: mfaCsrf, factor: 'BackupCode', code: 'BACKUP-1' },
  });
  assert.equal(backupOk.statusCode, 303);
  assert.match(backupOk.headers.location, /^\/auth\/callback\?/);
  assert.ok(env.calls.includes('POST /api/experience/verification/backup-code/verify'));

  const cb = await env.app.inject({ url: backupOk.headers.location, cookies: cookiePair(backupOk) });
  assert.equal(cb.statusCode, 303);
  assert.equal(cb.headers.location, '/llmrouter');

  const replayMfa = await env.app.inject({
    method: 'POST', url: '/login/mfa', cookies: mfaCookies,
    payload: { csrf: mfaCsrf, factor: 'BackupCode', code: 'BACKUP-1' },
  });
  assert.equal(replayMfa.statusCode, 303);
  assert.equal(replayMfa.headers.location, '/login');

  env.setBehavior({ mfaRequired: true, mfaFactors: ['Totp'] });
  const totpForm = await env.app.inject('/login');
  const totpStep1 = await env.app.inject({
    method: 'POST', url: '/login', cookies: cookiePair(totpForm),
    payload: { csrf: extractCsrf(totpForm.body), username: 'op', password: 'correct-password' },
  });
  assert.equal(totpStep1.statusCode, 200);
  const totpOk = await env.app.inject({
    method: 'POST', url: '/login/mfa', cookies: cookiePair(totpStep1),
    payload: { csrf: extractCsrf(totpStep1.body), factor: 'Totp', code: '654321' },
  });
  assert.equal(totpOk.statusCode, 303);
  assert.ok(env.calls.includes('POST /api/experience/verification/totp/verify'));
});

test('注册校验确认密码并在仅用户名注册后回退展示 username', async (t) => {
  clearSignInExperienceCache();
  const env = await createExperienceEnv(t, {
    idTokenClaims: { username: 'alice_01' },
  });
  const form = await env.app.inject('/register');
  assert.equal(form.statusCode, 200);
  assert.match(form.body, /name="confirmPassword"/);

  const mismatch = await env.app.inject({
    method: 'POST', url: '/register', cookies: cookiePair(form),
    headers: { origin: env.origin.origin },
    payload: { csrf: extractCsrf(form.body), username: 'alice_01', password: 'correct-password', confirmPassword: 'other-password' },
  });
  assert.equal(mismatch.statusCode, 422);
  assert.match(mismatch.body, /两次输入的密码不一致/);
  assert.match(mismatch.body, /value="alice_01"/);

  const ok = await env.app.inject({
    method: 'POST', url: '/register', cookies: cookiePair(form),
    headers: { origin: env.origin.origin },
    payload: { csrf: extractCsrf(form.body), username: 'alice_01', password: 'correct-password', confirmPassword: 'correct-password' },
  });
  assert.equal(ok.statusCode, 303);
  const cb = await env.app.inject({ url: ok.headers.location, cookies: cookiePair(ok) });
  assert.equal(cb.statusCode, 303);
  const session = await env.app.inject({ url: '/api/session', cookies: cookiePair(cb) });
  assert.equal(session.statusCode, 200);
  assert.equal(session.json().user.name, 'alice_01');
});

test('支持邮箱/手机验证码注册、验证码登录、找回密码及安全隔离校验', async (t) => {
  clearSignInExperienceCache();
  const fullExp = {
    signInMode: 'SignInAndRegister',
    signUp: { identifiers: ['email', 'phone', 'username'], password: true, verify: true },
    signIn: {
      methods: [
        { identifier: 'email', password: true, verificationCode: true },
        { identifier: 'phone', password: false, verificationCode: true },
        { identifier: 'username', password: true, verificationCode: false },
      ],
    },
    forgotPassword: { email: true, phone: true },
    passwordPolicy: { length: { min: 8 } },
  };
  const env = await createExperienceEnv(t, { signInExp: fullExp });

  // 1. Email verification code registration
  const regPage = await env.app.inject('/register?method=email');
  assert.equal(regPage.statusCode, 200);
  assert.match(regPage.body, /action="\/auth\/code\/send"/);

  // Attempting to bypass email verification via POST /register is rejected
  const bypass = await env.app.inject({
    method: 'POST', url: '/register', cookies: cookiePair(regPage),
    headers: { origin: env.origin.origin },
    payload: { csrf: extractCsrf(regPage.body), identifierType: 'email', identifier: 'alice@example.com', password: 'correct-password', confirmPassword: 'correct-password' },
  });
  assert.equal(bypass.statusCode, 422);
  assert.match(bypass.body, /需先完成验证码校验/);

  // Cross-intent replay is rejected with 403
  const wrongIntent = await env.app.inject({
    method: 'POST', url: '/auth/code/send', cookies: cookiePair(regPage),
    headers: { origin: env.origin.origin },
    payload: { csrf: extractCsrf(regPage.body), intent: 'login', identifierType: 'email', identifier: 'alice@example.com' },
  });
  assert.equal(wrongIntent.statusCode, 403);

  const sendCode = await env.app.inject({
    method: 'POST', url: '/auth/code/send', cookies: cookiePair(regPage),
    headers: { origin: env.origin.origin },
    payload: { csrf: extractCsrf(regPage.body), intent: 'register', identifierType: 'email', identifier: 'alice@example.com' },
  });
  assert.equal(sendCode.statusCode, 200);
  assert.match(sendCode.body, /action="\/auth\/code\/verify"/);
  const verifyCookies = cookiePair(sendCode);
  const verifyCsrf = extractCsrf(sendCode.body);

  // Immediate resend hits cooldown (429)
  const tooFast = await env.app.inject({
    method: 'POST', url: '/auth/code/resend', cookies: verifyCookies,
    headers: { origin: env.origin.origin },
    payload: { csrf: verifyCsrf },
  });
  assert.equal(tooFast.statusCode, 429);

  // Complete primary verification + password -> enters optional Step 3 (phone binding), then skip finishes registration
  const step3 = await env.app.inject({
    method: 'POST', url: '/auth/code/verify', cookies: verifyCookies,
    headers: { origin: env.origin.origin },
    payload: { csrf: verifyCsrf, code: '123456', password: 'correct-password', confirmPassword: 'correct-password' },
  });
  assert.equal(step3.statusCode, 200);
  assert.match(step3.body, /action="\/auth\/register\/bind\/send"/);
  assert.match(step3.body, /action="\/auth\/register\/bind\/skip"/);
  const verifiedReg = await env.app.inject({
    method: 'POST', url: '/auth/register/bind/skip', cookies: verifyCookies,
    headers: { origin: env.origin.origin },
    payload: { csrf: extractCsrf(step3.body) },
  });
  assert.equal(verifiedReg.statusCode, 303);
  assert.match(verifiedReg.headers.location, /^\/auth\/callback\?/);
  assert.ok(env.calls.includes('POST /api/experience/profile'));

  // 2. Forgot password preserves return target and redirects back to /login?reset=1
  const forgotPage = await env.app.inject('/forgot-password?portal=llmrouter');
  assert.equal(forgotPage.statusCode, 200);
  const forgotSend = await env.app.inject({
    method: 'POST', url: '/auth/code/send', cookies: cookiePair(forgotPage),
    headers: { origin: env.origin.origin },
    payload: { csrf: extractCsrf(forgotPage.body), intent: 'forgot_password', identifierType: 'email', identifier: 'alice@example.com' },
  });
  assert.equal(forgotSend.statusCode, 200);
  const forgotDone = await env.app.inject({
    method: 'POST', url: '/auth/code/verify', cookies: cookiePair(forgotSend),
    headers: { origin: env.origin.origin },
    payload: { csrf: extractCsrf(forgotSend.body), code: '123456', password: 'NewPassword123!', confirmPassword: 'NewPassword123!' },
  });
  assert.equal(forgotDone.statusCode, 303);
  assert.equal(forgotDone.headers.location, '/login?portal=llmrouter&reset=1');
  assert.ok(env.calls.includes('PUT /api/experience/profile/password'));

  const resetBanner = await env.app.inject(forgotDone.headers.location);
  assert.equal(resetBanner.statusCode, 200);
  assert.match(resetBanner.body, /密码已重置/);
});

function assertDevicePage(response) {
  assert.match(response.body, /<title>[^<]*犇马[^<]*<\/title>/);
  assert.doesNotMatch(response.body, /UniHub|归一/i);
}

test('device signup with an existing SSO cookie can create a different account and return through a fresh login to consent', async t => {
  const env = await createExperienceEnv(t);
  const { app, pool } = env;
  const appId = '909e1319-20f9-492c-a659-5d3d24bdcf9a';
  await pool.query(`INSERT INTO apps (id, name, client_secret_hash, redirect_uris)
    VALUES ($1, 'SuperWagie', $2, ARRAY['https://native.example.test/callback'])`, [appId, randomBytes(32)]);
  const start = await app.inject({ method: 'POST', url: '/api/device/start', payload: { appId, intent: 'register' } });
  assert.equal(start.statusCode, 200);
  const device = start.json();
  const path = new URL(device.verificationUrl).pathname;
  const registerUrl = '/register?' + new URLSearchParams({ return_to: path });
  const loginUrl = '/login?' + new URLSearchParams({ return_to: path });
  assert.equal((await app.inject(path)).headers.location, registerUrl);

  env.setSubject('original-user');
  const originalLogin = await completeExperienceForm(env, await app.inject('/login'), 'login');
  const original = cookiePair(originalLogin);
  const originalId = (await app.inject({ url: '/api/session', cookies: original })).json().user.id;
  const entry = await app.inject({ url: path, cookies: original });
  assert.ok(entry.body.includes('href="' + registerUrl + '"'));
  assert.match(entry.body, /创建并使用其他犇马账号/);

  const signInExp = {
    signInMode: 'SignInAndRegister',
    signUp: { identifiers: ['email'], password: true, verify: true },
    signIn: { methods: [{ identifier: 'username', password: true, verificationCode: false }] },
  };
  clearSignInExperienceCache();
  env.setBehavior({ signInExp });
  const signup = await app.inject({ url: registerUrl, cookies: original });
  assert.equal(signup.statusCode, 200);
  assert.match(signup.body, /action="\/auth\/code\/send"/);
  assert.ok(signup.body.includes('href="' + loginUrl + '"'));
  const otherLogin = await app.inject({ url: loginUrl, cookies: cookiePair(signup) });
  assert.equal(otherLogin.statusCode, 200);
  assert.match(otherLogin.body, /action="\/login"/);
  const send = await app.inject({ method: 'POST', url: '/auth/code/send', cookies: cookiePair(signup),
    payload: { csrf: extractCsrf(signup.body), intent: 'register', identifierType: 'email', identifier: 'new@example.test' } });
  assert.equal(send.statusCode, 200);
  env.setBehavior({ signInExp, submit403: { code: 'session.invalid_credentials' } });
  const registered = await app.inject({ method: 'POST', url: '/auth/code/verify', cookies: cookiePair(send),
    payload: { csrf: extractCsrf(send.body), code: '123456', password: 'NewPassword123', confirmPassword: 'NewPassword123' } });
  assert.match(registered.body, /账号已创建/);
  assert.ok(registered.body.includes('href="' + loginUrl + '">前往登录页'));
  env.setBehavior({ signInExp });
  env.setSubject('new-user');
  const login = await app.inject({ url: loginUrl, cookies: cookiePair(send) });
  const callback = await completeExperienceForm(env, login, 'login');
  assert.equal(callback.headers.location, path);
  const cookies = cookiePair(callback);
  const session = (await app.inject({ url: '/api/session', cookies })).json();
  assert.notEqual(session.user.id, originalId);
  assert.equal((await pool.query('SELECT state FROM device_authorizations')).rows[0].state, 'pending');
  const form = await app.inject({ url: path, cookies });
  const post = (decision, accountId, payerConfirmation = '') => app.inject({ method: 'POST', url: path, cookies,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: new URLSearchParams({ csrf: extractCsrf(form.body), userCode: device.userCode, decision, accountId, payerConfirmation }).toString() });
  const review = await post('review', '');
  assert.ok(review.body.includes(session.activeAccountId));
  assert.ok(review.body.includes(device.userCode));
  const payerProof = review.body.match(/name="payerConfirmation" value="([^"]+)"/)[1];
  const approved = await post('approve', session.activeAccountId, payerProof);
  assert.equal(approved.statusCode, 200);
  for (const page of [entry, signup, otherLogin, send, registered, login, form, review, approved]) assertDevicePage(page);
  const issued = await app.inject({ method: 'POST', url: '/api/device/token', payload: { appId, deviceCode: device.deviceCode } });
  assert.equal(issued.statusCode, 200);
  const signedIn = await app.inject({ url: '/api/device/session', headers: { authorization: 'Bearer ' + issued.json().accessToken } });
  assert.deepEqual(signedIn.json().user, session.user);
});

test('AgentWiki verified signup and duplicate submissions return through its registered callback', async (t) => {
  clearSignInExperienceCache();
  const appId = randomUUID();
  const redirectUri = 'https://wiki.example.test/api/auth/unihub/callback';
  const env = await createExperienceEnv(t, { agentWikiConfig: { appId }, signInExp: {
    signInMode: 'SignInAndRegister', signUp: { identifiers: ['email'], password: true, verify: true },
    signIn: { methods: [{ identifier: 'email', password: true, verificationCode: true }] },
  } });
  const secret = randomBytes(24).toString('hex');
  await env.pool.query('INSERT INTO apps (id, name, client_secret_hash, redirect_uris) VALUES ($1,$2,$3,$4)',
    [appId, 'AgentWiki', createHash('sha256').update(secret).digest(), [redirectUri]]);
  const query = new URLSearchParams({ app_id: appId, redirect_uri: redirectUri, state: 'agentwiki-state' });
  const action = res => res.body.match(/<form method="post" action="([^"]+)"/)[1].replaceAll('&amp;', '&');
  const form = await env.app.inject('/register?' + query);
  const send = await env.app.inject({ method: 'POST', url: action(form), cookies: cookiePair(form),
    payload: { csrf: extractCsrf(form.body), identifierType: 'email', identifier: 'fresh@example.test', intent: 'register' } });
  assert.equal(send.statusCode, 200);
  const finish = { method: 'POST', url: action(send), payload: {
    csrf: extractCsrf(send.body), code: '123456', password: 'correct-password', confirmPassword: 'correct-password',
  } };
  const verified = await env.app.inject({ ...finish, cookies: cookiePair(send) });
  assert.equal(verified.statusCode, 303);
  const callback = await env.app.inject({ url: verified.headers.location, cookies: cookiePair(verified) });
  const target = new URL(callback.headers.location);
  assert.equal(target.origin + target.pathname, redirectUri);
  assert.equal(target.searchParams.get('state'), query.get('state'));
  const exchange = await env.app.inject({ method: 'POST', url: '/api/apps/login/exchange',
    headers: { authorization: 'Basic ' + Buffer.from(appId + ':' + secret).toString('base64') },
    payload: { code: target.searchParams.get('code'), redirectUri } });
  assert.equal(exchange.json().registrationEmail, 'fresh@example.test');
  const cookies = cookiePair(callback);
  const repeatCallback = await env.app.inject({ url: verified.headers.location, cookies });
  assert.equal(repeatCallback.headers.location, '/login?' + query);
  assert.equal(env.tokenExchanges, 1);
  const retry = await env.app.inject({ ...finish, cookies });
  assert.equal(retry.headers.location, '/login?' + query);
  const resumed = await env.app.inject({ url: retry.headers.location, cookies });
  assert.equal(new URL(resumed.headers.location).pathname, target.pathname);
  const staleForm = await env.app.inject({ method: 'POST', url: action(form), cookies, payload: { intent: 'register' } });
  assert.equal(staleForm.headers.location, '/register?' + query);
  assert.equal((await env.app.inject({ url: '/login', cookies })).headers.location, '/');
});

test('device branding requires the pinned challenge and survives MFA and failed callbacks', async t => {
  const env = await createExperienceEnv(t, { mfaRequired: true, mfaFactors: ['Totp'] });
  const { app, pool } = env;
  const pinned = app.deviceAppId;
  const other = randomUUID();
  for (const [id, name] of [[pinned, 'Renamed application'], [other, 'SuperWagie']]) {
    await pool.query('INSERT INTO apps (id,name,client_secret_hash,redirect_uris) VALUES ($1,$2,$3,$4)',
      [id, name, randomBytes(32), ['https://native.example.test/callback']]);
  }
  const ordinary = await app.inject('/login?brand=SuperWagie');
  assert.match(ordinary.body, /登录归一（UniHub）/);
  assert.match(ordinary.body, /\/assets\/unihub-logo-cn-v1\.png/);
  const external = await app.inject('/register?' + new URLSearchParams({
    app_id: other, redirect_uri: 'https://native.example.test/callback', state: 'registered-handoff',
  }));
  assert.match(external.body, /创建归一（UniHub）账号/);
  const start = await app.inject({ method: 'POST', url: '/api/device/start', payload: { appId: pinned, intent: 'login' } });
  const path = new URL(start.json().verificationUrl).pathname;
  const query = '?' + new URLSearchParams({ return_to: path });
  const id = path.split('/').at(-1);
  const login = await app.inject('/login' + query);
  assertDevicePage(login);
  assertDevicePage(await app.inject('/forgot-password' + query));
  const mfa = await app.inject({ method: 'POST', url: '/login', cookies: cookiePair(login),
    payload: { csrf: extractCsrf(login.body), username: 'tester', password: 'correct-password' } });
  assertDevicePage(mfa);
  assert.match(mfa.body, /两步验证/);
  const check = code => app.inject({ method: 'POST', url: '/login/mfa', cookies: cookiePair(mfa),
    payload: { csrf: extractCsrf(mfa.body), factor: 'Totp', code } });
  assertDevicePage(await check('invalid'));
  const mfaDone = await check('654321');
  assert.equal(mfaDone.statusCode, 303);
  const failed = await app.inject({ url: '/auth/callback?state=wrong', cookies: cookiePair(mfaDone) });
  assert.equal(failed.statusCode, 400);
  assertDevicePage(failed);
  const success = await app.inject({ url: mfaDone.headers.location, cookies: cookiePair(mfaDone) });
  assert.equal(success.headers.location, path);
  const consent = await app.inject({ url: path, cookies: cookiePair(success) });
  assertDevicePage(consent);
  const rejected = await app.inject({ method: 'POST', url: path, cookies: cookiePair(success),
    headers: { accept: 'text/html' }, payload: { csrf: 'invalid' } });
  assert.equal(rejected.statusCode, 403);
  assertDevicePage(rejected);

  await pool.query("UPDATE device_authorizations SET expires_at = now() WHERE id = $1", [id]);
  const expired = await app.inject('/register' + query);
  assert.equal(expired.statusCode, 410);
  assertDevicePage(expired);
  await pool.query("UPDATE device_authorizations SET app_id = $2, expires_at = now() + interval '1 minute' WHERE id = $1", [id, other]);
  for (const url of [path, '/login' + query, '/register?return_to=/device/verify/' + randomUUID()]) {
    const invalid = await app.inject(url);
    assert.equal(invalid.statusCode, 410);
    assert.doesNotMatch(invalid.body, /犇马|SuperWagie|<form/i);
  }
});

test('lost, expired and consumed device login attempts render a terminal page without exchanging the code', async t => {
  const env = await createExperienceEnv(t);
  const { app, pool } = env;
  const appId = app.deviceAppId;
  await pool.query("INSERT INTO apps (id,name,client_secret_hash,redirect_uris) VALUES ($1,'SuperWagie',$2,$3)",
    [appId, randomBytes(32), ['https://native.example.test/callback']]);
  const start = await app.inject({ method: 'POST', url: '/api/device/start', payload: { appId, intent: 'login' } });
  const path = new URL(start.json().verificationUrl).pathname;
  const form = await app.inject('/login?' + new URLSearchParams({ return_to: path }));
  const submit = await app.inject({ method: 'POST', url: '/login', cookies: cookiePair(form),
    payload: { csrf: extractCsrf(form.body), username: 'tester', password: 'correct-password' } });
  const url = submit.headers.location;
  const cookies = cookiePair(submit);
  const expired = app.decodeSecureSession(cookies.unihub_session);
  expired.set('login', { ...expired.get('login'), expiresAt: Date.now() - 1000 });
  for (const jar of [{}, { unihub_session: app.encodeSecureSession(expired) }]) {
    const failed = await app.inject({ url, cookies: jar });
    assert.equal(failed.statusCode, 400);
    assert.equal(failed.headers.location, undefined);
    assertDevicePage(failed);
    assert.doesNotMatch(failed.body, /<form/i);
  }
  assert.equal(env.tokenExchanges, 0);
  const success = await app.inject({ url, cookies });
  assert.equal(success.headers.location, path);
  const duplicate = await app.inject({ url, cookies: cookiePair(success) });
  assert.equal(duplicate.statusCode, 400);
  assertDevicePage(duplicate);
  assert.equal(env.tokenExchanges, 1);
  assert.equal((await pool.query('SELECT state FROM device_authorizations')).rows[0].state, 'pending');

  const tampered = new URL(url, env.origin);
  const state = tampered.searchParams.get('state');
  tampered.searchParams.set('state', (state.startsWith('A') ? 'B' : 'A') + state.slice(1));
  const portal = await app.inject('/login');
  const portalAttempt = await app.inject({ method: 'POST', url: '/login', cookies: cookiePair(portal),
    payload: { csrf: extractCsrf(portal.body), username: 'tester', password: 'correct-password' } });
  for (const target of ['/auth/callback', tampered.pathname + tampered.search, portalAttempt.headers.location]) {
    const ordinary = await app.inject(target);
    assert.equal(ordinary.statusCode, 303);
    assert.equal(ordinary.headers.location, '/?login=failed');
  }
  assert.equal(env.tokenExchanges, 1);
});
