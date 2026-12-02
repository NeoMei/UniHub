import { verifyEnterpriseGroups } from './enterprise-groups.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { seedSuperWagie } from '../../src/seed/superwagie.js';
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
    await verifyPricingWorkflow(page, origin, appId, operator.csrf);
    await page.setViewportSize({ width: 390, height: 844 });
    for (const path of ['/', '/console', '/console/store', '/console/wallet', '/console/keys']) {
      await page.goto(origin + path);
      await page.waitForLoadState('networkidle');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, path);
    }
    await seedSuperWagie(pool, { operatorUserId: operator.user.id, region: 'cn', currency: 'CNY' });
    await page.goto(origin + '/console/store');
    await page.locator('main select').first().selectOption({ label: 'SuperWagie' });
    const renewal = page.getByRole('checkbox', { name: /连续包年.*6,?720/ });
    assert.equal(await renewal.isChecked(), false);
    await renewal.check();
    const ultra = page.locator('div.rounded-2xl').filter({ has: renewal }).last();
    const request = page.waitForRequest(req => new URL(req.url()).pathname === '/api/billing/checkout');
    await ultra.getByRole('button', { name: '立即开通' }).click();
    const payload = (await request).postDataJSON();
    assert.equal(payload.tierId, 'ultra_yearly');
    assert.equal(payload.autoRenew, true);
    await verifyEnterpriseGroups(page, origin, operator);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}

