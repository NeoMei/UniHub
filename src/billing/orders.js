import { applyManualFunds } from './manual-funds.js';
import { randomUUID } from 'node:crypto';
import { creditPackPriceMinor, normalizePackEligibility, subscriptionPriceMinor } from '../commerce/validation.js';
import { resolveCommerceVersion } from '../commerce/versions.js';
import { isUuid, transaction } from '../database.js';
import { BillingError } from './errors.js';
import { BILLING_UNITS_PER_CREDIT, normalizeCheckoutInput } from './validation.js';

const outboxHandlers = new Map();

export function registerOutboxHandler(topic, handler) {
  outboxHandlers.set(topic, handler);
}

function mapSubscription(row) {
  if (!row) return null;
  return {
    id: row.id,
    accountId: row.account_id,
    appId: row.app_id,
    commerceVersionId: row.commerce_version_id,
    sourceOrderId: row.source_order_id,
    tierId: row.tier_id,
    tierRank: row.tier_rank,
    billingCycle: row.billing_cycle,
    seatCount: row.seat_count,
    status: row.status,
    autoRenew: row.auto_renew,
    authorizedRenewPriceMinor: row.authorized_renew_price_minor === null
      ? null : BigInt(row.authorized_renew_price_minor).toString(),
    periodStart: row.period_start,
    periodEnd: row.period_end,
    currentGrantCycleIndex: row.current_grant_cycle_index,
    scheduledChange: row.scheduled_change_json,
    ...(row.renewal_notice ? { renewalNotice: row.renewal_notice } : {}),
    updatedAt: row.updated_at,
  };
}

function mapOrder(row) {
  if (!row) return null;
  return {
    id: row.id,
    orderNo: row.order_no,
    accountId: row.account_id,
    buyerUserId: row.buyer_user_id,
    appId: row.app_id,
    orderType: row.order_type,
    commerceVersionId: row.commerce_version_id,
    cardTierId: row.card_tier_id,
    quantity: row.quantity,
    region: row.region,
    currency: row.currency,
    paidMinor: BigInt(row.paid_minor).toString(),
    promotionalMinor: String(row.promotional_minor ?? 0),
    refundedMinor: BigInt(row.refunded_minor).toString(),
    snapshot: row.snapshot_json,
    status: row.status,
    lagoInvoiceId: row.lago_invoice_id,
    lagoSyncStatus: row.lago_sync_status,
    createdAt: row.created_at,
  };
}

function jsonSafe(value) {
  return JSON.stringify(value, (_, item) => typeof item === 'bigint' ? item.toString() : item);
}

function orderNo() {
  return `UH-${Date.now().toString(36).toUpperCase()}-${randomUUID().replaceAll('-', '').slice(0, 16).toUpperCase()}`;
}

export async function readPurchaseAccount(connection, accountId, userId, appId) {
  const { rows: [account] } = await connection.query(`
    SELECT a.id, a.kind, m.role, COALESCE(m.can_purchase, false) AS can_purchase,
      COALESCE(m.access_tier, 'paid') AS access_tier,
      EXISTS (
        SELECT 1 FROM enterprise_app_seats e
        JOIN app_subscriptions s ON s.id = e.subscription_id AND s.account_id = e.account_id AND s.app_id = e.app_id
          AND s.status = 'active' AND s.period_start <= statement_timestamp() AND s.period_end > statement_timestamp()
        WHERE e.account_id = a.id AND e.app_id = $3 AND e.user_id = $2
      ) AS has_app_seat
    FROM accounts a
    LEFT JOIN enterprise_members m ON m.account_id = a.id AND m.user_id = $2
    WHERE a.id = $1 AND (a.kind = 'personal' AND a.owner_id = $2 OR a.kind = 'enterprise' AND m.user_id IS NOT NULL)`,
  [accountId, userId, appId]);
  if (!account) throw new BillingError('account_forbidden', 403);
  return { ...account, canPurchase: account.kind === 'personal'
    || (account.can_purchase && (account.role !== 'member' || account.access_tier === 'paid')) };
}

function cardFromVersion(version, tierId) {
  return version?.cardsSnapshot?.find((card) => card.tierId === tierId) ?? null;
}

