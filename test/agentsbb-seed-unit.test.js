import assert from 'node:assert/strict';
import test from 'node:test';
import { validateDraftInput, validateRoutePricingPublishInput } from '../src/commerce/validation.js';
import {
  AGENTSBB_APP_DESCRIPTION,
  AGENTSBB_APP_ID,
  AGENTSBB_TIER_ENTITLEMENTS,
  buildAgentsBBCards,
  buildAgentsBBRoutes,
  seedAgentsBB,
} from '../src/seed/agentsbb.js';

test('AgentsBB declarative seed cards and routes pass commerce validation and margin guards in CN and US', () => {
  for (const [isUs, creditsPerCurrency] of [[false, 200], [true, 1500]]) {
    const { personalCards, enterpriseCards } = buildAgentsBBCards(isUs);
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

    for (const [accountKind, cards] of [['personal', personalCards], ['enterprise', enterpriseCards]]) {
      for (const card of cards) {
        const parsed = validateDraftInput({ accountKind, ...card });
        assert.ok(parsed, `${accountKind} card ${card.tierId} (isUs=${isUs}) must be valid`);

        const infraMinorByTier = isUs
          ? { plus: 60, pro: 130, ent: 220, pack_1000: 3, pack_5000: 12, pack_20000: 45, ent_pack_30000: 65 }
          : { plus: 350, pro: 850, ent: 1450, pack_1000: 20, pack_5000: 80, pack_20000: 300, ent_pack_30000: 450 };

        if (card.productType === 'membership') {
          assert.ok(
            parsed.rule.entitlementKeys.length >= 12,
            `${card.tierId} must carry device, role, round, room, storage, bandwidth, and feature entitlements`,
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

    assert.ok(AGENTSBB_TIER_ENTITLEMENTS.free.includes('quota:max_devices=1'));
    assert.ok(AGENTSBB_TIER_ENTITLEMENTS.free.includes('quota:max_roles_per_room=3'));
    assert.ok(AGENTSBB_TIER_ENTITLEMENTS.plus.includes('quota:max_devices=3'));
    assert.ok(AGENTSBB_TIER_ENTITLEMENTS.plus.includes('quota:max_roles_per_room=5'));
    assert.ok(AGENTSBB_TIER_ENTITLEMENTS.pro.includes('quota:max_devices=10'));
    assert.ok(AGENTSBB_TIER_ENTITLEMENTS.pro.includes('quota:max_roles_per_room=8'));
    assert.ok(AGENTSBB_TIER_ENTITLEMENTS.enterprise.includes('quota:max_devices=unlimited'));
    assert.ok(AGENTSBB_TIER_ENTITLEMENTS.enterprise.includes('quota:max_roles_per_room=8'));
    assert.ok(AGENTSBB_TIER_ENTITLEMENTS.enterprise.includes('feature:shared_device_pool=true'));
    assert.ok(AGENTSBB_TIER_ENTITLEMENTS.enterprise.includes('feature:audit_log=true'));

    const routes = buildAgentsBBRoutes(isUs);
    assert.equal(routes.length, isUs ? 5 : 7);
    if (!isUs) {
      assert.ok(routes.some((r) => r.modelId === 'deepseek-flash'));
      assert.ok(routes.some((r) => r.modelId === 'deepseek-v4-pro'));
    }
    assert.ok(routes.some((r) => r.modelId === 'qwen3-asr-flash'));
    assert.ok(routes.some((r) => r.modelId === 'qwen3-tts-flash'));
    assert.ok(routes.some((r) => r.modelId === 'PaddleOCR-VL-1.8'));

    for (const accountKind of ['personal', 'enterprise']) {
      const parsedRoutes = validateRoutePricingPublishInput({
        accountKind,
        creditsPerCurrency,
        routes,
      });
      assert.equal(parsedRoutes.error, undefined, `routes (${accountKind}, isUs=${isUs}) failed: ${parsedRoutes.error}`);
    }
  }
});

test('seedAgentsBB honors explicit appId on fresh DB and syncs placeholder description on existing app while preserving redirectUris', async () => {
  const insertedApps = [];
  const updatedDescriptions = [];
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
        if (sql.includes('UPDATE apps SET description')) {
          updatedDescriptions.push({ id: params[0], description: params[1] });
          return {
            rowCount: 1,
            rows: [{ ...existingRow, description: params[1] }],
          };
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
          routeVersions.push({ accountKind: params[3], routes: JSON.parse(params[8]) });
          return { rowCount: 1, rows: [] };
        }
        throw new Error(`Unexpected SQL in AgentsBB seed test: ${sql}`);
      },
      release() {},
    };
    return { connect: async () => client };
  };

  // 1) Fresh DB inserts default AGENTSBB_APP_ID
  const fresh = await seedAgentsBB(makeMockPool(null), {
    operatorUserId: '00000000-0000-4000-8000-000000000099',
    region: 'cn',
    currency: 'CNY',
  });
  assert.equal(fresh.app.id, AGENTSBB_APP_ID);
  assert.equal(insertedApps.length, 1);
  assert.equal(commerceVersions.length, 2);
  assert.equal(commerceVersions[0].cards.length, 7);
  assert.equal(commerceVersions[1].cards.length, 3);
  assert.equal(routeVersions.length, 2);
  assert.equal(routeVersions[0].routes.length, 7);

  // 2) Existing production row ("虾说一气") keeps redirectUris & UUID while upgrading description
  const existing = await seedAgentsBB(
    makeMockPool({
      id: AGENTSBB_APP_ID,
      name: 'AgentsBB',
      description: '虾说一气',
      redirectUris: ['https://113.249.120.24'],
      enabled: true,
    }),
    {
      operatorUserId: '00000000-0000-4000-8000-000000000099',
      region: 'cn',
      currency: 'CNY',
    },
  );
  assert.equal(existing.app.id, AGENTSBB_APP_ID);
  assert.equal(existing.app.description, AGENTSBB_APP_DESCRIPTION);
  assert.deepEqual(existing.app.redirectUris, ['https://113.249.120.24']);
  assert.equal(insertedApps.length, 1);
  assert.deepEqual(updatedDescriptions, [{ id: AGENTSBB_APP_ID, description: AGENTSBB_APP_DESCRIPTION }]);
});
