import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes, randomUUID } from 'node:crypto';
import { createCollector } from '../src/monitoring/collector.js';
import { internalAuth, writeKey } from '../src/monitoring/protocol.js';
import { initialPolicy } from '../src/monitoring/policy.js';
import { UniHubMonitor } from '../src/monitoring/sdk.js';

test('public SDK cannot claim device status, leak arbitrary properties or write across applications', { timeout: 10000 }, async t => {
  const key = randomBytes(32).toString('hex');
  const appId = randomUUID();
  const other = randomUUID();
  const policy = { ...initialPolicy, analytics: true, replay: true };
  const capture = [];
  let fail = true;
  const c = createCollector({ key, hashKey: randomBytes(32).toString('hex'), path: ':memory:',
    hub: 'https://hub.invalid', capture: 'https://analytics.invalid', token: 'private-project' }, {
    fetchImpl: async (url, options) => {
      if (url.endsWith('/grants')) return Response.json({ at: Date.now(), grants: [appId, other].map(id => ({
        source: 'backend', appId: id, ref: randomBytes(32).toString('base64url'), name: 'app', policy, revision: 1,
      })) });
      capture.push(JSON.parse(options.body).batch);
      return Response.json({}, { status: fail ? 503 : 200 });
    },
  });
  t.after(() => c.app.close());
  await c.refresh();
  const origin = await c.app.listen({ host: '127.0.0.1', port: 0 });
  const preflight = await c.app.inject({ method: 'OPTIONS', url: '/api/monitoring/events' });
  assert.equal(preflight.statusCode, 204);
  assert.equal(preflight.headers['access-control-max-age'], '600');
  const summary = async () => (await c.app.inject({ url: '/internal/summary',
    headers: { authorization: internalAuth(key, 'summary') } })).json();
  const anonymousId = randomUUID();
  const event = { id: randomUUID(), at: Date.now(), name: 'page_viewed' };
  const payload = { appId, key: writeKey(key, appId), platform: 'web', version: '1.0', anonymousId, events: [event] };
  const send = async changes => (await c.app.inject({ method: 'POST', url: '/api/monitoring/events',
    payload: { ...payload, ...changes } })).statusCode;
  assert.equal(await send({ appId: other }), 401);
  assert.equal(await send({ events: [{ ...event, name: 'instance_status' }] }), 403);
  assert.equal(await send({ events: [{ ...event, name: 'untested_event' }] }), 403);
  assert.equal(await send({ events: [{ ...event, text: 'private' }] }), 400);
  assert.equal(await send({ installationId: anonymousId }), 400);
  assert.equal(await send({ events: Array(21).fill(event) }), 400);
  assert.equal(await send(), 204);
  assert.equal(await send(), 204);
  assert.equal((await summary()).pending, 1);
  const opts = { appId, writeKey: payload.key, version: payload.version, platform: 'web', origin, installationId: anonymousId };
  const off = UniHubMonitor.init(opts);
  assert.equal(off.track('app_started'), false);
  const monitor = UniHubMonitor.init({ ...opts, consent: true });
  t.after(() => monitor.stop());
  assert.equal(monitor.status(), false);
  assert.equal(monitor.track('instance_status'), false);
  assert.equal(monitor.track('message_sent'), true);
  assert.ok(await monitor.flush());
  const data = await summary();
  assert.equal(data.instances.length, 0);
  assert.equal(data.pending, 2);
  assert.equal(data.applications.find(a => a.id === appId).lastEvent, 'message_sent');
  assert.equal(data.applications.find(a => a.id === other).lastEvent, null);
  await assert.rejects(c.deliver());
  fail = false;
  assert.equal(await c.deliver(), 2);
  assert.deepEqual(capture[0], capture[1]);
  assert.deepEqual(capture[0].map(e => e.event), ['$pageview', 'message_sent']);
  assert.equal(capture[0][0].properties.distinct_id, capture[0][1].properties.distinct_id);
  for (const privateField of [anonymousId, payload.key, event.id]) assert.ok(!JSON.stringify(capture).includes(privateField));
  const recorder = Promise.withResolvers();
  const recordingOptions = { ...opts, consent: true, startRecording: recorder.resolve };
  const normal = UniHubMonitor.init(recordingOptions);
  normal.stop();
  const recording = UniHubMonitor.init({ ...recordingOptions, recordingConsent: true });
  t.after(() => recording.stop());
  const { signal } = await recorder.promise;
  assert.equal(signal.aborted, false);
  recording.stop();
  assert.equal(signal.aborted, true);
  monitor.track('message_sent');
  await monitor.flush();
  policy.analytics = false;
  policy.replay = false;
  await c.refresh();
  assert.equal(await c.deliver(), 0);
  assert.equal((await summary()).pending, 0);
  assert.equal(await send(), 403);
  monitor.stop();
  assert.equal(monitor.track('page_viewed'), false);
});

