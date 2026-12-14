import { accountContext } from './accounts.js';
import { resolveCatalogModels, sanitizeDeviceCatalogResult } from './commerce/catalog.js';
import { resolveCommerceVersion } from './commerce/versions.js';
import { isUuid } from './database.js';
import { quotePersonalUpgrade, executePersonalUpgrade } from './billing/upgrade.js';
import { setAutoRenew } from './billing/subscriptions.js';
import { createCheckout, readPurchaseAccount, renewalNoticeSql } from './billing/orders.js';
import { createPaymentOrder, readWallet, serializeWallet } from './billing/wallet.js';
import { parseAmountMinor } from './billing/validation.js';
import { BillingError, sendBillingError } from './billing/errors.js';
import { readLagoEnabled } from './integrations/runtime-controls.js';
import { choosePaymentChannel, readChannelPolicy } from './payments/channel-policy.js';
import { configuredMerchant } from './payments/providers.js';
import { prepareDeviceTopup, qrConfigured, readDeviceTopup } from './payments/device-topups.js';
import { productProviderForApp } from './product-provider.js';

async function readStore(pool, { accountId, userId, appId, appName, provider }, { region, currency, paymentConfig }) {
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
             ${renewalNoticeSql} AS "renewalNotice",
             s.auto_renew AS "autoRenew", s.period_end AS "periodEnd", s.billing_cycle AS "billingCycle",
             COALESCE(o.snapshot_json #> '{card,rule,entitlementKeys}', '[]'::jsonb) AS "entitlementKeys"
      FROM app_subscriptions s JOIN commerce_orders o ON o.id = s.source_order_id
      WHERE s.account_id = $1 AND s.app_id = $2 ORDER BY s.period_end DESC LIMIT 100`, [accountId, appId])).rows,
    orders: async () => (await pool.query(`
      SELECT o.id, o.order_no AS "orderNo", COALESCE(o.snapshot_json #>> '{card,display,name}', o.card_tier_id) AS name,
             o.order_type AS "orderType", o.quantity, o.paid_minor AS "paidMinor", o.promotional_minor AS "promotionalMinor", o.refunded_minor AS "refundedMinor", o.status,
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
  const resolvedProvider = provider ?? productProviderForApp({ id: appId, name: appName });
  return { account, user, appId, provider: resolvedProvider, currency, ...Object.fromEntries(entries), errors };
}

function onlyFields(body, fields) {
  return body && Object.keys(body).every(key => fields.includes(key)) && isUuid(body.idempotencyKey);
}

export function registerDeviceCommerce(app, pool, requireDeviceGrant, {
  region, currency, nativeAppIds = null, lagoConfig = {}, paymentConfig = {}, routerCatalogConfig = {},
}) {
  const auth = { preHandler: requireDeviceGrant };
  const write = { ...auth, bodyLimit: 4096 };
  const publicCatalogCache = new Map();
  const PUBLIC_CACHE_TTL_MS = 30_000;
  const allowedPublicApps = nativeAppIds
    ? new Set([...nativeAppIds].map((item) => String(item).toLowerCase()))
    : null;

  function resolveAllowedPublicAppId(req) {
    const raw = req.query?.appId;
    if (typeof raw !== 'string' || !isUuid(raw)) return null;
    const id = raw.toLowerCase();
    const allowed = allowedPublicApps ?? req.server.nativeAppIds;
    if (!allowed || !allowed.has(id)) return null;
    return id;
  }

  app.get('/api/device/public-store', async (req, reply) => {
    const appId = resolveAllowedPublicAppId(req);
    if (!appId) return reply.code(400).send({ error: 'invalid_app' });
    try {
      const { rows: [appRow] } = await pool.query('SELECT id, name, enabled FROM apps WHERE id = $1', [appId]);
      if (!appRow?.enabled) return reply.code(404).send({ error: 'app_unavailable' });
      const [personal, enterprise] = await Promise.all([
        resolveCommerceVersion(pool, { appId, accountKind: 'personal', region }),
        resolveCommerceVersion(pool, { appId, accountKind: 'enterprise', region }),
      ]);
      return {
        appId: appRow.id,
        provider: productProviderForApp(appRow),
        region,
        currency,
        personal: { versionId: personal?.id ?? null, cards: personal?.cardsSnapshot ?? [] },
        enterprise: { versionId: enterprise?.id ?? null, cards: enterprise?.cardsSnapshot ?? [] },
      };
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.get('/api/device/public-models', async (req, reply) => {
    const appId = resolveAllowedPublicAppId(req);
    if (!appId) return reply.code(400).send({ error: 'invalid_app' });
    const cached = publicCatalogCache.get(appId);
    if (cached && Date.now() - cached.ts < PUBLIC_CACHE_TTL_MS) {
      return cached.payload;
    }
    try {
      const result = await resolveCatalogModels(pool, {
        appId,
        accountId: null,
        accountKind: 'personal',
        userId: null,
        region,
        at: new Date(),
        routerCatalogConfig,
      });
      if (result.error) return reply.code(result.status ?? 404).send({ error: result.error });
      const payload = sanitizeDeviceCatalogResult(result);
      publicCatalogCache.set(appId, { ts: Date.now(), payload });
      return payload;
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.get('/api/device/models', auth, async (req, reply) => {
    try {
      const { accountId, userId, appId } = req.deviceGrant;
      const { rows: [account] } = await pool.query(`
        SELECT a.id, a.kind
        FROM accounts a
        LEFT JOIN enterprise_members m ON a.id = m.account_id AND m.user_id = $2
        WHERE a.id = $1 AND ((a.kind = 'personal' AND a.owner_id = $2) OR (a.kind = 'enterprise' AND m.user_id IS NOT NULL))`,
      [accountId, userId]);
      if (!account) return reply.code(403).send({ error: 'account_forbidden' });
      const result = await resolveCatalogModels(pool, {
        appId,
        accountId: account.id,
        accountKind: account.kind,
        userId,
        region,
        at: new Date(),
        routerCatalogConfig,
      });
      if (result.error) return reply.code(result.status ?? 404).send({ error: result.error });
      return sanitizeDeviceCatalogResult(result);
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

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
        const quote = await quotePersonalUpgrade(pool, target);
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
    try { return await readDeviceTopup(pool, req.deviceGrant, req.params.id, paymentConfig); }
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
      return await prepareDeviceTopup(pool, req.deviceGrant, payment.id, paymentConfig);
    } catch (error) { return sendBillingError(reply, error); }
  });
  app.put('/api/device/subscriptions/:subscriptionId/auto-renew', write, async (req, reply) => {
    const body = req.body ?? {};
    if (!Object.keys(body).every(k => ['autoRenew', 'authorizedPriceMinor'].includes(k)) || typeof body.autoRenew !== 'boolean') {
      return reply.code(400).send({ error: 'invalid_auto_renew' });
    }
    const { accountId, userId, appId, lockForWrite } = req.deviceGrant;
    try {
      return await setAutoRenew(pool, {
        accountId,
        userId,
        appId,
        subscriptionId: req.params.subscriptionId,
        autoRenew: body.autoRenew,
        authorizedPriceMinor: body.authorizedPriceMinor ?? null,
        lockForWrite,
      });
    } catch (error) { return sendBillingError(reply, error); }
  });
}
