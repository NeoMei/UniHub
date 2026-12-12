import assert from 'node:assert/strict';
import test from 'node:test';
import { validateDraftInput, validateRoutePricingPublishInput } from '../src/commerce/validation.js';
import { inferInputModalities, productProviderForApp } from '../src/product-provider.js';
import {
  buildKnowispCards,
  buildKnowispRoutes,
  KNOWISP_APP_DESCRIPTION,
  KNOWISP_APP_ID,
  KNOWISP_APP_NAME,
  KNOWISP_DEFAULT_REDIRECT_URIS,
  KNOWISP_TIER_ENTITLEMENTS,
  mergeKnowispCatalogRoutes,
  seedKnowisp,
} from '../src/seed/knowisp.js';

test('Knowisp product cards and baseline routes pass commerce validation, >= 200% full-cost margin guards, and zero-inversion price ladders in CN and US', () => {
  assert.deepEqual(
    productProviderForApp({ id: KNOWISP_APP_ID, name: KNOWISP_APP_NAME }),
    { id: 'knowisp', name: 'Knowisp' },
  );

  for (const [isUs, creditsPerCurrency] of [[false, 200], [true, 1500]]) {
    const { personalCards, enterpriseCards } = buildKnowispCards(isUs);
    assert.equal(personalCards.length, 7);
    assert.equal(enterpriseCards.length, 3);

    const byTier = new Map([...personalCards, ...enterpriseCards].map((c) => [c.tierId, c]));
    assert.ok(byTier.get('pack_1000').tierRank < byTier.get('pack_5000').tierRank);
    assert.ok(byTier.get('pack_5000').tierRank < byTier.get('pack_20000').tierRank);
    assert.ok(byTier.get('pack_20000').tierRank < byTier.get('plus_monthly').tierRank);
    assert.ok(byTier.get('plus_monthly').tierRank < byTier.get('plus_yearly').tierRank);
    assert.ok(byTier.get('plus_yearly').tierRank < byTier.get('pro_monthly').tierRank);
    assert.ok(byTier.get('pro_monthly').tierRank < byTier.get('pro_yearly').tierRank);
    assert.ok(byTier.get('ent_seat_monthly').tierRank < byTier.get('ent_seat_yearly').tierRank);
    assert.ok(byTier.get('ent_seat_yearly').tierRank < byTier.get('ent_pack_30000').tierRank);

    const infraMinorByTier = isUs
      ? { plus: 65, pro: 140, ent: 230, pack_1000: 3, pack_5000: 12, pack_20000: 45, ent_pack_30000: 65 }
      : { plus: 440, pro: 950, ent: 1550, pack_1000: 20, pack_5000: 80, pack_20000: 300, ent_pack_30000: 450 };

    for (const [accountKind, cards] of [['personal', personalCards], ['enterprise', enterpriseCards]]) {
      for (const card of cards) {
        const parsed = validateDraftInput({ accountKind, ...card });
        assert.ok(parsed, `${accountKind} card ${card.tierId} (isUs=${isUs}) must be valid`);

        if (card.productType === 'membership') {
          assert.ok(
            parsed.rule.entitlementKeys.length >= 13,
            `${card.tierId} must carry KB, document, storage, bandwidth, API key, and Knowisp feature entitlements`,
          );
          const months = parsed.rule.billingCycle === 'yearly' ? 12 : 1;
          const totalCredits = (parsed.rule.baseCredits + parsed.rule.bonusCredits) * months;
          const lowestPriceMinor = parsed.rule.recurringPriceMinor ?? parsed.rule.priceMinor;
          const maxUpstreamMinor = (totalCredits * 100) / creditsPerCurrency;
          const tierPrefix = card.tierId.startsWith('plus') ? 'plus' : card.tierId.startsWith('pro') ? 'pro' : 'ent';
          const fullCostMinor = maxUpstreamMinor + infraMinorByTier[tierPrefix] * months;
          const netAfterAffiliateAndFee = lowestPriceMinor * (1 - 0.10 - 0.006);
          const netCostProfitRatio = (netAfterAffiliateAndFee - fullCostMinor) / fullCostMinor;
          assert.ok(
            netCostProfitRatio >= 2.0,
            `${card.tierId} (isUs=${isUs}) full-cost net profit below +200% redline: ratio=${(netCostProfitRatio * 100).toFixed(1)}%`,
          );
        } else {
          if (accountKind === 'personal') {
            assert.equal(parsed.rule.packEligibility, 'any_user', `${card.tierId} must be purchasable without a subscription`);
          }
          const lowestPriceMinor = parsed.rule.memberPriceMinor ?? parsed.rule.priceMinor;
          const maxUpstreamMinor = (parsed.rule.packCredits * 100) / creditsPerCurrency;
          const fullCostMinor = maxUpstreamMinor + infraMinorByTier[card.tierId];
          const netAfterAffiliateAndFee = lowestPriceMinor * (1 - 0.10 - 0.006);
          const netCostProfitRatio = (netAfterAffiliateAndFee - fullCostMinor) / fullCostMinor;
          assert.ok(
            netCostProfitRatio >= 2.0,
            `${card.tierId} (isUs=${isUs}) pack full-cost net profit below +200% redline: ratio=${(netCostProfitRatio * 100).toFixed(1)}%`,
          );
        }
      }
    }

    // Strict zero-inversion checks across packs, monthly subscriptions, and yearly subscriptions
    const packStdPer1k = (id) => (byTier.get(id).rule.priceMinor * 1000) / byTier.get(id).rule.packCredits;
    const packMemPer1k = (id) => (byTier.get(id).rule.memberPriceMinor * 1000) / byTier.get(id).rule.packCredits;
    const subStdPer1k = (id) => {
      const r = byTier.get(id).rule;
      const months = r.billingCycle === 'yearly' ? 12 : 1;
      return (r.priceMinor * 1000) / ((r.baseCredits + r.bonusCredits) * months);
    };
    const subRecPer1k = (id) => {
      const r = byTier.get(id).rule;
      const months = r.billingCycle === 'yearly' ? 12 : 1;
      return (r.recurringPriceMinor * 1000) / ((r.baseCredits + r.bonusCredits) * months);
    };

    assert.ok(packStdPer1k('pack_1000') > packStdPer1k('pack_5000'));
    assert.ok(packStdPer1k('pack_5000') > packStdPer1k('pack_20000'));
    assert.ok(packMemPer1k('pack_1000') > packMemPer1k('pack_5000'));
    assert.ok(packMemPer1k('pack_5000') > packMemPer1k('pack_20000'));

    assert.ok(subStdPer1k('plus_monthly') > subStdPer1k('pro_monthly'));
    assert.ok(subRecPer1k('plus_monthly') > subRecPer1k('pro_monthly'));
    assert.ok(subStdPer1k('plus_yearly') > subStdPer1k('pro_yearly'));
    assert.ok(subRecPer1k('plus_yearly') > subRecPer1k('pro_yearly'));

    assert.ok(byTier.get('plus_yearly').rule.priceMinor < byTier.get('plus_monthly').rule.recurringPriceMinor * 12);
    assert.ok(byTier.get('pro_yearly').rule.priceMinor < byTier.get('pro_monthly').rule.recurringPriceMinor * 12);
    assert.ok(byTier.get('ent_seat_yearly').rule.priceMinor < byTier.get('ent_seat_monthly').rule.priceMinor * 12);

    assert.ok(KNOWISP_TIER_ENTITLEMENTS.free.includes('quota:max_knowledge_bases=2'));
    assert.ok(KNOWISP_TIER_ENTITLEMENTS.free.includes('feature:cited_qa=true'));
    assert.ok(KNOWISP_TIER_ENTITLEMENTS.plus.includes('quota:max_knowledge_bases=10'));
    assert.ok(KNOWISP_TIER_ENTITLEMENTS.plus.includes('feature:web_search_agent=true'));
    assert.ok(KNOWISP_TIER_ENTITLEMENTS.plus.includes('feature:artifact_generation=true'));
    assert.ok(KNOWISP_TIER_ENTITLEMENTS.pro.includes('quota:max_total_docs=unlimited'));
    assert.ok(KNOWISP_TIER_ENTITLEMENTS.pro.includes('feature:wiki_graph_synthesis=true'));
    assert.ok(KNOWISP_TIER_ENTITLEMENTS.enterprise.includes('feature:shared_kb_pool=true'));
    assert.ok(KNOWISP_TIER_ENTITLEMENTS.enterprise.includes('feature:audit_log=true'));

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
      routeId: 'volc:doubao-seedance-2-5-260628',
      modelId: 'doubao-seedance-2-5-260628',
      operation: 'video_generation',
      unit: '秒',
      minBillableQty: '1',
      meterVersion: 'm_native_quota_v1',
      routerRateVersion: 'e'.repeat(64),
      baseAmountDecimal: '0.50',
    },
    {
      routeId: 'shibo:bid:search',
      modelId: 'shibo/bid-search',
      operation: 'api_call',
      unit: '次',
      minBillableQty: '1',
      meterVersion: 'm_apir_dynamic_v1',
      routerRateVersion: 'r_apir_dynamic_v1',
      baseAmountDecimal: '0.10',
    },
    {
      routeId: 'baidu:paddleocr-vl',
      modelId: 'paddleocr-vl',
      operation: 'ocr_parse',
      unit: '页',
      minBillableQty: '1',
      meterVersion: 'm_baidu_ocr_vl_v1',
      routerRateVersion: 'r_baidu_v1',
      baseAmountDecimal: '0.03',
    },
    {
      routeId: 'baidu:PaddleOCR-VL-1.6',
      modelId: 'PaddleOCR-VL-1.6',
      operation: 'ocr_parse',
      unit: '页',
      minBillableQty: '1',
      meterVersion: 'm_baidu_ocr_16_v1',
      routerRateVersion: 'r_baidu_v1',
      baseAmountDecimal: '0.03',
    },
  ];

  const merged = mergeKnowispCatalogRoutes(baseline, liveRoutes, {
    creditsPerCurrency: 200,
    compatibilityRouteIds: ['native:compat_flash_alias'],
  });

  assert.equal(merged.length, baseline.length + 3);
  assert.ok(merged.some((r) => r.modelId === 'qwen3-vl-plus' && r.unihubMultiplier === '1.10'));
  assert.ok(merged.some((r) => r.modelId === 'qwen-vl-ocr' && r.unihubMultiplier === '1.10'));
  assert.ok(merged.some((r) => r.modelId === 'qwen3.8-max' && r.unihubMultiplier === '1.10'));
  assert.ok(!merged.some((r) => r.modelId === 'deepseek-v4.1-flash-1017'));
  assert.ok(!merged.some((r) => r.modelId === 'doubao-seedream-5-5-261028'));
  assert.ok(!merged.some((r) => r.modelId === 'doubao-seedance-2-5-260628'));
  assert.ok(!merged.some((r) => r.routeId === 'shibo:bid:search'));
  assert.ok(!merged.some((r) => r.routeId === 'baidu:paddleocr-vl'));
  assert.ok(!merged.some((r) => r.routeId === 'baidu:PaddleOCR-VL-1.6'));

  assert.deepEqual(inferInputModalities('qwen3-vl-plus', ['chat']), ['text', 'image']);
  assert.deepEqual(inferInputModalities('qwen-vl-ocr', ['chat']), ['text', 'image']);

  for (const accountKind of ['personal', 'enterprise']) {
    const parsed = validateRoutePricingPublishInput({
      accountKind,
      creditsPerCurrency: 200,
      routes: merged,
    });
    assert.equal(parsed.error, undefined);
  }
});

