import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import fastify from 'fastify';
import secureSession from '@fastify/secure-session';
import { readPostHogConfig, registerPostHogPortal } from '../src/integrations/posthog-portal.js';
import { portalDestination } from '../src/integrations/admin-portals.js';

const env = {
  POSTHOG_OWNER_USER_ID: randomUUID(), POSTHOG_OWNER_EMAIL: 'admin@example.org',
  POSTHOG_SERVICE_PASSWORD: randomBytes(36).toString('base64url'),
};
const config = readPostHogConfig(env);
const owner = { id: randomUUID(), userId: config.userId, email: config.email, operator: true };
const host = 'analytics.quukk.com';
const origin = new URL('https://hub.example.org');

async function setup(t, options = {}) {
  const app = fastify();
  t.after(() => app.close());
  app.register(secureSession, { key: randomBytes(32), cookieName: 'unihub_session' });
  const state = { session: owner, calls: [] };
  registerPostHogPortal(app, {
    origin, config, isPlatformOperator: user => user.operator,
    readUserSession: async () => state.session,
    byId: async id => state.session?.id === id ? state.session : null,
    fetchImpl: async (url, opts) => {
      state.calls.push({ url, opts });
      const headers = new Headers();
      headers.append('set-cookie', 'sessionid=native-session; HttpOnly; Path=/; SameSite=Lax');
      headers.append('set-cookie', 'posthog_csrftoken=csrf; Path=/; Secure');
      headers.append('set-cookie', 'other=ignore; Path=/');
      return new Response('{}', { headers });
    }, ...options,
  });
  const request = (url, cookies = {}, headers = { host }) => app.inject({ url, headers, cookies });
  async function start() {
    const res = await request('/internal/posthog/start');
    assert.equal(res.statusCode, 303);
    assert.equal(new URL(res.headers.location).origin, origin.origin);
    const [cookie] = res.cookies;
    assert.ok(cookie.httpOnly && cookie.secure && cookie.path === '/' && !cookie.domain);
    const redirect = await request(new URL(res.headers.location).pathname + new URL(res.headers.location).search);
    assert.equal(redirect.statusCode, 303);
    const target = new URL(redirect.headers.location);
    assert.equal(target.origin, 'https://' + host);
    assert.equal(target.pathname, '/_unihub/finish');
    return { path: '/internal/posthog/finish' + target.search, proof: { [cookie.name]: cookie.value } };
  }
  return { state, request, start };
}

test('configuration is optional but cannot be partially configured', async t => {
  assert.equal(readPostHogConfig({}), null);
  assert.throws(() => readPostHogConfig({ ...env, POSTHOG_SERVICE_PASSWORD: 'short' }));
  assert.throws(() => readPostHogConfig({ ...env, POSTHOG_OWNER_USER_ID: '' }));
  const { request } = await setup(t, { config: null });
  assert.equal((await request('/posthog')).statusCode, 404);
  assert.equal(portalDestination('posthog'), '/posthog');
  assert.equal(portalDestination('posthog?redirect=bad'), '/');
});

test('only the pinned operator can initiate login and only the local host can exchange codes', async t => {
  const { request, state } = await setup(t);
  assert.equal((await request('/internal/posthog/start', {}, { host: origin.host })).statusCode, 404);
  assert.equal((await request('/posthog')).headers.location, 'https://' + host + '/_unihub/start');
  assert.equal((await request('/posthog?challenge=bad')).statusCode, 400);
  for (const override of [{ operator: false }, { userId: randomUUID() }, { email: 'other@example.org' }]) {
    state.session = { ...owner, ...override };
    assert.equal((await request('/posthog')).statusCode, 403);
  }
  state.session = null;
  assert.equal((await request('/posthog')).headers.location, '/login?portal=posthog');
  assert.equal(state.calls.length, 0);
});

test('one-use handoff requires browser proof, filters cookies and follows UniHub session revocation', async t => {
  const { request, state, start } = await setup(t);
  const { path, proof } = await start();
  assert.equal((await request(path)).statusCode, 403);
  assert.equal((await request(path, (await start()).proof)).statusCode, 403);
  const result = await request(path, proof);
  assert.equal(result.statusCode, 303);
  assert.equal(result.headers.location, '/');
  assert.equal((await request(path, proof)).statusCode, 403);
  assert.equal(state.calls.length, 1);
  const [{ url, opts }] = state.calls;
  assert.equal(url, 'http://127.0.0.1:18441/api/login/');
  assert.equal(opts.redirect, 'error');
  assert.deepEqual(JSON.parse(opts.body), { email: owner.email, password: config.password });
  assert.ok(!JSON.stringify(result.headers).includes(config.password));
  assert.deepEqual(result.cookies.map(c => c.name).sort(), ['__Host-posthog-proof', 'posthog_csrftoken', 'sessionid']);
  assert.ok(result.cookies.every(c => c.secure));
  assert.ok(result.cookies.find(c => c.name === 'sessionid').httpOnly);
  const check = async sessionid => (await request('/internal/posthog/check', { sessionid })).statusCode;
  assert.equal(await check('unknown'), 401);
  assert.equal(await check('native-session'), 204);
  state.session = { ...owner, operator: false };
  assert.equal(await check('native-session'), 401);
  state.session = null;
  assert.equal(await check('native-session'), 401);
});

test('revoke before callback or fail native login without issuing cookies', async t => {
  const { request, state, start } = await setup(t, { fetchImpl: async () => new Response('private', { status: 401 }) });
  const first = await start();
  state.session = null;
  assert.equal((await request(first.path, first.proof)).statusCode, 403);
  state.session = owner;
  const next = await start();
  const denied = await request(next.path, next.proof);
  assert.equal(denied.statusCode, 502);
  assert.deepEqual(denied.json(), { error: 'posthog_login_failed' });
  assert.ok(!denied.cookies.some(c => c.name === 'sessionid'));
});

test('a response without a host-only HttpOnly session cannot grant console access', async t => {
  for (const cookie of ['sessionid=unsafe; Domain=quukk.com; HttpOnly', 'sessionid=unsafe', 'other=value']) {
    const { request, start } = await setup(t, {
      fetchImpl: async () => new Response('{}', { headers: { 'set-cookie': cookie } }),
    });
    const { path, proof } = await start();
    assert.equal((await request(path, proof)).statusCode, 502);
    assert.equal((await request('/internal/posthog/check', { sessionid: 'unsafe' })).statusCode, 401);
  }
});
