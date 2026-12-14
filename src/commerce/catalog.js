import { isUuid } from '../database.js';
import { computeMinLedgerUnits, computeUnitLedgerUnits, LEDGER_UNITS_PER_CREDIT, parseEffectiveAt } from './validation.js';
import { resolveRoutePricingVersion } from './versions.js';
import { matchesRouterContract, readRouterCatalog } from './router-catalog.js';
import { deepSeekPrices } from './deepseek-pricing.js';
import { deriveNativeModelCreditPricing, readNativePricingSnapshot } from './native-model-pricing.js';
import { inferInputModalities, productProviderForApp } from '../product-provider.js';

function formatCreditsFromUnits(unitsBigInt) {
  const whole = unitsBigInt / LEDGER_UNITS_PER_CREDIT;
  const frac = (unitsBigInt % LEDGER_UNITS_PER_CREDIT).toString().padStart(6, '0');
  const full = `${whole}.${frac}`;
  const num = Number(full);
  if (unitsBigInt > 0n && num < 0.01) return num.toFixed(4);
  return num.toFixed(2);
}

const PUBLIC_APIROUTER_SERVICES = Object.freeze({
  'shibo:bid:search': {
    serviceId: 'bidding:projects:search',
    displayName: '全国招投标项目多维检索',
    publicPath: '/v1/bidding/projects/search',
    mcpToolName: 'bidding_search_projects',
  },
  'shibo:bid:detail_content': {
    serviceId: 'bidding:projects:detail',
    displayName: '招投标公告正文原文详情',
    publicPath: '/v1/bidding/projects/detail',
    mcpToolName: 'bidding_get_notice_detail',
  },
  'shibo:bid:detail_struct1': {
    serviceId: 'bidding:projects:structured',
    displayName: '结构化标讯核心要素提取',
    publicPath: '/v1/bidding/projects/structured',
    mcpToolName: 'bidding_get_structured_fields',
  },
  'shibo:bid:detail_struct2': {
    serviceId: 'bidding:projects:evaluation',
    displayName: '深度评标结果与候选人报价详情',
    publicPath: '/v1/bidding/projects/evaluation',
    mcpToolName: 'bidding_get_evaluation_quotes',
  },
  'shibo:bid:project_files': {
    serviceId: 'bidding:projects:attachments',
    displayName: '项目招标文件与附件清单',
    publicPath: '/v1/bidding/projects/attachments',
    mcpToolName: 'bidding_list_attachments',
  },
  'shibo:bid:project_timeline': {
    serviceId: 'bidding:projects:timeline',
    displayName: '项目全生命周期时间轴追踪',
    publicPath: '/v1/bidding/projects/timeline',
    mcpToolName: 'bidding_get_project_timeline',
  },
  'shibo:bid:ai_search': {
    serviceId: 'bidding:ai-search',
    displayName: 'AI 自然语言标讯语义解析检索',
    publicPath: '/v1/bidding/ai-search',
    mcpToolName: 'bidding_ai_semantic_search',
  },
  'shibo:company:buyer_search': {
    serviceId: 'company:buyers:search',
    displayName: '采购单位（甲方主体）搜索',
    publicPath: '/v1/company/buyers/search',
    mcpToolName: 'company_search_buyers',
  },
  'shibo:company:supplier_search': {
    serviceId: 'company:suppliers:search',
    displayName: '中标供应商（竞争同行）搜索',
    publicPath: '/v1/company/suppliers/search',
    mcpToolName: 'company_search_suppliers',
  },
  'shibo:company:summary': {
    serviceId: 'company:profile:summary',
    displayName: '企业招投标全景画像汇总',
    publicPath: '/v1/company/profile/summary',
    mcpToolName: 'company_get_bidding_summary',
  },
  'shibo:company:projects': {
    serviceId: 'company:profile:projects',
    displayName: '企业历史招中标项目明细',
    publicPath: '/v1/company/profile/projects',
    mcpToolName: 'company_list_bidding_projects',
  },
  'shibo:company:suppliers': {
    serviceId: 'company:profile:suppliers',
    displayName: '企业合作供应商关系图谱',
    publicPath: '/v1/company/profile/suppliers',
    mcpToolName: 'company_get_supplier_graph',
  },
  'shibo:company:customers': {
    serviceId: 'company:profile:customers',
    displayName: '企业合作甲方客户图谱',
    publicPath: '/v1/company/profile/customers',
    mcpToolName: 'company_get_customer_graph',
  },
  'shibo:company:contacts': {
    serviceId: 'company:profile:contacts',
    displayName: '企业招投标关键联系人查询',
    publicPath: '/v1/company/profile/contacts',
    mcpToolName: 'company_get_key_contacts',
  },
});

