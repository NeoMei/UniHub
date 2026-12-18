import assert from 'node:assert/strict';
import test from 'node:test';
import { check, submit } from '../integrations/monitoring/health/health.js';
import { reportRef } from '../src/monitoring/protocol.js';

test('website check never forwards credentials or follows redirects', async () => {
  assert.equal(await check('example.org', async (url, options) => {
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers, undefined);
    return new Response('ok', { headers: { 'content-type': 'text/html; charset=utf-8' } });
  }), null);
  assert.equal(await check('example.org', async () => new Response('json')), 'SITE_NOT_HTML');
  assert.equal(await check('example.org', async () => new Response('', { status: 502 })), 'SITE_HTTP_ERROR');
  assert.equal(await check('example.org', async () => { throw new Error(); }), 'SITE_UNREACHABLE');
});

test('only fresh website results are reported, isolated by application and policy', async () => {
  const key = 'a'.repeat(64);
  const sites = ['a','b','c'].map(appId => ({ host: appId + '.example', appId }));
  const grants = sites.map(({ appId }) => ({ appId, source: 'backend', ref: appId.repeat(43),
    policy: { runtime: appId !== 'c', faults: appId === 'a' } }));
  const results = { at: Date.now(), sites: { 'a.example': 'SITE_HTTP_ERROR', 'b.example': 'SITE_UNREACHABLE', 'c.example': null } };
  const calls = [];
  const request = async (url, init) => {
    if (url.endsWith('/grants')) return Response.json({ grants });
    calls.push([reportRef(key, init.headers.authorization, Date.now()), JSON.parse(init.body)]);
    return new Response(null, { status: 204 });
  };
  await submit(sites, results, key, { a: 'installation-a' }, request);
  assert.deepEqual(calls, [['a'.repeat(43), {
    installationId: 'installation-a', platform: 'web', version: '1.0.0-probe', fault: 'SITE_HTTP_ERROR',
  }]]);
  await assert.rejects(submit(sites, { ...results, at: 0 }, key, {}, request), /Stale/);
  assert.equal(calls.length, 1);
});
