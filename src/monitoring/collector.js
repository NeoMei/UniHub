import Fastify from 'fastify';
import { openStore } from './store.js';
import { validPolicy } from './policy.js';
import {
  bridgeKey, internalAuth, internalOrigin, matches, maxAgeMs, maxGrants, reportRef, sha256, verifier, writeKey,
} from './protocol.js';

const platforms = new Set(['web', 'server', 'windows', 'macos', 'linux', 'ios', 'android', 'esp32']);
const clients = new Set(['webapp', 'windows', 'macos', 'linux', 'ios', 'android']);
const fields = new Set(['installationId', 'platform', 'version', 'fault']);
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function readCollectorConfig(env) {
  const key = bridgeKey(env);
  const token = env.POSTHOG_MONITOR_TOKEN;
  const hashKey = env.POSTHOG_MONITOR_HASH_KEY;
  if (!/^phc_[A-Za-z0-9_-]{16,128}$/.test(token ?? '') || !/^[a-f0-9]{64}$/.test(hashKey ?? '') || key === hashKey) {
    throw new Error('Expected an ingestion token and independent hashing key');
  }
  if (!env.MONITOR_DATABASE?.startsWith('/')) throw new Error('Set an absolute path for MONITOR_DATABASE');
  return {
    key, token, hashKey, path: env.MONITOR_DATABASE,
    hub: internalOrigin(env.MONITOR_HUB_ORIGIN, 'http://127.0.0.1:14000'),
    capture: internalOrigin(env.POSTHOG_INTERNAL_ORIGIN, 'http://127.0.0.1:18441'),
    compatibility: env.MONITOR_LEGACY_AUTH !== 'false',
  };
}

function isReport(body) {
  if (!body || Object.keys(body).some(k => !fields.has(k))) return false;
  const { installationId, platform, version, fault } = body;
  return typeof installationId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(installationId)
    && platforms.has(platform)
    && typeof version === 'string' && /^\d{1,5}(?:\.\d{1,5}){1,3}(?:[-+][a-zA-Z0-9.-]{1,16})?$/.test(version)
    && (fault === null || (typeof fault === 'string' && /^[A-Z][A-Z0-9_]{1,39}$/.test(fault)));
}

function credential(config, source, header, now) {
  if (!header || header.length > 256) return null;
  if (header.startsWith('Bearer um1.')) return reportRef(config.key, header, now);
  if (!config.compatibility) return null;
  if (source === 'device') {
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(header)?.[1];
    return token && verifier(config.key, source, sha256(token));
  }
  const basic = /^Basic ([A-Za-z0-9+/]+=*)$/i.exec(header)?.[1];
  if (!basic) return null;
  const value = Buffer.from(basic, 'base64').toString('utf8');
  const id = value.slice(0, 36).toLowerCase();
  if (!idPattern.test(id) || value[36] !== ':' || value.length <= 37) return null;
  return verifier(config.key, source, sha256(value.slice(37)), id);
}

function parseSnapshot(snapshot, now) {
  const { at, grants } = snapshot;
  if (!Number.isSafeInteger(at) || at > now + 5000 || now - at >= maxAgeMs ||
      !Array.isArray(grants) || grants.length > maxGrants) throw new Error('Invalid monitoring snapshot');
  const apps = new Map();
  const settings = new Map();
  const refs = new Map();
  for (const g of grants) {
    if (!idPattern.test(g.appId) || !/^[\w-]{43}$/.test(g.ref) || refs.has(g.ref)) throw new Error('Invalid grant');
    if (g.source === 'backend' && typeof g.name === 'string') {
      if (!validPolicy(g.policy) || !Number.isSafeInteger(g.revision)) throw new Error('Invalid monitoring settings');
      apps.set(g.appId, g.name);
      settings.set(g.appId, g);
    }
    else if (g.source !== 'device' || !Number.isSafeInteger(g.expires) || !/^[\w-]{43}$/.test(g.subject)) {
      throw new Error('Invalid device grant');
    }
    refs.set(g.ref, g);
  }
  return { apps, settings, refs, at };
}

