import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { test } from 'node:test';
import pg from 'pg';
import { agentWikiLogin } from '../src/integrations/agentwiki-login.js';
import { migrateDatabase } from '../src/database.js';

test('AgentWiki 原密码建号、禁用状态、重试与同邮箱已有账号', {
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
    "createdAt" timestamp DEFAULT (now() AT TIME ZONE 'UTC'))`);
  const email = 'reader@example.test';
  const password = randomBytes(18).toString('base64url') + '原';
  const add = (id, mail) => pool.query(`INSERT INTO "User"(id,email,name,password,type)
    VALUES ($1,$2,'原名','$2b$' || substr(crypt($3, gen_salt('bf',4)),5),'human')`, [id, mail, password]);
  await add('wiki-1', email);
  const script = await readFile(new URL('../integrations/agentwiki/password-proof.sql', import.meta.url), 'utf8');
  await pool.query(script.replaceAll(':"login_role"', role));
  const appId = randomUUID();
  await pool.query('INSERT INTO apps(id,name,client_secret_hash,redirect_uris) VALUES ($1,$2,$3,$4)',
    [appId, 'AgentWiki', randomBytes(32), ['https://example.test/callback']]);
  const identities = [];
  const api = createServer(async (req, res) => {
    try {
      const uri = new URL(req.url, 'http://localhost');
      const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
      if (uri.pathname === '/oidc/token') return send(200, { access_token: 'fixture', expires_in: 600 });
      assert.equal(req.headers.authorization, 'Bearer fixture');
      assert.equal(uri.pathname, '/api/users');
      if (req.method === 'GET') {
        const field = uri.searchParams.has('search.username') ? 'username' : 'primaryEmail';
        assert.equal(uri.searchParams.get('mode.' + field), 'exact');
        return send(200, identities.filter(x => x[field] === uri.searchParams.get('search.' + field)));
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const { passwordDigest, passwordAlgorithm, ...profile } = JSON.parse(Buffer.concat(chunks));
      assert.equal(passwordAlgorithm, 'Bcrypt');
      assert.equal(profile.password, undefined);
      assert.equal(profile.primaryEmail, undefined);
      assert.equal((await pool.query('SELECT crypt($1,$2)=$2 AS ok', [password, passwordDigest])).rows[0].ok, true);
      if (identities.some(x => x.username === profile.username)) return send(422, {});
      const user = { ...profile, id: randomUUID() };
      identities.push(user);
      return send(200, user);
    } catch (error) { res.writeHead(500).end(); throw error; }
  });
  await new Promise(resolve => api.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => new Promise(resolve => api.close(resolve)));
  const login = agentWikiLogin({ pool, issuer: new URL('http://127.0.0.1:' + api.address().port + '/oidc'),
    config: { appId, socketDir: process.env.AGENTWIKI_TEST_PG_SOCKET, port: Number(url.port) || 5432,
      database, user: role, m2mId: 'fixture', m2mSecret: 'fixture', resource: 'fixture' },
    app: { log: console, addHook: (_, cleanup) => cleanups.push(cleanup) } });
  const input = { email, originalEmail: email, password, appId, ip: 'test', acceptsUsernameOnlyAccount: true };
  assert.equal(await login.identifier({ ...input, appId: randomUUID() }), null);
  await assert.rejects(login.identifier({ ...input, password: 'incorrect' }), { status: 401 });
  for (const column of ['"lockedAt"', '"deletedAt"', '"mustChangePassword"']) {
    const boolean = column === '"mustChangePassword"';
    await pool.query('UPDATE "User" SET ' + column + '=' + (boolean ? 'true' : 'now()'));
    await assert.rejects(login.identifier(input), { status: 401 });
    await pool.query('UPDATE "User" SET ' + column + '=' + (boolean ? 'false' : 'null'));
  }
  await add('needs-email', 'profile@example.test');
  const profileInput = { ...input, email: 'profile@example.test', originalEmail: 'profile@example.test', acceptsUsernameOnlyAccount: false };
  // Make this fixture a pre-cutover user; later registrations are checked separately.
  await pool.query(`UPDATE "User" SET "createdAt"='2000-01-01' WHERE id='needs-email'`);
  await assert.rejects(login.identifier(profileInput), { status: 422 });
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM agentwiki_login_bindings')).rows[0].n, 0);
  assert.equal(identities.length, 0);
  const [first, retry] = await Promise.all([login.identifier(input), login.identifier(input)]);
  assert.deepEqual(retry, first);
  assert.equal(identities.length, 1);
  assert.equal(identities[0].name, '原名');
  assert.deepEqual(await login.identifier({ ...input, appId: null }), first);
  identities.push({ primaryEmail: email, id: 'existing' });
  assert.equal(await login.identifier(input), null);
  assert.equal(identities.length, 2);
  await add('late', 'late@example.test');
  await assert.rejects(login.identifier({ ...input, email: 'late@example.test', originalEmail: 'late@example.test' }), { status: 401 });
  assert.deepEqual((await pool.query('SELECT local_id,subject FROM agentwiki_login_bindings')).rows,
    [{ local_id: 'wiki-1', subject: first.subject }]);
});
