import { accountContext } from './accounts.js';
import { resolveCommerceVersion } from './commerce/versions.js';
import { isUuid, transaction } from './database.js';
import { quotePersonalUpgrade, executePersonalUpgrade } from './billing/upgrade.js';
import { createCheckout, readPurchaseAccount } from './billing/orders.js';
import { createPaymentOrder, readWallet, serializeWallet } from './billing/wallet.js';
import { parseAmountMinor } from './billing/validation.js';
import { BillingError, sendBillingError } from './billing/errors.js';
import { readLagoEnabled } from './integrations/runtime-controls.js';
import { choosePaymentChannel, readChannelPolicy } from './payments/channel-policy.js';
import { configuredMerchant, createProviderCheckoutSession, providerCheckoutConfigured } from './payments/providers.js';

function qrConfigured(provider, config) {
  if (!providerCheckoutConfigured(provider, config, {})) return false;
  if (provider === 'wechat') return Buffer.byteLength(config.wechat.apiV3Key ?? '') === 32
    && Object.keys(config.wechat.platformPublicKeys ?? {}).length > 0;
  return provider === 'alipay' && Boolean(config.alipay.sellerId);
}

async function readStore(pool, { accountId, userId, appId }, { region, currency, paymentConfig }) {
  const { activeAccount: account } = await accountContext(pool, { userId, activeAccountId: accountId });
  if (!account) throw new BillingError('account_forbidden', 403);
  if (account.kind === 'enterprise') account.canPurchase = (await readPurchaseAccount(pool, accountId, userId, appId)).canPurchase;
  const { rows: [user] } = await pool.query('SELECT id, name, email FROM users WHERE id = $1', [userId]);
  const sections = {
    catalog: async () => {
      const version = await resolveCommerceVersion(pool, { appId, accountKind: account.kind, region });
      if (version && version.currency !== currency) throw new Error('currency_mismatch');
      return { versionId: version?.id ?? null, cards: version?.cardsSnapshot ?? [] };
    },
    wallet: async () => {
      const wallet = await readWallet(pool, accountId);
      if (!wallet || wallet.region !== region || wallet.currency !== currency) throw new Error('wallet_unavailable');
      return serializeWallet(wallet);
    },
    credits: async () => (await pool.query(`
      SELECT COALESCE(sum(available_units) FILTER (WHERE NOT frozen_for_new_holds AND expires_at > statement_timestamp()), 0)::text AS "availableUnits",
             COALESCE(sum(held_units), 0)::text AS "heldUnits"
      FROM credit_batches WHERE account_id = $1 AND app_id = $2`, [accountId, appId])).rows[0],
    memberships: async () => (await pool.query(`
      SELECT s.id, s.tier_id AS "tierId", COALESCE(o.snapshot_json #>> '{card,display,name}', s.tier_id) AS name,
             s.tier_rank AS "tierRank", s.seat_count AS "seatCount", s.status, (s.status = 'active' AND s.period_start <= statement_timestamp() AND s.period_end > statement_timestamp()) AS current,
             s.period_end AS "periodEnd", s.billing_cycle AS "billingCycle"
      FROM app_subscriptions s JOIN commerce_orders o ON o.id = s.source_order_id
      WHERE s.account_id = $1 AND s.app_id = $2 ORDER BY s.period_end DESC LIMIT 100`, [accountId, appId])).rows,
    orders: async () => (await pool.query(`
      SELECT o.id, o.order_no AS "orderNo", COALESCE(o.snapshot_json #>> '{card,display,name}', o.card_tier_id) AS name,
             o.order_type AS "orderType", o.quantity, o.paid_minor AS "paidMinor", o.refunded_minor AS "refundedMinor", o.status,
             CASE WHEN o.status = 'fulfilled' THEN 'fulfilled' WHEN b.status = 'dead' THEN 'review' ELSE 'pending' END AS "grantStatus",
             o.created_at AS "createdAt"
      FROM commerce_orders o LEFT JOIN billing_outbox b ON b.dedupe_key = 'grant:' || o.id || ':cycle:0'
      WHERE o.account_id = $1 AND o.app_id = $2 AND o.buyer_user_id = $3
      ORDER BY o.created_at DESC, o.id LIMIT 100`, [accountId, appId, userId])).rows,
    providers: async () => Object.entries(await readChannelPolicy(pool, region))
      .filter(([provider, enabled]) => enabled && qrConfigured(provider, paymentConfig)).map(([provider]) => provider),
    topups: async () => (await pool.query(`
      SELECT id, amount_minor AS "amountMinor", status, provider, created_at AS "createdAt"
      FROM payment_orders WHERE account_id = $1 AND device_app_id = $2 AND initiator_user_id = $3
      ORDER BY created_at DESC, id LIMIT 100`, [accountId, appId, userId])).rows,
  };
  const errors = [];
  const entries = await Promise.all(Object.entries(sections).map(async ([name, read]) => {
    try { return [name, await read()]; }
    catch { errors.push(name); return [name, null]; }
  }));
  return { account, user, appId, currency, ...Object.fromEntries(entries), errors };
}

