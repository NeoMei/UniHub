import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import Fastify from 'fastify';
import { registerAppRoutes } from '../src/apps.js';

function createMemoryAppPool({ apps = [], operators = [], keysByAppId = new Map(), flagsByAppId = new Map(), throwFkOnDelete = new Set() } = {}) {
  const appMap = new Map(apps.map((a) => [a.id, { ...a }]));
  const operatorSet = new Set(operators.map(({ appId, userId }) => `${appId}|${userId}`));
  const keyMap = new Map([...keysByAppId.entries()].map(([k, list]) => [k, list.map((x) => ({ ...x }))]));
  const savepoints = [];
  const purgeTokens = [];

  async function query(sql, params = []) {
    const text = sql.replace(/\s+/g, ' ').trim();
    if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') {
      return { rows: [], rowCount: 0 };
    }
    if (text.startsWith('SAVEPOINT ')) {
      savepoints.push({
        apps: new Map([...appMap.entries()].map(([k, v]) => [k, { ...v }])),
        operators: new Set(operatorSet),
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
    if (text === 'SELECT id, enabled FROM apps WHERE id = $1 FOR UPDATE') {
      const found = appMap.get(params[0]);
      return found ? { rows: [{ id: found.id, enabled: found.enabled }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (text.includes('AS "ordersOrSubscriptions"') && text.includes('AS "hasPurgeableConfig"')) {
      const flags = flagsByAppId.get(params[0]) ?? {};
      return {
        rows: [{
          ordersOrSubscriptions: Boolean(flags.ordersOrSubscriptions),
          billingLedger: Boolean(flags.billingLedger),
          enterpriseSeats: Boolean(flags.enterpriseSeats),
          hasPurgeableConfig: Boolean(flags.hasPurgeableConfig),
        }],
        rowCount: 1,
      };
    }
    if (text === "SELECT set_config('unihub.purging_disabled_app_id', $1, true)") {
      purgeTokens.push(params[0]);
      return { rows: [{ set_config: params[0] }], rowCount: 1 };
    }
    if (text === 'DELETE FROM model_api_keys WHERE app_id = $1 RETURNING id, status') {
      const rows = keyMap.get(params[0]) ?? [];
      keyMap.delete(params[0]);
      return { rows, rowCount: rows.length };
    }
    if (text.startsWith('DELETE FROM app_login_codes')) {
      return { rows: [], rowCount: 0 };
    }
    if (
      text === 'DELETE FROM product_card_drafts WHERE app_id = $1'
      || text === 'DELETE FROM commerce_versions WHERE app_id = $1'
      || text === 'DELETE FROM route_pricing_versions WHERE app_id = $1'
      || text === 'DELETE FROM device_authorizations WHERE app_id = $1'
      || text === 'DELETE FROM agentwiki_login_bindings WHERE app_id = $1'
      || text === 'DELETE FROM user_app_authorizations WHERE app_id = $1'
      || text === 'DELETE FROM enterprise_member_limits WHERE app_id = $1'
    ) {
      return { rows: [], rowCount: 0 };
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
    purgeTokens,
    query,
    async connect() {
      return { query, release() {} };
    },
  };
}

test('DELETE /api/admin/apps/:appId allows purging disabled zero-order apps while permanently protecting financial records', async (t) => {
  const platformUser = randomUUID();
  const appOperator = randomUUID();
  const protectedId = randomUUID();
  const financialId = randomUUID();
  const configuredDemoId = randomUUID();
  const fkFallbackId = randomUUID();
  const blankId = randomUUID();
  const activeKeyId = randomUUID();
  const revokedKeyId = randomUUID();
  const revokedNotifications = [];

  const flagsByAppId = new Map([
    [financialId, {
      ordersOrSubscriptions: true,
      billingLedger: true,
      enterpriseSeats: true,
      hasPurgeableConfig: true,
    }],
    [configuredDemoId, {
      ordersOrSubscriptions: false,
      billingLedger: false,
      enterpriseSeats: false,
      hasPurgeableConfig: true,
    }],
  ]);

  const pool = createMemoryAppPool({
    apps: [
      { id: protectedId, name: 'SuperWagie', description: 'Desktop', redirectUris: ['https://sw.example.test/cb'], enabled: false },
      { id: financialId, name: 'AgentWiki', description: 'Wiki', redirectUris: ['https://aw.example.test/cb'], enabled: false },
      { id: configuredDemoId, name: 'DocFlow AI', description: 'Demo', redirectUris: ['https://docflow.example.test/auth/callback'], enabled: true },
      { id: fkFallbackId, name: 'UnexpectedFK', description: '', redirectUris: ['https://fk.example.test/cb'], enabled: false },
      { id: blankId, name: 'test', description: '', redirectUris: ['https://app.example.test/auth/callback'], enabled: true },
    ],
    operators: [
      { appId: configuredDemoId, userId: appOperator },
      { appId: blankId, userId: appOperator },
    ],
    keysByAppId: new Map([
      [configuredDemoId, [
        { id: activeKeyId, status: 'active' },
        { id: revokedKeyId, status: 'revoked' },
      ]],
    ]),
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
    onRevokeModelKeys: async (ids) => { revokedNotifications.push(...ids); },
  });

  const req = (user, method, url, payload) => app.inject({
    headers: { 'x-test-user': user },
    method,
    url,
    payload,
  });

  // Non-platform app operator cannot delete or see delete flags
  assert.equal((await req(appOperator, 'DELETE', `/api/admin/apps/${blankId}`)).statusCode, 403);
  const opDetail = (await req(appOperator, 'GET', `/api/admin/apps/${blankId}`)).json().app;
  assert.equal(opDetail.canDelete, undefined);

  // Protected native/device app is blocked even when disabled
  const protectedDel = await req(platformUser, 'DELETE', `/api/admin/apps/${protectedId}`);
  assert.equal(protectedDel.statusCode, 409);
  assert.deepEqual(protectedDel.json(), { error: 'app_in_use', reasons: ['configured_device_app'] });

  // App with historical orders/ledger/seats is permanently blocked even when disabled
  const expectedFinancialReasons = ['orders_or_subscriptions', 'billing_ledger', 'enterprise_seats'];
  const finGet = (await req(platformUser, 'GET', `/api/admin/apps/${financialId}`)).json().app;
  assert.equal(finGet.canDelete, false);
  assert.deepEqual(finGet.deleteBlockReasons, expectedFinancialReasons);
  const finDel = await req(platformUser, 'DELETE', `/api/admin/apps/${financialId}`);
  assert.equal(finDel.statusCode, 409);
  assert.deepEqual(finDel.json(), { error: 'app_in_use', reasons: expectedFinancialReasons });

  // Configured zero-order app (DocFlow AI) requires disabling first, then purges cleanly and notifies active key revocation
  const enabledDemo = (await req(platformUser, 'GET', `/api/admin/apps/${configuredDemoId}`)).json().app;
  assert.equal(enabledDemo.canDelete, false);
  assert.deepEqual(enabledDemo.deleteBlockReasons, ['must_disable_first']);
  const blockedDemo = await req(platformUser, 'DELETE', `/api/admin/apps/${configuredDemoId}`);
  assert.equal(blockedDemo.statusCode, 409);
  assert.deepEqual(blockedDemo.json(), { error: 'app_in_use', reasons: ['must_disable_first'] });

  const disabledDemo = (await req(platformUser, 'PUT', `/api/admin/apps/${configuredDemoId}`, {
    name: 'DocFlow AI',
    description: 'Demo',
    redirectUris: ['https://docflow.example.test/auth/callback'],
    enabled: false,
  })).json().app;
  assert.equal(disabledDemo.canDelete, true);
  assert.deepEqual(disabledDemo.deleteBlockReasons, []);
  const purgedDemo = await req(platformUser, 'DELETE', `/api/admin/apps/${configuredDemoId}`);
  assert.equal(purgedDemo.statusCode, 204);
  assert.equal(pool.appMap.has(configuredDemoId), false);
  assert.deepEqual(pool.purgeTokens, [configuredDemoId]);
  assert.deepEqual(revokedNotifications, [activeKeyId]);

  // Unexpected PostgreSQL 23503 FK constraint rolls back savepoint and returns 409
  const fkDel = await req(platformUser, 'DELETE', `/api/admin/apps/${fkFallbackId}`);
  assert.equal(fkDel.statusCode, 409);
  assert.deepEqual(fkDel.json(), { error: 'app_in_use', reasons: ['referenced_records'] });

  // Blank test app deletes directly even while enabled
  assert.equal((await req(platformUser, 'DELETE', `/api/admin/apps/${blankId}`)).statusCode, 204);
  assert.equal(pool.appMap.has(blankId), false);
});
