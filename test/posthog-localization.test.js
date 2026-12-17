import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../integrations/admin-portals/posthog/', import.meta.url);

test('localization stays on the authenticated PostHog HTML surface', async () => {
  const config = await readFile(new URL('portal.conf', root), 'utf8');
  assert.match(config, /location = \/_unihub\/zh-cn\.js \{[^}]*auth_request \/_unihub\/check;/);
  assert.match(config, /location \/ \{[^}]*auth_request \/_unihub\/check;[^}]*sub_filter '<div id="root" translate="no"><\/div>'/);
  assert.equal(config.match(/sub_filter /g).length, 1);
  assert.doesNotMatch(config, /sub_filter_types/);
});

test('console Chinese labels follow SPA updates without overwriting data or intercepting clicks',
  { skip: process.env.UNIHUB_BROWSER_TEST !== '1' }, async t => {
    const { chromium } = await import('../web/node_modules/playwright/index.mjs');
    const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
    t.after(() => browser.close());
    const page = await browser.newPage();
    const requests = [], errors = [];
    page.on('request', request => requests.push(request.url()));
    page.on('pageerror', error => errors.push(error.message));
    await page.setContent(`<html lang="en"><head><title>Home • PostHog</title></head><body>
      <div id="root" translate="no">
        <nav><button id="toggle" aria-label="Home">Home</button></nav>
        <table><thead><tr><th>Event</th></tr></thead><tbody>
          <tr><td><button>Settings</button></td></tr>
          <tr class="LemonTable__empty-state"><td><div data-attr="insight-empty-state">
            <h2>There are no matching events for this query</h2></div></td></tr>
        </tbody></table>
        <div class="Settings">
          <code>Home</code><pre>Activity</pre><div contenteditable>Settings</div>
          <input value="Save"/><span data-attr="dashboard-name">Home</span>
          <button data-attr="event-name-box">Settings</button>
          <button data-attr="property-value-0">Files</button>
          <div class="InsightCard"><h2>Home</h2></div>
        </div>
        <div data-attr="welcome-dialog"><header class="LemonModal__header"><h3>Welcome to Team $&amp;</h3></header></div>
      </div></body></html>`);
    await page.evaluate(() => {
      const button = document.querySelector('#toggle');
      button.addEventListener('click', () => {
        button.firstChild.data = 'Activity';
        button.setAttribute('aria-label', 'Activity');
        document.title = 'Activity • PostHog';
        const popup = document.createElement('button');
        popup.textContent = 'Cancel';
        document.body.append(popup);
      });
    });
    await page.addScriptTag({ content: await readFile(new URL('zh-cn.js', root), 'utf8') });
    assert.equal(await page.locator('html').getAttribute('lang'), 'zh-CN');
    assert.equal(await page.title(), '首页 • PostHog');
    assert.equal(await page.locator('th').textContent(), '事件');
    assert.equal(await page.locator('td button').textContent(), 'Settings');
    assert.equal(await page.locator('td h2').textContent(), '没有符合条件的事件');
    assert.equal(await page.locator('h3').textContent(), '欢迎加入 Team $&');
    assert.deepEqual(await page.locator('.Settings > :not(input)').allTextContents(),
      ['Home', 'Activity', 'Settings', 'Home', 'Settings', 'Files', 'Home']);
    assert.equal(await page.locator('input').inputValue(), 'Save');
    await page.getByRole('button', { name: '首页' }).click({ timeout: 3000 });
    assert.equal(await page.getByRole('button', { name: '活动' }).textContent({ timeout: 3000 }), '活动');
    assert.equal(await page.title(), '活动 • PostHog');
    assert.equal(await page.locator('body > button').textContent(), '取消');
    assert.deepEqual(errors, []);
    assert.deepEqual(requests, []);
  });
