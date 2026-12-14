import { mockExperience, startLogin } from '../test-support/experience.js';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { computeUpgradeProration } from '../src/billing/upgrade.js';
import { computeSeatExpansionProration } from '../src/billing/subscriptions.js';
import { seedDocFlow } from '../src/seed/docflow.js';
import { seedSuperWagie } from '../src/seed/superwagie.js';

async function testDatabase(t) {
  const connectionString = process.env.UNIHUB_TEST_DATABASE_URL;
  assert.ok(connectionString, 'set UNIHUB_TEST_DATABASE_URL to a dedicated PostgreSQL test database');
  const control = new pg.Pool({ connectionString });
  const schema = `unihub_2c_${randomBytes(8).toString('hex')}`;
  await control.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({ connectionString, options: `-c search_path=${schema}` });
  t.after(async () => {
    await pool.end();
    try { await control.query(`DROP SCHEMA ${schema} CASCADE`); }
    finally { await control.end(); }
  });
  return pool;
}

async function fixture(t, { region = 'cn', currency = 'CNY' } = {}) {
  const pool = await testDatabase(t);
  const clientId = 'unihub-2c-test';
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
  let attempt;
  let issuer;
  let subject = 'operator';
  const experience = mockExperience((url) => { attempt = url; }, 'valid-code');
  const provider = createServer(async (request, response) => {
    if (await experience(request, response)) return;
    const send = (status, value) => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(value));
    };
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
        nonce: attempt.searchParams.get('nonce'), name: subject, email: `${subject}@example.test`,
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

  const app = await buildApp({
    origin: new URL('http://127.0.0.1:14000'), issuer: new URL(issuer), clientId,
    clientSecret: 'fixture-client-secret', sessionKey: randomBytes(32),
    pool, region, currency, operatorSubjects: new Set(['operator']),
  });
  t.after(() => app.close());

  async function signIn(userSubject) {
    subject = userSubject;
    const loginRes = await startLogin(app, '/login');
    const loginCookie = loginRes.cookies[0];
    const cbRes = await app.inject({
      url: loginRes.headers.location,
      cookies: { [loginCookie.name]: loginCookie.value },
    });
    const sessionCookie = cbRes.cookies[0];
    const cookies = { [sessionCookie.name]: sessionCookie.value };
    const sessionRes = await app.inject({ url: '/api/session', cookies });
    return { cookies, ...sessionRes.json() };
  }

  function req(session, method, url, payload) {
    return app.inject({
      method, url, cookies: session.cookies, payload,
      headers: method === 'GET' ? {} : { 'x-csrf-token': session.csrf },
    });
  }

  async function topUp(session, amountMinor, tradeNo) {
    const pay = await req(session, 'POST', '/api/wallet/recharges', { amountMinor });
    assert.equal(pay.statusCode, 201, pay.body);
    const settle = await req(session, 'POST', `/api/wallet/payment-orders/${pay.json().paymentOrder.id}/sandbox-settle`, {
      providerTradeNo: tradeNo,
    });
    assert.equal(settle.statusCode, 200, settle.body);
    return settle.json().wallet;
  }

  return { app, pool, signIn, req, topUp };
}

test('month-end billing clamps to February and retains the original yearly grant day', async t => {
  const ctx = await fixture(t);
  const operator = await ctx.signIn('operator');
  const { app } = await seedSuperWagie(ctx.pool, { operatorUserId: operator.user.id, region: 'cn', currency: 'CNY' });
  const customer = await ctx.signIn('month-end');
  await ctx.topUp(customer, 200000, 'month-end-funds');
  const buy = await ctx.req(customer, 'POST', '/api/billing/checkout', { appId: app.id, tierId: 'pro_yearly', autoRenew: true });
  assert.equal(buy.statusCode, 201, buy.body);
  await ctx.req(operator, 'POST', '/api/internal/billing/outbox/process', {});
  const { rows: [sub] } = await ctx.pool.query(`UPDATE app_subscriptions
    SET period_start = '2032-01-31 12:30:00+00', period_end = '2033-01-31 12:30:00+00'
    WHERE account_id = $1 RETURNING id`, [customer.activeAccountId]);
  const run = async now => (await ctx.req(operator, 'POST', '/api/internal/billing/renewals/process', { now })).json();
  assert.deepEqual((await run('2032-02-29T12:29:59Z')).monthlyGrants, []);
  assert.deepEqual((await run('2032-02-29T12:30:00Z')).monthlyGrants, [{ subscriptionId: sub.id, cycleIndex: 1 }]);
  assert.deepEqual((await run('2032-03-30T12:30:00Z')).monthlyGrants, []);
  assert.deepEqual((await run('2032-03-31T12:30:00Z')).monthlyGrants, [{ subscriptionId: sub.id, cycleIndex: 2 }]);
  const grants = await ctx.pool.query(`SELECT DISTINCT expires_at FROM credit_batches
    WHERE subscription_id = $1 AND grant_cycle_index IN (1,2) ORDER BY expires_at`, [sub.id]);
  assert.deepEqual(grants.rows.map(r => r.expires_at.toISOString()), ['2032-03-31T12:30:00.000Z', '2032-04-30T12:30:00.000Z']);
  await ctx.pool.query('UPDATE app_subscriptions SET current_grant_cycle_index=11 WHERE id=$1', [sub.id]);
  const { renewed: [next] } = await run('2033-01-31T12:30:00Z');
  const nextGrant = await ctx.pool.query('SELECT expires_at FROM credit_batches WHERE subscription_id=$1', [next.newSubscriptionId]);
  assert.equal(nextGrant.rows[0].expires_at.toISOString(), '2033-02-28T12:30:00.000Z');
});

