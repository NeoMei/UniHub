import assert from 'node:assert/strict';

export async function verifyEnterpriseAccess(page, origin, operator) {
  await page.getByRole('link', { name: '企业席位', exact: true }).click();
  const type = page.getByRole('combobox', { name: '成员类型 operator' });
  await type.selectOption('free');
  await page.getByText('免费成员不占付费席位').waitFor();
  await page.getByRole('combobox', { name: '邀请成员类型' }).selectOption('free');
  await page.getByRole('link', { name: 'API Key', exact: true }).click();
  await page.getByText('当前是免费企业成员，不签发 Token Key。犇马模型调用使用内置免费额度，不从企业钱包扣费。').waitFor();
  assert.equal(await page.getByRole('button', { name: '创建 API Key' }).isDisabled(), true);
  assert.equal(await page.locator('form').filter({ has: page.getByRole('button', { name: '创建 API Key' }) }).locator('input').isDisabled(), true);
  await page.getByRole('link', { name: '企业席位', exact: true }).click();
  await page.getByRole('combobox', { name: '成员类型 operator' }).selectOption('paid');
  await page.getByRole('button', { name: '分配席位' }).first().waitFor();
  const select = page.getByRole('combobox', { name: '邀请成员类型' });
  const appearance = await select.evaluate(element => {
    const style = getComputedStyle(element);
    return { appearance: style.appearance, arrow: style.backgroundImage, paddingRight: style.paddingRight };
  });
  assert.equal(appearance.appearance, 'none');
  assert.match(appearance.arrow, /data:image\/svg\+xml/);
  assert.equal(appearance.paddingRight, '36px');
  await page.getByRole('link', { name: 'API Key', exact: true }).click();
  assert.equal(await page.getByRole('button', { name: '创建 API Key' }).isDisabled(), false);
  await page.getByRole('radiogroup', { name: '选择接入应用' }).getByRole('radio').first().waitFor();
  const headerPayer = page.getByRole('combobox', { name: '切换付款账户' });
  const headerMetrics = await headerPayer.evaluate(element => {
    const style = getComputedStyle(element);
    const wrapper = element.parentElement.getBoundingClientRect();
    const logout = element.closest('header').querySelector('button[type="submit"]').getBoundingClientRect();
    return {
      appearance: style.appearance,
      borderTopWidth: style.borderTopWidth,
      paddingLeft: parseFloat(style.paddingLeft),
      heightDelta: Math.abs(wrapper.height - logout.height),
    };
  });
  assert.equal(headerMetrics.appearance, 'none');
  assert.equal(headerMetrics.borderTopWidth, '0px');
  assert.ok(headerMetrics.paddingLeft >= 4);
  assert.ok(headerMetrics.heightDelta <= 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
}
