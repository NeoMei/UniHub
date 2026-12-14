import { isIP } from 'node:net';
import { transaction } from '../database.js';
import { BillingError, sendBillingError } from '../billing/errors.js';

const lagoKey = 'lago.enabled';
const legacyDomainKey = 'proxy_display_domain';
const publicOriginKey = 'gateway.public_origin';
const runtimePath = '/api/admin/integrations/runtime';
const originalDisplayDomain = 'llmrouter.quukk.com';
const originalApiRouterDisplayDomain = 'apirouter.quukk.com';

export function isRuntimeControlKey(key) {
  return [lagoKey, publicOriginKey, legacyDomainKey].includes(key);
}

async function readSetting(db, key) {
  const { rows } = await db.query('SELECT value_json FROM runtime_settings WHERE key = $1', [key]);
  return rows[0]?.value_json;
}

async function saveSetting(db, key, value, userId) {
  const { rows: [setting] } = await db.query(`
    INSERT INTO runtime_settings (key, value_json, updated_by) VALUES ($1, $2::jsonb, $3)
    ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json,
      updated_by = EXCLUDED.updated_by, updated_at = statement_timestamp()
    RETURNING key, value_json AS value, updated_by AS "updatedBy", updated_at AS "updatedAt"`,
  [key, JSON.stringify(value), userId]);
  return setting;
}