test('Stage 2c (2c-1): 升级折算 3 组精算用例 (¥0 / ¥588 / 连续 A→B→C ¥99 & ¥149.25) 与在途预扣自动补返', async (t) => {
  // 1. Exact pure integer proration checks matching docs/architecture.md
  assert.equal(computeUpgradeProration({
    paidMinor: 9900n, refundedMinor: 0n, months: 1, currentCycleIndex: 0,
    baseGrantedUnits: 2000_000_000n, baseConsumedUnits: 2000_000_000n,
  }).returnMinor, 0n);

  assert.equal(computeUpgradeProration({
    paidMinor: 67200n, refundedMinor: 0n, months: 12, currentCycleIndex: 1,
    baseGrantedUnits: 2000_000_000n, baseConsumedUnits: 1000_000_000n,
  }).returnMinor, 58800n);

  assert.equal(computeUpgradeProration({
    paidMinor: 19900n, refundedMinor: 0n, months: 1, currentCycleIndex: 0,
    baseGrantedUnits: 5000_000_000n, baseConsumedUnits: 1250_000_000n,
  }).returnMinor, 14925n);

  const ctx = await fixture(t);
  const operator = await ctx.signIn('operator');
  const { app: swApp } = await seedSuperWagie(ctx.pool, {
    operatorUserId: operator.user.id, region: 'cn', currency: 'CNY',
  });

  // --- Scenario A: ¥99 monthly -> consume all 2000M base -> upgrade Max returns ¥0 ---
  const buyerA = await ctx.signIn('buyer-case-a');
  await ctx.topUp(buyerA, 9900 + 19900, 'topup-a');
  await ctx.req(buyerA, 'POST', '/api/billing/checkout', { appId: swApp.id, tierId: 'pro_monthly', quantity: 1 });
  await ctx.req(operator, 'POST', '/api/internal/billing/outbox/process', {});

  const hA = await ctx.req(buyerA, 'POST', '/api/billing/credits/holds', {
    appId: swApp.id, requestId: 'a-use-2000', authorizedUnits: '2000000000', pricingSnapshot: { model: 'm' },
  });
  await ctx.req(operator, 'POST', `/api/billing/credits/holds/${hA.json().hold.id}/settle`, { settledUnits: '2000000000' });

  const upgA = await ctx.req(buyerA, 'POST', '/api/billing/upgrades', { appId: swApp.id, targetTierId: 'max_monthly' });
  assert.equal(upgA.statusCode, 201, upgA.body);
  assert.equal(upgA.json().returnedMinor, '0');
  assert.equal(upgA.json().finalized, true);

  // --- Scenario B: ¥672 yearly -> advance 1 month, consume 1000M base -> upgrade Max returns ¥588 (58800分) ---
  const buyerB = await ctx.signIn('buyer-case-b');
  await ctx.topUp(buyerB, 67200 + 19900, 'topup-b');
  await ctx.req(buyerB, 'POST', '/api/billing/checkout', { appId: swApp.id, tierId: 'pro_yearly', quantity: 1, autoRenew: true });
  await ctx.req(operator, 'POST', '/api/internal/billing/outbox/process', {});

  // Advance clock by 32 days past period_start so renewal processor grants cycle 1 (month 2)
  await ctx.pool.query(
    "UPDATE app_subscriptions SET period_start = period_start - interval '32 days' WHERE account_id = $1",
    [buyerB.activeAccountId],
  );
  // Mark cycle 0 expired so cycle 1 base batch is used
  await ctx.pool.query(
    "UPDATE credit_batches SET expires_at = statement_timestamp() - interval '1 hour' WHERE account_id = $1 AND grant_cycle_index = 0",
    [buyerB.activeAccountId],
  );
  const grantRes = await ctx.req(operator, 'POST', '/api/internal/billing/renewals/process', {});
  assert.equal(grantRes.statusCode, 200, grantRes.body);
  assert.equal(grantRes.json().monthlyGrants.length, 1);

  const hB = await ctx.req(buyerB, 'POST', '/api/billing/credits/holds', {
    appId: swApp.id, requestId: 'b-use-1000', authorizedUnits: '1000000000', pricingSnapshot: { model: 'm' },
  });
  assert.equal(hB.statusCode, 201, hB.body);
  await ctx.req(operator, 'POST', `/api/billing/credits/holds/${hB.json().hold.id}/settle`, { settledUnits: '1000000000' });

  const upgB = await ctx.req(buyerB, 'POST', '/api/billing/upgrades', { appId: swApp.id, targetTierId: 'max_monthly' });
  assert.equal(upgB.statusCode, 201, upgB.body);
  assert.equal(upgB.json().returnedMinor, '58800');
  assert.equal(upgB.json().wallet.availableMinor, '58800');

  // With credits left, show the last plan the member used, even if the earlier yearly plan ended later.
  await ctx.pool.query("UPDATE app_subscriptions SET status = 'expired' WHERE account_id = $1 AND status = 'active'", [buyerB.activeAccountId]);
  const overview = await ctx.req(buyerB, 'GET', '/api/billing/overview');
  assert.equal(overview.statusCode, 200, overview.body);
  const latest = overview.json().products.find(product => product.id === swApp.id).subscription;
  assert.equal(latest.planName, 'Max 月付');
  assert.equal(latest.status, 'expired');

  // --- Scenario C: Continuous A(¥99) + sooner-expiring credit_pack -> B(¥199) -> C(¥999) ---
  const buyerC = await ctx.signIn('buyer-case-c');
  await ctx.topUp(buyerC, 9900 + 5000 + 19900 + 99900, 'topup-c');
  await ctx.req(buyerC, 'POST', '/api/billing/checkout', { appId: swApp.id, tierId: 'pro_monthly', quantity: 1 });
  await ctx.req(operator, 'POST', '/api/internal/billing/outbox/process', {});
  await ctx.req(buyerC, 'POST', '/api/billing/checkout', { appId: swApp.id, tierId: 'pack_1000', quantity: 1 });
  await ctx.req(operator, 'POST', '/api/internal/billing/outbox/process', {});

  // Set credit_pack to expire in 10 days (sooner than monthly plan's 30 days)
  await ctx.pool.query(
    "UPDATE credit_batches SET expires_at = statement_timestamp() + interval '10 days' WHERE account_id = $1 AND source_type = 'credit_pack'",
    [buyerC.activeAccountId],
  );
  const hPack = await ctx.req(buyerC, 'POST', '/api/billing/credits/holds', {
    appId: swApp.id, requestId: 'c-use-pack-800', authorizedUnits: '800000000', pricingSnapshot: { model: 'm' },
  });
  await ctx.req(operator, 'POST', `/api/billing/credits/holds/${hPack.json().hold.id}/settle`, { settledUnits: '800000000' });

  // Upgrade A -> B: A base untouched (sooner pack consumed first!), returns full ¥99 (9900) and keeps remaining 200M pack!
  const upgAB = await ctx.req(buyerC, 'POST', '/api/billing/upgrades', { appId: swApp.id, targetTierId: 'max_monthly' });
  assert.equal(upgAB.statusCode, 201, upgAB.body);
  assert.equal(upgAB.json().returnedMinor, '9900');

  // Consume remaining 200M pack + 1000M of B's 4000M base (= 1200M total), proving pack expired earlier and stays valid across upgrade
  const hBQuarter = await ctx.req(buyerC, 'POST', '/api/billing/credits/holds', {
    appId: swApp.id, requestId: 'c-use-quarter-b', authorizedUnits: '1200000000', pricingSnapshot: { model: 'm' },
  });
  assert.equal(hBQuarter.statusCode, 201, hBQuarter.body);
  await ctx.req(operator, 'POST', `/api/billing/credits/holds/${hBQuarter.json().hold.id}/settle`, { settledUnits: '1200000000' });

  // Upgrade B -> C: B paid ¥199 and used 1/4 of base -> returns ¥149.25 (14925分)
  const upgBC = await ctx.req(buyerC, 'POST', '/api/billing/upgrades', { appId: swApp.id, targetTierId: 'ultra_monthly' });
  assert.equal(upgBC.statusCode, 201, upgBC.body);
  assert.equal(upgBC.json().returnedMinor, '14925');

  // --- Scenario D: Upgrade while hold in-flight -> conservative return first -> automatic post-settle adjustment ---
  const buyerD = await ctx.signIn('buyer-case-d');
  const initial = await ctx.req(operator, 'POST', manual, posting(buyerD.activeAccountId, 'compensation', '9900'));
  assert.equal(initial.statusCode, 201, initial.body);
  await ctx.topUp(buyerD, 19900, 'topup-d');
  await ctx.req(buyerD, 'POST', '/api/billing/checkout', { appId: swApp.id, tierId: 'pro_monthly', quantity: 1 });
  await ctx.req(operator, 'POST', '/api/internal/billing/outbox/process', {});

  const hD = await ctx.req(buyerD, 'POST', '/api/billing/credits/holds', {
    appId: swApp.id, requestId: 'd-inflight-1500', authorizedUnits: '1500000000', pricingSnapshot: { model: 'm' },
  });
  assert.equal(hD.statusCode, 201);

  const upgD = await ctx.req(buyerD, 'POST', '/api/billing/upgrades', { appId: swApp.id, targetTierId: 'max_monthly' });
  assert.equal(upgD.statusCode, 201, upgD.body);
  assert.equal(upgD.json().finalized, false);
  // Conservative return: (9900 * (2000 - 1500)) / 2000 = 2475
  assert.equal(upgD.json().returnedMinor, '2475');

  // Now settle the old in-flight hold for only 500M (1000M released) -> auto adjusts wallet up to R_final = 7425 (+4950)
  const settleD = await ctx.req(operator, 'POST', `/api/billing/credits/holds/${hD.json().hold.id}/settle`, {
    settledUnits: '500000000',
  });
  assert.equal(settleD.statusCode, 200);
  const restored = (await ctx.req(buyerD, 'GET', '/api/wallet')).json().wallet;
  assert.equal(restored.availableMinor, '7425');
  assert.equal(restored.compensationMinor, '7425');

  const { rows: [upgRowD] } = await ctx.pool.query(
    'SELECT returned_so_far_minor, finalized_at FROM subscription_upgrades WHERE id = $1', [upgD.json().upgradeId],
  );
  assert.equal(upgRowD.returned_so_far_minor, '7425');
  assert.ok(upgRowD.finalized_at);

  const recon = await ctx.req(operator, 'GET', '/api/admin/billing/reconciliation');
  assert.equal(recon.json().ok, true);
});

