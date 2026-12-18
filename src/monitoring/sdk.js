// UniHub Monitor v1. Plain ES module for browsers and Node.js 24+. No automatic
// clicks, URLs, device fingerprints, log messages, cookies or background heartbeats.
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const eventName = /^[a-z][a-z0-9_]{1,47}$/;
const randomId = () => globalThis.crypto.randomUUID();
const inactive = Object.freeze({ track: () => false, status: () => false, flush: async () => false, stop() {} });
// Counts are scoped to a batch. Never resolve a persistent installation, a
// credential or a recorder for this mode, even if the caller supplied one.
const counterEvents = new Set(['page_viewed', 'home_viewed', 'docs_viewed', 'pricing_viewed',
  'download_viewed', 'console_viewed', 'workspace_viewed', 'page_error',
  'visit_under_10s', 'visit_10_to_60s', 'visit_over_60s']);

function countsAllowed(appId) {
  if (typeof window === 'undefined' || window !== window.top || location.protocol !== 'https:' ||
      navigator.globalPrivacyControl || navigator.doNotTrack === '1') return false;
  try { return localStorage.getItem('unihub-visits:v1:' + appId) !== 'off'; }
  catch { return false; }
}

function installId(appId, supplied) {
  if (supplied !== undefined) {
    if (!uuid.test(supplied)) throw new TypeError('Expected a persistent UUID v4');
    return supplied;
  }
  const storageKey = 'unihub-monitor:v1:' + appId;
  try {
    const previous = globalThis.localStorage?.getItem(storageKey);
    if (uuid.test(previous)) return previous;
    const generated = randomId();
    globalThis.localStorage?.setItem(storageKey, generated);
    return generated;
  } catch { return randomId(); }
}