function checkPackEligibility(card, subscription) {
  const policy = normalizePackEligibility('credit_pack', card.rule);
  if (!policy) throw new BillingError('invalid_pack_eligibility', 409);
  if (policy.packEligibility === 'any_user') return;
  if (!subscription?.in_period) throw new BillingError('membership_required', 403);
  if (policy.packEligibility === 'min_tier_pro' && subscription.tier_rank < policy.minTierRank) {
    throw new BillingError('membership_tier_too_low', 403, { minTierRank: policy.minTierRank });
  }
}

function priceToStore(snapshot, order) {
  if (snapshot?.unitPriceMinor !== undefined) return BigInt(snapshot.unitPriceMinor).toString();
  return (BigInt(order.paid_minor) / BigInt(order.quantity || 1)).toString();
}

function readPrice(card, { autoRenew = false, hasActiveMembership = false } = {}) {
  const price = card.productType === 'credit_pack'
    ? creditPackPriceMinor(card.rule, hasActiveMembership)
    : subscriptionPriceMinor(card.rule, autoRenew);
  return Number.isSafeInteger(price) && price >= 0 ? BigInt(price) : null;
}

function cycleForCard(card) {
  return card?.rule?.billingCycle === 'yearly' ? 'yearly' : card?.rule?.billingCycle === 'monthly' ? 'monthly' : null;
}

function unitsForCredits(value, quantity) {
  if (!Number.isSafeInteger(value) || value < 0) return 0n;
  return BigInt(value) * BILLING_UNITS_PER_CREDIT * BigInt(quantity);
}

async function fundOrderAndEnqueueInvoice(connection, order, lagoEnabled) {
  await applyManualFunds(connection, order);
  const orderId = order.id;
  if (!lagoEnabled || order.lago_sync_status === 'skipped') return;
  await connection.query(`
    INSERT INTO billing_outbox (id, dedupe_key, topic, payload_json)
    VALUES ($1, $2, 'lago_invoice_sync', $3::jsonb)`, [
    randomUUID(), `lago_sync:${orderId}`, JSON.stringify({ orderId }),
  ]);
}

// Claim the intent in the debit transaction. Concurrent retries cannot spend it twice,
// and a failed checkout rolls the claim back along with the wallet and order.
async function consumePendingCheckout(connection, paymentOrderId, userId, intent) {
  if (!isUuid(paymentOrderId)) throw new BillingError('invalid_payment_order', 400);
  const { rowCount } = await connection.query(`
    UPDATE payment_orders SET pending_checkout_json = NULL
    WHERE id = $1 AND account_id = $2 AND initiator_user_id = $3
      AND status = 'succeeded' AND pending_checkout_json = $4::jsonb`,
  [paymentOrderId, intent.accountId, userId, JSON.stringify(intent)]);
  if (!rowCount) throw new BillingError('pending_checkout_changed', 409);
}

async function insertCreditBatch(connection, {
  accountId, appId, sourceType, sourceOrderId, subscriptionId, grantCycleIndex,
  units, expiresAt, suffix,
}) {
  if (units <= 0n) return;
  const batchId = randomUUID();
  await connection.query(`
    INSERT INTO credit_batches (
      id, account_id, app_id, source_type, source_order_id, subscription_id,
      grant_cycle_index, granted_units, available_units, expires_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9)`, [
    batchId, accountId, appId, sourceType, sourceOrderId, subscriptionId,
    grantCycleIndex, units.toString(), expiresAt,
  ]);
  await connection.query(`
    INSERT INTO credit_ledger_entries (
      id, batch_id, account_id, app_id, entry_type, delta_available_units,
      delta_held_units, delta_settled_units, delta_expired_units, ref_id, idempotency_key
    ) VALUES ($1, $2, $3, $4, 'grant', $5, 0, 0, 0, $6, $7)`, [
    randomUUID(), batchId, accountId, appId, units.toString(), sourceOrderId,
    `grant:${sourceOrderId}:${suffix}`,
  ]);
}

