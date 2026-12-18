import assert from 'node:assert/strict';
import { randomUUID, generateKeyPairSync, sign } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import Fastify from 'fastify';
import pg from 'pg';
import { migrateDatabase } from '../src/database.js';
import { applyDeclarativeSeed } from '../src/seed/apply-seed.js';
import { registerDeviceCommerce } from '../src/device-commerce.js';
import { processRenewalCycle } from '../src/billing/subscriptions.js';
import { processPendingOutbox } from '../src/billing/orders.js';
import { registerPaymentRoutes } from '../src/payments/index.js';
import { prepareDeviceTopup } from '../src/payments/device-topups.js';
import { createPaymentOrder, settlePayment } from '../src/billing/wallet.js';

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
        rule: { priceMinor: 100, billingCycle: 'monthly', baseCredits: 2, bonusCredits: 1, entitlementKeys: ['quota:max_spaces=8'] } },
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
    req.deviceGrant = { ...grant, lockForWrite: async () => {} };
  }, options);
  const portalAuth = { preHandler: async req => {
    req.auth = { userId: grant.userId, activeAccountId: grant.accountId };
  } };
  registerPaymentRoutes(app, pool, portalAuth, portalAuth, options);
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
  assert.deepEqual(fulfilled.memberships[0].entitlementKeys, ['quota:max_spaces=8']);
  assert.deepEqual(fulfilled.errors, []);
  await pool.query("UPDATE app_subscriptions SET auto_renew=true,period_end=now()+interval '2 days'");
  await processRenewalCycle(pool, { region: 'cn', currency: 'CNY' });
  await processPendingOutbox(pool);
  assert.equal((await store()).memberships[0].renewalNotice, 'upcoming_auto_renew_3d');
  await pool.query('UPDATE app_subscriptions SET auto_renew=false');
  assert.equal((await store()).memberships[0].renewalNotice, null);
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
  let calls = 0;
  const platform = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const server = createServer(async (req, res) => {
    assert.equal(req.url, '/v3/pay/transactions/native');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls++;
    merchantOrder = JSON.parse(Buffer.concat(chunks)).out_trade_no;
    const raw = JSON.stringify({ code_url: 'weixin://wxpay/bizpayurl?pr=localfixture' });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = randomUUID();
    res.writeHead(200, { 'wechatpay-serial': 'local', 'wechatpay-timestamp': timestamp, 'wechatpay-nonce': nonce,
      'wechatpay-signature': sign('RSA-SHA256', Buffer.from(`${timestamp}\n${nonce}\n${raw}\n`), platform.privateKey).toString('base64') });
    res.end(raw);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const paymentConfig = { wechat: {
    apiBaseUrl: 'http://127.0.0.1:' + server.address().port,
    merchantId: 'fixture', appId: 'fixture', certificateSerial: 'fixture', platformPublicKeys: { local: platform.publicKey },
    notifyUrl: 'http://127.0.0.1/notify',
    privateKey: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey,
  } };
  const { app, req, store, pool, grant, seed } = await fixture(t, paymentConfig);
  assert.deepEqual((await store()).providers, []);
  paymentConfig.wechat.apiV3Key = 'x'.repeat(32);
  assert.deepEqual((await store()).providers, ['wechat']);
  const body = { idempotencyKey: randomUUID(), provider: 'wechat', amountMinor: '100' };
  const [first, concurrent] = await Promise.all([req('POST', 'topups', body), req('POST', 'topups', body)]);
  assert.deepEqual(concurrent.json(), first.json());
  assert.equal(calls, 1);
  assert.equal(first.statusCode, 200, first.body);
  const payment = first.json();
  assert.equal(payment.checkoutSession.codeUrl, 'weixin://wxpay/bizpayurl?pr=localfixture');
  assert.equal(merchantOrder, payment.id.replaceAll('-', ''));
  assert.deepEqual((await req('POST', 'topups', body)).json(), payment);
  assert.equal((await req('POST', 'topups', { ...body, amountMinor: '101' })).statusCode, 409);
  assert.equal((await req('POST', 'topups', { ...body, provider: 'alipay' })).statusCode, 503);
  const portalRetry = () => app.inject({ method: 'POST', url: '/api/wallet/recharges', payload: { paymentOrderId: payment.id } });
  await pool.query("UPDATE payment_orders SET device_qr_session = jsonb_set(device_qr_session, '{expiresAt}', to_jsonb(now() - interval '1 minute')) WHERE id = $1", [payment.id]);
  const [fromPortal, fromDevice] = await Promise.all([portalRetry(), req('POST', 'topups', body)]);
  assert.equal(fromPortal.statusCode, 200, fromPortal.body);
  assert.equal(fromDevice.statusCode, 200, fromDevice.body);
  assert.equal(calls, 2);
  assert.deepEqual(fromPortal.json().checkoutSession, fromDevice.json().checkoutSession);
  assert.equal(Object.hasOwn(fromPortal.json().checkoutSession, 'merchantAppId'), false);
  paymentConfig.wechat.appId = 'different-app';
  for (const res of await Promise.all([portalRetry(), req('GET', 'topups/' + payment.id), req('POST', 'topups', body)])) {
    assert.equal(res.statusCode, 409);
    assert.equal(res.json().error, 'payment_callback_mismatch');
  }
  assert.equal(calls, 2);
  paymentConfig.wechat.appId = 'fixture';
  paymentConfig.wechat.merchantId = 'rotated';
  assert.equal((await req('POST', 'topups', body)).json().error, 'payment_callback_mismatch');
  assert.equal((await req('GET', 'topups/' + payment.id)).json().error, 'payment_callback_mismatch');
  paymentConfig.wechat.merchantId = 'fixture';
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

test('revoked enterprise recharge permission blocks QR issuance on an existing device payment', async t => {
  const { app, pool, grant, req } = await fixture(t);
  grant.accountId = randomUUID();
  await pool.query("INSERT INTO accounts VALUES ($1,'enterprise','Team',$2)", [grant.accountId, grant.userId]);
  await pool.query("INSERT INTO enterprise_members (account_id,user_id,role,can_recharge) VALUES ($1,$2,'admin',true)", [grant.accountId, grant.userId]);
  const payment = await createPaymentOrder(pool, {
    accountId: grant.accountId, initiatorUserId: grant.userId, region: 'cn', currency: 'CNY',
    provider: 'wechat', merchant: 'fixture', amountMinor: '100',
    device: { appId: grant.appId, key: randomUUID(), lockForWrite: async () => {} },
  });
  await pool.query('UPDATE enterprise_members SET can_recharge = false WHERE account_id = $1', [grant.accountId]);
  await assert.rejects(prepareDeviceTopup(pool, grant, payment.id, {}), { code: 'recharge_forbidden' });
  const read = await req('GET', 'topups/' + payment.id);
  assert.equal(read.statusCode, 403);
  assert.equal(read.json().error, 'recharge_forbidden');
  const portal = await app.inject({ method: 'POST', url: '/api/wallet/recharges', payload: { paymentOrderId: payment.id } });
  assert.equal(portal.statusCode, 403);
  assert.equal((await pool.query('SELECT device_qr_session FROM payment_orders WHERE id = $1', [payment.id])).rows[0].device_qr_session, null);
});

test('enterprise subscription totals, retry quantity, permissions and seat grants', async t => {
  const { pool, grant, store, checkout, input } = await fixture(t);
  const accountId = randomUUID();
  await pool.query("INSERT INTO accounts VALUES ($1,'enterprise','Team',$2)", [accountId, grant.userId]);
  await pool.query("INSERT INTO enterprise_members (account_id,user_id,role,can_purchase,access_tier) VALUES ($1,$2,'member',true,'paid')", [accountId, grant.userId]);
  await pool.query(`INSERT INTO commerce_versions
    (id,version_code,app_id,account_kind,region,currency,effective_at,cards_snapshot,change_summary,published_by)
    SELECT $1,'enterprise-fixture',app_id,'enterprise',region,currency,statement_timestamp(),cards_snapshot,'fixture',published_by
    FROM commerce_versions WHERE id = $2`, [randomUUID(), input.versionId]);
  grant.accountId = accountId;
  assert.equal((await store()).account.canPurchase, true);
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
  const subscriptionId = granted.memberships[0].id;
  const assignedSeats = await pool.query(
    'SELECT user_id FROM enterprise_app_seats WHERE account_id = $1 AND app_id = $2 AND subscription_id = $3',
    [accountId, grant.appId, subscriptionId],
  );
  assert.deepEqual(assignedSeats.rows.map((r) => r.user_id), [grant.userId]);
  await pool.query("UPDATE app_subscriptions SET status = 'superseded' WHERE id = $1", [subscriptionId]);
  assert.equal((await store()).account.canPurchase, true);
  await pool.query("UPDATE enterprise_members SET access_tier = 'free' WHERE account_id = $1", [accountId]);
  assert.equal((await store()).account.canPurchase, false);
  assert.equal((await checkout({ ...body, tierId: 'pack', quantity: 1, idempotencyKey: randomUUID() })).statusCode, 403);
  await pool.query("UPDATE enterprise_members SET access_tier = 'paid', can_purchase = false WHERE account_id = $1", [accountId]);
  assert.equal((await store()).account.canPurchase, false);
  assert.equal((await checkout({ ...body, idempotencyKey: randomUUID() })).statusCode, 403);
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
      rule: { priceMinor: 250, recurringPriceMinor: 210, billingCycle: 'monthly', baseCredits: 8, bonusCredits: 0 } }],
  });
  const target = { tierId: 'premium', versionId: (await store()).catalog.versionId };
  const response = await req('POST', 'checkout', { ...target, operation: 'quote' });
  assert.equal(response.statusCode, 200, response.body);
  const { oldSubscriptionId, estimatedReturnMinor, priceMinor } = response.json().quote;
  assert.equal(estimatedReturnMinor, '100');
  assert.equal(priceMinor, '250');
  const recurring = await req('POST', 'checkout', { ...target, operation: 'quote', autoRenew: true });
  assert.equal(recurring.json().quote.priceMinor, '210');
  const body = { ...target, autoRenew: true, upgrade: { oldSubscriptionId, estimatedReturnMinor }, idempotencyKey: randomUUID() };
  assert.equal((await checkout({ ...body, upgrade: { oldSubscriptionId, estimatedReturnMinor: '1' } })).json().error, 'quote_changed');
  const first = await checkout(body);
  assert.equal(first.statusCode, 201, first.body);
  assert.equal(first.json().order.status, 'fulfilled');
  assert.equal((await checkout(body)).json().order.id, first.json().order.id);
  assert.equal((await checkout({ ...body, autoRenew: false })).json().error, 'idempotency_conflict');
  const snapshot = await store();
  assert.equal(snapshot.orders.length, 2);
  assert.equal(snapshot.wallet.availableMinor, '790');
  assert.equal(snapshot.credits.availableUnits, '8000000');
  assert.deepEqual(snapshot.memberships.filter(m => m.current).map(m => m.name), ['Premium']);
});

