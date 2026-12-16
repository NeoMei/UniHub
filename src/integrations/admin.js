import { sendBillingError } from '../billing/errors.js';
import { reconcileExpiredHolds } from '../gateway/billing-v1.js';
import { isUuid } from '../database.js';
import { readChannelPolicy } from '../payments/channel-policy.js';
import { providerCheckoutConfigured } from '../payments/providers.js';
import { saveProxyDisplayDomain, readLagoEnabled } from './runtime-controls.js';
import { registerReconciliationReviewRoutes } from './reconciliation-review.js';
import { registerOperatorDirectory } from './operator-directory.js';
import { probeLogto, probeSubsystems } from './operations-health.js';
import { syncOrderToLago } from './lago.js';
import { readOverviewSupplierAlertsSummary } from '../suppliers/service.js';

const FORBIDDEN_SETTING_RE = /(secret|key|password|token|private|cert|logto_|unihub_region|database_url)/i;
const SETTING_KEY_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,63}$/;

// Keep the management response independent of the shape of injected credential objects.
function displayUrl(value) {
  if (!value || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
  return url.href;
}

function paymentStatus(provider, config) {
  if (!config) return { provider, available: false };
  const cfg = config[provider] ?? {};
  const checkoutConfigured = providerCheckoutConfigured(provider, config, {});
  const base = { provider, available: true, checkoutConfigured };
  if (provider === 'wechat') {
    const platformKey = Object.values(cfg.platformPublicKeys ?? {}).some(Boolean);
    return {
      ...base, appId: cfg.appId ?? null, merchantId: cfg.merchantId ?? null,
      certificateSerial: cfg.certificateSerial ?? null, notifyUrl: displayUrl(cfg.notifyUrl),
      privateKeyMounted: Boolean(cfg.privateKey), platformKeyMounted: platformKey,
      apiV3KeyMounted: Boolean(cfg.apiV3Key), callbackConfigured: platformKey && Boolean(cfg.apiV3Key),
    };
  }
  if (provider === 'alipay') {
    return {
      ...base, appId: cfg.appId ?? null, sellerId: cfg.sellerId ?? null,
      notifyUrl: displayUrl(cfg.notifyUrl), returnUrl: displayUrl(cfg.returnUrl),
      privateKeyMounted: Boolean(cfg.privateKey), callbackConfigured: Boolean(cfg.alipayPublicKey),
    };
  }
  return {
    ...base, secretKeyMounted: Boolean(cfg.secretKey), callbackConfigured: Boolean(cfg.webhookSecret),
    successUrl: displayUrl(cfg.successUrl), cancelUrl: displayUrl(cfg.cancelUrl),
  };
}

export function registerAdminIntegrationRoutes(app, pool, auth, write, isPlatformOperator, config) {
  const { region, currency, lagoConfig = {} } = config;

  registerOperatorDirectory(app, pool, auth, isPlatformOperator, config);
  registerReconciliationReviewRoutes(app, pool, auth, write, isPlatformOperator, config);

  app.get('/api/admin/integrations/health', auth, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    reply.header('cache-control', 'no-store');
    return probeSubsystems(config);
  });

  app.get('/api/admin/integrations/status', auth, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    const [policy, lagoEnabled] = await Promise.all([
      readChannelPolicy(pool, region), readLagoEnabled(pool, lagoConfig),
    ]);
    const providers = region === 'cn' ? ['wechat', 'alipay'] : ['stripe'];
    return {
      ...(config.postHogUserId && config.postHogUserId === request.auth.userId ? { postHog: true, monitoring: config.monitoring } : {}),
      region, currency, origin: displayUrl(config.origin), operatorCount: config.operatorSubjects?.size ?? null,
      logto: {
        issuer: displayUrl(config.issuer), clientId: config.clientId ?? null,
        secretMounted: config.clientSecret === undefined ? null : Boolean(config.clientSecret),
      },
      router: {
        adminEndpoint: displayUrl(config.routerAdminConfig?.baseUrl),
        tokenMounted: config.routerAdminConfig ? Boolean(config.routerAdminConfig.token) : null,
        billingTokenMounted: config.gatewayServiceToken === undefined ? null : Boolean(config.gatewayServiceToken),
        versions: config.allowedGatewayVersions ? [...config.allowedGatewayVersions] : null,
        fxCurrencies: config.fxRates === undefined ? null : Object.keys(config.fxRates ?? {}),
      },
      ...(config.apiRouterAdminConfig?.baseUrl || config.apiRouterAdminConfig?.statusBaseUrl ? {
        apirouter: {
          adminEndpoint: displayUrl(config.apiRouterAdminConfig.baseUrl),
          statusEndpoint: displayUrl(config.apiRouterAdminConfig.statusBaseUrl),
          tokenMounted: Boolean(config.apiRouterAdminConfig.token),
        },
      } : {}),
      lago: {
        enabled: lagoEnabled, apiEndpoint: displayUrl(lagoConfig.baseUrl),
        keyMounted: Boolean(lagoConfig.apiKey),
      },
      payments: providers.map(provider => ({
        ...paymentStatus(provider, config.paymentConfig), enabled: policy[provider] !== false,
      })),
      checkedAt: new Date().toISOString(),
    };
  });

  app.post('/api/admin/integrations/logto/discovery', write, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    const probe = await probeLogto(config.issuer);
    if (probe.state === 'reachable') return { checkedAt: probe.checkedAt };
    if (probe.state === 'unconfigured') return reply.code(503).send({ error: 'issuer_unavailable' });
    return reply.code(502).send({ error: probe.state === 'invalid_response' ? 'invalid_discovery_metadata' : 'discovery_unavailable' });
  });

  app.get('/api/admin/settings', auth, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    if (request.query?.view === 'operations') {
      const { rows } = await pool.query(`
        SELECT key, updated_at AS "updatedAt" FROM runtime_settings
        WHERE key NOT LIKE 'payments.%.%.enabled' AND key NOT IN ('proxy_display_domain', 'gateway.public_origin', 'lago.enabled')
        ORDER BY key`);
      return { region, currency, settings: rows };
    }
    const { rows } = await pool.query(
      'SELECT key, value_json AS value, updated_by AS "updatedBy", updated_at AS "updatedAt" FROM runtime_settings ORDER BY key ASC',
    );
    return { region, currency, settings: rows };
  });

  app.put('/api/admin/settings', { ...write, bodyLimit: 32_768 }, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    const body = request.body ?? {};
    const key = typeof body.key === 'string' ? body.key.trim() : '';
    if (!SETTING_KEY_RE.test(key) || FORBIDDEN_SETTING_RE.test(key)) {
      return reply.code(400).send({ error: 'forbidden_setting_key' });
    }
    if (/^payments\.(cn|us)\.(wechat|alipay|stripe)\.enabled$/i.test(key)) {
      return reply.code(400).send({ error: 'use_payment_channel_policy' });
    }
    if (key === 'gateway.public_origin') {
      return reply.code(400).send({ error: 'use_gateway_runtime_control', endpoint: '/api/admin/integrations/runtime/proxy' });
    }
    if (key === 'lago.enabled') {
      return reply.code(400).send({ error: 'use_lago_runtime_control', endpoint: '/api/admin/integrations/runtime/lago' });
    }
    if (key === 'proxy_display_domain') {
      try {
        return { setting: await saveProxyDisplayDomain(pool, body.value, request.auth.userId) };
      } catch (error) {
        return sendBillingError(reply, error);
      }
    }
    if (body.value === undefined) return reply.code(400).send({ error: 'invalid_setting_value' });

    const { rows: [saved] } = await pool.query(`
      INSERT INTO runtime_settings (key, value_json, updated_by, updated_at)
      VALUES ($1, $2::jsonb, $3, statement_timestamp())
      ON CONFLICT (key) DO UPDATE SET
        value_json = EXCLUDED.value_json,
        updated_by = EXCLUDED.updated_by,
        updated_at = statement_timestamp()
      RETURNING key, value_json AS value, updated_by AS "updatedBy", updated_at AS "updatedAt"`, [
      key, JSON.stringify(body.value), request.auth.userId,
    ]);
    return { setting: saved };
  });

  app.get('/api/admin/overview', auth, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    const { rows: [stats] } = await pool.query(`
      SELECT
        (SELECT count(*)::int FROM apps) AS "appsCount",
        (SELECT count(*)::int FROM apps WHERE enabled) AS "enabledAppsCount",
        (SELECT count(DISTINCT (app_id, account_kind))::int FROM commerce_versions
          WHERE region = $1 AND currency = $2 AND effective_at <= statement_timestamp()) AS "activeCommerceVersionsCount",
        (SELECT json_build_object('appId', v.app_id, 'appName', a.name, 'kind', v.account_kind,
            'code', v.version_code, 'effectiveAt', v.effective_at)
          FROM commerce_versions v JOIN apps a ON a.id = v.app_id
          WHERE v.region = $1 AND v.currency = $2 AND v.effective_at <= statement_timestamp()
          ORDER BY v.effective_at DESC, v.id LIMIT 1) AS "latestCommerceVersion",
        (SELECT count(*)::int FROM credit_holds h JOIN wallet_accounts w USING (account_id)
          WHERE h.status = 'reconciling' AND COALESCE(h.region, w.region) = $1 AND COALESCE(h.currency, w.currency) = $2) AS "reconcilingHoldsCount",
        (SELECT COALESCE(sum(diff_units), 0)::text FROM platform_cost_differences
          WHERE region = $1 AND currency = $2 AND reason = 'overage') AS "overageUnits",
        (SELECT count(*)::int FROM commerce_orders WHERE region = $1 AND currency = $2 AND lago_sync_status = 'synced') AS "syncedLagoCount",
        (SELECT count(*)::int FROM commerce_orders WHERE region = $1 AND currency = $2 AND lago_sync_status = 'pending') AS "pendingLagoCount",
        (SELECT count(*)::int FROM app_subscriptions WHERE status = 'active') AS "activeSubscriptionsCount",
        (SELECT count(*)::int FROM commerce_orders) AS "ordersCount",
        (SELECT count(*)::int FROM credit_holds WHERE status IN ('reserved', 'dispatching', 'in_flight', 'reconciling')) AS "openHoldsCount",
        (SELECT count(*)::int FROM platform_cost_differences WHERE region = $1 AND currency = $2) AS "platformDifferencesCount",
        (SELECT count(*)::int FROM commerce_orders WHERE region = $1 AND currency = $2 AND lago_sync_status = 'failed') AS "failedLagoSyncsCount"`, [region, currency]);
    const supplierSummary = await readOverviewSupplierAlertsSummary(pool, { region });
    return { region, currency, ...stats, ...supplierSummary };
  });

  app.get('/api/admin/reconciling-holds', auth, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    const { rows } = await pool.query(`
      SELECT h.id, h.request_id AS "requestId", a.name AS "appName", h.pricing_snapshot->>'routeId' AS "routeId",
        h.authorized_units::text AS "authorizedUnits", h.reconcile_deadline AS "reconcileDeadline"
      FROM credit_holds h JOIN apps a ON a.id = h.app_id JOIN wallet_accounts w USING (account_id)
      WHERE h.status = 'reconciling' AND COALESCE(h.region, w.region) = $1 AND COALESCE(h.currency, w.currency) = $2
      ORDER BY h.reconcile_deadline ASC NULLS LAST, h.id LIMIT 100`, [region, currency]);
    return { holds: rows };
  });

  app.get('/api/admin/lago/queue', auth, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    const { rows } = await pool.query(`
      SELECT o.id, o.order_no AS "orderNo", a.name AS "appName", o.quantity, o.card_tier_id AS "tierId",
        o.snapshot_json #>> '{card,display,name}' AS "cardName", (o.paid_minor - o.promotional_minor)::text AS "paidMinor",
        o.currency, o.lago_sync_status AS status, o.lago_invoice_id AS "invoiceId",
        r.updated_at AS "lastAttemptAt", r.response_json #>> '{invRes,invoice,total_amount_cents}' AS "invoiceMinor",
        r.response_json #>> '{invRes,invoice,currency}' AS "invoiceCurrency"
      FROM commerce_orders o JOIN apps a ON a.id = o.app_id LEFT JOIN lago_sync_records r ON r.order_id = o.id
      WHERE o.region = $1 AND o.currency = $2 AND o.lago_sync_status IN ('pending', 'failed', 'synced')
      ORDER BY CASE o.lago_sync_status WHEN 'failed' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END,
        o.created_at DESC, o.id LIMIT 100`, [region, currency]);
    return { orders: rows };
  });

  app.get('/api/admin/lago/failed', auth, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    const { rows } = await pool.query(`
      SELECT o.id, o.order_no AS "orderNo", o.account_id AS "accountId", o.card_tier_id AS "cardTierId",
        (o.paid_minor - o.promotional_minor)::text AS "paidMinor", o.currency, o.created_at AS "createdAt",
        r.last_error AS "lastError", r.updated_at AS "lastAttemptAt"
      FROM commerce_orders o
      LEFT JOIN lago_sync_records r ON r.order_id = o.id
      WHERE o.lago_sync_status = 'failed'
      ORDER BY o.created_at DESC LIMIT 100`);
    return { orders: rows };
  });

  app.post('/api/admin/lago/retry/:orderId', write, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    const { orderId } = request.params;
    if (!isUuid(orderId)) return reply.code(400).send({ error: 'invalid_order' });
    try {
      return await syncOrderToLago(pool, orderId, lagoConfig);
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.post('/api/internal/billing/holds/reconcile', write, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    try {
      const now = request.body?.now ? new Date(request.body.now) : new Date();
      return await reconcileExpiredHolds(pool, { now });
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });
}
