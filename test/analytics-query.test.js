import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { analyticsQuery, createAnalyticsReader, shanghaiDay } from '../src/integrations/analytics-query.js';
import { runtimeSnapshot } from '../src/integrations/application-analytics.js';
import { initialPolicy } from '../src/monitoring/policy.js';

const owner = { service: 'http://127.0.0.1:18441', email: 'owner@example.test', password: 'private' };
const scope = { id: randomUUID(), policy: { ...initialPolicy, analytics: true }, days: 7, today: 20805, revision: 1,
  steps: ['page_viewed', 'login_succeeded'] };

function login() {
  const headers = new Headers();
  headers.append('Set-Cookie', 'sessionid=private; HttpOnly; Secure');
  headers.append('Set-Cookie', 'posthog_csrftoken=token; Secure');
  return new Response(null, { headers });
}

test('HogQL restricts all aggregates to this app and validated SDK events', () => {
  const query = analyticsQuery(scope);
  assert.equal(shanghaiDay(Date.parse('2026-12-17T15:59:59Z')), scope.today - 1);
  assert.equal(shanghaiDay(Date.parse('2026-12-17T16:00:00Z')), scope.today);
  for (const part of query.split('UNION ALL')) {
    assert.ok(part.includes("properties.app_id = '" + scope.id + "'"));
    assert.match(part, /source = 'public_sdk'/);
    assert.match(part, /!= 'verification'/);
    assert.match(part, /event != 'instance_status'/);
  }
  assert.match(query, /strict_increase/);
  assert.ok(query.includes("SELECT 'counts'"));
  assert.ok(query.split('UNION ALL').filter(p => !p.includes("SELECT 'counts'")).every(
    p => p.includes("NOT (properties.platform = 'web' AND properties.app_version = '1.1.0-counts')")));
  assert.match(query, /event = '\$pageview'/);
  for (const invalid of [{ id: "' OR 1" }, { steps: ["a'b"] }, { steps: ['constructor'] }, { days: 15 },
    { policy: { ...scope.policy, events: ["a'b"] }, steps: [] }]) {
    assert.throws(() => analyticsQuery({ ...scope, ...invalid }));
  }
});

test('same-scope reads coalesce and retention excludes incomplete cohorts', async () => {
  let sessions = 0, calls = 0;
  const read = createAnalyticsReader(owner, async (url, options) => {
    assert.equal(options.redirect, 'error');
    if (url.endsWith('/api/login/')) { sessions++; return login(); }
    calls++;
    assert.equal(url, owner.service + '/api/projects/1/query/');
    assert.equal(options.headers.Cookie, 'sessionid=private; posthog_csrftoken=token');
    assert.equal(options.headers['X-CSRFToken'], 'token');
    assert.ok(options.signal);
    return Response.json({ results: [
      ['counts', '', 20800, 9, 15, 0, 0, 0, 0, 0],
      ['daily', '', 20800, 2, 2, 2, 1, 0, 0, 0],
      ['daily', '', 20801, 1, 0, 0, 0, 1, 0, 0],
      ['daily', '', 20804, 1, 0, 0, 1, 0, 0, 0],
      ['daily', '', 20805, 1, 1, 1, 0, 0, 0, 0],
      ['event', '$pageview', 0, 3, 2, 0, 0, 0, 0, 0],
      ['total', '', 0, 3, 4, 3, 2, 0, 0, 0],
      ['funnel', '', 0, 2, 1, 0, 0, 0, 0, 0],
    ] });
  });
  const [a, b] = await Promise.all([read(scope), read(scope)]);
  assert.ok(a);
  assert.equal(a, b);
  assert.equal(a, await read(scope));
  assert.equal(calls, 1);
  assert.equal(a.daily.length, 7);
  assert.equal(a.daily[0].active, 0);
  assert.equal(a.totals.mau, 4);
  assert.equal(a.totals.pv, 12);
  assert.equal(a.totals.uv, 2);
  assert.equal(a.totals.anonymousEvents, 15);
  assert.equal(a.daily[1].pv, 11);
  assert.equal(a.daily[1].uv, 2);
  assert.equal(a.countsOnly, false);
  assert.equal(a.event[0].name, 'page_viewed');
  assert.deepEqual(a.funnel.map(r => r.count), [2, 1]);
  assert.deepEqual(a.retention.map(r => [r.eligible, r.retained]), [[1, 1], [0, 0], [0, 0]]);
  assert.doesNotMatch(JSON.stringify(a), /private|token|sessionid/);
  for (const other of [{ id: randomUUID() }, { revision: 2 }, { days: 30 }, { steps: scope.steps.slice().reverse() }]) {
    assert.ok(await read({ ...scope, ...other }));
  }
  assert.equal(calls, 5);
  assert.equal(sessions, 1);
});

