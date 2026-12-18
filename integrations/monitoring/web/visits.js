// Bundled with the audited SDK and one site's public configuration at deploy time.
export function installVisits({ appId, writeKey, hosts, sameOrigin }) {
  if (!hosts.includes(location.host) || !countsAllowed(appId)) return;
  const marker = Symbol.for('unihub.visits.' + appId);
  if (window[marker] || document.getElementById('unihub-usage-choice')) return;
  window[marker] = true;
  const preference = 'unihub-visits:v1:' + appId;
  let monitor, route, started, elapsed = 0, failed = false;
  const path = () => location.pathname + (location.hash.startsWith('#/') ? location.hash.split('?')[0] : '');
  function pause() {
    if (started !== undefined) elapsed += performance.now() - started;
    started = undefined;
  }
  function finish() {
    pause();
    if (monitor && route !== undefined) {
      monitor.track(elapsed < 10000 ? 'visit_under_10s' : elapsed < 60000 ? 'visit_10_to_60s' : 'visit_over_60s');
    }
    route = undefined;
    elapsed = 0;
  }
  function visit() {
    if (!monitor || document.visibilityState !== 'visible') return;
    const next = path();
    if (next !== route) {
      finish();
      route = next;
      failed = false;
      monitor.track('page_viewed');
      const effective = next.includes('#/') ? next.slice(next.indexOf('#/') + 1) : next;
      const category = effective.replace(/^\/en\//, '/').split('/')[1];
      if (!category) monitor.track('home_viewed');
      else if (['docs', 'pricing', 'download', 'console', 'workspace'].includes(category)) {
        monitor.track(category + '_viewed');
      }
    }
    started ??= performance.now();
  }
  function refresh() {
    if (!countsAllowed(appId)) {
      monitor?.stop();
      monitor = undefined;
      finish();
    } else if (!monitor) {
      monitor = init({ mode: 'counts', appId, writeKey, platform: 'web',
        origin: sameOrigin ? location.origin : undefined });
      visit();
    }
  }
  // Finish first so the SDK's pagehide flush can include the final duration.
  window.addEventListener('pagehide', finish);
  refresh();
  window.addEventListener('storage', e => {
    if (e.key === preference || e.key === null) refresh();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') pause();
    else { refresh(); visit(); }
  });
  window.addEventListener('pageshow', () => { refresh(); visit(); });
  function error() {
    if (monitor && !failed && route !== undefined) {
      failed = true;
      monitor.track('page_error');
    }
  }
  window.addEventListener('error', error);
  window.addEventListener('unhandledrejection', error);
  // Navigation API handles pushState and replaceState without modifying the router.
  if (window.navigation) window.navigation.addEventListener('currententrychange', visit);
  else {
    for (const name of ['pushState', 'replaceState']) {
      const original = history[name];
      history[name] = function (...args) {
        const result = original.apply(this, args);
        queueMicrotask(visit);
        return result;
      };
    }
  }
  window.addEventListener('popstate', visit);
  window.addEventListener('hashchange', visit);
}
