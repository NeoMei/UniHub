import { isUuid } from '../uuid.js';
import { validPolicy } from '../monitoring/policy.js';
import { nativeLogin } from './posthog-portal.js';

const dayMs = 86_400_000;
export const shanghaiDay = time => Math.floor((time + 8 * 3600_000) / dayMs);
export const dayLabel = day => new Date(day * dayMs).toISOString().slice(0, 10);
const eventName = name => name === 'page_viewed' ? '$pageview' : name;
const epoch = day => day * 86400 - 8 * 3600;

export function analyticsQuery({ id, policy, steps, days, today, view = 'all' }) {
  // HogQL literals are constructed only from canonical IDs, bounded integers
  // and policy-validated event identifiers. Never accept a browser expression.
  if (!isUuid(id) || !validPolicy(policy) || !policy.analytics || ![7, 30, 90].includes(days)
    || !['all', 'web', 'app'].includes(view) || !Number.isSafeInteger(today) || steps.length > 3 || new Set(steps).size !== steps.length
    || steps.some(step => !policy.events.includes(step))) throw new Error('Invalid analytics scope');
  const start = today - days + 1;
  const base = `FROM events WHERE properties.app_id = '${id}' AND properties.source = 'public_sdk'
    AND coalesce(properties.environment, '') != 'verification' AND event != 'instance_status'
    AND timestamp < toDateTime(${epoch(today + 1)})`;
  const app = view === 'app';
  const clients = "'windows','macos','linux','android','ios','webapp'";
  const all = app ? `${base} AND properties.platform IN (${clients})`
    : view === 'web' ? `${base} AND properties.platform = 'web'` : base;
  // Count-only batches have no visitor identity. Filter before grouping by
  // distinct_id, including the historical first-visit and funnel windows.
  const counts = "(properties.platform = 'web' AND properties.app_version = '1.1.0-counts')";
  const scope = `${all} AND NOT ${counts}`;
  const allPeriod = `${all} AND timestamp >= toDateTime(${epoch(start)})`;
  const period = `${scope} AND timestamp >= toDateTime(${epoch(start)})`;
  const day = 'intDiv(toUnixTimestamp(timestamp) + 28800, 86400)';
  // An existing installation first seen through a feature or fault is not a new activation.
  const first = app ? `if(event = 'app_started', ${day}, ${today + 1})` : day;
  // Collapse all older activity into one bucket per installation. It must
  // still participate in the window so returning visitors are never new.
  const parts = [
    `SELECT 'daily', '', d, count(), sum(pv), countIf(pv > 0), countIf(d = firstDay),
      countIf(d = firstDay + 1), countIf(d = firstDay + 7), countIf(d = firstDay + 30)
    FROM (SELECT distinct_id, greatest(${day}, ${start - 1}) AS d,
      countIf(event = '$pageview') AS pv, min(min(${first})) OVER (PARTITION BY distinct_id) AS firstDay
      ${scope} GROUP BY distinct_id, d)
    WHERE d >= ${start} GROUP BY d`,
    `SELECT 'total', '', 0, uniqExactIf(distinct_id, ${day} >= ${start}),
      uniqExactIf(distinct_id, ${day} >= ${today - 29}),
      countIf(event = '$pageview' AND ${day} >= ${start}),
      uniqExactIf(distinct_id, event = '$pageview' AND ${day} >= ${start}), 0, 0, 0
    ${scope} AND timestamp >= toDateTime(${epoch(Math.min(today - 29, start))})`,
    app ? `SELECT 'usage', '', ${day} AS d, countIf(event = 'app_started'),
      sum(abs(if(event = 'app_foreground', coalesce(toInt(properties.foreground_seconds), 0), 0))),
      countIf(event = 'app_foreground'), 0, 0, 0, 0
    ${period} GROUP BY d` :
    `SELECT 'counts', '', ${day} AS d, countIf(event = '$pageview'), count(), 0, 0, 0, 0, 0
    ${allPeriod} AND ${counts} GROUP BY d`,
    `SELECT 'event', event, 0, count(), uniqExactIf(distinct_id, NOT ${counts}), 0, 0, 0, 0, 0
    ${allPeriod} AND event IN (${policy.events.map(name => `'${eventName(name)}'`).join(', ')}) GROUP BY event`,
    ...(view === 'web' ? [] : ['platform', 'app_version']).map(key => `SELECT '${key}', label, 0, count(), 0, 0, 0, 0, 0, 0
      FROM (SELECT distinct_id, argMax(properties.${key}, timestamp) AS label ${period} GROUP BY distinct_id)
      GROUP BY label ORDER BY count() DESC, label LIMIT 10`),
  ];
  // Keep gateway operations available without treating a server or firmware as an app user.
  if (app) parts.push(`SELECT 'gateway', event, 0, count(), 0, 0, 0, 0, 0, 0
    ${base} AND properties.platform IN ('server','esp32') AND timestamp >= toDateTime(${epoch(start)})
    AND event IN (${policy.events.map(name => `'${eventName(name)}'`).join(', ')}) GROUP BY event`);
  // abs returns the unsigned millisecond value required by windowFunnel.
  if (steps.length >= 2) parts.push(`SELECT 'funnel', '', 0,
    countIf(level >= 1), countIf(level >= 2), countIf(level >= 3), 0, 0, 0, 0
    FROM (SELECT distinct_id, windowFunnel(${days * dayMs}, 'strict_increase')(
      abs(toUnixTimestamp64Milli(timestamp)), ${steps.map(name => `event = '${eventName(name)}'`).join(', ')}) AS level
      ${period} GROUP BY distinct_id)`);
  return parts.join('\nUNION ALL\n');
}

