import { createServer } from 'node:http';
import assert from 'node:assert/strict';

export async function verifyMonitoring({ page, origin, appId, collector, collectorOrigin }) {
  page.setDefaultTimeout(6000);
  const problems = [];
  page.on('console', m => { if (['error', 'warning'].includes(m.type())) problems.push(m.text().slice(0, 140)); });
  await collector.refresh();
  await page.goto(origin + '/admin/apps');
  await page.locator('a[href="/admin/apps/' + appId + '/monitoring"]').click();
  const toggle = name => page.getByRole('switch', { name });
  const behavior = toggle('用户行为分析');
  await behavior.waitFor();
  assert.equal(page.url(), origin + '/admin/apps/' + appId + '/monitoring');
  assert.ok(await page.title());
  assert.equal(await toggle('异常监测').isDisabled(), true);
  assert.equal(await toggle('用户会话录制').isDisabled(), true);
  assert.equal(await behavior.isChecked(), false);
  assert.equal(await page.locator('.mon-app-id code').innerText(), appId);
  assert.ok(await page.getByRole('button', { name: '复制应用 ID' }).isVisible());
  await toggle('应用运行监测').click();
  await toggle('异常监测').click();
  await behavior.click();
  const events = page.getByLabel('允许的行为事件');
  await events.fill((await events.inputValue()) +
    ', home_viewed, docs_viewed, download_viewed, pricing_viewed, visit_under_10s, visit_10_to_60s, visit_over_60s, page_error, task_started, task_succeeded, mobile_observed, mobile_action_succeeded, mobile_batch_succeeded');
  await page.getByRole('button', { name: '保存设置' }).click();
  await page.getByText(/已保存。设置/).waitFor();
  const snippet = await page.locator('.mon-page pre').innerText();
  assert.match(snippet, /page_viewed/);
  assert.match(snippet, /mode: 'counts'/);
  assert.doesNotMatch(snippet, /hasMonitoringConsent/);
  assert.doesNotMatch(snippet, /phc_|clientSecret|password/);
  await collector.refresh();
  await page.reload();
  await page.getByText('等待首次上报').waitFor();
  assert.equal(await behavior.isChecked(), true);
  assert.equal(await toggle('用户会话录制').isChecked(), false);
  const key = /writeKey: '(uaw_[\w-]+)'/.exec(snippet)[1];
  // Use the published SDK from a different origin. The collector has no UI, so
  // the blank test site only supplies a real, cookie-free browser module context.
  const site = await page.context().newPage();
  const host = createServer((_, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end('<title>Test site</title>');
  });
  await new Promise(resolve => host.listen(0, '127.0.0.1', resolve));
  try { await site.goto('http://127.0.0.1:' + host.address().port); }
  finally { host.close(); }
  const sent = await site.evaluate(async ({ origin, collectorOrigin, appId, key }) => {
    const { init } = await import(origin + '/sdk/monitor-v1.js');
    const monitor = init({ origin: collectorOrigin, appId, writeKey: key, version: '1.0.0', platform: 'web', consent: true });
    monitor.track('page_viewed');
    const flushed = await monitor.flush();
    monitor.stop();
    return flushed;
  }, { origin, collectorOrigin, appId, key });
  await site.close();
  assert.equal(sent, true);
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await page.getByText('已收到上报').waitFor();
  await page.getByText('page_viewed', { exact: true }).waitFor();
  for (const [width,height] of [[1440,900],[390,844]]) {
    await page.setViewportSize({ width,height });
    assert.ok(await page.getByText('采集设置', { exact: true }).isVisible());
    assert.equal(await page.locator('vite-error-overlay').count(), 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    if (process.env.MONITOR_QA_DIR) await page.screenshot({ path: process.env.MONITOR_QA_DIR + '/monitor-' + width + '.png', fullPage: true });
  }
  await page.getByLabel('接入平台').selectOption('esp32');
  assert.match(await page.locator('.mon-page pre').innerText(), /UNIHUB_CLIENT_SECRET/);
  assert.deepEqual(problems, []);
}
