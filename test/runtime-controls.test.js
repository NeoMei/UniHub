import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import Fastify from 'fastify';
import pg from 'pg';
import { migrateDatabase } from '../src/database.js';
import { readWallet } from '../src/billing/wallet.js';
import { registerBillingRoutes } from '../src/billing/index.js';
import { readLagoEnabled, registerRuntimeControlRoutes } from '../src/integrations/runtime-controls.js';
import { registerAdminIntegrationRoutes } from '../src/integrations/admin.js';
import { syncOrderToLago } from '../src/integrations/lago.js';
import { seedSuperWagie } from '../src/seed/superwagie.js';
import { startBackgroundWorkers } from '../src/worker.js';

const adminPath = '/api/admin/integrations/runtime';
const publicPath = '/api/public/gateway-endpoint';

async function fixture(t) {
  const connectionString = process.env.UNIHUB_TEST_DATABASE_URL;
  assert.ok(connectionString, 'set UNIHUB_TEST_DATABASE_URL to a dedicated PostgreSQL test database');
  const schema = 'runtime_' + randomUUID().replaceAll('-', '');
  const control = new pg.Pool({ connectionString });
  await control.query('CREATE SCHEMA ' + schema);
  const options = { connectionString, options: '-c search_path=' + schema };
  const pool = new pg.Pool(options);
  const workerPool = new pg.Pool(options);
  t.after(async () => {
    await Promise.all([pool.end(), workerPool.end()]);
    try { await control.query('DROP SCHEMA ' + schema + ' CASCADE'); }
    finally { await control.end(); }
  });
  await migrateDatabase(pool, 'cn', 'CNY');
  const userId = randomUUID(), activeAccountId = randomUUID();
  await pool.query("INSERT INTO users (id,name,email) VALUES ($1,'Operator','ops@example.test')", [userId]);
  await pool.query("INSERT INTO accounts (id,kind,owner_id,name) VALUES ($1,'personal',$2,'Wallet')", [activeAccountId, userId]);
  const secret = 'local-lago-test-key';
  const controlProbe = { mode: 'ok' };
  const calls = [];
  const remote = createServer(async (req, res) => {
    calls.push(req.method + ' ' + req.url);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {};
    const json = value => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(value)); };
    if (req.headers.authorization !== 'Bearer ' + secret) { res.statusCode = 401; return json({ error: 'unauthorized' }); }
    if (req.url === '/api/v1/organizations') {
      if (controlProbe.mode === 'redirect') {
        res.writeHead(307, { location: '/private-redirect' });
        return res.end();
      }
      if (controlProbe.mode === 'error') { res.statusCode = 401; return json({ error: secret }); }
      if (controlProbe.mode === 'invalid') return json({ organization: {} });
      return json({ organization: { lago_id: 'test-org', private: secret } });
    }
    if (req.method === 'POST' && req.url === '/api/v1/customers') return json({ customer: {} });
    if (req.method === 'GET' && req.url.startsWith('/api/v1/invoices?purchase_order_number=')) {
      return json({ invoices: controlProbe.previous ? [controlProbe.previous] : [] });
    }
    if (req.method === 'POST' && req.url === '/api/v1/invoices') {
      if (controlProbe.dropResponse) {
        controlProbe.previous = {
          lago_id: 'local-invoice', invoice_type: 'one_off', purchase_order_number: body.invoice.purchase_order_number,
          customer: { external_id: body.invoice.external_customer_id }, currency: body.invoice.currency,
          total_amount_cents: body.invoice.fees[0].unit_amount_cents,
        };
        return req.socket.destroy();
      }
      controlProbe.fees = body.invoice.fees;
      const total = body.invoice.fees.reduce((sum, fee) => sum + fee.units * fee.unit_amount_cents, 0);
      return json({ invoice: { lago_id: 'local-invoice', invoice_type: 'one_off', currency: body.invoice.currency,
        total_amount_cents: controlProbe.wrongAmount ? total + 1 : total, private_notes: secret } });
    }
    if (req.method === 'PUT' && req.url === '/api/v1/invoices/local-invoice') {
      if (controlProbe.failUpdate) {
        res.statusCode = 503;
        return json({ error: 'unavailable' });
      }
      return json({ invoice: { lago_id: 'local-invoice', ...body.invoice } });
    }
    res.statusCode = 404;
    json({});
  });
  await new Promise(resolve => remote.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => remote.close(resolve)));
  const lagoConfig = { baseUrl: 'http://127.0.0.1:' + remote.address().port + '/api/v1/', enabled: false, apiKey: secret };
  const config = { region: 'cn', currency: 'CNY', lagoConfig, routerAdminConfig: {
    publicOrigin: 'https://llmrouter.quukk.com', baseUrl: 'http://private.example.test', token: 'private-router-test-token',
  } };
  const app = Fastify();
  t.after(() => app.close());
  const auth = { preHandler: async req => { req.auth = { userId, activeAccountId, platform: req.headers['x-role'] === 'platform' }; } };
  const write = { preHandler: [auth.preHandler, async (req, reply) => {
    if (req.headers['x-csrf-token'] !== 'test-token') return reply.code(403).send({ error: 'csrf_required' });
  }] };
  const isOperator = session => session.platform;
  registerAdminIntegrationRoutes(app, pool, auth, write, isOperator, config);
  registerRuntimeControlRoutes(app, pool, auth, write, isOperator, config);
  registerBillingRoutes(app, pool, auth, write, isOperator, config);
  const request = (url, method = 'GET', payload) => app.inject({ url, method, payload,
    headers: { 'x-role': 'platform', 'x-csrf-token': 'test-token' } });
  return { pool, workerPool, userId, activeAccountId, app, request, config, calls, secret, controlProbe };
}