function decode({ results, hasMore }, { today, days, steps, policy, view }) {
  const start = today - days + 1;
  const daily = Array.from({ length: days }, (_, i) => ({
    date: dayLabel(start + i), active: 0, pv: 0, uv: 0, fresh: 0, returns: [0, 0, 0],
    starts: 0, seconds: 0, intervals: 0,
  }));
  const groups = { event: [], platform: [], app_version: [], gateway: [] };
  let totals, funnel;
  const anonymous = new Map();
  const invalid = () => { throw new Error('Invalid analytics response'); };
  const usage = new Set();
  if (hasMore || !Array.isArray(results) || results.length > days * 2 + 102) invalid();
  for (const row of results) {
    if (!Array.isArray(row) || row.length !== 10 || !row.slice(2).every(n => Number.isSafeInteger(n) && n >= 0)) invalid();
    const [kind, label, day, a, b, c, d, ...returns] = row;
    if (kind === 'total') totals = { active: a, mau: b, pv: c, uv: d };
    else if (kind === 'daily' && daily[day - start]) {
      Object.assign(daily[day - start], { active: a, pv: b, uv: c, fresh: d, returns });
    } else if (kind === 'usage' && view === 'app' && daily[day - start] && !usage.has(day)) {
      usage.add(day);
      Object.assign(daily[day - start], { starts: a, seconds: b, intervals: c });
    } else if (kind === 'counts' && view !== 'app' && daily[day - start] && !anonymous.has(day) && b >= a) {
      anonymous.set(day, { pv: a, events: b });
    } else if (kind === 'funnel') funnel = steps.map((name, i) => ({ name, count: row[3 + i] }));
    else if (kind === 'event' || (kind === 'gateway' && view === 'app')) {
      const name = policy.events.find(e => eventName(e) === label);
      if (!name) invalid();
      groups[kind].push({ name, count: a, visitors: b });
    } else if (kind === 'platform' || kind === 'app_version') {
      groups[kind].push({ name: typeof label === 'string' && /^[\w.+-]{1,48}$/.test(label) ? label : '未知', count: a });
    } else invalid();
  }
  if (!totals || (steps.length >= 2 && !funnel)) invalid();
  if (view === 'app') {
    if (daily.some((r, i) => r.active && !usage.has(start + i))) invalid();
    for (const key of ['starts', 'seconds', 'intervals', 'fresh']) {
      totals[key] = daily.reduce((sum, row) => sum + row[key], 0);
    }
  }
  totals.anonymousPv = 0;
  totals.anonymousEvents = 0;
  for (const [day, { pv, events }] of anonymous) {
    daily[day - start].pv += pv;
    totals.pv += pv;
    totals.anonymousPv += pv;
    totals.anonymousEvents += events;
  }
  // Only include first visits and exact N-day returns inside the selected
  // interval. Today's partial return day is not eligible for either side.
  const retention = [1, 7, 30].map((offset, i) => {
    let eligible = 0, retained = 0;
    for (let j = 0; j + offset < days - 1; j++) {
      eligible += daily[j].fresh;
      retained += daily[j + offset].returns[i];
    }
    return { offset, eligible, retained };
  });
  return { totals, daily, funnel, retention, ...groups,
    countsOnly: (view === 'web' || totals.anonymousEvents > 0) && totals.active === 0 };
}

export function createAnalyticsReader(owner, fetchImpl = fetch) {
  const cache = new Map();
  const running = new Map();
  let session, signingIn;
  async function read(scope) {
    const query = analyticsQuery(scope);
    if (!session || session.expires <= Date.now()) {
      signingIn ??= nativeLogin(owner, fetchImpl, 4000).finally(() => { signingIn = null; });
      const login = await signingIn;
      const pairs = login?.cookies.map(cookie => cookie.split(';')[0]);
      const csrf = pairs?.find(pair => pair.startsWith('posthog_csrftoken='))?.split('=')[1];
      if (!csrf) throw new Error('Analytics session unavailable');
      session = { csrf, cookie: pairs.join('; '), expires: Date.now() + 900_000 };
    }
    const current = session;
    const response = await fetchImpl(owner.service + '/api/projects/1/query/', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https',
        Origin: 'https://analytics.quukk.com', Referer: 'https://analytics.quukk.com/',
        Cookie: current.cookie, 'X-CSRFToken': current.csrf },
      body: JSON.stringify({ query: { kind: 'HogQLQuery', query }, refresh: 'force_blocking' }),
    });
    if (!response.ok) {
      if ([401, 403].includes(response.status) && session === current) session = null;
      await response.body?.cancel();
      throw new Error('Analytics unavailable');
    }
    return { ...decode(await response.json(), scope), asOf: new Date().toISOString() };
  }
  return scope => {
    const key = JSON.stringify([scope.id, scope.revision, scope.today, scope.days, scope.view, scope.steps]);
    if (cache.get(key)?.expires > Date.now()) return cache.get(key).value;
    if (running.has(key)) return running.get(key);
    if (running.size >= 4) return null;
    const job = read(scope).catch(() => null).then(value => {
      if (cache.size >= 64) cache.delete(cache.keys().next().value);
      cache.set(key, { value, expires: Date.now() + (value ? 60_000 : 5000) });
      running.delete(key);
      return value;
    });
    running.set(key, job);
    return job;
  };
}
