import assert from 'node:assert/strict';
import test from 'node:test';
import { validateRoutePricingPublishInput } from '../src/commerce/validation.js';
import { inferInputModalities, productProviderForApp } from '../src/product-provider.js';
import {
  buildKnowispRoutes,
  KNOWISP_APP_DESCRIPTION,
  KNOWISP_APP_ID,
  KNOWISP_APP_NAME,
  KNOWISP_DEFAULT_REDIRECT_URIS,
  mergeKnowispCatalogRoutes,
  seedKnowisp,
} from '../src/seed/knowisp.js';

test('Knowisp baseline knowledge library routes pass validation in CN and US and cover all WeKnora core capabilities', () => {
  assert.deepEqual(
    productProviderForApp({ id: KNOWISP_APP_ID, name: KNOWISP_APP_NAME }),
    { id: 'knowisp', name: 'Knowisp' },
  );

  for (const [isUs, creditsPerCurrency] of [[false, 200], [true, 1500]]) {
    const routes = buildKnowispRoutes(isUs);
    assert.equal(routes.length, isUs ? 6 : 8);

    const modelIds = new Set(routes.map((r) => r.modelId));
    assert.ok(modelIds.has('text-embedding-v4'));
    assert.ok(modelIds.has('gte-rerank-v2'));
    assert.ok(modelIds.has('qwen3-vl-embedding'));
    assert.ok(modelIds.has('PaddleOCR-VL-1.8'));
    assert.ok(modelIds.has('qwen3-asr-flash'));
    assert.ok(modelIds.has('qwen3-tts-flash'));
    if (!isUs) {
      assert.ok(modelIds.has('deepseek-flash'));
      assert.ok(modelIds.has('deepseek-v4-pro'));
    }

    for (const r of routes) {
      assert.equal(r.entitlementFilter ?? null, null);
    }

    for (const accountKind of ['personal', 'enterprise']) {
      const parsed = validateRoutePricingPublishInput({
        accountKind,
        creditsPerCurrency,
        routes,
      });
      assert.equal(parsed.error, undefined, `Knowisp routes (${accountKind}, isUs=${isUs}) failed: ${parsed.error}`);
    }
  }
});

