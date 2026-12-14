import assert from 'node:assert/strict';
import test from 'node:test';
import { validateDraftInput, validateRoutePricingPublishInput } from '../src/commerce/validation.js';
import { productProviderForApp } from '../src/product-provider.js';
import {
  buildXuanGeneCards,
  buildXuanGeneRoutes,
  mergeXuanGeneCatalogRoutes,
  seedXuanGene,
  XUANGENE_APP_ID,
  XUANGENE_APP_NAME,
  XUANGENE_DEFAULT_REDIRECT_URIS,
  XUANGENE_TIER_ENTITLEMENTS,
} from '../src/seed/xuangene.js';

test('XuanGene product cards and chat-only routes pass commerce validation, >= 200% full-cost margin guards, and zero-inversion price ladders in CN and US', () => {
  assert.deepEqual(
    productProviderForApp({ id: XUANGENE_APP_ID, name: XUANGENE_APP_NAME }),
    { id: 'xuangene', name: 'XuanGene' },
  );

  assert.ok(XUANGENE_DEFAULT_REDIRECT_URIS.length >= 1 && XUANGENE_DEFAULT_REDIRECT_URIS.length <= 20);
  assert.ok(XUANGENE_DEFAULT_REDIRECT_URIS.includes('https://www.xuangene.com/api/auth/unihub/callback'));
  assert.ok(XUANGENE_DEFAULT_REDIRECT_URIS.includes('http://localhost:3000/api/auth/unihub/callback'));

  for (const [isUs, creditsPerCurrency] of [[false, 200], [true, 1500]]) {
    const { personalCards, enterpriseCards } = buildXuanGeneCards(isUs);
    assert.equal(personalCards.length, 7);
    assert.equal(enterpriseCards.length, 3);

    const byTier = new Map([...personalCards, ...enterpriseCards].map((c) => [c.tierId, c]));
    assert.ok(byTier.get('plus_monthly').tierRank < byTier.get('plus_yearly').tierRank);
    assert.ok(byTier.get('plus_yearly').tierRank < byTier.get('pro_monthly').tierRank);
    assert.ok(byTier.get('pro_monthly').tierRank < byTier.get('pro_yearly').tierRank);
    assert.ok(byTier.get('pro_yearly').tierRank < byTier.get('pack_1000').tierRank);
    assert.ok(byTier.get('pack_1000').tierRank < byTier.get('pack_5000').tierRank);
    assert.ok(byTier.get('pack_5000').tierRank < byTier.get('pack_20000').tierRank);
    assert.ok(byTier.get('ent_seat_monthly').tierRank < byTier.get('ent_seat_yearly').tierRank);
    assert.ok(byTier.get('ent_seat_yearly').tierRank < byTier.get('ent_pack_30000').tierRank);

    const infraMinorByTier = isUs
      ? { plus: 60, pro: 130, ent: 220, pack_1000: 3, pack_5000: 12, pack_20000: 45, ent_pack_30000: 65 }
      : { plus: 400, pro: 900, ent: 1500, pack_1000: 20, pack_5000: 80, pack_20000: 300, ent_pack_30000: 450 };

    for (const [accountKind, cards] of [['personal', personalCards], ['enterprise', enterpriseCards]]) {
      for (const card of cards) {
        const parsed = validateDraftInput({ accountKind, ...card });
        assert.ok(parsed, `${accountKind} card ${card.tierId} (isUs=${isUs}) must be valid`);

        if (card.productType === 'membership') {
          assert.ok(parsed.rule.entitlementKeys.length >= 13);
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
            assert.equal(parsed.rule.packEligibility, 'any_user');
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

    assert.ok(XUANGENE_TIER_ENTITLEMENTS.free.includes('quota:max_machines=2'));
    assert.ok(XUANGENE_TIER_ENTITLEMENTS.free.includes('feature:human_approval=true'));
    assert.ok(XUANGENE_TIER_ENTITLEMENTS.plus.includes('feature:subworkflow_reuse=true'));
    assert.ok(XUANGENE_TIER_ENTITLEMENTS.pro.includes('quota:max_workflows=unlimited'));
    assert.ok(XUANGENE_TIER_ENTITLEMENTS.pro.includes('feature:webhook_trigger=true'));
    assert.ok(XUANGENE_TIER_ENTITLEMENTS.enterprise.includes('feature:shared_machine_pool=true'));
    assert.ok(XUANGENE_TIER_ENTITLEMENTS.enterprise.includes('feature:audit_log=true'));

    const routes = buildXuanGeneRoutes(isUs);
    assert.ok(routes.length >= 1);
    assert.ok(routes.every((r) => r.operation === 'chat'));
    const validated = validateRoutePricingPublishInput({
      accountKind: 'personal',
      creditsPerCurrency,
      routes,
    });
    assert.ok(validated, `XuanGene baseline routes (isUs=${isUs}) must pass route validation`);
  }
});

test('mergeXuanGeneCatalogRoutes keeps only chat models and filters OCR, audio, embedding, image, video, and APIRouter routes', () => {
  const baseline = buildXuanGeneRoutes(false);
  const live = [
    {
      routeId: 'native:bc33b81a67813da0dfd8575c51a19be0',
      modelId: 'qwen3.8-max',
      operation: 'chat',
      unit: '网关消费额度',
      minBillableQty: '1',
      meterVersion: 'm_native_quota_v1',
      routerRateVersion: 'r_qwen_v1',
      baseAmountDecimal: '0.0000146',
    },
    {
      routeId: 'native:05f881ec6f928f9f560745eb60daec24',
      modelId: 'qwen-vl-ocr',
      operation: 'chat',
      unit: '网关消费额度',
      minBillableQty: '1',
      meterVersion: 'm_native_quota_v1',
      routerRateVersion: 'r_ocr_v1',
      baseAmountDecimal: '0.0000146',
    },
    {
      routeId: 'baidu:PaddleOCR-VL-1.8',
      modelId: 'PaddleOCR-VL-1.8',
      operation: 'ocr_parse',
      unit: '页',
      minBillableQty: '1',
      meterVersion: 'm_baidu_ocr_18_v1',
      routerRateVersion: 'r_baidu_v1',
      baseAmountDecimal: '0.03',
    },
    {
      routeId: 'ali:text-embedding-v4',
      modelId: 'text-embedding-v4',
      operation: 'embedding',
      unit: '1K tokens',
      minBillableQty: '0.04',
      meterVersion: 'm_ali_emb_v4',
      routerRateVersion: 'r_ali_v1',
      baseAmountDecimal: '0.0005',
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
      routeId: 'apir:shibo:tender-search',
      modelId: 'shibo-tender-search',
      operation: 'api_call',
      unit: '次',
      minBillableQty: '1',
      meterVersion: 'm_apir_dynamic_v1',
      routerRateVersion: 'r_apir_dynamic_v1',
      baseAmountDecimal: '0.04',
    },
  ];

  const merged = mergeXuanGeneCatalogRoutes(baseline, live, { creditsPerCurrency: 200 });
  const ids = merged.map((r) => r.modelId);
  assert.deepEqual(ids, ['deepseek-flash', 'deepseek-v4-pro', 'qwen3.8-max']);
  assert.ok(merged.every((r) => r.operation === 'chat'));
});

test('seedXuanGene discovers live chat models when catalogReader returns live routes', async () => {
  const capturedRoutes = [];
  const client = {
    async query(sql, params = []) {
      if (sql.startsWith('BEGIN') || sql.startsWith('COMMIT') || sql.startsWith('ROLLBACK')) return { rowCount: 0, rows: [] };
      if (sql.includes('SELECT id, name, description') && sql.includes('FROM apps')) return { rowCount: 0, rows: [] };
      if (sql.includes('INSERT INTO apps')) {
        return { rowCount: 1, rows: [{ id: params[0], name: params[1], description: params[2], redirectUris: params[4], enabled: true }] };
      }
      if (sql.includes('FROM commerce_versions')) return { rowCount: 0, rows: [] };
      if (sql.includes('INSERT INTO product_card_drafts')) {
        return { rowCount: 1, rows: [{ id: params[0], product_type: params[5], tier_id: params[6], tier_rank: params[7], rule_json: JSON.parse(params[8]), display_json: JSON.parse(params[9]) }] };
      }
      if (sql.includes('DELETE FROM product_card_drafts') || sql.includes('INSERT INTO commerce_versions')) return { rowCount: 0, rows: [] };
      if (sql.includes('INSERT INTO route_pricing_versions')) {
        capturedRoutes.push(JSON.parse(params[8]));
        return { rowCount: 0, rows: [] };
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    },
    release() {},
  };

  const result = await seedXuanGene({ connect: async () => client }, {
    operatorUserId: '00000000-0000-4000-8000-000000000001',
    region: 'cn',
    currency: 'CNY',
    routeCatalogUrl: 'http://127.0.0.1:14151/api/internal/unihub/route-catalog',
    catalogReader: async () => ({
      routes: [
        {
          routeId: 'native:9691a990ed008a6a0ce0bc6fb50dd45a',
          modelId: 'glm-5.3',
          operation: 'chat',
          unit: '网关消费额度',
          minBillableQty: '1',
          meterVersion: 'm_native_quota_v1',
          routerRateVersion: 'r_glm_v1',
          baseAmountDecimal: '0.0000146',
        },
      ],
    }),
  });

  assert.equal(result.app.id, XUANGENE_APP_ID);
  assert.equal(capturedRoutes.length, 2);
  assert.ok(capturedRoutes[0].some((r) => r.modelId === 'glm-5.3'));
  assert.ok(capturedRoutes[0].every((r) => r.operation === 'chat'));
});
