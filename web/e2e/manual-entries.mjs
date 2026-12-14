import assert from 'node:assert/strict';

export async function verifyManualEntries({ page, origin, operator }) {
  const button = name => page.getByRole('button', { name, exact: true });
  const dialog = page.getByRole('dialog');
  await page.goto(origin + '/admin/manual-entries');
  await button('新增入账').click();
  await dialog.getByRole('searchbox').fill(operator.activeAccountId);
  await dialog.getByRole('button').filter({ hasText: operator.activeAccountId }).click();
  await dialog.getByLabel('入账金额', { exact: false }).fill('12.345');
  await dialog.getByLabel('入账原因').fill('只在后台可见');
  assert.equal(await button('核对入账').isDisabled(), true);
  await dialog.getByLabel('入账金额', { exact: false }).fill('12.35');
  assert.equal(await button('核对入账').isDisabled(), true);
  await dialog.getByText('赠送', { exact: true }).click();
  await button('核对入账').click();
  assert.match(await dialog.innerText(), /¥0\.00.*¥12\.35/);
  await button('确认入账').click();
  await page.getByText('入账成功', { exact: false }).waitFor();
  await page.goto(origin + '/console/wallet');
  await page.getByRole('cell', { name: '赠送' }).waitFor();
  assert.match(await page.locator('body').innerText(), /赠送 ¥12\.35/);
  assert.doesNotMatch(await page.locator('body').innerText(), /只在后台可见/);
  await page.goto(origin + '/admin/manual-entries');
  await button('按账户筛选').click();
  await dialog.getByRole('searchbox').fill(operator.activeAccountId);
  await dialog.getByRole('button').filter({ hasText: operator.activeAccountId }).click();
  await button('清除筛选').waitFor();
  await page.getByRole('cell').first().getByText(operator.user.email, { exact: true }).waitFor();
  await button('冲正').click();
  await dialog.getByLabel('冲正原因').fill('误操作');
  await button('核对冲正').click();
  assert.match(await dialog.innerText(), /¥12\.35.*¥0\.00/);
  await button('确认冲正').click();
  await page.getByText('已冲正', { exact: true }).waitFor();
  assert.equal(await button('冲正').count(), 0);
}
