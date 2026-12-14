import { randomUUID } from 'node:crypto';
import { BillingError } from '../billing/errors.js';
import { registerOutboxHandler } from '../billing/orders.js';
import { transaction } from '../database.js';
import { lagoApiRoot, readLagoEnabled } from './runtime-controls.js';

async function requestJson(url, method, headers, body) {
  const res = await fetch(url, {
    method, redirect: 'error', signal: AbortSignal.timeout(15_000),
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    // Preserve the recoverable code without persisting arbitrary upstream text or credentials.
    const code = text.includes('add_on_not_found') ? ' add_on_not_found' : '';
    throw new Error(`Lago HTTP ${res.status}${code}`);
  }
  return json;
}

function buildInvoice(order, addOnCode) {
  const total = BigInt(order.paid_minor);
  const count = BigInt(order.quantity);
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('lago_invoice_amount_out_of_range');
  const unit = total / count;
  const remainder = total % count;
  const fee = (units, cents) => ({
    add_on_code: addOnCode, description: order.order_no,
    units: Number(units), unit_amount_cents: Number(cents),
    invoice_display_name: `${order.snapshot_json?.card?.display?.name ?? order.card_tier_id} (${order.order_no})`,
  });
  // Prorated seat expansions need not divide evenly into whole cents.
  const fees = [fee(count - remainder, unit)];
  if (remainder) fees.push(fee(remainder, unit + 1n));
  return { invoice: {
    external_customer_id: order.account_id, purchase_order_number: order.order_no,
    currency: order.currency, skip_psp: true, fees,
  } };
}

async function findOrCreateInvoice(baseUrl, headers, order, addOnCode, invoicePayload) {
  // A previous POST may have reached Lago even if its response never reached UniHub.
  const result = await requestJson(`${baseUrl}/invoices?purchase_order_number=${encodeURIComponent(order.order_no)}`, 'GET', headers);
  if (!Array.isArray(result?.invoices) || result.invoices.length > 1
      || (result.meta?.total_count != null && Number(result.meta.total_count) !== result.invoices.length)) {
    throw new Error('lago_invoice_lookup_ambiguous');
  }
  if (result.invoices.length) {
    const [invoice] = result.invoices;
    if (invoice.purchase_order_number !== order.order_no || invoice.customer?.external_id !== order.account_id
        || invoice.invoice_type !== 'one_off' || invoice.status === 'voided'
        || invoice.currency !== order.currency || String(invoice.total_amount_cents) !== String(order.paid_minor)) {
      throw new Error('lago_invoice_mismatch');
    }
    return { invoice };
  }

  await requestJson(`${baseUrl}/customers`, 'POST', headers, {
    customer: {
      external_id: order.account_id,
      currency: order.currency,
      name: `UniHub Account ${order.account_id.slice(0, 8)}`,
    },
  });
  try {
    return await requestJson(`${baseUrl}/invoices`, 'POST', headers, invoicePayload);
  } catch (invErr) {
    if (!(invErr instanceof Error && invErr.message.includes('add_on_not_found'))) {
      throw invErr;
    }
    try {
      await requestJson(`${baseUrl}/add_ons`, 'POST', headers, {
        add_on: {
          name: order.snapshot_json?.card?.display?.name ?? order.card_tier_id,
          invoice_display_name: order.snapshot_json?.card?.display?.name ?? order.card_tier_id,
          code: addOnCode,
          amount_cents: Math.max(1, invoicePayload.invoice.fees[0].unit_amount_cents),
          amount_currency: order.currency,
          description: `UniHub catalog item ${order.card_tier_id}`,
        },
      });
    } catch (addOnErr) {
      if (!(addOnErr instanceof Error && addOnErr.message.startsWith('Lago HTTP 422'))) {
        throw addOnErr;
      }
    }
    return await requestJson(`${baseUrl}/invoices`, 'POST', headers, invoicePayload);
  }
}

function verifyReceipt(invoice, order, id) {
  if (!invoice || (invoice.lago_id != null && invoice.lago_id !== id)
      || (invoice.currency != null && invoice.currency !== order.currency)
      || (invoice.total_amount_cents != null && String(invoice.total_amount_cents) !== String(order.paid_minor))
      || (invoice.customer?.external_id != null && invoice.customer.external_id !== order.account_id)
      || (invoice.purchase_order_number != null && invoice.purchase_order_number !== order.order_no)) {
    throw new Error('lago_invoice_mismatch');
  }
}

export async function syncOrderToLago(pool, orderId, lagoConfig = {}) {
  const result = await transaction(pool, async connection => {
    // Serialize manual retries with the outbox worker for this order only.
    const { rows: [order] } = await connection.query(
      'SELECT * FROM commerce_orders WHERE id = $1 FOR NO KEY UPDATE', [orderId],
    );
    if (!order) throw new BillingError('order_not_found', 404);
    const cash = BigInt(order.paid_minor) - BigInt(order.promotional_minor ?? 0);
    if (cash === 0n) {
      // Jobs queued for a free order by an older version are complete, even when Lago is disabled.
      if (order.lago_sync_status === 'synced') {
        return { status: 'synced', duplicate: true, orderId, lagoInvoiceId: order.lago_invoice_id };
      }
      await connection.query("UPDATE commerce_orders SET lago_sync_status='skipped' WHERE id=$1 AND lago_sync_status<>'skipped'", [orderId]);
      return { status: 'skipped', terminal: true, orderId };
    }
    order.paid_minor = cash.toString();
    if (!await readLagoEnabled(connection, lagoConfig)) return { status: 'skipped', orderId };
    const { rows: [existing] } = await connection.query('SELECT * FROM lago_sync_records WHERE order_id = $1', [orderId]);
    if (existing?.status === 'synced') {
      return { status: 'synced', duplicate: true, orderId, lagoInvoiceId: existing.lago_invoice_id };
    }

    const headers = { authorization: `Bearer ${lagoConfig.apiKey}` };
    const baseUrl = lagoApiRoot(lagoConfig);
    const addOnCode = `unihub:${order.card_tier_id}`;
    let invoicePayload = existing?.payload_json ?? {};
    let invRes = existing?.response_json?.invRes;
    let lagoInvoiceId = existing?.lago_invoice_id ?? null;
    let putRes;
    let error;
    try {
      if (!lagoInvoiceId) {
        invoicePayload = buildInvoice(order, addOnCode);
        invRes = await findOrCreateInvoice(baseUrl, headers, order, addOnCode, invoicePayload);
        lagoInvoiceId = invRes?.invoice?.lago_id ?? invRes?.invoice?.id ?? invRes?.lago_id ?? null;
        if (!lagoInvoiceId) throw new Error('Lago response missing invoice lago_id');
      }
      const invoice = invRes?.invoice ?? invRes;
      verifyReceipt(invoice, order, lagoInvoiceId);
      if (invoice.total_amount_cents == null || !invoice.currency || invoice.status === 'voided') {
        throw new Error('lago_invoice_unconfirmed');
      }
      putRes = invoice.payment_status === 'succeeded'
        ? invRes
        : await requestJson(`${baseUrl}/invoices/${encodeURIComponent(lagoInvoiceId)}`, 'PUT', headers, {
          invoice: { payment_status: 'succeeded' },
        });
      verifyReceipt(putRes?.invoice, order, lagoInvoiceId);
      if (putRes.invoice.payment_status !== 'succeeded') throw new Error('lago_payment_unconfirmed');
    } catch (err) {
      error = err;
    }
    // Commit the invoice receipt even if the subsequent payment update failed.
    const status = error ? 'failed' : 'synced';
    await connection.query(`
      INSERT INTO lago_sync_records (
        id, order_id, lago_customer_id, lago_invoice_id, status, payload_json, response_json, last_error, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, statement_timestamp())
      ON CONFLICT (order_id) DO UPDATE SET
        lago_invoice_id = EXCLUDED.lago_invoice_id, status = EXCLUDED.status, payload_json = EXCLUDED.payload_json,
        response_json = EXCLUDED.response_json, last_error = EXCLUDED.last_error, updated_at = statement_timestamp()`, [
      randomUUID(), order.id, order.account_id, lagoInvoiceId, status,
      JSON.stringify(invoicePayload), JSON.stringify({ invRes, putRes }), error ? error.message.slice(0, 500) : null,
    ]);
    await connection.query(
      'UPDATE commerce_orders SET lago_invoice_id = $1, lago_sync_status = $2 WHERE id = $3',
      [lagoInvoiceId, status, order.id],
    );
    return error ? { error } : { status, duplicate: false, orderId, lagoInvoiceId };
  });
  if (result.error) throw result.error;
  return result;
}

registerOutboxHandler('lago_invoice_sync', async (_connection, payload, { pool, lagoConfig }) => {
  return syncOrderToLago(pool, payload.orderId, lagoConfig);
});
