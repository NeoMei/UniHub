import assert from 'node:assert/strict';
import { randomUUID, createHash, randomBytes } from 'node:crypto';
import test from 'node:test';
import Fastify from 'fastify';
import pg from 'pg';
import { migrateDatabase } from '../src/database.js';
import { requireDeviceGrant } from '../src/device-auth.js';
import { registerAppMonitoring, readMonitoringConfig } from '../src/integrations/app-monitoring.js';
import { authorizations } from '../src/integrations/application-analytics.js';

import { createCollector, readCollectorConfig } from '../src/monitoring/collector.js';

const env = {
  MONITOR_BRIDGE_KEY: randomBytes(32).toString('hex'),
  MONITOR_DATABASE: '/unused/test.db',
  POSTHOG_MONITOR_TOKEN: 'phc_' + randomBytes(24).toString('hex'),
  POSTHOG_MONITOR_HASH_KEY: randomBytes(32).toString('hex'),
};
const config = readMonitoringConfig(env);
const settings = { ...readCollectorConfig(env), path: ':memory:' };
const hash = s => createHash('sha256').update(s).digest();

test('monitoring is opt-in and requires a hash key separate from the analytics token', async t => {
  assert.equal(readMonitoringConfig({}), null);
  assert.throws(() => readCollectorConfig({ ...env, POSTHOG_MONITOR_HASH_KEY: env.MONITOR_BRIDGE_KEY }));
  assert.throws(() => readMonitoringConfig({ ...env, MONITOR_SERVICE_ORIGIN: 'http://example.org' }));
  const app = Fastify();
  t.after(() => app.close());
  registerAppMonitoring(app, null, { config: null });
  assert.equal((await app.inject('/api/admin/integrations/monitoring')).statusCode, 404);
});

