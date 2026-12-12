import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import fastify from 'fastify';
import { registerDeviceCommerce } from '../src/device-commerce.js';
import { deriveNativeModelCreditPricing } from '../src/commerce/native-model-pricing.js';

const llmrouterAppId = 'b4e9c210-6f3a-4d8e-9a12-7c5f80e319ab';
const unallowedAppId = '11111111-1111-4111-8111-111111111111';

test('deriveNativeModelCreditPricing translates m_native_quota_v1 expressions into pure retail Credit rates with zero base-cost leakage', () => {
  const glm = deriveNativeModelCreditPricing({
    expr: 'tier("standard", p * 0.109589041095890 + c * 0.383561643835616 + cr * 0.0315068493150685)',
    operation: 'chat',
    unitLedgerUnits: '3212',
    quotaPerUnit: '500000',
    groupMaxRatio: '2.5',
  });
  assert.deepEqual(glm.map((p) => p.display), [
    '缓存命中输入每百万 tokens 126.5 积分',
    '缓存未命中输入每百万 tokens 440 积分',
    '输出每百万 tokens 1540 积分',
  ]);

  const kimiCode = deriveNativeModelCreditPricing({
    expr: 'tier("standard", p * 0.890410958904110 + c * 3.69863013698630 + cc * 1.11301369863014 + cr * ((cc > 0 || param("messages.#(content.#(cache_control.type==\\"ephemeral\\"))") != nil || param("system.#(cache_control.type==\\"ephemeral\\"))") != nil) ? 0.0890410958904110 : 0.178082191780822))',
    operation: 'chat',
    unitLedgerUnits: '3212',
    quotaPerUnit: '500000',
    groupMaxRatio: '2.5',
  });
  assert.deepEqual(kimiCode.map((p) => p.display), [
    '缓存命中输入每百万 tokens 357.5 ~ 715 积分',
    '缓存未命中输入每百万 tokens 3575 积分',
    '输出每百万 tokens 14850 积分',
  ]);

  const qwenImg = deriveNativeModelCreditPricing({
    expr: 'u("output_image_type") == "qima_output_2k" ? tier("2K", u("input_image_count") * 0.00273972602739726 + u("image_count") * 0.0684931506849315) : tier("1K", u("input_image_count") * 0.00273972602739726 + u("image_count") * 0.0342465753424658)',
    operation: 'image_generation',
    unitLedgerUnits: '3358',
    quotaPerUnit: '500000',
    groupMaxRatio: '2.5',
  });
  assert.deepEqual(qwenImg.map((p) => p.display), ['143.75 ~ 287.5 积分 / 张']);

  const wanVideo = deriveNativeModelCreditPricing({
    expr: 'u("resolution") == "480P" ? tier("480P", u("seconds") * 0.0410958904109589) : u("resolution") == "720P" ? tier("720P", u("seconds") * 0.0821917808219178) : tier("1080P", u("seconds") * 0.164383561643836)',
    operation: 'video_generation',
    unitLedgerUnits: '3358',
    quotaPerUnit: '500000',
    groupMaxRatio: '2.5',
  });
  assert.deepEqual(wanVideo.map((p) => p.display), ['172.5 ~ 690 积分 / 秒']);

  const seedance = deriveNativeModelCreditPricing({
    expr: 'u("video_input") == "video" ? tier("ref", u("tokens") * 3.83561643835616 / 1000000) : tier("standard", u("tokens") * 6.30136986301370 / 1000000)',
    operation: 'video_generation',
    unitLedgerUnits: '3358',
    quotaPerUnit: '500000',
    groupMaxRatio: '2.5',
  });
  assert.deepEqual(seedance.map((p) => p.display), ['16100 ~ 26450 积分 / 百万 tokens']);
});

