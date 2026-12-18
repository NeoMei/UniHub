import { initialPolicy } from '../monitoring/policy.js';
import { createAnalyticsReader, dayLabel, shanghaiDay } from './analytics-query.js';

export async function authorizations(pool, id, today, days) {
  const start = today - days + 1;
  const { rows } = await pool.query(`
    SELECT greatest((first_authorized_at AT TIME ZONE 'Asia/Shanghai')::date - DATE '1970-01-01',
      $2::int) AS day, count(*)::int AS total, count(*) FILTER (WHERE revoked_at IS NULL)::int AS current
    FROM user_app_authorizations WHERE app_id=$1 GROUP BY 1`, [id, start - 1]);
  const counts = new Map(rows.map(row => [row.day, row.total]));
  return {
    total: rows.reduce((sum, row) => sum + row.total, 0),
    current: rows.reduce((sum, row) => sum + row.current, 0),
    daily: Array.from({ length: days }, (_, i) => ({ date: dayLabel(start + i), count: counts.get(start + i) ?? 0 })),
  };
}

function ranking(rows, key) {
  const counts = new Map();
  for (const row of rows) if (row[key]) counts.set(row[key], (counts.get(row[key]) ?? 0) + 1);
  return [...counts].map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, 10);
}

export function runtimeSnapshot(data, id, revision, faults, devices = false) {
  const stats = data?.applications.find(app => app.id === id);
  if (!stats || stats.revision !== revision) return { status: data ? 'syncing' : 'unavailable' };
  const rows = data.instances.filter(row => row.appId === id);
  return {
    status: 'ready', total: stats.total, recent: stats.recent, lastSeen: stats.lastSeen,
    ...(devices && {
      offline: stats.total - stats.recent,
      firmware: ranking(rows.filter(r => r.platform === 'esp32'), 'version'),
      devices: rows.map(({ instance, platform, version, lastSeen, online, fault }) =>
        ({ instance, platform, version, lastSeen, online, ...(faults && { fault }) })),
    }),
    ...(faults && stats.site && { site: stats.site }),
    faults: faults ? stats.faults : null, covered: rows.length,
    platforms: ranking(rows, 'platform'), versions: ranking(rows, 'version'),
    issues: faults ? ranking(rows, 'fault') : [],
  };
}

export function registerApplicationAnalytics(app, pool, { application, auth, summary, owner, fetchImpl }) {
  const read = createAnalyticsReader(owner, fetchImpl);
  app.get('/api/admin/apps/:appId/analytics', auth, async (req, reply) => {
    const info = await application(req, reply);
    if (reply.sent) return;
    const { id, name, enabled, revision } = info;
    const policy = info.policy ?? initialPolicy;
    const { days: range = '30', funnel, view = 'all' } = req.query;
    if (!['web','app','devices','all'].includes(view) || !['7', '30', '90'].includes(range) ||
        (view === 'devices' && funnel !== undefined)) {
      return reply.code(400).send({ error: 'invalid_analytics_filter' });
    }
    const runtime = enabled && policy.runtime;
    if (view === 'devices') {
      return { id, name, enabled, view, runtime: runtime
        ? runtimeSnapshot(await summary(id), id, revision, policy.faults, true) : { status: 'disabled' } };
    }
    const siteEvents = ['page_viewed','home_viewed','pricing_viewed','docs_viewed','download_viewed',
      'console_viewed','workspace_viewed','page_error','visit_under_10s','visit_10_to_60s','visit_over_60s'];
    const events = policy.events.filter(event => view === 'all' || (view === 'web'
      ? !['app_started','app_resumed','app_foreground','app_error','app_updated'].includes(event)
      : !siteEvents.includes(event) && event !== 'app_foreground'));
    // First workspace visibility and launch can share a timestamp. The funnel
    // requires strictly increasing times, so prefer separately confirmed actions.
    const preferred = view === 'app' ? ['app_started','session_created','message_sent','task_started','task_succeeded','workspace_opened']
      : view === 'web' ? ['page_viewed','home_viewed','console_viewed','login_succeeded']
        : ['page_viewed', 'login_succeeded', 'workspace_opened'];
    const steps = funnel === undefined
      ? [...new Set([...preferred.filter(e => events.includes(e)), ...events])].slice(0, 3)
      : typeof funnel === 'string' ? funnel.split(',') : [];
    if (funnel !== undefined && (steps.length < 2 ||
      steps.length > 3 || new Set(steps).size !== steps.length || steps.some(e => !events.includes(e)))) {
      return reply.code(400).send({ error: 'invalid_analytics_filter' });
    }
    const days = Number(range);
    const today = shanghaiDay(Date.now());
    const behavior = enabled && policy.analytics;
    // Independent reads, no transaction or pooled connection held for external I/O.
    const [accounts, data, result] = await Promise.all([
      authorizations(pool, id, today, days),
      runtime || behavior ? summary(id) : null,
      behavior ? read({ id, policy, revision, today, days, steps, view }) : null,
    ]);
    const stats = data?.applications.find(a => a.id === id);
    return {
      id, name, enabled, days, accounts, view,
      runtime: runtime ? runtimeSnapshot(data, id, revision, policy.faults) : { status: 'disabled' },
      behavior: {
        status: !behavior ? 'disabled' : !result ? 'unavailable'
          : result.totals.anonymousEvents || result.totals.mau || result.totals.active || result.gateway.length ? 'ready' : 'empty',
        events, steps, durationEnabled: policy.events.includes('app_foreground'),
        pending: stats?.pending ?? null, lastEventAt: stats?.lastEventAt ?? null, result,
      },
    };
  });
}