test('partial, malformed and failed analytics queries do not look like zero usage', async () => {
  for (const bad of [() => Response.json({ results: [], hasMore: true }), () => Response.json({ results: [] }),
    () => Response.json({ results: [['event', 'secret', 0, 1, 1, 0, 0, 0, 0, 0]] }),
    () => new Response('secret', { status: 403 }), () => { throw new Error('private'); }]) {
    const read = createAnalyticsReader(owner, async url => url.endsWith('/api/login/') ? login() : bad());
    assert.equal(await read(scope), null);
  }
  assert.equal(runtimeSnapshot(null, scope.id, 1, true).status, 'unavailable');
  const data = { applications: [{ id: scope.id, revision: 1, total: 3, recent: 2, faults: 1 }],
    instances: [{ appId: scope.id, platform: 'esp32', fault: 'HIDDEN' }, { appId: randomUUID(), platform: 'web' }] };
  assert.equal(runtimeSnapshot(data, scope.id, 2, true).status, 'syncing');
  const stats = runtimeSnapshot(data, scope.id, 1, false);
  assert.equal(stats.covered, 1);
  assert.equal(stats.total, 3);
  assert.equal(stats.faults, null);
  assert.doesNotMatch(JSON.stringify(stats), /HIDDEN|web/);
});

test('website and app queries isolate installations, first starts, foreground time and cached results', async () => {
  const input = { ...scope, steps: [] };
  const app = analyticsQuery({ ...input, view: 'app' });
  const web = analyticsQuery({ ...input, view: 'web' });
  assert.ok(web.split('UNION ALL').every(part => part.includes("AND properties.platform = 'web'")));
  assert.ok(app.split('UNION ALL').every(part => part.includes("AND properties.platform IN (")));
  assert.match(app, /min\(min\(if\(event = 'app_started'/);
  assert.match(app, /foreground_seconds/);
  assert.doesNotMatch(web, /foreground_seconds/);
  assert.throws(() => analyticsQuery({ ...input, view: 'devices' }));
  let calls = 0;
  const reader = createAnalyticsReader(owner, async (url, options) => {
    if (url.endsWith('/api/login/')) return login();
    calls++;
    const isApp = JSON.parse(options.body).query.query.includes("SELECT 'usage'");
    return Response.json({ results: isApp ? [
      ['daily', '', 20800, 3, 0, 0, 2, 0, 0, 0],
      ['daily', '', 20801, 1, 0, 0, 0, 1, 0, 0],
      ['usage', '', 20800, 4, 250, 2, 0, 0, 0, 0],
      ['usage', '', 20801, 0, 80, 1, 0, 0, 0, 0],
      ['total', '', 0, 3, 5, 0, 0, 0, 0, 0],
    ] : [
      ['total', '', 0, 0, 0, 0, 0, 0, 0, 0],
      ['counts', '', 20800, 65, 75, 0, 0, 0, 0, 0],
    ] });
  });
  const website = await reader({ ...input, view: 'web' });
  const client = await reader({ ...input, view: 'app' });
  assert.equal(calls, 2);
  assert.equal(website.totals.pv, 65);
  assert.equal(website.totals.active, 0);
  assert.equal(client.totals.pv, 0);
  assert.equal(client.totals.fresh, 2);
  assert.equal(client.totals.starts, 4);
  assert.equal(client.totals.seconds, 330);
  assert.equal(client.totals.intervals, 3);
  assert.equal(client.totals.mau, 5);
  assert.deepEqual(client.retention[0], { offset: 1, eligible: 2, retained: 1 });
});
