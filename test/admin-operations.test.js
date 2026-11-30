import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import Fastify from 'fastify';
import pg from 'pg';
import { migrateDatabase } from '../src/database.js';
import { registerAdminIntegrationRoutes } from '../src/integrations/admin.js';
import { readConfig } from '../src/config.js';
import { probeSubsystems } from '../src/integrations/operations-health.js';
import { registerRuntimeControlRoutes } from '../src/integrations/runtime-controls.js';
import { registerChannelPolicy } from '../src/payments/channel-policy.js';

test('platform operations read region-bound queues, exact credit units and redacted live channel policy', async t => {
  const connectionString = process.env.UNIHUB_TEST_DATABASE_URL;
  assert.ok(connectionString, 'set UNIHUB_TEST_DATABASE_URL to a dedicated PostgreSQL test database');
  const control = new pg.Pool({ connectionString });
  const schema = 'unihub_operations_' + randomUUID().replaceAll('-', '');
  await control.query('CREATE SCHEMA ' + schema);
  const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema });
  t.after(async () => {
    await pool.end();
    try { await control.query('DROP SCHEMA ' + schema + ' CASCADE'); }
    finally { await control.end(); }
  });
  await migrateDatabase(pool, 'cn', 'CNY');

  const user = randomUUID(), account = randomUUID(), appId = randomUUID(), hold = randomUUID();
  await pool.query("INSERT INTO users (id,name,email) VALUES ($1,'Operator','ops@example.test')", [user]);
  await pool.query("INSERT INTO accounts (id,kind,name,owner_id) VALUES ($1,'personal','Wallet',$2)", [account, user]);
  await pool.query("INSERT INTO apps (id,name,client_secret_hash,redirect_uris) VALUES ($1,'Application',$2,ARRAY['https://app.example.test/cb'])", [appId, Buffer.alloc(32)]);
  for (const [status, id] of [['reserved', randomUUID()], ['reconciling', hold]]) {
    await pool.query(`INSERT INTO credit_holds (id,account_id,app_id,user_id,request_id,status,authorized_units,pricing_snapshot,expires_at)
      VALUES ($1,$2,$3,$4,$5,$5,11000001,'{}',now())`, [id, account, appId, user, status]);
  }
  for (const [reason, units] of [['overage', 123], ['reconcile_timeout', 77]]) {
    await pool.query(`INSERT INTO platform_cost_differences (id,hold_id,account_id,app_id,user_id,region,currency,reason,expected_units,settled_units,diff_units)
      VALUES ($1,$2,$3,$4,$5,'cn','CNY',$6,$7,0,$7)`, [randomUUID(), hold, account, appId, user, reason, units]);
  }
  const versionId = randomUUID();
  await pool.query(`INSERT INTO commerce_versions (id,version_code,app_id,account_kind,region,currency,effective_at,cards_snapshot,published_by)
    VALUES ($1,'v1',$2,'personal','cn','CNY',now(),'[]',$3)`, [versionId, appId, user]);
  for (const status of ['skipped', 'synced', 'failed', 'pending']) {
    await pool.query(`INSERT INTO commerce_orders (id,order_no,account_id,buyer_user_id,app_id,order_type,commerce_version_id,
        card_tier_id,region,currency,paid_minor,snapshot_json,status,lago_sync_status)
      VALUES ($1,$2,$3,$4,$5,'subscribe',$6,'basic','cn','CNY',102,'{"card":{"display":{"name":"Saved tier"}}}','fulfilled',$2)`,
    [randomUUID(), status, account, user, appId, versionId]);
  }

  const app = Fastify();
  t.after(() => app.close());
  const otherUser = randomUUID();
  await pool.query("INSERT INTO users VALUES ($1,'Second operator','other@example.test')", [otherUser]);
  const auth = { preHandler: async req => { req.auth = { userId: req.headers['x-second'] ? otherUser : user, platform: req.headers['x-role'] === 'platform' }; } };
  const isOperator = auth => auth.platform;
  const secret = 'test-only-secret-that-must-never-appear';
  const write = { preHandler: [auth.preHandler, async (req, reply) => {
    if (req.headers['x-csrf-token'] !== 'fixture') return reply.code(403).send({ error: 'csrf' });
  }] };
  const config = {
    region: 'cn', currency: 'CNY', clientSecret: secret, operatorSubjects: new Set([secret]),
    routerAdminConfig: { baseUrl: 'https://router.example.test/?token=' + secret, token: secret },
    lagoConfig: { enabled: true, baseUrl: 'https://lago.example.test', apiKey: secret }, paymentConfig: {
      wechat: { privateKey: secret, platformPublicKeys: { serial: secret }, apiV3Key: secret },
      stripe: { secretKey: secret },
    },
  };
  registerAdminIntegrationRoutes(app, pool, auth, write, isOperator, config);
  registerRuntimeControlRoutes(app, pool, auth, write, isOperator, config);
  registerChannelPolicy(app, pool, write, isOperator, 'cn');
  const request = (url, method = 'GET', payload) => app.inject({ url, method, payload, headers: { 'x-role': 'platform', 'x-csrf-token': 'fixture' } });
  for (const path of ['/api/admin/overview', '/api/admin/reconciling-holds', '/api/admin/lago/queue', '/api/admin/integrations/status']) {
    assert.equal((await app.inject(path)).statusCode, 403, path);
  }
  const stats = (await request('/api/admin/overview')).json();
  assert.deepEqual([stats.openHoldsCount, stats.reconcilingHoldsCount, stats.platformDifferencesCount, stats.overageUnits], [2, 1, 2, '123']);
  assert.deepEqual([stats.activeCommerceVersionsCount, stats.failedLagoSyncsCount, stats.syncedLagoCount, stats.pendingLagoCount], [1, 1, 1, 1]);
  const { holds } = (await request('/api/admin/reconciling-holds')).json();
  assert.deepEqual(holds.map(row => [row.id, row.authorizedUnits]), [[hold, '11000001']]);
  const { orders } = (await request('/api/admin/lago/queue')).json();
  assert.deepEqual(orders.map(row => row.status), ['failed', 'pending', 'synced']);
  assert.equal(orders[0].cardName, 'Saved tier');

  let response = await request('/api/admin/integrations/status');
  assert.equal(response.statusCode, 200);
  assert.ok(!response.body.includes(secret));
  assert.deepEqual(response.json().payments.map(row => [row.provider, row.enabled]), [['wechat', true], ['alipay', true]]);
  assert.equal(response.json().payments[0].privateKeyMounted, true);
  assert.equal(response.json().payments[0].checkoutConfigured, false);
  assert.equal(response.json().router.adminEndpoint, null);
  assert.equal((await request('/api/admin/payment-channels/wechat', 'POST', { enabled: false })).statusCode, 200);
  response = await request('/api/admin/integrations/status');
  assert.equal(response.json().payments[0].enabled, false);
  assert.equal(response.json().payments[0].callbackConfigured, true);
  assert.equal((await request('/api/admin/settings', 'PUT', { key: 'payments.cn.wechat.enabled', value: 'true' })).statusCode, 400);
  const legacy = (key, value) => request('/api/admin/settings', 'PUT', { key, value });
  assert.equal((await legacy('lago.enabled', false)).json().error, 'use_lago_runtime_control');
  assert.equal((await request('/api/admin/integrations/status')).json().lago.enabled, true);
  await pool.query("INSERT INTO runtime_settings (key,value_json) VALUES ('lago.enabled','false')");
  assert.equal((await request('/api/admin/integrations/status')).json().lago.enabled, false);
  const publicOrigin = async () => (await app.inject('/api/public/gateway-endpoint')).json().origin;
  const original = await publicOrigin();
  await pool.query("INSERT INTO runtime_settings (key,value_json) VALUES ('proxy_display_domain',$1::jsonb)", [JSON.stringify('gateway.unihub.example')]);
  assert.equal((await legacy('gateway.public_origin', 'unreviewed.example.test')).json().error, 'use_gateway_runtime_control');
  assert.equal((await legacy('proxy_display_domain', 'https://user:pass@example.test')).json().error, 'invalid_proxy_display_domain');
  assert.equal(await publicOrigin(), original);
  assert.equal((await pool.query("SELECT * FROM runtime_settings WHERE key = 'gateway.public_origin'")).rowCount, 0);
  assert.equal((await legacy('proxy_display_domain', 'https://API.example.test/')).statusCode, 200);
  assert.equal(await publicOrigin(), original);
  assert.equal((await legacy('proxy_display_domain', 'llmapi.quukk.com')).json().setting.value, 'llmapi.quukk.com');
  assert.equal(await publicOrigin(), 'https://llmapi.quukk.com');
  assert.equal((await legacy('proxy_display_domain', 'gateway.unihub.example')).json().setting.value, 'gateway.unihub.example');
  assert.equal(await publicOrigin(), 'https://llmapi.quukk.com');
  assert.deepEqual((await request('/api/admin/settings?view=operations')).json().settings, []);
  const legacyRow = (await request('/api/admin/settings')).json().settings.find(s => s.key === 'proxy_display_domain');
  assert.equal(legacyRow.value, 'gateway.unihub.example');

  const evidenceUrl = '/api/admin/holds/' + hold + '/evidence';
  const diffsPath = '/api/admin/platform-differences';
  const { differences } = (await request(diffsPath)).json();
  const d = differences.find(row => row.reason === 'overage');
  const markUrl = diffsPath + '/' + d.id + '/route-limit-review';
  assert.equal((await app.inject('/api/admin/integrations/health')).statusCode, 403);
  assert.equal((await app.inject(evidenceUrl)).statusCode, 403);
  assert.equal((await app.inject({ url: markUrl, method: 'POST', headers: { 'x-csrf-token': 'fixture' } })).statusCode, 403);
  assert.equal((await app.inject({ url: markUrl, method: 'POST', headers: { 'x-role': 'platform' } })).statusCode, 403);
  assert.equal((await request(markUrl, 'POST', { routeId: 'invented' })).statusCode, 409);
  assert.equal((await request(diffsPath + '/' + randomUUID() + '/route-limit-review', 'POST', {})).statusCode, 404);
  assert.equal((await request('/api/admin/holds/' + randomUUID() + '/evidence')).statusCode, 404);
  const missing = (await request(evidenceUrl)).json();
  assert.equal(missing.usageRecorded, false);
  assert.equal(missing.record.allocation.count, 0);
  assert.equal(missing.remoteLogsConnected, false);
  await pool.query(`UPDATE credit_holds SET actual_usage_json=$2, pricing_snapshot=$3, upstream_ref='upstream-ref',
    base_amount_json='{"amount":"0.0034","currency":"CNY"}', committed_at=now(), committed_by='bridge', commit_attempt=1 WHERE id=$1`,
  [hold, JSON.stringify({ qty: 0, nativeRequestId: 'native-id', nativeUsage: { token: secret } }), JSON.stringify({ routeId: 'real-route' })]);
  const evidence = await request(evidenceUrl);
  assert.ok(!evidence.body.includes(secret));
  assert.deepEqual(evidence.json().usage, { qty: 0, nativeRequestId: 'native-id' });
  assert.deepEqual(evidence.json().record.baseAmount, { amount: '0.0034', currency: 'CNY' });
  assert.equal(evidence.json().record.commitAttempt, 1);
  const results = await Promise.all([
    request(markUrl, 'POST', { routeId: 'invented', markedBy: 'invented' }),
    app.inject({ url: markUrl, method: 'POST', headers: { 'x-role': 'platform', 'x-csrf-token': 'fixture', 'x-second': '1' } }),
  ]);
  assert.deepEqual(results.map(r => r.statusCode).sort(), [200, 201]);
  const mark = results[0].json().review;
  assert.deepEqual(results[1].json().review, mark);
  assert.equal(mark.routeId, 'real-route');
  assert.equal(mark.userId, results[0].statusCode === 201 ? user : otherUser);
  assert.ok(Number.isFinite(Date.parse(mark.markedAt)));
  assert.deepEqual((await request(diffsPath + '?review=marked')).json().differences.map(d => d.review), [mark]);
  assert.deepEqual((await request(markUrl, 'POST')).json().review, mark);
  await pool.query("UPDATE credit_holds SET region='us',currency='USD' WHERE id=$1", [hold]);
  assert.equal((await request(evidenceUrl)).statusCode, 404);
  await pool.query("UPDATE platform_cost_differences SET region='us',currency='USD' WHERE id=$1", [d.id]);
  assert.equal((await request(markUrl, 'POST')).statusCode, 404);
  assert.deepEqual((await request(diffsPath + '?review=marked')).json().differences, []);
});

