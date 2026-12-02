import assert from 'node:assert/strict';
import { chromium } from 'playwright';

export async function verifyEnterpriseWorkflow({ origin, operator, owner }) {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addCookies(Object.entries(operator.cookies).map(([name, value]) => ({
      name, value: encodeURIComponent(value), domain: '127.0.0.1', path: '/',
    })));
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));
    page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
    await page.goto(origin + '/admin/enterprises');
    const group = page.locator('nav .operator-nav-group').filter({ has: page.getByRole('heading', { name: '组织与账号' }) });
    await group.getByRole('link', { name: '企业管理' }).click();
    await page.getByText('暂无企业。').waitFor();
    await page.getByRole('button', { name: '创建企业' }).click();
    await page.getByLabel('企业名称', { exact: true }).fill('橙木设计');
    const ownerSelect = page.getByRole('combobox', { name: '企业所有者', exact: true });
    assert.equal(await ownerSelect.inputValue(), '');
    await ownerSelect.selectOption(operator.user.id);
    await page.getByLabel('查找所有者').fill(owner.user.email);
    await ownerSelect.selectOption(owner.user.id);
    await page.getByRole('button', { name: '确认创建' }).click();
    const heading = name => page.getByRole('heading', { name, exact: true });
    await heading('橙木设计').waitFor();
    const detailUrl = page.url();
    const { enterprises } = await (await context.request.get(origin + '/api/admin/enterprises?q=橙木')).json();
    assert.equal(enterprises.length, 1);
    assert.equal(detailUrl, origin + '/admin/enterprises/' + enterprises[0].id);
    const ownerRow = page.getByRole('row').filter({ has: page.getByRole('cell', { name: owner.user.email, exact: true }) });
    await ownerRow.getByRole('cell', { name: '企业所有者', exact: true }).waitFor();
    const groups = page.getByRole('region', { name: '企业分组' });
    const form = groups.getByRole('form', { name: '新建分组' });
    await form.getByLabel('分组名称').fill('客户成功');
    await form.getByRole('button', { name: '创建分组' }).click();
    await groups.getByRole('heading', { name: '客户成功' }).waitFor();
    await groups.getByLabel('企业成员', { exact: true }).selectOption(owner.user.id);
    await groups.getByRole('button', { name: '加入分组' }).click();
    await groups.getByRole('heading', { name: '组内成员（1）' }).waitFor();
    const directory = await context.request.get(origin + '/api/admin/enterprises/' + enterprises[0].id + '/groups');
    assert.equal(directory.status(), 200);
    assert.deepEqual((await directory.json()).groups[0].memberIds, [owner.user.id]);
    await page.getByRole('button', { name: '修改名称' }).click();
    await page.getByLabel('新企业名称').fill('橙木工作室');
    await page.getByRole('button', { name: '保存名称' }).click();
    await heading('橙木工作室').waitFor();
    assert.equal(page.url(), detailUrl);
    await page.reload();
    await heading('橙木工作室').waitFor();
    await page.getByRole('link', { name: '返回企业列表' }).click();
    const search = page.getByLabel('搜索企业');
    await search.fill('无匹配企业');
    await page.getByText('暂无企业。').waitFor();
    await search.fill(owner.user.email);
    const row = page.getByRole('row').filter({ has: page.getByRole('link', { name: '橙木工作室' }) });
    await row.getByRole('cell', { name: '1', exact: true }).waitFor();
    assert.ok((await row.textContent()).includes(owner.user.email));
    await row.getByRole('link', { name: '橙木工作室' }).click();
    assert.equal(page.url(), detailUrl);
    await page.goBack();
    await heading('企业列表').waitFor();
    await page.goForward();
    await ownerRow.waitFor();
    await page.setViewportSize({ width: 1024, height: 768 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.match(await page.title(), /UniHub/);
    assert.equal(await page.locator('vite-error-overlay').count(), 0);
    const session = await (await context.request.get(origin + '/api/session')).json();
    assert.equal(session.activeAccountId, operator.activeAccountId);
    assert.ok(!session.accounts.some(a => a.id === enterprises[0].id));
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