export function init(options = {}) {
  const counts = options.mode === 'counts';
  const { appId, platform, writeKey, getAppSecret, getDeviceToken } = options;
  if (counts) {
    if (options.consent === false || platform !== 'web' || !writeKey || getAppSecret || getDeviceToken ||
        options.installationId || options.recordingConsent || options.startRecording || !countsAllowed(appId)) return inactive;
  } else if (options.consent !== true) return inactive;
  const version = counts ? '1.1.0-counts' : options.version;
  const origin = new URL(options.origin ?? 'https://unihub.quukk.com');
  if (origin.username || origin.password || origin.href !== origin.origin + '/' ||
      !(origin.protocol === 'https:' || (origin.protocol === 'http:' && origin.hostname === '127.0.0.1'))) {
    throw new TypeError('Expected a secure UniHub origin');
  }
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(appId) ||
      !['web','macos','windows','linux','server','esp32','android','ios'].includes(platform) ||
      typeof version !== 'string' || !/^\d{1,5}(?:\.\d{1,5}){1,3}(?:[-+][a-zA-Z0-9.-]{1,16})?$/.test(version)) {
    throw new TypeError('Expected appId, platform and version');
  }
  if (getAppSecret && getDeviceToken) throw new TypeError('Choose one credential source');
  const source = getAppSecret ? 'apps' : getDeviceToken ? 'device' : null;
  if (source && (typeof window !== 'undefined' || !options.installationId)) {
    throw new TypeError('Send status from a trusted process with a persistent installationId');
  }
  const installationId = counts ? undefined : installId(appId, options.installationId);
  const abort = new AbortController();
  let grant, stopped = false;
  const eventsPath = '/api/monitoring/events';
  const api = '/api/' + source + '/monitoring/';
  const post = (path, data, authorization) => fetch(origin.origin + path, {
    method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
    signal: AbortSignal.any([abort.signal, AbortSignal.timeout(6000)]),
    headers: { ...(data && { 'Content-Type': 'application/json' }), ...(authorization && { authorization }) },
    body: data ? JSON.stringify(data) : undefined, keepalive: true,
  });

  async function report(body) {
    if (!grant || grant.renew <= Date.now()) {
      const value = await (getAppSecret ?? getDeviceToken)();
      if (stopped || !value) return { status: 403 };
      const auth = getAppSecret ? 'Basic ' + btoa(appId + ':' + value) : 'Bearer ' + value;
      const response = await post(api + 'token', undefined, auth);
      if (!response.ok) return response;
      const issued = await response.json();
      if (issued.appId !== appId || !issued.token || !(Date.parse(issued.expiresAt) > Date.now())) return { status: 403 };
      grant = { token: issued.token, renew: Date.parse(issued.expiresAt) - 15000 - Math.random() * 30000 };
    }
    const result = await post(api + 'report', body, 'Bearer ' + grant.token);
    if (result.status === 401) grant = null;
    return result;
  }

  // Separate retries so a rejected event cannot block fault recovery. Keep only
  // the latest status and bounded event batches. Retries reuse event UUIDs.
  function channel(send, limit) {
    const queue = [];
    let timer, job, next = 0, retries = 0;
    function schedule(delay) {
      if (!timer && !job && !stopped) timer = setTimeout(flush, delay);
    }
    async function drain() {
      while (queue.length && !stopped) {
        if (Date.now() < next) return false;
        const batch = queue.slice(0, limit);
        let result;
        try { result = await send(batch); } catch { result = { status: 503 }; }
        if (stopped) return false;
        const { status } = result;
        if (status === 429 || status === 401 || status >= 500) {
          if (retries < (status === 401 ? 1 : 5)) {
            const hint = Number(result.headers?.get('retry-after')) || (status === 401 ? 31 : 0);
            next = Date.now() + Math.max(2 ** retries, hint) * 1000 + Math.random() * 1000;
            retries++;
            return false;
          }
        }
        if (queue[0] === batch[0]) queue.splice(0, batch.length);
        retries = 0;
        if (status !== 204) return false;
      }
      return !stopped;
    }
    function flush() {
      clearTimeout(timer);
      timer = undefined;
      if (!job) job = drain().finally(() => {
        job = null;
        if (queue.length) schedule(Math.max(100, next - Date.now()));
      });
      return job;
    }
    return {
      add(item) {
        if (stopped || queue.length >= 100) return false;
        if (limit === 1) queue.length = 0;
        queue.push(item);
        schedule(limit === 1 ? 0 : 1200);
        return true;
      },
      flush,
      clear() { clearTimeout(timer); queue.length = 0; },
    };
  }
  const activity = channel(events => {
    if (counts && !countsAllowed(appId)) return { status: 403 };
    // First event UUID is stable on retry but never reused for a new batch.
    return post(eventsPath, {
      appId, key: writeKey, anonymousId: counts ? events[0].id : installationId, platform, version, events,
    });
  }, 20);
  const state = channel(([body]) => report(body), 1);
  function onHidden() {
    if (document.visibilityState === 'hidden') void activity.flush();
  }
  if (writeKey && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onHidden, { signal: abort.signal });
  }

  // Recording requires a separately installed recorder, separate consent and a
  // short-lived app permission. The host owns masking and the recorder's storage.
  let finishRecording, leaseTimer, renewTimer;
  function endRecording() {
    clearTimeout(leaseTimer);
    try { finishRecording?.(); } catch { /* Do not break the host application. */ }
    finishRecording = null;
  }
  async function renewRecording() {
    try {
      const response = await post(eventsPath, { appId, key: writeKey, policy: true });
      if (!response.ok || (await response.json()).replay !== true || stopped) return endRecording();
      if (!finishRecording) {
        const recorder = new AbortController();
        finishRecording = () => recorder.abort();
        Promise.resolve(options.startRecording({ signal: recorder.signal })).catch(() => recorder.abort());
      }
      clearTimeout(leaseTimer);
      leaseTimer = setTimeout(endRecording, 60000);
      renewTimer = setTimeout(renewRecording, 45000);
    } catch { endRecording(); }
  }
  if (writeKey && options.recordingConsent === true && typeof options.startRecording === 'function') void renewRecording();

  return {
    track(name) {
      if (counts && (!counterEvents.has(name) || !countsAllowed(appId))) return false;
      if (!writeKey || typeof name !== 'string' || !eventName.test(name) || name === 'instance_status') return false;
      return activity.add({ name, at: Date.now(), id: randomId() });
    },
    status(fault = null) {
      if (!source || (fault !== null && (typeof fault !== 'string' || !/^[A-Z][A-Z0-9_]{1,39}$/.test(fault)))) return false;
      return state.add({ installationId, platform, version, fault });
    },
    async flush() { return (await Promise.all([state.flush(), activity.flush()])).every(Boolean); },
    stop() {
      stopped = true;
      abort.abort();
      grant = undefined;
      state.clear();
      activity.clear();
      clearTimeout(renewTimer);
      endRecording();
    },
  };
}

export const UniHubMonitor = Object.freeze({ init });
