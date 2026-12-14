import { randomUUID } from 'node:crypto';
import { isUuid, transaction } from '../database.js';
import { BillingError, sendBillingError } from './errors.js';
import { parseAmountMinor } from './validation.js';

const root = '/api/admin/billing/manual-entries';
const kinds = ['offline', 'gift', 'compensation'];
const invalid = () => { throw new BillingError('invalid_manual_entry', 400); };

function clean(raw, max, required = true) {
  if (typeof raw !== 'string' || /[\u0000-\u001f\u007f]/u.test(raw)) invalid();
  const value = raw.trim();
  if ((required && !value) || value.length > max) invalid();
  return value;
}

function offset(page = '1') {
  if (!/^[1-9]\d{0,5}$/.test(page)) invalid();
  return (Number(page) - 1) * 20;
}

const entryFields = `e.id, e.account_id AS "accountId", e.operator_id AS "operatorId",
  e.kind, e.currency, e.delta_minor::text AS "deltaMinor", e.reason, e.reference,
  e.before_minor::text AS "beforeMinor", e.after_minor::text AS "afterMinor",
  e.reversal_of AS "reversalOf", e.created_at AS "createdAt"`;

async function accounts(pool, { region, currency }, { q = '', page }) {
  const { rows } = await pool.query(`
    SELECT a.id, a.kind, a.name, u.name AS "ownerName", u.email, u.phone,
      w.available_minor::text AS "availableMinor", (w.arrears_minor>0 OR w.frozen_reason IS NOT NULL) AS blocked
    FROM accounts a JOIN users u ON u.id=a.owner_id JOIN wallet_accounts w ON w.account_id=a.id
    WHERE w.region=$1 AND w.currency=$2 AND ($3='' OR a.id::text=lower($3) OR u.id::text=lower($3)
      OR strpos(lower(a.name), lower($3))>0 OR strpos(lower(u.name),lower($3))>0
      OR strpos(lower(u.email),lower($3))>0 OR strpos(u.phone,$3)>0)
    ORDER BY (a.id::text=lower($3)) DESC, (lower(u.email)=lower($3)) DESC, a.name, a.id
    LIMIT 21 OFFSET $4`, [region, currency, clean(q, 254, false), offset(page)]);
  return { accounts: rows.slice(0, 20), hasNext: rows.length > 20 };
}

async function history(pool, { region, currency }, { accountId, page }) {
  if (accountId !== undefined && !isUuid(accountId)) invalid();
  const filter = 'e.region=$1 AND e.currency=$2 AND ($3::uuid IS NULL OR e.account_id=$3)';
  const args = [region, currency, accountId ?? null];
  const { rows } = await pool.query(`
    SELECT ${entryFields}, a.name AS "accountName", a.kind AS "accountKind",
      coalesce(nullif(owner.email,''), nullif(owner.phone,''), nullif(owner.name,''), a.id::text) AS "ownerContact",
      u.name AS "operatorName", u.email AS "operatorEmail",
      b.remaining_minor::text AS "remainingMinor", b.reversal_id AS "reversalId"
    FROM manual_wallet_entries e JOIN accounts a ON a.id=e.account_id JOIN users u ON u.id=e.operator_id
    JOIN users owner ON owner.id=a.owner_id
    LEFT JOIN manual_wallet_balances b ON b.id=e.id
    WHERE ${filter} ORDER BY e.created_at DESC,e.id DESC LIMIT 21 OFFSET $4`, [...args, offset(page)]);
  const { rows: [summary] } = await pool.query(`
    SELECT coalesce(sum(delta_minor) FILTER (WHERE kind='offline'),0)::text AS "offlineMinor",
      coalesce(sum(delta_minor) FILTER (WHERE kind='gift'),0)::text AS "giftMinor",
      coalesce(sum(delta_minor) FILTER (WHERE kind='compensation'),0)::text AS "compensationMinor"
    FROM manual_wallet_entries e WHERE ${filter}`, args);
  return { entries: rows.slice(0, 20), hasNext: rows.length > 20, summary };
}