// Only deployment configuration can supply the destination for an authenticated Lago request.
export function lagoApiRoot(config) {
  if (typeof config?.apiKey !== 'string' || !config.apiKey.trim() || /[^!-~]/.test(config.apiKey)) return null;
  if (!URL.canParse(config.baseUrl)) return null;
  const url = new URL(config.baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
  const base = (url.origin + url.pathname).replace(/\/+$/, '');
  return base.endsWith('/api/v1') ? base : base + '/api/v1';
}

function lagoState(config, override) {
  const configured = Boolean(lagoApiRoot(config));
  const deploymentEnabled = config?.enabled === true;
  return {
    configured, deploymentEnabled, overridden: override !== undefined,
    enabled: configured && (override === undefined ? deploymentEnabled : override === true),
  };
}

export async function readLagoEnabled(db, config) {
  return lagoState(config, await readSetting(db, lagoKey)).enabled;
}

async function verifyLago(config) {
  const root = lagoApiRoot(config);
  if (!root) throw new BillingError('lago_configuration_missing', 409);
  try {
    const response = await fetch(root + '/organizations', {
      headers: { authorization: 'Bearer ' + config.apiKey },
      redirect: 'error', signal: AbortSignal.timeout(5000),
    });
    if (response.ok) {
      const { organization } = await response.json();
      if (typeof organization?.lago_id === 'string' && organization.lago_id.trim()) return;
    } else {
      await response.body?.cancel();
    }
  } catch { /* Network and upstream errors may carry private deployment information. */ }
  throw new BillingError('lago_configuration_unverified', 502);
}

function displayDomain(input) {
  if (typeof input !== 'string' || input.length > 300) return null;
  const host = input.trim().replace(/^https:\/\//i, '').replace(/\/$/, '');
  if (!/^[a-z\d.-]+(?::\d{1,5})?$/i.test(host) || !URL.canParse('https://' + host)) return null;
  const [name] = host.split(':');
  const labels = name.split('.');
  if (name.length > 253 || labels.length < 2 || labels.some(s => !/^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(s))) return null;
  const url = new URL('https://' + host);
  if (url.port === '0' || url.hostname !== name.toLowerCase()) return null;
  return url.host;
}

function operationalOrigin(value) {
  const domain = displayDomain(value);
  if (!domain) return null;
  const host = domain.split(':')[0];
  if (isIP(host) || /(^|\.)(?:example|invalid|test|localhost|example\.(?:com|net|org))$/.test(host)) return null;
  return 'https://' + domain;
}

// The legacy PUT still echoes its setting. Only an explicit save of an operational
// hostname promotes it. Never migrate or fall back to an existing legacy row.
export async function saveProxyDisplayDomain(pool, value, userId) {
  const domain = displayDomain(value);
  if (!domain) throw new BillingError('invalid_proxy_display_domain');
  const origin = operationalOrigin(domain);
  return transaction(pool, async db => {
    const setting = await saveSetting(db, legacyDomainKey, domain, userId);
    if (origin) await saveSetting(db, publicOriginKey, origin, userId);
    return setting;
  });
}

async function readDisplay(db, config) {
  const override = operationalOrigin(await readSetting(db, publicOriginKey));
  const deployment = operationalOrigin(config.routerAdminConfig?.publicOrigin ?? originalDisplayDomain);
  return { origin: override ?? deployment, overridden: Boolean(override) };
}

function readApiRouterDisplay(config) {
  return operationalOrigin(config?.apiRouterAdminConfig?.publicOrigin ?? originalApiRouterDisplayDomain)
    ?? `https://${originalApiRouterDisplayDomain}`;
}

async function checkLatestSample(db, region, currency) {
  // Compare database values directly: invoice minor units can exceed JS integer precision.
  // Only check results and the local order reference are returned to the operator.
  const { rows: [row] } = await db.query(`
    SELECT o.id AS "orderId", r.updated_at AS "syncedAt",
      o.lago_invoice_id = r.lago_invoice_id AND r.lago_invoice_id <> ''
        AND r.lago_invoice_id = (r.response_json #>> '{invRes,invoice,lago_id}')
        AND r.lago_invoice_id = (r.response_json #>> '{putRes,invoice,lago_id}') AS identity,
      (r.payload_json #>> '{invoice,external_customer_id}') = o.account_id::text AS customer,
      (r.payload_json #> '{invoice,skip_psp}') = 'true'::jsonb AS "skipPsp",
      (r.response_json #>> '{invRes,invoice,invoice_type}') = 'one_off' AS "oneOff",
      (r.payload_json #>> '{invoice,currency}') = o.currency
        AND (r.response_json #>> '{invRes,invoice,currency}') = o.currency
        AND COALESCE((r.response_json #>> '{putRes,invoice,currency}') = o.currency, true) AS currency,
      (r.response_json #>> '{invRes,invoice,total_amount_cents}') = (o.paid_minor - o.promotional_minor)::text
        AND COALESCE((r.response_json #>> '{putRes,invoice,total_amount_cents}') = (o.paid_minor - o.promotional_minor)::text, true) AS amount,
      (r.response_json #>> '{putRes,invoice,payment_status}') = 'succeeded' AS payment
    FROM lago_sync_records r JOIN commerce_orders o ON o.id = r.order_id
    WHERE r.status = 'synced' AND o.lago_sync_status = 'synced' AND o.region = $1 AND o.currency = $2
    ORDER BY r.updated_at DESC, r.id DESC LIMIT 1`, [region, currency]);
  if (!row) return { status: 'no_sample' };
  const { orderId, syncedAt, ...checks } = row;
  const results = Object.values(checks);
  let status = 'verified';
  if (results.includes(false)) status = 'mismatch';
  else if (results.includes(null)) status = 'incomplete';
  return { status, orderId, syncedAt, checks };
}

export function registerRuntimeControlRoutes(app, pool, auth, write, isPlatformOperator, config) {
  const { lagoConfig, region, currency } = config;
  const state = async () => ({
    lago: lagoState(lagoConfig, await readSetting(pool, lagoKey)),
    proxy: await readDisplay(pool, config),
  });

  function operator(handler) {
    return async (req, reply) => {
      reply.header('cache-control', 'no-store');
      if (!isPlatformOperator(req.auth)) return reply.code(403).send({ error: 'operator_required' });
      try { return await handler(req); }
      catch (error) { return sendBillingError(reply, error); }
    };
  }

  app.get('/api/public/gateway-endpoint', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    if (req.query?.gateway === 'apirouter') {
      return { origin: readApiRouterDisplay(config) };
    }
    return { origin: (await readDisplay(pool, config)).origin };
  });
  app.get(runtimePath, auth, operator(state));
  app.put(runtimePath + '/lago', write, operator(async req => {
    const { enabled } = req.body ?? {};
    if (typeof enabled !== 'boolean') throw new BillingError('invalid_lago_enabled');
    if (enabled) await verifyLago(lagoConfig);
    await saveSetting(pool, lagoKey, enabled, req.auth.userId);
    return state();
  }));
  app.put(runtimePath + '/proxy', write, operator(async req => {
    const origin = operationalOrigin(req.body?.domain);
    if (!origin) throw new BillingError('invalid_proxy_display_domain');
    await saveSetting(pool, publicOriginKey, origin, req.auth.userId);
    return state();
  }));
  app.get(runtimePath + '/lago/sample', auth, operator(() => checkLatestSample(pool, region, currency)));
}
