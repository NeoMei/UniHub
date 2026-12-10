import { parseDecimalScaled12 } from './validation.js';

// Only copy gateway-owned metadata. Retail pricing and entitlements belong to the app.
export function catalogRoutes(payload, region, currency) {
  if (payload?.region !== region || payload.currency !== currency ||
      !Array.isArray(payload.routes) || payload.routes.length > 2000) return null;
  const seen = new Set();
  const routes = [];
  for (const item of payload.routes) {
    const route = {};
    for (const [field, max] of Object.entries({
      routeId: 128, modelId: 128, operation: 64, unit: 64, meterVersion: 64, routerRateVersion: 64,
    })) {
      const value = item?.[field];
      if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0')) return null;
      route[field] = value.trim();
    }
    for (const field of ['baseAmountDecimal', 'minBillableQty']) {
      const value = item[field];
      if (typeof value !== 'string' || value.length > 64 || !(parseDecimalScaled12(value) > 0n)) return null;
      route[field] = value.trim();
    }
    if (seen.has(route.routeId)) return null;
    seen.add(route.routeId);
    routes.push(route);
  }
  return routes;
}

async function fetchSingleCatalog({
  sourceName,
  appId,
  kind,
  region,
  currency,
  managed,
  catalogUrl,
  catalogToken,
}) {
  try {
    const url = new URL(catalogUrl);
    for (const [key, value] of Object.entries({ appId, kind, region, currency })) url.searchParams.set(key, value);
    if (managed) url.searchParams.set('view', 'model_catalog');
    const response = await fetch(url, {
      headers: { accept: 'application/json', ...(catalogToken ? { 'x-unihub-service-token': catalogToken } : {}) },
      redirect: 'error', signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return { ok: false, sourceName, status: 502, error: 'route_catalog_unavailable' };
    const payload = await response.json();
    const routes = catalogRoutes(payload, region, currency);
    const { unmeteredModelIds = [] } = payload ?? {};
    if (!routes || !Array.isArray(unmeteredModelIds) || unmeteredModelIds.length > 2000 ||
        unmeteredModelIds.some(id => typeof id !== 'string' || !id.trim() || id !== id.trim() || id.length > 128 || id.includes('\0'))) {
      return { ok: false, sourceName, status: 502, error: 'invalid_route_catalog' };
    }
    return {
      ok: true,
      sourceName,
      payload,
      routes,
      unmeteredModelIds,
    };
  } catch {
    return { ok: false, sourceName, status: 502, error: 'route_catalog_unavailable' };
  }
}

export async function readRouterCatalog({ appId, kind, region, currency,
  managed = false, gateway = null,
  routeCatalogUrl = process.env.LLMROUTER_ROUTE_CATALOG_URL,
  routeCatalogToken = process.env.LLMROUTER_ROUTE_CATALOG_TOKEN,
  apiRouterCatalogUrl = process.env.APIROUTER_ROUTE_CATALOG_URL,
  apiRouterCatalogToken = process.env.APIROUTER_ROUTE_CATALOG_TOKEN ?? process.env.UNIHUB_GATEWAY_SERVICE_TOKEN,
}) {
  const sources = [];
  if ((!gateway || gateway === 'llmrouter') && routeCatalogUrl) {
    sources.push({ sourceName: 'llmrouter', catalogUrl: routeCatalogUrl, catalogToken: routeCatalogToken });
  }
  if ((!gateway || gateway === 'apirouter') && apiRouterCatalogUrl) {
    sources.push({ sourceName: 'apirouter', catalogUrl: apiRouterCatalogUrl, catalogToken: apiRouterCatalogToken });
  }
  if (sources.length === 0) return { status: 503, error: 'route_catalog_not_configured' };

  const results = await Promise.all(sources.map((src) => fetchSingleCatalog({
    ...src, appId, kind, region, currency, managed,
  })));

  // Fail closed immediately on any malformed/tampered catalog payload.
  const invalidResult = results.find((r) => !r.ok && r.error === 'invalid_route_catalog');
  if (invalidResult) return { status: 502, error: 'invalid_route_catalog' };

  const succeeded = results.filter((r) => r.ok);
  if (succeeded.length === 0) {
    return { status: 502, error: 'route_catalog_unavailable' };
  }

  const seenRouteIds = new Set();
  const mergedRoutes = [];
  const mergedUnmetered = [];
  let primaryPayload = null;
  let mergedGatewayModels = null;

  for (const item of succeeded) {
    if (item.sourceName === 'llmrouter') primaryPayload = item.payload;
    for (const r of item.routes) {
      if (seenRouteIds.has(r.routeId)) {
        return { status: 502, error: 'invalid_route_catalog' };
      }
      seenRouteIds.add(r.routeId);
      mergedRoutes.push(r);
    }
    mergedUnmetered.push(...item.unmeteredModelIds);
    if (Array.isArray(item.payload?.gatewayModels)) {
      mergedGatewayModels = [...(mergedGatewayModels ?? []), ...item.payload.gatewayModels];
    }
  }
  if (!primaryPayload) primaryPayload = succeeded[0].payload;

  const degradedGateways = results.filter((r) => !r.ok).map((r) => r.sourceName);
  const metered = new Set(mergedRoutes.map((route) => route.modelId));
  const catalog = {
    appId,
    accountKind: kind,
    region,
    currency,
    routes: mergedRoutes,
    ...(['receipt_store_unconfigured', 'receipt_unavailable', 'pricing_unavailable'].includes(primaryPayload?.nativeMeteringStatus)
      ? { nativeMeteringStatus: primaryPayload.nativeMeteringStatus } : {}),
    ...(degradedGateways.length > 0 ? { degradedGateways } : {}),
    unmeteredModelIds: [...new Set(mergedUnmetered)].filter((id) => !metered.has(id)).sort(),
  };
  if (managed) {
    // When only APIRouter is configured and omits gatewayModels, synthesize canonical display entries from its routes.
    const modelsForManaged = mergedGatewayModels ?? (
      succeeded.every((s) => s.sourceName === 'apirouter')
        ? [...new Set(mergedRoutes.map((r) => r.modelId))].map((id) => ({ id, displayName: id, compatibilityIds: [] }))
        : primaryPayload?.gatewayModels
    );
    return managedCatalog(catalog, modelsForManaged);
  }
  return catalog;
}

// Preserve the raw contracts separately for existing subscriptions and independent services.
function managedCatalog(catalog, models) {
  const invalid = { status: 502, error: 'invalid_route_catalog' };
  const validId = id => typeof id === 'string' && id.length > 0 && id.length <= 128 && id === id.trim() && !id.includes('\0');
  if (!Array.isArray(models) || models.length > 2000) return invalid;
  const canonical = new Set();
  const aliases = new Set();
  for (const model of models) {
    if (!validId(model?.id) || canonical.has(model.id) || (model.displayName !== undefined && !validId(model.displayName))) return invalid;
    canonical.add(model.id);
    const ids = model.compatibilityIds ?? [];
    if (!Array.isArray(ids) || ids.length > 2000) return invalid;
    for (const id of ids) {
      if (!validId(id) || aliases.has(id)) return invalid;
      aliases.add(id);
    }
  }
  if ([...aliases].some(id => canonical.has(id))) return invalid;
  const independent = id => !canonical.has(id) && !aliases.has(id);
  const routes = catalog.routes.filter(r => canonical.has(r.modelId));
  const metered = new Set(routes.map(r => r.modelId));
  return { ...catalog, gatewayModels: models, routes,
    unmeteredModelIds: [...canonical].filter(id => !metered.has(id)).sort(),
    compatibilityRoutes: catalog.routes.filter(r => aliases.has(r.modelId)),
    independentRoutes: catalog.routes.filter(r => independent(r.modelId)),
    independentUnmeteredModelIds: catalog.unmeteredModelIds.filter(independent) };
}

export function matchesRouterContract(route, current) {
  return current && ['modelId', 'operation', 'unit', 'meterVersion', 'routerRateVersion'].every(field => route[field] === current[field]);
}