test('Stage 2c (2c-2 & 2c-3): 企业增席补差、预约降档/减席与取消、3日续费提醒与涨价停扣重授权、DocFlow AI 纯配置复用', async (t) => {
  // Verify exact integer math for mid-cycle seat expansion
  const seatCalc = computeSeatExpansionProration({
    deltaSeats: 2,
    unitMonthMinor: 14900n,
    baseCreditsPerSeat: 3000,
    bonusCreditsPerSeat: 500,
    tCur: 1000n,
    tRem: 500n,
    mFuture: 0n,
  });
  assert.equal(seatCalc.deltaMinor, 14900n); // 2 * 14900 * 0.5
  assert.equal(seatCalc.baseUnits, 3000_000_000n);
  assert.equal(seatCalc.bonusUnits, 500_000_000n);

  const ctx = await fixture(t);
  const operator = await ctx.signIn('operator');
  await seedSuperWagie(ctx.pool, { operatorUserId: operator.user.id, region: 'cn', currency: 'CNY' });
  const { app: dfApp } = await seedDocFlow(ctx.pool, { operatorUserId: operator.user.id, region: 'cn', currency: 'CNY' });

  // 2c-3: DocFlow AI enterprise & personal flows run purely from declarative seed config
  const entOwner = await ctx.signIn('df-ent-owner');
  const entId = (await ctx.req(entOwner, 'POST', '/api/accounts/enterprises', { name: 'DocFlow Corp' })).json().accountId;
  await ctx.req(entOwner, 'POST', '/api/session/account', { accountId: entId });
  await ctx.topUp(entOwner, 200000, 'df-ent-topup');

  // Subscribe 2 enterprise seats on DocFlow (¥119/seat = 23800)
  const subEntRes = await ctx.req(entOwner, 'POST', '/api/billing/checkout', {
    appId: dfApp.id, tierId: 'ent_seat_monthly', quantity: 2, autoRenew: true,
  });
  assert.equal(subEntRes.statusCode, 201, subEntRes.body);
  await ctx.req(operator, 'POST', '/api/internal/billing/outbox/process', {});

  const entSub = (await ctx.req(entOwner, 'GET', '/api/billing/subscriptions')).json().subscriptions[0];
  assert.equal(entSub.seatCount, 2);
  assert.equal(entSub.autoRenew, true);

  // Only the dedicated expansion flow can price the remaining part of a period.
  const legacy = await ctx.req(entOwner, 'POST', '/api/billing/checkout', {
    appId: dfApp.id, tierId: 'ent_seat_monthly', quantity: 1, orderType: 'seat_expand',
  });
  assert.equal(legacy.statusCode, 409, legacy.body);
  assert.equal(legacy.json().error, 'seat_expansion_required');

  // Quote & execute +2 seat expansion -> wallet deducted & enterprise credit pool increased proportionally
  const quoteRes = await ctx.req(entOwner, 'POST', `/api/billing/subscriptions/${entSub.id}/seats/expand-quote`, {
    deltaSeats: 2,
  });
  assert.equal(quoteRes.statusCode, 200, quoteRes.body);
  assert.ok(BigInt(quoteRes.json().deltaMinor) > 0n);

  const expRes = await ctx.req(entOwner, 'POST', `/api/billing/subscriptions/${entSub.id}/seats/expand`, {
    deltaSeats: 2,
  });
  assert.equal(expRes.statusCode, 201, expRes.body);
  assert.equal(expRes.json().subscription.seatCount, 4);
  assert.ok(BigInt(expRes.json().grantedBaseUnits) > 0n);

  // Schedule seat reduction to 2 seats at period_end, then cancel it
  const schedRes = await ctx.req(entOwner, 'PUT', `/api/billing/subscriptions/${entSub.id}/scheduled-change`, {
    targetTierId: 'ent_seat_monthly', targetSeatCount: 2,
  });
  assert.equal(schedRes.statusCode, 200);
  assert.equal(schedRes.json().subscription.scheduledChange.targetSeatCount, 2);

  const cancelSched = await ctx.req(entOwner, 'DELETE', `/api/billing/subscriptions/${entSub.id}/scheduled-change`, {});
  assert.equal(cancelSched.statusCode, 200);
  assert.equal(cancelSched.json().subscription.scheduledChange, null);
  const scheduled = await ctx.req(entOwner, 'PUT', `/api/billing/subscriptions/${entSub.id}/scheduled-change`, {
    targetTierId: 'ent_seat_monthly', targetSeatCount: 2,
  });
  assert.equal(scheduled.statusCode, 200);
  const off = await ctx.req(entOwner, 'PUT', `/api/billing/subscriptions/${entSub.id}/auto-renew`, { autoRenew: false });
  assert.equal(off.json().subscription.scheduledChange, null);

  // Personal DocFlow subscription: OCR pack expires sooner & is consumed first + upgrade + renewal price-increase protection
  const dfUser = await ctx.signIn('df-personal');
  await ctx.topUp(dfUser, 5900 + 2200 + 12900 + 50000, 'df-personal-topup');
  await ctx.req(dfUser, 'POST', '/api/billing/checkout', {
    appId: dfApp.id, tierId: 'standard_monthly', quantity: 1, autoRenew: true,
  });
  await ctx.req(operator, 'POST', '/api/internal/billing/outbox/process', {});
  await ctx.req(dfUser, 'POST', '/api/billing/checkout', {
    appId: dfApp.id, tierId: 'ocr_pack', quantity: 1,
  });
  await ctx.req(operator, 'POST', '/api/internal/billing/outbox/process', {});

  // Set ocr_pack expiry to 20 days -> consumes from pack before monthly plan
  await ctx.pool.query(
    "UPDATE credit_batches SET expires_at = statement_timestamp() + interval '20 days' WHERE account_id = $1 AND source_type = 'credit_pack'",
    [dfUser.activeAccountId],
  );
  const dfHold = await ctx.req(dfUser, 'POST', '/api/billing/credits/holds', {
    appId: dfApp.id, requestId: 'df-ocr-use-300', authorizedUnits: '300000000', pricingSnapshot: { model: 'paddleocr-vl' },
  });
  await ctx.req(operator, 'POST', `/api/billing/credits/holds/${dfHold.json().hold.id}/settle`, { settledUnits: '300000000' });

  // Upgrade standard_monthly (¥59) -> pro_monthly (¥129) with autoRenew=true -> returns full ¥59!
  const dfUpg = await ctx.req(dfUser, 'POST', '/api/billing/upgrades', {
    appId: dfApp.id, targetTierId: 'pro_monthly', autoRenew: true,
  });
  assert.equal(dfUpg.statusCode, 201);
  assert.equal(dfUpg.json().returnedMinor, '5900');

  const proSub = dfUpg.json().subscription;

  // Test 3-day upcoming renewal notice
  const nearEnd = new Date(new Date(proSub.periodEnd).getTime() - 2 * 86_400_000).toISOString();
  const noticeRun = await ctx.req(operator, 'POST', '/api/internal/billing/renewals/process', { now: nearEnd });
  assert.equal(noticeRun.statusCode, 200);
  assert.ok(noticeRun.json().noticesSent.includes(proSub.id));
  const readNotice = async () => {
    const res = await ctx.req(dfUser, 'GET', '/api/billing/subscriptions');
    return res.json().subscriptions.find(s => s.id === proSub.id).renewalNotice;
  };
  assert.equal(await readNotice(), undefined);
  await ctx.req(operator, 'POST', '/api/internal/billing/outbox/process', {});
  assert.equal(await readNotice(), 'upcoming_auto_renew_3d');
  const replay = await ctx.req(operator, 'POST', '/api/internal/billing/renewals/process', { now: nearEnd });
  assert.deepEqual(replay.json().noticesSent, []);

  // Publish higher price for pro_monthly (¥129 -> ¥159) effective before period_end -> auto-renew halts & requests re-auth!
  const cardsRes = await ctx.req(operator, 'GET', `/api/admin/apps/${dfApp.id}/product-drafts?kind=personal`);
  const proCard = cardsRes.json().cards.find((c) => c.tierId === 'pro_monthly');
  await ctx.req(operator, 'PUT', `/api/admin/apps/${dfApp.id}/product-drafts/${proCard.id}`, {
    accountKind: 'personal',
    productType: 'membership',
    tierId: 'pro_monthly',
    tierRank: 30,
    rule: { billingCycle: 'monthly', priceMinor: 15900, baseCredits: 3200, bonusCredits: 600 },
    display: proCard.display,
  });
  const pubNewPrice = await ctx.req(operator, 'POST', `/api/admin/apps/${dfApp.id}/product-drafts/${proCard.id}/publish`, {
    effectiveAt: nearEnd,
  });
  assert.equal(pubNewPrice.statusCode, 201, pubNewPrice.body);

  const walletBeforeRenew = (await ctx.req(dfUser, 'GET', '/api/wallet')).json().wallet.availableMinor;
  const dueTime = new Date(new Date(proSub.periodEnd).getTime() + 60_000).toISOString();
  const priceGuardRun = await ctx.req(operator, 'POST', '/api/internal/billing/renewals/process', { now: dueTime });
  assert.equal(priceGuardRun.statusCode, 200);
  assert.equal(priceGuardRun.json().haltedPriceIncrease.length, 1);
  assert.equal(priceGuardRun.json().haltedPriceIncrease[0].subscriptionId, proSub.id);
  assert.equal(await readNotice(), undefined);
  await ctx.req(operator, 'POST', '/api/internal/billing/outbox/process', {});
  assert.equal(await readNotice(), 'price_increased_reauth_required');
  // Zero charge on price increase
  assert.equal((await ctx.req(dfUser, 'GET', '/api/wallet')).json().wallet.availableMinor, walletBeforeRenew);

  // Reconciliation remains 100% conserved
  assert.equal((await ctx.req(operator, 'GET', '/api/admin/billing/reconciliation')).json().ok, true);
});