async function fulfillOrder(connection, orderId) {
  const { rows: [order] } = await connection.query(
    'SELECT * FROM commerce_orders WHERE id = $1 FOR UPDATE', [orderId],
  );
  if (!order) throw new BillingError('order_not_found', 404);
  if (order.status === 'fulfilled') return mapOrder(order);
  const snapshot = order.snapshot_json;
  const card = snapshot?.card;
  const rule = card?.rule ?? {};
  let subscriptionId = null;
  let expiresAt;
  if (order.order_type === 'seat_expand') {
    const { rows: [subscription] } = await connection.query(`
      UPDATE app_subscriptions
      SET seat_count = seat_count + $1, updated_at = statement_timestamp()
      WHERE account_id = $2 AND app_id = $3 AND status = 'active'
      RETURNING *, statement_timestamp() + interval '1 month' AS default_grant_expires_at`,
    [order.quantity, order.account_id, order.app_id]);
    if (!subscription) throw new BillingError('subscription_not_found', 409);
    const expandGrant = snapshot.expandGrant ?? null;
    const baseUnits = expandGrant ? BigInt(expandGrant.baseUnits) : unitsForCredits(rule.baseCredits, order.quantity);
    const bonusUnits = expandGrant ? BigInt(expandGrant.bonusUnits) : unitsForCredits(rule.bonusCredits, order.quantity);
    const grantExpiry = expandGrant?.expiresAt ?? subscription.default_grant_expires_at;
    await insertCreditBatch(connection, {
      accountId: order.account_id, appId: order.app_id, sourceType: 'plan_base',
      sourceOrderId: order.id, subscriptionId: subscription.id,
      grantCycleIndex: subscription.current_grant_cycle_index,
      units: baseUnits, expiresAt: grantExpiry, suffix: `expand-base:${subscription.current_grant_cycle_index}`,
    });
    await insertCreditBatch(connection, {
      accountId: order.account_id, appId: order.app_id, sourceType: 'plan_bonus',
      sourceOrderId: order.id, subscriptionId: subscription.id,
      grantCycleIndex: subscription.current_grant_cycle_index,
      units: bonusUnits, expiresAt: grantExpiry, suffix: `expand-bonus:${subscription.current_grant_cycle_index}`,
    });
  } else if (order.order_type !== 'credit_pack') {
    const cycle = rule.billingCycle === 'yearly' ? 'yearly' : 'monthly';
    const { rows: [subscription] } = await connection.query(`
      INSERT INTO app_subscriptions (
        id, account_id, app_id, commerce_version_id, source_order_id, tier_id, tier_rank,
        billing_cycle, seat_count, status, auto_renew, authorized_renew_price_minor,
        period_start, period_end
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, 'active', $10, $11,
        statement_timestamp(), statement_timestamp() + CASE WHEN $8 = 'yearly' THEN interval '1 year' ELSE interval '1 month' END
      ) RETURNING *, statement_timestamp() + interval '1 month' AS grant_expires_at`, [
      randomUUID(), order.account_id, order.app_id, order.commerce_version_id, order.id,
      order.card_tier_id, card.tierRank ?? 0, cycle, order.quantity,
      snapshot.autoRenew === true, priceToStore(snapshot, order),
    ]);
    subscriptionId = subscription.id;
    expiresAt = subscription.grant_expires_at;
    // In-app enterprise checkout (/api/device/checkout): auto-assign 1 seat to the purchasing paid member
    // so the buyer can immediately use the app they just paid for (still reassignable in UniHub console).
    if (order.device_checkout_key && order.quantity >= 1) {
      await connection.query(`
        INSERT INTO enterprise_app_seats (account_id, app_id, subscription_id, user_id, assigned_by)
        SELECT a.id, $2, $3, m.user_id, m.user_id
        FROM accounts a
        JOIN enterprise_members m ON m.account_id = a.id AND m.user_id = $4
        WHERE a.id = $1 AND a.kind = 'enterprise' AND m.access_tier = 'paid'
        ON CONFLICT DO NOTHING`, [order.account_id, order.app_id, subscriptionId, order.buyer_user_id]);
    }
    await insertCreditBatch(connection, {
      accountId: order.account_id, appId: order.app_id, sourceType: 'plan_base',
      sourceOrderId: order.id, subscriptionId, grantCycleIndex: 0,
      units: unitsForCredits(rule.baseCredits, order.quantity), expiresAt, suffix: 'base:0',
    });
    await insertCreditBatch(connection, {
      accountId: order.account_id, appId: order.app_id, sourceType: 'plan_bonus',
      sourceOrderId: order.id, subscriptionId, grantCycleIndex: 0,
      units: unitsForCredits(rule.bonusCredits, order.quantity), expiresAt, suffix: 'bonus:0',
    });
  } else {
    const months = rule.validMonths ?? 0;
    const days = rule.validDays ?? 0;
    const { rows: [expiry] } = await connection.query(
      `SELECT statement_timestamp() + make_interval(months => $1, days => $2) AS expires_at`, [months, days],
    );
    expiresAt = expiry.expires_at;
    await insertCreditBatch(connection, {
      accountId: order.account_id, appId: order.app_id, sourceType: 'credit_pack',
      sourceOrderId: order.id, subscriptionId: null, grantCycleIndex: null,
      units: unitsForCredits(rule.packCredits, order.quantity), expiresAt, suffix: 'pack:0',
    });
  }

  const { rows: [fulfilled] } = await connection.query(`
    UPDATE commerce_orders SET status = 'fulfilled' WHERE id = $1 RETURNING *`, [order.id]);
  return mapOrder(fulfilled);
}

