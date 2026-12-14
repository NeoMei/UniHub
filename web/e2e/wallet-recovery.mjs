import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function verifyWalletRecovery({ page, origin, member, appId }) {
  const old = {
    id: randomUUID(), initiatorUserId: member.user.id, accountId: member.activeAccountId,
    status: 'succeeded', amountMinor: '1000', provider: 'wechat', currency: 'CNY', createdAt: new Date().toISOString(),
    pendingCheckout: { appId, tierId: 'old_pack', quantity: 1, orderType: 'credit_pack' },
  };
  const topup = { ...old, id: randomUUID(), status: 'pending', pendingCheckout: null };
  const purchases = [];
  await page.route('**/api/wallet/payment-orders', route => route.fulfill({ json: { paymentOrders: [old, topup] } }));
  await page.route('**/api/wallet/recharges', route => route.fulfill({ json: {
    paymentOrder: topup, checkoutSession: { provider: 'wechat', codeUrl: 'weixin://fixture', expiresAt: new Date(Date.now() + 60_000).toISOString() },
  } }));
  await page.route('**/api/wallet/payment-orders/' + topup.id, route => {
    topup.status = 'succeeded';
    return route.fulfill({ json: { paymentOrder: topup } });
  });
  await page.route('**/api/billing/checkout', route => {
    purchases.push(route.request().postDataJSON());
    return route.fulfill({ json: {} });
  });
  const url = origin + '/console/wallet?paymentOrderId=' + topup.id;
  await page.goto(url);
  await page.getByText(/支付成功，/).first().waitFor({ timeout: 12_000 });
  assert.deepEqual(purchases, [], 'an unrelated wallet deposit must never buy an earlier pending item');

  topup.status = 'pending';
  topup.pendingCheckout = { ...old.pendingCheckout, tierId: 'selected_pack' };
  await page.reload();
  await page.getByText(/支付成功，/).first().waitFor({ timeout: 12_000 });
  assert.deepEqual(purchases, [{ ...topup.pendingCheckout, resumePaymentOrderId: topup.id }]);
}
