import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import { UniHubMonitor } from '../src/monitoring/sdk.js';

function simulate(t, responses = [], status = false) {
  const appId = randomUUID();
  const requests = [];
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  t.mock.method(Math, 'random', () => 0.5);
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/token')) {
      return Response.json({ token: 'report', appId, expiresAt: new Date(Date.now() + 3600000).toISOString() });
    }
    requests.push({ at: Date.now(), body: JSON.parse(options.body) });
    const response = responses.shift();
    if (response instanceof Error) throw response;
    return response ?? new Response(null, { status: 204 });
  });
  const sdk = UniHubMonitor.init({ appId, consent: true, platform: 'linux', version: '1.0',
    installationId: randomUUID(), writeKey: 'test', getDeviceToken: status ? () => 'device' : undefined });
  t.after(() => sdk.stop());
  const tick = async ms => { t.mock.timers.tick(ms); await setImmediate(); };
  return { sdk, requests, tick };
}

test('small batches share one deadline, then idle indefinitely', async t => {
  const { sdk, requests, tick } = simulate(t);
  for (let i = 0; i < 10; i++) {
    sdk.track('page_viewed');
    await tick(3000);
  }
  assert.equal(requests.length, 0);
  await tick(7500);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.events.length, 10);
  await tick(600000);
  assert.equal(requests.length, 1);
});

test('full queues drain one batch per window even under explicit flush pressure', async t => {
  const { sdk, requests, tick } = simulate(t);
  for (let i = 0; i < 100; i++) assert.ok(sdk.track('page_viewed'));
  assert.equal(sdk.track('page_viewed'), false);
  await tick(14999);
  assert.equal(requests.length, 0);
  for (let i = 1; i <= 5; i++) {
    await tick(i === 1 ? 1 : 15000);
    assert.equal(await sdk.flush(), i === 5);
    assert.equal(requests.length, i);
    assert.equal(requests.at(-1).body.events.length, 20);
  }
  assert.equal(new Set(requests.flatMap(r => r.body.events.map(e => e.id))).size, 100);
});

test('rate limit survives page exit and retries the original batch before later events', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  globalThis.window = new EventTarget();
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else delete globalThis.window;
  });
  const { sdk, requests, tick } = simulate(t, [
    new Response(null, { status: 429, headers: { 'Retry-After': '60' } }),
  ]);
  sdk.track('page_viewed');
  assert.equal(await sdk.flush(), false);
  sdk.track('home_viewed');
  await tick(60000);
  window.dispatchEvent(new Event('pagehide'));
  assert.equal(await sdk.flush(), false);
  assert.equal(requests.length, 1);
  await tick(30000);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0].body, requests[1].body);
  await tick(15000);
  assert.equal(requests.length, 3);
  assert.deepEqual(requests[2].body.events.map(e => e.name), ['home_viewed']);
});

test('offline retries stop after three exponentially spaced attempts', async t => {
  const { sdk, requests, tick } = simulate(t, Array(5).fill(new Error('offline')));
  sdk.track('page_viewed');
  await sdk.flush();
  for (const gap of [22500, 45000, 90000]) {
    const n = requests.length;
    await tick(gap - 1);
    assert.equal(requests.length, n);
    await tick(1);
    assert.equal(requests.length, n + 1);
  }
  await tick(3600000);
  assert.equal(requests.length, 4);
});

test('identical device status is coalesced for five minutes, transitions stay immediate', async t => {
  const { sdk, requests, tick } = simulate(t, [], true);
  const send = async fault => { sdk.status(fault); assert.ok(await sdk.flush()); };
  await send(null);
  await tick(299999);
  await send(null);
  assert.equal(requests.length, 1);
  await tick(1);
  await send(null);
  await send('NETWORK_TIMEOUT');
  await send('NETWORK_TIMEOUT');
  await send(null);
  assert.deepEqual(requests.map(r => r.body.fault), [null, null, 'NETWORK_TIMEOUT', null]);
});