async function postEntry(pool, { region, currency }, actor, body, reversalOf = null) {
  const accountId = body?.accountId;
  const key = body?.idempotencyKey;
  const expected = parseAmountMinor(body?.expectedBalanceMinor);
  if (!isUuid(accountId) || !isUuid(key) || expected === null || (reversalOf !== null && !isUuid(reversalOf))) invalid();
  const reason = clean(body.reason, 300);
  let kind = body.kind;
  let delta = parseAmountMinor(body.amountMinor);
  let reference = clean(body.reference ?? '', 100, false);
  if (reversalOf === null && (!kinds.includes(kind) || !delta || (kind === 'offline' && !reference))) invalid();
  return transaction(pool, async db => {
    const { rows: [wallet] } = await db.query(`SELECT * FROM wallet_accounts
      WHERE account_id=$1 AND region=$2 AND currency=$3 FOR UPDATE`, [accountId, region, currency]);
    if (!wallet) throw new BillingError('wallet_not_found', 404);
    let source;
    if (reversalOf) {
      const { rows } = await db.query(`SELECT b.*, e.reference
        FROM manual_wallet_balances b JOIN manual_wallet_entries e USING(id)
        WHERE b.id=$1 AND b.account_id=$2`, [reversalOf, accountId]);
      source = rows[0];
      if (!source) throw new BillingError('manual_entry_not_found', 404);
      kind = source.kind;
      delta = -BigInt(source.delta_minor);
      reference = source.reference;
    }
    const { rows: [prior] } = await db.query(`SELECT ${entryFields} FROM manual_wallet_entries e WHERE request_key=$1`, [key]);
    if (prior) {
      if (prior.operatorId !== actor || prior.accountId !== wallet.account_id || prior.kind !== kind
          || prior.reversalOf !== (source?.id ?? null) || prior.reference !== reference
          || prior.deltaMinor !== delta.toString() || prior.beforeMinor !== expected.toString()
          || prior.reason !== reason) throw new BillingError('idempotency_conflict', 409);
      return { entry: prior, duplicate: true };
    }
    if (source && (source.reversal_id || source.remaining_minor !== source.delta_minor)) {
      throw new BillingError('manual_entry_not_reversible', 409);
    }
    if (wallet.frozen_reason !== null || BigInt(wallet.arrears_minor) > 0n) throw new BillingError('manual_wallet_blocked', 409);
    if (BigInt(wallet.available_minor) !== expected) throw new BillingError('wallet_changed', 409);
    const after = expected + delta;
    if (parseAmountMinor(after.toString()) === null) invalid();
    const id = randomUUID();
    const { rows: [entry] } = await db.query(`
      INSERT INTO manual_wallet_entries AS e (id,account_id,operator_id,region,currency,kind,delta_minor,
        before_minor,after_minor,reason,reference,request_key,reversal_of)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
      ON CONFLICT DO NOTHING RETURNING ${entryFields}`,
    [id, accountId, actor, region, currency, kind, delta, expected, after, reason, reference, key, reversalOf]);
    if (!entry) {
      const { rowCount } = await db.query('SELECT 1 FROM manual_wallet_entries WHERE request_key=$1', [key]);
      throw new BillingError(rowCount ? 'idempotency_conflict' : 'duplicate_reference', 409);
    }
    await db.query(`UPDATE wallet_accounts SET available_minor=$2, updated_at=statement_timestamp()
      WHERE account_id=$1`, [accountId, after]);
    await db.query(`
      INSERT INTO cash_ledger_entries (id,account_id,region,currency,entry_type,delta_minor,
        balance_after_minor,arrears_after_minor,ref_type,ref_id,idempotency_key,created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,0,'manual_wallet_entry',$8,$9,statement_timestamp())`,
    [randomUUID(), accountId, region, currency, reversalOf ? 'manual_reversal' : 'manual_' + kind,
      delta, after, id, 'manual:' + id]);
    return { entry, duplicate: false };
  });
}

export function registerManualEntries(app, pool, auth, write, isPlatformOperator, scope) {
  const operator = handler => async (req, reply) => {
    reply.header('cache-control', 'no-store');
    if (!isPlatformOperator(req.auth)) return reply.code(403).send({ error: 'operator_required' });
    try {
      const result = await handler(req);
      return reply.code(result.duplicate === false ? 201 : 200).send(result);
    } catch (error) {
      return sendBillingError(reply, error);
    }
  };
  app.get(root + '/accounts', auth, operator(req => accounts(pool, scope, req.query)));
  app.get(root, auth, operator(req => history(pool, scope, req.query)));
  const options = { ...write, bodyLimit: 8192 };
  app.post(root, options, operator(req => postEntry(pool, scope, req.auth.userId, req.body)));
  app.post(root + '/:id/reverse', options, operator(req => postEntry(pool, scope, req.auth.userId, req.body, req.params.id)));
}
