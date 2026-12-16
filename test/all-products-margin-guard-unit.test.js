import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { seedAgentsBB } from '../src/seed/agentsbb.js';
import { seedAgentWiki } from '../src/seed/agentwiki.js';
import { seedAPIRouter } from '../src/seed/apirouter.js';
import { seedDocFlow } from '../src/seed/docflow.js';
import { seedKnowisp } from '../src/seed/knowisp.js';
import { seedLLMRouter } from '../src/seed/llmrouter.js';
import { seedSuperWagie } from '../src/seed/superwagie.js';
import { seedTenderApps } from '../src/seed/tender.js';
import { seedXuanGene } from '../src/seed/xuangene.js';

function createCapturingSeedPool() {
  const apps = new Map();
  const commerceByAppKind = new Map();
  const routesByAppKind = new Map();

  const client = {
    async query(sql, params = []) {
      if (sql.startsWith('BEGIN') || sql.startsWith('COMMIT') || sql.startsWith('ROLLBACK')) {
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes('SELECT id, name, description') && sql.includes('FROM apps')) {
        const [appId, appName] = params;
        for (const row of apps.values()) {
          if ((appId && row.id === appId) || row.name === appName) {
            return { rowCount: 1, rows: [row] };
          }
        }
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes('INSERT INTO apps')) {
        const row = {
          id: params[0],
          name: params[1],
          description: params[2],
          redirectUris: params[4],
          enabled: true,
        };
        apps.set(row.id, row);
        return { rowCount: 1, rows: [row] };
      }
      if (sql.includes('UPDATE apps SET')) {
        const row = apps.get(params[0]);
        return { rowCount: 1, rows: [row] };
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
        const appId = params[2];
        const accountKind = params[3];
        commerceByAppKind.set(`${appId}:${accountKind}`, JSON.parse(params[6]));
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes('INSERT INTO route_pricing_versions')) {
        const appId = params[2];
        const accountKind = params[3];
        routesByAppKind.set(`${appId}:${accountKind}`, {
          creditsPerCurrency: params[6],
          routes: JSON.parse(params[8]),
        });
        return { rowCount: 1, rows: [] };
      }
      throw new Error(`Unexpected SQL in margin guard capture pool: ${sql}`);
    },
    release() {},
  };

  return {
    pool: { connect: async () => client },
    apps,
    commerceByAppKind,
    routesByAppKind,
  };
}

/**
 * Per-product monthly (for memberships) or per-pack (for credit_packs) infrastructure,
 * storage, bandwidth, and IM overhead in minor currency units (fen for CNY, cents for USD).
 */