test('app scope, state transitions, privacy, revocation and retriable delivery', async t => {
  const connectionString = process.env.UNIHUB_TEST_DATABASE_URL;
  assert.ok(connectionString);
  const control = new pg.Pool({ connectionString });
  const schema = 'monitor_' + randomUUID().replaceAll('-', '');
  await control.query('CREATE SCHEMA ' + schema);
  const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema });
  t.after(async () => {
    await pool.end();
    try { await control.query('DROP SCHEMA ' + schema + ' CASCADE'); } finally { await control.end(); }
  });
  await migrateDatabase(pool, 'cn', 'CNY');
  const userId = randomUUID(), accountId = randomUUID(), appId = randomUUID(), otherId = randomUUID();
  const token = randomBytes(32).toString('base64url');
  const secret = randomBytes(32).toString('base64url');
  const sessionId = randomUUID();
  const owner = { userId, email: 'owner@example.org' };
  await pool.query('INSERT INTO users (id,name,email) VALUES ($1,$2,$3)', [userId, 'Test', owner.email]);
  await pool.query('INSERT INTO accounts (id,kind,name,owner_id) VALUES ($1,$2,$3,$4)', [accountId, 'personal', 'Test', userId]);
  for (const id of [appId, otherId]) {
    await pool.query('INSERT INTO apps (id,name,client_secret_hash,redirect_uris) VALUES ($1,$2,$3,$4)',
      [id, 'App', hash(id === appId ? secret : randomUUID()), ['https://app.example.org/']]);
  }
  await pool.query('INSERT INTO oidc_identities (issuer,subject,user_id) VALUES ($1,$2,$3)', ['issuer', 'subject', userId]);
  await pool.query(`INSERT INTO portal_sessions (id,issuer,subject,active_account_id,csrf,expires_at)
    VALUES ($1,'issuer','subject',$2,$3,now()+interval '1 hour')`, [sessionId, accountId, randomUUID()]);
  await pool.query(`INSERT INTO device_authorizations (id,app_id,intent,device_code_hash,user_code_hash,source_hash,
    state,user_id,account_id,access_token_hash,expires_at,session_id)
    VALUES ($1,$2,'login',$3,$4,$5,'issued',$6,$7,$8,now()+interval '1 hour',$9)`,
  [randomUUID(), appId, randomBytes(32), randomBytes(32), randomBytes(32), userId, accountId, hash(token), sessionId]);
  await pool.query('INSERT INTO user_app_authorizations (user_id,app_id) VALUES ($1,$2)', [userId, appId]);

  const app = Fastify();
  t.after(() => app.close());
  app.decorateRequest('deviceGrant', null);
  app.decorateRequest('auth', null);
  app.decorate('deviceAppId', appId);
  app.decorate('nativeAppIds', new Set([appId]));
  let active = owner;
  let requests = 0;
  let now = Date.now();
  let down = false;
  const proxy = server => async (url, options) => {
    assert.equal(options.redirect, 'error');
    const target = new URL(url);
    const result = await server.inject({ url: target.pathname + target.search, headers: options.headers });
    return new Response(result.body, { status: result.statusCode });
  };
  const collector = createCollector(settings, {
    clock: () => Math.max(now, Date.now()),
    fetchImpl: async (url, opts) => {
      if (url.endsWith('/batch/')) return capture(url, opts);
      requests++;
      const response = await proxy(app)(url, opts);
      const raw = await response.clone().text();
      for (const value of [userId, accountId, token, secret, owner.email, hash(token).toString('hex')]) {
        assert.ok(!raw.includes(value));
      }
      return response;
    },
  });
  t.after(() => collector.app.close());
  registerAppMonitoring(app, pool, {
    fetchImpl: async (...args) => {
      if (down) throw new Error('offline');
      return proxy(collector.app)(...args);
    },
    config, owner, deviceBearer: { preHandler: requireDeviceGrant(pool) },
    write: { preHandler: async req => { req.auth = active; } },
    auth: { preHandler: async req => { req.auth = active; } }, isPlatformOperator: () => true,
  });
  const basic = id => 'Basic ' + Buffer.from(id + ':' + secret).toString('base64');
  const report = { installationId: randomUUID(), platform: 'esp32', version: '1.2.0', fault: null };
  const send = async (payload = {}, authorization = basic(appId), source = 'apps') => (await collector.app.inject({
    method: 'POST', url: '/api/' + source + '/monitoring/report', headers: { authorization }, payload: { ...report, ...payload },
  })).statusCode;
  const status = () => app.inject('/api/admin/integrations/monitoring');
  const path = '/api/admin/apps/' + appId + '/monitoring';
  const analytics = (id = appId) => app.inject('/api/admin/apps/' + id + '/analytics?days=7');
  assert.equal((await analytics()).json().accounts.current, 1);
  assert.equal((await analytics(otherId)).json().accounts.current, 0);
  await pool.query(`INSERT INTO user_app_authorizations (user_id, app_id, first_authorized_at, revoked_at)
    VALUES ($1,$2,'2026-12-17 16:00:00Z',now())`, [userId, otherId]);
  const counts = await authorizations(pool, otherId, 20805, 7);
  assert.equal(counts.daily.at(-1).date, '2026-12-18');
  assert.equal(counts.daily.at(-1).count, 1);
  assert.equal(counts.current, 0);
  assert.equal(counts.total, 1);
  await pool.query('DELETE FROM user_app_authorizations WHERE app_id=$1', [otherId]);
  const read = () => app.inject(path);
  const save = (policy, revision = 0) => app.inject({ method: 'PUT', url: path, payload: { policy, revision } });
  const defaults = (await read()).json();
  assert.equal(defaults.status, 'unavailable');
  assert.equal(defaults.policy.runtime, false);
  assert.equal(defaults.policy.analytics, false);
  assert.equal((await save({ ...defaults.policy, replay: true })).statusCode, 400);
  const policy = { ...defaults.policy, runtime: true, faults: true, analytics: true };
  assert.equal((await save({ ...policy, events: ['instance_status'] })).statusCode, 400);
  assert.equal((await save(policy)).statusCode, 200);
  assert.equal((await save(policy)).statusCode, 409);
  assert.equal((await app.inject('/internal/monitoring/grants')).statusCode, 404);
  assert.equal((await collector.app.inject('/internal/summary')).statusCode, 404);
  assert.equal((await app.inject({ method: 'POST', url: '/api/apps/monitoring/report', payload: report })).statusCode, 404);
  assert.equal(await send(), 503);
  await collector.refresh();
  assert.equal((await read()).json().status, 'synced');
  const issue = async (source, authorization) => app.inject({
    method: 'POST', url: '/api/' + source + '/monitoring/token', headers: { authorization },
  });
  assert.equal((await issue('apps', basic(otherId))).statusCode, 401);
  const appToken = (await issue('apps', basic(appId))).json().token;
  const phoneToken = (await issue('device', 'Bearer ' + token)).json().token;
  assert.match(appToken, /^um1[.]/);
  assert.match(phoneToken, /^um1[.]/);
  assert.equal(await send({}, 'Bearer ' + phoneToken), 401);
  assert.equal(await send({}, 'Bearer ' + appToken + 'a'), 401);
  assert.equal(await send({}, basic(otherId)), 401);
  assert.equal(await send({ appId: otherId }), 400);
  assert.equal(await send({ version: owner.email }), 400);
  assert.equal(await send({ fault: 'free text' }), 400);
  assert.equal(await send({}, 'Bearer ' + token, 'device'), 403);
  assert.deepEqual(await Promise.all([send(), send({}, 'Bearer ' + appToken), send()]), [204, 204, 204]);
  assert.equal((await status()).json().pending, 1);
  assert.equal(await send({ version: '1.3.0', fault: 'WIFI_DOWN' }), 204);
  const first = (await status()).json();
  assert.equal(first.pending, 2);
  assert.equal(first.applications.find(a => a.id === appId).faults, 1);
  assert.equal(first.applications.find(a => a.id === otherId).total, 0);
  assert.equal(await send({ installationId: randomUUID(), platform: 'web', version: '1.0.0-probe', fault: 'SITE_UNREACHABLE' }), 204);
  const dashboard = (await analytics()).json();
  assert.equal(dashboard.runtime.total, 1);
  assert.equal(dashboard.runtime.site.fault, 'SITE_UNREACHABLE');
  assert.equal(dashboard.runtime.site.recent, true);
  assert.deepEqual((await read()).json().stats.site, dashboard.runtime.site);
  assert.equal((await analytics(otherId)).json().runtime.site, undefined);
  assert.equal(dashboard.behavior.status, 'unavailable');
  assert.equal(dashboard.runtime.faults, 1);
  assert.deepEqual(dashboard.runtime.issues, [{ name: 'WIFI_DOWN', count: 1 }]);
  assert.equal(dashboard.runtime.versions[0].name, '1.3.0');
  const appView = '/api/admin/apps/' + appId + '/analytics?view=app';
  assert.deepEqual((await app.inject(appView)).json().behavior.steps, ['app_started', 'session_created', 'message_sent']);
  assert.deepEqual((await app.inject(appView + '&funnel=workspace_opened,message_sent')).json().behavior.steps,
    ['workspace_opened', 'message_sent']);
  const devices = (await app.inject('/api/admin/apps/' + appId + '/analytics?view=devices')).json();
  assert.equal(devices.behavior, undefined);
  assert.equal(devices.runtime.offline, 0);
  assert.equal(devices.runtime.devices.length, 1);
  assert.equal(devices.runtime.devices[0].online, true);
  assert.equal(devices.runtime.devices[0].fault, 'WIFI_DOWN');
  assert.deepEqual(devices.runtime.firmware, [{ name: '1.3.0', count: 1 }]);
  assert.ok(!JSON.stringify(devices).includes(report.installationId));
  for (const query of ['view=invalid','view=app&view=web','view=devices&funnel=app_started,app_updated',
    'view=app&funnel=page_viewed,app_started']) {
    assert.equal((await app.inject('/api/admin/apps/' + appId + '/analytics?' + query)).statusCode, 400);
  }
  assert.equal(await send({ version: '1.3.0' }), 204);
  now += 16 * 60000;
  assert.equal(await send(), 503);
  now = Date.now();
  await collector.refresh();
  assert.equal((await status()).json().applications.find(a => a.id === appId).recent, 1);
  assert.equal(await send({ version: '1.3.0' }), 204);
  const mobile = () => send({ platform: 'ios' }, 'Bearer ' + token, 'device');
  assert.equal(await mobile(), 204);
  assert.equal((await status()).json().instances.length, 2);
  assert.equal(await send({ platform: 'ios' }, 'Bearer ' + phoneToken, 'device'), 204);
  assert.equal(requests, 2);
  const old = (await pool.query('SELECT count(*) AS n FROM app_monitor_instances')).rows[0];
  assert.equal(old.n, '0');
  await pool.query('UPDATE portal_sessions SET revoked_at=now()');
  await collector.refresh();
  assert.equal(await send({ platform: 'ios' }, 'Bearer ' + phoneToken, 'device'), 401);
  assert.equal((await issue('device', 'Bearer ' + token)).statusCode, 401);
  assert.equal(await mobile(), 401);
  active = { ...owner, userId: randomUUID() };
  assert.equal((await analytics()).statusCode, 403);
  assert.equal((await status()).statusCode, 403);
  assert.equal((await read()).statusCode, 403);
  assert.equal((await save(policy, 1)).statusCode, 403);
  active = owner;
  const calls = [];
  const capture = async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:18441/batch/');
    assert.equal(options.redirect, 'error');
    const { api_key, batch } = JSON.parse(options.body);
    assert.equal(api_key, settings.token);
    for (const item of [userId, accountId, report.installationId, token, secret, owner.email]) {
      assert.equal(options.body.includes(item), false);
    }
    calls.push(batch);
    return new Response('{}', { status: calls.length === 1 ? 503 : 200 });
  };
  await assert.rejects(collector.deliver(), /batch rejected/);
  assert.equal((await status()).json().pending, 5);
  await collector.deliver();
  assert.deepEqual(calls[0], calls[1]);
  for (const key of ['first_seen', 'version_changed', 'recovered', 'has_fault']) {
    assert.ok(calls[1].some(item => item.properties[key]), key);
  }
  assert.equal((await status()).json().pending, 0);
  assert.equal((await save({ ...policy, faults: false }, 1)).statusCode, 200);
  assert.equal((await read()).json().status, 'pending');
  await collector.refresh();
  assert.equal((await read()).json().stats.site, undefined);
  assert.equal(await send({ fault: 'WIFI_DOWN' }), 403);
  assert.equal((await save(defaults.policy, 2)).statusCode, 200);
  assert.equal((await issue('apps', basic(appId))).statusCode, 403);
  await collector.refresh();
  assert.equal(await send({}, 'Bearer ' + appToken), 403);
  await pool.query('UPDATE apps SET enabled=false WHERE id=$1', [appId]);
  await collector.refresh();
  assert.equal(await send(), 401);
  assert.equal(await send({}, 'Bearer ' + appToken), 401);
  down = true;
  assert.equal((await status()).statusCode, 503);
  assert.equal((await issue('apps', basic(otherId))).statusCode, 401);
});
