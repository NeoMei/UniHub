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

export async function readRouterCatalog({ appId, kind, region, currency,
  routeCatalogUrl = process.env.LLMROUTER_ROUTE_CATALOG_URL,
  routeCatalogToken = process.env.LLMROUTER_ROUTE_CATALOG_TOKEN,
}) {
  if (!routeCatalogUrl) return { status: 503, error: 'route_catalog_not_configured' };
  try {
    const url = new URL(routeCatalogUrl);
    for (const [key, value] of Object.entries({ appId, kind, region, currency })) url.searchParams.set(key, value);
    const response = await fetch(url, {
      headers: { accept: 'application/json', ...(routeCatalogToken ? { 'x-unihub-service-token': routeCatalogToken } : {}) },
      redirect: 'error', signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return { status: 502, error: 'route_catalog_unavailable' };
    const payload = await response.json();
    const routes = catalogRoutes(payload, region, currency);
    const { unmeteredModelIds = [] } = payload ?? {};
    if (!routes || !Array.isArray(unmeteredModelIds) || unmeteredModelIds.length > 2000 ||
        unmeteredModelIds.some(id => typeof id !== 'string' || !id.trim() || id !== id.trim() || id.length > 128 || id.includes('\0'))) {
      return { status: 502, error: 'invalid_route_catalog' };
    }
    const metered = new Set(routes.map(route => route.modelId));
    return { appId, accountKind: kind, region, currency, routes,
      ...(['receipt_store_unconfigured', 'receipt_unavailable', 'pricing_unavailable'].includes(payload.nativeMeteringStatus)
        ? { nativeMeteringStatus: payload.nativeMeteringStatus } : {}),
      unmeteredModelIds: [...new Set(unmeteredModelIds)].filter(id => !metered.has(id)).sort() };
  } catch {
    return { status: 502, error: 'route_catalog_unavailable' };
  }
}

export function matchesRouterContract(route, current) {
  return current && ['modelId', 'operation', 'unit', 'meterVersion', 'routerRateVersion'].every(field => route[field] === current[field]);
}