test('runtime writes require operator and CSRF, validate Lago read-only and publish only the display origin', async t => {
  const { app, pool, workerPool, request, config, controlProbe, calls, secret } = await fixture(t);
  const setEnabled = enabled => request(adminPath + '/lago', 'PUT', { enabled });
  for (const path of [adminPath, adminPath + '/lago/sample']) assert.equal((await app.inject(path)).statusCode, 403);
  assert.equal((await app.inject({ url: adminPath + '/lago', method: 'PUT', payload: { enabled: true },
    headers: { 'x-csrf-token': 'test-token' } })).statusCode, 403);
  assert.equal((await app.inject({ url: adminPath + '/proxy', method: 'PUT', payload: { domain: 'evil.example.test' },
    headers: { 'x-role': 'platform' } })).json().error, 'csrf_required');
  const readPublic = () => app.inject(publicPath);
  assert.deepEqual((await readPublic()).json(), { origin: 'https://llmrouter.quukk.com' });
  const originalInternal = { ...config.routerAdminConfig };
  const legacy = await pool.query("INSERT INTO runtime_settings (key,value_json) VALUES ('proxy_display_domain',$1::jsonb)", [JSON.stringify('gateway.unihub.example')]);
  assert.equal(legacy.rowCount, 1);
  assert.equal((await readPublic()).json().origin, 'https://llmrouter.quukk.com');
  const legacyPut = value => request('/api/admin/settings', 'PUT', { key: 'proxy_display_domain', value });
  const legacySettings = async () => (await request('/api/admin/settings')).json().settings;
  assert.equal((await legacySettings()).find(s => s.key === 'proxy_display_domain').value, 'gateway.unihub.example');
  assert.deepEqual((await request('/api/admin/settings?view=operations')).json().settings, []);
  assert.equal((await request('/api/admin/settings', 'PUT', { key: 'gateway.public_origin', value: 'https://llmapi.quukk.com' })).statusCode, 400);
  // Even a usable operator hostname from before the upgrade stays display-only until explicitly saved.
  await pool.query("UPDATE runtime_settings SET value_json = to_jsonb('llmapi.quukk.com'::text) WHERE key = 'proxy_display_domain'");
  assert.equal((await readPublic()).json().origin, 'https://llmrouter.quukk.com');
  assert.equal((await legacyPut('api.example.test')).json().setting.value, 'api.example.test');
  assert.equal((await readPublic()).json().origin, 'https://llmrouter.quukk.com');
  assert.equal((await legacyPut('llmapi.quukk.com')).json().setting.value, 'llmapi.quukk.com');
  assert.equal((await readPublic()).json().origin, 'https://llmapi.quukk.com');
  assert.equal((await legacyPut('gateway.unihub.example')).json().setting.value, 'gateway.unihub.example');
  assert.equal((await readPublic()).json().origin, 'https://llmapi.quukk.com');
  for (const domain of ['example.com', 'https://API.Example.Net:443', 'sample.example.org', 'gateway.unihub.example',
    'api.unihub.test', 'api.invalid', 'api.localhost', '192.0.2.1:443', 'http://bad.example', 'https://user:pw@bad.example', 'https://foo.example/?key=test', 'bad.example:90000',
    'bad.example/path', 'bad.example#extra', 'bad.example\n--header', { secret }]) {
    assert.equal((await request(adminPath + '/proxy', 'PUT', { domain })).statusCode, 400);
  }
  assert.equal((await request(adminPath + '/proxy', 'PUT', { domain: 'https://LLMROUTER.quukk.com:8443/' })).statusCode, 200);
  const published = await readPublic();
  assert.equal(published.headers['cache-control'], 'no-store');
  assert.deepEqual(published.json(), { origin: 'https://llmrouter.quukk.com:8443' });
  assert.deepEqual(config.routerAdminConfig, originalInternal);
  assert.equal((await legacySettings()).find(s => s.key === 'proxy_display_domain').value, 'gateway.unihub.example');
  assert.equal((await setEnabled('true')).statusCode, 400);
  const defaults = (await request(adminPath)).json().lago;
  assert.deepEqual(defaults, { configured: true, deploymentEnabled: false, overridden: false, enabled: false });
  assert.equal(await readLagoEnabled(workerPool, { ...config.lagoConfig, enabled: true }), true);
  const key = config.lagoConfig.apiKey;
  config.lagoConfig.apiKey = '';
  assert.equal((await setEnabled(true)).statusCode, 409);
  config.lagoConfig.apiKey = key;
  assert.deepEqual(calls, []);
  for (const mode of ['error', 'invalid', 'redirect']) {
    controlProbe.mode = mode;
    const failed = await setEnabled(true);
    assert.equal(failed.statusCode, 502);
    assert.ok(!failed.body.includes(secret));
    assert.deepEqual((await request(adminPath)).json().lago, defaults);
  }
  controlProbe.mode = 'ok';
  const enabled = await setEnabled(true);
  assert.equal(enabled.statusCode, 200);
  assert.ok(!enabled.body.includes(secret));
  assert.equal(await readLagoEnabled(workerPool, config.lagoConfig), true);
  assert.equal((await setEnabled(false)).json().lago.enabled, false);
  assert.equal(await readLagoEnabled(workerPool, { ...config.lagoConfig, enabled: true }), false);
  assert.deepEqual(calls, Array(4).fill('GET /api/v1/organizations'));
});

