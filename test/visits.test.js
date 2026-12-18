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

test('visits require consent, omit content, deduplicate routes and stop across tabs',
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
      await page.goto(origin + '/?personal=secret');
      const click = name => page.getByRole('button', { name, exact: true }).click({ timeout: 3000 });
      await click('不允许');
      assert.equal(await page.evaluate(() => Object.keys(localStorage).length), 1);
      assert.equal(batches.length, 0);
      await click('统计设置');
      await click('允许');
      await page.evaluate(() => {
        history.pushState(null, '', '/#/docs/secret');
        history.replaceState(null, '', '/#/docs/secret?private=secret');
        window.dispatchEvent(new ErrorEvent('error', { message: 'secret' }));
        window.dispatchEvent(new ErrorEvent('error'));
      });
      await page.waitForTimeout(1600);
      assert.equal(batches.length, 1);
      const [batch] = batches;
      assert.equal(batch.url, (site.sameOrigin ? origin : 'https://unihub.quukk.com') + '/api/monitoring/events');
      assert.equal(batch.referrer, undefined);
      assert.ok(!JSON.stringify(batch).includes('secret'));
      assert.equal(batch.body.appId, site.appId);
      assert.deepEqual(batch.body.events.map(e => e.name),
        ['page_viewed', 'home_viewed', 'visit_under_10s', 'page_viewed', 'docs_viewed', 'page_error']);
      const other = await context.newPage();
      await other.goto(origin);
      if (site.sameOrigin) await page.evaluate(() => {
        Storage.prototype.setItem = () => { throw new Error('quota'); };
      });
      await click('统计设置');
      await click('不允许');
      await other.evaluate(() => history.pushState(null, '', '/pricing'));
      await page.waitForTimeout(1450);
      assert.equal(batches.length, 1);
      assert.equal(await page.evaluate(() => Object.keys(localStorage).length), site.sameOrigin ? 0 : 1);
      await context.close();
    }
  });
