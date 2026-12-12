import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import test from 'node:test';
import Fastify from 'fastify';
import { buildApp } from '../src/app.js';
import { appHandoffPath, appHandoffReturnUrl, appHandoffTarget, readAppHandoff } from '../src/apps.js';
import { registerCatalogRoutes, sanitizePublicCatalogResult } from '../src/commerce/catalog.js';
import { validateDraftInput, validateRoutePricingPublishInput } from '../src/commerce/validation.js';
import { registerRuntimeControlRoutes } from '../src/integrations/runtime-controls.js';
import { normalizeActivityUsage, productProviderForApp } from '../src/product-provider.js';
import {
  APIROUTER_APP_DESCRIPTION,
  APIROUTER_APP_ID,
  APIROUTER_APP_NAME,
  APIROUTER_DEFAULT_MULTIPLIER,
  APIROUTER_REDIRECT_URIS,
  APIROUTER_TIER_ENTITLEMENTS,
  buildAPIRouterCards,
  buildAPIRouterRoutes,
  mergeAPIRouterCatalogRoutes,
  seedAPIRouter,
} from '../src/seed/apirouter.js';

test('APIRouter standalone app cards and 14 routes pass commerce validation, 200%+ cost profit guards, and zero-inversion price ladders in CN and US', () => {
  assert.deepEqual(
    productProviderForApp({ id: APIROUTER_APP_ID, name: APIROUTER_APP_NAME }),
    { id: 'apirouter', name: 'APIRouter' },
  );
  assert.equal(APIROUTER_DEFAULT_MULTIPLIER, '2.00');

  for (const [isUs, creditsPerCurrency, rawUpstreamMinorPerCall, actualUpstreamMinorPerCall] of [
    [false, 100, 4, 3.704], // 0.03704 CNY actual (0.04 CNY budget cap) per standard 20-credit call
    [true, 700, 0.6, 0.56], // $0.0056~$0.006 per standard 21-credit call
  ]) {
    const { personalCards, enterpriseCards } = buildAPIRouterCards(isUs);
    assert.equal(personalCards.length, 10);
    assert.equal(enterpriseCards.length, 4);

    const byTier = new Map([...personalCards, ...enterpriseCards].map((c) => [c.tierId, c]));
    assert.ok(byTier.get('pack_3000').tierRank < byTier.get('pack_10000').tierRank);
    assert.ok(byTier.get('pack_10000').tierRank < byTier.get('pack_50000').tierRank);
    assert.ok(byTier.get('pack_50000').tierRank < byTier.get('pack_200000').tierRank);
    assert.ok(byTier.get('pack_200000').tierRank < byTier.get('plus_monthly').tierRank);
    assert.ok(byTier.get('plus_monthly').tierRank < byTier.get('plus_yearly').tierRank);
    assert.ok(byTier.get('plus_yearly').tierRank < byTier.get('pro_monthly').tierRank);
    assert.ok(byTier.get('pro_monthly').tierRank < byTier.get('pro_yearly').tierRank);
    assert.ok(byTier.get('pro_yearly').tierRank < byTier.get('max_monthly').tierRank);
    assert.ok(byTier.get('max_monthly').tierRank < byTier.get('max_yearly').tierRank);
    assert.ok(byTier.get('ent_seat_monthly').tierRank < byTier.get('ent_seat_yearly').tierRank);
    assert.ok(byTier.get('ent_seat_yearly').tierRank < byTier.get('ent_pack_50000').tierRank);
    assert.ok(byTier.get('ent_pack_50000').tierRank < byTier.get('ent_pack_200000').tierRank);

    const routes = buildAPIRouterRoutes(isUs);
    assert.equal(routes.length, 14);
    for (const r of routes) {
      assert.equal(r.unihubMultiplier, '2.00');
      assert.equal(r.entitlementFilter ?? null, null, `${r.routeId} must not gate pay-as-you-go pack buyers`);
    }

    const minCreditsPerCall = Math.min(
      ...routes.map((r) => Number(r.baseAmountDecimal) * Number(r.unihubMultiplier) * creditsPerCurrency),
    );

    for (const [accountKind, cards] of [['personal', personalCards], ['enterprise', enterpriseCards]]) {
      for (const card of cards) {
        const parsed = validateDraftInput({ accountKind, ...card });
        assert.ok(parsed, `${accountKind} card ${card.tierId} (isUs=${isUs}) must be valid`);

        if (card.productType === 'membership') {
          assert.ok(
            parsed.rule.entitlementKeys.length >= 9,
            `${card.tierId} must declare quota and REST/MCP protocol entitlements`,
          );
          const months = parsed.rule.billingCycle === 'yearly' ? 12 : 1;
          const totalCredits = (parsed.rule.baseCredits + parsed.rule.bonusCredits) * months;
          const lowestPriceMinor = parsed.rule.recurringPriceMinor ?? parsed.rule.priceMinor;
          const maxCalls = totalCredits / minCreditsPerCall;
          const maxCapUpstreamMinor = maxCalls * rawUpstreamMinorPerCall;
          const maxActualUpstreamMinor = maxCalls * actualUpstreamMinorPerCall;
          assert.ok(
            lowestPriceMinor >= maxCapUpstreamMinor * 4.0,
            `${card.tierId} (isUs=${isUs}) below 4.0x budget cap floor: price=${lowestPriceMinor}, upstream=${maxCapUpstreamMinor}`,
          );
          const netAfterAffiliateAndFee = lowestPriceMinor * (1 - 0.10 - 0.006);
          const netCostProfitRatio = (netAfterAffiliateAndFee - maxActualUpstreamMinor) / maxActualUpstreamMinor;
          assert.ok(
            netCostProfitRatio >= 2.5,
            `${card.tierId} (isUs=${isUs}) net profit on procurement cost below +250% (+200% redline): ratio=${netCostProfitRatio}`,
          );
        } else {
          if (accountKind === 'personal') {
            assert.equal(parsed.rule.packEligibility, 'any_user', `${card.tierId} must be purchasable without a subscription`);
          }
          const lowestPriceMinor = parsed.rule.memberPriceMinor ?? parsed.rule.priceMinor;
          const maxCalls = parsed.rule.packCredits / minCreditsPerCall;
          const maxCapUpstreamMinor = maxCalls * rawUpstreamMinorPerCall;
          const maxActualUpstreamMinor = maxCalls * actualUpstreamMinorPerCall;
          assert.ok(
            lowestPriceMinor >= maxCapUpstreamMinor * 4.6,
            `${card.tierId} (isUs=${isUs}) below 4.6x Token pack floor: price=${lowestPriceMinor}, upstream=${maxCapUpstreamMinor}`,
          );
          const netAfterAffiliateAndFee = lowestPriceMinor * (1 - 0.10 - 0.006);
          const netCostProfitRatio = (netAfterAffiliateAndFee - maxActualUpstreamMinor) / maxActualUpstreamMinor;
          assert.ok(
            netCostProfitRatio >= 3.0,
            `${card.tierId} (isUs=${isUs}) pack net profit on cost below +300%: ratio=${netCostProfitRatio}`,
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

    assert.ok(packStdPer1k('pack_3000') > packStdPer1k('pack_10000'));
    assert.ok(packStdPer1k('pack_10000') > packStdPer1k('pack_50000'));
    assert.ok(packStdPer1k('pack_50000') > packStdPer1k('pack_200000'));

    assert.ok(packMemPer1k('pack_3000') > packMemPer1k('pack_10000'));
    assert.ok(packMemPer1k('pack_10000') > packMemPer1k('pack_50000'));
    assert.ok(packMemPer1k('pack_50000') > packMemPer1k('pack_200000'));

    assert.ok(subStdPer1k('plus_monthly') > subStdPer1k('pro_monthly'));
    assert.ok(subStdPer1k('pro_monthly') > subStdPer1k('max_monthly'));
    assert.ok(subRecPer1k('plus_monthly') > subRecPer1k('pro_monthly'));
    assert.ok(subRecPer1k('pro_monthly') > subRecPer1k('max_monthly'));

    assert.ok(subStdPer1k('plus_yearly') > subStdPer1k('pro_yearly'));
    assert.ok(subStdPer1k('pro_yearly') > subStdPer1k('max_yearly'));
    assert.ok(subRecPer1k('plus_yearly') > subRecPer1k('pro_yearly'));
    assert.ok(subRecPer1k('pro_yearly') > subRecPer1k('max_yearly'));

    // Expiring monthly/yearly recurring subscriptions must beat non-expiring packs per 1k credits
    assert.ok(subRecPer1k('plus_monthly') < packMemPer1k('pack_10000'));
    assert.ok(subRecPer1k('pro_monthly') < packMemPer1k('pack_50000'));
    assert.ok(subRecPer1k('max_monthly') < packMemPer1k('pack_200000'));
    assert.ok(subStdPer1k('plus_yearly') < packMemPer1k('pack_200000'));

    // Standard yearly price must always be cheaper than 12x recurring monthly price
    assert.ok(byTier.get('plus_yearly').rule.priceMinor < byTier.get('plus_monthly').rule.recurringPriceMinor * 12);
    assert.ok(byTier.get('pro_yearly').rule.priceMinor < byTier.get('pro_monthly').rule.recurringPriceMinor * 12);
    assert.ok(byTier.get('max_yearly').rule.priceMinor < byTier.get('max_monthly').rule.recurringPriceMinor * 12);

    assert.ok(APIROUTER_TIER_ENTITLEMENTS.free.includes('feature:rest_json_api=true'));
    assert.ok(APIROUTER_TIER_ENTITLEMENTS.free.includes('feature:streamable_http_mcp=true'));
    assert.ok(APIROUTER_TIER_ENTITLEMENTS.enterprise.includes('feature:shared_credit_pool=true'));
    assert.ok(APIROUTER_TIER_ENTITLEMENTS.enterprise.includes('feature:member_cycle_limits=true'));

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

test('mergeAPIRouterCatalogRoutes merges live APIRouter routes and strictly excludes LLMRouter model routes', () => {
  const baseline = buildAPIRouterRoutes(false);
  const liveRoutes = [
    ...baseline.map((r) => (r.routeId === 'shibo:bid:search' ? { ...r, baseAmountDecimal: '0.12' } : { ...r })),
    // New future commercial data API onboarded in APIRouter
    {
      routeId: 'tyc:company:registry',
      modelId: 'tyc/company-registry',
      operation: 'api_call',
      unit: '次',
      minBillableQty: '1',
      meterVersion: 'm_apir_dynamic_v1',
      routerRateVersion: 'r_apir_dynamic_v1',
      baseAmountDecimal: '0.25',
    },
    // LLMRouter chat/embedding routes must never leak into APIRouter standalone app
    {
      routeId: 'deepseek:deepseek-flash',
      modelId: 'deepseek-flash',
      operation: 'chat',
      unit: '1K tokens',
      minBillableQty: '0.001',
      meterVersion: 'deepseek-v4.1-flash-chat-v1',
      routerRateVersion: 'deepseek-v4.1-flash-cn-20261017-v1',
      baseAmountDecimal: '0.008',
    },
    {
      routeId: 'native:kimi_k27_code',
      modelId: 'kimi-k2.7-code',
      operation: 'chat',
      unit: '网关消费额度',
      minBillableQty: '1',
      meterVersion: 'm_native_quota_v1',
      routerRateVersion: 'a'.repeat(64),
      baseAmountDecimal: '0.0000144',
    },
  ];

  const merged = mergeAPIRouterCatalogRoutes(baseline, liveRoutes, { creditsPerCurrency: 100 });
  assert.equal(merged.length, 15);
  assert.ok(!merged.some((r) => r.routeId === 'deepseek:deepseek-flash'));
  assert.ok(!merged.some((r) => r.routeId === 'native:kimi_k27_code'));
  assert.equal(merged.find((r) => r.routeId === 'shibo:bid:search')?.baseAmountDecimal, '0.12');
  assert.equal(merged.find((r) => r.routeId === 'shibo:bid:search')?.unihubMultiplier, '2.00');
  assert.equal(merged.find((r) => r.routeId === 'tyc:company:registry')?.unihubMultiplier, '2.00');

  const validated = validateRoutePricingPublishInput({
    accountKind: 'personal',
    creditsPerCurrency: 100,
    routes: merged,
  });
  assert.equal(validated.error, undefined);
});

test('seedAPIRouter inserts fresh app with live route discovery and merges missing redirectUris on existing app', async () => {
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
        if (sql.includes('UPDATE apps SET')) {
          const next = {
            ...existingRow,
            ...(sql.includes('description = $2, redirect_uris = $3')
              ? { description: params[1], redirectUris: params[2] }
              : sql.includes('description = $2')
                ? { description: params[1] }
                : { redirectUris: params[1] }),
          };
          updatedApps.push(next);
          return { rowCount: 1, rows: [next] };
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
        throw new Error(`Unexpected SQL in APIRouter seed test: ${sql}`);
      },
      release() {},
    };
    return { connect: async () => client };
  };

  const fresh = await seedAPIRouter(makeMockPool(null), {
    operatorUserId: '00000000-0000-4000-8000-000000000099',
    region: 'cn',
    currency: 'CNY',
    apiRouterCatalogUrl: 'http://127.0.0.1:14200/api/internal/unihub/route-catalog',
    catalogReader: async () => ({
      routes: [
        ...buildAPIRouterRoutes(false),
        {
          routeId: 'amap:geo:geocode',
          modelId: 'amap/geocode',
          operation: 'api_call',
          unit: '次',
          minBillableQty: '1',
          meterVersion: 'm_apir_dynamic_v1',
          routerRateVersion: 'r_apir_dynamic_v1',
          baseAmountDecimal: '0.05',
        },
      ],
    }),
  });

  assert.equal(fresh.app.id, APIROUTER_APP_ID);
  assert.deepEqual(fresh.app.redirectUris, [...APIROUTER_REDIRECT_URIS]);
  assert.equal(commerceVersions.length, 2);
  assert.equal(commerceVersions[0].cards.length, 10);
  assert.equal(commerceVersions[1].cards.length, 4);
  assert.equal(routeVersions.length, 2);
  assert.equal(routeVersions[0].routes.length, 15);
  assert.ok(routeVersions[0].routes.some((r) => r.routeId === 'amap:geo:geocode'));

  const existing = await seedAPIRouter(
    makeMockPool({
      id: APIROUTER_APP_ID,
      name: 'APIRouter',
      description: '旧描述',
      redirectUris: ['https://custom.apirouter.example.com/callback'],
      enabled: true,
    }),
    {
      operatorUserId: '00000000-0000-4000-8000-000000000099',
      region: 'cn',
      currency: 'CNY',
      apiRouterCatalogUrl: 'http://127.0.0.1:14200/api/internal/unihub/route-catalog',
      catalogReader: async () => {
        throw new Error('apirouter offline');
      },
    },
  );
  assert.equal(existing.app.description, APIROUTER_APP_DESCRIPTION);
  assert.ok(existing.app.redirectUris.includes('https://custom.apirouter.example.com/callback'));
  for (const uri of APIROUTER_REDIRECT_URIS) {
    assert.ok(existing.app.redirectUris.includes(uri), `missing merged redirectUri ${uri}`);
  }
  assert.equal(updatedApps.length, 1);
});

test('sanitizePublicCatalogResult and normalizeActivityUsage scrub confidential upstream supplier slugs and expand 14 REST/MCP services', () => {
  const parsed = validateRoutePricingPublishInput({
    accountKind: 'personal',
    creditsPerCurrency: 100,
    routes: buildAPIRouterRoutes(false),
  });
  assert.equal(parsed.error, undefined);

  // Group by modelId the same way resolveCatalogModels does (12 grouped models from 14 routes)
  const byModel = new Map();
  for (const r of parsed.value.routes) {
    if (!byModel.has(r.modelId)) byModel.set(r.modelId, []);
    byModel.get(r.modelId).push(r);
  }
  const rawResult = {
    app: { id: APIROUTER_APP_ID, name: APIROUTER_APP_NAME, providerId: 'apirouter', providerName: 'APIRouter' },
    hasAppSeat: true,
    models: [...byModel.entries()].map(([modelId, routes]) => ({
      modelId,
      operations: ['api_call'],
      pricing: [{ unit: '次', minLedgerUnits: routes[0].unitLedgerUnits, maxLedgerUnits: routes[0].unitLedgerUnits, display: '20.00 积分 / 次' }],
      routes,
    })),
  };

  const sanitized = sanitizePublicCatalogResult(rawResult);
  assert.equal(sanitized.models.length, 14, 'all 14 distinct REST & MCP services should be expanded');
  const serialized = JSON.stringify(sanitized);
  assert.ok(!/shibo/i.test(serialized), 'sanitized customer catalog must never leak shibo slug');
  assert.ok(!serialized.includes('世舶'), 'sanitized customer catalog must never leak Chinese supplier name');

  const aiSearch = sanitized.models.find((m) => m.modelId === 'bidding:ai-search');
  assert.equal(aiSearch?.displayName, 'AI 自然语言标讯语义解析检索');
  assert.equal(aiSearch?.publicPath, '/v1/bidding/ai-search');
  assert.equal(aiSearch?.mcpToolName, 'bidding_ai_semantic_search');
  assert.equal(aiSearch?.pricing[0]?.display, '80.00 积分 / 次');

  const activityUsage = normalizeActivityUsage({
    qty: 1,
    unit: '次',
    routeId: 'shibo:company:contacts',
    modelId: 'shibo/company-contacts',
    cacheHit: true,
  });
  assert.equal(activityUsage.routeId, 'company:profile:contacts');
  assert.equal(activityUsage.modelId, 'baiyuan/company-contacts');
});

test('GET /api/public/gateway-endpoint preserves default LLMRouter response and serves APIRouter origin for ?gateway=apirouter', async (t) => {
  const app = Fastify();
  t.after(() => app.close());
  const mockPool = {
    async query() {
      return { rows: [] };
    },
  };
  registerRuntimeControlRoutes(
    app,
    mockPool,
    { preHandler: async () => {} },
    { preHandler: async () => {} },
    () => false,
    {
      region: 'cn',
      currency: 'CNY',
      lagoConfig: {},
      routerAdminConfig: { publicOrigin: 'https://llmrouter.quukk.com' },
      apiRouterAdminConfig: { publicOrigin: 'https://apirouter.quukk.com', baseUrl: 'http://127.0.0.1:14200' },
    },
  );

  const defaultRes = await app.inject('/api/public/gateway-endpoint');
  assert.equal(defaultRes.statusCode, 200);
  assert.deepEqual(defaultRes.json(), { origin: 'https://llmrouter.quukk.com' });

  const apirRes = await app.inject('/api/public/gateway-endpoint?gateway=apirouter');
  assert.equal(apirRes.statusCode, 200);
  assert.equal(apirRes.headers['cache-control'], 'no-store');
  assert.deepEqual(apirRes.json(), { origin: 'https://apirouter.quukk.com' });
});

test('APIRouter /handoff actions, referral forwarding, and CSP-clean SSR console pages work end-to-end', async (t) => {
  const mockPool = {
    async query(sql, params = []) {
      if (sql.includes('SELECT region, currency FROM deployment_region')) {
        return { rows: [{ region: 'cn', currency: 'CNY' }] };
      }
      if (sql.includes("to_regclass('wallet_accounts')")) {
        return { rows: [{ present: false }] };
      }
      if (sql.includes('FROM apps WHERE id = $1 AND enabled AND $2 = ANY(redirect_uris)')) {
        const [appId, redirectUri] = params;
        if (appId === APIROUTER_APP_ID && APIROUTER_REDIRECT_URIS.includes(redirectUri)) {
          return { rows: [{ id: APIROUTER_APP_ID, name: APIROUTER_APP_NAME }] };
        }
        return { rows: [] };
      }
      return { rows: [], rowCount: 0 };
    },
    async connect() {
      return {
        query: (sql, params) => mockPool.query(sql, params),
        release() {},
      };
    },
  };

  for (const returnUri of [
    'https://apirouter.quukk.com/',
    'https://apirouter.quukk.com/docs/',
    'https://apirouter.quukk.com/en/',
    'https://apirouter.quukk.com/en/docs/',
  ]) {
    for (const [action, expectedPath] of [
      ['issue_key', '/console/keys'],
      ['checkout', '/console/store'],
      ['models', '/console/models'],
      ['recharge', '/console/wallet'],
    ]) {
      const handoff = await readAppHandoff(mockPool, {
        app_id: APIROUTER_APP_ID,
        redirect_uri: returnUri,
        action,
        state: `apirouter-${action}`,
      });
      assert.ok(handoff, `handoff ${action} for ${returnUri} should be accepted`);
      assert.ok(appHandoffTarget(handoff).startsWith(`${expectedPath}?`));
    }
  }

  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-384' });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'ES384' };
  let issuer = '';
  const oidcServer = createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    res.setHeader('content-type', 'application/json');
    if (url.pathname === '/oidc/.well-known/openid-configuration') {
      res.end(JSON.stringify({
        issuer,
        authorization_endpoint: `${issuer}/auth`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
      }));
      return;
    }
    if (url.pathname === '/oidc/jwks') {
      res.end(JSON.stringify({ keys: [jwk] }));
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise((r) => oidcServer.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((done) => oidcServer.close(done)));
  issuer = `http://127.0.0.1:${oidcServer.address().port}/oidc`;

  const app = await buildApp({
    origin: new URL('http://127.0.0.1:14000'),
    issuer: new URL(issuer),
    clientId: 'unihub-test',
    clientSecret: 'secret',
    sessionKey: randomBytes(32),
    pool: mockPool,
    region: 'cn',
    currency: 'CNY',
  });
  t.after(() => app.close());

  const signupHandoffObj = {
    appId: APIROUTER_APP_ID,
    appName: APIROUTER_APP_NAME,
    redirectUri: 'https://apirouter.quukk.com/',
    action: 'issue_key',
    state: 'apirouter-cta-signup',
    skuId: '',
    tierId: '',
  };
  const signupCanonical = appHandoffPath(signupHandoffObj);
  const signupRes = await app.inject(`${signupCanonical}&intent=register&ref=by88k2m9`);
  assert.equal(signupRes.statusCode, 303);
  const signupLoc = new URL(signupRes.headers.location, 'http://127.0.0.1:14000');
  assert.equal(signupLoc.pathname, '/register');
  assert.equal(signupLoc.searchParams.get('return_to'), signupCanonical);
  assert.equal(signupLoc.searchParams.get('ref'), 'BY88K2M9');
  assert.equal(signupLoc.searchParams.get('product'), APIROUTER_APP_ID);

  const { renderPage } = await import('../web/dist/server/entry-server.cjs');
  const keysHtml = renderPage(
    {
      session: {
        csrf: 'csrf-1',
        region: 'cn',
        currency: 'CNY',
        user: { id: 'u1', name: 'Dev', email: 'dev@example.com' },
        activeAccountId: 'acc-1',
        activeAccount: { id: 'acc-1', kind: 'personal', name: '个人账户' },
        accounts: [{ id: 'acc-1', kind: 'personal', name: '个人账户' }],
      },
      publicApps: [
        { id: '00000000-0000-4000-8000-000000000001', name: 'SuperWagie' },
        { id: APIROUTER_APP_ID, name: APIROUTER_APP_NAME, description: APIROUTER_APP_DESCRIPTION },
      ],
      regionInfo: { region: 'cn', currency: 'CNY' },
      handoff: {
        ...signupHandoffObj,
        returnUrl: appHandoffReturnUrl(signupHandoffObj),
      },
    },
    new URL(`https://unihub.quukk.com${appHandoffTarget(signupHandoffObj)}`),
  );

  assert.match(keysHtml, /来源应用：<span[^>]*>APIRouter<\/span>/);
  assert.match(keysHtml, /商业数据 API 与 MCP 网关接入地址/);
  assert.match(keysHtml, /购买套餐 \/ 积分包/);
  assert.match(keysHtml, /完成并返回来源应用/);
  assert.doesNotMatch(keysHtml, /\sstyle="/);
});

test('GET /api/catalog/models live HTTP route returns 14 vendor-neutral APIRouter REST/MCP services with dynamic multiplier pricing and zero supplier leakage', async (t) => {
  const apirCatalogServer = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      region: 'cn',
      currency: 'CNY',
      routes: buildAPIRouterRoutes(false).map((r) => ({
        routeId: r.routeId,
        modelId: r.modelId,
        operation: r.operation,
        unit: r.unit,
        meterVersion: r.meterVersion,
        routerRateVersion: r.routerRateVersion,
        baseAmountDecimal: r.baseAmountDecimal,
        minBillableQty: r.minBillableQty,
      })),
      unmeteredModelIds: [],
    }));
  });
  await new Promise((r) => apirCatalogServer.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((done) => apirCatalogServer.close(done)));
  const apirOrigin = `http://127.0.0.1:${apirCatalogServer.address().port}`;

  const published = validateRoutePricingPublishInput({
    accountKind: 'personal',
    creditsPerCurrency: 100,
    routes: buildAPIRouterRoutes(false),
  });
  assert.equal(published.error, undefined);

  const mockPool = {
    async query(sql) {
      if (sql.includes('FROM accounts a')) {
        return { rows: [{ id: '00000000-0000-4000-8000-000000000011', kind: 'personal' }] };
      }
      if (sql.includes('FROM apps WHERE id = $1')) {
        return { rows: [{ id: APIROUTER_APP_ID, name: APIROUTER_APP_NAME, enabled: true }] };
      }
      if (sql.includes('FROM route_pricing_versions')) {
        return {
          rows: [{
            id: '00000000-0000-4000-8000-000000000022',
            versionCode: 'rate_c8d4_cn_p_live01',
            appId: APIROUTER_APP_ID,
            accountKind: 'personal',
            region: 'cn',
            currency: 'CNY',
            creditsPerCurrency: 100,
            fxVersion: 'fx_native_v1',
            routesSnapshot: published.value.routes,
          }],
        };
      }
      throw new Error(`Unexpected SQL in /api/catalog/models test: ${sql}`);
    },
  };

  const app = Fastify();
  t.after(() => app.close());
  const auth = {
    preHandler: async (req) => {
      req.auth = {
        userId: '00000000-0000-4000-8000-000000000001',
        activeAccountId: '00000000-0000-4000-8000-000000000011',
      };
    },
  };
  registerCatalogRoutes(app, mockPool, auth, {
    region: 'cn',
    apiRouterCatalogUrl: `${apirOrigin}/api/internal/unihub/route-catalog`,
    apiRouterCatalogToken: 'svc-tok',
  });

  const res = await app.inject(`/api/catalog/models?appId=${APIROUTER_APP_ID}`);
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.provider.id, 'apirouter');
  assert.equal(body.models.length, 14);
  assert.ok(!/shibo/i.test(res.body));
  assert.ok(!res.body.includes('世舶'));
  assert.ok(body.models.some((m) => m.modelId === 'bidding:projects:search' && m.mcpToolName === 'bidding_search_projects' && m.pricing[0].display === '20.00 积分 / 次'));
  assert.ok(body.models.some((m) => m.modelId === 'company:profile:contacts' && m.pricing[0].display === '100.00 积分 / 次'));
});
