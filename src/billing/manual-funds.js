import { BillingError } from './errors.js';

// Every debit, return and provider refund runs under the existing wallet row lock.
// Keep the online balance independent of both offline receipts and promotions.
export async function channelBalance(connection, wallet) {
  const { rows: [row] } = await connection.query(`
    SELECT coalesce(sum(remaining_minor),0) AS manual
    FROM manual_wallet_balances WHERE account_id=$1`, [wallet.account_id]);
  const balance = BigInt(wallet.available_minor) - BigInt(row.manual);
  if (balance < 0n) throw new BillingError('manual_balance_mismatch', 409);
  return balance;
}

async function allocate(connection, orderId, event, sources, amount) {
  let promotional = 0n;
  for (const source of sources) {
    if (amount <= 0n) break;
    const remaining = BigInt(source.remaining_minor);
    const used = amount < remaining ? amount : remaining;
    if (source.kind !== 'offline') promotional += used;
    await connection.query(`
      INSERT INTO manual_wallet_allocations (entry_id, order_id, event, amount_minor)
      VALUES ($1,$2,$3,$4)`, [source.id, orderId, event, event === 'purchase' ? used : -used]);
    amount -= used;
  }
  return promotional;
}

export async function applyManualFunds(connection, order) {
  const price = BigInt(order.paid_minor);
  if (!price) return;
  const { rows } = await connection.query(`
    SELECT id, kind, remaining_minor FROM manual_wallet_balances
    WHERE account_id=$1 AND remaining_minor>0
    ORDER BY (kind='offline'), created_at, id`, [order.account_id]);
  const promo = await allocate(connection, order.id, 'purchase', rows, price);
  if (!promo) return;
  // paid_minor remains the gross wallet debit for subscription proration.
  order.promotional_minor = promo.toString();
  if (promo === price) order.lago_sync_status = 'skipped';
  await connection.query(`UPDATE commerce_orders SET promotional_minor=$2, lago_sync_status=$3
    WHERE id=$1`, [order.id, order.promotional_minor, order.lago_sync_status]);
}

export async function restoreManualFunds(connection, oldOrder, event, amount) {
  const { rows } = await connection.query(`
    SELECT e.id, e.kind, sum(a.amount_minor) AS remaining_minor
    FROM manual_wallet_allocations a JOIN manual_wallet_entries e ON a.entry_id=e.id
    WHERE a.order_id=$1 AND e.account_id=$2
    GROUP BY e.id HAVING sum(a.amount_minor)>0
    ORDER BY (e.kind='offline'), e.created_at, e.id`, [oldOrder.id, oldOrder.account_id]);
  await allocate(connection, oldOrder.id, event, rows, amount);
}
