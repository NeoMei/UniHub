import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import Fastify from 'fastify';
import pg from 'pg';
import { registerAppRoutes } from '../src/apps.js';
import { registerRoutePricingRoutes } from '../src/commerce/routes-pricing.js';
import { migrateDatabase } from '../src/database.js';

test('registration grants, scoped catalog sync, and immutable pricing readback', async t => {
  const connectionString = process.env.UNIHUB_TEST_DATABASE_URL;
  assert.ok(connectionString, 'set UNIHUB_TEST_DATABASE_URL to a dedicated PostgreSQL test database');
  const db = new pg.Pool({ connectionString });
  const schema = 'admin_pages_' + randomUUID().replaceAll('-', '');
  await db.query('CREATE SCHEMA ' + schema);
  const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema });
  t.after(async () => {
    await pool.end();
    try { await db.query('DROP SCHEMA ' + schema + ' CASCADE'); } finally { await db.end(); }
  });
  await migrateDatabase(pool, 'cn', 'CNY');
  const platform = randomUUID(), operator = randomUUID(), other = randomUUID();
  for (const [id, email] of [[platform, 'a@example.test'], [operator, 'b@example.test'], [other, 'c@example.test']]) {
    await pool.query('INSERT INTO users (id, name, email) VALUES ($1, $2, $2)', [id, email]);
  }
  const route = {
    routeId: 'qa/route', modelId: 'qa-model', unit: '页', operation: 'qa',
    meterVersion: 'meter-1', routerRateVersion: 'rate-1', baseAmountDecimal: '0.0000005', minBillableQty: '1',
  };
  let payload = { region: 'cn', currency: 'CNY', routes: [{ ...route, ignored: 'internal' }], gatewayModels: [{ id: route.modelId }] };
  const calls = [];
  const upstream = createServer((req, res) => {
    calls.push([new URL(req.url, 'http://localhost'), req.headers['x-unihub-service-token']]);
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(payload));
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => upstream.close(resolve)));
  const app = Fastify();
  t.after(() => app.close());
  const auth = { preHandler: async request => { request.auth = { userId: request.headers['x-test-user'] }; } };
  const isPlatform = session => session.userId === platform;
  registerAppRoutes(app, pool, auth, auth, isPlatform);
  registerRoutePricingRoutes(app, pool, auth, auth, isPlatform, {
    region: 'cn', currency: 'CNY', routeCatalogUrl: `http://127.0.0.1:${upstream.address().port}/catalog`, routeCatalogToken: 'qa-token',
  });
  function request(user, method, url, body) {
    return app.inject({ headers: { 'x-test-user': user }, method, url, payload: body });
  }
  async function create(name) {
    const result = await request(platform, 'POST', '/api/admin/apps', { name, redirectUris: ['https://example.test/return'] });
    assert.equal(result.statusCode, 201);
    return result.json().app.id;
  }
  const id = await create('First'), otherId = await create('Second');
  const base = '/api/admin/apps/' + id;
  const ops = base + '/operators';
  assert.equal((await request(platform, 'POST', ops, { email: 'B@example.test' })).statusCode, 204);
  assert.deepEqual((await request(platform, 'GET', ops)).json().operators.map(u => u.id), [operator]);
  assert.equal((await request(operator, 'GET', ops)).statusCode, 403);
  assert.equal((await request(operator, 'POST', ops, { email: 'a@example.test' })).statusCode, 403);
  assert.deepEqual((await request(operator, 'GET', '/api/admin/apps')).json().apps.map(a => a.id), [id]);
  const pricing = base + '/route-pricing';
  assert.equal((await request(operator, 'GET', '/api/admin/apps/' + otherId + '/route-pricing/catalog')).statusCode, 403);
  assert.equal(calls.length, 0);
  const scoped = (await request(operator, 'GET', pricing + '/catalog?kind=enterprise')).json();
  assert.equal(calls[0][0].searchParams.get('appId'), id);
  assert.equal(calls[0][0].searchParams.get('kind'), 'enterprise');
  assert.equal(calls[0][0].searchParams.get('view'), 'model_catalog');
  assert.equal(calls[0][1], 'qa-token');
  assert.deepEqual(scoped.routes, [route]);
  assert.deepEqual((await request(operator, 'POST', pricing + '/validate-catalog', payload)).json().routes, [route]);
  assert.equal((await request(operator, 'POST', pricing + '/validate-catalog', { ...payload, currency: 'USD' })).statusCode, 400);
  assert.equal((await request(other, 'POST', pricing + '/validate-catalog', payload)).statusCode, 403);
  assert.equal(calls.length, 1);
  const alias = { ...route, modelId: 'qa-old', routeId: 'qa/old' };
  const ocr = { ...route, modelId: 'independent-ocr', routeId: 'qa/ocr' };
  payload = { ...payload, routes: [route, alias, ocr], unmeteredModelIds: ['glm-5.3', 'qa-model', 'glm-5.3'],
    gatewayModels: [{ id: route.modelId, displayName: 'QA', compatibilityIds: [alias.modelId] }, { id: 'glm-5.3' }] };
  const discovered = (await request(operator, 'GET', pricing + '/catalog?kind=enterprise')).json();
  assert.deepEqual(discovered.unmeteredModelIds, ['glm-5.3']);
  assert.deepEqual(discovered.routes, [route]);
  assert.deepEqual(discovered.compatibilityRoutes, [alias]);
  assert.deepEqual(discovered.independentRoutes, [ocr]);
  assert.deepEqual(discovered.gatewayModels, payload.gatewayModels);
  assert.equal((await request(operator, 'GET', pricing)).json().activeVersion, null);
  const publish = routes => request(operator, 'POST', pricing + '/publish', { accountKind: 'enterprise', creditsPerCurrency: 1, routes });
  assert.equal((await publish([{ ...route, unihubMultiplier: '0.99' }])).json().error, 'granularity_underflow');
  const saved = await publish([{ ...route, unihubMultiplier: '1' }]);
  assert.equal(saved.statusCode, 201);
  assert.equal(saved.json().version.routesSnapshot[0].minLedgerUnits, '1');
  assert.equal((await request(operator, 'GET', pricing + '?kind=personal')).json().activeVersion, null);
  payload = { ...payload, routes: [{ ...route, routerRateVersion: 'rate-2' }] };
  assert.equal((await publish([{ ...route, unihubMultiplier: '1' }])).json().error, 'route_catalog_changed');
  payload = { ...payload, routes: [], unmeteredModelIds: [route.modelId] };
  assert.equal((await publish([{ ...route, unihubMultiplier: '1' }])).statusCode, 409);
  await request(operator, 'GET', pricing + '/catalog');
  assert.equal((await request(operator, 'GET', pricing + '?kind=enterprise')).json().activeVersion.routesSnapshot[0].routerRateVersion, 'rate-1');
  const native = { ...route, modelId: 'MiniMax-M2.5', routeId: 'native:minimax-test', unit: '网关消费额度',
    meterVersion: 'm_native_quota_v1', minBillableQty: '1', baseAmountDecimal: '0.0000146' };
  payload = { ...payload, routes: [native], unmeteredModelIds: [] };
  assert.equal((await publish([{ ...native, baseAmountDecimal: '0.2', unihubMultiplier: '1.2' }])).statusCode, 409);
  const onboarded = await publish([{ ...native, unihubMultiplier: '1.2' }]);
  assert.equal(onboarded.statusCode, 201);
  assert.equal(onboarded.json().version.routesSnapshot[0].unihubMultiplier, '1.2');
  for (const invalid of [{ ...payload, gatewayModels: undefined }, { ...payload, gatewayModels: [{ id: route.modelId, compatibilityIds: [route.modelId] }] }, { ...payload, unmeteredModelIds: [null] }, { ...payload, currency: 'USD' }, { ...payload, routes: [route, route] }, { ...payload, routes: [{ modelId: 'id-only' }] }]) {
    payload = invalid;
    assert.equal((await request(operator, 'GET', pricing + '/catalog')).json().error, 'invalid_route_catalog');
  }
  assert.equal((await request(platform, 'DELETE', ops + '/' + operator)).statusCode, 204);
  await pool.query("UPDATE users SET email = 'b@example.test' WHERE id = $1", [other]);
  assert.equal((await request(platform, 'POST', ops, { email: 'b@example.test' })).json().error, 'ambiguous_operator_email');
  assert.deepEqual((await request(platform, 'GET', ops)).json().operators, []);
  assert.equal((await request(operator, 'GET', pricing + '/catalog')).statusCode, 403);

  assert.equal((await request(operator, 'DELETE', '/api/admin/apps/' + otherId)).statusCode, 403);
  assert.equal((await request(platform, 'DELETE', '/api/admin/apps/not-a-uuid')).statusCode, 400);
  assert.equal((await request(platform, 'DELETE', '/api/admin/apps/' + randomUUID())).statusCode, 404);

  // Unused blank app can be deleted directly without disabling first
  assert.equal((await request(platform, 'PUT', `/api/admin/apps/${otherId}/operators/${operator}`)).statusCode, 204);
  assert.equal((await request(operator, 'GET', '/api/admin/apps/' + otherId)).json().app.canDelete, undefined);
  const unusedDetail = (await request(platform, 'GET', '/api/admin/apps/' + otherId)).json().app;
  assert.equal(unusedDetail.canDelete, true);
  assert.deepEqual(unusedDetail.deleteBlockReasons, []);
  assert.equal((await request(platform, 'DELETE', '/api/admin/apps/' + otherId)).statusCode, 204);
  assert.deepEqual((await request(platform, 'GET', '/api/admin/apps')).json().apps.map(a => a.id), [id]);

  // Add commerce_versions, product_card_drafts, and model_api_keys (no orders/ledger) to `id` (DocFlow-like state)
  const accountId = randomUUID();
  await pool.query("INSERT INTO accounts (id, kind, name, owner_id) VALUES ($1, 'personal', 'Owner', $2)", [accountId, platform]);
  await pool.query(
    `INSERT INTO product_card_drafts
      (id, app_id, account_kind, region, currency, product_type, tier_id, tier_rank, publish_status, rule_json, display_json, updated_by)
     VALUES ($1, $2, 'personal', 'cn', 'CNY', 'credit_pack', 'pack-1', 1, 'published', '{}'::jsonb, '{}'::jsonb, $3)`,
    [randomUUID(), id, platform],
  );
  const cvId = randomUUID();
  await pool.query(
    `INSERT INTO commerce_versions
      (id, version_code, app_id, account_kind, region, currency, effective_at, cards_snapshot, published_by)
     VALUES ($1, $2, $3, 'personal', 'cn', 'CNY', now(), '[]'::jsonb, $4)`,
    [cvId, 'cv_' + cvId.slice(0, 8), id, platform],
  );
  await pool.query(
    `INSERT INTO model_api_keys
      (id, account_id, app_id, user_id, region, currency, name, key_prefix, key_hash, status)
     VALUES ($1, $2, $3, $4, 'cn', 'CNY', 'test-key', 'uh_live_test1234', decode(repeat('ab', 32), 'hex'), 'revoked')`,
    [randomUUID(), accountId, id, platform],
  );

  // Enabled app with config/versions requires disabling first
  const enabledPriced = (await request(platform, 'GET', base)).json().app;
  assert.equal(enabledPriced.canDelete, false);
  assert.deepEqual(enabledPriced.deleteBlockReasons, ['must_disable_first']);
  const blockedWhileEnabled = await request(platform, 'DELETE', base);
  assert.equal(blockedWhileEnabled.statusCode, 409);
  assert.deepEqual(blockedWhileEnabled.json(), { error: 'app_in_use', reasons: ['must_disable_first'] });

  // Once disabled, direct raw SQL DELETE on commerce_versions is still blocked by trigger,
  // while authorized DELETE /api/admin/apps/:id purges versions, drafts, and keys cleanly.
  const disabledRes = await request(platform, 'PUT', base, {
    name: 'First',
    description: '',
    redirectUris: ['https://example.test/return'],
    enabled: false,
  });
  assert.equal(disabledRes.statusCode, 200);
  assert.equal(disabledRes.json().app.canDelete, true);
  assert.deepEqual(disabledRes.json().app.deleteBlockReasons, []);
  await assert.rejects(pool.query('DELETE FROM commerce_versions WHERE id = $1', [cvId]), /immutable/i);
  assert.equal((await request(platform, 'DELETE', base)).statusCode, 204);
  assert.deepEqual((await request(platform, 'GET', '/api/admin/apps')).json().apps, []);

  // Disabled app WITH historical commerce_orders remains permanently protected from deletion
  const orderedAppId = await create('OrderedApp');
  const orderedCvId = randomUUID();
  await pool.query(
    `INSERT INTO commerce_versions
      (id, version_code, app_id, account_kind, region, currency, effective_at, cards_snapshot, published_by)
     VALUES ($1, $2, $3, 'personal', 'cn', 'CNY', now(), '[]'::jsonb, $4)`,
    [orderedCvId, 'cv_' + orderedCvId.slice(0, 8), orderedAppId, platform],
  );
  await pool.query(
    `INSERT INTO commerce_orders
      (id, order_no, account_id, buyer_user_id, app_id, order_type, commerce_version_id, card_tier_id, region, currency, paid_minor, snapshot_json, status)
     VALUES ($1, $2, $3, $4, $5, 'credit_pack', $6, 'pack-1', 'cn', 'CNY', 100, '{}'::jsonb, 'fulfilled')`,
    [randomUUID(), 'ORD-' + randomUUID().slice(0, 8), accountId, platform, orderedAppId, orderedCvId],
  );
  const disabledOrdered = await request(platform, 'PUT', '/api/admin/apps/' + orderedAppId, {
    name: 'OrderedApp',
    description: '',
    redirectUris: ['https://example.test/return'],
    enabled: false,
  });
  assert.equal(disabledOrdered.json().app.canDelete, false);
  assert.deepEqual(disabledOrdered.json().app.deleteBlockReasons, ['orders_or_subscriptions']);
  const blockedOrdered = await request(platform, 'DELETE', '/api/admin/apps/' + orderedAppId);
  assert.equal(blockedOrdered.statusCode, 409);
  assert.deepEqual(blockedOrdered.json(), { error: 'app_in_use', reasons: ['orders_or_subscriptions'] });
});

test('an unconfigured gateway explicitly reports unavailable sync', async t => {
  const app = Fastify();
  t.after(() => app.close());
  registerRoutePricingRoutes(app, {}, {}, {}, () => true, { region: 'cn', currency: 'CNY', routeCatalogUrl: '' });
  const res = await app.inject('/api/admin/apps/' + randomUUID() + '/route-pricing/catalog');
  assert.equal(res.statusCode, 503);
  assert.equal(res.json().error, 'route_catalog_not_configured');
});