test('resumed purchases consume exactly the matching paid order once and preserve unrelated intents', async t => {
  const ctx = await fixture(t);
  const op = await ctx.signIn('operator');
  const buyer = await ctx.signIn('payer');
  const { app } = await seedSuperWagie(ctx.pool, { operatorUserId: op.user.id, region: 'cn', currency: 'CNY' });
  const buy = input => ctx.req(buyer, 'POST', '/api/billing/checkout', input);
  const prepare = async tierId => {
    const response = await buy({ appId: app.id, tierId });
    assert.equal(response.statusCode, 402, response.body);
    const { pendingCheckout, paymentOrder } = response.json();
    return { ...pendingCheckout, resumePaymentOrderId: paymentOrder.id };
  };
  const pack = await prepare('pack_200');
  const plan = await prepare('pro_monthly');
  const settle = async id => {
    const res = await ctx.req(buyer, 'POST', '/api/wallet/payment-orders/' + id + '/sandbox-settle', { providerTradeNo: 'sb-' + id });
    assert.equal(res.statusCode, 200, res.body);
  };
  const read = async id => (await ctx.req(buyer, 'GET', '/api/wallet/payment-orders/' + id)).json().paymentOrder;
  await settle(plan.resumePaymentOrderId);
  assert.equal((await buy(pack)).statusCode, 409);
  await settle(pack.resumePaymentOrderId);
  assert.equal((await buy({ ...pack, resumePaymentOrderId: plan.resumePaymentOrderId })).statusCode, 409);
  const results = await Promise.all([buy(pack), buy(pack)]);
  assert.deepEqual(results.map(r => r.statusCode).sort(), [201, 409]);
  assert.equal((await read(pack.resumePaymentOrderId)).pendingCheckout, null);
  assert.equal((await read(plan.resumePaymentOrderId)).pendingCheckout.tierId, 'pro_monthly');
  assert.equal((await buy(plan)).statusCode, 201);
  await ctx.req(op, 'POST', '/api/internal/billing/outbox/process', {});
  const upgrade = body => ctx.req(buyer, 'POST', '/api/billing/upgrades', body);
  const target = { appId: app.id, targetTierId: 'max_monthly' };
  const intent = (await upgrade(target)).json();
  assert.equal(intent.error, 'insufficient_funds');
  await settle(intent.paymentOrder.id);
  const input = { ...target, targetVersionId: intent.pendingCheckout.versionId };
  assert.equal((await upgrade({ ...input, resumePaymentOrderId: plan.resumePaymentOrderId })).statusCode, 409);
  assert.equal((await upgrade({ ...input, resumePaymentOrderId: intent.paymentOrder.id })).statusCode, 201);
  assert.equal((await read(intent.paymentOrder.id)).pendingCheckout, null);
});

