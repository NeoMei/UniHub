import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildApp } from '../src/app.js';
import { appHandoffPath, appHandoffReturnUrl, appHandoffTarget, readAppHandoff } from '../src/apps.js';
import { validateDraftInput, validateRoutePricingPublishInput } from '../src/commerce/validation.js';
import { productProviderForApp } from '../src/product-provider.js';
import {
  buildLLMRouterCards,
  buildLLMRouterRoutes,
  LLMROUTER_APP_DESCRIPTION,
  LLMROUTER_APP_ID,
  LLMROUTER_APP_NAME,
  LLMROUTER_REDIRECT_URIS,
  LLMROUTER_TIER_ENTITLEMENTS,
  mergeLLMRouterCatalogRoutes,
  seedLLMRouter,
} from '../src/seed/llmrouter.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

test('LLMRouter standalone app cards and routes pass commerce validation and strict Token margin guards in CN and US', () => {
  assert.deepEqual(
    productProviderForApp({ id: LLMROUTER_APP_ID, name: LLMROUTER_APP_NAME }),
    { id: 'llmrouter', name: 'LLMRouter' },
  );

  for (const [isUs, creditsPerCurrency] of [[false, 200], [true, 1500]]) {
    const { personalCards, enterpriseCards } = buildLLMRouterCards(isUs);
    assert.equal(personalCards.length, 10);
    assert.equal(enterpriseCards.length, 4);

    const byTier = new Map([...personalCards, ...enterpriseCards].map((c) => [c.tierId, c]));
    // Pay-as-you-go Token packs appear first on the personal shelf, followed by monotonically ranked memberships
    assert.ok(byTier.get('pack_2000').tierRank < byTier.get('pack_10000').tierRank);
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

    for (const [accountKind, cards] of [['personal', personalCards], ['enterprise', enterpriseCards]]) {
      for (const card of cards) {
        const parsed = validateDraftInput({ accountKind, ...card });
        assert.ok(parsed, `${accountKind} card ${card.tierId} (isUs=${isUs}) must be valid`);

        const infraMinorByTier = isUs
          ? { plus: 25, pro: 50, max: 120, ent: 60, pack_2000: 5, pack_10000: 25, pack_50000: 80, pack_200000: 220, ent_pack_50000: 80, ent_pack_200000: 220 }
          : { plus: 150, pro: 300, max: 800, ent: 400, pack_2000: 30, pack_10000: 150, pack_50000: 500, pack_200000: 1500, ent_pack_50000: 500, ent_pack_200000: 1500 };

        if (card.productType === 'membership') {
          assert.ok(
            parsed.rule.entitlementKeys.length >= 10,
            `${card.tierId} must declare quota and protocol entitlements`,
          );
          const months = parsed.rule.billingCycle === 'yearly' ? 12 : 1;
          const totalCredits = (parsed.rule.baseCredits + parsed.rule.bonusCredits) * months;
          const lowestPriceMinor = parsed.rule.recurringPriceMinor ?? parsed.rule.priceMinor;
          const maxUpstreamMinor = (totalCredits * 100) / creditsPerCurrency;
          const tierPrefix = card.tierId.startsWith('plus')
            ? 'plus'
            : card.tierId.startsWith('pro')
              ? 'pro'
              : card.tierId.startsWith('max')
                ? 'max'
                : 'ent';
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

    assert.ok(packStdPer1k('pack_2000') > packStdPer1k('pack_10000'));
    assert.ok(packStdPer1k('pack_10000') > packStdPer1k('pack_50000'));
    assert.ok(packStdPer1k('pack_50000') > packStdPer1k('pack_200000'));

    assert.ok(packMemPer1k('pack_2000') > packMemPer1k('pack_10000'));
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

    assert.ok(subRecPer1k('plus_monthly') < packMemPer1k('pack_10000'));
    assert.ok(subRecPer1k('pro_monthly') < packMemPer1k('pack_50000'));
    assert.ok(subRecPer1k('max_monthly') < packMemPer1k('pack_200000'));
    assert.ok(subStdPer1k('plus_yearly') < packMemPer1k('pack_200000'));

    assert.ok(byTier.get('plus_yearly').rule.priceMinor < byTier.get('plus_monthly').rule.recurringPriceMinor * 12);
    assert.ok(byTier.get('pro_yearly').rule.priceMinor < byTier.get('pro_monthly').rule.recurringPriceMinor * 12);
    assert.ok(byTier.get('max_yearly').rule.priceMinor < byTier.get('max_monthly').rule.recurringPriceMinor * 12);

    assert.ok(LLMROUTER_TIER_ENTITLEMENTS.free.includes('feature:openai_compatible=true'));
    assert.ok(LLMROUTER_TIER_ENTITLEMENTS.pro.includes('feature:async_video_api=true'));
    assert.ok(LLMROUTER_TIER_ENTITLEMENTS.enterprise.includes('feature:shared_credit_pool=true'));
    assert.ok(LLMROUTER_TIER_ENTITLEMENTS.enterprise.includes('feature:member_cycle_limits=true'));

    const routes = buildLLMRouterRoutes(isUs);
    assert.equal(routes.length, isUs ? 9 : 11);
    for (const r of routes) {
      assert.equal(r.entitlementFilter ?? null, null, `${r.routeId} must not gate pay-as-you-go pack buyers`);
    }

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

test('mergeLLMRouterCatalogRoutes merges live m_native_quota_v1 models and excludes APIRouter and deprecated aliases', () => {
  const baseline = buildLLMRouterRoutes(false);
  const liveRoutes = [
    ...baseline.map((r) => ({ ...r })),
    // Deprecated legacy aliases should be skipped because 5.5 and 1.8 exist
    {
      routeId: 'volc:seedream-4.0',
      modelId: 'seedream-4.0',
      operation: 'image_generation',
      unit: '张',
      minBillableQty: '1',
      meterVersion: 'm_volc_seedream_v1',
      routerRateVersion: 'r_volc_v1',
      baseAmountDecimal: '0.20',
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
    // APIRouter data API route must never leak into LLMRouter standalone app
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
    // Live m_native_quota_v1 coding, chat, and video models from LLMRouter bridge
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
    {
      routeId: 'native:kimi_k31_pro',
      modelId: 'kimi-k3.1-pro',
      operation: 'chat',
      unit: '网关消费额度',
      minBillableQty: '1',
      meterVersion: 'm_native_quota_v1',
      routerRateVersion: 'b'.repeat(64),
      baseAmountDecimal: '0.0000144',
    },
    {
      routeId: 'native:qwen38_max',
      modelId: 'qwen3.8-max',
      operation: 'chat',
      unit: '网关消费额度',
      minBillableQty: '1',
      meterVersion: 'm_native_quota_v1',
      routerRateVersion: 'c'.repeat(64),
      baseAmountDecimal: '0.0000144',
    },
    {
      routeId: 'native:wan30_video',
      modelId: 'wan3.0-video',
      operation: 'video_generation',
      unit: '网关消费额度',
      minBillableQty: '1',
      meterVersion: 'm_native_quota_v1',
      routerRateVersion: 'd'.repeat(64),
      baseAmountDecimal: '0.0000144',
    },
  ];

  const merged = mergeLLMRouterCatalogRoutes(baseline, liveRoutes, { creditsPerCurrency: 200 });
  assert.equal(merged.length, baseline.length + 4);
  assert.ok(!merged.some((r) => r.routeId === 'volc:seedream-4.0'));
  assert.ok(!merged.some((r) => r.routeId === 'baidu:paddleocr-vl'));
  assert.ok(!merged.some((r) => r.routeId === 'baidu:PaddleOCR-VL-1.6'));
  assert.ok(!merged.some((r) => r.routeId === 'shibo:bid:search'));

  const kimi = merged.find((r) => r.modelId === 'kimi-k2.7-code');
  assert.equal(kimi?.unihubMultiplier, '1.10');
  const video = merged.find((r) => r.modelId === 'wan3.0-video');
  assert.equal(video?.unihubMultiplier, '1.15');

  const validated = validateRoutePricingPublishInput({
    accountKind: 'personal',
    creditsPerCurrency: 200,
    routes: merged,
  });
  assert.equal(validated.error, undefined);
});

test('seedLLMRouter inserts fresh app with live route discovery and merges missing redirectUris on existing app', async () => {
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
        throw new Error(`Unexpected SQL in LLMRouter seed test: ${sql}`);
      },
      release() {},
    };
    return { connect: async () => client };
  };

  // 1) Fresh DB + live catalog discovery
  const fresh = await seedLLMRouter(makeMockPool(null), {
    operatorUserId: '00000000-0000-4000-8000-000000000099',
    region: 'cn',
    currency: 'CNY',
    routeCatalogUrl: 'http://127.0.0.1:14151/api/internal/unihub/route-catalog',
    catalogReader: async () => ({
      routes: [
        ...buildLLMRouterRoutes(false),
        {
          routeId: 'native:glm_53_flash',
          modelId: 'glm-5.3-flash',
          operation: 'chat',
          unit: '网关消费额度',
          minBillableQty: '1',
          meterVersion: 'm_native_quota_v1',
          routerRateVersion: 'e'.repeat(64),
          baseAmountDecimal: '0.0000144',
        },
      ],
    }),
  });

  assert.equal(fresh.app.id, LLMROUTER_APP_ID);
  assert.deepEqual(fresh.app.redirectUris, [...LLMROUTER_REDIRECT_URIS]);
  assert.equal(commerceVersions.length, 2);
  assert.equal(commerceVersions[0].cards.length, 10);
  assert.equal(commerceVersions[1].cards.length, 4);
  assert.equal(routeVersions.length, 2);
  assert.equal(routeVersions[0].routes.length, 12);
  assert.ok(routeVersions[0].routes.some((r) => r.modelId === 'glm-5.3-flash'));

  // 2) Existing row merges missing redirectUris & upgrades description while gracefully tolerating offline bridge
  const existing = await seedLLMRouter(
    makeMockPool({
      id: LLMROUTER_APP_ID,
      name: 'LLMRouter',
      description: '旧描述',
      redirectUris: ['https://custom.llmrouter.example.com/callback'],
      enabled: true,
    }),
    {
      operatorUserId: '00000000-0000-4000-8000-000000000099',
      region: 'cn',
      currency: 'CNY',
      routeCatalogUrl: 'http://127.0.0.1:14151/api/internal/unihub/route-catalog',
      catalogReader: async () => {
        throw new Error('bridge offline');
      },
    },
  );
  assert.equal(existing.app.description, LLMROUTER_APP_DESCRIPTION);
  assert.ok(existing.app.redirectUris.includes('https://custom.llmrouter.example.com/callback'));
  for (const uri of LLMROUTER_REDIRECT_URIS) {
    assert.ok(existing.app.redirectUris.includes(uri), `missing merged redirectUri ${uri}`);
  }
  assert.equal(updatedApps.length, 1);
});

test('readAppHandoff supports models action and matches Wanliu Nginx edge handoff configuration', async () => {
  const mockPool = {
    async query(_sql, [appId, redirectUri]) {
      if (appId === LLMROUTER_APP_ID && LLMROUTER_REDIRECT_URIS.includes(redirectUri)) {
        return { rows: [{ id: LLMROUTER_APP_ID, name: LLMROUTER_APP_NAME }] };
      }
      return { rows: [] };
    },
  };

  for (const [action, expectedPath] of [
    ['issue_key', '/console/keys'],
    ['checkout', '/console/store'],
    ['models', '/console/models'],
    ['recharge', '/console/wallet'],
  ]) {
    const handoff = await readAppHandoff(mockPool, {
      app_id: LLMROUTER_APP_ID,
      redirect_uri: 'https://llmrouter.quukk.com/',
      action,
      state: `llmrouter-${action}`,
    });
    assert.ok(handoff, `handoff action ${action} should be accepted`);
    assert.ok(appHandoffTarget(handoff).startsWith(`${expectedPath}?`));
  }

  const nginxConf = readFileSync(
    resolve(__dirname, '../integrations/admin-portals/wanliu/navigation.http.conf'),
    'utf8',
  );
  assert.ok(nginxConf.includes(`app_id=${LLMROUTER_APP_ID}`));
  assert.ok(nginxConf.includes('/ "";'));
  assert.ok(nginxConf.includes('~^/(docs|about|privacy-policy|user-agreement'));
  assert.ok(nginxConf.includes('action=models&state=llmrouter-models'));
  assert.ok(nginxConf.includes('action=checkout&state=llmrouter-store'));
  assert.ok(nginxConf.includes('action=issue_key&state=llmrouter-signup&intent=register'));
});

test('Fastify /handoff supports intent=register, ref referral code forwarding, models action, and CSP-clean SSR sibling tabs', async (t) => {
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
        if (appId === LLMROUTER_APP_ID && LLMROUTER_REDIRECT_URIS.includes(redirectUri)) {
          return { rows: [{ id: LLMROUTER_APP_ID, name: LLMROUTER_APP_NAME }] };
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

  // 1) Bare unauthenticated /handoff keeps exact backward-compatible /login?return_to=... redirect
  const modelsHandoffObj = {
    appId: LLMROUTER_APP_ID,
    appName: LLMROUTER_APP_NAME,
    redirectUri: 'https://llmrouter.quukk.com/',
    action: 'models',
    state: 'llmrouter-models',
    skuId: '',
    tierId: '',
  };
  const barePath = appHandoffPath(modelsHandoffObj);
  const bareRes = await app.inject(barePath);
  assert.equal(bareRes.statusCode, 303);
  assert.equal(bareRes.headers.location, `/login?return_to=${encodeURIComponent(barePath)}`);

  // 2) intent=register + ref=uh7k9m2p redirects directly to /register with normalized ref and product appId
  const signupHandoffObj = {
    ...modelsHandoffObj,
    action: 'issue_key',
    state: 'llmrouter-signup',
  };
  const signupCanonical = appHandoffPath(signupHandoffObj);
  const signupRes = await app.inject(`${signupCanonical}&intent=register&ref=uh7k9m2p`);
  assert.equal(signupRes.statusCode, 303);
  const signupLoc = new URL(signupRes.headers.location, 'http://127.0.0.1:14000');
  assert.equal(signupLoc.pathname, '/register');
  assert.equal(signupLoc.searchParams.get('return_to'), signupCanonical);
  assert.equal(signupLoc.searchParams.get('ref'), 'UH7K9M2P');
  assert.equal(signupLoc.searchParams.get('product'), LLMROUTER_APP_ID);

  // 3) Malformed ref parameter is stripped
  const badRefRes = await app.inject(`${barePath}&ref=bad<script>`);
  assert.equal(badRefRes.statusCode, 303);
  assert.equal(badRefRes.headers.location, `/login?return_to=${encodeURIComponent(barePath)}`);

  // 4) SSR rendering of /console/models with LLMRouter handoff renders locked app selector, sibling action tabs, and zero inline styles
  const { renderPage } = await import('../web/dist/server/entry-server.cjs');
  const ssrHtml = renderPage(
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
        { id: LLMROUTER_APP_ID, name: LLMROUTER_APP_NAME },
      ],
      regionInfo: { region: 'cn', currency: 'CNY' },
      handoff: {
        ...modelsHandoffObj,
        returnUrl: appHandoffReturnUrl(modelsHandoffObj),
      },
    },
    new URL(`https://unihub.quukk.com${appHandoffTarget(modelsHandoffObj)}`),
  );

  assert.match(ssrHtml, /来源应用：<span[^>]*>LLMRouter<\/span>/);
  assert.match(ssrHtml, /购买套餐 \/ 积分包/);
  assert.match(ssrHtml, /API Key 管理/);
  assert.match(ssrHtml, /同源模型目录/);
  assert.match(ssrHtml, /钱包充值/);
  assert.match(ssrHtml, /完成并返回来源应用/);
  assert.doesNotMatch(ssrHtml, /\sstyle="/);
});
