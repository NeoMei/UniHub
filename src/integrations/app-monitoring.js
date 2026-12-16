import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { transaction } from '../database.js';
import { readAppCredentials } from '../apps.js';

const platforms = new Set(['web', 'server', 'windows', 'macos', 'linux', 'ios', 'android', 'esp32']);
const fields = new Set(['installationId', 'platform', 'version', 'fault']);
const captureUrl = 'http://127.0.0.1:18441/batch/';

export function readMonitoringConfig(env) {
  const token = env.POSTHOG_MONITOR_TOKEN;
  const key = env.POSTHOG_MONITOR_HASH_KEY;
  if (!token && !key) return null;
  if (!/^phc_[A-Za-z0-9_-]{16,128}$/.test(token ?? '') || !/^[a-f0-9]{64}$/.test(key ?? '')) {
    throw new Error('Configure both the monitoring project token and an independent 32-byte hex key');
  }
  return { token, key };
}

function isReport(body) {
  if (!body || Object.keys(body).some(k => !fields.has(k))) return false;
  const { installationId, platform, version, fault } = body;
  return typeof installationId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(installationId)
    && platforms.has(platform)
    && typeof version === 'string' && /^\d{1,5}(?:\.\d{1,5}){1,3}(?:[-+][a-zA-Z0-9.-]{1,16})?$/.test(version)
    && (fault === null || (typeof fault === 'string' && /^[A-Z][A-Z0-9_]{1,39}$/.test(fault)));
}

async function record(db, { appId, source, instance, platform, version, fault }) {
  // Serialize new identities and transitions for an app, including retries from different servers.
  await db.query('SELECT pg_advisory_xact_lock(46029, hashtext($1))', [appId]);
  const { rows: [last] } = await db.query(`
    SELECT platform, version, fault, last_seen < statement_timestamp() - interval '15 minutes' AS stale
    FROM app_monitor_instances WHERE app_id=$1 AND instance_hash=$2`, [appId, instance]);
  if (!last) {
    const { rows: [usage] } = await db.query(
      'SELECT count(*)::int AS total FROM app_monitor_instances WHERE app_id=$1', [appId]);
    if (usage.total >= 5000) return 429;
  }
  const changed = !last || last.version !== version || last.fault !== fault || last.platform !== platform;
  if (changed || last.stale) {
    const { rows: [quota] } = await db.query(
      'SELECT count(*)::int AS total FROM app_monitor_outbox WHERE app_id=$1', [appId]);
    if (quota.total >= 10000) return 429;
  }
  const { rows: [row] } = await db.query(`
    INSERT INTO app_monitor_instances (app_id,instance_hash,source,platform,version,fault)
    VALUES ($1,$2,$3,$4,$5,$6)
    ON CONFLICT (app_id,instance_hash) DO UPDATE SET last_seen=statement_timestamp(),
      platform=EXCLUDED.platform, version=EXCLUDED.version, fault=EXCLUDED.fault
    RETURNING last_seen`, [appId, instance, source, platform, version, fault]);
  if (!changed && !last.stale) return 204;
  const payload = {
    event: 'instance_status',
    timestamp: row.last_seen.toISOString(),
    properties: {
      distinct_id: instance, app_id: appId, source, platform, app_version: version,
      first_seen: !last, reconnected: !!last?.stale, version_changed: !!last && version !== last.version,
      recovered: !!last?.fault && fault === null, fault, has_fault: fault !== null,
      $process_person_profile: false, $geoip_disable: true,
    },
  };
  await db.query('INSERT INTO app_monitor_outbox (id,app_id,payload) VALUES ($1,$2,$3)', [randomUUID(), appId, payload]);
  return 204;
}

