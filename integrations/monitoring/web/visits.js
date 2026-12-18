// Bundled with the audited SDK and one site's public configuration at deploy time.
export function installVisits({ appId, writeKey, hosts, sameOrigin }) {
  if (window !== top || !hosts.includes(location.host) || location.protocol !== 'https:' ||
      navigator.globalPrivacyControl || navigator.doNotTrack === '1' ||
      document.getElementById('unihub-usage-choice')) return;

  const preference = 'unihub-visits:v1:' + appId;
  const identity = 'unihub-monitor:v1:' + appId;
  let blocked = false;
  const read = () => {
    if (blocked) return 'off';
    try { return localStorage.getItem(preference); } catch { return 'off'; }
  };
  const english = /^\/en(\/|$)/.test(location.pathname) || document.documentElement.lang === 'en';
  const label = (zh, en) => english ? en : zh;
  const host = document.createElement('aside');
  host.id = 'unihub-usage-choice';
  host.setAttribute('aria-label', label('访问统计设置', 'Analytics preferences'));
  const panel = host.attachShadow({ mode: 'open' });
  // Keep the control outside application roots. No stylesheet, remote code or HTML parsing.
  host.style.cssText = 'all:initial;position:fixed;z-index:1000;inset:auto auto max(12px,env(safe-area-inset-bottom)) 12px;max-width:calc(100vw - 24px)';
  const box = document.createElement('div');
  box.style.cssText = 'font:14px/1.55 system-ui,sans-serif;color:#243042;background:#fff;border:1px solid #d6dce4;border-radius:12px;box-shadow:0 4px 20px #1232;max-width:330px';
  panel.append(box);
  function button(text, action) {
    const el = document.createElement('button');
    el.type = 'button';
    el.textContent = text;
    el.style.cssText = 'font:inherit;color:#184963;background:#f0f5f8;border:0;border-radius:9px;cursor:pointer;padding:6px 11px';
    el.addEventListener('click', action);
    box.append(el);
    return el;
  }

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
    const enabled = read() === 'on';
    if (!enabled) {
      monitor?.stop();
      monitor = undefined;
      finish();
      try { localStorage.removeItem(identity); } catch { /* Storage blocked. */ }
    } else if (!monitor) {
      monitor = init({ consent: true, appId, writeKey, platform: 'web', version: '1.0.0-web',
        origin: sameOrigin ? location.origin : undefined });
      visit();
    }
  }
  function choose(value) {
    try {
      localStorage.setItem(preference, value);
      blocked = false;
    } catch {
      blocked = true;
      try { localStorage.removeItem(preference); } catch { /* Stop in this tab regardless. */ }
    }
    refresh();
    render(false);
  }
  function render(expanded) {
    box.replaceChildren();
    if (!expanded) {
      box.style.padding = '0';
      button(label('统计设置', 'Analytics'), () => render(true)).style.fontSize = '12px';
      return;
    }
    box.style.padding = '14px';
    const copy = document.createElement('div');
    copy.style.marginBottom = '10px';
    copy.textContent = label(
      '允许本站通过 UniHub 进行匿名统计吗？使用本地随机标识统计浏览量、页面类别、停留时长区间和出错次数。不发送网址、输入内容或账号，可随时关闭。',
      'Allow anonymous analytics via UniHub? A random local ID measures visits, page categories, time ranges and error counts. No URLs, input or account details. You can turn it off anytime.');
    box.append(copy);
    button(label('不允许', 'Decline'), () => choose('off')).style.marginRight = '8px';
    button(label('允许', 'Allow'), () => choose('on'));
  }
  document.body.append(host);
  render(read() === null);
  refresh();
  window.addEventListener('storage', e => {
    if (e.key === preference || e.key === null) { refresh(); render(false); }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') pause();
    else { refresh(); visit(); }
  });
  window.addEventListener('pageshow', () => { refresh(); render(read() === null); visit(); });
  window.addEventListener('pagehide', () => { finish(); void monitor?.flush(); });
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