async function verifyPricingWorkflow(page, origin, appId, fixtureCsrf) {
  const pricing = origin + '/api/admin/apps/' + appId + '/route-pricing';
  async function activeVersion(kind = 'personal', at) {
    const query = new URLSearchParams({ kind });
    if (at) query.set('at', at);
    const response = await page.request.get(pricing + '?' + query);
    assert.equal(response.status(), 200);
    return (await response.json()).activeVersion;
  }
  const seed = await activeVersion();
  const releaseRoutes = [...seed.routesSnapshot, ...Array.from({ length: 33 - seed.routesSnapshot.length }, (_, i) => ({
    ...seed.routesSnapshot[0], modelId: 'released-model-' + i, routeId: 'fixture:released-' + i,
  }))];
  const native = {
    routeId: 'native:fixture-glm', modelId: 'glm-5.3', operation: 'chat', unit: '网关消费额度',
    meterVersion: 'm_native_quota_v1', routerRateVersion: 'quota-rate-1', minBillableQty: '1', baseAmountDecimal: '0.000002',
  };
  const other = { ...native, routeId: 'native:fixture-other', modelId: 'another-model' };
  const catalog = { region: 'cn', currency: 'CNY', routes: [...releaseRoutes, native, other], unmeteredModelIds: ['k3.1-pro'] };
  const gateway = createServer((req, res) => {
    const ids = new Set([...catalog.routes.map(r => r.modelId), ...catalog.unmeteredModelIds]);
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...catalog, gatewayModels: [...ids].map(id => ({ id })) }));
  });
  await new Promise(resolve => gateway.listen(0, '127.0.0.1', resolve));
  const previousUrl = process.env.LLMROUTER_ROUTE_CATALOG_URL;
  process.env.LLMROUTER_ROUTE_CATALOG_URL = 'http://127.0.0.1:' + gateway.address().port;
  try {
    const setup = await page.request.post(pricing + '/publish', {
      headers: { 'x-csrf-token': fixtureCsrf },
      data: { accountKind: 'personal', creditsPerCurrency: seed.creditsPerCurrency, fxVersion: seed.fxVersion, routes: releaseRoutes },
    });
    assert.equal(setup.status(), 201);
    const original = await activeVersion();
    const existing = original.routesSnapshot;
    assert.equal(existing.length, 33);
    await page.getByRole('link', { name: '管理模型路由与售价' }).click();
    await page.getByRole('heading', { name: '模型路由与售价' }).waitFor();
    const appSelect = page.getByRole('combobox', { name: '应用', exact: true });
    await appSelect.selectOption(appId);
    await page.getByRole('radio', { name: '个人版' }).check();
    const pending = page.getByRole('region', { name: '待加入对外服务的路由' });
    const draft = page.getByRole('region', { name: '对外服务草稿' });
    const blocked = page.getByRole('region', { name: '待接入计量的网关模型' });
    const candidate = model => pending.getByRole('listitem').filter({ has: page.getByText(model, { exact: true }) });
    const add = model => candidate(model).getByRole('button', { name: '加入对外服务草稿' });
    const row = id => draft.getByRole('row').filter({ has: page.getByText(id, { exact: true }) });
    const coefficient = draft.getByRole('textbox', { name: native.routeId + ' 售价系数', exact: true });
    const publish = page.getByRole('button', { name: '发布不可变定价版本' });
    async function sync() {
      await Promise.all([
        page.waitForResponse(r => r.url().includes('/route-pricing/catalog?')),
        page.getByRole('button', { name: '从 LLMRouter 拉取可路由模型' }).click(),
      ]);
      await page.getByRole('status').filter({ hasText: '网关返回' }).waitFor();
    }
    async function publishVersion() {
      const [response] = await Promise.all([
        page.waitForResponse(r => r.url() === pricing + '/publish' && r.request().method() === 'POST'),
        publish.click(),
      ]);
      assert.equal(response.status(), 201);
      const { version } = await response.json();
      await page.getByRole('status').filter({ hasText: version.versionCode }).waitFor();
      return version;
    }

    await add(native.modelId).waitFor();
    assert.equal(await draft.locator('tbody tr').count(), existing.length);
    assert.equal(await candidate('k3.1-pro').count(), 0);
    await blocked.getByText('k3.1-pro', { exact: true }).waitFor();
    assert.equal(await blocked.getByRole('button').count(), 0);
    assert.ok(await publish.isDisabled());
    for (const [status, step] of [
      ['receipt_store_unconfigured', /持久回执目录.*UNIHUB_RECEIPT_STATE_DIR/],
      ['receipt_unavailable', /到网关用量回执接口的连接/],
      ['pricing_unavailable', /网关定价接口的连接/],
    ]) {
      catalog.nativeMeteringStatus = status;
      await sync();
      await blocked.getByText(step).first().waitFor();
    }
    await page.setViewportSize({ width: 1024, height: 768 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'admin pricing at desktop minimum width');
    await page.setViewportSize({ width: 1280, height: 800 });
    delete catalog.nativeMeteringStatus;
    await add(native.modelId).click();
    await page.locator('summary').filter({ hasText: /当前生效版本.*33 条路由/ }).waitFor();
    await draft.getByRole('heading', { name: /34 条路由/ }).waitFor();
    await coefficient.fill('oops');
    assert.equal(await coefficient.getAttribute('aria-invalid'), 'true');
    assert.ok(await publish.isDisabled());
    await coefficient.fill('0.000001');
    await row(native.routeId).getByText('最小粒度不足 1 账本单位').waitFor();
    assert.ok(await publish.isDisabled());
    await coefficient.fill('1.5');
    await row(native.routeId).getByText('0.0006 积分 / 网关消费额度').waitFor();
    await page.route('**/route-pricing/catalog?*', route => route.fulfill({ status: 502, json: { error: 'route_catalog_unavailable' } }), { times: 1 });
    await page.getByRole('button', { name: '从 LLMRouter 拉取可路由模型' }).click();
    await page.getByRole('alert').filter({ hasText: '请重新拉取目录后发布' }).waitFor();
    assert.ok(await publish.isDisabled());
    assert.equal(await coefficient.inputValue(), '1.5');
    await sync();
    assert.ok(await publish.isEnabled());
    await add(other.modelId).click();
    await row(other.routeId).getByRole('button', { name: '移出草稿' }).click();
    await add(other.modelId).waitFor();
    catalog.routes = [...existing, { ...native, routerRateVersion: 'quota-rate-2' }];
    catalog.unmeteredModelIds = [other.modelId];
    await sync();
    assert.equal(await coefficient.inputValue(), '1.5');
    await blocked.getByText(other.modelId, { exact: true }).waitFor();
    assert.equal(await candidate(other.modelId).count(), 0);
    assert.equal(await blocked.getByText('k3.1-pro').count(), 0);
    assert.ok(await publish.isDisabled());
    await row(native.routeId).getByRole('button', { name: '升级锁版' }).click();

    const future = new Date(Date.now() + 86_400_000);
    const localTime = new Date(future.getTime() - future.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
    await page.getByLabel(/版本生效时刻/).fill(localTime);
    const scheduled = await publishVersion();
    await page.getByRole('status').filter({ hasText: '已发布，待生效' }).waitFor();
    assert.equal((await activeVersion()).id, original.id);
    assert.equal((await activeVersion('personal', scheduled.effectiveAt)).id, scheduled.id);
    await add(native.modelId).waitFor();
    await page.reload();
    await page.getByText(/^已排期 · /).waitFor();
    await page.locator('summary').filter({ hasText: original.versionCode }).waitFor();
    await add(native.modelId).click();
    await coefficient.fill('1.5');
    const live = await publishVersion();
    const readback = await activeVersion();
    assert.equal(readback.id, live.id);
    const added = readback.routesSnapshot.find(r => r.routeId === native.routeId);
    assert.deepEqual(added, { ...native, routerRateVersion: 'quota-rate-2', unihubMultiplier: '1.5',
      entitlementFilter: null, unitLedgerUnits: '600', minLedgerUnits: '600' });
    assert.deepEqual(readback.routesSnapshot.filter(r => r.routeId !== native.routeId), existing);
    assert.ok(!(await activeVersion('enterprise')).routesSnapshot.some(r => r.routeId === native.routeId));

    await page.locator('summary').filter({ hasText: live.versionCode }).waitFor();
    assert.equal(await coefficient.inputValue(), '1.5');
    await row(native.routeId).getByRole('button', { name: '移出草稿' }).click();
    await draft.getByText(/此草稿生效后将移除/).waitFor();
    await sync();
    await add(native.modelId).waitFor();
    assert.equal((await activeVersion()).id, live.id);
    await publishVersion();
    assert.deepEqual((await activeVersion()).routesSnapshot, existing);

    await add(native.modelId).click();
    catalog.routes = [];
    catalog.unmeteredModelIds = [];
    await sync();
    await draft.getByText(/草稿中尚无路由/).waitFor();
    assert.ok(await publish.isDisabled());
    assert.equal(await blocked.count(), 0);

    catalog.routes = [...existing, native];
    await appSelect.selectOption({ label: 'SuperWagie' });
    await page.getByRole('button', { name: '复用已发布定价' }).click();
    await page.getByLabel('来源应用').selectOption(appId);
    await page.getByRole('button', { name: '复制到当前草稿' }).click();
    assert.equal(await draft.locator('tbody tr').count(), existing.length);
    await page.getByRole('button', { name: '导入计量清单' }).click();
    await page.getByLabel(/计量清单（JSON）/).fill(JSON.stringify({ ...catalog, routes: [native] }));
    await page.getByRole('button', { name: '校验并导入草稿' }).click();
    await coefficient.waitFor();
    assert.equal(await draft.locator('tbody tr').count(), 1);
    assert.ok(await publish.isEnabled());
  } finally {
    if (previousUrl === undefined) delete process.env.LLMROUTER_ROUTE_CATALOG_URL;
    else process.env.LLMROUTER_ROUTE_CATALOG_URL = previousUrl;
    await new Promise(resolve => gateway.close(resolve));
  }
}
