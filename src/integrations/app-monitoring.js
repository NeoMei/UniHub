import { timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { readAppCredentials } from '../apps.js';
import { liveGrantFrom } from '../device-auth.js';
import { initialPolicy } from '../monitoring/policy.js';
import { registerMonitoringSettings } from './monitoring-settings.js';
import {
  bridgeKey, internalAuth, internalOrigin, issueToken, matches, maxGrants, sha256, subject, verifier,
} from '../monitoring/protocol.js';

export function readMonitoringConfig(env) {
  if (!env.MONITOR_BRIDGE_KEY && !env.MONITOR_SERVICE_ORIGIN) return null;
  return { key: bridgeKey(env), origin: internalOrigin(env.MONITOR_SERVICE_ORIGIN, 'http://127.0.0.1:14081') };
}

// The collector pulls one bounded snapshot on a timer, never in response to
// a report. Reuse the exact same policy as requireDeviceGrant, omitting PII.
export async function grantSnapshot(pool, nativeAppIds, key) {
  const at = Date.now();
  const { rows } = await pool.query(`
    SELECT a.id AS app, a.name, a.client_secret_hash AS hash, NULL::uuid AS uid, NULL::timestamptz AS expiry,
      m.policy, COALESCE(m.revision,0) AS revision
      FROM apps a LEFT JOIN app_monitoring_settings m ON m.app_id=a.id WHERE a.enabled
    UNION ALL
    SELECT d.app_id, NULL, d.access_token_hash, d.user_id, LEAST(s.expires_at, d.expires_at), NULL, NULL
      ${liveGrantFrom}
      WHERE d.app_id = ANY($1::uuid[]) AND d.state = 'issued' AND d.expires_at > statement_timestamp()
    LIMIT $2`, [[...nativeAppIds], maxGrants + 1]);
  if (rows.length > maxGrants) throw new Error('Monitoring grant capacity exceeded');
  const grants = rows.map(({ app, name, hash, uid, expiry, policy, revision }) => uid ? {
    appId: app, source: 'device', ref: verifier(key, 'device', hash),
    subject: subject(key, app, uid), expires: expiry.getTime(),
  } : { appId: app, name, source: 'backend', ref: verifier(key, 'backend', hash, app),
    policy: policy ?? initialPolicy, revision });
  return { at, grants };
}

export function registerAppMonitoring(app, pool, { config, deviceBearer, auth, write, owner, isPlatformOperator, fetchImpl = fetch }) {
  if (!config) return;
  if (!owner) throw new Error('App monitoring requires a PostHog owner');
  const { key, origin } = config;
  const reader = internalAuth(key, 'grants');
  app.get('/sdk/monitor-v1.js', async (_req, reply) => {
    const source = await readFile(new URL('../monitoring/sdk.js', import.meta.url));
    return reply.headers({ 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=300' })
      .type('text/javascript; charset=utf-8').send(source);
  });
  app.get('/internal/monitoring/grants', { exposeHeadRoute: false }, async (req, reply) => {
    if (!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.ip) || !matches(req.headers.authorization, reader)) {
      return reply.code(404).send();
    }
    return reply.header('cache-control', 'no-store').send(await grantSnapshot(pool, app.nativeAppIds, key));
  });
  app.post('/api/apps/monitoring/token', async (req, reply) => {
    const credentials = readAppCredentials(req.headers.authorization);
    if (!credentials) return reply.code(401).send();
    const id = credentials.id.toLowerCase();
    const { rows: [row] } = await pool.query(`SELECT a.client_secret_hash, m.policy FROM apps a
      LEFT JOIN app_monitoring_settings m ON a.id=m.app_id WHERE a.id=$1 AND enabled`, [id]);
    if (!row || !timingSafeEqual(credentials.secretHash, row.client_secret_hash)) return reply.code(401).send();
    if (!row.policy?.runtime) return reply.code(403).send({ error: 'monitoring_disabled' });
    return reply.header('cache-control', 'no-store').send({ appId: id, ...issueToken(key, verifier(key, 'backend', credentials.secretHash, id)) });
  });
  app.post('/api/device/monitoring/token', deviceBearer, async (req, reply) => {
    const token = req.headers.authorization.slice(7);
    const grant = req.deviceGrant;
    if (!grant?.appAuthorized) return reply.code(403).send();
    const { rows: [row] } = await pool.query('SELECT policy FROM app_monitoring_settings WHERE app_id=$1', [grant.appId]);
    if (!row?.policy.runtime) return reply.code(403).send({ error: 'monitoring_disabled' });
    return reply.header('cache-control', 'no-store').send({ appId: grant.appId,
      ...issueToken(key, verifier(key, 'device', sha256(token)), Date.parse(grant.expiresAt)) });
  });
  // This is the only interactive read from the collector. Never hold a database
  // connection while waiting for it or attach its health to core readiness.
  const authorized = session => isPlatformOperator(session) && session.userId === owner.userId
    && session.email?.toLowerCase() === owner.email;
  async function summary(appId) {
    try {
      const response = await fetchImpl(origin + '/internal/summary' + (appId ? '?appId=' + encodeURIComponent(appId) : ''), {
        redirect: 'error', signal: AbortSignal.timeout(1800),
        headers: { authorization: internalAuth(key, 'summary') },
      });
      if (response.ok) return await response.json();
      await response.body?.cancel();
    } catch { /* Report unavailability, not a misleading empty fleet. */ }
    return null;
  }
  registerMonitoringSettings(app, pool, { auth, write, authorized, key, summary, owner, fetchImpl });
  app.get('/api/admin/integrations/monitoring', auth, async (req, reply) => {
    if (!authorized(req.auth)) return reply.code(403).send();
    reply.header('cache-control', 'no-store');
    return await summary() ?? reply.code(503).send({ error: 'monitoring_unavailable' });
  });
}
