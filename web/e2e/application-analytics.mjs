import assert from 'node:assert/strict';

export async function verifyAnalytics({ page, origin, appId, otherId, empty = false }) {
  page.setDefaultTimeout(6000);
  const problems = [];
  page.on('console', m => { if (['error', 'warning'].includes(m.type())) problems.push(m.text().slice(0, 140)); });
  const path = `/admin/apps/${appId}/analytics`;
  await page.goto(origin + '/admin/apps');
  await page.locator(`a[href="${path}"]`).click();
  await page.getByRole('heading', { name: '每日趋势' }).waitFor();
  assert.equal(page.url(), origin + path);
  assert.equal(await page.locator('a[href="/posthog"]').count(), 0);
  assert.equal(await page.getByLabel('选择应用').inputValue(), appId);
  assert.ok(await page.title());
  const button = name => page.getByRole('button', { name, exact: true });
  const capture = async name => {
    for (const [width, height] of [[1440, 900], [390, 844]]) {
      await page.setViewportSize({ width, height });
      assert.equal(await page.locator('vite-error-overlay').count(), 0);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      if (process.env.MONITOR_QA_DIR) await page.screenshot({
        path: `${process.env.MONITOR_QA_DIR}/${name}-${width}.png`, fullPage: true,
      });
    }
  };
  const heading = name => page.getByRole('heading', { name, exact: true }).waitFor();
  if (empty) {
    await page.getByText('当前授权账号', { exact: true }).waitFor();
    assert.equal(await page.getByText(/今日浏览量/).count(), 0);
    await capture('analytics-setup');
    await button('设备分析').click();
    await page.getByText(/运行监测未开启/).waitFor();
    await button('网站分析').click();
    await heading('每日趋势');
  } else {
    await heading('页面访问');
    await page.getByLabel('网站可用性').getByText('正常', { exact: true }).waitFor();
    await heading('页面停留时长');
    await page.getByText('浏览文档', { exact: true }).waitFor();
    assert.equal(await page.getByText('WIFI_DOWN').count(), 0);
    assert.equal(await page.getByText(/今日活跃/).count(), 0);
    await capture('website');
    await button('近 7 天').click();
    await page.getByText(/期内含 13 次匿名网页浏览/).waitFor();
    assert.equal(await page.getByText(/今日独立访客/).count(), 0);
    assert.equal(await page.getByRole('heading', { name: '转化漏斗' }).count(), 0);
    assert.equal(await page.getByLabel('趋势指标').inputValue(), 'pv');
    await page.getByRole('slider').press('ArrowLeft');
    assert.equal(await page.getByRole('slider').getAttribute('aria-valuenow'), '6');
    await page.getByText('逐日明细').click();
    assert.equal(await page.locator('.an-trend tbody tr').count(), 7);
    await button('应用分析').click();
    await heading('激活留存率');
    assert.equal(await button('近 7 天').getAttribute('aria-pressed'), 'true');
    await page.getByText('50.0%', { exact: true }).first().waitFor();
    await button('近 90 天').click();
    await page.getByText('18.8%', { exact: true }).first().waitFor();
    await button('近 30 天').click();
    await heading('版本分布');
    await page.getByText('480', { exact: true }).first().waitFor();
    await page.getByText(/单次前台平均/).waitFor();
    await page.getByText(/1\s+启动应用/).waitFor();
    await page.getByText(/2\s+创建会话/).waitFor();
    await page.getByText(/3\s+发送消息/).waitFor();
    assert.equal(await page.getByText(/今日浏览量/).count(), 0);
    await capture('application');
    await page.getByRole('button', { name: /展开全部 .* 项/ }).click();
    for (const name of ['创建会话', '发送消息', '切换模型', '启动任务', '任务执行成功',
      '读取设备屏幕', '单步操作成功', '批量操作成功']) {
      await page.locator('.an-rank > span').filter({ hasText: name }).first().waitFor();
    }
    await page.getByLabel('趋势指标').selectOption('seconds');
    await page.getByText('调整漏斗步骤').click();
    await page.getByLabel('第 1 步').selectOption('login_succeeded');
    await button('应用步骤').click();
    await page.getByText(/1\s+登录成功/).waitFor();
    await button('刷新').click();
    await page.getByText(/1\s+登录成功/).waitFor();
    await button('设备分析').click();
    await page.getByText('WIFI_DOWN', { exact: true }).first().waitFor();
    assert.equal(await page.getByText('1.0.0-probe').count(), 0);
    assert.equal(await page.getByLabel('统计周期').count(), 0);
    await capture('devices');
    await page.getByRole('button', { name: /异常设备/ }).click();
    assert.equal(await page.locator('.an-device-row:not([aria-hidden])').count(), 1);
    await page.getByLabel('搜索设备').fill('missing');
    await page.getByText('没有匹配的设备。').waitFor();
    await page.getByLabel('搜索设备').fill('esp32');
    await page.getByText('固件 1.2.0', { exact: true }).waitFor();
    await page.getByLabel('选择应用').selectOption(otherId);
    await page.getByText(/运行监测未开启/).waitFor();
    assert.equal(page.url(), origin + '/admin/apps/' + otherId + '/analytics?view=devices');
    assert.equal(await page.getByText('WIFI_DOWN').count(), 0);
    assert.equal(await page.getByLabel('网站可用性').count(), 0);
  }
  await page.getByRole('link', { name: '监测设置', exact: true }).click();
  await page.getByRole('link', { name: '数据分析' }).waitFor();
  assert.equal(await page.locator('a[href="/posthog"]').count(), 0);
  await page.getByRole('link', { name: '数据分析' }).click();
  await page.getByRole('heading', { name: '每日趋势' }).waitFor();
  assert.equal(page.url(), origin + '/admin/apps/' + (otherId ?? appId) + '/analytics');
  assert.deepEqual(problems, []);
}