// Single worker. A timeout retries the same event UUIDs, including across process restarts.
export async function deliverMonitoring(pool, config, fetchImpl = fetch) {
  await pool.query("DELETE FROM app_monitor_outbox WHERE created_at < now() - interval '7 days'");
  await pool.query("DELETE FROM app_monitor_instances WHERE last_seen < now() - interval '90 days'");
  const { rows } = await pool.query(`
    SELECT o.id, o.payload FROM app_monitor_outbox o JOIN apps a ON a.id=o.app_id AND a.enabled
    ORDER BY o.created_at, o.id LIMIT 100`);
  if (!rows.length) return;
  const response = await fetchImpl(captureUrl, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ api_key: config.token, batch: rows.map(({ id, payload }) => ({ uuid: id, ...payload })) }),
  });
  await response.body?.cancel();
  if (!response.ok) throw new Error('Monitoring delivery returned HTTP ' + response.status);
  await pool.query('DELETE FROM app_monitor_outbox WHERE id = ANY($1::uuid[])', [rows.map(r => r.id)]);
}

export function registerAppMonitoring(app, pool, { config, deviceBearer, auth, owner, isPlatformOperator }) {
  if (!config) return;
  if (!owner) throw new Error('App monitoring requires a PostHog owner');
  const windows = new Map();
  function allowed(key, limit) {
    const now = Date.now();
    if (!windows.has(key) || windows.get(key).until <= now) {
      if (windows.size > 20000) {
        for (const [id, w] of windows) if (w.until <= now) windows.delete(id);
        if (windows.size > 20000) return false;
      }
      windows.set(key, { until: now + 60000, count: 0 });
    }
    return ++windows.get(key).count <= limit;
  }
  async function report(req, reply) {
    if (!isReport(req.body)) return reply.code(400).send({ error: 'invalid_report' });
    const device = req.deviceGrant;
    const creds = device ? null : readAppCredentials(req.headers.authorization);
    const appId = device?.appId ?? creds?.id?.toLowerCase();
    if (!appId) return reply.code(401).send();
    const { installationId, platform, version, fault } = req.body;
    const source = device ? 'device' : 'backend';
    if (device && ['server', 'esp32'].includes(platform)) return reply.code(403).send();
    const instance = createHmac('sha256', config.key)
      .update(JSON.stringify([appId, source, device?.userId, installationId.toLowerCase()])).digest('hex');
    const status = await transaction(pool, async db => {
      if (device) {
        if (!device.appAuthorized) return 403;
        try { await device.lockForWrite(db); }
        catch (error) {
          if (error.code === 'invalid_token') return 401;
          throw error;
        }
      } else {
        const { rows: [row] } = await db.query('SELECT client_secret_hash FROM apps WHERE id=$1 AND enabled FOR SHARE', [appId]);
        if (!row || !timingSafeEqual(row.client_secret_hash, creds.secretHash)) return 401;
      }
      if ((device && !allowed(appId + ':' + device.userId, 12)) || !allowed(appId, 2000)) return 429;
      return record(db, { appId, instance, platform, version, fault, source });
    });
    if (status === 429) reply.header('retry-after', '60');
    return reply.code(status).send();
  }
  app.post('/api/apps/monitoring/report', report);
  app.post('/api/device/monitoring/report', deviceBearer, report);
  app.get('/api/admin/integrations/monitoring', auth, async (req, reply) => {
    if (!isPlatformOperator(req.auth) || req.auth.userId !== owner.userId ||
        req.auth.email?.toLowerCase() !== owner.email) return reply.code(403).send();
    const { rows: applications } = await pool.query(`
      SELECT a.id,a.name,count(i.instance_hash)::int AS total,
        count(*) FILTER (WHERE i.last_seen >= now() - interval '15 minutes')::int AS recent,
        count(i.fault)::int AS faults,max(i.last_seen) AS "lastSeen"
      FROM apps a LEFT JOIN app_monitor_instances i ON i.app_id=a.id
      WHERE a.enabled GROUP BY a.id ORDER BY a.name,a.id`);
    const { rows: instances } = await pool.query(`
      SELECT a.id AS "appId", a.name, left(i.instance_hash, 12) AS instance, i.source,
        i.platform, i.version, i.fault, i.last_seen AS "lastSeen"
      FROM app_monitor_instances i JOIN apps a ON a.id=i.app_id AND a.enabled
      ORDER BY i.last_seen DESC LIMIT 5000`);
    const { rows: [queue] } = await pool.query('SELECT count(*)::int AS pending FROM app_monitor_outbox');
    return reply.header('cache-control', 'no-store').send({ applications, instances, pending: queue.pending });
  });
}
