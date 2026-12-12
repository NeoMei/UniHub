import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import Fastify from 'fastify';
import { readConfig } from '../src/config.js';
import { readRouterCatalog } from '../src/commerce/router-catalog.js';
import { resolveCatalogModels } from '../src/commerce/catalog.js';
import { notifyRouterKeySync } from '../src/gateway/keys.js';
import { portalDestination, registerAdminPortals } from '../src/integrations/admin-portals.js';
import { probeSubsystems } from '../src/integrations/operations-health.js';
import { buildShiboRoutes, buildTenderCards, APPRAISAL_TENDER_APP_ID, GENERAL_TENDER_APP_ID } from '../src/seed/tender.js';
import { validateDraftInput, validateRoutePricingPublishInput } from '../src/commerce/validation.js';

function startJsonServer(t, handler) {
  const srv = createServer(handler);
  return new Promise((resolve) => {
    srv.listen(0, '127.0.0.1', () => {
      t.after(() => new Promise((done) => srv.close(done)));
      resolve(`http://127.0.0.1:${srv.address().port}`);
    });
  });
}

test('readRouterCatalog federates LLMRouter and APIRouter catalogs, isolates faults, and blocks duplicate routeId collisions', async (t) => {
  let llmHealthy = true;
  let apirBasePrice = '0.030';
  let collision = false;

  const llmOrigin = await startJsonServer(t, (req, res) => {
    if (!llmHealthy) {
      res.writeHead(503).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      region: 'cn',
      currency: 'CNY',
      gatewayModels: [{ id: 'deepseek-flash', displayName: 'DeepSeek Flash', compatibilityIds: [] }],
      routes: [{
        routeId: 'deepseek:deepseek-flash',
        modelId: 'deepseek-flash',
        operation: 'chat',
        unit: '1K tokens',
        meterVersion: 'deepseek-v4.1-flash-chat-v1',
        routerRateVersion: 'deepseek-v4.1-flash-cn-20261017-v1',
        baseAmountDecimal: '0.008',
        minBillableQty: '0.001',
      }],
      unmeteredModelIds: [],
    }));
  });

  const apirOrigin = await startJsonServer(t, (req, res) => {
    assert.equal(req.headers['x-unihub-service-token'], 'apir-secret');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      region: 'cn',
      currency: 'CNY',
      routes: [{
        routeId: collision ? 'deepseek:deepseek-flash' : 'shibo:bid:search',
        modelId: 'shibo/bid-search',
        operation: 'api_call',
        unit: '次',
        meterVersion: 'm_apir_dynamic_v1',
        routerRateVersion: 'r_apir_dynamic_v1',
        baseAmountDecimal: apirBasePrice,
        minBillableQty: '1',
      }],
      unmeteredModelIds: [],
    }));
  });

  const appId = APPRAISAL_TENDER_APP_ID;
  const merged = await readRouterCatalog({
    appId,
    kind: 'personal',
    region: 'cn',
    currency: 'CNY',
    managed: true,
    routeCatalogUrl: `${llmOrigin}/api/internal/unihub/route-catalog`,
    routeCatalogToken: 'llm-secret',
    apiRouterCatalogUrl: `${apirOrigin}/api/internal/unihub/route-catalog`,
    apiRouterCatalogToken: 'apir-secret',
  });
  assert.equal(merged.error, undefined);
  assert.deepEqual(merged.routes.map((r) => r.routeId), ['deepseek:deepseek-flash']);
  assert.deepEqual(merged.independentRoutes.map((r) => r.routeId), ['shibo:bid:search']);
  assert.equal(merged.routeSources['deepseek:deepseek-flash'], 'llmrouter');
  assert.equal(merged.routeSources['shibo:bid:search'], 'apirouter');
  assert.equal(merged.modelSources['deepseek-flash'], 'llmrouter');
  assert.equal(merged.modelSources['shibo/bid-search'], 'apirouter');
  assert.equal(merged.gateways.llmrouter.status, 'ok');
  assert.equal(merged.gateways.llmrouter.routeCount, 1);
  assert.equal(merged.gateways.apirouter.status, 'ok');
  assert.equal(merged.gateways.apirouter.routeCount, 1);

  // Gateway-scoped query for APIRouter only hits APIRouter
  llmHealthy = false;
  const apirOnly = await readRouterCatalog({
    appId,
    kind: 'personal',
    region: 'cn',
    currency: 'CNY',
    gateway: 'apirouter',
    routeCatalogUrl: `${llmOrigin}/api/internal/unihub/route-catalog`,
    apiRouterCatalogUrl: `${apirOrigin}/api/internal/unihub/route-catalog`,
    apiRouterCatalogToken: 'apir-secret',
  });
  assert.equal(apirOnly.error, undefined);
  assert.deepEqual(apirOnly.routes.map((r) => r.routeId), ['shibo:bid:search']);
  assert.equal(apirOnly.routeSources['shibo:bid:search'], 'apirouter');
  assert.equal(apirOnly.gateways.llmrouter, undefined);
  assert.equal(apirOnly.gateways.apirouter.status, 'ok');

  // Degraded mode: LLMRouter down, APIRouter still serves merged catalog with degradedGateways tag
  const degraded = await readRouterCatalog({
    appId,
    kind: 'personal',
    region: 'cn',
    currency: 'CNY',
    routeCatalogUrl: `${llmOrigin}/api/internal/unihub/route-catalog`,
    apiRouterCatalogUrl: `${apirOrigin}/api/internal/unihub/route-catalog`,
    apiRouterCatalogToken: 'apir-secret',
  });
  assert.deepEqual(degraded.degradedGateways, ['llmrouter']);
  assert.equal(degraded.gateways.llmrouter.status, 'degraded');
  assert.equal(degraded.gateways.apirouter.status, 'ok');
  assert.deepEqual(degraded.routes.map((r) => r.routeId), ['shibo:bid:search']);

  // Duplicate routeId collision fails closed
  llmHealthy = true;
  collision = true;
  const collided = await readRouterCatalog({
    appId,
    kind: 'personal',
    region: 'cn',
    currency: 'CNY',
    routeCatalogUrl: `${llmOrigin}/api/internal/unihub/route-catalog`,
    apiRouterCatalogUrl: `${apirOrigin}/api/internal/unihub/route-catalog`,
    apiRouterCatalogToken: 'apir-secret',
  });
  assert.equal(collided.error, 'invalid_route_catalog');
});