export function createCollector(config, { fetchImpl = fetch, clock = Date.now } = {}) {
  const app = Fastify({ logger: false, bodyLimit: 4096, requestTimeout: 5000 });
  const store = openStore(config.path, config.hashKey);
  const windows = new Map();
  let current, syncJob, sendJob;
  const fresh = () => current && clock() >= current.at - 5000 && clock() - current.at < maxAgeMs;
  const reader = internalAuth(config.key, 'summary');
  function allowed(key, limit, now) {
    if (!windows.has(key) || windows.get(key).until <= now) {
      if (windows.size >= 20000) {
        for (const [id, w] of windows) if (w.until <= now) windows.delete(id);
        if (windows.size >= 20000) return false;
      }
      windows.set(key, { until: now + 60000, count: 0 });
    }
    return ++windows.get(key).count <= limit;
  }

  async function refresh() {
    const response = await fetchImpl(config.hub + '/internal/monitoring/grants', {
      redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { authorization: internalAuth(config.key, 'grants') },
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Monitoring grant synchronization failed');
    }
    const next = parseSnapshot(await response.json(), clock());
    if (!current || current.at <= next.at) current = next;
  }
  async function send(records, analytics) {
    const dropped = [], batch = [];
    for (const item of records) {
      const { app_id: id, has_fault, recovered } = item.properties;
      const policy = current.settings.get(id)?.policy;
      const name = item.event === '$pageview' ? 'page_viewed' : item.event;
      const enabled = analytics ? policy?.analytics && policy.events.includes(name)
        : policy?.runtime && (policy.faults || !(has_fault || recovered));
      (enabled ? batch : dropped).push(item);
    }
    if (dropped.length) store.acknowledge(dropped, analytics);
    if (!batch.length) return 0;
    const res = await fetchImpl(config.capture + '/batch/', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: config.token, batch }),
    });
    await res.body?.cancel();
    if (!res.ok || res.headers.get('content-type')?.includes('text/html')) throw new Error('Monitoring batch rejected');
    store.acknowledge(batch, analytics);
    return batch.length;
  }
  async function deliver() {
    if (!fresh() || !store.queued()) return 0;
    const results = await Promise.allSettled([send(store.batch(current.apps), false), send(store.events(), true)]);
    const failed = results.find(r => r.status === 'rejected');
    if (failed) throw failed.reason;
    return results[0].value + results[1].value;
  }

  // Group concurrent reports without ever acknowledging uncommitted data.
  // The limit bounds memory and latency even if the local disk is saturated.
  const writes = [];
  let scheduled = false;
  function flush() {
    const items = writes.splice(0, 64);
    const now = clock();
    const valid = [];
    for (const item of items) {
      if (!fresh()) item.resolve(503);
      else if (!current.refs.has(item.grant.ref) || !current.apps.has(item.grant.appId) ||
          item.grant.expires <= now) item.resolve(401);
      else if (item.snapshot !== current && !permitted(item)) item.resolve(403);
      else valid.push(item);
    }
    if (valid.length) {
      try {
        const results = store.recordBatch(valid);
        valid.forEach((item, index) => item.resolve(results[index]));
      } catch {
        for (const item of valid) item.resolve(503);
        console.error('Monitoring transaction failed');
      }
    }
    if (writes.length) setImmediate(flush);
    else scheduled = false;
  }
  function permitted({ grant, analytics, body }) {
    const policy = current.settings.get(grant.appId).policy;
    return analytics ? policy.analytics && body.events.every(e => policy.events.includes(e.name))
      : policy.runtime && (body.fault === null || policy.faults);
  }
  function persist(grant, body, now, analytics = false) {
    if (!permitted({ grant, analytics, body })) return 403;
    if (writes.length >= (analytics ? 128 : 512)) return 429;
    return new Promise(resolve => {
      writes.push({ grant, body, now, resolve, analytics, snapshot: current });
      if (!scheduled) {
        scheduled = true;
        setTimeout(flush, 5);
      }
    });
  }

  const unavailable = reply => reply.header('retry-after', '30').code(503).send({ error: 'monitoring_unavailable' });
  app.addHook('onRequest', async (_req, reply) => { reply.header('cache-control', 'no-store'); });
  app.setErrorHandler((error, req, reply) => {
    if (error.statusCode >= 400 && error.statusCode < 500) return reply.code(error.statusCode).send({ error: 'invalid_request' });
    return unavailable(reply);
  });
  for (const [path, source] of [['apps', 'backend'], ['device', 'device']]) {
    app.post('/api/' + path + '/monitoring/report', async (req, reply) => {
      const now = clock();
      const ref = credential(config, source, req.headers.authorization, now);
      if (!ref) return reply.code(401).send();
      if (!fresh()) return unavailable(reply);
      const grant = current.refs.get(ref);
      if (!grant || grant.source !== source || !current.apps.has(grant.appId) ||
          (source === 'device' && grant.expires <= now)) return reply.code(401).send();
      if (!isReport(req.body)) return reply.code(400).send({ error: 'invalid_report' });
      if (source === 'device' && ['server', 'esp32'].includes(req.body.platform)) return reply.code(403).send();
      if ((grant.subject && !allowed(grant.subject, 12, now)) || !allowed(grant.appId, 2000, now)) {
        return reply.header('retry-after', '60').code(429).send();
      }
      const status = await persist(grant, req.body, now);
      if (status === 503) return unavailable(reply);
      if (status === 429) reply.header('retry-after', '60');
      return reply.code(status).send();
    });
  }
  // Public ingestion has no account cookies, application secrets or device permissions.
  const cors = async (_req, reply) => {
    reply.headers({ 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST',
      'access-control-allow-headers': 'Content-Type', 'access-control-expose-headers': 'Retry-After' });
  };
  const path = '/api/monitoring/events';
  app.options(path, { onRequest: cors }, async (_, reply) =>
    reply.header('access-control-max-age', '600').code(204).send());
  app.post(path, { onRequest: cors }, async (req, reply) => {
    const now = clock();
    const { appId, key, anonymousId, platform, version, events } = req.body ?? {};
    if (typeof appId !== 'string' || !idPattern.test(appId) ||
        !matches(key, writeKey(config.key, appId))) return reply.code(401).send();
    if (!fresh()) return unavailable(reply);
    const grant = current.settings.get(appId);
    if (!grant?.policy.analytics) return reply.code(403).send();
    if (!allowed('event:' + appId, 600, now)) return reply.header('retry-after','60').code(429).send();
    if (req.body.policy === true && Object.keys(req.body).length === 3) {
      return { replay: grant.policy.replay };
    }
    if (Object.keys(req.body).length !== 6 ||
        !isReport({ installationId: anonymousId, platform: platform === 'webapp' ? 'web' : platform, version, fault: null }) ||
        !Array.isArray(events) || !events.length || events.length > 20 ||
        !events.every(e => e && (e.name === 'app_foreground'
          ? clients.has(platform) && Object.keys(e).length === 4 && Number.isSafeInteger(e.seconds) && e.seconds >= 1 && e.seconds <= 86400
          : Object.keys(e).length === 3) && typeof e.id === 'string'
          && idPattern.test(e.id) && typeof e.name === 'string' && Number.isSafeInteger(e.at)
          && Math.abs(now - e.at) < 86400000)) return reply.code(400).send();
    const status = await persist(grant, { anonymousId, platform, version, events }, now, true);
    if (status === 503) return unavailable(reply);
    if (status === 429) reply.header('retry-after','60');
    return reply.code(status).send();
  });
  app.get('/internal/summary', async (req, reply) => {
    if (!matches(req.headers.authorization, reader)) return reply.code(404).send();
    if (!fresh()) return unavailable(reply);
    const { appId } = req.query;
    if (appId !== undefined && (typeof appId !== 'string' || !idPattern.test(appId))) return reply.code(400).send();
    const selected = appId ? new Map([...current.apps].filter(([id]) => id === appId)) : current.apps;
    const data = store.summary(selected, clock());
    for (const app of data.applications) {
      const { revision, policy } = current.settings.get(app.id);
      app.revision = revision;
      // Failed checks are withheld when fault collection is off.
      if (!policy.runtime || !policy.faults) delete app.site;
    }
    return data;
  });
  app.get('/ready', async (_req, reply) => fresh() ? reply.code(204).send() : unavailable(reply));
  app.addHook('onClose', async () => {
    await Promise.allSettled([syncJob, sendJob]);
    store.close();
  });
  return {
    app,
    refresh: () => syncJob ??= refresh().finally(() => { syncJob = null; }),
    deliver: () => sendJob ??= deliver().finally(() => { sendJob = null; }),
    prune: () => store.prune(clock()),
  };
}