function resolveInfraMinor(appName, tierId, productType, isUs, months, credits) {
  if (appName === 'SuperWagie') {
    if (productType === 'membership') {
      if (tierId.startsWith('pro')) return (isUs ? 20 : 100) * months;
      if (tierId.startsWith('max')) return (isUs ? 40 : 200) * months;
      if (tierId.startsWith('ultra')) return (isUs ? 80 : 600) * months;
      return (isUs ? 35 : 200) * months;
    }
    return Math.max(isUs ? 2 : 5, Math.round((credits / 1000) * (isUs ? 3 : 15)));
  }
  if (appName === 'DocFlow AI') {
    if (productType === 'membership') {
      if (tierId.startsWith('standard')) return (isUs ? 30 : 200) * months;
      if (tierId.startsWith('pro')) return (isUs ? 60 : 400) * months;
      return (isUs ? 60 : 400) * months;
    }
    return isUs ? 5 : 30;
  }
  if (appName === 'AgentWiki') {
    const table = isUs
      ? { plus: 55, pro: 120, ent: 200, pack_1000: 3, pack_5000: 12, pack_20000: 45, ent_pack_30000: 65 }
      : { plus: 360, pro: 800, ent: 1350, pack_1000: 20, pack_5000: 80, pack_20000: 300, ent_pack_30000: 450 };
    if (productType === 'membership') {
      const key = tierId.startsWith('plus') ? 'plus' : tierId.startsWith('pro') ? 'pro' : 'ent';
      return table[key] * months;
    }
    return table[tierId];
  }
  if (appName === 'Knowisp') {
    const table = isUs
      ? { plus: 65, pro: 140, ent: 230, pack_1000: 3, pack_5000: 12, pack_20000: 45, ent_pack_30000: 65 }
      : { plus: 440, pro: 950, ent: 1550, pack_1000: 20, pack_5000: 80, pack_20000: 300, ent_pack_30000: 450 };
    if (productType === 'membership') {
      const key = tierId.startsWith('plus') ? 'plus' : tierId.startsWith('pro') ? 'pro' : 'ent';
      return table[key] * months;
    }
    return table[tierId];
  }
  if (appName === 'AgentsBB') {
    const table = isUs
      ? { plus: 60, pro: 130, ent: 220, pack_1000: 3, pack_5000: 12, pack_20000: 45, ent_pack_30000: 65 }
      : { plus: 350, pro: 850, ent: 1450, pack_1000: 20, pack_5000: 80, pack_20000: 300, ent_pack_30000: 450 };
    if (productType === 'membership') {
      const key = tierId.startsWith('plus') ? 'plus' : tierId.startsWith('pro') ? 'pro' : 'ent';
      return table[key] * months;
    }
    return table[tierId];
  }
  if (appName === 'XuanGene') {
    const table = isUs
      ? { plus: 60, pro: 130, ent: 220, pack_1000: 3, pack_5000: 12, pack_20000: 45, ent_pack_30000: 65 }
      : { plus: 400, pro: 900, ent: 1500, pack_1000: 20, pack_5000: 80, pack_20000: 300, ent_pack_30000: 450 };
    if (productType === 'membership') {
      const key = tierId.startsWith('plus') ? 'plus' : tierId.startsWith('pro') ? 'pro' : 'ent';
      return table[key] * months;
    }
    return table[tierId];
  }
  if (appName === 'LLMRouter' || appName === 'APIRouter') {
    const table = isUs
      ? { plus: 25, pro: 50, max: 120, ent: 60, pack_2000: 5, pack_3000: 8, pack_10000: 25, pack_50000: 80, pack_200000: 220, ent_pack_50000: 80, ent_pack_200000: 220 }
      : { plus: 150, pro: 300, max: 800, ent: 400, pack_2000: 30, pack_3000: 50, pack_10000: 150, pack_50000: 500, pack_200000: 1500, ent_pack_50000: 500, ent_pack_200000: 1500 };
    if (productType === 'membership') {
      const key = tierId.startsWith('plus') ? 'plus' : tierId.startsWith('pro') ? 'pro' : tierId.startsWith('max') ? 'max' : 'ent';
      return table[key] * months;
    }
    return table[tierId];
  }
  // Tender Radar & BiddingInfo
  const tenderTable = isUs
    ? { pro: 45, ent: 75, pack_3000: 8, pack_10000: 25, pack_30000: 60, ent_pack_50000: 90 }
    : { pro: 300, ent: 500, pack_3000: 50, pack_10000: 150, pack_30000: 400, ent_pack_50000: 600 };
  if (productType === 'membership') {
    const key = tierId.startsWith('pro') ? 'pro' : 'ent';
    return tenderTable[key] * months;
  }
  return tenderTable[tierId];
}