test('readRouterCatalog extracts optional provider metadata into routeProviders without mutating route contracts', async (t) => {
  const apirOrigin = await startJsonServer(t, (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      region: 'cn',
      currency: 'CNY',
      providers: [{ id: 'shibo', name: '世舶科技·全国招投标大数据 API' }],
      gatewayModels: [{ id: 'shibo/bid-search', displayName: '世舶·标讯检索列表', compatibilityIds: [] }],
      routes: [{
        routeId: 'shibo:bid:search',
        modelId: 'shibo/bid-search',
        providerId: 'shibo',
        operation: 'api_call',
        unit: '次',
        meterVersion: 'm_apir_dynamic_v1',
        routerRateVersion: 'r_apir_dynamic_v1',
        baseAmountDecimal: '0.1',
        minBillableQty: '1',
      }],
      unmeteredModelIds: [],
    }));
  });

  const catalog = await readRouterCatalog({
    appId: APPRAISAL_TENDER_APP_ID,
    kind: 'personal',
    region: 'cn',
    currency: 'CNY',
    managed: true,
    apiRouterCatalogUrl: `${apirOrigin}/api/internal/unihub/route-catalog`,
    apiRouterCatalogToken: 'apir-secret',
  });
  assert.equal(catalog.error, undefined);
  assert.equal(catalog.routeSources['shibo:bid:search'], 'apirouter');
  assert.deepEqual(catalog.routeProviders['shibo:bid:search'], { id: 'shibo', name: '世舶科技·全国招投标大数据 API' });
  assert.equal('providerId' in catalog.routes[0], false);
});

