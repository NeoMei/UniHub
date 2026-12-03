import { createDeviceKeyHandlers } from './gateway/keys.js';
import { requireDeviceGrant } from './device-auth.js';
import { normalizeActivityUsage, productProviderForApp } from './product-provider.js';

export function registerDeviceAccountActivity(app, pool, { region, currency, routerAdminConfig }) {
  const auth = { preHandler: requireDeviceGrant(pool) };
  if (!app.hasContentTypeParser('application/x-www-form-urlencoded')) {
    app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_request, body, done) => done(null, Object.fromEntries(new URLSearchParams(body))));
  }
  const keys = createDeviceKeyHandlers(pool, { region, currency, routerAdminConfig });
  app.get('/api/device/keys', auth, keys.listKeys);
  app.delete('/api/device/keys/:keyId', auth, keys.revokeKey);
  app.post('/api/device/keys', auth, (request, reply) => {
    request.body = { name: request.body?.name, appId: request.deviceGrant.appId };
    return keys.createKey(request, reply);
  });
  app.post('/api/device/keys/:keyId/rotate', auth, (request, reply) => keys.rotateKey(request, reply));
  app.get('/api/device/activity', auth, async request => {
    const { accountId, appId, appName, provider, userId } = request.deviceGrant;
    const resolvedProvider = provider ?? productProviderForApp({ id: appId, name: appName });
    const { rows: holds } = await pool.query(`SELECT id, request_id AS "requestId", status, authorized_units AS "authorizedUnits",
      settled_units AS "settledUnits", actual_usage_json AS usage, created_at AS "createdAt", settled_at AS "settledAt"
      FROM credit_holds WHERE account_id = $1 AND app_id = $2 AND user_id = $3 ORDER BY created_at DESC, id DESC LIMIT 200`, [accountId, appId, userId]);
    const ids = holds.map(row => row.id);
    const { rows: entries } = ids.length ? await pool.query(`SELECT ref_id AS "holdId", entry_type AS "entryType", delta_available_units AS "deltaAvailable",
      delta_settled_units AS "deltaSettled", delta_held_units AS "deltaHeld", delta_expired_units AS "deltaExpired", created_at AS "createdAt"
      FROM credit_ledger_entries WHERE account_id = $1 AND app_id = $2 AND ref_id = ANY($3::text[]) ORDER BY created_at ASC`, [accountId, appId, ids]) : { rows: [] };
    const { rows: cash } = await pool.query(`SELECT l.entry_type AS type, sum(l.delta_minor)::text AS "deltaMinor"
      FROM cash_ledger_entries l
      LEFT JOIN commerce_orders o ON l.ref_type = 'commerce_order' AND l.ref_id = o.id
      LEFT JOIN payment_orders p ON l.ref_type = 'payment_order' AND l.ref_id = p.id
      LEFT JOIN payment_orders refunded ON l.ref_type = 'refund_order' AND l.ref_id = refunded.id
      LEFT JOIN subscription_upgrades u ON l.ref_type = 'upgrade_record' AND l.ref_id = u.id
      LEFT JOIN commerce_orders returned ON u.old_order_id = returned.id
      WHERE l.account_id = $1 AND ((o.buyer_user_id = $2 AND o.app_id = $3) OR (p.initiator_user_id = $2 AND p.device_app_id = $3) OR (returned.buyer_user_id = $2 AND returned.app_id = $3) OR (refunded.initiator_user_id = $2 AND refunded.device_app_id = $3))
      GROUP BY l.entry_type`, [accountId, userId, appId]);
    const ledgerEntries = entries.map(row => ({ ...row, deltaAvailable: row.deltaAvailable.toString(), deltaSettled: row.deltaSettled.toString(), deltaHeld: row.deltaHeld.toString(), deltaExpired: row.deltaExpired.toString() }));
    const usage = holds.map(row => ({ ...row, usage: normalizeActivityUsage(row.usage), authorizedUnits: row.authorizedUnits.toString(), settledUnits: row.settledUnits.toString(), entries: ledgerEntries.filter(entry => entry.holdId === row.id) }));
    const charged = cash.filter(row => row.type !== 'recharge' && !row.deltaMinor.startsWith('-')).reduce((sum, row) => sum + BigInt(row.deltaMinor), 0n);
    const spent = cash.filter(row => row.deltaMinor.startsWith('-')).reduce((sum, row) => sum + BigInt(row.deltaMinor), 0n);
    const toppedUp = cash.filter(row => row.type === 'recharge' && !row.deltaMinor.startsWith('-')).reduce((sum, row) => sum + BigInt(row.deltaMinor), 0n);
    return { accountId, appId, provider: resolvedProvider, summary: { calls: usage.length, settled: usage.filter(row => row.status === 'settled').length, currency, charged: charged.toString(), spent: (-spent).toString(), toppedUp: toppedUp.toString() }, entries: usage };
  });
}