test('mergeKnowispCatalogRoutes merges live VLM and KnowledgeQA models while excluding image/video generation, APIRouter, and compatibility aliases', () => {
  const baseline = buildKnowispRoutes(false);
  const liveRoutes = [
    ...baseline.map((r) => ({ ...r })),
    // Live VLM vision models required by WeKnora vlm_config / image_processing_config
    {
      routeId: 'native:6918ac1f8497fbd57c88eab5ff17f7e6',
      modelId: 'qwen3-vl-plus',
      operation: 'chat',
      unit: '网关消费额度',
      minBillableQty: '1',
      meterVersion: 'm_native_quota_v1',
      routerRateVersion: 'a'.repeat(64),
      baseAmountDecimal: '0.0000146',
    },
    {
      routeId: 'native:05f881ec6f928f9f560745eb60daec24',
      modelId: 'qwen-vl-ocr',
      operation: 'chat',
      unit: '网关消费额度',
      minBillableQty: '1',
      meterVersion: 'm_native_quota_v1',
      routerRateVersion: 'b'.repeat(64),
      baseAmountDecimal: '0.0000146',
    },
    // Canonical KnowledgeQA / Wiki synthesis chat model
    {
      routeId: 'native:bc33b81a67813da0dfd8575c51a19be0',
      modelId: 'qwen3.8-max',
      operation: 'chat',
      unit: '网关消费额度',
      minBillableQty: '1',
      meterVersion: 'm_native_quota_v1',
      routerRateVersion: 'c'.repeat(64),
      baseAmountDecimal: '0.0000146',
    },
    // Compatibility alias must be excluded
    {
      routeId: 'native:compat_flash_alias',
      modelId: 'deepseek-v4.1-flash-1017',
      operation: 'chat',
      unit: '网关消费额度',
      minBillableQty: '1',
      meterVersion: 'm_native_quota_v1',
      routerRateVersion: 'd'.repeat(64),
      baseAmountDecimal: '0.0000146',
    },
    {
      routeId: 'native:vendor_slash_alias',
      modelId: 'ZHIPU/GLM-5.3-Flash',
      operation: 'chat',
      unit: '网关消费额度',
      minBillableQty: '1',
      meterVersion: 'm_native_quota_v1',
      routerRateVersion: 'e'.repeat(64),
      baseAmountDecimal: '0.0000146',
    },
    // Unrelated image/video generation & APIRouter data routes must be excluded
    {
      routeId: 'volc:doubao-seedream-5-5-261028',
      modelId: 'doubao-seedream-5-5-261028',
      operation: 'image_generation',
      unit: '张',
      minBillableQty: '1',
      meterVersion: 'm_volc_seedream_55_v1',
      routerRateVersion: 'r_volc_v1',
      baseAmountDecimal: '0.20',
    },
    {
      routeId: 'native:wan3_video',
      modelId: 'wan3.0-video',
      operation: 'video_generation',
      unit: '网关消费额度',
      minBillableQty: '1',
      meterVersion: 'm_native_quota_v1',
      routerRateVersion: 'f'.repeat(64),
      baseAmountDecimal: '0.0000146',
    },
    {
      routeId: 'shibo:bid:search',
      modelId: 'shibo/bid-search',
      operation: 'api_call',
      unit: '次',
      minBillableQty: '1',
      meterVersion: 'm_apir_dynamic_v1',
      routerRateVersion: 'r_apir_dynamic_v1',
      baseAmountDecimal: '0.1',
    },
  ];

  const merged = mergeKnowispCatalogRoutes(baseline, liveRoutes, {
    creditsPerCurrency: 200,
    compatibilityRouteIds: ['native:compat_flash_alias'],
  });

  const ids = merged.map((r) => r.modelId);
  assert.ok(ids.includes('qwen3-vl-plus'));
  assert.ok(ids.includes('qwen-vl-ocr'));
  assert.ok(ids.includes('qwen3.8-max'));
  assert.deepEqual(inferInputModalities('qwen3-vl-plus', ['chat']), ['text', 'image']);
  assert.deepEqual(inferInputModalities('qwen-vl-ocr', ['chat']), ['text', 'image']);

  assert.ok(!ids.includes('deepseek-v4.1-flash-1017'));
  assert.ok(!ids.includes('ZHIPU/GLM-5.3-Flash'));
  assert.ok(!ids.includes('doubao-seedream-5-5-261028'));
  assert.ok(!ids.includes('wan3.0-video'));
  assert.ok(!ids.includes('shibo/bid-search'));

  const vlPlus = merged.find((r) => r.modelId === 'qwen3-vl-plus');
  assert.equal(vlPlus.unihubMultiplier, '1.10');

  for (const accountKind of ['personal', 'enterprise']) {
    const parsed = validateRoutePricingPublishInput({
      accountKind,
      creditsPerCurrency: 200,
      routes: merged,
    });
    assert.equal(parsed.error, undefined);
  }
});