test('scheduled purchases respect the accepted target price with or without automatic renewals', async t => {
  const ctx = await fixture(t);
  const operator = await ctx.signIn('operator');
  const { app } = await seedDocFlow(ctx.pool, { operatorUserId: operator.user.id, region: 'cn', currency: 'CNY' });
  const accounts = [];
  for (const autoRenew of [true, false]) {
    const user = await ctx.signIn('schedule-' + autoRenew);
    await ctx.topUp(user, 50000, 'schedule-' + autoRenew);
    const sale = await ctx.req(user, 'POST', '/api/billing/checkout', { appId: app.id, tierId: 'standard_monthly', autoRenew });
    assert.equal(sale.statusCode, 201, sale.body);
    await ctx.req(operator, 'POST', '/api/internal/billing/outbox/process', {});
    const [sub] = (await ctx.req(user, 'GET', '/api/billing/subscriptions')).json().subscriptions;
    const endpoint = '/api/billing/subscriptions/' + sub.id + '/scheduled-change';
    const stale = await ctx.req(user, 'PUT', endpoint, { targetTierId: 'pro_monthly', expectedUnitPriceMinor: '500' });
    assert.equal(stale.statusCode, 409, stale.body);
    assert.equal(stale.json().error, 'quote_changed');
    const schedule = await ctx.req(user, 'PUT', endpoint, { targetTierId: 'pro_monthly', expectedUnitPriceMinor: '12900' });
    assert.equal(schedule.statusCode, 200, schedule.body);
    accounts.push({ user, sub, before: sale.json().wallet.availableMinor, schedule: schedule.json() });
  }
  const base = '/api/admin/apps/' + app.id + '/product-drafts';
  const cards = (await ctx.req(operator, 'GET', base + '?kind=personal')).json().cards;
  const pro = cards.find(card => card.tierId === 'pro_monthly');
  const updated = await ctx.req(operator, 'PUT', base + '/' + pro.id, {
    accountKind: 'personal', productType: 'membership', tierId: pro.tierId, tierRank: 30,
    rule: { billingCycle: 'monthly', priceMinor: 15900, baseCredits: 3200, bonusCredits: 600 }, display: pro.display,
  });
  assert.equal(updated.statusCode, 200, updated.body);
  const published = await ctx.req(operator, 'POST', base + '/' + pro.id + '/publish', {});
  assert.equal(published.statusCode, 201, published.body);
  const now = new Date(Date.parse(accounts.at(-1).sub.periodEnd) + 60000);
  const run = await ctx.req(operator, 'POST', '/api/internal/billing/renewals/process', { now });
  assert.equal(run.statusCode, 200, run.body);
  assert.equal(run.json().haltedPriceIncrease.length, 2);
  assert.deepEqual(run.json().renewed, []);
  for (const { user, before, schedule } of accounts) {
    assert.equal(schedule.subscription.scheduledChange.authorizedUnitPriceMinor, '12900');
    assert.equal((await ctx.req(user, 'GET', '/api/wallet')).json().wallet.availableMinor, before);
  }
});

test('continuous subscription consent determines the amount charged at checkout, upgrade and renewal', async (t) => {
  const ctx = await fixture(t);
  const operator = await ctx.signIn('operator');
  const customer = await ctx.signIn('subscriber');
  const { app } = await seedSuperWagie(ctx.pool, { operatorUserId: operator.user.id, region: 'cn', currency: 'CNY' });
  const buy = (tierId, autoRenew = false) => ctx.req(customer, 'POST', '/api/billing/checkout', { appId: app.id, tierId, quantity: 1, autoRenew });
  const full = await buy('ultra_yearly');
  assert.equal(full.statusCode, 402, full.body);
  assert.equal(full.json().amountMinor, '840000');
  const recurring = await buy('ultra_yearly', true);
  assert.equal(recurring.statusCode, 402, recurring.body);
  assert.equal(recurring.json().amountMinor, '672000');
  assert.equal(recurring.json().pendingCheckout.autoRenew, true);
  await ctx.topUp(customer, 260000, 'discounts');
  const nonMemberPack = await buy('pack_5000');
  assert.equal(nonMemberPack.statusCode, 201, nonMemberPack.body);
  assert.equal(nonMemberPack.json().order.paidMinor, '25000');
  const start = await buy('pro_monthly', true);
  assert.equal(start.statusCode, 201, start.body);
  assert.equal(start.json().order.paidMinor, '7000');
  await ctx.req(operator, 'POST', '/api/internal/billing/outbox/process', {});
  await ctx.pool.query("UPDATE app_subscriptions SET period_start=now()-interval '1 month 1 minute', period_end=now()-interval '1 minute' WHERE account_id=$1", [customer.activeAccountId]);
  const processed = await ctx.req(operator, 'POST', '/api/internal/billing/renewals/process', {});
  assert.equal(processed.statusCode, 200, processed.body);
  const renewals = await ctx.pool.query("SELECT paid_minor FROM commerce_orders WHERE order_type='renew' AND account_id=$1", [customer.activeAccountId]);
  assert.equal(renewals.rows[0].paid_minor, '7000');
  const change = { appId: app.id, targetTierId: 'max_yearly', autoRenew: true };
  const quote = await ctx.req(customer, 'POST', '/api/billing/upgrades/quote', change);
  assert.equal(quote.json().newPriceMinor, '134400', quote.body);
  const upgraded = await ctx.req(customer, 'POST', '/api/billing/upgrades', change);
  assert.equal(upgraded.statusCode, 201, upgraded.body);
  const upgradedOrder = await ctx.pool.query("SELECT paid_minor FROM commerce_orders WHERE order_type='upgrade' AND account_id=$1", [customer.activeAccountId]);
  assert.equal(upgradedOrder.rows[0].paid_minor, '134400');
  const pack = await buy('pack_1000');
  assert.equal(pack.statusCode, 201, pack.body);
  assert.equal(pack.json().order.paidMinor, '5000');
  const memberPack = await buy('pack_5000');
  assert.equal(memberPack.statusCode, 201, memberPack.body);
  assert.equal(memberPack.json().order.paidMinor, '22000');
  await ctx.req(operator, 'POST', '/api/internal/billing/outbox/process', {});
  const expiry = await ctx.pool.query("SELECT abs(extract(epoch from (expires_at - (created_at + interval '1 month')))) AS drift FROM credit_batches WHERE source_order_id=$1", [pack.json().order.id]);
  assert.ok(Number(expiry.rows[0].drift) < 2);
});

