import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import Fastify from 'fastify';
import pg from 'pg';
import { migrateDatabase } from '../src/database.js';
import { registerDeviceAccountActivity } from '../src/device-account-activity.js';
import { applyDeclarativeSeed } from '../src/seed/apply-seed.js';
import { randomBytes, createHash } from 'node:crypto';

test('device keys are scoped to the authorized app and payer; usage comes only from the current subject ledger', async t => {
  const connectionString = process.env.UNIHUB_TEST_DATABASE_URL;
  assert.ok(connectionString);
  const control = new pg.Pool({ connectionString });
  const schema = 'activity_' + randomUUID().replaceAll('-', '');
  await control.query('CREATE SCHEMA ' + schema);
  const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema });
  t.after(async () => { await pool.end(); try { await control.query('DROP SCHEMA ' + schema + ' CASCADE'); } finally { await control.end(); } });
  await migrateDatabase(pool, 'cn', 'CNY');
  const userId = randomUUID(), accountId = randomUUID(), appId = randomUUID(), otherAppId = randomUUID(), otherUserId = randomUUID();
  const token = randomBytes(32).toString('base64url');
  const portalSessionId = randomUUID();
  await pool.query('INSERT INTO users (id,name,email) VALUES ($1,$2,$3),($4,$5,$6)', [userId, 'Owner', 'owner@example.test', otherUserId, 'Other', 'other@example.test']);
  await pool.query('INSERT INTO accounts (id,kind,name,owner_id) VALUES ($1,$2,$3,$4)', [accountId, 'personal', 'Personal', userId]);
  for (const id of [appId, otherAppId]) await pool.query('INSERT INTO apps (id,name,client_secret_hash,redirect_uris) VALUES ($1,$2,$3,$4)', [id, 'App', Buffer.alloc(32), ['https://client.example.test/callback']]);
  await pool.query('INSERT INTO oidc_identities (issuer,subject,user_id) VALUES ($1,$2,$3)', ['https://identity.example.test', 'subject', userId]);
  await pool.query('INSERT INTO portal_sessions (id,issuer,subject,active_account_id,csrf,expires_at) VALUES ($1,$2,$3,$4,$5,now()+interval \'1 hour\')', [portalSessionId, 'https://identity.example.test', 'subject', accountId, randomUUID()]);
  await pool.query('INSERT INTO device_authorizations (id,app_id,intent,device_code_hash,user_code_hash,source_hash,state,user_id,account_id,access_token_hash,expires_at,session_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now()+interval \'1 hour\',$11)', [randomUUID(), appId, 'login', Buffer.alloc(32), Buffer.alloc(32), Buffer.alloc(32), 'issued', userId, accountId, createHash('sha256').update(token).digest(), portalSessionId]);
  await pool.query('INSERT INTO user_app_authorizations (user_id,app_id) VALUES ($1,$2)', [userId, appId]);
  const app = Fastify({ logger: false });
  const grantedApps = new Set([appId, otherAppId]);
  app.decorateRequest('deviceGrant', null);
  app.decorateRequest('auth', null);
  app.decorate('deviceAppId', appId);
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_request, body, done) => done(null, Object.fromEntries(new URLSearchParams(body))));
  registerDeviceAccountActivity(app, pool, { region: 'cn', currency: 'CNY', routerAdminConfig: {} });
  t.after(() => app.close());
  const req = (method, path, payload) => app.inject({ method, url: '/api/device/' + path, ...(payload === undefined ? {} : { payload }), headers: { authorization: 'Bearer ' + token } });
  assert.equal((await app.inject('/api/device/activity')).statusCode, 401);
  assert.deepEqual((await req('GET', 'keys')).json().keys, [], (await req('GET', 'keys')).body);
  const created = await req('POST', 'keys', { name: 'Development', appId: otherAppId });
  assert.equal(created.statusCode, 201, created.body);
  assert.match(created.json().plaintextKey, /^uh_live_/);
  assert.equal(created.json().key.appId, appId, created.body);
  assert.equal(created.json().key.accountId, accountId);
  const key = created.json().key;
  const listed = (await pool.query('SELECT * FROM model_api_keys WHERE app_id = $1', [otherAppId])).rows;
  assert.equal(listed.length, 0);
  const rotated = await req('POST', 'keys/' + key.id + '/rotate', {});
  assert.equal(rotated.statusCode, 201, rotated.body);
  assert.equal(rotated.json().key.appId, appId);
  assert.notEqual(rotated.json().plaintextKey, created.json().plaintextKey);
  const revokedFixture = await req('POST', 'keys', { name: 'Revoke me' });
  assert.equal(revokedFixture.statusCode, 201, revokedFixture.body);
  const revokeId = revokedFixture.json().key.id;
  assert.equal((await pool.query('SELECT app_id FROM model_api_keys WHERE id = $1', [revokeId])).rows[0].app_id, appId);
  assert.equal((await req('DELETE', 'keys/' + revokeId)).statusCode, 204);
  assert.equal((await req('DELETE', 'keys/' + key.id)).statusCode, 404);
  const usage = await req('GET', 'activity');
  assert.deepEqual(usage.json().summary, { calls: 0, settled: 0, currency: 'CNY', charged: '0', spent: '0', toppedUp: '0' });
  await pool.query('INSERT INTO credit_holds (id,account_id,app_id,user_id,request_id,status,authorized_units,settled_units,pricing_snapshot,actual_usage_json,expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now()+interval \'1 hour\')', [randomUUID(), accountId, appId, userId, 'request-1', 'settled', 2500000, 1800000, {}, { modelId: 'fixture-model', input: 12, output: 8 }]);
  const ledger = (await req('GET', 'activity')).json();
  assert.equal(ledger.summary?.calls, 1, JSON.stringify(ledger));
  assert.equal(ledger.summary.calls, 1, JSON.stringify(ledger));
  assert.equal(ledger.summary.settled, 1);
  assert.equal(ledger.entries[0].usage.modelId, 'fixture-model');
  assert.equal((await req('GET', 'activity')).json().accountId, accountId);
  const seeded = await applyDeclarativeSeed(pool, {
    appName: 'Commerce fixture', appDescription: 'Fixture', redirectUris: ['https://example.test/callback'],
    operatorUserId: userId, region: 'cn', currency: 'CNY',
    personalCards: [{ tierId: 'pack', tierRank: 1, productType: 'credit_pack', display: { name: 'Pack', benefits: [] }, rule: { priceMinor: 50, packCredits: 2, validDays: 30, packEligibility: 'any_user' } }],
  });
  const versionId = (await pool.query('SELECT id FROM commerce_versions WHERE app_id = $1', [seeded.app.id])).rows[0].id;
  const ownOrder = randomUUID(), otherOrder = randomUUID();
  for (const [id, buyer, paid] of [[ownOrder, userId, 7000], [otherOrder, otherUserId, 9900]]) {
    await pool.query('INSERT INTO commerce_orders (id,order_no,account_id,buyer_user_id,app_id,order_type,commerce_version_id,card_tier_id,region,currency,paid_minor,snapshot_json,status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)', [id, id, accountId, buyer, appId, 'credit_pack', versionId, 'pack', 'cn', 'CNY', paid, {}, 'confirmed']);
    await pool.query('INSERT INTO cash_ledger_entries (id,account_id,region,currency,entry_type,delta_minor,balance_after_minor,arrears_after_minor,ref_type,ref_id,idempotency_key) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [randomUUID(), accountId, 'cn', 'CNY', 'purchase', -paid, 20000, 0, 'commerce_order', id, id]);
  }
  const recharge = randomUUID();
  await pool.query('INSERT INTO payment_orders (id,account_id,initiator_user_id,region,currency,provider,merchant_id,amount_minor,device_app_id,device_topup_key) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [recharge, accountId, userId, 'cn', 'CNY', 'wechat', 'fixture', 20000, appId, randomUUID()]);
  await pool.query('INSERT INTO cash_ledger_entries (id,account_id,region,currency,entry_type,delta_minor,balance_after_minor,arrears_after_minor,ref_type,ref_id,idempotency_key) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [randomUUID(), accountId, 'cn', 'CNY', 'recharge', 20000, 20000, 0, 'payment_order', recharge, randomUUID()]);
  const scoped = (await req('GET', 'activity')).json().summary;
  assert.deepEqual([scoped.spent, scoped.toppedUp], ['7000', '20000']);
  const refund = randomUUID();
  await pool.query('INSERT INTO refund_requests (id,payment_order_id,account_id,provider,provider_trade_no,request_no,idempotency_key,amount_minor,status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [refund, recharge, accountId, 'wechat', 'trade-fixture', randomUUID(), randomUUID(), 100, 'succeeded']);
  await pool.query('INSERT INTO cash_ledger_entries (id,account_id,region,currency,entry_type,delta_minor,balance_after_minor,arrears_after_minor,ref_type,ref_id,idempotency_key) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [randomUUID(), accountId, 'cn', 'CNY', 'original_refund', -100, 20000, 0, 'refund_order', recharge, randomUUID()]);
  assert.equal((await req('GET', 'activity')).json().summary.spent, '7100');
  assert.ok(grantedApps.has(appId));
});