test('worker observes changes from API, preserves paused jobs, and sample verification reads only receipts', async t => {
  const { pool, workerPool, userId, activeAccountId, request, config, calls, secret } = await fixture(t);
  const errors = [];
  const worker = startBackgroundWorkers(workerPool, { ...config, lagoConfig: { ...config.lagoConfig },
    workerConfig: { enabled: false }, logger: { error: (...args) => errors.push(args) } });
  t.after(() => worker.stop());
  const sample = () => request(adminPath + '/lago/sample');
  const toggle = async enabled => assert.equal((await request(adminPath + '/lago', 'PUT', { enabled })).statusCode, 200);
  assert.deepEqual((await sample()).json(), { status: 'no_sample' });
  assert.deepEqual(calls, []);
  const { app } = await seedSuperWagie(pool, { operatorUserId: userId, region: 'cn', currency: 'CNY' });
  await pool.query('UPDATE wallet_accounts SET available_minor = 100000 WHERE account_id = $1', [activeAccountId]);
  await toggle(true);
  const checkout = await request('/api/billing/checkout', 'POST', { appId: app.id, tierId: 'pro_monthly', quantity: 1 });
  assert.equal(checkout.statusCode, 201, checkout.body);
  const { order } = checkout.json();
  assert.equal(order.lagoSyncStatus, 'pending');
  await toggle(false);
  await worker.runOnce();
  const job = async () => (await pool.query("SELECT attempts,status FROM billing_outbox WHERE topic='lago_invoice_sync'")).rows[0];
  assert.deepEqual(await job(), { status: 'pending', attempts: 0 });
  assert.equal((await syncOrderToLago(pool, order.id, config.lagoConfig)).status, 'skipped');
  assert.deepEqual(calls, ['GET /api/v1/organizations']);
  const upgrade = await request('/api/billing/upgrades', 'POST', { appId: app.id, targetTierId: 'max_monthly' });
  assert.equal(upgrade.statusCode, 201, upgrade.body);
  assert.equal(upgrade.json().order.lagoSyncStatus, 'skipped');
  await toggle(true);
  await worker.runOnce();
  assert.deepEqual(errors, []);
  assert.deepEqual(await job(), { status: 'done', attempts: 1 });
  assert.equal(calls[2], 'GET /api/v1/invoices?purchase_order_number=' + order.orderNo);
  assert.deepEqual(calls.slice(3), ['POST /api/v1/customers', 'POST /api/v1/invoices', 'PUT /api/v1/invoices/local-invoice']);
  await toggle(false);
  const before = [...calls];
  const verified = await sample();
  assert.ok(!verified.body.includes(secret));
  assert.equal(verified.json().orderId, order.id);
  assert.equal(verified.json().status, 'verified');
  assert.ok(Object.values(verified.json().checks).every(v => v === true));
  await pool.query(`UPDATE lago_sync_records SET response_json = response_json #- '{putRes,invoice,payment_status}' WHERE order_id=$1`, [order.id]);
  const incomplete = (await sample()).json();
  assert.equal(incomplete.status, 'incomplete');
  assert.equal(incomplete.checks.payment, null);
  await pool.query(`UPDATE lago_sync_records SET response_json = jsonb_set(response_json,'{invRes,invoice,total_amount_cents}','0') WHERE order_id=$1`, [order.id]);
  const mismatch = (await sample()).json();
  assert.equal(mismatch.status, 'mismatch');
  assert.equal(mismatch.checks.amount, false);
  assert.deepEqual(calls, before);
});