test('disabling an app stops new portal charges and due renewals without removing purchase history', async t => {
  const ctx = await fixture(t);
  const op = await ctx.signIn('operator');
  const buyer = await ctx.signIn('subscriber');
  const { app } = await seedSuperWagie(ctx.pool, { operatorUserId: op.user.id, region: 'cn', currency: 'CNY' });
  await ctx.topUp(buyer, 100000, 'disabled-charge-test');
  const post = (url, body) => ctx.req(buyer, 'POST', '/api/billing/' + url, { appId: app.id, ...body });
  assert.equal((await post('checkout', { tierId: 'pro_monthly', autoRenew: true })).statusCode, 201);
  await ctx.req(op, 'POST', '/api/internal/billing/outbox/process', {});
  const sub = (await ctx.req(buyer, 'GET', '/api/billing/subscriptions')).json().subscriptions[0];
  const balance = async () => (await ctx.req(buyer, 'GET', '/api/wallet')).json().wallet.availableMinor;
  const before = await balance();
  const upcoming = new Date(Date.parse(sub.periodEnd) - 2 * 86400000);
  await ctx.req(op, 'POST', '/api/internal/billing/renewals/process', { now: upcoming });
  await ctx.req(op, 'POST', '/api/internal/billing/outbox/process', {});
  const notice = async () => (await ctx.req(buyer, 'GET', '/api/billing/subscriptions')).json().subscriptions[0].renewalNotice;
  assert.equal(await notice(), 'upcoming_auto_renew_3d');
  await ctx.pool.query('UPDATE apps SET enabled = false WHERE id = $1', [app.id]);
  assert.equal(await notice(), undefined);
  for (const [url, body] of [
    ['checkout', { tierId: 'pack_200', versionId: sub.commerceVersionId }],
    ['upgrades/quote', { targetTierId: 'max_monthly' }],
    ['upgrades', { targetTierId: 'max_monthly' }],
  ]) {
    const denied = await post(url, body);
    assert.equal(denied.statusCode, 403, denied.body);
    assert.equal(denied.json().error, 'app_forbidden');
  }
  const change = await ctx.req(buyer, 'PUT', '/api/billing/subscriptions/' + sub.id + '/scheduled-change', {
    targetTierId: 'max_monthly',
  });
  assert.equal(change.statusCode, 403);
  const auto = '/api/billing/subscriptions/' + sub.id + '/auto-renew';
  assert.equal((await ctx.req(buyer, 'PUT', auto, { autoRenew: true })).statusCode, 403);
  const soon = new Date(new Date(sub.periodEnd) - 86400000);
  const reminder = await ctx.req(op, 'POST', '/api/internal/billing/renewals/process', { now: soon });
  assert.deepEqual(reminder.json().noticesSent, []);
  const run = await ctx.req(op, 'POST', '/api/internal/billing/renewals/process', { now: new Date(Date.parse(sub.periodEnd) + 1000) });
  assert.deepEqual(run.json().expiredGracefully, [{ subscriptionId: sub.id, reason: 'app_disabled' }]);
  assert.equal(await balance(), before);
  assert.equal((await ctx.req(buyer, 'GET', '/api/billing/orders')).json().orders.length, 1);
});

test('enterprise renewals carry assigned seats and existing keys across periods within purchased capacity', async t => {
  const { resolveModelKey } = await import('../src/gateway/keys.js');
  const ctx = await fixture(t);
  const operator = await ctx.signIn('operator');
  const owner = await ctx.signIn('seat-owner');
  const member = await ctx.signIn('seat-member');
  const region = { region: 'cn', currency: 'CNY' };
  const { app } = await seedDocFlow(ctx.pool, { ...region, operatorUserId: operator.user.id });
  const { accountId } = (await ctx.req(owner, 'POST', '/api/accounts/enterprises', { name: 'Seat renewal' })).json();
  await ctx.req(owner, 'POST', '/api/session/account', { accountId });
  await ctx.topUp(owner, 200000, 'seat-renewal');
  const added = await ctx.req(owner, 'PUT', `/api/accounts/${accountId}/members/${member.user.id}`, {
    role: 'member', canPurchase: true, canRecharge: false, hasSeat: false, accessTier: 'paid',
  });
  assert.equal(added.statusCode, 204, added.body);
  const order = await ctx.req(owner, 'POST', '/api/billing/checkout', {
    appId: app.id, tierId: 'ent_seat_monthly', quantity: 2, autoRenew: true,
  });
  assert.equal(order.statusCode, 201, order.body);
  await ctx.req(operator, 'POST', '/api/internal/billing/outbox/process', {});
  const [sub] = (await ctx.req(owner, 'GET', '/api/billing/subscriptions')).json().subscriptions;
  const path = `/api/accounts/${accountId}/apps/${app.id}/seats`;
  const seats = async () => (await ctx.req(owner, 'GET', path)).json().seats;
  for (const userId of [owner.user.id, member.user.id]) {
    const res = await ctx.req(owner, 'POST', path, { userId, subscriptionId: sub.id });
    assert.equal(res.statusCode, 201, res.body);
  }
  const issued = await ctx.req(owner, 'POST', '/api/keys', { appId: app.id });
  assert.equal(issued.statusCode, 201);
  const key = issued.json().plaintextKey;
  const renew = async () => {
    await ctx.pool.query(`UPDATE app_subscriptions SET period_start = now() - interval '1 month 1 minute',
      period_end = now() - interval '1 minute' WHERE account_id = $1 AND status = 'active'`, [accountId]);
    assert.deepEqual(await seats(), []);
    const [{ id }] = (await ctx.req(owner, 'GET', '/api/billing/subscriptions')).json().subscriptions;
    for (const action of ['expand-quote', 'expand']) {
      const res = await ctx.req(owner, 'POST', `/api/billing/subscriptions/${id}/seats/${action}`, { deltaSeats: 1 });
      assert.equal(res.statusCode, 404, res.body);
      assert.equal(res.json().error, 'subscription_not_found', res.body);
    }
    await assert.rejects(resolveModelKey(ctx.pool, key, region), { code: 'app_seat_required' });
    const run = await ctx.req(operator, 'POST', '/api/internal/billing/renewals/process', {});
    assert.equal(run.statusCode, 200, run.body);
    return run.json();
  };
  const first = (await renew()).renewed[0];
  assert.equal(first.oldSubscriptionId, sub.id);
  assert.deepEqual((await seats()).map(s => s.subscriptionId), [first.newSubscriptionId, first.newSubscriptionId]);
  assert.equal((await resolveModelKey(ctx.pool, key, region)).accountId, accountId);
  const schedule = await ctx.req(owner, 'PUT', `/api/billing/subscriptions/${first.newSubscriptionId}/scheduled-change`, {
    targetTierId: 'ent_seat_monthly', targetSeatCount: 1,
  });
  assert.equal(schedule.statusCode, 200, schedule.body);
  const second = (await renew()).renewed[0];
  assert.deepEqual((await seats()).map(s => [s.subscriptionId, s.userId]), [[second.newSubscriptionId, owner.user.id]]);
  await ctx.pool.query('UPDATE apps SET enabled = false WHERE id = $1', [app.id]);
  for (const action of ['expand-quote', 'expand']) {
    const res = await ctx.req(owner, 'POST', `/api/billing/subscriptions/${second.newSubscriptionId}/seats/${action}`, { deltaSeats: 1 });
    assert.equal(res.statusCode, 403, res.body);
    assert.equal(res.json().error, 'app_forbidden');
  }
  const off = await ctx.req(owner, 'PUT', `/api/billing/subscriptions/${second.newSubscriptionId}/auto-renew`, { autoRenew: false });
  assert.equal(off.statusCode, 200);
  await ctx.pool.query('UPDATE apps SET enabled = true WHERE id = $1', [app.id]);
  assert.equal((await renew()).expiredGracefully[0].reason, 'auto_renew_off');
  assert.deepEqual(await seats(), []);
  await assert.rejects(resolveModelKey(ctx.pool, key, region), { message: 'app_seat_required' });
});

