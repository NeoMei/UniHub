import assert from 'node:assert/strict';
import { randomUUID, generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import Fastify from 'fastify';
import pg from 'pg';
import { migrateDatabase } from '../src/database.js';
import { applyDeclarativeSeed } from '../src/seed/apply-seed.js';
import { registerDeviceCommerce } from '../src/device-commerce.js';
import { processPendingOutbox } from '../src/billing/orders.js';
import { settlePayment } from '../src/billing/wallet.js';

async function fixture(t, paymentConfig = {}) {
  const connectionString = process.env.UNIHUB_TEST_DATABASE_URL;
  assert.ok(connectionString);
  const control = new pg.Pool({ connectionString });
  const schema = 'device_' + randomUUID().replaceAll('-', '');
  await control.query('CREATE SCHEMA ' + schema);
  const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema });
  t.after(async () => {
    await pool.end();
    try { await control.query('DROP SCHEMA ' + schema + ' CASCADE'); }
    finally { await control.end(); }
  });
  await migrateDatabase(pool, 'cn', 'CNY');
  const userId = randomUUID(), accountId = randomUUID();
  await pool.query("INSERT INTO users VALUES ($1,'A','a@example.test')", [userId]);
  await pool.query("INSERT INTO accounts VALUES ($1,'personal','Personal',$2)", [accountId, userId]);
  const seed = name => applyDeclarativeSeed(pool, {
    appName: name, appDescription: name, redirectUris: ['https://example.test/callback'],
    operatorUserId: userId, region: 'cn', currency: 'CNY',
    personalCards: [
      { tierId: 'plan', tierRank: 10, productType: 'membership', display: { name: 'Plan', benefits: [] },
        rule: { priceMinor: 100, billingCycle: 'monthly', baseCredits: 2, bonusCredits: 1 } },
      { tierId: 'pack', tierRank: 20, productType: 'credit_pack', display: { name: 'Pack', benefits: [] },
        rule: { priceMinor: 50, packCredits: 2, validDays: 30, packEligibility: 'any_user' } },
    ],
  });
  const appId = (await seed('Device fixture')).app.id;
  const grant = { appId, userId, accountId };
  const app = Fastify();
  const options = { region: 'cn', currency: 'CNY', paymentConfig };
  registerDeviceCommerce(app, pool, async (req, reply) => {
    if (req.headers.authorization !== 'Bearer fixture') return reply.code(401).send();
    req.deviceGrant = { ...grant };
  }, options);
  t.after(() => app.close());
  const req = (method, path, payload) => app.inject({ method, url: '/api/device/' + path, payload, headers: { authorization: 'Bearer fixture' } });
  const store = async () => (await req('GET', 'store')).json();
  const checkout = body => req('POST', 'checkout', body);
  const versionId = (await store()).catalog.versionId;
  return { pool, app, grant, seed, store, checkout, req, input: { versionId, tierId: 'plan', idempotencyKey: randomUUID() } };
}

test('device checkout pins the live price and debits once; grants and history follow the worker', async t => {
  const { pool, app, grant, seed, store, checkout, input } = await fixture(t);
  assert.equal((await app.inject('/api/device/store')).statusCode, 401);
  assert.equal((await checkout({ ...input, accountId: randomUUID() })).statusCode, 400);
  assert.equal((await checkout(input)).statusCode, 402);
  assert.deepEqual((await store()).orders, []);
  await pool.query('UPDATE wallet_accounts SET available_minor = 1000');
  const responses = await Promise.all([checkout(input), checkout(input)]);
  assert.deepEqual(responses.map(r => r.statusCode).sort(), [200, 201], responses.map(r => r.body).join(' '));
  assert.equal(responses[0].json().order.id, responses[1].json().order.id);
  const initial = await store();
  assert.equal(initial.wallet.availableMinor, '900');
  assert.equal(initial.orders[0].grantStatus, 'pending');
  assert.deepEqual(initial.memberships, []);
  assert.equal(initial.credits.availableUnits, '0');
  assert.equal((await checkout({ ...input, idempotencyKey: randomUUID() })).json().error, 'membership_pending');
  assert.equal((await checkout({ ...input, tierId: 'pack' })).json().error, 'idempotency_conflict');
  await seed('Device fixture');
  assert.equal((await checkout({ ...input, idempotencyKey: randomUUID() })).json().error, 'offer_changed');
  assert.equal((await checkout(input)).statusCode, 200);
  assert.equal((await processPendingOutbox(pool)).processed, 1);
  const fulfilled = await store();
  assert.equal(fulfilled.credits.availableUnits, '3000000');
  assert.equal(fulfilled.orders[0].grantStatus, 'fulfilled');
  assert.equal(fulfilled.memberships[0].current, true);
  assert.deepEqual(fulfilled.errors, []);
  grant.appId = (await seed('Other fixture')).app.id;
  assert.deepEqual((await store()).orders, []);
  assert.deepEqual((await store()).memberships, []);
  assert.equal((await checkout(input)).json().error, 'offer_changed');
  await pool.query('ALTER TABLE credit_batches RENAME TO unavailable_batches');
  const partial = await store();
  assert.deepEqual(partial.errors, ['credits']);
  assert.equal(partial.credits, null);
  assert.equal(partial.wallet.availableMinor, '900');
});