export async function requirePurchasableApp(connection, appId) {
  // Serialize charges with app deactivation and shelf publication.
  const app = await connection.query('SELECT id FROM apps WHERE id = $1 AND enabled FOR SHARE', [appId]);
  if (!app.rowCount) throw new BillingError('app_forbidden', 403);
}

export const CREDIT_PACK_DUPLICATE_COOLDOWN_SECONDS = 15;

export async function createCheckout(pool, {
  accountId, userId, region, currency, input, lagoEnabled = false, device = null,
  creditPackCooldownSeconds = CREDIT_PACK_DUPLICATE_COOLDOWN_SECONDS,
}) {
  const normalized = normalizeCheckoutInput(input);
  if (!normalized) throw new BillingError('invalid_checkout', 400);
  return transaction(pool, async (connection) => {
    await connection.query('SELECT id FROM accounts WHERE id = $1 FOR UPDATE', [accountId]);
    if (device) await device.lockForWrite(connection);
    const account = await readPurchaseAccount(connection, accountId, userId, normalized.appId);
    if (!account.canPurchase) throw new BillingError('purchase_forbidden', 403);
    if (account.kind === 'personal' && normalized.quantity !== 1) {
      throw new BillingError('invalid_quantity', 400);
    }
    if (device) {
      const { rows: [original] } = await connection.query(`
        SELECT * FROM commerce_orders WHERE account_id = $1 AND buyer_user_id = $2
          AND app_id = $3 AND device_checkout_key = $4`, [accountId, userId, normalized.appId, device.key]);
      if (original) {
        if (original.commerce_version_id !== normalized.versionId || original.card_tier_id !== normalized.tierId
            || original.quantity !== normalized.quantity || original.order_type === 'upgrade'
            || Boolean(original.snapshot_json.autoRenew) !== normalized.autoRenew) {
          throw new BillingError('idempotency_conflict', 409);
        }
        return { order: mapOrder(original), duplicate: true };
      }
    } else if (normalized.idempotencyKey) {
      const { rows: [original] } = await connection.query(`
        SELECT * FROM commerce_orders WHERE account_id = $1 AND buyer_user_id = $2
          AND app_id = $3 AND portal_checkout_key = $4`, [accountId, userId, normalized.appId, normalized.idempotencyKey]);
      if (original) {
        const sameVersion = normalized.versionId === null || original.commerce_version_id === normalized.versionId;
        if (!sameVersion || original.card_tier_id !== normalized.tierId
            || original.quantity !== normalized.quantity || original.order_type === 'upgrade'
            || Boolean(original.snapshot_json.autoRenew) !== normalized.autoRenew) {
          throw new BillingError('idempotency_conflict', 409);
        }
        const { rows: [currentWallet] } = await connection.query(
          'SELECT available_minor, arrears_minor FROM wallet_accounts WHERE account_id = $1', [accountId],
        );
        return {
          order: mapOrder(original),
          ...(currentWallet ? { wallet: { availableMinor: currentWallet.available_minor, arrearsMinor: currentWallet.arrears_minor } } : {}),
          duplicate: true,
        };
      }
    }
    await requirePurchasableApp(connection, normalized.appId);
    const version = normalized.versionId && !device
      ? await (async () => {
        const { rows: [selected] } = await connection.query(`
          SELECT id, version_code AS "versionCode", app_id AS "appId", account_kind AS "accountKind",
            region, currency, effective_at AS "effectiveAt", cards_snapshot AS "cardsSnapshot"
          FROM commerce_versions WHERE id = $1 AND app_id = $2 AND region = $3`, [normalized.versionId, normalized.appId, region]);
        return selected;
      })()
      : await resolveCommerceVersion(connection, {
        appId: normalized.appId, accountKind: account.kind, region,
      });
    if (device && version?.id !== normalized.versionId) throw new BillingError('offer_changed', 409);
    if (!version || version.accountKind !== account.kind || version.currency !== currency) {
      throw new BillingError('commerce_version_not_found', 404);
    }
    const card = cardFromVersion(version, normalized.tierId);
    if (!card) throw new BillingError('product_not_found', 404);
    const productType = card.productType;
    const expectedOrderType = productType === 'credit_pack' ? 'credit_pack' : normalized.orderType;
    if (productType === 'credit_pack' && normalized.orderType !== 'subscribe' && normalized.orderType !== 'credit_pack') {
      throw new BillingError('invalid_order_type', 400);
    }
    if (productType === 'membership' && normalized.orderType === 'credit_pack') {
      throw new BillingError('invalid_order_type', 400);
    }
    const orderType = expectedOrderType;
    if (orderType === 'renew' || orderType === 'upgrade') {
      throw new BillingError('order_type_requires_stage2c', 409);
    }
    // New expansions must use the subscription endpoint with period proration.
    // The fulfillment worker still supports previously confirmed expansion orders.
    if (orderType === 'seat_expand') throw new BillingError('seat_expansion_required', 409);
    if (orderType === 'subscribe') {
      const pending = await connection.query(`
        SELECT 1 FROM commerce_orders WHERE account_id = $1 AND app_id = $2
          AND order_type = 'subscribe' AND status = 'confirmed' LIMIT 1`, [accountId, normalized.appId]);
      if (pending.rowCount) throw new BillingError('membership_pending', 409);
    }
    if (!device && input.resumePaymentOrderId !== undefined) {
      await consumePendingCheckout(connection, input.resumePaymentOrderId, userId, {
        accountId, appId: normalized.appId, versionId: version.id, tierId: normalized.tierId,
        quantity: normalized.quantity, orderType, autoRenew: normalized.autoRenew,
      });
    }
    const active = await connection.query(`
      SELECT *, period_start <= statement_timestamp() AND period_end > statement_timestamp() AS in_period
      FROM app_subscriptions WHERE account_id = $1 AND app_id = $2 AND status = 'active'
      FOR UPDATE`, [accountId, normalized.appId]);
    const activeSubscription = active.rows[0] ?? null;
    if (orderType === 'subscribe' && activeSubscription) throw new BillingError('subscription_active', 409);
    if (productType === 'credit_pack') {
      checkPackEligibility(card, activeSubscription);
      if (normalized.versionId && !device) {
        // A resumed checkout keeps its quoted price. New purchases must also
        // satisfy the eligibility of the pack that is currently on the shelf.
        const live = await resolveCommerceVersion(connection, { appId: normalized.appId, accountKind: account.kind, region });
        if (live?.id !== version.id) {
          const current = live?.cardsSnapshot.find(item => card.cardId ? item.cardId === card.cardId : item.tierId === card.tierId);
          if (current?.productType !== 'credit_pack') throw new BillingError('product_not_found', 404);
          checkPackEligibility(current, activeSubscription);
        }
      }
    }
    const price = readPrice(card, {
      autoRenew: normalized.autoRenew,
      hasActiveMembership: Boolean(activeSubscription?.in_period),
    });
    if (price === null) throw new BillingError('invalid_product_price', 409);
    const total = price * BigInt(normalized.quantity);
    if (orderType === 'credit_pack' && Number.isFinite(creditPackCooldownSeconds) && creditPackCooldownSeconds > 0) {
      const { rows: [recentPack] } = await connection.query(`
        SELECT id, order_no, status,
          GREATEST(0, CEIL($8 - EXTRACT(EPOCH FROM (statement_timestamp() - created_at))))::int AS retry_after_seconds
        FROM commerce_orders
        WHERE account_id = $1 AND buyer_user_id = $2 AND app_id = $3
          AND order_type = 'credit_pack' AND commerce_version_id = $4 AND card_tier_id = $5
          AND quantity = $6 AND paid_minor = $7
          AND (status = 'confirmed' OR created_at > statement_timestamp() - make_interval(secs => $8))
        ORDER BY created_at DESC LIMIT 1`, [
        accountId, userId, normalized.appId, version.id, normalized.tierId, normalized.quantity, total.toString(), creditPackCooldownSeconds,
      ]);
      if (recentPack) {
        throw new BillingError('duplicate_checkout_cooldown', 409, {
          recentOrderId: recentPack.id,
          recentOrderNo: recentPack.order_no,
          retryAfterSeconds: Math.max(1, Number(recentPack.retry_after_seconds) || 1),
        });
      }
    }
    const { rows: [wallet] } = await connection.query(
      'SELECT * FROM wallet_accounts WHERE account_id = $1 FOR UPDATE', [accountId],
    );
    if (!wallet || wallet.region !== region || wallet.currency !== currency) throw new BillingError('wallet_not_found', 404);
    const available = BigInt(wallet.available_minor);
    if (BigInt(wallet.arrears_minor) > 0n || wallet.frozen_reason || available < total) {
      throw new BillingError('insufficient_funds', 402, {
        amountMinor: total.toString(),
        availableMinor: available.toString(),
        pendingCheckout: {
          accountId, appId: normalized.appId, versionId: version.id, tierId: normalized.tierId,
          quantity: normalized.quantity, orderType, autoRenew: normalized.autoRenew,
        },
      });
    }

    const id = randomUUID();
    const snapshot = {
      appId: normalized.appId,
      accountId,
      accountKind: account.kind,
      region,
      currency,
      versionId: version.id,
      versionCode: version.versionCode,
      card,
      quantity: normalized.quantity,
      unitPriceMinor: price.toString(),
      autoRenew: normalized.autoRenew,
    };
    const { rows: [created] } = await connection.query(`
      INSERT INTO commerce_orders (
        id, order_no, account_id, buyer_user_id, app_id, order_type, commerce_version_id,
        card_tier_id, quantity, region, currency, paid_minor, snapshot_json, status, lago_sync_status,
        device_checkout_key, portal_checkout_key
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, 'confirmed', $14, $15, $16)
      RETURNING *`, [
      id, orderNo(), accountId, userId, normalized.appId, orderType, version.id,
      normalized.tierId, normalized.quantity, region, currency, total.toString(), jsonSafe(snapshot),
      lagoEnabled ? 'pending' : 'skipped', device?.key ?? null, device ? null : (normalized.idempotencyKey ?? null),
    ]);
    const nextAvailable = available - total;
    await connection.query(`
      UPDATE wallet_accounts SET available_minor = $1, updated_at = statement_timestamp()
      WHERE account_id = $2`, [nextAvailable.toString(), accountId]);
    await connection.query(`
      INSERT INTO cash_ledger_entries (
        id, account_id, region, currency, entry_type, delta_minor, balance_after_minor,
        arrears_after_minor, ref_type, ref_id, idempotency_key
      ) VALUES ($1, $2, $3, $4, 'purchase', $5, $6, $7, 'commerce_order', $8, $9)`, [
      randomUUID(), accountId, region, currency, (-total).toString(), nextAvailable.toString(),
      wallet.arrears_minor, id, `purchase:${id}`,
    ]);
    await connection.query(`
      INSERT INTO billing_outbox (id, dedupe_key, topic, payload_json)
      VALUES ($1, $2, 'grant_entitlement', $3::jsonb)`, [
      randomUUID(), `grant:${id}:cycle:0`, JSON.stringify({ orderId: id }),
    ]);
    await fundOrderAndEnqueueInvoice(connection, created, lagoEnabled);
    return { order: mapOrder(created), wallet: { availableMinor: nextAvailable.toString(), arrearsMinor: wallet.arrears_minor } };
  });
}

