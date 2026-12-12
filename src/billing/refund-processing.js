import { randomUUID } from 'node:crypto';
import { reverseAffiliateCommissionOnRefund } from '../affiliates/ledger.js';
import { transaction } from '../database.js';
import { queryProviderRefund, refundProviderPayment, refundRequestNo } from '../payments/providers.js';

const stripeReplayWindowMs = 23 * 60 * 60 * 1000;

export async function reserveRefundRequest(connection, { payment, wallet, amount, cleanKey, requestNo, refundedBeforeMinor }) {
  const { rows: [request] } = await connection.query(`
    INSERT INTO refund_requests (
      id, payment_order_id, account_id, provider, provider_trade_no, request_no,
      idempotency_key, amount_minor, status, refunded_before_minor
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'processing', $9) RETURNING *`, [
    randomUUID(), payment.id, payment.account_id, payment.provider, payment.provider_trade_no,
    requestNo, cleanKey, amount.toString(), refundedBeforeMinor.toString(),
  ]);
  const { rows: [updatedWallet] } = await connection.query(`
    UPDATE wallet_accounts SET available_minor = available_minor - $1,
      refund_pending_minor = refund_pending_minor + $1, updated_at = statement_timestamp()
    WHERE account_id = $2 RETURNING *`, [amount.toString(), wallet.account_id]);
  const { rows: [updatedPayment] } = await connection.query(`
    UPDATE payment_orders SET refundable_minor = refundable_minor - $1 WHERE id = $2 RETURNING *`,
    [amount.toString(), payment.id]);
  return { request, wallet: updatedWallet, payment: updatedPayment };
}

export async function applyRefundProviderResult(pool, requestId, providerResult, { scheduled = false } = {}) {
  return transaction(pool, async (connection) => {
    const { rows: [request] } = await connection.query('SELECT * FROM refund_requests WHERE id = $1 FOR UPDATE', [requestId]);
    if (!request || ['succeeded', 'failed'].includes(request.status)) return null;
    const { rows: [payment] } = await connection.query('SELECT * FROM payment_orders WHERE id = $1 FOR UPDATE', [request.payment_order_id]);
    const { rows: [wallet] } = await connection.query('SELECT * FROM wallet_accounts WHERE account_id = $1 FOR UPDATE', [request.account_id]);
    if (['processing', 'abnormal'].includes(providerResult.status)) {
      const { rows: [updated] } = await connection.query(`
        UPDATE refund_requests SET status = $2, provider_refund_id = $3,
          next_poll_at = CASE WHEN $4 THEN next_poll_at ELSE statement_timestamp() END,
          updated_at = statement_timestamp() WHERE id = $1 RETURNING *`,
        [requestId, providerResult.status, providerResult.providerRefundId ?? request.provider_refund_id, scheduled]);
      return { outcome: providerResult.status, request: updated, payment, wallet };
    }
    const amount = BigInt(request.amount_minor);
    const pending = BigInt(wallet.refund_pending_minor);
    if (pending < amount) throw new Error('Refund reservation exceeds wallet pending balance');
    const nextPending = pending - amount;
    if (providerResult.status === 'failed') {
      const arrears = BigInt(wallet.arrears_minor);
      const arrearsApplied = arrears < amount ? arrears : amount;
      const availableIncrease = amount - arrearsApplied;
      const nextArrears = arrears - arrearsApplied;
      const nextFrozen = nextArrears === 0n ? null : wallet.frozen_reason ?? 'arrears';
      await connection.query(`
        UPDATE wallet_accounts SET available_minor = available_minor + $1, arrears_minor = $2,
          frozen_reason = $3, refund_pending_minor = $4, updated_at = statement_timestamp() WHERE account_id = $5`,
        [availableIncrease.toString(), nextArrears.toString(), nextFrozen, nextPending.toString(), wallet.account_id]);
      if (payment.status !== 'chargeback') {
        await connection.query(`
          UPDATE payment_orders SET refundable_minor = refundable_minor + $1,
            status = 'succeeded' WHERE id = $2`, [amount.toString(), payment.id]);
      }
      const { rows: [updated] } = await connection.query(`
        UPDATE refund_requests SET status = 'failed', last_error = $2, updated_at = statement_timestamp()
        WHERE id = $1 RETURNING *`, [request.id, 'Provider refund closed, failed or canceled']);
      const { rows: [updatedWallet] } = await connection.query('SELECT * FROM wallet_accounts WHERE account_id = $1', [wallet.account_id]);
      const { rows: [updatedPayment] } = await connection.query('SELECT * FROM payment_orders WHERE id = $1', [payment.id]);
      return { outcome: 'failed', request: updated, payment: updatedPayment, wallet: updatedWallet };
    }
    await connection.query(
      'UPDATE wallet_accounts SET refund_pending_minor = $1, updated_at = statement_timestamp() WHERE account_id = $2',
      [nextPending.toString(), wallet.account_id]);
    const { rows: [updated] } = await connection.query(`
      UPDATE refund_requests SET status = 'succeeded', provider_refund_id = $2,
        updated_at = statement_timestamp() WHERE id = $1 RETURNING *`,
      [request.id, providerResult.providerRefundId ?? request.provider_refund_id]);
    const { rowCount: remaining } = await connection.query(
      "SELECT 1 FROM refund_requests WHERE payment_order_id = $1 AND status IN ('processing', 'abnormal')", [payment.id]);
    const paymentStatus = payment.status === 'chargeback' ? 'chargeback'
      : BigInt(payment.refundable_minor) === 0n && remaining === 0 ? 'refunded' : 'succeeded';
    const { rows: [updatedPayment] } = await connection.query(
      'UPDATE payment_orders SET status = $1 WHERE id = $2 RETURNING *', [paymentStatus, payment.id]);
    await connection.query(`
      INSERT INTO cash_ledger_entries (
        id, account_id, region, currency, entry_type, delta_minor,
        balance_after_minor, arrears_after_minor, ref_type, ref_id, idempotency_key
      ) VALUES ($1, $2, $3, $4, 'original_refund', $5, $6, $7, 'refund_order', $8, $9)`, [
      randomUUID(), wallet.account_id, payment.region, payment.currency, (-amount).toString(),
      wallet.available_minor, wallet.arrears_minor, payment.id, `refund:${payment.id}:${request.idempotency_key}`,
    ]);
    await reverseAffiliateCommissionOnRefund(connection, {
      paymentOrderId: payment.id,
      refundAmountMinor: amount,
      idempotencyKey: `refund:${payment.id}:${request.idempotency_key}`,
    });
    const { rows: [updatedWallet] } = await connection.query('SELECT * FROM wallet_accounts WHERE account_id = $1', [wallet.account_id]);
    return { outcome: 'succeeded', request: updated, payment: updatedPayment, wallet: updatedWallet };
  });
}

