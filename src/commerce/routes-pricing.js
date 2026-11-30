import { randomBytes, randomUUID } from 'node:crypto';
import { isUuid } from '../database.js';
import { isValidAccountKind, parseDecimalScaled12, parseEffectiveAt, validateRoutePricingPublishInput } from './validation.js';
import { canManageApp, resolveRoutePricingVersion } from './versions.js';

function makeRateVersionCode(appId, region, accountKind) {
  const shortApp = appId.replaceAll('-', '').slice(0, 4);
  const k = accountKind === 'personal' ? 'p' : 'e';
  return `rate_${shortApp}_${region}_${k}_${randomBytes(3).toString('hex')}`;
}

// Only copy gateway-owned metadata. Retail pricing and entitlements belong to the app.
function catalogRoutes(payload, region, currency) {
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

export function registerRoutePricingRoutes(app, pool, auth, write, isPlatformOperator, {
  region, currency, routeCatalogUrl = process.env.LLMROUTER_ROUTE_CATALOG_URL,
  routeCatalogToken = process.env.LLMROUTER_ROUTE_CATALOG_TOKEN,
}) {
  const writeOpts = { ...write, bodyLimit: 65_536 };

  // Validate an operator-supplied, region-specific metering manifest for a first
  // draft. This endpoint neither contacts the gateway nor publishes a version.
  app.post('/api/admin/apps/:appId/route-pricing/validate-catalog', writeOpts, async (request, reply) => {
    const { appId } = request.params;
    if (!isUuid(appId)) return reply.code(400).send({ error: 'invalid_app' });
    if (!(await canManageApp(pool, request.auth, appId, isPlatformOperator))) {
      return reply.code(403).send({ error: 'app_forbidden' });
    }
    const routes = catalogRoutes(request.body, region, currency);
    if (!routes?.length || routes.length > 200) return reply.code(400).send({ error: 'invalid_metering_manifest' });
    return { region, currency, routes };
  });

  app.get('/api/admin/apps/:appId/route-pricing/catalog', auth, async (request, reply) => {
    const { appId } = request.params;
    const { kind = 'personal' } = request.query;
    if (!isUuid(appId)) return reply.code(400).send({ error: 'invalid_app' });
    if (!isValidAccountKind(kind)) return reply.code(400).send({ error: 'invalid_account_kind' });
    if (!(await canManageApp(pool, request.auth, appId, isPlatformOperator))) {
      return reply.code(403).send({ error: 'app_forbidden' });
    }
    if (!routeCatalogUrl) return reply.code(503).send({ error: 'route_catalog_not_configured' });
    try {
      const url = new URL(routeCatalogUrl);
      for (const [key, value] of Object.entries({ appId, kind, region, currency })) url.searchParams.set(key, value);
      const response = await fetch(url, {
        headers: { accept: 'application/json', ...(routeCatalogToken ? { 'x-unihub-service-token': routeCatalogToken } : {}) },
        redirect: 'error', signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) return reply.code(502).send({ error: 'route_catalog_unavailable' });
      const payload = await response.json();
      const routes = catalogRoutes(payload, region, currency);
      const { unmeteredModelIds = [] } = payload ?? {};
      if (!routes || !Array.isArray(unmeteredModelIds) || unmeteredModelIds.length > 2000 ||
          unmeteredModelIds.some(id => typeof id !== 'string' || !id.trim() || id !== id.trim() || id.length > 128 || id.includes('\0'))) {
        return reply.code(502).send({ error: 'invalid_route_catalog' });
      }
      const metered = new Set(routes.map(route => route.modelId));
      return { appId, accountKind: kind, region, currency, routes,
        unmeteredModelIds: [...new Set(unmeteredModelIds)].filter(id => !metered.has(id)).sort() };
    } catch {
      return reply.code(502).send({ error: 'route_catalog_unavailable' });
    }
  });

  app.get('/api/admin/apps/:appId/route-pricing', auth, async (request, reply) => {
    const { appId } = request.params;
    const { kind = 'personal', at } = request.query ?? {};
    if (!isUuid(appId)) return reply.code(400).send({ error: 'invalid_app' });
    if (!isValidAccountKind(kind)) return reply.code(400).send({ error: 'invalid_account_kind' });
    if (!(await canManageApp(pool, request.auth, appId, isPlatformOperator))) {
      return reply.code(403).send({ error: 'app_forbidden' });
    }
    const atDate = parseEffectiveAt(at);
    if (!atDate) return reply.code(400).send({ error: 'invalid_effective_at' });

    const activeVersion = await resolveRoutePricingVersion(pool, {
      appId, accountKind: kind, region, at: atDate,
    });
    return { appId, accountKind: kind, region, currency, activeVersion };
  });

  app.post('/api/admin/apps/:appId/route-pricing/publish', writeOpts, async (request, reply) => {
    const { appId } = request.params;
    if (!isUuid(appId)) return reply.code(400).send({ error: 'invalid_app' });
    if (!(await canManageApp(pool, request.auth, appId, isPlatformOperator))) {
      return reply.code(403).send({ error: 'app_forbidden' });
    }

    const parsed = validateRoutePricingPublishInput(request.body);
    if (parsed.error) {
      return reply.code(400).send(
        parsed.routeId ? { error: parsed.error, routeId: parsed.routeId } : { error: parsed.error },
      );
    }

    const { accountKind, creditsPerCurrency, fxVersion, effectiveAt, routes } = parsed.value;
    const id = randomUUID();
    const versionCode = makeRateVersionCode(appId, region, accountKind);

    try {
      const { rows: [version] } = await pool.query(`
        INSERT INTO route_pricing_versions (
          id, version_code, app_id, account_kind, region, currency,
          effective_at, credits_per_currency, fx_version, routes_snapshot, published_by
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11)
        RETURNING id, version_code AS "versionCode", app_id AS "appId", account_kind AS "accountKind",
          region, currency, effective_at AS "effectiveAt", credits_per_currency AS "creditsPerCurrency",
          fx_version AS "fxVersion", routes_snapshot AS "routesSnapshot",
          published_by AS "publishedBy", published_at AS "publishedAt"`,
      [
        id, versionCode, appId, accountKind, region, currency,
        effectiveAt, creditsPerCurrency, fxVersion, JSON.stringify(routes), request.auth.userId,
      ]);
      return reply.code(201).send({ version });
    } catch (error) {
      if (error.code === '23505') return reply.code(409).send({ error: 'effective_at_conflict' });
      if (error.code === '23503') return reply.code(404).send({ error: 'app_not_found' });
      throw error;
    }
  });
}
