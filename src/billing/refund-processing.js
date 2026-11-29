import { randomUUID } from 'node:crypto';
import { transaction } from '../database.js';
import { queryProviderRefund } from '../payments/providers.js';

export async function reserveRefundRequest(connection, { payment, wallet, amount, cleanKey, providerResult }) {
  const { rows: [request] } = await connection.query(`
    INSERT INTO refund_requests (
      id, payment_order_id, account_id, provider, provider_trade_no, request_no,
      idempotency_key, amount_minor, status, provider_refund_id
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'processing', $9)
    RETURNING *`, [
    randomUUID(), payment.id, payment.account_id, payment.provider, payment.provider_trade_no,
    providerResult.requestNo, cleanKey, amount.toString(), providerResult.providerRefundId ?? null,
  ]);
  const nextAvailable = BigInt(wallet.available_minor) - amount;
  const nextPending = BigInt(wallet.refund_pending_minor) + amount;
  const { rows: [updatedWallet] } = await connection.query(`
    UPDATE wallet_accounts
    SET available_minor = $1, refund_pending_minor = $2, updated_at = statement_timestamp()
    WHERE account_id = $3 RETURNING *`, [nextAvailable.toString(), nextPending.toString(), wallet.account_id]);
  const nextRefundable = BigInt(payment.refundable_minor) - amount;
  const { rows: [updatedPayment] } = await connection.query(`
    UPDATE payment_orders SET refundable_minor = $1 WHERE id = $2 RETURNING *`,
    [nextRefundable.toString(), payment.id]);
  return { request, wallet: updatedWallet, payment: updatedPayment };
}

export async function processRefundRequests(pool, { paymentConfig = {}, limit = 25 } = {}) {
  const { rows: candidates } = await pool.query(`
    SELECT r.*, p.amount_minor AS payment_amount_minor, p.currency
    FROM refund_requests r JOIN payment_orders p ON p.id = r.payment_order_id
    WHERE r.status = 'processing' ORDER BY r.created_at, r.id LIMIT $1`, [limit]);
  const result = { processed: 0, succeeded: 0, failed: 0, processing: 0, errors: 0 };
  for (const candidate of candidates) {
    let providerResult;
    try {
      providerResult = await queryProviderRefund(candidate.provider, paymentConfig, {
        providerTradeNo: candidate.provider_trade_no,
        amountMinor: BigInt(candidate.amount_minor),
        totalMinor: BigInt(candidate.payment_amount_minor),
        currency: candidate.currency,
        requestNo: candidate.request_no,
      });
    } catch {
      result.errors += 1;
      continue;
    }
    if (providerResult.status === 'processing') {
      result.processing += 1;
      continue;
    }
    const outcome = await transaction(pool, async (connection) => {
      const { rows: [request] } = await connection.query(
        'SELECT * FROM refund_requests WHERE id = $1 FOR UPDATE', [candidate.id],
      );
      if (!request || request.status !== 'processing') return null;
      const { rows: [payment] } = await connection.query(
        'SELECT * FROM payment_orders WHERE id = $1 FOR UPDATE', [request.payment_order_id],
      );
      const { rows: [wallet] } = await connection.query(
        'SELECT * FROM wallet_accounts WHERE account_id = $1 FOR UPDATE', [request.account_id],
      );
      const amount = BigInt(request.amount_minor);
      const pending = BigInt(wallet.refund_pending_minor);
      if (pending < amount) throw new Error('Refund reservation exceeds wallet pending balance');
      const nextPending = pending - amount;
      if (providerResult.status === 'failed') {
        const nextAvailable = BigInt(wallet.available_minor) + amount;
        await connection.query(`
          UPDATE wallet_accounts
          SET available_minor = $1, refund_pending_minor = $2, updated_at = statement_timestamp()
          WHERE account_id = $3`, [nextAvailable.toString(), nextPending.toString(), wallet.account_id]);
        if (payment.status !== 'chargeback') {
          const nextRefundable = BigInt(payment.refundable_minor) + amount;
          await connection.query(
            "UPDATE payment_orders SET refundable_minor = $1, status = 'succeeded' WHERE id = $2",
            [nextRefundable.toString(), payment.id],
          );
        }
        await connection.query(`
          UPDATE refund_requests SET status = 'failed', last_error = $2, updated_at = statement_timestamp()
          WHERE id = $1`, [request.id, 'Provider refund closed or abnormal']);
        return 'failed';
      }
      await connection.query(
        'UPDATE wallet_accounts SET refund_pending_minor = $1, updated_at = statement_timestamp() WHERE account_id = $2',
        [nextPending.toString(), wallet.account_id],
      );
      await connection.query(`
        UPDATE refund_requests
        SET status = 'succeeded', provider_refund_id = $2, updated_at = statement_timestamp() WHERE id = $1`,
        [request.id, providerResult.providerRefundId ?? request.provider_refund_id],
      );
      const { rowCount: remaining } = await connection.query(
        "SELECT 1 FROM refund_requests WHERE payment_order_id = $1 AND status = 'processing'", [payment.id],
      );
      const paymentStatus = payment.status === 'chargeback' ? 'chargeback'
        : BigInt(payment.refundable_minor) === 0n && remaining === 0 ? 'refunded' : 'succeeded';
      await connection.query('UPDATE payment_orders SET status = $1 WHERE id = $2', [paymentStatus, payment.id]);
      await connection.query(`
        INSERT INTO cash_ledger_entries (
          id, account_id, region, currency, entry_type, delta_minor,
          balance_after_minor, arrears_after_minor, ref_type, ref_id, idempotency_key
        ) VALUES ($1, $2, $3, $4, 'original_refund', $5, $6, $7, 'refund_order', $8, $9)`, [
        randomUUID(), wallet.account_id, payment.region, payment.currency, (-amount).toString(),
        wallet.available_minor, wallet.arrears_minor, payment.id,
        `refund:${payment.id}:${request.idempotency_key}`,
      ]);
      return 'succeeded';
    });
    if (outcome) {
      result.processed += 1;
      result[outcome] += 1;
    }
  }
  return result;
}
