import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import pg from 'pg';
import { migrateDatabase } from '../src/database.js';
import {
  readSuppliersDashboard, runSupplierMonitoringCycle, updateSupplierAlertSettings,
} from '../src/suppliers/service.js';

test('a skipped supplier email retries once after settings are saved, respecting silence and delivery cooldown', async t => {
  const connectionString = process.env.UNIHUB_TEST_DATABASE_URL;
  assert.ok(connectionString);
  const control = new pg.Pool({ connectionString });
  const schema = 'supplier_delivery_' + randomBytes(8).toString('hex');
  await control.query('CREATE SCHEMA ' + schema);
  const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema });
  t.after(async () => {
    await pool.end();
    try { await control.query('DROP SCHEMA ' + schema + ' CASCADE'); }
    finally { await control.end(); }
  });
  await migrateDatabase(pool, 'cn', 'CNY');
  const supplierId = randomUUID();
  await pool.query(`INSERT INTO supplier_accounts
    (id, slug, name, category, subtype, collector_type, anchor_balance, critical_threshold, warn_threshold)
    VALUES ($1,'test-supplier','Test','llm','llm_model','ledger_deduction',5,10,20)`, [supplierId]);
  const sessionKey = randomBytes(32);
  const event = async () => (await pool.query('SELECT * FROM supplier_alert_events WHERE supplier_id=$1', [supplierId])).rows[0];
  const sync = (options = {}) => runSupplierMonitoringCycle(pool, { supplierId, sessionKey, ...options });
  const first = new Date(Date.now() - 60_000);
  await sync({ now: first });
  assert.equal((await event()).delivery_status, 'skipped_unconfigured');
  let attempts = 0;
  const transport = async () => { attempts++; };
  await updateSupplierAlertSettings(pool, { sessionKey, input: { senderAddress: 'sender@example.test' } });
  await pool.query("UPDATE supplier_alert_events SET status='acked', acked_at=now() WHERE supplier_id=$1", [supplierId]);
  await sync({ sendMailTransport: transport });
  assert.equal(attempts, 0);
  await pool.query("UPDATE supplier_alert_events SET status='active', acked_at=NULL WHERE supplier_id=$1", [supplierId]);
  const before = await readSuppliersDashboard(pool);
  const now = new Date(Date.now() + 1000);
  await Promise.all([1, 2].map(() => sync({ now, sendMailTransport: transport })));
  assert.equal(attempts, 1);
  assert.equal(before.summary.unsentActiveAlertCount, 1);
  assert.equal((await event()).delivery_status, 'sent');
  assert.equal((await readSuppliersDashboard(pool)).summary.unsentActiveAlertCount, 0);
  await updateSupplierAlertSettings(pool, { sessionKey, input: { senderName: 'Changed' } });
  await sync({ now: new Date(+now + 10_000), sendMailTransport: transport });
  assert.equal(attempts, 1);
  await sync({
    now: new Date(+now + 121 * 60_000),
    sendMailTransport: async () => {
      attempts++;
      await pool.query("UPDATE supplier_alert_events SET status='acked', acked_at=now() WHERE supplier_id=$1", [supplierId]);
    },
  });
  assert.equal(attempts, 2);
  assert.equal((await event()).status, 'acked');
  assert.equal((await event()).delivery_status, 'sent');
});
