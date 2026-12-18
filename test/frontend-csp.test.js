import { mockExperience, startLogin } from '../test-support/experience.js';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { analyticsFixture } from '../test-support/analytics.js';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { test } from 'node:test';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { createCollector } from '../src/monitoring/collector.js';

async function testDatabase(t) {
  const connectionString = process.env.UNIHUB_TEST_DATABASE_URL;
  assert.ok(connectionString, 'set UNIHUB_TEST_DATABASE_URL to a dedicated PostgreSQL test database');
  const control = new pg.Pool({ connectionString });
  const schema = `unihub_4_${randomBytes(8).toString('hex')}`;
  await control.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({ connectionString, options: `-c search_path=${schema}` });
  t.after(async () => {
    await pool.end();
    try { await control.query(`DROP SCHEMA ${schema} CASCADE`); }
    finally { await control.end(); }
  });
  return pool;
}

test('Stage 4: SPA 静态产物严格 CSP 托管、白标公开接口与多角色会话上下文', async (t) => {
  const pool = await testDatabase(t);
  const clientId = 'unihub-4-test';
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
  let attempt;
  let issuer;
  let subject = 'operator';
  const experience = mockExperience((url) => { attempt = url; }, 'valid-code');
  const firstOrg = '00000000-0000-4000-8000-000000000001';
  const secondOrg = '00000000-0000-4000-8000-000000000002';
  const wrongOrg = '00000000-0000-4000-8000-000000000003';
  const invoiceRequests = [];
  const provider = createServer(async (request, response) => {
    if (await experience(request, response)) return;
    const send = (status, value) => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(value));
    };
    if (request.url === '/api/login/') {
      response.setHeader('Set-Cookie', ['sessionid=analytics-session; HttpOnly', 'posthog_csrftoken=csrf']);
      return send(200, {});
    }
    if (request.url === '/api/projects/1/query/') {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const { query } = JSON.parse(Buffer.concat(chunks).toString());
      return send(200, analyticsFixture(query.query));
    }
    if (request.url.startsWith('/oidc/private-lago/api/v1/')) {
      const key = request.headers.authorization;
      if (!['Bearer first-key', 'Bearer second-key'].includes(key)) return send(401, {});
      const second = key === 'Bearer second-key';
      const org = { lago_id: second ? secondOrg : firstOrg, name: second ? '乙组织' : '甲组织' };
      if (request.url.endsWith('/organizations')) return send(200, { organization: org });
      if (request.url.endsWith('/invoices?per_page=25&page=1')) {
        invoiceRequests.push(org.lago_id);
        return send(200, { invoices: [{ lago_id: org.lago_id, number: second ? 'INV-B' : 'INV-A',
          status: 'finalized', payment_status: 'succeeded', issuing_date: '2026-12-01',
          total_amount_cents: 2500, currency: 'CNY', file_url: 'private-file-url' }],
          meta: { current_page: 1, next_page: null, total_count: 1 } });
      }
      return send(404, {});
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
        nonce: attempt.searchParams.get('nonce'), name: subject === 'end-user' ? '林舟' : subject, email: `${subject}@example.test`,
      };
      const parts = [{ alg: 'ES384', kid: 'fixture' }, payload].map((item) => Buffer.from(JSON.stringify(item)).toString('base64url'));
      const unsigned = parts.join('.');
      const signature = sign('sha384', Buffer.from(unsigned), { key: privateKey, dsaEncoding: 'ieee-p1363' });
      return send(200, { token_type: 'Bearer', access_token: 'fixture-token', id_token: `${unsigned}.${signature.toString('base64url')}` });
    }
    return send(404, { error: 'not_found' });
  });
  await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => provider.close(resolve)));
  issuer = `http://127.0.0.1:${provider.address().port}/oidc`;

  const key = randomBytes(32).toString('hex');
  const postHog = { userId: firstOrg, email: 'operator@example.test', service: new URL(issuer).origin };
  const collector = createCollector({ key, path: ':memory:', hashKey: randomBytes(32).toString('hex'),
    hub: 'http://hub.test', compatibility: false }, {
    fetchImpl: async (url, options) => {
      const result = await app.inject({ url: new URL(url).pathname, headers: options.headers });
      return new Response(result.body, { status: result.statusCode });
    },
  });
  const collectorOrigin = await collector.app.listen({ host: '127.0.0.1', port: 0 });
  t.after(() => collector.app.close());
  const app = await buildApp({
    postHog, appMonitoring: { key, origin: collectorOrigin },
    origin: new URL('http://127.0.0.1:14000'), issuer: new URL(issuer), clientId,
    clientSecret: 'fixture-client-secret', sessionKey: randomBytes(32),
    pool, region: 'cn', currency: 'CNY', operatorSubjects: new Set(['operator']),
    lagoConfig: { baseUrl: issuer + '/private-lago', apiKey: 'first-key',
      organizationKeys: { [secondOrg]: 'second-key', [wrongOrg]: 'second-key' } },
  });
  t.after(() => app.close());

  // 1. Check built web/dist/index.html is served with strict CSP & zero inline scripts / external CDN
  const distHtml = await readFile(new URL('../web/dist/index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(distHtml, /https?:\/\//i);
  assert.doesNotMatch(distHtml, /<script(?![^>]*src=)/i);

  const rootRes = await app.inject('/');
  assert.equal(rootRes.statusCode, 200);
  assert.match(rootRes.headers['content-security-policy'], /script-src 'self'/);
  assert.doesNotMatch(rootRes.headers['content-security-policy'], /unsafe-inline/);
  assert.match(rootRes.body, /登录归一（UniHub）/);
  assert.match(rootRes.body.split('<template id="portal-data">')[0], /已有账号登录/);
  assert.match(rootRes.body.split('<template id="portal-data">')[0], /归一（UniHub）/);
  assert.match(rootRes.body, /<noscript>[\s\S]*登录归一（UniHub）[\s\S]*<\/noscript>/);
  assert.doesNotMatch(rootRes.body, /<script(?![^>]*src=)/i);

  // 2. Check asset MIME serving & traversal rejection
  const logoRes = await app.inject('/assets/unihub-logo-v1.png');
  assert.equal(logoRes.statusCode, 200);
  assert.equal(logoRes.headers['content-type'], 'image/png');
  const scriptSrc = distHtml.match(/src="(\/assets\/[^"]+)"/)?.[1];
  assert.ok(scriptSrc);
  const jsRes = await app.inject(scriptSrc);
  assert.equal(jsRes.statusCode, 200);
  assert.match(jsRes.headers['content-type'], /application\/javascript/);
  assert.equal((await app.inject('/assets/..%2fpackage.json')).statusCode, 404);
  const sharedControls = await app.inject('/assets/account-controls.css');
  assert.equal(sharedControls.statusCode, 200);
  assert.match(sharedControls.body, /select:not\(\[size\]\)/);
  assert.match(sharedControls.body, /data:image\/svg\+xml/);

  // 3. Sign in as operator vs normal user -> verify /api/session & /api/apps/public white-label boundary
  async function signIn(userSubject, portal = '') {
    subject = userSubject;
    const loginRes = await startLogin(app, '/login?portal=' + encodeURIComponent(portal));
    const loginCookie = loginRes.cookies[0];
    const cbRes = await app.inject({
      url: loginRes.headers.location,
      cookies: { [loginCookie.name]: loginCookie.value },
    });
    const sessionCookie = cbRes.cookies[0];
    const cookies = { [sessionCookie.name]: sessionCookie.value };
    const sessionRes = await app.inject({ url: '/api/session', cookies });
    return { cookies, returnTo: cbRes.headers.location, ...sessionRes.json() };
  }

  const billPath = '/admin/integrations/subsystems/billing';
  const anonymousBilling = await app.inject(billPath);
  const billingReturn = '?portal=' + encodeURIComponent(billPath.slice(1));
  const anonymousPage = anonymousBilling.body.split('<template id="portal-data">')[0];
  for (const path of ['/login', '/register']) assert.equal(anonymousPage.split('href="' + path + billingReturn + '"').length - 1, 2);
  const op = await signIn('operator', billPath.slice(1));
  postHog.userId = op.user.id;
  assert.equal(op.returnTo, billPath);
  assert.equal((await app.inject('/internal/portals/operator')).statusCode, 401);
  const operatorGate = await app.inject({ url: '/internal/portals/operator', cookies: op.cookies });
  assert.equal(operatorGate.statusCode, 204);
  assert.equal(operatorGate.headers['x-unihub-operator-subject'], Buffer.from('operator').toString('base64url'));
  for (const url of ['/llmrouter', '/llmrouter/', '/llmrouter?redirect=https://example.invalid']) {
    const gateway = await app.inject({ url, cookies: op.cookies });
    assert.equal(gateway.statusCode, 303);
    assert.equal(gateway.headers.location, 'https://llmrouter.quukk.com/operator-console');
    assert.equal(gateway.headers['cache-control'], 'no-store');
    assert.equal(gateway.headers['referrer-policy'], 'no-referrer');
  }
  assert.equal((await app.inject({ url: '/login?portal=auth', cookies: op.cookies })).headers.location, '/auth');
  for (const portal of ['llmrouter', 'paylab', 'auth']) {
    const headers = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
    const url = portal === 'llmrouter' ? '/llmrouter' : '/internal/portals/login';
    if (portal !== 'llmrouter') headers['x-original-uri'] = '/' + portal + '/?next=https://example.invalid';
    const anonymous = await app.inject({ url, headers });
    assert.equal(anonymous.statusCode, 303);
    assert.equal(anonymous.headers.location, '/login?portal=' + portal);
    assert.equal(anonymous.headers['cache-control'], 'no-store');
    assert.equal((await app.inject({ url: anonymous.headers.location, cookies: op.cookies })).headers.location, '/' + portal);
  }
  const apiDenied = await app.inject({
    url: '/internal/portals/login', headers: { 'x-original-uri': '/paylab/graphql' },
  });
  assert.equal(apiDenied.statusCode, 401);
  assert.equal(apiDenied.json().error, 'login_required');
  assert.equal(op.isPlatformOperator, true);
  assert.equal(op.region, 'cn');
  assert.equal(op.currency, 'CNY');

  const createdApp = await app.inject({
    method: 'POST', url: '/api/admin/apps', cookies: op.cookies, headers: { 'x-csrf-token': op.csrf },
    payload: { name: 'SuperWagie', description: 'AI Agent Hub', redirectUris: ['https://sw.example.test/cb'] },
  });

  const pubApps = await app.inject('/api/apps/public');
  assert.equal(pubApps.statusCode, 200);
  assert.equal(pubApps.json().apps.length, 1);
  assert.equal(pubApps.json().apps[0].clientSecret, undefined);
  assert.equal(pubApps.json().apps[0].redirectUris, undefined);

  const member = await signIn('end-user', '//untrusted.example');
  assert.equal(member.returnTo, '/');
  assert.equal((await app.inject({ url: '/internal/portals/operator', cookies: member.cookies })).statusCode, 403);
  assert.equal((await app.inject({ url: '/llmrouter', cookies: member.cookies })).statusCode, 403);
  assert.equal(member.isPlatformOperator, false);
  assert.deepEqual(member.operatorApps, []);

  // The callback destination is the signed-in page before any client JS or API request.
  const memberHome = await app.inject({ url: member.returnTo, cookies: member.cookies });
  const firstPaint = memberHome.body.split('<template id="portal-data">')[0];
  assert.match(firstPaint, /进入个人 \/ 企业控制台/);
  assert.doesNotMatch(firstPaint, /正在加载归一（UniHub）|企业名称|已有账号登录/);
  assert.equal(memberHome.headers['cache-control'], 'no-store');
  const boot = JSON.parse(memberHome.body.match(/<template id="portal-data">([^<]*)<\/template>/)[1]);
  assert.deepEqual(boot.session, (await app.inject({ url: '/api/session', cookies: member.cookies })).json());
  assert.deepEqual(boot.publicApps, pubApps.json().apps);
  const failed = await app.inject('/?login=failed');
  assert.match(failed.body.split('<template')[0], /role="alert"[^>]*>登录未完成/);

  // & and replacement metacharacters must survive both HTML rendering and JSON bootstrapping.
  await pool.query("UPDATE apps SET description = $1", ['A&B <团队> $&']);
  const special = await app.inject('/');
  assert.match(special.body.split('<template')[0], /A&amp;B &lt;团队&gt; \$&amp;/);
  assert.equal(JSON.parse(special.body.match(/<template id="portal-data">([^<]*)<\/template>/)[1]).publicApps[0].description, 'A&B <团队> $&');

  const appId = pubApps.json().apps[0].id;
  const settingsPath = '/api/admin/apps/' + appId + '/monitoring';
  const analytics = '/api/admin/apps/' + appId + '/analytics';
  assert.equal((await app.inject(analytics)).statusCode, 401);
  assert.equal((await app.inject({ url: analytics, cookies: member.cookies })).statusCode, 403);
  const dormant = await app.inject({ url: analytics, cookies: op.cookies });
  assert.equal(dormant.headers['cache-control'], 'no-store');
  assert.equal(dormant.json().behavior.status, 'disabled');
  assert.equal(dormant.json().accounts.daily.length, 30);
  assert.doesNotMatch(dormant.body, /writeKey|service|sessionid|password|instance/);
  for (const filter of ['days=0','days=30&days=90','funnel=invalid,app_started','funnel=app_started,app_started']) {
    assert.equal((await app.inject({ url: analytics + '?' + filter, cookies: op.cookies })).statusCode, 400);
  }
  assert.equal((await app.inject({ url: settingsPath, cookies: member.cookies })).statusCode, 403);
  assert.equal((await app.inject({ method: 'PUT', url: settingsPath, cookies: op.cookies, payload: {} })).statusCode, 403);
  assert.equal((await app.inject({ url: settingsPath, cookies: op.cookies })).statusCode, 200);
  async function markup(url, cookies) {
    const res = await app.inject({ url, cookies });
    assert.equal(res.statusCode, 200, url);
    return res.body.split('<template id="portal-data">')[0];
  }
  const detailPath = '/admin/enterprises/' + member.activeAccountId;
  for (const url of ['/admin/enterprises', detailPath, '/admin/manual-entries', analytics.slice(4), settingsPath.slice(4)]) {
    const anonymous = await markup(url, {});
    const portal = '?portal=' + encodeURIComponent(url.slice(1));
    assert.ok(anonymous.includes('href="/login' + portal + '"'));
    assert.ok(anonymous.includes('href="/register' + portal + '"'));
    assert.equal((await signIn('operator', url.slice(1))).returnTo, url);
    assert.match(await markup(url, member.cookies), /无运营管理权限/);
  }
  assert.equal((await app.inject({ url: '/login?portal=admin%2Fenterprises%2F%2Fevil.example', cookies: op.cookies })).headers.location, '/');
  const operatorPages = new Map([
    ['/admin', '运营总览'], ['/admin/apps', '接入应用管理'],
    [`/admin/apps/${appId}/products`, '商品卡配置'], [`/admin/apps/${appId}/routes`, '模型路由与售价'],
    ['/admin/manual-entries', '人工入账'], ['/admin/reconciliation', '账务核对与巡检'], ['/admin/integrations/subsystems', '子系统对接'],
    [billPath, 'Lago 组织账单'], ['/admin/users', '用户管理'], ['/admin/integrations/subsystems/users', '用户管理'],
    ['/admin/integrations/payments', '支付渠道配置'], ['/admin/enterprises', '企业管理'],
    ['/admin/affiliates', '分销与提现管理'], ['/admin/suppliers', '供货商额度与充值'],
  ]);
  for (const [url, title] of operatorPages) {
    const page = await markup(url, op.cookies);
    assert.match(page, new RegExp('<h1[^>]*>' + title + '</h1>'), url);
    assert.equal((page.match(/class="operator-nav-item"/g) ?? []).length, 12);
    if (title === '用户管理') {
      assert.match(page, /<h2>组织与账号<\/h2><a href="\/admin\/users"[^>]*aria-current="page"/);
    }
    assert.doesNotMatch(page, /切换付款账户/);
  }
  assert.match(await markup('/admin', member.cookies), /无运营管理权限/);
  const userApi = '/api/admin/operations/users';
  assert.match(await markup('/admin/users', member.cookies), /无运营管理权限/);
  assert.equal((await app.inject({ url: userApi, cookies: member.cookies })).statusCode, 403);
  const grant = await app.inject({
    method: 'PUT', url: `/api/admin/apps/${appId}/operators/${member.user.id}`,
    cookies: op.cookies, headers: { 'x-csrf-token': op.csrf },
  });
  assert.ok(grant.statusCode < 300, grant.body);
  const orgApi = '/api/admin/operations/lago/organizations';
  const invoices = orgApi + '/' + secondOrg + '/invoices';
  for (const url of [userApi, orgApi, invoices]) {
    assert.equal((await app.inject(url)).statusCode, 401);
    assert.equal((await app.inject({ url, cookies: member.cookies })).statusCode, 403);
  }
  const get = url => app.inject({ url, cookies: op.cookies });
  const directory = (await get(userApi)).json().users;
  assert.equal(directory.find(u => u.id === op.user.id).platformOperator, true);
  assert.equal(directory.find(u => u.id === member.user.id).operatorApps, 1);
  const organization = async (owner, name) => {
    const res = await app.inject({ method: 'POST', url: '/api/accounts/enterprises', cookies: owner.cookies,
      headers: { 'x-csrf-token': owner.csrf }, payload: { name } });
    assert.equal(res.statusCode, 201);
    return res.json().accountId;
  };
  const studio = await organization(member, '星河工作室');
  const lab = await organization(op, '远山实验室');
  const membership = await app.inject({ method: 'PUT', url: `/api/accounts/${lab}/members/${member.user.id}`,
    cookies: op.cookies, headers: { 'x-csrf-token': op.csrf },
    payload: { role: 'admin', canRecharge: false, canPurchase: false, hasSeat: false } });
  assert.equal(membership.statusCode, 204);

  await t.test('用户目录按姓名、邮箱和完整 ID 搜索，返回企业角色与应用授权', async () => {
    const search = (q, page = 1) => get(userApi + '?' + new URLSearchParams({ q, page }));
    for (const q of [' 舟 ', 'END-USER@', member.user.id.toUpperCase()]) {
      const response = await search(q);
      assert.equal(response.statusCode, 200);
      assert.equal(response.headers['cache-control'], 'private, no-store');
      const { users, hasNext } = response.json();
      assert.equal(hasNext, false);
      assert.deepEqual(users.map(u => u.id), [member.user.id]);
      assert.deepEqual(users[0].operatorAppIds, [appId]);
      assert.deepEqual(users[0].memberships.sort((a, b) => a.id.localeCompare(b.id)), [
        { id: studio, name: '星河工作室', role: 'owner', accessTier: 'paid' },
        { id: lab, name: '远山实验室', role: 'admin', accessTier: 'paid' },
      ].sort((a, b) => a.id.localeCompare(b.id)));
    }
    for (const q of [member.user.id.slice(0, 16), '%', '_']) {
      assert.deepEqual((await search(q)).json(), { users: [], hasNext: false });
    }
    for (const query of ['q=a&q=b', 'q=%00', 'q=' + 'a'.repeat(321), 'page=0']) {
      assert.equal((await get(userApi + '?' + query)).statusCode, 400);
    }
    const fixtures = await pool.query(`INSERT INTO users (id, name, email)
      SELECT gen_random_uuid(), '分页用户' || n, '' FROM generate_series(1, 26) n RETURNING id`);
    try {
      const first = (await search('分页用户')).json();
      const next = (await search('分页用户', 2)).json();
      assert.equal(first.users.length, 25);
      assert.equal(first.hasNext, true);
      assert.equal(next.hasNext, false);
      assert.deepEqual([...first.users, ...next.users].map(u => u.id), fixtures.rows.map(u => u.id).sort());
    } finally {
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [fixtures.rows.map(u => u.id)]);
    }
  });

  await t.test('用户管理保留登录返回地址并强制校验授权写入权限', async () => {
    const page = await markup('/admin/users');
    assert.match(page, /href="\/login\?portal=admin%2Fusers"/);
    assert.match(page, /href="\/register\?portal=admin%2Fusers"/);
    assert.equal((await signIn('operator', 'admin/users')).returnTo, '/admin/users');
    for (const method of ['PUT', 'DELETE']) {
      const url = `/api/admin/apps/${appId}/operators/${member.user.id}`;
      assert.equal((await app.inject({ method, url })).statusCode, 401);
      assert.equal((await app.inject({ method, url, cookies: op.cookies })).statusCode, 403);
      assert.equal((await app.inject({ method, url, cookies: member.cookies, headers: { 'x-csrf-token': member.csrf } })).statusCode, 403);
    }
    assert.deepEqual((await get(userApi + '?q=' + member.user.id)).json().users[0].operatorAppIds, [appId]);
  });
  const connected = await get(orgApi);
  assert.equal(connected.headers['cache-control'], 'private, no-store');
  assert.deepEqual(connected.json(), { organizations: [{ id: firstOrg, name: '甲组织' }, { id: secondOrg, name: '乙组织' }], unavailableCount: 1 });
  assert.equal((await get(orgApi + '/' + wrongOrg + '/invoices')).statusCode, 502);
  assert.equal((await get(orgApi + '/00000000-0000-4000-8000-000000000099/invoices')).statusCode, 404);
  assert.equal((await get(invoices + '?page=-1')).statusCode, 400);
  assert.deepEqual(invoiceRequests, []);
  const live = await get(invoices);
  assert.equal(live.json().invoices[0].number, 'INV-B');
  assert.doesNotMatch(live.body, /private-file-url|second-key/);
  assert.deepEqual(invoiceRequests, [secondOrg]);
  const scopedPage = await markup('/admin', member.cookies);
  assert.match(scopedPage, /<h1[^>]*>商品卡配置<\/h1>/);
  assert.equal((scopedPage.match(/class="operator-nav-item"/g) ?? []).length, 2);
  assert.doesNotMatch(scopedPage, /接入应用管理|切换付款账户|运营总览|组织与账号|企业管理|用户管理/);
  for (const url of ['/admin/manual-entries', '/admin/apps', '/admin/integrations/payments', '/admin/apps/other/products', billPath, '/admin/enterprises', detailPath, '/admin/users', '/admin/integrations/subsystems/users', '/admin/affiliates', '/admin/suppliers']) {
    assert.match(await markup(url, member.cookies), /无运营管理权限/);
  }
  assert.match(await markup('/admin/not-a-page', op.cookies), /未找到后台页面/);

  const channel = enabled => app.inject({ method: 'POST', url: '/api/admin/payment-channels/wechat',
    cookies: op.cookies, headers: { 'x-csrf-token': op.csrf }, payload: { enabled } });
  assert.equal((await app.inject({ method: 'POST', url: '/api/admin/payment-channels/wechat',
    cookies: member.cookies, headers: { 'x-csrf-token': member.csrf }, payload: { enabled: false } })).statusCode, 403);
  assert.equal((await channel(false)).statusCode, 200);
  assert.deepEqual((await app.inject({ url: '/api/wallet', cookies: member.cookies })).json().enabledProviders, ['alipay']);
  const recharge = provider => app.inject({ method: 'POST', url: '/api/wallet/recharges',
    cookies: member.cookies, headers: { 'x-csrf-token': member.csrf }, payload: { provider, amountMinor: 100 } });
  assert.equal((await recharge('wechat')).json().error, 'payment_channel_disabled');
  assert.equal((await recharge(undefined)).json().paymentOrder.provider, 'alipay');
  assert.equal((await channel(true)).statusCode, 200);
  assert.equal((await recharge('wechat')).statusCode, 201);

  // All SPA routes return 200 HTML shell
  for (const spaUrl of ['/docs', '/about', '/brand', '/partner', '/console', '/console/partner', '/console/profile', '/console/store', '/console/wallet?paymentOrderId=example', '/admin/commerce', '/invite/sample']) {
    const res = await app.inject({ url: spaUrl, cookies: member.cookies });
    assert.equal(res.statusCode, 200, spaUrl + ': ' + res.body.slice(0, 500));
    assert.match(res.body, /class="spa-rendered"/);
    assert.match(res.headers['content-type'], /text\/html/);
  }

  // Portal self-profile & avatar editing
  const profileRead = await app.inject({ url: '/api/me/profile', cookies: member.cookies });
  assert.equal(profileRead.statusCode, 200, profileRead.body);
  const profileRenamed = await app.inject({
    method: 'PATCH', url: '/api/me/profile',
    cookies: member.cookies, headers: { 'x-csrf-token': member.csrf }, payload: { displayName: '林远' },
  });
  assert.equal(profileRenamed.statusCode, 200, profileRenamed.body);
  assert.equal(profileRenamed.json().displayName, '林远');
  const tinyPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  const avatarSaved = await app.inject({
    method: 'PUT', url: '/api/me/avatar',
    cookies: member.cookies, headers: { 'x-csrf-token': member.csrf },
    payload: { contentType: 'image/png', dataBase64: tinyPng.toString('base64') },
  });
  assert.equal(avatarSaved.statusCode, 200, avatarSaved.body);
  assert.equal(avatarSaved.json().avatarAvailable, true);
  assert.equal((await app.inject({ url: '/api/me/avatar', cookies: member.cookies })).statusCode, 200);

  // Enterprise invite preview SSR + inviter avatar + login return_to context
  const inviteEnt = await app.inject({
    method: 'POST', url: '/api/accounts/enterprises',
    cookies: member.cookies, headers: { 'x-csrf-token': member.csrf }, payload: { name: '信任测试企业' },
  });
  assert.equal(inviteEnt.statusCode, 201, inviteEnt.body);
  const inviteEntId = inviteEnt.json().accountId;
  await app.inject({
    method: 'POST', url: '/api/session/account',
    cookies: member.cookies, headers: { 'x-csrf-token': member.csrf }, payload: { accountId: inviteEntId },
  });
  const inviteCreated = await app.inject({
    method: 'POST', url: `/api/accounts/${inviteEntId}/invites`,
    cookies: member.cookies, headers: { 'x-csrf-token': member.csrf },
    payload: { role: 'member', accessTier: 'paid', expiresAt: new Date(Date.now() + 86_400_000).toISOString() },
  });
  assert.equal(inviteCreated.statusCode, 201, inviteCreated.body);
  const invitePath = `/invite/${inviteCreated.json().token}`;
  const inviteHtml = await app.inject({ url: invitePath });
  assert.equal(inviteHtml.statusCode, 200);
  assert.match(inviteHtml.body, /邀请你加入「信任测试企业」/);
  assert.match(inviteHtml.body, /林远/);
  assert.equal((await app.inject({ url: `/api/invites/${inviteCreated.json().token}/inviter-avatar` })).statusCode, 200);
  assert.ok(inviteHtml.body.includes(`href="/login?return_to=${encodeURIComponent(invitePath)}"`));
  const inviteLogin = await app.inject({ url: `/login?return_to=${encodeURIComponent(invitePath)}` });
  assert.equal(inviteLogin.statusCode, 200);
  assert.match(inviteLogin.body, /正在接受「信任测试企业」的企业邀请/);
  assert.ok(inviteLogin.body.includes(`href="/register?return_to=${encodeURIComponent(invitePath)}"`));
  assert.equal((await app.inject({ url: '/login?return_to=/invite/too-short' })).statusCode, 400);
  // Restore member profile & active account before optional browser workflow tests
  assert.equal((await app.inject({
    method: 'DELETE', url: '/api/me/avatar',
    cookies: member.cookies, headers: { 'x-csrf-token': member.csrf },
  })).statusCode, 200);
  assert.equal((await app.inject({ url: '/api/me/avatar', cookies: member.cookies })).statusCode, 404);
  await app.inject({
    method: 'PATCH', url: '/api/me/profile',
    cookies: member.cookies, headers: { 'x-csrf-token': member.csrf }, payload: { displayName: member.user.name },
  });
  await app.inject({
    method: 'POST', url: '/api/session/account',
    cookies: member.cookies, headers: { 'x-csrf-token': member.csrf }, payload: { accountId: member.activeAccountId },
  });

  if (process.env.UNIHUB_BROWSER_TEST === '1') {
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    const { withAdminPage } = await import('../web/e2e/admin-browser.mjs');
    const { verifyMonitoring } = await import('../web/e2e/app-monitoring.mjs');
    const { verifyAnalytics } = await import('../web/e2e/application-analytics.mjs');
    await t.test('应用尚未开启行为分析时保留授权增长', () =>
      withAdminPage(op, page => verifyAnalytics({ page, origin, appId, empty: true })));
    await t.test('监测配置回读与网页上报', () =>
      withAdminPage(op, page => verifyMonitoring({ page, origin, appId, collector, collectorOrigin })));
    await t.test('数据分析、留存、调整漏斗与终端摘要', async () => {
      const basic = 'Basic ' + Buffer.from(appId + ':' + createdApp.json().clientSecret).toString('base64');
      const issued = await app.inject({ method: 'POST', url: '/api/apps/monitoring/token', headers: { authorization: basic } });
      await collector.refresh();
      for (const platform of ['esp32', 'server', 'android', 'web']) {
        const report = await collector.app.inject({ method: 'POST', url: '/api/apps/monitoring/report',
          headers: { authorization: 'Bearer ' + issued.json().token },
          payload: { installationId: randomUUID(), platform, version: platform === 'web' ? '1.0.0-probe' : '1.2.0',
            fault: platform === 'esp32' ? 'WIFI_DOWN' : null } });
        assert.equal(report.statusCode, 204);
      }
      const otherId = randomUUID();
      await pool.query("INSERT INTO apps (id,name,client_secret_hash,redirect_uris) VALUES ($1,'Second app',$2,$3)",
        [otherId, randomBytes(32), ['https://second.example.test/']]);
      try { await withAdminPage(op, page => verifyAnalytics({ page, origin, appId, otherId })); }
      finally { await pool.query('DELETE FROM apps WHERE id=$1', [otherId]); }
    });
    const { verifyManualEntries } = await import('../web/e2e/manual-entries.mjs');
    await t.test('人工入账复核、钱包明细和整笔冲正', () =>
      withAdminPage(op, page => verifyManualEntries({ page, origin, operator: op })));
    const { verifyScheduledChange } = await import('../web/e2e/scheduled-change.mjs');
    await t.test('subscription scheduling shows and submits the recurring price limit', () =>
      withAdminPage(member, page => verifyScheduledChange({ page, origin, appId })));
    const { verifyWalletRecovery } = await import('../web/e2e/wallet-recovery.mjs');
    await t.test('wallet QR settlement resumes only the paid item', () =>
      withAdminPage(member, page => verifyWalletRecovery({ page, origin, member, appId })));
    const { verifyUserWorkflow, verifyUserAccess } = await import('../web/e2e/admin-users.mjs');
    await t.test('Chrome 用户管理搜索、授权回读和旧入口', () =>
      withAdminPage(op, page => verifyUserWorkflow({ page, origin, member, appId })));
    await t.test('Chrome 限制应用运营访问用户目录，并保留匿名登录入口', () =>
      withAdminPage(member, page => verifyUserAccess(page, origin)));
    const { verifyEnterpriseWorkflow } = await import('../web/e2e/admin-enterprises.mjs');
    await t.test('企业管理创建、查询、改名与详情深链', () =>
      verifyEnterpriseWorkflow({ origin, operator: op, owner: member }));
    const { verifyProductWorkflow } = await import('../web/e2e/admin-products.mjs');
    await t.test('桌面后台商品发布、历史快照、深链和手机用户门户', () =>
      verifyProductWorkflow({ origin, pool, operator: op }));
  }
});
