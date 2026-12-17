import { isUuid } from '../uuid.js';
import { registerApplicationAnalytics } from './application-analytics.js';
import { initialPolicy, validPolicy } from '../monitoring/policy.js';
import { writeKey } from '../monitoring/protocol.js';

export function registerMonitoringSettings(app, pool, { auth, write, authorized, key, summary, owner, fetchImpl }) {
  const path = '/api/admin/apps/:appId/monitoring';
  async function application(req, reply) {
    reply.header('cache-control', 'no-store');
    if (!authorized(req.auth)) return reply.code(403).send({ error: 'app_forbidden' });
    if (!isUuid(req.params.appId)) return reply.code(404).send({ error: 'app_not_found' });
    const { rows: [row] } = await pool.query(`
      SELECT a.id, a.name, a.enabled, s.policy, COALESCE(s.revision,0) AS revision
      FROM apps a LEFT JOIN app_monitoring_settings s ON s.app_id=a.id WHERE a.id=$1`, [req.params.appId]);
    if (!row) return reply.code(404).send({ error: 'app_not_found' });
    return row;
  }
  registerApplicationAnalytics(app, pool, { application, auth, summary, owner, fetchImpl });
  app.get(path, auth, async (req, reply) => {
    const appInfo = await application(req, reply);
    if (reply.sent) return;
    const { id, name, enabled, policy, revision } = appInfo;
    const data = enabled ? await summary() : null;
    const stats = data?.applications.find(a => a.id === id);
    return {
      id, name, enabled, policy: policy ?? initialPolicy, revision,
      writeKey: writeKey(key, id),
      native: app.nativeAppIds.has(id),
      status: !enabled ? 'disabled' : !data ? 'unavailable' : stats?.revision !== revision ? 'pending' : 'synced',
      stats: stats ?? null, instances: data?.instances.filter(i => i.appId === id).slice(0, 30) ?? [],
    };
  });

  app.put(path, write, async (req, reply) => {
    const row = await application(req, reply);
    if (reply.sent) return;
    const { policy, revision } = req.body ?? {};
    if (!validPolicy(policy) || !Number.isSafeInteger(revision) || revision < 0) {
      return reply.code(400).send({ error: 'invalid_monitoring_policy' });
    }
    if (!row.enabled && (policy.runtime || policy.analytics)) return reply.code(409).send({ error: 'app_disabled' });
    // Never overwrite changes made in another tab, including the initial insert.
    const result = revision === 0
      ? await pool.query(`INSERT INTO app_monitoring_settings(app_id,policy,revision)
          VALUES ($1,$2,1) ON CONFLICT DO NOTHING RETURNING revision`, [row.id, policy])
      : await pool.query(`UPDATE app_monitoring_settings SET policy=$2, revision=revision+1, updated_at=statement_timestamp()
          WHERE app_id=$1 AND revision=$3 RETURNING revision`, [row.id, policy, revision]);
    if (!result.rowCount) return reply.code(409).send({ error: 'monitoring_conflict' });
    return { revision: result.rows[0].revision };
  });
}