test('device commerce exposes pure retail Credit rates and strips all wholesale cost, multiplier, and supplier route internals', async (t) => {
  const bridge = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    res.writeHead(200, { 'content-type': 'application/json' });
    if (u.pathname === '/api/status') {
      res.end(JSON.stringify({
        success: true,
        data: { quota_per_unit: 500000, usd_exchange_rate: 7.3 },
      }));
      return;
    }
    if (u.pathname === '/api/pricing') {
      res.end(JSON.stringify({
        success: true,
        group_ratio: { default: 2.5, vip: 2.5 },
        data: [
          {
            model_name: 'glm-5.3-flash',
            billing_mode: 'tiered_expr',
            billing_expr: 'tier("standard", p * 0.109589041095890 + c * 0.383561643835616 + cr * 0.0315068493150685)',
          },
          {
            model_name: 'vanchin/deepseek-v4-pro',
            billing_mode: 'tiered_expr',
            billing_expr: 'tier("standard", p * 1.64383561643836 + c * 3.28767123287671)',
          },
        ],
      }));
      return;
    }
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
        {
          routeId: 'native:0d8724178b098d01df9c71a161bf3801',
          modelId: 'glm-5.3-flash',
          operation: 'chat',
          unit: '网关消费额度',
          meterVersion: 'm_native_quota_v1',
          routerRateVersion: 'rv_native_1',
          baseAmountDecimal: '0.0000146',
          minBillableQty: '1',
        },
        {
          routeId: 'native:c62310202266074942c89b1fdd3a7f2a',
          modelId: 'vanchin/deepseek-v4-pro',
          operation: 'chat',
          unit: '网关消费额度',
          meterVersion: 'm_native_quota_v1',
          routerRateVersion: 'rv_native_2',
          baseAmountDecimal: '0.0000146',
          minBillableQty: '1',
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
            cardsSnapshot: [{ tierId: kind === 'personal' ? 'pack_2000' : 'ent_seat_monthly', display: { name: 'Pack' }, rule: { priceMinor: 6200 } }],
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
              {
                routeId: 'native:0d8724178b098d01df9c71a161bf3801',
                modelId: 'glm-5.3-flash',
                operation: 'chat',
                unit: '网关消费额度',
                meterVersion: 'm_native_quota_v1',
                routerRateVersion: 'rv_native_1',
                baseAmountDecimal: '0.0000146',
                unihubMultiplier: '1.10',
                minBillableQty: '1',
                unitLedgerUnits: '3212',
                minLedgerUnits: '3212',
                entitlementFilter: null,
              },
              {
                routeId: 'native:c62310202266074942c89b1fdd3a7f2a',
                modelId: 'vanchin/deepseek-v4-pro',
                operation: 'chat',
                unit: '网关消费额度',
                meterVersion: 'm_native_quota_v1',
                routerRateVersion: 'rv_native_2',
                baseAmountDecimal: '0.0000146',
                unihubMultiplier: '1.10',
                minBillableQty: '1',
                unitLedgerUnits: '3212',
                minLedgerUnits: '3212',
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
      nativePricingBaseUrl: `http://127.0.0.1:${bridgePort}`,
    },
  });

  const deniedRes = await app.inject({ method: 'GET', url: `/api/device/public-models?appId=${unallowedAppId}` });
  assert.equal(deniedRes.statusCode, 400);

  const pubModels = await app.inject({ method: 'GET', url: `/api/device/public-models?appId=${llmrouterAppId}` });
  assert.equal(pubModels.statusCode, 200);
  const pubRaw = pubModels.body;
  const pubJson = pubModels.json();

  assert.equal(pubJson.app.id, llmrouterAppId);
  assert.deepEqual(pubJson.models.map((m) => m.modelId), ['deepseek-v4-pro', 'glm-5.3-flash']);

  const glmModel = pubJson.models.find((m) => m.modelId === 'glm-5.3-flash');
  assert.deepEqual(glmModel.pricing.map((p) => p.display), [
    '缓存命中输入每百万 tokens 126.5 积分',
    '缓存未命中输入每百万 tokens 440 积分',
    '输出每百万 tokens 1540 积分',
  ]);

  // Strict zero wholesale / base-cost / multiplier / supplier leakage assertions
  for (const forbidden of [
    '实扣金额',
    'creditsPerCurrency',
    'unihubMultiplier',
    '1.10',
    '200 积分',
    'CNY',
    '网关消费额度',
    'vanchin',
    '"routes"',
    'pricingVersionId',
    'pricingVersionCode',
    'meterVersion',
    'routerRateVersion',
  ]) {
    assert.ok(!pubRaw.includes(forbidden), `public-models must never leak "${forbidden}"`);
  }

  const pubStore = await app.inject({ method: 'GET', url: `/api/device/public-store?appId=${llmrouterAppId}` });
  assert.equal(pubStore.statusCode, 200);
  assert.equal(pubStore.json().personal.cards[0].tierId, 'pack_2000');

  const authModels = await app.inject({
    method: 'GET',
    url: '/api/device/models',
    headers: { authorization: 'Bearer valid-grant' },
  });
  assert.equal(authModels.statusCode, 200);
  assert.ok(!authModels.body.includes('实扣金额'));
  assert.ok(!authModels.body.includes('creditsPerCurrency'));
  assert.ok(!authModels.body.includes('"routes"'));
});