async function invoicingFixture(t) {
  const ctx = await fixture(t);
  const { pool, userId, activeAccountId, request, config } = ctx;
  const { app } = await seedSuperWagie(pool, { operatorUserId: userId, region: 'cn', currency: 'CNY' });
  await pool.query('UPDATE wallet_accounts SET available_minor = 100000 WHERE account_id = $1', [activeAccountId]);
  await request(adminPath + '/lago', 'PUT', { enabled: true });
  const checkout = await request('/api/billing/checkout', 'POST', { appId: app.id, tierId: 'pro_monthly' });
  assert.equal(checkout.statusCode, 201, checkout.body);
  const { order } = checkout.json();
  return { ...ctx, order, sync: () => syncOrderToLago(pool, order.id, config.lagoConfig) };
}

test('Lago retries a failed payment update on the same invoice, including concurrent retries', async t => {
  const { calls, sync, controlProbe, request } = await invoicingFixture(t);
  controlProbe.failUpdate = true;
  await assert.rejects(sync(), /503/);
  controlProbe.failUpdate = false;
  const results = await Promise.all([sync(), sync()]);
  assert.equal(calls.filter(call => call === 'POST /api/v1/invoices').length, 1);
  assert.equal(calls.filter(call => call.startsWith('PUT /api/v1/invoices/')).length, 2);
  assert.equal(results.filter(r => r.duplicate).length, 1);
  assert.equal((await request(adminPath + '/lago/sample')).json().status, 'verified');
});

test('Lago prorated seats preserve the paid total down to the cent', async t => {
  const { pool, sync, order, controlProbe } = await invoicingFixture(t);
  await pool.query("UPDATE commerce_orders SET quantity=3,paid_minor=100,order_type='seat_expand' WHERE id=$1", [order.id]);
  await sync();
  assert.equal(controlProbe.fees.reduce((sum, f) => sum + f.units * f.unit_amount_cents, 0), 100);
  assert.equal(controlProbe.fees.reduce((sum, f) => sum + f.units, 0), 3);
});

test('Lago invoice with a mismatched total is never marked paid or recreated on retry', async t => {
  const { sync, controlProbe, calls } = await invoicingFixture(t);
  controlProbe.wrongAmount = true;
  await assert.rejects(sync(), /invoice_mismatch/);
  await assert.rejects(sync(), /invoice_mismatch/);
  assert.equal(calls.filter(call => call.startsWith('PUT /api/v1/invoices/')).length, 0);
  assert.equal(calls.filter(call => call === 'POST /api/v1/invoices').length, 1);
});

test('Lago retry recovers a lost invoice response by purchase order before sending any new POST', async t => {
  const { sync, controlProbe, calls, order } = await invoicingFixture(t);
  controlProbe.dropResponse = true;
  await assert.rejects(sync());
  controlProbe.dropResponse = false;
  assert.equal((await sync()).status, 'synced');
  assert.equal(controlProbe.previous.purchase_order_number, order.orderNo);
  assert.equal(calls.filter(call => call === 'POST /api/v1/invoices').length, 1);
});