test('seedKnowisp preserves existing app description and redirectUris, skips empty commerce cards, and publishes personal & enterprise route pricing', async () => {
  const insertedApps = [];
  const updatedApps = [];
  const commerceVersions = [];
  const routeVersions = [];

  const makeMockPool = (existingRow = null) => {
    const client = {
      async query(sql, params = []) {
        if (sql.startsWith('BEGIN') || sql.startsWith('COMMIT') || sql.startsWith('ROLLBACK')) {
          return { rowCount: 0, rows: [] };
        }
        if (sql.includes('SELECT id, name, description') && sql.includes('FROM apps')) {
          return existingRow ? { rowCount: 1, rows: [existingRow] } : { rowCount: 0, rows: [] };
        }
        if (sql.includes('INSERT INTO apps')) {
          const row = {
            id: params[0],
            name: params[1],
            description: params[2],
            redirectUris: params[4],
            enabled: true,
          };
          insertedApps.push(row);
          return { rowCount: 1, rows: [row] };
        }
        if (sql.includes('UPDATE apps')) {
          updatedApps.push({ sql, params });
          return { rowCount: 1, rows: [existingRow] };
        }
        if (sql.includes('INSERT INTO commerce_versions') || sql.includes('INSERT INTO product_card_drafts')) {
          commerceVersions.push({ sql, params });
          return { rowCount: 1, rows: [] };
        }
        if (sql.includes('INSERT INTO route_pricing_versions')) {
          routeVersions.push({
            appId: params[2],
            accountKind: params[3],
            region: params[4],
            currency: params[5],
            creditsPerCurrency: params[6],
            routes: JSON.parse(params[8]),
          });
          return { rowCount: 1, rows: [] };
        }
        throw new Error(`Unexpected SQL in Knowisp seed test: ${sql}`);
      },
      release() {},
    };
    return { connect: async () => client };
  };

  // 1) Existing registered Knowisp app in production DB preserves redirect_uris & description untouched
  const existingApp = {
    id: KNOWISP_APP_ID,
    name: KNOWISP_APP_NAME,
    description: KNOWISP_APP_DESCRIPTION,
    redirectUris: ['https://115.57.141.130', 'https://1.194.19.41'],
    enabled: true,
  };
  let catalogCalls = 0;
  const seededExisting = await seedKnowisp(makeMockPool(existingApp), {
    operatorUserId: '00000000-0000-4000-8000-000000000099',
    region: 'cn',
    currency: 'CNY',
    routeCatalogUrl: 'http://127.0.0.1:14151/api/internal/unihub/route-catalog',
    catalogReader: async (opts) => {
      catalogCalls += 1;
      assert.equal(opts.managed, true);
      assert.equal(opts.gateway, 'llmrouter');
      return {
        routes: [
          ...buildKnowispRoutes(false).filter((r) => r.modelId !== 'PaddleOCR-VL-1.8' && !r.modelId.includes('asr') && !r.modelId.includes('tts')),
          {
            routeId: 'native:6918ac1f8497fbd57c88eab5ff17f7e6',
            modelId: 'qwen3-vl-plus',
            operation: 'chat',
            unit: '网关消费额度',
            minBillableQty: '1',
            meterVersion: 'm_native_quota_v1',
            routerRateVersion: '1'.repeat(64),
            baseAmountDecimal: '0.0000146',
          },
        ],
        independentRoutes: buildKnowispRoutes(false).filter(
          (r) => r.modelId === 'PaddleOCR-VL-1.8' || r.modelId.includes('asr') || r.modelId.includes('tts'),
        ),
        compatibilityRoutes: [
          {
            routeId: 'native:alias_1',
            modelId: 'deepseek-v4.1-flash-1017',
            operation: 'chat',
            unit: '网关消费额度',
            minBillableQty: '1',
            meterVersion: 'm_native_quota_v1',
            routerRateVersion: '2'.repeat(64),
            baseAmountDecimal: '0.0000146',
          },
        ],
      };
    },
  });

  assert.equal(catalogCalls, 1);
  assert.equal(insertedApps.length, 0);
  assert.equal(updatedApps.length, 0);
  assert.equal(commerceVersions.length, 0);
  assert.deepEqual(seededExisting.app.redirectUris, ['https://115.57.141.130', 'https://1.194.19.41']);
  assert.equal(routeVersions.length, 2);
  assert.deepEqual(routeVersions.map((v) => v.accountKind), ['personal', 'enterprise']);
  for (const version of routeVersions) {
    assert.equal(version.appId, KNOWISP_APP_ID);
    assert.equal(version.creditsPerCurrency, 200);
    assert.equal(version.routes.length, 9);
    assert.ok(version.routes.some((r) => r.modelId === 'qwen3-vl-plus'));
    assert.ok(version.routes.some((r) => r.modelId === 'PaddleOCR-VL-1.8'));
    assert.ok(!version.routes.some((r) => r.modelId === 'deepseek-v4.1-flash-1017'));
  }

  // 2) Fresh DB creates Knowisp with default KNOWISP_APP_ID and falls back to baseline routes offline
  const seededFresh = await seedKnowisp(makeMockPool(null), {
    operatorUserId: '00000000-0000-4000-8000-000000000099',
    region: 'cn',
    currency: 'CNY',
    routeCatalogUrl: '',
  });
  assert.equal(insertedApps.length, 1);
  assert.equal(insertedApps[0].id, KNOWISP_APP_ID);
  assert.deepEqual(seededFresh.app.redirectUris, [...KNOWISP_DEFAULT_REDIRECT_URIS]);
  assert.equal(routeVersions.length, 4);
  assert.equal(routeVersions[2].routes.length, 8);
});
