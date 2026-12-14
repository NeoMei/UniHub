import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function verifyScheduledChange({ page, origin, appId }) {
  const sub = {
    appId, id: randomUUID(), tierId: 'basic', status: 'active', billingCycle: 'monthly', seatCount: 1,
    autoRenew: true, periodEnd: new Date(Date.now() + 86_400_000).toISOString(),
  };
  const card = { productType: 'membership', tierId: 'basic', rule: {
    billingCycle: 'monthly', priceMinor: 9900, recurringPriceMinor: 7000,
  } };
  await page.route('**/api/billing/subscriptions', route => route.fulfill({ json: { subscriptions: [sub] } }));
  await page.route('**/api/storefront/products?*', route => route.fulfill({ json: { storefronts: [{ cards: [card] }] } }));
  let submitted;
  await page.route('**/api/billing/subscriptions/*/scheduled-change', route => {
    submitted = route.request().postDataJSON();
    sub.scheduledChange = { targetTierId: 'basic', targetSeatCount: 1, authorizedUnitPriceMinor: '7000' };
    return route.fulfill({ json: { subscription: sub } });
  });
  await page.goto(origin + '/console/orders');
  await page.getByRole('button', { name: '预约下周期变更' }).click();
  await page.getByText('到期从钱包扣款 ¥70.00').waitFor();
  await page.getByRole('button', { name: '确认预约' }).click();
  await page.getByText('到期扣款上限 ¥70.00').waitFor();
  assert.deepEqual(submitted, { targetTierId: 'basic', expectedUnitPriceMinor: '7000' });
  await page.getByRole('button', { name: '关闭自动续费并取消预约' }).waitFor();
}