async function readTopup(pool, { accountId, userId, appId }, id, paymentConfig, lock = false) {
  if (!isUuid(id)) throw new BillingError('invalid_payment_order', 400);
  const { rows: [payment] } = await pool.query(`
    SELECT id, merchant_id, device_topup_key AS "idempotencyKey", amount_minor AS "amountMinor", currency, status, provider, created_at AS "createdAt",
      CASE WHEN status = 'pending' THEN device_qr_session END AS "checkoutSession"
    FROM payment_orders WHERE id = $1 AND account_id = $2 AND initiator_user_id = $3 AND device_app_id = $4 ${lock ? 'FOR UPDATE' : ''}`,
  [id, accountId, userId, appId]);
  if (!payment) throw new BillingError('payment_order_not_found', 404);
  const { merchant_id: merchant, ...receipt } = payment;
  if (receipt.status === 'pending') {
    if (!qrConfigured(receipt.provider, paymentConfig)) throw new BillingError('payment_provider_unconfigured', 503);
    if (merchant !== configuredMerchant(receipt.provider, paymentConfig)) throw new BillingError('payment_callback_mismatch', 409);
  }
  return receipt;
}

function onlyFields(body, fields) {
  return body && Object.keys(body).every(key => fields.includes(key)) && isUuid(body.idempotencyKey);
}

