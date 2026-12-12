import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import fastify from 'fastify';
import { registerDeviceCommerce } from '../src/device-commerce.js';

const llmrouterAppId = 'b4e9c210-6f3a-4d8e-9a12-7c5f80e319ab';
const unallowedAppId = '11111111-1111-4111-8111-111111111111';

test('device commerce exposes /api/device/models, /api/device/public-models, and /api/device/public-store for allowed native apps', async (t) => {
  const bridge = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      region: 'cn',
      currency: 'CNY',
      routes: [
        {
          routeId: 'deepseek:deepseek-v4-pro',
          modelId: 'deepseek-v4-pro',
          operation: 'chat',
          unit: '1k_tokens',
          meterVersion: 'm_deepseek_split_v1',
          routerRateVersion: 'rv1',
          baseAmountDecimal: '0.016',
          minBillableQty: '0.001',
        },
      ],
    }));
  });
  await new Promise((resolve) => bridge.listen(0, '127.0.0.1', resolve));
  t.after(() => bridge.close());
  const bridgePort = bridge.address().port;

  const pool = {
    async query(sql, params = []) {
      if (sql.includes('SELECT id, name, enabled FROM apps WHERE id = $1')) {
        if (params[0] === llmrouterAppId) {
          return { rows: [{ id: llmrouterAppId, name: 'LLMRouter', enabled: true }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes('FROM commerce_versions')) {
        const kind = params[1];
        return {
          rows: [{
            id: kind === 'personal' ? '00000000-0000-4000-8000-000000000010' : '00000000-0000-4000-8000-000000000011',
            versionCode: 'v1',
            appId: llmrouterAppId,
            accountKind: kind,
            region: 'cn',
            currency: 'CNY',
            cardsSnapshot: [{ tierId: kind === 'personal' ? 'pack_2000' : 'ent_seat_monthly', display: { name: 'Pack' }, rule: { priceMinor: 2900 } }],
          }],
        };
      }
      if (sql.includes('FROM route_pricing_versions')) {
        return {
          rows: [{
            id: '00000000-0000-4000-8000-000000000020',
            versionCode: 'v1',
            appId: llmrouterAppId,
            accountKind: 'personal',
            region: 'cn',
            currency: 'CNY',
            creditsPerCurrency: 200,
            routesSnapshot: [
              {
                routeId: 'deepseek:deepseek-v4-pro',
                modelId: 'deepseek-v4-pro',
                operation: 'chat',
                unit: '1k_tokens',
                meterVersion: 'm_deepseek_split_v1',
                routerRateVersion: 'rv1',
                baseAmountDecimal: '0.016',
                unihubMultiplier: '1.00',
                minBillableQty: '0.001',
                unitLedgerUnits: '3200000',
                minLedgerUnits: '3200',
                entitlementFilter: null,
              },
            ],
          }],
        };
      }
      if (sql.includes('FROM accounts a') && sql.includes('LEFT JOIN enterprise_members m')) {
        return { rows: [{ id: '00000000-0000-4000-8000-000000000099', kind: 'personal' }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
  };

  const app = fastify();
  app.decorateRequest('deviceGrant', null);

  const requireGrant = async (req, reply) => {
    if (req.headers.authorization !== 'Bearer valid-grant') {
      return reply.code(401).send({ error: 'invalid_token' });
    }
    req.deviceGrant = {
      appId: llmrouterAppId,
      appName: 'LLMRouter',
      accountId: '00000000-0000-4000-8000-000000000099',
      userId: '00000000-0000-4000-8000-000000000088',
    };
  };

  registerDeviceCommerce(app, pool, requireGrant, {
    region: 'cn',
    currency: 'CNY',
    nativeAppIds: new Set([llmrouterAppId]),
    routerCatalogConfig: {
      routeCatalogUrl: `http://127.0.0.1:${bridgePort}/api/internal/unihub/route-catalog`,
    },
  });

  const deniedRes = await app.inject({ method: 'GET', url: `/api/device/public-models?appId=${unallowedAppId}` });
  assert.equal(deniedRes.statusCode, 400);

  const pubModels = await app.inject({ method: 'GET', url: `/api/device/public-models?appId=${llmrouterAppId}` });
  assert.equal(pubModels.statusCode, 200);
  const pubJson = pubModels.json();
  assert.equal(pubJson.app.id, llmrouterAppId);
  assert.equal(pubJson.models.length, 1);
  assert.equal(pubJson.models[0].modelId, 'deepseek-v4-pro');

  const pubStore = await app.inject({ method: 'GET', url: `/api/device/public-store?appId=${llmrouterAppId}` });
  assert.equal(pubStore.statusCode, 200);
  assert.equal(pubStore.json().personal.cards[0].tierId, 'pack_2000');

  const authModels = await app.inject({
    method: 'GET',
    url: '/api/device/models',
    headers: { authorization: 'Bearer valid-grant' },
  });
  assert.equal(authModels.statusCode, 200);
  assert.equal(authModels.json().models[0].modelId, 'deepseek-v4-pro');
});