test('resolveCatalogModels dynamically updates retail credits when APIRouter hot-updates multiplier under m_apir_dynamic_v1', async (t) => {
  let liveBasePrice = '0.100'; // 0.04 official * 2.5x multiplier -> 10 credits at 100 credits/CNY
  const apirOrigin = await startJsonServer(t, (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      region: 'cn',
      currency: 'CNY',
      routes: [{
        routeId: 'shibo:bid:search',
        modelId: 'shibo/bid-search',
        operation: 'api_call',
        unit: '次',
        meterVersion: 'm_apir_dynamic_v1',
        routerRateVersion: 'r_apir_dynamic_v1',
        baseAmountDecimal: liveBasePrice,
        minBillableQty: '1',
      }],
      unmeteredModelIds: [],
    }));
  });

  const publishedValidation = validateRoutePricingPublishInput({
    accountKind: 'personal',
    creditsPerCurrency: 100,
    routes: buildShiboRoutes(false).filter((r) => r.routeId === 'shibo:bid:search'),
  });
  assert.equal(publishedValidation.error, undefined);

  const fakePool = {
    async query(sql) {
      if (sql.includes('FROM apps')) {
        return { rows: [{ id: APPRAISAL_TENDER_APP_ID, name: '估界·招投标商机雷达', enabled: true }] };
      }
      if (sql.includes('FROM route_pricing_versions')) {
        return {
          rows: [{
            id: randomUUID(),
            versionCode: 'rate_2bb2_cn_p_test01',
            appId: APPRAISAL_TENDER_APP_ID,
            accountKind: 'personal',
            region: 'cn',
            currency: 'CNY',
            creditsPerCurrency: 100,
            fxVersion: 'fx_native_v1',
            routesSnapshot: publishedValidation.value.routes,
          }],
        };
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    },
  };

  const first = await resolveCatalogModels(fakePool, {
    appId: APPRAISAL_TENDER_APP_ID,
    accountId: randomUUID(),
    accountKind: 'personal',
    userId: randomUUID(),
    region: 'cn',
    gateway: 'apirouter',
    routerCatalogConfig: {
      apiRouterCatalogUrl: `${apirOrigin}/api/internal/unihub/route-catalog`,
      apiRouterCatalogToken: 'tok',
    },
  });
  assert.equal(first.models[0].routes[0].unitLedgerUnits, '10000000'); // 10.00 credits

  // Hot-update multiplier in APIRouter from 2.5x (0.100) to 3.75x (0.150) without republishing in UniHub!
  liveBasePrice = '0.150';
  const second = await resolveCatalogModels(fakePool, {
    appId: APPRAISAL_TENDER_APP_ID,
    accountId: randomUUID(),
    accountKind: 'personal',
    userId: randomUUID(),
    region: 'cn',
    gateway: 'apirouter',
    routerCatalogConfig: {
      apiRouterCatalogUrl: `${apirOrigin}/api/internal/unihub/route-catalog`,
      apiRouterCatalogToken: 'tok',
    },
  });
  assert.equal(second.models[0].routes[0].unitLedgerUnits, '15000000'); // 15.00 credits immediately!
  assert.equal(second.models[0].pricing[0].display, '15.00 积分 / 次');
});

test('tender product cards and Shibo route pricing enforce >= 200% worst-case full-cost net profit above 200 CNY / 5400 calls upstream cost', () => {
  const upstreamCostPerCallYuan = 200 / 5400; // ~0.037037 CNY/call
  const routes = buildShiboRoutes(false);
  const minCreditsPerCall = Math.min(...routes.map((r) => Number(r.baseAmountDecimal) * 100));
  assert.equal(minCreditsPerCall, 10, 'minimum route deduction must be 10 credits/call');

  const aiRoute = routes.find((r) => r.routeId === 'shibo:bid:ai_search');
  assert.equal(Number(aiRoute.baseAmountDecimal) * 100, 40, 'AI polling route must charge 40 credits to cover 3-4 upstream polls');

  const infraYuanByTier = {
    pack_3000: 0.50,
    pack_10000: 1.50,
    pack_30000: 4.00,
    pro_monthly: 3.00,
    pro_yearly: 3.00 * 12,
    ent_seat_monthly: 5.00,
    ent_pack_50000: 6.00,
  };

  const { personalCards, enterpriseCards } = buildTenderCards(false);
  for (const [accountKind, cards] of [['personal', personalCards], ['enterprise', enterpriseCards]]) {
    for (const card of cards) {
      const parsed = validateDraftInput({ accountKind, ...card });
      assert.ok(parsed, `card ${card.tierId} must pass schema validation`);
      const lowestRevenueYuan = (card.rule.memberPriceMinor ?? card.rule.recurringPriceMinor ?? card.rule.priceMinor) / 100;
      const netAfterAffiliateAndFeeYuan = lowestRevenueYuan * (1 - 0.10 - 0.006);
      const totalCredits = card.productType === 'credit_pack'
        ? card.rule.packCredits
        : (card.rule.baseCredits + (card.rule.bonusCredits || 0)) * (card.rule.billingCycle === 'yearly' ? 12 : 1);
      const maxPossibleCalls = totalCredits / minCreditsPerCall;
      const worstCaseUpstreamCostYuan = maxPossibleCalls * upstreamCostPerCallYuan;
      const fullCostYuan = worstCaseUpstreamCostYuan + infraYuanByTier[card.tierId];
      const netCostProfitRatio = (netAfterAffiliateAndFeeYuan - fullCostYuan) / fullCostYuan;
      assert.ok(
        netCostProfitRatio >= 2.0,
        `card ${card.tierId} full-cost net profit ${(netCostProfitRatio * 100).toFixed(1)}% must be >= 200% (netRev=${netAfterAffiliateAndFeeYuan.toFixed(2)}, fullCost=${fullCostYuan.toFixed(2)})`,
      );
    }
  }
});