export function registerDeviceCommerce(app, pool, requireDeviceGrant, { region, currency, lagoConfig = {}, paymentConfig = {} }) {
  const auth = { preHandler: requireDeviceGrant };
  const write = { ...auth, bodyLimit: 4096 };
  app.get('/api/device/store', auth, async (req, reply) => {
    try { return await readStore(pool, req.deviceGrant, { region, currency, paymentConfig }); }
    catch (error) { return sendBillingError(reply, error); }
  });
  app.post('/api/device/checkout', write, async (req, reply) => {
    const body = req.body;
    if (!isUuid(body?.versionId) || typeof body.tierId !== 'string' ||
        (body.autoRenew !== undefined && typeof body.autoRenew !== 'boolean')) return reply.code(400).send({ error: 'invalid_checkout' });
    const { userId, accountId, appId } = req.deviceGrant;
    const target = { appId, accountId, userId, region, currency, targetTierId: body.tierId, autoRenew: body.autoRenew === true };
    try {
      if (body.operation === 'quote' && Object.keys(body).every(k => ['operation', 'versionId', 'tierId', 'autoRenew'].includes(k))) {
        const quote = await quotePersonalUpgrade(pool, { ...target, deviceQuote: true });
        if (quote.targetVersionId !== body.versionId.toLowerCase()) throw new BillingError('offer_changed', 409);
        return { quote: { oldSubscriptionId: quote.oldSubscriptionId, estimatedReturnMinor: quote.estimatedReturnNowMinor,
          priceMinor: quote.newPriceMinor } };
      }
      if (!onlyFields(body, ['versionId', 'tierId', 'idempotencyKey', 'quantity', 'upgrade', 'autoRenew'])
          || (body.upgrade !== undefined && (!isUuid(body.upgrade?.oldSubscriptionId)
            || parseAmountMinor(body.upgrade.estimatedReturnMinor) === null || (body.quantity ?? 1) !== 1))) {
        throw new BillingError('invalid_checkout', 400);
      }
      const lagoEnabled = await readLagoEnabled(pool, lagoConfig);
      const device = { key: body.idempotencyKey, lockForWrite: req.deviceGrant.lockForWrite };
      const { order, duplicate } = body.upgrade
        ? await executePersonalUpgrade(pool, { ...target, lagoEnabled, device: {
          ...device, versionId: body.versionId.toLowerCase(),
          oldSubscriptionId: body.upgrade.oldSubscriptionId, returnMinor: String(body.upgrade.estimatedReturnMinor),
        } })
        : await createCheckout(pool, {
          userId, accountId, region, currency, device, lagoEnabled,
          input: { appId, versionId: body.versionId.toLowerCase(), tierId: body.tierId, quantity: body.quantity, autoRenew: target.autoRenew },
        });
      return reply.code(duplicate ? 200 : 201).send({ order: {
        id: order.id, orderNo: order.orderNo, status: order.status, paidMinor: order.paidMinor,
      } });
    } catch (error) { return sendBillingError(reply, error); }
  });
  app.get('/api/device/topups/:id', auth, async (req, reply) => {
    try { return await readTopup(pool, req.deviceGrant, req.params.id, paymentConfig); }
    catch (error) { return sendBillingError(reply, error); }
  });
  app.post('/api/device/topups', write, async (req, reply) => {
    const body = req.body;
    if (!onlyFields(body, ['provider', 'amountMinor', 'idempotencyKey']) || !parseAmountMinor(body.amountMinor)
        || !['wechat', 'alipay'].includes(body.provider)) return reply.code(400).send({ error: 'invalid_payment_order' });
    const { accountId, userId, appId } = req.deviceGrant;
    try {
      const provider = await choosePaymentChannel(pool, region, body.provider);
      if (!qrConfigured(provider, paymentConfig)) throw new BillingError('payment_provider_unconfigured', 503);
      const payment = await createPaymentOrder(pool, {
        accountId, initiatorUserId: userId, region, currency, provider,
        merchant: configuredMerchant(provider, paymentConfig), amountMinor: body.amountMinor,
        device: { appId, key: body.idempotencyKey, lockForWrite: req.deviceGrant.lockForWrite },
      });
      return await transaction(pool, async db => {
        const receipt = await readTopup(db, req.deviceGrant, payment.id, paymentConfig, true);
        await req.deviceGrant.lockForWrite(db);
        if (receipt.status !== 'pending' || Date.parse(receipt.checkoutSession?.expiresAt) > Date.now()) return receipt;
        let session;
        try {
          session = await createProviderCheckoutSession(provider, paymentConfig, {
            orderId: payment.id, amountMinor: payment.amountMinor, currency, description: 'UniHub Wallet Recharge',
          });
        } catch { throw new BillingError('payment_provider_checkout_failed', 502, { paymentOrderId: payment.id }); }
        if (session?.kind !== 'qrcode') throw new BillingError('payment_provider_checkout_failed', 502, { paymentOrderId: payment.id });
        await db.query('UPDATE payment_orders SET device_qr_session = $2 WHERE id = $1', [payment.id, session]);
        return { ...receipt, checkoutSession: session };
      });
    } catch (error) { return sendBillingError(reply, error); }
  });
}