test('read-only health probes verify service responses and omit credentials or redirects', async t => {
  let mode = 'ok', origin;
  const calls = [];
  const service = createServer((req, res) => {
    calls.push([req.method, req.url, req.headers.authorization]);
    const payloads = {
      '/oidc/.well-known/openid-configuration': { issuer: origin + '/oidc', jwks_uri: origin + '/keys', authorization_endpoint: origin + '/auth', token_endpoint: origin + '/token' },
      '/router/api/status': { success: true, data: { version: 'test-version' } },
      '/lago/health': { message: 'Success', version: 'test' },
    };
    if (mode === 'redirect') { res.writeHead(302, { location: '/unexpected' }); return res.end(); }
    res.writeHead(mode === 'missing' ? 404 : 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(mode === 'ok' ? payloads[req.url] : { message: 'Unhealthy' }));
  });
  await new Promise(ok => service.listen(0, '127.0.0.1', ok));
  t.after(() => new Promise(ok => service.close(ok)));
  origin = 'http://127.0.0.1:' + service.address().port;
  let bridgeCalls = 0;
  const bridge = createServer((_req, res) => {
    bridgeCalls++;
    res.writeHead(404).end();
  });
  await new Promise(ok => bridge.listen(0, '127.0.0.1', ok));
  t.after(() => new Promise(ok => bridge.close(ok)));
  const env = {
    UNIHUB_ORIGIN: origin, LOGTO_ISSUER: origin + '/oidc', LOGTO_CLIENT_ID: 'test', LOGTO_CLIENT_SECRET: 'test',
    UNIHUB_SESSION_KEY: Buffer.alloc(32).toString('base64url'), DATABASE_URL: 'postgresql://localhost/test',
    UNIHUB_REGION: 'cn', UNIHUB_CURRENCY: 'CNY', LAGO_API_URL: origin + '/lago/api/v1', LAGO_API_KEY: 'test',
    LLMROUTER_STATUS_BASE_URL: origin + '/router', LLMROUTER_ADMIN_TOKEN: 'test',
    LLMROUTER_ADMIN_URL: 'http://127.0.0.1:' + bridge.address().port,
  };
  const config = readConfig(env);
  assert.deepEqual(Object.values(await probeSubsystems({})).map(p => p.state), ['unconfigured','unconfigured','unconfigured']);
  for (const [next, expected] of [['ok','reachable'], ['invalid','invalid_response'], ['redirect','failed'], ['missing','unsupported']]) {
    mode = next;
    const result = await probeSubsystems(config);
    assert.deepEqual(Object.values(result).map(p => p.state), [expected, expected, expected]);
    assert.ok(result.router.checkedAt);
    if (next === 'ok') assert.equal(result.router.version, 'test-version');
    if (next === 'missing') assert.equal(result.router.httpStatus, 404);
  }
  assert.equal(bridgeCalls, 0);
  // Existing installations can serve both Key sync and status on the same gateway.
  mode = 'ok';
  const colocated = readConfig({ ...env, LLMROUTER_STATUS_BASE_URL: '', LLMROUTER_ADMIN_URL: origin + '/router' });
  assert.equal((await probeSubsystems(colocated)).router.version, 'test-version');
  assert.equal(calls.length, 15);
  assert.ok(calls.every(([method, path, auth]) => method === 'GET' && path !== '/unexpected' && !auth));
});
