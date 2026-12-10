import assert from 'node:assert/strict';

export async function verifyUserWorkflow({ page, origin, member, appId }) {
  await page.goto(origin + '/admin');
  const nav = page.getByRole('navigation', { name: '运营后台导航' });
  const link = nav.getByRole('link', { name: '用户管理' });
  await link.click();
  assert.equal(new URL(page.url()).pathname, '/admin/users');
  assert.equal(await link.getAttribute('aria-current'), 'page');
  const input = page.getByRole('searchbox', { name: '搜索用户' });
  const button = name => page.getByRole('button', { name, exact: true });
  const memberRow = page.getByRole('row').filter({ has: page.getByRole('cell', { name: member.user.id, exact: true }) });
  const operatorCell = page.getByRole('cell', { name: 'operator@example.test' });
  async function search(term) {
    await input.fill(term);
    await button('搜索').click();
  }
  async function readGrants() {
    const res = await page.request.get(origin + '/api/admin/apps/' + appId + '/operators');
    assert.equal(res.status(), 200);
    return (await res.json()).operators.map(user => user.id);
  }
  await operatorCell.waitFor();
  for (const term of ['林', 'END-USER@', member.user.id]) {
    await search(term);
    await memberRow.getByText('星河工作室 · 企业所有者').waitFor();
    await memberRow.getByText('远山实验室 · 企业管理员').waitFor();
    assert.equal(await operatorCell.count(), 0);
  }
  await memberRow.getByRole('button', { name: '管理授权' }).click();
  await button('撤销授权 SuperWagie').click();
  await memberRow.getByRole('cell', { name: '普通用户' }).waitFor();
  assert.ok(!(await readGrants()).includes(member.user.id));
  await page.reload();
  await memberRow.getByRole('button', { name: '管理授权' }).click();
  await page.getByRole('combobox', { name: '待授权应用' }).selectOption(appId);
  await button('授予运营权限').click();
  await memberRow.getByText('1 个应用运营授权').waitFor();
  assert.ok((await readGrants()).includes(member.user.id));

  await search('无此测试用户');
  await page.getByText('暂无匹配的用户。').waitFor();
  await button('清除').click();
  await operatorCell.waitFor();
  await page.goto(origin + '/admin/integrations/subsystems/users');
  await memberRow.getByText('1 个应用运营授权').waitFor();
  assert.equal(await link.getAttribute('aria-current'), 'page');
}

export async function verifyUserAccess(page, origin) {
  await page.goto(origin + '/admin');
  await page.getByRole('heading', { name: '商品卡配置' }).waitFor();
  assert.equal(await page.getByRole('link', { name: '用户管理' }).count(), 0);
  for (const path of ['/admin/users', '/admin/integrations/subsystems/users']) {
    await page.goto(origin + path);
    await page.getByRole('heading', { name: '无运营管理权限' }).waitFor();
    assert.equal(await page.getByRole('searchbox').count(), 0);
  }
  const directory = await page.request.get(origin + '/api/admin/operations/users');
  assert.equal(directory.status(), 403);
  await page.context().clearCookies();
  await page.goto(origin + '/admin/users');
  const login = page.getByRole('link', { name: '前往登录归一（UniHub）' });
  assert.equal(await login.getAttribute('href'), '/login?portal=admin%2Fusers');
}
