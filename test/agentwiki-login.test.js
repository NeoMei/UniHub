import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createSession } from '../src/identity.js';
import { test } from 'node:test';
import pg from 'pg';
import { agentWikiLogin } from '../src/integrations/agentwiki-login.js';
import { migrateDatabase } from '../src/database.js';

test('AgentWiki 原密码校验、账号状态与已验证主体绑定', {
  skip: !process.env.AGENTWIKI_TEST_PG_SOCKET && 'requires an isolated local PostgreSQL instance',
}, async (t) => {
  const url = new URL(process.env.UNIHUB_TEST_DATABASE_URL);
  const control = new pg.Pool({ connectionString: url.href });
  const suffix = randomBytes(6).toString('hex');
  const database = 'agentwiki_login_' + suffix;
  const role = 'wiki_verify_' + suffix;
  await control.query('CREATE DATABASE ' + database);
  await control.query('CREATE ROLE ' + role + ' LOGIN');
  url.pathname = '/' + database;
  const pool = new pg.Pool({ connectionString: url.href });
  const cleanups = [];
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup();
    await pool.end();
    await control.query('DROP DATABASE ' + database);
    await control.query('DROP ROLE ' + role);
    await control.end();
  });
  await migrateDatabase(pool, 'cn', 'CNY');
  await pool.query(`CREATE EXTENSION pgcrypto; CREATE TABLE "User"(
    id text PRIMARY KEY, email text UNIQUE, name text, password text, type text,
    "lockedAt" timestamp, "deletedAt" timestamp, "mustChangePassword" boolean DEFAULT false,
    "authVersion" integer DEFAULT 0, "createdAt" timestamp DEFAULT (now() AT TIME ZONE 'UTC'))`);
  const email = 'reader@example.test';
  const password = randomBytes(18).toString('base64url') + '原';
  const add = (id, mail) => pool.query(`INSERT INTO "User"(id,email,name,password,type)
    VALUES ($1,$2,'原名','$2b$' || substr(crypt($3, gen_salt('bf',4)),5),'human')`, [id, mail, password]);
  await add('wiki-1', email);
  await add('wiki-2', 'other@example.test');
  const script = await readFile(new URL('../integrations/agentwiki/password-proof.sql', import.meta.url), 'utf8');
  await pool.query(script.replaceAll(':"login_role"', role));
  const appId = randomUUID();
  await pool.query('INSERT INTO apps(id,name,client_secret_hash,redirect_uris) VALUES ($1,$2,$3,$4)',
    [appId, 'AgentWiki', randomBytes(32), ['https://example.test/callback']]);
  const login = agentWikiLogin({ config: { appId, host: process.env.AGENTWIKI_TEST_PG_SOCKET,
    port: Number(url.port) || 5432, database, user: role },
    app: { log: console, addHook: (_, cleanup) => cleanups.push(cleanup) } });
  assert.equal(await login.verify(email, 'incorrect', 'test'), null);
  for (const col of ['"lockedAt"', '"deletedAt"', '"mustChangePassword"']) {
    await pool.query('UPDATE "User" SET '+col+'='+ (col === '"mustChangePassword"' ? 'true' : 'now()'));
    assert.equal(await login.verify(email, password, 'test'), null);
    await pool.query('UPDATE "User" SET '+col+'='+ (col === '"mustChangePassword"' ? 'false' : 'null'));
  }
  const proof = await login.verify(email, password, 'test');
  assert.deepEqual(proof, { localId: 'wiki-1', name: '原名', version: 0 });
  const wikiProof = { ...proof, sourceEmail: email, appId };
  assert.ok(await login.stillEligible(wikiProof));
  await pool.query('UPDATE "User" SET "authVersion"=1');
  assert.equal(await login.stillEligible(wikiProof), false);
  await add('late', 'late@example.test');
  assert.equal(await login.verify('late@example.test', password, 'test'), null);
  const session = { issuer:'fixture', subject:'one', name:'', email, csrf:'csrf', lifetime:100 };
  await Promise.all([createSession(pool, { ...session, wikiProof }), createSession(pool, { ...session, wikiProof })]);
  await assert.rejects(createSession(pool, { ...session, subject:'two', wikiProof }));
  assert.equal((await pool.query('SELECT name FROM users')).rows[0].name, '原名');
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM agentwiki_login_bindings')).rows[0].n, 1);
});
