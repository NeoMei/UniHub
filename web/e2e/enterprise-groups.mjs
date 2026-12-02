import assert from 'node:assert/strict';

export async function verifyEnterpriseGroups(page, origin, operator) {
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto(origin + '/console/enterprise');
  const create = page.locator('form').filter({ has: page.getByRole('button', { name: '创建并切换' }) });
  await create.locator('input').fill('星河科技');
  await create.getByRole('button').click();
  const panel = page.getByRole('region', { name: '企业分组' });
  const add = panel.getByRole('form', { name: '新建分组' });
  const names = ['研发中心', '平台组', '设计协作'];
  const ids = [];
  for (const [index, name] of names.entries()) {
    await add.getByLabel('分组名称').fill(name);
    if (index) await add.getByLabel('上级分组').selectOption(ids.at(-1));
    await add.getByRole('button', { name: '创建分组' }).click();
    await panel.getByRole('heading', { name: names.slice(0, index + 1).join(' / '), exact: true }).waitFor();
    ids.push(await panel.getByLabel('当前分组').inputValue());
    await panel.getByLabel('企业成员', { exact: true }).selectOption(operator.user.id);
    await panel.getByRole('button', { name: '加入分组' }).click();
    await panel.getByRole('heading', { name: '组内成员（1）' }).waitFor();
  }
  await panel.getByLabel('当前分组').selectOption(ids[1]);
  assert.equal(await panel.getByRole('button', { name: '删除分组' }).isEnabled(), false);
  await panel.getByText('编辑名称或移动分组').click();
  const edit = panel.getByRole('form', { name: '编辑分组' });
  assert.equal(await edit.getByLabel('上级分组').locator('option').count(), 2);
  await edit.getByLabel('分组名称').fill('产品协作');
  await edit.getByLabel('上级分组').selectOption('');
  await edit.getByRole('button', { name: '保存分组' }).click();
  await panel.getByRole('heading', { name: '产品协作', exact: true }).waitFor();
  await panel.getByLabel('当前分组').selectOption(ids[2]);
  await panel.getByRole('heading', { name: '产品协作 / 设计协作' }).waitFor();
  await panel.getByRole('button', { name: '移出分组' }).click();
  await panel.getByText('该分组暂无成员。').waitFor();
  await panel.getByRole('button', { name: '删除分组', exact: true }).click();
  await panel.getByRole('button', { name: '确认删除' }).click();
  await panel.getByLabel('当前分组').locator('option').filter({ hasText: '设计协作' }).waitFor({ state: 'detached' });
  await page.reload();
  await panel.getByLabel('当前分组').selectOption(ids[1]);
  await panel.getByRole('heading', { name: '组内成员（1）' }).waitFor();
  assert.equal(await panel.getByLabel('当前分组').locator('option').count(), 2);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
}