test('native and server SDK cache grants, retain the latest state and stop on withdrawal', async t => {
  const appId = randomUUID();
  const calls = [];
  const { default: Fastify } = await import('fastify');
  const hub = Fastify();
  t.after(() => hub.close());
  hub.post('/api/:source/monitoring/token', async req => {
    calls.push([req.params.source, req.headers.authorization]);
    return { token: 'report-only', expiresAt: new Date(Date.now() + 3600000).toISOString(), appId };
  });
  hub.post('/api/:source/monitoring/report', async (req, reply) => {
    calls.push([req.headers.authorization, req.body.fault]);
    return reply.code(204).send();
  });
  const origin = await hub.listen({ host: '127.0.0.1', port: 0 });
  const opts = { appId, version: '2.7.1', platform: 'windows', origin, consent: true, installationId: randomUUID() };
  const sdk = UniHubMonitor.init({ ...opts, getDeviceToken: () => 'device' });
  t.after(() => sdk.stop());
  assert.equal(sdk.status('private text'), false);
  sdk.status();
  sdk.status('NETWORK_TIMEOUT');
  assert.ok(await sdk.flush());
  sdk.status('NETWORK_TIMEOUT');
  assert.ok(await sdk.flush());
  sdk.status();
  assert.ok(await sdk.flush());
  sdk.stop();
  assert.equal(sdk.status(), false);
  assert.deepEqual(calls, [['device','Bearer device'], ['Bearer report-only','NETWORK_TIMEOUT'], ['Bearer report-only',null]]);
  const backend = UniHubMonitor.init({ ...opts, platform: 'esp32', getAppSecret: () => 'secret' });
  backend.status();
  assert.ok(await backend.flush());
  backend.stop();
  assert.equal(calls[3][1], 'Basic ' + btoa(appId + ':secret'));
  assert.equal(calls[4][0], 'Bearer report-only');
});

test('only bounded foreground seconds from app clients reach PostHog', async t => {
  const appId = randomUUID();
  const key = randomBytes(32).toString('hex');
  const policy = { ...initialPolicy, analytics: true };
  const sent = [];
  const c = createCollector({ key, hashKey: key, path: ':memory:', hub: 'http://hub.invalid',
    capture: 'http://capture.invalid', token: 'test' }, { fetchImpl: async (path, options) => {
    if (path.endsWith('/grants')) return Response.json({ at: Date.now(), grants: [
      { source: 'backend', appId, ref: randomBytes(32).toString('base64url'), name: 'example', policy, revision: 1 },
    ] });
    sent.push(...JSON.parse(options.body).batch);
    return Response.json({});
  } });
  t.after(() => c.app.close());
  await c.refresh();
  const origin = await c.app.listen({ host: '127.0.0.1', port: 0 });
  const opts = { origin, appId, writeKey: writeKey(key, appId), installationId: randomUUID(),
    consent: true, platform: 'webapp', version: '1.0.0' };
  const item = { id: randomUUID(), at: Date.now(), name: 'app_foreground', seconds: 65 };
  for (const [platform, change] of [['web', {}], ['server', {}], ['esp32', {}], ['ios', { seconds: 0 }],
    ['android', { seconds: 86401 }], ['linux', { seconds: '123' }], ['windows', { text: 'secret' }],
    ['macos', { name: 'message_sent' }]]) {
    const res = await c.app.inject({ method: 'POST', url: '/api/monitoring/events',
      payload: { appId, key: opts.writeKey, platform, anonymousId: opts.installationId,
        version: opts.version, events: [{ ...item, ...change }] } });
    assert.equal(res.statusCode, 400);
  }
  const monitor = UniHubMonitor.init(opts);
  t.after(() => monitor.stop());
  assert.equal(monitor.track('app_foreground'), false);
  assert.equal(monitor.foreground(1.5), false);
  assert.equal(monitor.track('app_started'), true);
  assert.equal(monitor.foreground(65), true);
  assert.equal(await monitor.flush(), true);
  assert.equal(await c.deliver(), 2);
  assert.equal(sent[0].properties.foreground_seconds, undefined);
  assert.equal(sent[1].properties.foreground_seconds, 65);
  assert.equal(sent[1].properties.platform, 'webapp');
});
