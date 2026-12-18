import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { queryProviderRefund, refundProviderPayment, refundRequestNo } from '../src/payments/providers.js';
import { readPurchaseAccount } from '../src/billing/orders.js';
import {
  allocateCreditUnits,
  creditsToUnits,
  normalizeCheckoutInput,
  parseAmountMinor,
  providerAllowedForRegion,
} from '../src/billing/validation.js';

test('账区只接受匹配的支付渠道和币种', () => {
  assert.equal(providerAllowedForRegion('cn', 'CNY', 'wechat'), true);
  assert.equal(providerAllowedForRegion('cn', 'CNY', 'alipay'), true);
  assert.equal(providerAllowedForRegion('cn', 'CNY', 'stripe'), false);
  assert.equal(providerAllowedForRegion('us', 'USD', 'stripe'), true);
  assert.equal(providerAllowedForRegion('us', 'USD', 'wechat'), false);
  assert.equal(providerAllowedForRegion('cn', 'USD', 'wechat'), false);
});

test('Stripe requires_action 保留退款预留并可从列表恢复', async (t) => {
  const paymentOrderId = '123e4567-e89b-12d3-a456-426614174000';
  const requestNo = refundRequestNo(paymentOrderId, 'requires-action-1');
  const refund = {
    id: 're_requires_action', object: 'refund', status: 'requires_action',
    payment_intent: 'pi_requires_action', amount: 400, currency: 'usd',
    metadata: { refundRequestNo: requestNo },
  };
  const provider = createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    if (request.method === 'POST' && request.url === '/v1/refunds') return response.end(JSON.stringify(refund));
    if (request.method === 'GET' && request.url.startsWith('/v1/refunds?')) {
      return response.end(JSON.stringify({ object: 'list', has_more: false, data: [refund] }));
    }
    response.writeHead(404).end('{}');
  });
  await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => provider.close(resolve)));
  const paymentConfig = { stripe: { secretKey: 'sk_test', apiBaseUrl: `http://127.0.0.1:${provider.address().port}` } };
  const input = {
    paymentOrderId, providerTradeNo: 'pi_requires_action', amountMinor: 400,
    currency: 'USD', idempotencyKey: 'requires-action-1', requestNo,
  };
  const created = await refundProviderPayment('stripe', paymentConfig, input);
  assert.equal(created.status, 'processing');
  assert.equal(created.providerRefundId, refund.id);
  const recovered = await queryProviderRefund('stripe', paymentConfig, input);
  assert.equal(recovered.status, 'processing');
  assert.equal(recovered.providerRefundId, refund.id);
});

test('Stripe 原退款恢复遍历 starting_after 分页', async (t) => {
  const paymentOrderId = '123e4567-e89b-12d3-a456-426614174000';
  const requestNo = refundRequestNo(paymentOrderId, 'paged-refund-1');
  const pages = [];
  const provider = createServer((request, response) => {
    const url = new URL(request.url, 'http://stripe.test');
    pages.push(url.searchParams.get('starting_after'));
    response.writeHead(200, { 'content-type': 'application/json' });
    if (!url.searchParams.has('starting_after')) {
      return response.end(JSON.stringify({ object: 'list', has_more: true, data: [{
        id: 're_page_1', object: 'refund', payment_intent: 'pi_paged', amount: 100, currency: 'usd', metadata: {},
      }] }));
    }
    response.end(JSON.stringify({ object: 'list', has_more: false, data: [{
      id: 're_page_2', object: 'refund', status: 'succeeded', payment_intent: 'pi_paged', amount: 400, currency: 'usd',
      metadata: { refundRequestNo: requestNo },
    }] }));
  });
  await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => provider.close(resolve)));
  const result = await queryProviderRefund('stripe', {
    stripe: { secretKey: 'sk_test', apiBaseUrl: `http://127.0.0.1:${provider.address().port}` },
  }, {
    paymentOrderId, providerTradeNo: 'pi_paged', amountMinor: 400, currency: 'USD', requestNo,
  });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.providerRefundId, 're_page_2');
  assert.deepEqual(pages, [null, 're_page_1']);
});

test('现金和积分输入使用整数精度', () => {
  assert.equal(parseAmountMinor(9900), 9900n);
  assert.equal(parseAmountMinor('9900'), 9900n);
  assert.equal(parseAmountMinor('0'), 0n);
  assert.equal(parseAmountMinor('09'), null);
  assert.equal(parseAmountMinor(0.5), null);
  assert.equal(parseAmountMinor('-1'), null);
  assert.equal(creditsToUnits(2000), 2_000_000_000n);
  assert.equal(creditsToUnits('0.05'), 50_000n);
});