test('portal upgrades and new renewal commitments require a current subscription period', async t => {
  const ctx = await fixture(t);
  const operator = await ctx.signIn('operator');
  const buyer = await ctx.signIn('expired-buyer');
  const { app } = await seedDocFlow(ctx.pool, { operatorUserId: operator.user.id, region: 'cn', currency: 'CNY' });
  await ctx.topUp(buyer, 50000, 'expired-upgrade');
  const checkout = await ctx.req(buyer, 'POST', '/api/billing/checkout', { appId: app.id, tierId: 'standard_monthly' });
  assert.equal(checkout.statusCode, 201, checkout.body);
  await ctx.req(operator, 'POST', '/api/internal/billing/outbox/process', {});
  const [sub] = (await ctx.req(buyer, 'GET', '/api/billing/subscriptions')).json().subscriptions;
  await ctx.pool.query(`UPDATE app_subscriptions SET period_start = now() - interval '2 months',
    period_end = now() - interval '1 minute' WHERE id = $1`, [sub.id]);
  const wallet = async () => (await ctx.req(buyer, 'GET', '/api/wallet')).json().wallet.availableMinor;
  const before = await wallet();
  for (const path of ['upgrades/quote', 'upgrades']) {
    const res = await ctx.req(buyer, 'POST', '/api/billing/' + path, { appId: app.id, targetTierId: 'pro_monthly' });
    assert.equal(res.statusCode, 409, res.body);
    assert.equal(res.json().error, 'upgrade_not_allowed');
  }
  for (const [action, body] of [['auto-renew', { autoRenew: true }], ['scheduled-change', { targetTierId: 'pro_monthly' }]]) {
    const res = await ctx.req(buyer, 'PUT', `/api/billing/subscriptions/${sub.id}/${action}`, body);
    assert.equal(res.statusCode, 409, res.body);
    assert.equal(res.json().error, 'subscription_out_of_period');
  }
  assert.equal(await wallet(), before);
  assert.equal((await ctx.req(buyer, 'GET', '/api/billing/orders')).json().orders.length, 1);
});

test('reconciliation detects unmatched orders even when wallet and credit ledgers balance', async t => {
  const ctx = await fixture(t);
  const op = await ctx.signIn('operator');
  const user = await ctx.signIn('order-audit');
  const { app } = await seedDocFlow(ctx.pool, { operatorUserId: op.user.id, region: 'cn', currency: 'CNY' });
  await ctx.topUp(user, 20000, 'funds-audit');
  const sale = await ctx.req(user, 'POST', '/api/billing/checkout', { appId: app.id, tierId: 'standard_monthly' });
  assert.equal(sale.statusCode, 201, sale.body);
  const inspect = async () => {
    const res = await ctx.req(op, 'GET', '/api/admin/billing/reconciliation');
    assert.equal(res.statusCode, 200, res.body);
    return res.json();
  };
  assert.equal((await inspect()).ok, true);
  const { rows: [copy] } = await ctx.pool.query(`INSERT INTO commerce_orders (
    id,order_no,account_id,buyer_user_id,app_id,order_type,commerce_version_id,card_tier_id,
    quantity,region,currency,paid_minor,snapshot_json,status)
    SELECT gen_random_uuid(), 'missing', account_id,buyer_user_id,app_id,order_type,
      commerce_version_id,card_tier_id,quantity,region,currency,paid_minor,snapshot_json,'fulfilled'
    FROM commerce_orders WHERE id=$1 RETURNING id`, [sale.json().order.id]);
  const report = await inspect();
  assert.equal(report.ok, false);
  assert.deepEqual(report.cashMismatches, []);
  assert.deepEqual(report.batchMismatches, []);
  assert.deepEqual(report.orderMismatches, [{
    accountId: user.activeAccountId, orderId: copy.id, currency: 'CNY', entryType: 'purchase',
    expectedMinor: '-5900', ledgerMinor: '0', ledgerCount: 0,
  }]);
  await ctx.pool.query('UPDATE commerce_orders SET paid_minor=0 WHERE id=$1', [copy.id]);
  assert.equal((await inspect()).ok, true);
  await ctx.pool.query('UPDATE payment_orders SET amount_minor=amount_minor+1 WHERE account_id=$1', [user.activeAccountId]);
  const [mismatch] = (await inspect()).orderMismatches;
  assert.equal(mismatch.entryType, 'recharge');
  assert.equal(mismatch.expectedMinor, '20001');
  assert.equal(mismatch.ledgerMinor, '20000');
  assert.equal(mismatch.ledgerCount, 1);
});

const manual = '/api/admin/billing/manual-entries';
const posting = (accountId, kind, amountMinor, before = '0', reference = '') => ({
  accountId, kind, amountMinor, expectedBalanceMinor: before, reference,
  reason: '对账测试', idempotencyKey: crypto.randomUUID(),
});

test('manual entries require an operator, a confirmed wallet and a unique offline receipt, and reverse only once', async t => {
  const ctx = await fixture(t);
  const operator = await ctx.signIn('operator');
  const customer = await ctx.signIn('test-manual');
  const account = customer.activeAccountId;
  const send = body => ctx.req(operator, 'POST', manual, body);
  const original = posting(account, 'offline', '1050', '0', 'BANK-123');
  assert.equal((await ctx.req(customer, 'GET', manual)).statusCode, 403);
  assert.equal((await ctx.req(customer, 'POST', manual, original)).statusCode, 403);
  assert.equal((await ctx.app.inject({ method: 'POST', url: manual, cookies: operator.cookies, payload: original })).statusCode, 403);
  const search = await ctx.req(operator, 'GET', manual + '/accounts?q=test-manual');
  assert.equal(search.statusCode, 200, search.body);
  assert.equal(search.json().accounts[0].id, account);
  for (const patch of [{ amountMinor: '0' }, { amountMinor: '-1' }, { amountMinor: '12.5' },
    { kind: 'recharge' }, { reason: '  ' }, { reference: '' }, { expectedBalanceMinor: null }]) {
    assert.equal((await send({ ...original, ...patch })).statusCode, 400);
  }
  const pair = await Promise.all([send(original), send(original)]);
  assert.deepEqual(pair.map(r => r.statusCode).sort(), [200, 201]);
  const entry = pair[0].json().entry;
  assert.equal(entry.id, pair[1].json().entry.id);
  assert.equal(entry.operatorId, operator.user.id);
  assert.equal(entry.afterMinor, '1050');
  assert.equal((await send({ ...original, amountMinor: '1100' })).statusCode, 409);
  assert.equal((await send(posting(account, 'gift', '100'))).json().error, 'wallet_changed');
  assert.equal((await send(posting(operator.activeAccountId, 'offline', '50', '0', 'bank-123'))).json().error, 'duplicate_reference');
  const inspect = async () => (await ctx.req(operator, 'GET', manual + '?accountId=' + account)).json();
  assert.equal((await inspect()).summary.offlineMinor, '1050');
  const reverse = { accountId: account, expectedBalanceMinor: '1050', reason: '凭证填错', idempotencyKey: crypto.randomUUID() };
  const undo = body => ctx.req(operator, 'POST', manual + '/' + entry.id + '/reverse', body);
  assert.equal((await undo({ ...reverse, accountId: operator.activeAccountId })).statusCode, 404);
  assert.equal((await undo(reverse)).statusCode, 201);
  assert.equal((await undo(reverse)).statusCode, 200);
  assert.equal((await undo({ ...reverse, expectedBalanceMinor: '0', idempotencyKey: crypto.randomUUID() })).statusCode, 409);
  const log = await inspect();
  assert.equal(log.entries.length, 2);
  assert.equal(log.entries[0].reversalOf, entry.id);
  assert.equal(log.summary.offlineMinor, '0');
  assert.equal((await send({ ...original, idempotencyKey: crypto.randomUUID() })).json().error, 'duplicate_reference');
  const ledger = (await ctx.req(customer, 'GET', '/api/wallet/ledger')).body;
  assert.match(ledger, /manual_reversal/);
  assert.doesNotMatch(ledger, /BANK-123|凭证填错|对账测试/);
  assert.equal((await ctx.pool.query('SELECT * FROM payment_orders')).rowCount, 0);
  assert.equal((await ctx.pool.query('SELECT * FROM affiliate_commissions')).rowCount, 0);
  assert.equal((await ctx.req(operator, 'GET', '/api/admin/billing/reconciliation')).json().ok, true);
  await assert.rejects(ctx.pool.query('DELETE FROM manual_wallet_entries'), /immutable/);
});

