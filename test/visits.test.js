import test from 'node:test';
import assert from 'node:assert/strict';
import { bundle } from '../integrations/monitoring/web/build.js';
import sites from '../integrations/monitoring/web/sites.json' with { type: 'json' };
import { writeKey } from '../src/monitoring/protocol.js';

const key = '7f'.repeat(32);

test('each static bundle has one host list and one public key only', async () => {
  const hosts = sites.flatMap(s => [s.host, ...(s.aliases ?? [])]);
  assert.equal(new Set(hosts).size, hosts.length);
  assert.equal(new Set(sites.map(s => s.appId)).size, sites.length);
  for (const site of sites) {
    const js = await bundle(site, key);
    assert.ok(!js.includes(key));
    assert.deepEqual(js.match(/uaw_[\w-]+/g), [writeKey(key, site.appId)]);
  }
});

test('automatic counts use no prompt or visitor storage, deduplicate routes and respect opt-out across tabs',
  { skip: process.env.UNIHUB_BROWSER_TEST !== '1' }, async t => {
    const { chromium } = await import('../web/node_modules/playwright/index.mjs');
    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
    t.after(() => browser.close());
    for (const site of [sites[0], sites.find(s => s.sameOrigin)]) {
      const context = await browser.newContext();
      const origin = 'https://' + site.host;
      const js = await bundle(site, key);
      const batches = [];
      await context.route('**/*', async route => {
        const r = route.request();
        if (r.url().endsWith('/usage.js')) return route.fulfill({ contentType: 'text/javascript', body: js });
        if (r.method() === 'POST') {
          batches.push({ url: r.url(), body: r.postDataJSON(), referrer: r.headers().referer });
          return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } });
        }
        return route.fulfill({ contentType: 'text/html', body: '<html lang="zh"><body><script type="module" src="/usage.js"></script></body></html>' });
      });
      const page = await context.newPage();
      await page.clock.install();
      const sent = () => page.waitForResponse(r => r.request().method() === 'POST', { timeout: 3000 });
      await page.goto(origin + '/?personal=secret');
      assert.equal(await page.locator('aside,button').count(), 0);
      await page.evaluate(() => {
        history.pushState(null, '', '/#/docs/secret');
        history.replaceState(null, '', '/#/docs/secret?private=secret');
        window.dispatchEvent(new ErrorEvent('error', { message: 'secret' }));
        window.dispatchEvent(new ErrorEvent('error'));
      });
      await page.clock.fastForward(25000);
      assert.equal(batches.length, 0);
      const first = sent();
      await page.clock.fastForward(21000);
      await first;
      assert.equal(batches.length, 1);
      const [batch] = batches;
      assert.equal(batch.url, (site.sameOrigin ? origin : 'https://unihub.quukk.com') + '/api/monitoring/events');
      assert.equal(batch.referrer, undefined);
      assert.ok(!JSON.stringify(batch).includes('secret'));
      assert.equal(batch.body.appId, site.appId);
      assert.equal(batch.body.version, '1.1.0-counts');
      assert.equal(batch.body.anonymousId, batch.body.events[0].id);
      assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length, document.cookie]), [0, 0, '']);
      assert.deepEqual(batch.body.events.map(e => e.name),
        ['page_viewed', 'home_viewed', 'visit_under_10s', 'page_viewed', 'docs_viewed', 'page_error']);
      await page.clock.fastForward(180000);
      assert.equal(batches.length, 1, 'no idle heartbeat');
      const second = sent();
      await page.evaluate(() => {
        history.pushState(null, '', '/pricing');
        window.dispatchEvent(new PageTransitionEvent('pagehide'));
      });
      await second;
      assert.equal(batches.length, 2);
      assert.deepEqual(batches[1].body.events.map(e => e.name),
        ['visit_over_60s', 'page_viewed', 'pricing_viewed', 'visit_under_10s']);
      assert.notEqual(batches[1].body.anonymousId, batch.body.anonymousId);
      const other = await context.newPage();
      await other.goto(origin);
      await page.evaluate(id => localStorage.setItem('unihub-visits:v1:' + id, 'off'), site.appId);
      await other.evaluate(() => history.pushState(null, '', '/pricing'));
      await page.reload();
      await other.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
      await page.clock.fastForward(60000);
      await page.waitForTimeout(100);
      assert.equal(batches.length, 2);
      assert.equal(await page.evaluate(() => localStorage.length), 1);
      await context.close();
    }
  });

test('a short visit combines the view and duration into one exit request', {
  skip: process.env.UNIHUB_BROWSER_TEST !== '1',
}, async t => {
  const { chromium } = await import('../web/node_modules/playwright/index.mjs');
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
  t.after(() => browser.close());
  const site = sites[0];
  const js = await bundle(site, key);
  const page = await browser.newPage();
  const batches = [];
  await page.route('**/*', route => {
    const r = route.request();
    if (r.method() === 'POST') {
      batches.push(r.postDataJSON().events.map(e => e.name));
      return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } });
    }
    return route.fulfill(r.url().endsWith('/usage.js') ? { contentType: 'text/javascript', body: js }
      : { contentType: 'text/html', body: '<script type="module" src="/usage.js"></script>' });
  });
  await page.goto('https://' + site.host);
  const sent = page.waitForResponse(r => r.request().method() === 'POST', { timeout: 3000 });
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new PageTransitionEvent('pagehide'));
  });
  await sent;
  assert.deepEqual(batches, [['page_viewed', 'home_viewed', 'visit_under_10s']]);
});

test('privacy signals and explicit refusal prevent automatic counting; recording is unavailable',
  { skip: process.env.UNIHUB_BROWSER_TEST !== '1' }, async t => {
    const { chromium } = await import('../web/node_modules/playwright/index.mjs');
    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
    t.after(() => browser.close());
    const site = sites[0];
    const js = await bundle(site, key);
    const page = await browser.newPage();
    const requests = [];
    await page.route('**/*', route => {
      if (route.request().method() === 'POST') requests.push(route.request().url());
      return route.fulfill(route.request().url().endsWith('/probe.js') ? { contentType: 'text/javascript', body: js }
        : { contentType: 'text/html', body: '<body></body>' });
    });
    await page.goto('https://' + site.host);
    const statuses = await page.evaluate(async appId => {
      Object.defineProperty(navigator, 'doNotTrack', { configurable: true, value: '1' });
      const { init } = await import('/probe.js');
      const opts = { platform: 'web', appId, mode: 'counts', writeKey: 'public' };
      const track = options => init({ ...opts, ...options }).track('page_viewed');
      const results = [track({})];
      Object.defineProperty(navigator, 'doNotTrack', { configurable: true, value: '0' });
      Object.defineProperty(navigator, 'globalPrivacyControl', { configurable: true, value: true });
      results.push(track({}));
      Object.defineProperty(navigator, 'globalPrivacyControl', { value: false });
      results.push(track({ consent: false }), track({ recordingConsent: true, startRecording() {} }),
        track({ installationId: crypto.randomUUID() }), init(opts).track('login_succeeded'));
      return results;
    }, site.appId);
    assert.deepEqual(statuses, Array(6).fill(false));
    assert.deepEqual(requests, []);
  });