test('seedKnowisp preserves existing app description and redirectUris while publishing personal & enterprise product cards and route pricing', async () => {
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
        if (sql.includes('FROM commerce_versions')) {
          return { rowCount: 0, rows: [] };
        }
        if (sql.includes('INSERT INTO product_card_drafts')) {
          return {
            rowCount: 1,
            rows: [{
              id: params[0],
              product_type: params[5],
              tier_id: params[6],
              tier_rank: params[7],
              rule_json: JSON.parse(params[8]),
              display_json: JSON.parse(params[9]),
            }],
          };
        }
        if (sql.includes('DELETE FROM product_card_drafts')) {
          return { rowCount: 0, rows: [] };
        }
        if (sql.includes('INSERT INTO commerce_versions')) {
          commerceVersions.push({ accountKind: params[3], cards: JSON.parse(params[6]) });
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
  assert.deepEqual(seededExisting.app.redirectUris, ['https://115.57.141.130', 'https://1.194.19.41']);
  assert.equal(commerceVersions.length, 2);
  assert.equal(commerceVersions[0].accountKind, 'personal');
  assert.equal(commerceVersions[0].cards.length, 7);
  assert.equal(commerceVersions[1].accountKind, 'enterprise');
  assert.equal(commerceVersions[1].cards.length, 3);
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
  assert.equal(commerceVersions.length, 4);
  assert.equal(routeVersions.length, 4);
  assert.equal(routeVersions[2].routes.length, 8);
});