test('manual funding survives upgrades and cannot fund a provider refund or be reversed from a different deposit', async t => {
  const ctx = await fixture(t);
  const op = await ctx.signIn('operator');
  const user = await ctx.signIn('mixed');
  const id = user.activeAccountId;
  const { app } = await seedSuperWagie(ctx.pool, { operatorUserId: op.user.id, region: 'cn', currency: 'CNY' });
  const read = async () => (await ctx.req(user, 'GET', '/api/wallet')).json().wallet;
  const gift = await ctx.req(op, 'POST', manual, posting(id, 'gift', '4100'));
  assert.equal(gift.statusCode, 201, gift.body);
  await ctx.topUp(user, 5800, 'mixed-recharge');
  const sale = await ctx.req(user, 'POST', '/api/billing/checkout', { appId: app.id, tierId: 'pro_monthly' });
  assert.equal(sale.statusCode, 201, sale.body);
  assert.equal(sale.json().order.promotionalMinor, '4100');
  await ctx.req(op, 'POST', '/api/internal/billing/outbox/process', {});
  const compensation = await ctx.req(op, 'POST', manual, posting(id, 'compensation', '19900'));
  assert.equal(compensation.statusCode, 201, compensation.body);
  const reversal = await ctx.req(op, 'POST', manual + '/' + gift.json().entry.id + '/reverse',
    { accountId: id, expectedBalanceMinor: '19900', reason: '已用', idempotencyKey: crypto.randomUUID() });
  assert.equal(reversal.statusCode, 409);
  const { refundPaymentOrder } = await import('../src/billing/wallet.js');
  const { rows: [payment] } = await ctx.pool.query('SELECT * FROM payment_orders WHERE account_id=$1', [id]);
  await assert.rejects(refundPaymentOrder(ctx.pool, {
    paymentOrderId: payment.id, amountMinor: '1', operatorUserId: op.user.id, idempotencyKey: 'blocked-refund',
    paymentConfig: { [payment.provider]: { merchantId: 'test', certificateSerial: 'no', privateKey: 'invalid', platformPublicKeys: {}, appId: 'test', alipayPublicKey: 'invalid' } },
  }), { code: 'insufficient_available_for_refund' });
  assert.equal((await ctx.pool.query('SELECT * FROM refund_requests')).rowCount, 0);
  const upgrade = await ctx.req(user, 'POST', '/api/billing/upgrades', { appId: app.id, targetTierId: 'max_monthly' });
  assert.equal(upgrade.statusCode, 201, upgrade.body);
  assert.equal(upgrade.json().order.promotionalMinor, '19900');
  const wallet = await read();
  assert.equal(wallet.availableMinor, '9900');
  assert.equal(wallet.giftMinor, '4100');
  assert.equal(wallet.compensationMinor, '0');
  const { recordChargeback } = await import('../src/billing/wallet.js');
  await recordChargeback(ctx.pool, { paymentOrderId: payment.id, amountMinor: '5800', disputeId: 'mixed-chargeback' });
  const remaining = await read();
  assert.equal(remaining.availableMinor, '4100');
  assert.equal(remaining.giftMinor, '4100');
  assert.equal(remaining.arrearsMinor, '0');
  await ctx.pool.query("UPDATE wallet_accounts SET frozen_reason='review' WHERE account_id=$1", [id]);
  const blocked = await ctx.req(op, 'POST', manual, posting(id, 'gift', '50', '4100'));
  assert.equal(blocked.json().error, 'manual_wallet_blocked');
  assert.equal((await ctx.req(op, 'GET', '/api/admin/billing/reconciliation')).json().ok, true);
});

test('manual enterprise funding is isolated, available for expansion and renewal, and never invoiced as promotional cash', async t => {
  const ctx = await fixture(t);
  const op = await ctx.signIn('operator');
  const user = await ctx.signIn('enterprise-funds');
  const { app } = await seedDocFlow(ctx.pool, { operatorUserId: op.user.id, region: 'cn', currency: 'CNY' });
  const accountId = (await ctx.req(user, 'POST', '/api/accounts/enterprises', { name: '入账验收企业' })).json().accountId;
  const gift = await ctx.req(op, 'POST', manual, posting(accountId, 'gift', '100000'));
  assert.equal(gift.statusCode, 201, gift.body);
  assert.equal((await ctx.req(user, 'GET', '/api/wallet')).json().wallet.availableMinor, '0');
  await ctx.req(user, 'POST', '/api/session/account', { accountId });
  const sale = await ctx.req(user, 'POST', '/api/billing/checkout', { appId: app.id, tierId: 'ent_seat_monthly', quantity: 1, autoRenew: true });
  assert.equal(sale.statusCode, 201, sale.body);
  await ctx.req(op, 'POST', '/api/internal/billing/outbox/process', {});
  const sub = (await ctx.req(user, 'GET', '/api/billing/subscriptions')).json().subscriptions[0];
  const expand = await ctx.req(user, 'POST', '/api/billing/subscriptions/' + sub.id + '/seats/expand', { deltaSeats: 1 });
  assert.equal(expand.statusCode, 201, expand.body);
  const run = await ctx.req(op, 'POST', '/api/internal/billing/renewals/process', { now: new Date(Date.parse(sub.periodEnd) + 1000) });
  assert.equal(run.statusCode, 200, run.body);
  assert.equal(run.json().renewed.length, 1, run.body);
  const orders = (await ctx.pool.query('SELECT * FROM commerce_orders WHERE account_id=$1', [accountId])).rows;
  assert.equal(orders.length, 3);
  for (const order of orders) assert.equal(order.promotional_minor, order.paid_minor);
  const wallet = (await ctx.req(user, 'GET', '/api/wallet')).json().wallet;
  assert.equal(wallet.availableMinor, wallet.giftMinor);
  assert.equal((await ctx.req(op, 'GET', '/api/admin/billing/reconciliation')).json().ok, true);
});