test('top-up uses the provider QR and scoped original payment; settlement does not purchase', async t => {
  let merchantOrder;
  const server = createServer(async (req, res) => {
    assert.equal(req.url, '/v3/pay/transactions/native');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    merchantOrder = JSON.parse(Buffer.concat(chunks)).out_trade_no;
    res.end(JSON.stringify({ code_url: 'weixin://wxpay/bizpayurl?pr=localfixture' }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const paymentConfig = { wechat: {
    apiBaseUrl: 'http://127.0.0.1:' + server.address().port,
    merchantId: 'fixture', appId: 'fixture', certificateSerial: 'fixture',
    notifyUrl: 'http://127.0.0.1/notify',
    privateKey: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey,
  } };
  const { req, store, pool, grant, seed } = await fixture(t, paymentConfig);
  assert.deepEqual((await store()).providers, ['wechat']);
  const body = { idempotencyKey: randomUUID(), provider: 'wechat', amountMinor: '100' };
  const first = await req('POST', 'topups', body);
  assert.equal(first.statusCode, 200, first.body);
  const payment = first.json();
  assert.equal(payment.checkoutSession.codeUrl, 'weixin://wxpay/bizpayurl?pr=localfixture');
  assert.equal(merchantOrder, payment.id.replaceAll('-', ''));
  assert.deepEqual((await req('POST', 'topups', body)).json(), payment);
  assert.equal((await req('POST', 'topups', { ...body, amountMinor: '101' })).statusCode, 409);
  assert.equal((await req('POST', 'topups', { ...body, provider: 'alipay' })).statusCode, 503);
  await settlePayment(pool, { paymentOrderId: payment.id, provider: 'wechat', merchant: 'fixture', providerTradeNo: 'local',
    amountMinor: '100', region: 'cn', currency: 'CNY' });
  const settled = (await req('GET', 'topups/' + payment.id)).json();
  assert.equal(settled.status, 'succeeded');
  assert.equal(settled.checkoutSession, null);
  assert.equal((await store()).wallet.availableMinor, '100');
  assert.deepEqual((await store()).orders, []);
  grant.appId = (await seed('Other fixture')).app.id;
  assert.equal((await req('GET', 'topups/' + payment.id)).statusCode, 404);
  assert.deepEqual((await store()).topups, []);
});

test('enterprise subscription totals, retry quantity, permissions and seat grants', async t => {
  const { pool, grant, store, checkout, input } = await fixture(t);
  const accountId = randomUUID();
  await pool.query("INSERT INTO accounts VALUES ($1,'enterprise','Team',$2)", [accountId, grant.userId]);
  await pool.query("INSERT INTO enterprise_members (account_id,user_id,role,can_purchase) VALUES ($1,$2,'admin',true)", [accountId, grant.userId]);
  await pool.query(`INSERT INTO commerce_versions
    (id,version_code,app_id,account_kind,region,currency,effective_at,cards_snapshot,change_summary,published_by)
    SELECT $1,'enterprise-fixture',app_id,'enterprise',region,currency,statement_timestamp(),cards_snapshot,'fixture',published_by
    FROM commerce_versions WHERE id = $2`, [randomUUID(), input.versionId]);
  grant.accountId = accountId;
  const body = { ...input, versionId: (await store()).catalog.versionId, quantity: 3 };
  await pool.query('UPDATE wallet_accounts SET available_minor = 1000 WHERE account_id = $1', [accountId]);
  const first = await checkout(body);
  assert.equal(first.statusCode, 201, first.body);
  assert.equal(first.json().order.paidMinor, '300');
  assert.equal((await checkout({ ...body, quantity: 2 })).json().error, 'idempotency_conflict');
  assert.equal((await checkout(body)).statusCode, 200);
  await processPendingOutbox(pool);
  const granted = await store();
  assert.equal(granted.memberships[0].seatCount, 3);
  assert.equal(granted.credits.availableUnits, '9000000');
  assert.equal(granted.wallet.availableMinor, '700');
  await pool.query('UPDATE enterprise_members SET can_purchase = false WHERE account_id = $1', [accountId]);
  assert.equal((await checkout(body)).statusCode, 403);
});

test('personal upgrade uses a live quote, full wallet charge and one old-plan credit', async t => {
  const { pool, grant, req, checkout, store, input } = await fixture(t);
  await pool.query('UPDATE wallet_accounts SET available_minor = 1000');
  assert.equal((await checkout(input)).statusCode, 201);
  await processPendingOutbox(pool);
  await applyDeclarativeSeed(pool, {
    appName: 'Device fixture', appDescription: 'fixture', redirectUris: ['https://example.test/callback'],
    operatorUserId: grant.userId, region: 'cn', currency: 'CNY',
    personalCards: [{ tierId: 'premium', tierRank: 30, productType: 'membership', display: { name: 'Premium', benefits: [] },
      rule: { priceMinor: 250, billingCycle: 'monthly', baseCredits: 8, bonusCredits: 0 } }],
  });
  const target = { tierId: 'premium', versionId: (await store()).catalog.versionId };
  const response = await req('POST', 'checkout', { ...target, operation: 'quote' });
  assert.equal(response.statusCode, 200, response.body);
  const { oldSubscriptionId, estimatedReturnMinor, priceMinor } = response.json().quote;
  assert.equal(estimatedReturnMinor, '100');
  assert.equal(priceMinor, '250');
  const body = { ...target, upgrade: { oldSubscriptionId, estimatedReturnMinor }, idempotencyKey: randomUUID() };
  assert.equal((await checkout({ ...body, upgrade: { oldSubscriptionId, estimatedReturnMinor: '1' } })).json().error, 'quote_changed');
  const first = await checkout(body);
  assert.equal(first.statusCode, 201, first.body);
  assert.equal(first.json().order.status, 'fulfilled');
  assert.equal((await checkout(body)).json().order.id, first.json().order.id);
  const snapshot = await store();
  assert.equal(snapshot.orders.length, 2);
  assert.equal(snapshot.wallet.availableMinor, '750');
  assert.equal(snapshot.credits.availableUnits, '8000000');
  assert.deepEqual(snapshot.memberships.filter(m => m.current).map(m => m.name), ['Premium']);
});

test('store returns the published SuperWagie catalog descriptions, perks and eligibility', async t => {
  const { pool, grant, store } = await fixture(t);
  const { seedSuperWagie } = await import('../src/seed/superwagie.js');
  const { app } = await seedSuperWagie(pool, { operatorUserId: grant.userId, region: 'cn', currency: 'CNY' });
  grant.appId = app.id;
  const { catalog } = await store();
  const pro = catalog.cards.find(card => card.tierId === 'pro_monthly');
  assert.equal(pro.display.description, '每月发放订阅积分');
  assert.deepEqual(pro.display.benefits, ['每月 2,000 基础积分 + 2,000 限时赠送积分', '本期积分在月度周期结束时到期', '全五类云 API 模型目录接入']);
  assert.equal(pro.rule.priceMinor, 9900);
  assert.equal(pro.rule.recurringPriceMinor, 7000);
  assert.equal(pro.rule.bonusCredits, 2000);
  const personalPack = catalog.cards.find(card => card.tierId === 'pack_1000');
  assert.equal(personalPack.rule.priceMinor, 5000);
  assert.equal(personalPack.rule.validMonths, 1);
  assert.equal(personalPack.rule.packEligibility, 'active_member');

  const enterpriseId = randomUUID();
  await pool.query("INSERT INTO accounts VALUES ($1, 'enterprise', 'Team', $2)", [enterpriseId, grant.userId]);
  await pool.query("INSERT INTO enterprise_members (account_id, user_id, role) VALUES ($1, $2, 'owner')", [enterpriseId, grant.userId]);
  grant.accountId = enterpriseId;
  const enterpriseCards = (await store()).catalog.cards;
  assert.equal(enterpriseCards.find(card => card.tierId === 'ent_monthly').rule.priceMinor, 19800);
  const enterprisePack = enterpriseCards.find(card => card.tierId === 'ent_pack_10000');
  assert.equal(enterprisePack.rule.priceMinor, 48000);
  assert.equal(enterprisePack.rule.validMonths, 6);
  assert.equal(enterprisePack.rule.packEligibility, 'active_member');
});