test('all 10 UniHub-integrated products enforce >= 200% full-cost net profit margin across CN and US', async () => {
  const operatorUserId = randomUUID();

  for (const [region, currency, isUs] of [['cn', 'CNY', false], ['us', 'USD', true]]) {
    const cap = createCapturingSeedPool();
    await seedSuperWagie(cap.pool, { operatorUserId, region, currency });
    await seedDocFlow(cap.pool, { operatorUserId, region, currency });
    await seedAgentWiki(cap.pool, { operatorUserId, region, currency });
    await seedAgentsBB(cap.pool, { operatorUserId, region, currency });
    await seedLLMRouter(cap.pool, { operatorUserId, region, currency, discoverLiveRoutes: false });
    await seedAPIRouter(cap.pool, { operatorUserId, region, currency, discoverLiveRoutes: false });
    await seedKnowisp(cap.pool, { operatorUserId, region, currency, discoverLiveRoutes: false });
    await seedXuanGene(cap.pool, { operatorUserId, region, currency, discoverLiveRoutes: false });
    await seedTenderApps(cap.pool, { operatorUserId, region, currency });

    assert.equal(cap.apps.size, 10, `expected all 10 seeded apps in region=${region}`);

    for (const app of cap.apps.values()) {
      const isCommercialDataApp = app.name === 'APIRouter'
        || app.name === '估界·招投标商机雷达'
        || app.name === '通用招投标信息查询';

      for (const accountKind of ['personal', 'enterprise']) {
        const routeBundle = cap.routesByAppKind.get(`${app.id}:${accountKind}`);
        assert.ok(routeBundle && routeBundle.routes.length > 0, `${app.name} (${region}/${accountKind}) must publish routes`);

        for (const r of routeBundle.routes) {
          assert.ok(
            Number(r.unihubMultiplier) >= 1.0,
            `${app.name} route ${r.routeId} multiplier ${r.unihubMultiplier} must be >= 1.0`,
          );
          if (r.operation === 'ocr_parse') {
            assert.equal(r.modelId, 'PaddleOCR-VL-1.8', `${app.name} OCR model must be upgraded to PaddleOCR-VL-1.8`);
            assert.equal(r.routeId, 'baidu:PaddleOCR-VL-1.8', `${app.name} OCR routeId must be baidu:PaddleOCR-VL-1.8`);
            assert.equal(r.meterVersion, 'm_baidu_ocr_18_v1', `${app.name} OCR meterVersion must be m_baidu_ocr_18_v1`);
          }
        }

        const cards = cap.commerceByAppKind.get(`${app.id}:${accountKind}`) ?? [];
        assert.ok(cards.length > 0, `${app.name} (${region}/${accountKind}) must publish product cards`);

        const shiboRoutes = isCommercialDataApp
          ? routeBundle.routes.filter((r) => r.operation === 'api_call')
          : [];
        const nonShiboRoutes = isCommercialDataApp
          ? routeBundle.routes.filter((r) => r.operation !== 'api_call')
          : routeBundle.routes;
        const minShiboCreditsPerCall = shiboRoutes.length > 0
          ? Math.min(...shiboRoutes.map(
            (r) => Number(r.baseAmountDecimal) * Number(r.unihubMultiplier) * routeBundle.creditsPerCurrency,
          ))
          : null;
        const minNonShiboMultiplier = nonShiboRoutes.length > 0
          ? Math.min(...nonShiboRoutes.map((r) => Number(r.unihubMultiplier)))
          : null;
        const shiboUpstreamMinorPerCall = isUs ? 0.56 : (200 * 100) / 5400; // $0.0056 or 3.7037 fen

        const byTier = new Map(cards.map((c) => [c.tierId, c]));

        for (const card of cards) {
          const months = card.productType === 'membership' && card.rule.billingCycle === 'yearly' ? 12 : 1;
          const totalCredits = card.productType === 'membership'
            ? (card.rule.baseCredits + (card.rule.bonusCredits || 0)) * months
            : card.rule.packCredits;
          const lowestPriceMinor = card.productType === 'membership'
            ? (card.rule.recurringPriceMinor ?? card.rule.priceMinor)
            : (card.rule.memberPriceMinor ?? card.rule.priceMinor);

          const shiboUpstreamMinor = minShiboCreditsPerCall
            ? (totalCredits / minShiboCreditsPerCall) * shiboUpstreamMinorPerCall
            : 0;
          const nonShiboUpstreamMinor = minNonShiboMultiplier
            ? (totalCredits * 100) / (routeBundle.creditsPerCurrency * minNonShiboMultiplier)
            : 0;
          const maxUpstreamMinor = Math.max(shiboUpstreamMinor, nonShiboUpstreamMinor);
          const infraMinor = resolveInfraMinor(app.name, card.tierId, card.productType, isUs, months, totalCredits);
          const fullCostMinor = maxUpstreamMinor + infraMinor;

          // Deduct 10% affiliate partner commission + 0.6% payment channel fee across all tiers
          const netAfterAffiliateAndFee = lowestPriceMinor * (1 - 0.10 - 0.006);
          const netCostProfitRatio = (netAfterAffiliateAndFee - fullCostMinor) / fullCostMinor;

          assert.ok(
            netCostProfitRatio >= 2.0,
            `${app.name} [${region}/${accountKind}] ${card.tierId} full-cost net profit ${(netCostProfitRatio * 100).toFixed(1)}% is below +200% redline (lowestMinor=${lowestPriceMinor}, netMinor=${netAfterAffiliateAndFee.toFixed(1)}, upstreamMinor=${maxUpstreamMinor.toFixed(1)}, infraMinor=${infraMinor})`,
          );

          // Ensure yearly standard price never exceeds 12x recurring monthly price when paired
          if (card.productType === 'membership' && card.tierId.endsWith('_yearly')) {
            const monthlyPeer = byTier.get(card.tierId.replace(/_yearly$/, '_monthly'));
            if (monthlyPeer) {
              const monthlyLowest = monthlyPeer.rule.recurringPriceMinor ?? monthlyPeer.rule.priceMinor;
              assert.ok(
                card.rule.priceMinor <= monthlyLowest * 12,
                `${app.name} [${region}/${accountKind}] ${card.tierId} (${card.rule.priceMinor}) exceeds 12x ${monthlyPeer.tierId} recurring (${monthlyLowest * 12})`,
              );
            }
          }
        }
      }
    }
  }
});
