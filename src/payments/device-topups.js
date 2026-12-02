import { isUuid, transaction } from '../database.js';
import { BillingError } from '../billing/errors.js';
import { requireRechargePermission } from '../billing/wallet.js';
import { configuredMerchant, createProviderCheckoutSession, providerCheckoutConfigured } from './providers.js';

export function qrConfigured(provider, config) {
  if (!providerCheckoutConfigured(provider, config, {})) return false;
  if (provider === 'wechat') return Buffer.byteLength(config.wechat.apiV3Key ?? '') === 32
    && Object.keys(config.wechat.platformPublicKeys ?? {}).length > 0;
  return provider === 'alipay' && Boolean(config.alipay.sellerId);
}

export async function readDeviceTopup(pool, { accountId, userId, appId }, id, paymentConfig, lock = false) {
  if (!isUuid(id)) throw new BillingError('invalid_payment_order', 400);
  const { rows: [payment] } = await pool.query(`
    SELECT id, merchant_id, device_topup_key AS "idempotencyKey", amount_minor AS "amountMinor", currency, status, provider, created_at AS "createdAt",
      CASE WHEN status = 'pending' THEN device_qr_session END AS "checkoutSession"
    FROM payment_orders WHERE id = $1 AND account_id = $2 AND initiator_user_id = $3 AND device_app_id = $4 ${lock ? 'FOR UPDATE' : ''}`,
  [id, accountId, userId, appId]);
  if (!payment) throw new BillingError('payment_order_not_found', 404);
  const { merchant_id: merchant, ...receipt } = payment;
  if (receipt.status === 'pending') {
    await requireRechargePermission(pool, accountId, userId);
    if (!qrConfigured(receipt.provider, paymentConfig)) throw new BillingError('payment_provider_unconfigured', 503);
    const qr = receipt.checkoutSession;
    if (qr && qr.merchantAppId !== paymentConfig[receipt.provider].appId) throw new BillingError('payment_callback_mismatch', 409);
    if (qr) {
      receipt.checkoutSession = { kind: qr.kind, provider: qr.provider, codeUrl: qr.codeUrl, expiresAt: qr.expiresAt };
    }
    if (merchant !== configuredMerchant(receipt.provider, paymentConfig)) throw new BillingError('payment_callback_mismatch', 409);
  }
  return receipt;
}

export async function prepareDeviceTopup(pool, scope, paymentId, paymentConfig) {
  return transaction(pool, async db => {
    // Member updates take an exclusive lock on this account. Check the live recharge right after waiting.
    await db.query('SELECT id FROM accounts WHERE id = $1 FOR SHARE', [scope.accountId]);
    if (scope.lockForWrite) await scope.lockForWrite(db);
    const receipt = await readDeviceTopup(db, scope, paymentId, paymentConfig, true);
    if (receipt.status !== 'pending' || Date.parse(receipt.checkoutSession?.expiresAt) > Date.now()) return receipt;

    const { provider, currency, amountMinor } = receipt;
    let session;
    try {
      session = await createProviderCheckoutSession(provider, paymentConfig, {
        orderId: paymentId, amountMinor, currency, description: 'UniHub Wallet Recharge',
      });
    } catch { throw new BillingError('payment_provider_checkout_failed', 502, { paymentOrderId: paymentId }); }
    if (session?.kind !== 'qrcode') throw new BillingError('payment_provider_checkout_failed', 502, { paymentOrderId: paymentId });
    await db.query('UPDATE payment_orders SET device_qr_session = $2 WHERE id = $1',
      [paymentId, { ...session, merchantAppId: paymentConfig[provider].appId }]);
    return { ...receipt, checkoutSession: session };
  });
}