export async function readOrder(pool, orderId, accountId = null) {
  const { rows: [order] } = await pool.query(`
    SELECT * FROM commerce_orders WHERE id = $1 AND ($2::uuid IS NULL OR account_id = $2)`, [orderId, accountId]);
  return mapOrder(order);
}

export async function listOrders(pool, accountId) {
  const { rows } = await pool.query(
    'SELECT * FROM commerce_orders WHERE account_id = $1 ORDER BY created_at DESC LIMIT 100', [accountId],
  );
  return rows.map(mapOrder);
}

// A completed renewal_notice publishes a message in the portal and device store.
// Use the outbox's unique key to select only this subscription and billing period.
export const renewalNoticeSql = `(
  SELECT b.payload_json->>'reason' FROM billing_outbox b
  WHERE b.topic = 'renewal_notice' AND b.status = 'done'
    AND b.dedupe_key = (CASE
      WHEN s.status = 'active' AND s.auto_renew AND s.period_end > statement_timestamp()
        AND EXISTS (SELECT 1 FROM apps WHERE id = s.app_id AND enabled) THEN 'renewal_notice:'
      WHEN s.status = 'expired' THEN 'reauth:'
    END) || s.id::text || ':' || to_char(s.period_end AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    AND b.payload_json->>'accountId' = s.account_id::text
    AND b.payload_json->>'appId' = s.app_id::text
)`;