test('store returns the published SuperWagie catalog descriptions, perks and eligibility', async t => {
  const { pool, grant, store, checkout } = await fixture(t);
  const { seedSuperWagie } = await import('../src/seed/superwagie.js');
  const { app } = await seedSuperWagie(pool, { operatorUserId: grant.userId, region: 'cn', currency: 'CNY' });
  grant.appId = app.id;
  const { catalog } = await store();
  const pro = catalog.cards.find(card => card.tierId === 'pro_monthly');
  assert.equal(pro.display.description, '每月发放订阅积分');
  assert.deepEqual(pro.display.benefits, ['每月 2,000 基础积分 + 800 限时赠送积分', '本期积分在月度周期结束时到期', '全五类云 API 模型目录接入']);
  assert.equal(pro.rule.priceMinor, 9900);
  assert.equal(pro.rule.recurringPriceMinor, 7000);
  assert.equal(pro.rule.baseCredits, 2000);
  assert.equal(pro.rule.bonusCredits, 800);
  const personalPacks = catalog.cards.filter(card => card.productType === 'credit_pack');
  assert.deepEqual(personalPacks.map(card => ({
    tierId: card.tierId,
    packCredits: card.rule.packCredits,
    priceMinor: card.rule.priceMinor,
    memberPriceMinor: card.rule.memberPriceMinor ?? null,
    validMonths: card.rule.validMonths,
    packEligibility: card.rule.packEligibility,
  })), [
    { tierId: 'pack_200', packCredits: 200, priceMinor: 1000, memberPriceMinor: null, validMonths: 1, packEligibility: 'any_user' },
    { tierId: 'pack_1000', packCredits: 1000, priceMinor: 5000, memberPriceMinor: null, validMonths: 1, packEligibility: 'any_user' },
    { tierId: 'pack_5000', packCredits: 5000, priceMinor: 25000, memberPriceMinor: 22000, validMonths: 1, packEligibility: 'any_user' },
    { tierId: 'pack_10000', packCredits: 10000, priceMinor: 50000, memberPriceMinor: 42000, validMonths: 1, packEligibility: 'any_user' },
  ]);

  await pool.query('UPDATE wallet_accounts SET available_minor = 100000 WHERE account_id = $1', [grant.accountId]);
  const nonMemberPack = await checkout({ tierId: 'pack_5000', versionId: catalog.versionId, idempotencyKey: randomUUID() });
  assert.equal(nonMemberPack.statusCode, 201);
  assert.equal(nonMemberPack.json().order.paidMinor, '25000');

  const input = { tierId: 'pro_monthly', versionId: catalog.versionId, autoRenew: true, idempotencyKey: randomUUID() };
  assert.equal((await checkout(input)).json().order.paidMinor, '7000');
  assert.equal((await checkout({ ...input, autoRenew: false })).json().error, 'idempotency_conflict');
  await processPendingOutbox(pool);
  const { rows: [sub] } = await pool.query('SELECT auto_renew, authorized_renew_price_minor FROM app_subscriptions WHERE account_id = $1', [grant.accountId]);
  assert.deepEqual(sub, { auto_renew: true, authorized_renew_price_minor: '7000' });

  const memberPack = await checkout({ tierId: 'pack_5000', versionId: catalog.versionId, idempotencyKey: randomUUID() });
  assert.equal(memberPack.statusCode, 201);
  assert.equal(memberPack.json().order.paidMinor, '22000');
  const memberLargePack = await checkout({ tierId: 'pack_10000', versionId: catalog.versionId, idempotencyKey: randomUUID() });
  assert.equal(memberLargePack.statusCode, 201);
  assert.equal(memberLargePack.json().order.paidMinor, '42000');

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

test('credit_pack checkout blocks rapid duplicate charges across fresh idempotency keys while preserving idempotent replay', async t => {
  const { pool, grant, store, checkout } = await fixture(t);
  const { createCheckout } = await import('../src/billing/orders.js');
  await pool.query('UPDATE wallet_accounts SET available_minor = 1000 WHERE account_id = $1', [grant.accountId]);
  const { catalog } = await store();

  // First device checkout for credit_pack succeeds
  const firstKey = randomUUID();
  const first = await checkout({ tierId: 'pack', versionId: catalog.versionId, idempotencyKey: firstKey });
  assert.equal(first.statusCode, 201, first.body);
  assert.equal((await store()).wallet.availableMinor, '950');

  // Replaying with the SAME idempotencyKey returns 200 duplicate without debiting again
  const replay = await checkout({ tierId: 'pack', versionId: catalog.versionId, idempotencyKey: firstKey });
  assert.equal(replay.statusCode, 200, replay.body);
  assert.equal(replay.json().order.id, first.json().order.id);
  assert.equal((await store()).wallet.availableMinor, '950');

  // Rapid second click with a NEW idempotencyKey is blocked (409 duplicate_checkout_cooldown)
  const rapidSecond = await checkout({ tierId: 'pack', versionId: catalog.versionId, idempotencyKey: randomUUID() });
  assert.equal(rapidSecond.statusCode, 409, rapidSecond.body);
  assert.equal(rapidSecond.json().error, 'duplicate_checkout_cooldown');
  assert.equal(rapidSecond.json().recentOrderId, first.json().order.id);
  assert.ok(rapidSecond.json().retryAfterSeconds >= 1);
  assert.equal((await store()).wallet.availableMinor, '950');

  // Even after outbox fulfills the order, a fresh key within the 15s cooldown is still blocked
  await processPendingOutbox(pool);
  const stillInCooldown = await checkout({ tierId: 'pack', versionId: catalog.versionId, idempotencyKey: randomUUID() });
  assert.equal(stillInCooldown.statusCode, 409, stillInCooldown.body);
  assert.equal(stillInCooldown.json().error, 'duplicate_checkout_cooldown');
  assert.equal((await store()).wallet.availableMinor, '950');

  // After the cooldown window passes and previous order is fulfilled, a new purchase succeeds
  await pool.query("UPDATE commerce_orders SET created_at = statement_timestamp() - interval '20 seconds' WHERE id = $1", [first.json().order.id]);
  const afterCooldown = await checkout({ tierId: 'pack', versionId: catalog.versionId, idempotencyKey: randomUUID() });
  assert.equal(afterCooldown.statusCode, 201, afterCooldown.body);
  assert.notEqual(afterCooldown.json().order.id, first.json().order.id);
  assert.equal((await store()).wallet.availableMinor, '900');

  // Portal checkout also supports idempotencyKey replay & conflict detection, plus duplicate cooldown
  await processPendingOutbox(pool);
  await pool.query("UPDATE commerce_orders SET created_at = statement_timestamp() - interval '20 seconds' WHERE id = $1", [afterCooldown.json().order.id]);
  const portalKey = randomUUID();
  const portalFirst = await createCheckout(pool, {
    accountId: grant.accountId,
    userId: grant.userId,
    region: 'cn',
    currency: 'CNY',
    input: { appId: grant.appId, versionId: catalog.versionId, tierId: 'pack', quantity: 1, orderType: 'credit_pack', idempotencyKey: portalKey },
  });
  assert.equal(Boolean(portalFirst.duplicate), false);
  assert.equal(portalFirst.wallet.availableMinor, '850');

  const portalReplay = await createCheckout(pool, {
    accountId: grant.accountId,
    userId: grant.userId,
    region: 'cn',
    currency: 'CNY',
    input: { appId: grant.appId, versionId: catalog.versionId, tierId: 'pack', quantity: 1, orderType: 'credit_pack', idempotencyKey: portalKey },
  });
  assert.equal(portalReplay.duplicate, true);
  assert.equal(portalReplay.order.id, portalFirst.order.id);
  assert.equal((await store()).wallet.availableMinor, '850');

  await assert.rejects(() => createCheckout(pool, {
    accountId: grant.accountId,
    userId: grant.userId,
    region: 'cn',
    currency: 'CNY',
    input: { appId: grant.appId, versionId: catalog.versionId, tierId: 'pack', quantity: 2, orderType: 'credit_pack', idempotencyKey: portalKey },
  }), (err) => err.code === 'idempotency_conflict' && err.status === 409);

  await assert.rejects(() => createCheckout(pool, {
    accountId: grant.accountId,
    userId: grant.userId,
    region: 'cn',
    currency: 'CNY',
    input: { appId: grant.appId, versionId: catalog.versionId, tierId: 'pack', quantity: 1, orderType: 'credit_pack', idempotencyKey: randomUUID() },
  }), (err) => err.code === 'duplicate_checkout_cooldown' && err.status === 409);
  assert.equal((await store()).wallet.availableMinor, '850');
});