test('积分预扣按最早到期和批次 ID 顺序分配', () => {
  const batches = [
    { id: 'b-late', expiresAt: '2026-12-31T00:00:00Z', availableUnits: 900n },
    { id: 'b-early', expiresAt: '2026-11-30T00:00:00Z', availableUnits: 40n },
    { id: 'b-same-2', expiresAt: '2026-11-30T00:00:00Z', availableUnits: 80n },
    { id: 'b-same-1', expiresAt: '2026-11-30T00:00:00Z', availableUnits: 100n },
  ];
  assert.deepEqual(
    allocateCreditUnits(batches, 180n),
    [
      { batchId: 'b-early', units: 40n },
      { batchId: 'b-same-1', units: 100n },
      { batchId: 'b-same-2', units: 40n },
    ],
  );
  assert.throws(() => allocateCreditUnits(batches, 1_121n), /insufficient/i);
});

test('统一结账输入固定应用、商品、数量和订单类型', () => {
  const input = normalizeCheckoutInput({
    appId: '123e4567-e89b-12d3-a456-426614174000',
    tierId: 'tier_pro_m',
    quantity: 2,
    orderType: 'seat_expand',
    autoRenew: true,
  });
  assert.deepEqual(input, {
    appId: '123e4567-e89b-12d3-a456-426614174000',
    versionId: null,
    tierId: 'tier_pro_m',
    quantity: 2,
    orderType: 'seat_expand',
    autoRenew: true,
    idempotencyKey: null,
  });
  const withKey = normalizeCheckoutInput({
    appId: '123e4567-e89b-12d3-a456-426614174000',
    tierId: 'pack_1000',
    orderType: 'credit_pack',
    idempotencyKey: 'ABCDEF12-3456-4789-ABCD-EF1234567890',
  });
  assert.equal(withKey.idempotencyKey, 'abcdef12-3456-4789-abcd-ef1234567890');
  assert.equal(normalizeCheckoutInput({
    appId: '123e4567-e89b-12d3-a456-426614174000',
    tierId: 'pack_1000',
    idempotencyKey: 'not-a-uuid',
  }), null);
  assert.equal(normalizeCheckoutInput({ appId: 'bad', tierId: 'x', quantity: 1 }), null);
  assert.equal(normalizeCheckoutInput({
    appId: '123e4567-e89b-12d3-a456-426614174000', tierId: 'x', quantity: 0,
  }), null);
});

test('readPurchaseAccount allows authorized paid enterprise members to buy seats before holding a seat', async () => {
  const mockConn = (row) => ({
    query: async (sql) => {
      assert.match(sql, /COALESCE\(m\.access_tier, 'paid'\) AS access_tier/);
      return { rows: row ? [row] : [] };
    },
  });

  const paidMemberWithPurchase = await readPurchaseAccount(mockConn({
    id: 'acc-1', kind: 'enterprise', role: 'member', can_purchase: true, access_tier: 'paid', has_app_seat: false,
  }), 'acc-1', 'user-1', 'app-1');
  assert.equal(paidMemberWithPurchase.canPurchase, true);

  const freeMemberWithPurchase = await readPurchaseAccount(mockConn({
    id: 'acc-1', kind: 'enterprise', role: 'member', can_purchase: true, access_tier: 'free', has_app_seat: false,
  }), 'acc-1', 'user-1', 'app-1');
  assert.equal(freeMemberWithPurchase.canPurchase, false);

  const paidMemberWithoutPurchase = await readPurchaseAccount(mockConn({
    id: 'acc-1', kind: 'enterprise', role: 'member', can_purchase: false, access_tier: 'paid', has_app_seat: true,
  }), 'acc-1', 'user-1', 'app-1');
  assert.equal(paidMemberWithoutPurchase.canPurchase, false);

  const adminWithPurchase = await readPurchaseAccount(mockConn({
    id: 'acc-1', kind: 'enterprise', role: 'admin', can_purchase: true, access_tier: 'free', has_app_seat: false,
  }), 'acc-1', 'user-1', 'app-1');
  assert.equal(adminWithPurchase.canPurchase, true);

  const personal = await readPurchaseAccount(mockConn({
    id: 'acc-2', kind: 'personal', role: null, can_purchase: false, access_tier: 'paid', has_app_seat: false,
  }), 'acc-2', 'user-1', 'app-1');
  assert.equal(personal.canPurchase, true);
});
