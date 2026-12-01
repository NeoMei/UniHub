import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { seedDocFlow } from '../../src/seed/docflow.js';

export async function verifyProductWorkflow({ app, pool, operator }) {
  await seedDocFlow(pool, { operatorUserId: operator.user.id, region: 'cn', currency: 'CNY' });
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addCookies(Object.entries(operator.cookies).map(([name, value]) => ({ name, value: encodeURIComponent(value), domain: '127.0.0.1', path: '/' })));
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin + '/admin/commerce');
    const appSelect = page.getByRole('combobox', { name: '应用', exact: true });
    await appSelect.selectOption({ label: 'DocFlow AI' });
    const appId = await appSelect.inputValue();
    const button = (name, root = page) => root.getByRole('button', { name, exact: typeof name === 'string' });
    const card = name => page.locator('article').filter({ has: button('编辑 ' + name) });
    async function storefront() {
      const res = await context.request.get(origin + '/api/storefront/products?appId=' + appId);
      assert.equal(res.status(), 200);
      return (await res.json()).storefronts[0];
    }
    async function rename(oldName, newName) {
      await button('编辑 ' + oldName).click();
      await page.getByLabel('商品名称', { exact: true }).fill(newName);
      await button('保存草稿').click();
      await page.getByText('当前商品卡草稿已保存。', { exact: true }).waitFor();
    }

    const original = await storefront();
    const [first, second] = original.cards;
    const publishedName = first.display.name + '·新版';
    const draftName = second.display.name + '·草稿';
    await rename(second.display.name, draftName);
    await rename(first.display.name, publishedName);
    await button('更新上架', card(publishedName)).click();
    await page.getByText(/已上架，生效版本/).waitFor();
    const updated = await storefront();
    assert.notEqual(updated.versionId, original.versionId);
    assert.equal(updated.cards.find(c => c.cardId === first.cardId).display.name, publishedName);
    assert.equal(updated.cards.find(c => c.cardId === second.cardId).display.name, second.display.name);

    await button(/整版货架预览/).click();
    await page.getByRole('heading', { name: publishedName, exact: true }).waitFor();
    assert.equal(await page.getByRole('heading', { name: draftName, exact: true }).count(), 0);
    await page.getByRole('checkbox').check();
    await page.getByRole('heading', { name: draftName, exact: true }).waitFor();
    await button(/历史版本/).click();
    const dialog = page.getByRole('dialog');
    await button('回读快照', dialog).last().click();
    const snapshot = JSON.parse(await dialog.locator('pre').innerText());
    assert.equal(snapshot.id, original.versionId);
    assert.deepEqual(snapshot.cardsSnapshot, original.cards);
    await button('关闭', dialog).click();
    await button(/返回单卡编辑/).click();

    await button('复制', card(publishedName)).click();
    await page.getByText('副本已保存为未上架草稿。', { exact: true }).waitFor();
    const code = page.getByLabel('稳定档位 ID (tier_id)', { exact: true });
    await code.fill(first.tierId);
    await button('保存草稿').click();
    await page.locator('input[aria-invalid=true]').waitFor();
    assert.equal(await code.inputValue(), first.tierId);
    assert.match(await page.locator('main').innerText(), /请更换编码/);

    await button('下架', card(publishedName)).click();
    await button('取消', dialog).click();
    assert.equal((await storefront()).versionId, updated.versionId);
    await button('下架', card(publishedName)).click();
    await button('确认下架', dialog).click();
    await button('重新上架', card(publishedName)).waitFor();
    assert.ok(!(await storefront()).cards.some(c => c.cardId === first.cardId));

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByRole('radio', { name: '企业版' }).check();
    await page.reload();
    await page.getByRole('button', { name: /编辑 企业/ }).first().waitFor();
    assert.ok(await page.getByRole('radio', { name: '企业版' }).isChecked());
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.goto(origin + '/admin/integrations/subsystems');
    const lago = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Lago OSS', exact: true }) });
    const portal = lago.getByRole('link', { name: '管理组织账单' });
    assert.equal(await portal.evaluate(link => link.href), origin + '/admin/integrations/subsystems/billing');
    const privateEndpoint = lago.locator('details code');
    await privateEndpoint.filter({ hasText: '/private-lago' }).waitFor({ state: 'attached' });
    assert.equal(await privateEndpoint.isVisible(), false);
    await portal.click();
    await page.getByText('INV-A', { exact: true }).waitFor();
    await page.getByRole('combobox', { name: 'Lago 组织' }).selectOption({ label: '乙组织' });
    await page.getByText('INV-B', { exact: true }).waitFor();
    assert.equal(await page.getByText('INV-A', { exact: true }).count(), 0);
    await page.getByRole('link', { name: '返回子系统对接' }).click();
    await page.getByRole('link', { name: '统一用户目录' }).click();
    await page.getByRole('cell', { name: 'operator@example.test' }).waitFor();
    await page.getByRole('link', { name: '返回子系统对接' }).click();
    let routes = [{ routeId: 'ali:text-embedding-v4', modelId: 'text-embedding-v4', operation: 'embedding', unit: '1K tokens',
      meterVersion: 'm_ali_emb_v4', routerRateVersion: 'r_ali_v1', minBillableQty: '0.04', baseAmountDecimal: '0.0005' }];
    let unmeteredModelIds = ['glm-5.3', 'k3.1-pro'];
    await page.route('**/route-pricing/catalog?*', route => route.fulfill({ json: { routes, unmeteredModelIds } }));
    await page.getByRole('link', { name: '管理模型路由与售价' }).click();
    await page.getByRole('heading', { name: '模型路由与售价' }).waitFor();
    await page.getByText('glm-5.3', { exact: true }).waitFor();
    await page.getByText('k3.1-pro', { exact: true }).waitFor();
    const embedding = page.getByRole('checkbox', { name: '启用 ali:text-embedding-v4' });
    await embedding.waitFor();
    assert.equal(await page.getByRole('checkbox', { name: '启用 ali:gte-rerank-v2' }).count(), 0);
    await embedding.check();
    routes = [];
    unmeteredModelIds = [];
    await button('从 LLMRouter 拉取可路由模型').click();
    await embedding.waitFor({ state: 'detached' });
    await page.getByText('k3.1-pro', { exact: true }).waitFor({ state: 'detached' });
    assert.equal(await button('发布不可变定价版本').isDisabled(), true);
    await page.setViewportSize({ width: 390, height: 844 });
    for (const path of ['/', '/console', '/console/store', '/console/wallet', '/console/keys']) {
      await page.goto(origin + path);
      await page.waitForLoadState('networkidle');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, path);
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