export async function listSubscriptions(pool, accountId) {
  const { rows } = await pool.query(`
    SELECT s.*, ${renewalNoticeSql} AS renewal_notice FROM app_subscriptions s WHERE account_id = $1
    ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END, period_end DESC LIMIT 100`, [accountId]);
  return rows.map(mapSubscription);
}

export async function processPendingOutbox(pool, { limit = 20, lagoConfig = null } = {}) {
  const max = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 100) : 20;
  let processed = 0;
  const failed = [];
  const skippedIds = [];
  const pausedTopics = [];
  while (processed + failed.length < max) {
    let row;
    let currentPendingId = null;
    try {
      row = await transaction(pool, async (connection) => {
        const { rows: [pending] } = await connection.query(`
          SELECT * FROM billing_outbox
          WHERE status = 'pending' AND next_retry_at <= statement_timestamp()
            AND NOT (id = ANY($1::uuid[])) AND NOT (topic = ANY($2::text[]))
          ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`, [skippedIds, pausedTopics]);
        if (!pending) return null;
        currentPendingId = pending.id;
        if (pending.topic === 'grant_entitlement') {
          await fulfillOrder(connection, pending.payload_json.orderId);
        } else if (pending.topic !== 'renewal_notice') {
          const handler = outboxHandlers.get(pending.topic);
          if (!handler) throw new Error('outbox_handler_missing');
          const result = await handler(connection, pending.payload_json, { pool, lagoConfig });
          if (result?.status === 'skipped' && !result.terminal) {
            // A disabled integration keeps its durable jobs and retry budget until resumed.
            pausedTopics.push(pending.topic);
            return 'paused';
          }
        }
        await connection.query(`
          UPDATE billing_outbox SET status = 'done', attempts = attempts + 1, last_error = NULL
          WHERE id = $1`, [pending.id]);
        return pending.id;
      });
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 500) : 'outbox_failed';
      if (currentPendingId) skippedIds.push(currentPendingId);
      try {
        if (currentPendingId) {
          await pool.query(`
            UPDATE billing_outbox
            SET attempts = attempts + 1,
                status = CASE WHEN attempts + 1 >= 5 THEN 'dead' ELSE 'pending' END,
                next_retry_at = statement_timestamp() + (LEAST(attempts + 1, 5) * interval '1 minute'),
                last_error = $2
            WHERE id = $1`, [currentPendingId, message]);
        }
      } catch {
        // The worker will retry the durable row on its next invocation.
      }
      failed.push(message);
      continue;
    }
    if (!row) break;
    if (row !== 'paused') processed++;
  }
  return { processed, failed };
}

export { consumePendingCheckout, fundOrderAndEnqueueInvoice, insertCreditBatch, mapOrder, mapSubscription, unitsForCredits };