test('notifyRouterKeySync broadcasts key events to both LLMRouter and APIRouter, and /apirouter operator portal redirects cleanly', async (t) => {
  const received = [];
  const gw1 = await startJsonServer(t, async (req, res) => {
    received.push(['gw1', req.url, req.headers['x-unihub-service-token']]);
    res.writeHead(200).end('{}');
  });
  const gw2 = await startJsonServer(t, async (req, res) => {
    received.push(['gw2', req.url, req.headers['x-unihub-service-token']]);
    res.writeHead(200).end('{}');
  });

  const cfg = readConfig({
    UNIHUB_ORIGIN: 'https://unihub.quukk.com',
    LOGTO_ISSUER: 'https://auth.quukk.com/oidc',
    LOGTO_CLIENT_ID: 'c',
    LOGTO_CLIENT_SECRET: 's',
    UNIHUB_SESSION_KEY: randomBytes(32).toString('base64url'),
    DATABASE_URL: 'postgresql://localhost/unihub',
    UNIHUB_REGION: 'cn',
    UNIHUB_CURRENCY: 'CNY',
    UNIHUB_NATIVE_APP_IDS: `${APPRAISAL_TENDER_APP_ID},${GENERAL_TENDER_APP_ID}`,
    LLMROUTER_ADMIN_URL: gw1,
    LLMROUTER_ADMIN_TOKEN: 'tok1',
    APIROUTER_ADMIN_URL: gw2,
    APIROUTER_ADMIN_TOKEN: 'tok2',
    APIROUTER_PUBLIC_ORIGIN: 'https://apirouter.quukk.com',
  });

  await notifyRouterKeySync(cfg.routerAdminConfig, { action: 'revoke', keyId: 'k1' });
  assert.equal(received.length, 2);
  assert.deepEqual(received.map((r) => [r[0], r[2]]).sort(), [['gw1', 'tok1'], ['gw2', 'tok2']]);

  assert.equal(portalDestination('apirouter'), '/apirouter');
  const app = Fastify();
  t.after(() => app.close());
  let currentSession = null;
  registerAdminPortals(
    app,
    { preHandler: async () => {} },
    async () => currentSession,
    (s) => Boolean(s?.isOp),
    { apiRouterPublicOrigin: cfg.apiRouterAdminConfig.publicOrigin },
  );

  const anon = await app.inject({ url: '/apirouter', headers: { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } });
  assert.equal(anon.statusCode, 303);
  assert.equal(anon.headers.location, '/login?portal=apirouter');

  currentSession = { isOp: false };
  assert.equal((await app.inject({ url: '/apirouter' })).statusCode, 403);

  currentSession = { isOp: true };
  const op = await app.inject({ url: '/apirouter' });
  assert.equal(op.statusCode, 303);
  assert.equal(op.headers.location, 'https://apirouter.quukk.com/operator-console');

  // Subsystem health probe includes apirouter only when configured
  const emptyProbes = await probeSubsystems({});
  assert.equal('apirouter' in emptyProbes, false);
});
