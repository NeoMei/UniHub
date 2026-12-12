import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { readConfig } from '../config.js';
import { migrateDatabase } from '../database.js';
import { seedLLMRouter } from './llmrouter.js';

const config = readConfig(process.env);
const pool = new pg.Pool({ connectionString: config.databaseUrl, connectionTimeoutMillis: 5000 });

try {
  await migrateDatabase(pool, config.region, config.currency);

  const operatorSubject = [...config.operatorSubjects][0] ?? 'bootstrap-operator';
  const { rows: [existingUser] } = await pool.query(
    'SELECT user_id FROM oidc_identities WHERE issuer = $1 AND subject = $2',
    [config.issuer.href, operatorSubject],
  );
  let operatorUserId = existingUser?.user_id;
  if (!operatorUserId) {
    const newId = randomUUID();
    await pool.query(
      'INSERT INTO users (id, name, email) VALUES ($1, $2, $3)',
      [newId, 'Platform Seed Operator', 'seed@unihub.invalid'],
    );
    await pool.query(
      'INSERT INTO oidc_identities (issuer, subject, user_id) VALUES ($1, $2, $3)',
      [config.issuer.href, operatorSubject, newId],
    );
    await pool.query(
      "INSERT INTO accounts (id, kind, name, owner_id) VALUES ($1, 'personal', $2, $3)",
      [randomUUID(), 'Seed Operator Personal', newId],
    );
    operatorUserId = newId;
  }

  const seeded = await seedLLMRouter(pool, {
    operatorUserId,
    region: config.region,
    currency: config.currency,
  });

  console.log(JSON.stringify({
    ok: true,
    region: config.region,
    currency: config.currency,
    app: {
      id: seeded.app.id,
      name: seeded.app.name,
      description: seeded.app.description,
      redirectUris: seeded.app.redirectUris,
    },
  }, null, 2));
} finally {
  await pool.end();
}