for (const promo of [9900, 4101]) {
  test('Lago excludes promotional funds, including a fully gifted order (' + promo + ')', async t => {
    const { pool, request, config, calls, userId, activeAccountId, controlProbe } = await fixture(t);
    const { app } = await seedSuperWagie(pool, { operatorUserId: userId, region: 'cn', currency: 'CNY' });
    await request(adminPath + '/lago', 'PUT', { enabled: true });
    for (const [kind, amountMinor, expectedBalanceMinor] of [['offline', 9900, 0], ['gift', promo, 9900]]) {
      const credit = await request('/api/admin/billing/manual-entries', 'POST', {
        accountId: activeAccountId, kind, amountMinor, expectedBalanceMinor, idempotencyKey: randomUUID(),
        reason: 'invoice fixture', reference: 'receipt-101',
      });
      assert.equal(credit.statusCode, 201, credit.body);
    }
    const checkout = await request('/api/billing/checkout', 'POST', { appId: app.id, tierId: 'pro_monthly' });
    assert.equal(checkout.statusCode, 201, checkout.body);
    const { order } = checkout.json();
    assert.equal(order.paidMinor, '9900');
    assert.equal(order.promotionalMinor, String(promo));
    const result = await syncOrderToLago(pool, order.id, config.lagoConfig);
    if (promo === 9900) {
      assert.equal(result.status, 'skipped');
      assert.equal(calls.includes('POST /api/v1/invoices'), false);
      assert.equal((await pool.query("SELECT * FROM billing_outbox WHERE topic='lago_invoice_sync'")).rowCount, 0);
    } else {
      assert.equal(result.status, 'synced');
      assert.equal(controlProbe.fees.reduce((sum, f) => sum + f.units * f.unit_amount_cents, 0), 9900 - promo);
      assert.equal((await request(adminPath + '/lago/sample')).json().status, 'verified');
    }
    const wallet = await readWallet(pool, activeAccountId);
    assert.equal(wallet.offlineMinor, String(promo));
    assert.equal(wallet.giftMinor, '0');
  });
}

test('zero-value orders skip invoicing and legacy zero jobs do not pause later paid invoices', async t => {
  const { fundOrderAndEnqueueInvoice, processPendingOutbox } = await import('../src/billing/orders.js');
  const { pool, order, config, calls } = await invoicingFixture(t);
  const { rows: [free] } = await pool.query(`
    INSERT INTO commerce_orders (id,order_no,account_id,buyer_user_id,app_id,order_type,commerce_version_id,
      card_tier_id,quantity,region,currency,paid_minor,snapshot_json,status,lago_sync_status)
    SELECT $1,'FREE',account_id,buyer_user_id,app_id,order_type,commerce_version_id,
      card_tier_id,quantity,region,currency,0,snapshot_json,'fulfilled','pending'
    FROM commerce_orders WHERE id=$2 RETURNING *`, [randomUUID(), order.id]);
  await fundOrderAndEnqueueInvoice(pool, free, true);
  const status = async () => (await pool.query('SELECT lago_sync_status FROM commerce_orders WHERE id=$1', [free.id])).rows[0].lago_sync_status;
  assert.equal(await status(), 'skipped');
  assert.equal((await pool.query("SELECT * FROM billing_outbox WHERE topic='lago_invoice_sync'")).rowCount, 1);

  await pool.query("UPDATE commerce_orders SET lago_sync_status='pending' WHERE id=$1", [free.id]);
  await pool.query(`INSERT INTO billing_outbox (id,dedupe_key,topic,payload_json,created_at)
    VALUES ($1,'legacy-zero','lago_invoice_sync',$2,now()-interval '1 day')`, [randomUUID(), { orderId: free.id }]);
  const run = await processPendingOutbox(pool, { lagoConfig: config.lagoConfig });
  assert.deepEqual(run.failed, []);
  assert.equal(await status(), 'skipped');
  assert.equal((await pool.query("SELECT * FROM billing_outbox WHERE topic='lago_invoice_sync' AND status='done'")).rowCount, 2);
  assert.equal(calls.filter(call => call === 'POST /api/v1/invoices').length, 1);
});