export async function processRefundRequests(pool, { paymentConfig = {}, limit = 25, pollIntervalMs = 5000 } = {}) {
  const { rows: candidates } = await pool.query(`
    SELECT r.*, p.amount_minor AS payment_amount_minor, p.currency
    FROM refund_requests r JOIN payment_orders p ON p.id = r.payment_order_id
    WHERE r.status IN ('processing', 'abnormal') AND r.next_poll_at <= statement_timestamp()
    ORDER BY r.next_poll_at, r.created_at, r.id LIMIT $1`, [limit]);
  const result = { processed: 0, succeeded: 0, failed: 0, processing: 0, abnormal: 0, errors: 0 };
  for (const candidate of candidates) {
    const nextPollAt = new Date(Date.now() + pollIntervalMs);
    await pool.query(`
      UPDATE refund_requests SET poll_attempts = poll_attempts + 1,
        next_poll_at = $2, updated_at = statement_timestamp() WHERE id = $1`, [candidate.id, nextPollAt]);
    let providerResult;
    try {
      providerResult = await queryProviderRefund(candidate.provider, paymentConfig, {
        providerTradeNo: candidate.provider_trade_no, providerRefundId: candidate.provider_refund_id,
        paymentOrderId: candidate.payment_order_id, amountMinor: BigInt(candidate.amount_minor),
        totalMinor: BigInt(candidate.payment_amount_minor), currency: candidate.currency, requestNo: candidate.request_no,
      });
      if (providerResult.status === 'not_found') {
        if (refundRequestNo(candidate.payment_order_id, candidate.idempotency_key) !== candidate.request_no) {
          throw new Error('Persisted refund request number mismatch');
        }
        const stripeAge = Date.now() - new Date(candidate.created_at).getTime();
        if (candidate.provider === 'stripe' && (!Number.isFinite(stripeAge) || stripeAge > stripeReplayWindowMs)) {
          providerResult = { status: 'abnormal', requestNo: candidate.request_no };
        } else {
          providerResult = await refundProviderPayment(candidate.provider, paymentConfig, {
            paymentOrderId: candidate.payment_order_id, providerTradeNo: candidate.provider_trade_no,
            amountMinor: BigInt(candidate.amount_minor), totalMinor: BigInt(candidate.payment_amount_minor),
            refundedBeforeMinor: BigInt(candidate.refunded_before_minor), currency: candidate.currency,
            idempotencyKey: candidate.idempotency_key,
          });
        }
      }
    } catch {
      result.errors += 1;
      continue;
    }
    const applied = await applyRefundProviderResult(pool, candidate.id, providerResult, { scheduled: true });
    if (!applied) continue;
    result[applied.outcome] += 1;
    if (['succeeded', 'failed'].includes(applied.outcome)) result.processed += 1;
  }
  return result;
}
