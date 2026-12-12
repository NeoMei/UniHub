import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import Fastify from 'fastify';
import { registerAppRoutes } from '../src/apps.js';

function createMemoryAppPool({ apps = [], operators = [], flagsByAppId = new Map(), throwFkOnDelete = new Set() } = {}) {
  const appMap = new Map(apps.map((a) => [a.id, { ...a }]));
  const operatorSet = new Set(operators.map(({ appId, userId }) => `${appId}|${userId}`));
  const unusedLoginCodes = new Set(apps.map((a) => a.id));
  const savepoints = [];

  async function query(sql, params = []) {
    const text = sql.replace(/\s+/g, ' ').trim();
    if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') {
      return { rows: [], rowCount: 0 };
    }
    if (text.startsWith('SAVEPOINT ')) {
      savepoints.push({
        apps: new Map([...appMap.entries()].map(([k, v]) => [k, { ...v }])),
        operators: new Set(operatorSet),
        codes: new Set(unusedLoginCodes),
      });
      return { rows: [], rowCount: 0 };
    }
    if (text.startsWith('ROLLBACK TO SAVEPOINT ')) {
      const snap = savepoints.pop();
      if (snap) {
        appMap.clear();
        for (const [k, v] of snap.apps) appMap.set(k, v);
        operatorSet.clear();
        for (const item of snap.operators) operatorSet.add(item);
        unusedLoginCodes.clear();
        for (const item of snap.codes) unusedLoginCodes.add(item);
      }
      return { rows: [], rowCount: 0 };
    }
    if (text.startsWith('SELECT id, name, description, redirect_uris AS "redirectUris", enabled FROM apps WHERE id = $1')) {
      const [appId, isPlatform, userId] = params;
      const found = appMap.get(appId);
      if (!found || (!isPlatform && !operatorSet.has(`${appId}|${userId}`))) return { rows: [], rowCount: 0 };
      return {
        rows: [{
          id: found.id,
          name: found.name,
          description: found.description ?? '',
          redirectUris: found.redirectUris,
          enabled: found.enabled,
        }],
        rowCount: 1,
      };
    }
    if (text.startsWith('UPDATE apps SET name = $1')) {
      const [name, description, redirectUris, enabled, appId] = params;
      const found = appMap.get(appId);
      if (!found) return { rows: [], rowCount: 0 };
      const updated = { id: appId, name, description, redirectUris, enabled };
      appMap.set(appId, updated);
      return { rows: [updated], rowCount: 1 };
    }
    if (text === 'SELECT id FROM apps WHERE id = $1 FOR UPDATE') {
      const found = appMap.get(params[0]);
      return found ? { rows: [{ id: found.id }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (text.includes('AS "commerceVersions"') && text.includes('AS "userAuthorizations"')) {
      const flags = flagsByAppId.get(params[0]) ?? {};
      return {
        rows: [{
          commerceVersions: Boolean(flags.commerceVersions),
          routePricing: Boolean(flags.routePricing),
          productDrafts: Boolean(flags.productDrafts),
          ordersOrSubscriptions: Boolean(flags.ordersOrSubscriptions),
          billingLedger: Boolean(flags.billingLedger),
          enterpriseSeats: Boolean(flags.enterpriseSeats),
          modelApiKeys: Boolean(flags.modelApiKeys),
          userAuthorizations: Boolean(flags.userAuthorizations),
        }],
        rowCount: 1,
      };
    }
    if (text.startsWith('DELETE FROM app_login_codes WHERE app_id = $1 AND used_at IS NULL')) {
      unusedLoginCodes.delete(params[0]);
      return { rows: [], rowCount: 1 };
    }
    if (text === 'DELETE FROM app_operators WHERE app_id = $1') {
      for (const key of [...operatorSet]) {
        if (key.startsWith(`${params[0]}|`)) operatorSet.delete(key);
      }
      return { rows: [], rowCount: 1 };
    }
    if (text === 'DELETE FROM apps WHERE id = $1') {
      if (throwFkOnDelete.has(params[0])) {
        const err = new Error('update or delete on table "apps" violates foreign key constraint');
        err.code = '23503';
        throw err;
      }
      const deleted = appMap.delete(params[0]);
      return { rows: [], rowCount: deleted ? 1 : 0 };
    }
    throw new Error(`Unhandled SQL in unit test: ${text}`);
  }

  return {
    appMap,
    operatorSet,
    unusedLoginCodes,
    query,
    async connect() {
      return { query, release() {} };
    },
  };
}

test('DELETE /api/admin/apps/:appId enforces platform role, runtime protection, reference checks, and clean removal', async (t) => {
  const platformUser = randomUUID();
  const appOperator = randomUUID();
  const protectedId = randomUUID();
  const activeId = randomUUID();
  const fkFallbackId = randomUUID();
  const unusedId = randomUUID();

  const flagsByAppId = new Map([
    [activeId, {
      commerceVersions: true,
      routePricing: true,
      productDrafts: true,
      ordersOrSubscriptions: true,
      billingLedger: true,
      enterpriseSeats: true,
      modelApiKeys: true,
      userAuthorizations: true,
    }],
  ]);

  const pool = createMemoryAppPool({
    apps: [
      { id: protectedId, name: 'SuperWagie', description: 'Desktop', redirectUris: ['https://sw.example.test/cb'], enabled: true },
      { id: activeId, name: 'AgentWiki', description: 'Wiki', redirectUris: ['https://aw.example.test/cb'], enabled: true },
      { id: fkFallbackId, name: 'UnexpectedFK', description: '', redirectUris: ['https://fk.example.test/cb'], enabled: true },
      { id: unusedId, name: 'test', description: '', redirectUris: ['https://app.example.test/auth/callback'], enabled: true },
    ],
    operators: [
      { appId: activeId, userId: appOperator },
      { appId: unusedId, userId: appOperator },
    ],
    flagsByAppId,
    throwFkOnDelete: new Set([fkFallbackId]),
  });

  const app = Fastify();
  t.after(() => app.close());
  const auth = {
    preHandler: async (request) => {
      request.auth = { userId: request.headers['x-test-user'] };
    },
  };
  registerAppRoutes(app, pool, auth, auth, (s) => s.userId === platformUser, {
    protectedAppIds: [protectedId.toUpperCase()],
  });

  const req = (user, method, url, payload) => app.inject({
    headers: { 'x-test-user': user },
    method,
    url,
    payload,
  });

  // Non-platform app operator cannot delete or see delete flags
  assert.equal((await req(appOperator, 'DELETE', `/api/admin/apps/${unusedId}`)).statusCode, 403);
  const opDetail = (await req(appOperator, 'GET', `/api/admin/apps/${unusedId}`)).json().app;
  assert.equal(opDetail.canDelete, undefined);
  assert.equal(opDetail.deleteBlockReasons, undefined);

  // Invalid UUID -> 400, missing UUID -> 404
  assert.equal((await req(platformUser, 'DELETE', '/api/admin/apps/not-a-uuid')).statusCode, 400);
  assert.equal((await req(platformUser, 'DELETE', `/api/admin/apps/${randomUUID()}`)).statusCode, 404);

  // Protected native/device app is blocked even with zero DB references
  const protectedGet = (await req(platformUser, 'GET', `/api/admin/apps/${protectedId}`)).json().app;
  assert.equal(protectedGet.canDelete, false);
  assert.deepEqual(protectedGet.deleteBlockReasons, ['configured_device_app']);
  const protectedDel = await req(platformUser, 'DELETE', `/api/admin/apps/${protectedId}`);
  assert.equal(protectedDel.statusCode, 409);
  assert.deepEqual(protectedDel.json(), { error: 'app_in_use', reasons: ['configured_device_app'] });

  // App with historical business/user records reports all blocking reasons
  const expectedReasons = [
    'published_commerce_versions',
    'published_route_pricing',
    'product_drafts',
    'orders_or_subscriptions',
    'billing_ledger',
    'enterprise_seats',
    'model_api_keys',
    'user_authorizations',
  ];
  const activeGet = (await req(platformUser, 'GET', `/api/admin/apps/${activeId}`)).json().app;
  assert.equal(activeGet.canDelete, false);
  assert.deepEqual(activeGet.deleteBlockReasons, expectedReasons);
  const activePut = (await req(platformUser, 'PUT', `/api/admin/apps/${activeId}`, {
    name: 'AgentWiki',
    description: 'Updated',
    redirectUris: ['https://aw.example.test/cb'],
    enabled: false,
  })).json().app;
  assert.equal(activePut.canDelete, false);
  assert.deepEqual(activePut.deleteBlockReasons, expectedReasons);
  const activeDel = await req(platformUser, 'DELETE', `/api/admin/apps/${activeId}`);
  assert.equal(activeDel.statusCode, 409);
  assert.deepEqual(activeDel.json(), { error: 'app_in_use', reasons: expectedReasons });
  assert.equal(pool.appMap.has(activeId), true);

  // Unexpected PostgreSQL 23503 FK constraint rolls back savepoint and returns 409 instead of 500
  const fkDel = await req(platformUser, 'DELETE', `/api/admin/apps/${fkFallbackId}`);
  assert.equal(fkDel.statusCode, 409);
  assert.deepEqual(fkDel.json(), { error: 'app_in_use', reasons: ['referenced_records'] });
  assert.equal(pool.appMap.has(fkFallbackId), true);

  // Unused test app reports canDelete=true, cleans up operators & unused login codes, and deletes cleanly
  const unusedGet = (await req(platformUser, 'GET', `/api/admin/apps/${unusedId}`)).json().app;
  assert.equal(unusedGet.canDelete, true);
  assert.deepEqual(unusedGet.deleteBlockReasons, []);
  const deleted = await req(platformUser, 'DELETE', `/api/admin/apps/${unusedId}`);
  assert.equal(deleted.statusCode, 204);
  assert.equal(pool.appMap.has(unusedId), false);
  assert.equal(pool.unusedLoginCodes.has(unusedId), false);
  assert.equal(pool.operatorSet.has(`${unusedId}|${appOperator}`), false);
  assert.equal((await req(platformUser, 'DELETE', `/api/admin/apps/${unusedId}`)).statusCode, 404);
});
