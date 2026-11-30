import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import Fastify from 'fastify';
import pg from 'pg';
import { migrateDatabase } from '../src/database.js';
import { registerProductDraftRoutes } from '../src/commerce/drafts.js';
import { registerVersionRoutes, resolveCommerceVersion } from '../src/commerce/versions.js';
const pack = {
  accountKind: 'personal', productType: 'credit_pack', tierId: 'verified_pack', tierRank: 2,
  rule: { priceMinor: 101, packCredits: 10, validDays: 4, packEligibility: 'any_user' },
  display: { name: '验证包', description: '', benefits: ['独立积分'] },
};

async function versionFixture(t) {
  const connectionString = process.env.UNIHUB_TEST_DATABASE_URL;
  assert.ok(connectionString, 'set UNIHUB_TEST_DATABASE_URL to a dedicated PostgreSQL test database');
  const control = new pg.Pool({ connectionString });
  const schema = 'product_test_' + randomBytes(8).toString('hex');
  await control.query('CREATE SCHEMA ' + schema);
  const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema });
  const api = Fastify();
  t.after(async () => {
    await api.close(); await pool.end();
    try { await control.query('DROP SCHEMA ' + schema + ' CASCADE'); } finally { await control.end(); }
  });
  const appId = randomUUID(), userId = randomUUID();
  await migrateDatabase(pool, 'cn', 'CNY');
  await pool.query("INSERT INTO users(id,name,email) VALUES ($1,'test','test@example.test')", [userId]);
  await pool.query("INSERT INTO apps(id,name,client_secret_hash,redirect_uris) VALUES ($1,'test',$2,ARRAY['https://example.test'])", [appId, randomBytes(32)]);
  const auth = { preHandler: async req => { req.auth = { userId }; } };
  const runtime = { region: 'cn', currency: 'CNY' };
  registerProductDraftRoutes(api, pool, auth, auth, () => true, runtime);
  registerVersionRoutes(api, pool, auth, () => true, runtime);
  return { api, pool, appId, userId };
}

test('并发单卡发布保留另一张卡，编码复用不会覆盖线上卡，历史版本可翻页回读', async t => {
  const { api, pool, appId, userId } = await versionFixture(t);
  const base = '/api/admin/apps/' + appId + '/product-drafts';
  const call = (method, path = '', payload) => api.inject({ method, url: base + path, payload });
  const add = async tierId => {
    const res = await call('POST', '', { ...pack, tierId });
    assert.equal(res.statusCode, 201); return res.json().card.id;
  };
  const [one, two] = await Promise.all(['one', 'two'].map(add));
  const publish = id => call('POST', '/' + id + '/publish', {});
  const results = await Promise.all([one, two].map(publish));
  assert.deepEqual(results.map(row => row.statusCode), [201, 201]);
  for (const result of results) {
    const version = result.json().version;
    const asOf = await resolveCommerceVersion(pool, { appId, accountKind: 'personal', region: 'cn', at: version.effectiveAt });
    assert.equal(asOf.id, version.id);
  }
  const original = results.map(row => row.json().version).find(version => version.cardsSnapshot.length === 2);
  assert.deepEqual(original.cardsSnapshot.map(card => card.tierId).sort(), ['one', 'two']);
  assert.equal((await call('PUT', '/' + one, { ...pack, tierId: 'renamed' })).statusCode, 200);
  const reused = await add('one');
  const collision = await publish(reused);
  assert.equal(collision.statusCode, 409);
  assert.equal(collision.json().error, 'tier_id_currently_published');
  await publish(one);
  assert.equal((await publish(reused)).json().version.cardsSnapshot.length, 3);
  await Promise.all([call('DELETE', '/' + one + '?forceUnpublish=true'), call('POST', '/' + two + '/unpublish', {})].map(async request => {
    assert.ok([201, 204].includes((await request).statusCode));
  }));
  assert.equal((await call('GET')).json().activeVersion.liveCardCount, 1);
  const historyUrl = '/api/admin/apps/' + appId + '/versions?type=commerce&kind=personal';
  const initialHistory = (await api.inject({ url: historyUrl })).json();
  assert.equal(initialHistory.versions.length, 6);
  await pool.query(`INSERT INTO commerce_versions(id,version_code,app_id,account_kind,region,currency,effective_at,cards_snapshot,published_by)
    SELECT gen_random_uuid(), 'history_' || n, $1, 'personal', 'cn', 'CNY', now() - n * interval '1 day', '[]', $2
    FROM generate_series(1,101) AS n`, [appId, userId]);
  const secondPage = (await api.inject({ url: historyUrl + '&offset=100' })).json();
  assert.equal(secondPage.total, 107);
  assert.equal(secondPage.versions.length, 7);
  assert.equal(secondPage.versions.at(-1).versionCode, 'history_101');
  const snapshot = (await api.inject({ url: '/api/commerce/versions/' + original.id })).json();
  assert.deepEqual(snapshot.version.cardsSnapshot, original.cardsSnapshot);
});

test('定价历史按范围分页，越界保留总数，all 仍分别读取最近 100 个版本', async t => {
  const { api, pool, appId, userId } = await versionFixture(t);
  await pool.query(`INSERT INTO route_pricing_versions(id,version_code,app_id,account_kind,region,currency,effective_at,
      credits_per_currency,fx_version,routes_snapshot,published_by)
    SELECT gen_random_uuid(), 'rate_' || n, $1, CASE WHEN n = 0 THEN 'enterprise' ELSE 'personal' END,
      'cn','CNY', now() - n * interval '1 day', 1, 'fx', '[]', $2
    FROM generate_series(0,103) n`, [appId, userId]);
  await pool.query(`INSERT INTO commerce_versions(id,version_code,app_id,account_kind,region,currency,effective_at,cards_snapshot,published_by)
    SELECT gen_random_uuid(), 'product_' || n, $1, 'personal', 'cn', 'CNY', now() - n * interval '1 day', '[]', $2
    FROM generate_series(1,101) n`, [appId, userId]);
  const list = async query => (await api.inject({ url: '/api/admin/apps/' + appId + '/versions?' + query })).json();
  const pricing = 'type=pricing&kind=personal';
  const first = await list(pricing + '&offset=0');
  const second = await list(pricing + '&offset=100');
  assert.equal(first.total, 103);
  assert.equal(first.versions.length, 100);
  assert.equal(second.total, 103);
  assert.deepEqual(second.versions.map(v => v.versionCode), ['rate_101', 'rate_102', 'rate_103']);
  assert.equal(second.versions[0].versionType, 'pricing');
  const readback = await api.inject({ url: '/api/pricing/versions/' + second.versions[0].id });
  assert.equal(readback.json().version.versionCode, 'rate_101');
  assert.deepEqual(await list(pricing + '&offset=200'), { versions: [], total: 103 });
  assert.equal((await list(pricing + '&offset=-1')).error, 'invalid_offset');
  assert.equal((await list('type=pricing&kind=enterprise&offset=0')).total, 1);
  assert.deepEqual(await list(pricing), { versions: first.versions });
  const mixed = await list('type=all&kind=personal&offset=100');
  assert.deepEqual(mixed, await list('kind=personal'));
  assert.deepEqual(Object.keys(mixed), ['versions']);
  assert.equal(mixed.versions.filter(v => v.versionType === 'pricing').length, 100);
  assert.equal(mixed.versions.filter(v => v.versionType === 'commerce').length, 100);
});
