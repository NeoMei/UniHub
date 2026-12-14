import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { migrateDatabase } from '../src/database.js';

test('supplier migrations only replace the collector check on the current schema table', async (t) => {
  const connectionString = process.env.UNIHUB_TEST_DATABASE_URL;
  assert.ok(connectionString, 'set UNIHUB_TEST_DATABASE_URL to a dedicated PostgreSQL test database');
  const control = new pg.Pool({ connectionString });
  const schemas = ['first', 'second'].map(prefix => prefix + randomUUID().replaceAll('-', ''));
  const pools = [];
  t.after(async () => {
    for (const pool of pools) await pool.end();
    try {
      for (const schema of schemas) await control.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE');
    } finally {
      await control.end();
    }
  });
  for (const schema of schemas) {
    await control.query('CREATE SCHEMA ' + schema);
    const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema });
    pools.push(pool);
    await migrateDatabase(pool, 'cn', 'CNY');
  }
  for (const pool of pools) {
    const { rows } = await pool.query(`
      SELECT pg_get_constraintdef(oid) AS rule FROM pg_constraint
      WHERE conrelid = 'supplier_accounts'::regclass AND conname = 'supplier_accounts_collector_type_check'`);
    assert.equal(rows.length, 1);
    assert.match(rows[0].rule, /zhipu_official/);
    assert.match(rows[0].rule, /aistudio_daily_quota/);
  }
});