function scrubVendorSlug(value) {
  return String(value ?? '')
    .replace(/^shibo:/i, 'api:')
    .replace(/^shibo\//i, 'baiyuan/')
    .replace(/世舶·?/g, '');
}

function isCustomerSanitizedApiRoute(route) {
  return Boolean(
    PUBLIC_APIROUTER_SERVICES[route?.routeId]
    || /^shibo:/i.test(String(route?.routeId ?? ''))
    || route?.meterVersion === 'm_apir_dynamic_v1'
    || route?.operation === 'api_call',
  );
}

/**
 * Scrub confidential upstream data-supplier identifiers from customer-facing
 * `/api/catalog/models` responses while expanding APIRouter capabilities into
 * vendor-neutral REST & MCP service descriptors.
 */
export function sanitizePublicCatalogResult(result) {
  if (!result || typeof result !== 'object') return result;
  const { creditsPerCurrency: _wholesaleRatio, ...publicHeader } = result;
  if (!Array.isArray(result.models) || result.models.length === 0) {
    return publicHeader;
  }

  const sanitizedModels = [];
  for (const model of result.models) {
    if (/^vanchin\//i.test(String(model?.modelId ?? ''))) {
      continue;
    }
    const routes = Array.isArray(model.routes) ? model.routes : [];
    if (routes.length > 0 && routes.every(isCustomerSanitizedApiRoute)) {
      for (const r of routes) {
        const mapped = PUBLIC_APIROUTER_SERVICES[r.routeId];
        const publicId = mapped?.serviceId || scrubVendorSlug(r.routeId || model.modelId);
        const unitBig = BigInt(r.unitLedgerUnits);
        sanitizedModels.push({
          modelId: publicId,
          ...(mapped?.displayName ? { displayName: mapped.displayName } : {}),
          ...(mapped?.publicPath ? { publicPath: mapped.publicPath } : {}),
          ...(mapped?.mcpToolName ? { mcpToolName: mapped.mcpToolName } : {}),
          operations: [r.operation],
          pricing: [{
            unit: r.unit,
            minLedgerUnits: r.unitLedgerUnits,
            maxLedgerUnits: r.unitLedgerUnits,
            display: `${formatCreditsFromUnits(unitBig)} 积分 / ${r.unit}`,
          }],
          routes: [{
            ...r,
            routeId: publicId,
            ...(r.modelId !== undefined ? { modelId: publicId } : {}),
          }],
        });
      }
    } else {
      sanitizedModels.push(model);
    }
  }

  return {
    ...publicHeader,
    models: sanitizedModels,
  };
}

/**
 * Customer/public device catalog sanitizer: strips wholesale currency, internal
 * pricing version identifiers, and upstream route internals (`routeId`, `meterVersion`,
 * `routerRateVersion`, `unitLedgerUnits`), exposing only canonical model IDs,
 * modalities, and retail Credit rates.
 */
export function sanitizeDeviceCatalogResult(result) {
  const pub = sanitizePublicCatalogResult(result);
  if (!pub || typeof pub !== 'object') return pub;
  const {
    currency: _currency,
    pricingVersionId: _pvid,
    pricingVersionCode: _pvcode,
    ...cleanTop
  } = pub;
  return {
    ...cleanTop,
    models: Array.isArray(pub.models)
      ? pub.models.map(({ routes: _routes, ...publicModel }) => publicModel)
      : [],
  };
}

/**
 * Shared single-source catalog resolver used by both the Portal UI and
 * LLMRouter's /v1/models proxy (Stage 3).
 *
 * Intersects:
 *  1) Active published route_pricing_versions for (appId, accountKind, region, at)
 *  2) Enterprise per-app seat eligibility (if enterprise account)
 *  3) Optional user entitlement keys (filters routes with entitlementFilter)
 *  4) Current metered contracts from LLMRouter, optionally narrowed by route IDs
 */
export async function resolveCatalogModels(pool, {
  appId, accountId, accountKind, userId, region, at = new Date(),
  entitlements = null, activeRouterRouteIds = null, gateway = null, routerCatalogConfig,
}) {
  const { rows: [appRow] } = await pool.query('SELECT id, name, enabled FROM apps WHERE id = $1', [appId]);
  if (!appRow || !appRow.enabled) return { error: 'app_unavailable' };
  const provider = productProviderForApp(appRow);

  // Per-app seat check for enterprise accounts: prefer Stage 2b active subscription seats,
  // fall back to legacy seats only for apps with no subscription history.
  let hasAppSeat = true;
  if (accountKind === 'enterprise') {
    const { rows: [subscription] } = await pool.query(`
      SELECT s.status = 'active' AND s.period_start <= $4 AND s.period_end > $4 AND EXISTS (
        SELECT 1 FROM enterprise_app_seats e
        WHERE e.account_id = $1 AND e.app_id = $2 AND e.subscription_id = s.id AND e.user_id = $3
      ) AS seated
      FROM app_subscriptions s
      WHERE s.account_id = $1 AND s.app_id = $2
      ORDER BY (s.status = 'active') DESC LIMIT 1`, [accountId, appId, userId, at]);
    if (subscription) {
      hasAppSeat = subscription.seated;
    } else {
      const { rows: [seatCheck] } = await pool.query(`
        SELECT
          EXISTS (
            SELECT 1 FROM enterprise_app_seat_contracts
            WHERE account_id = $1 AND app_id = $2 AND user_id = $3 AND revoked_at IS NULL
          ) AS "hasAppContractSeat",
          EXISTS (
            SELECT 1 FROM enterprise_app_seat_contracts
            WHERE account_id = $1 AND app_id = $2
          ) AS "appHasAnyContract",
          COALESCE((
            SELECT has_seat FROM enterprise_members
            WHERE account_id = $1 AND user_id = $3
          ), false) AS "legacyHasSeat"`,
      [accountId, appId, userId]);
      hasAppSeat = seatCheck.appHasAnyContract ? seatCheck.hasAppContractSeat : seatCheck.legacyHasSeat;
    }
  }

  const pricingVersion = await resolveRoutePricingVersion(pool, { appId, accountKind, region, at });
  if (!pricingVersion) {
    return {
      app: { id: appRow.id, name: appRow.name, providerId: provider.id, providerName: provider.name },
      provider,
      accountKind,
      region,
      hasAppSeat,
      pricingVersionId: null,
      pricingVersionCode: null,
      models: [],
    };
  }

  if (!hasAppSeat) {
    return {
      app: { id: appRow.id, name: appRow.name, providerId: provider.id, providerName: provider.name },
      provider,
      accountKind,
      region,
      hasAppSeat: false,
      pricingVersionId: pricingVersion.id,
      pricingVersionCode: pricingVersion.versionCode,
      models: [],
    };
  }

  const entitlementSet = entitlements ? new Set(entitlements) : null;
  const activeRouteSet = activeRouterRouteIds ? new Set(activeRouterRouteIds) : null;

  const catalog = await readRouterCatalog({ ...routerCatalogConfig, gateway, appId, kind: accountKind, region, currency: pricingVersion.currency });
  if (catalog.error) return catalog;
  const gatewayMap = new Map(catalog.routes.map(route => [route.routeId, route]));
  const eligibleRoutes = pricingVersion.routesSnapshot.filter((route) => {
    if (!matchesRouterContract(route, gatewayMap.get(route.routeId))) return false;
    if (activeRouteSet && !activeRouteSet.has(route.routeId)) return false;
    if (route.entitlementFilter && entitlementSet && !entitlementSet.has(route.entitlementFilter)) return false;
    return true;
  }).map((route) => {
    if (route.meterVersion === 'm_apir_dynamic_v1') {
      const live = gatewayMap.get(route.routeId);
      const liveUnit = live && computeUnitLedgerUnits({
        baseAmountDecimal: live.baseAmountDecimal,
        unihubMultiplier: route.unihubMultiplier,
        creditsPerCurrency: pricingVersion.creditsPerCurrency,
      });
      const liveMin = live && computeMinLedgerUnits({
        baseAmountDecimal: live.baseAmountDecimal,
        unihubMultiplier: route.unihubMultiplier,
        creditsPerCurrency: pricingVersion.creditsPerCurrency,
        minBillableQty: live.minBillableQty ?? route.minBillableQty,
      });
      if (liveUnit && liveMin && liveMin > 0n) {
        return {
          ...route,
          baseAmountDecimal: live.baseAmountDecimal,
          unitLedgerUnits: liveUnit.toString(),
          minLedgerUnits: liveMin.toString(),
        };
      }
    }
    return route;
  });

  // Group routes by modelId; display price range for same unit or itemized prices across units
  const byModel = new Map();
  for (const route of eligibleRoutes) {
    if (!byModel.has(route.modelId)) byModel.set(route.modelId, []);
    byModel.get(route.modelId).push(route);
  }

  const hasNativeQuotaRoutes = eligibleRoutes.some((r) => r.meterVersion === 'm_native_quota_v1');
  const nativeSnapshot = hasNativeQuotaRoutes
    ? await readNativePricingSnapshot(
      routerCatalogConfig?.nativePricingBaseUrl
      ?? process.env.LLMROUTER_STATUS_BASE_URL
      ?? process.env.LLMROUTER_ADMIN_URL,
    )
    : null;

  const models = [];
  for (const [modelId, routes] of byModel.entries()) {
    const pricing = [];
    const unitsByUnit = new Map();
    for (const r of routes) {
      if (r.meterVersion === 'm_native_quota_v1') {
        const derived = nativeSnapshot && deriveNativeModelCreditPricing({
          expr: nativeSnapshot.exprByModel.get(modelId),
          operation: r.operation,
          unitLedgerUnits: r.unitLedgerUnits,
          quotaPerUnit: nativeSnapshot.quotaPerUnit,
          groupMaxRatio: nativeSnapshot.groupMaxRatio,
        });
        if (derived && derived.length > 0) {
          pricing.push(...derived);
        } else {
          pricing.push({
            unit: '调用',
            minLedgerUnits: r.minLedgerUnits ?? r.unitLedgerUnits,
            maxLedgerUnits: r.unitLedgerUnits,
            display: '按实际调用规格结算积分',
          });
        }
        continue;
      }
      const componentPrices = deepSeekPrices(r, pricingVersion);
      if (componentPrices) {
        pricing.push(...componentPrices);
        continue;
      }
      const u = BigInt(r.unitLedgerUnits);
      if (!unitsByUnit.has(r.unit)) unitsByUnit.set(r.unit, []);
      unitsByUnit.get(r.unit).push(u);
    }
    for (const [unit, values] of unitsByUnit.entries()) {
      values.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      const min = values[0];
      const max = values[values.length - 1];
      pricing.push({
        unit,
        minLedgerUnits: min.toString(),
        maxLedgerUnits: max.toString(),
        display: min === max
          ? `${formatCreditsFromUnits(min)} 积分 / ${unit}`
          : `${formatCreditsFromUnits(min)} ~ ${formatCreditsFromUnits(max)} 积分 / ${unit}`,
      });
    }
    const operations = [...new Set(routes.map((r) => r.operation))];
    const inputModalities = inferInputModalities(modelId, operations);
    models.push({
      modelId,
      operations,
      ...(inputModalities ? { input_modalities: inputModalities } : {}),
      pricing,
      routes: routes.map((r) => ({
        routeId: r.routeId,
        operation: r.operation,
        unit: r.unit,
        meterVersion: r.meterVersion,
        routerRateVersion: r.routerRateVersion,
        unitLedgerUnits: r.unitLedgerUnits,
        minLedgerUnits: r.minLedgerUnits,
        entitlementFilter: r.entitlementFilter,
      })),
    });
  }

  return {
    app: { id: appRow.id, name: appRow.name, providerId: provider.id, providerName: provider.name },
    provider,
    accountKind,
    region,
    currency: pricingVersion.currency,
    hasAppSeat: true,
    pricingVersionId: pricingVersion.id,
    pricingVersionCode: pricingVersion.versionCode,
    creditsPerCurrency: pricingVersion.creditsPerCurrency,
    models,
  };
}

export function registerCatalogRoutes(app, pool, auth, {
  region, routeCatalogUrl, routeCatalogToken, apiRouterCatalogUrl, apiRouterCatalogToken, nativePricingBaseUrl,
}) {
  app.get('/api/catalog/models', auth, async (request, reply) => {
    const { appId, at, entitlements, routerRoutes } = request.query ?? {};
    if (!isUuid(appId)) return reply.code(400).send({ error: 'invalid_app' });
    const atDate = parseEffectiveAt(at);
    if (!atDate) return reply.code(400).send({ error: 'invalid_effective_at' });

    const { rows: [account] } = await pool.query(`
      SELECT a.id, a.kind
      FROM accounts a
      LEFT JOIN enterprise_members m ON a.id = m.account_id AND m.user_id = $2
      WHERE a.id = $1 AND ((a.kind = 'personal' AND a.owner_id = $2) OR (a.kind = 'enterprise' AND m.user_id IS NOT NULL))`,
    [request.auth.activeAccountId, request.auth.userId]);
    if (!account) return reply.code(403).send({ error: 'account_forbidden' });

    const entList = typeof entitlements === 'string'
      ? entitlements.split(',').map((s) => s.trim()).filter(Boolean)
      : null;
    const routerRouteList = typeof routerRoutes === 'string'
      ? routerRoutes.split(',').map((s) => s.trim()).filter(Boolean)
      : null;

    const result = await resolveCatalogModels(pool, {
      appId,
      accountId: account.id,
      accountKind: account.kind,
      userId: request.auth.userId,
      region,
      at: atDate,
      entitlements: entList,
      activeRouterRouteIds: routerRouteList,
      routerCatalogConfig: {
        routeCatalogUrl,
        routeCatalogToken,
        apiRouterCatalogUrl,
        apiRouterCatalogToken,
        nativePricingBaseUrl,
      },
    });
    if (result.error) return reply.code(result.status ?? 404).send({ error: result.error });
    return sanitizePublicCatalogResult(result);
  });
}
