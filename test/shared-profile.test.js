import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import Fastify from 'fastify';
import pg from 'pg';
import sharp from 'sharp';
import { migrateDatabase } from '../src/database.js';
import { createSession } from '../src/identity.js';
import { registerSharedProfile } from '../src/shared-profile.js';

async function fixture(t) {
  const connectionString = process.env.UNIHUB_TEST_DATABASE_URL;
  assert.ok(connectionString, 'set a dedicated PostgreSQL test database');
  const control = new pg.Pool({ connectionString });
  const schema = 'profile_' + randomUUID().replaceAll('-', '');
  await control.query('CREATE SCHEMA ' + schema);
  const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema });
  t.after(async () => {
    await pool.end();
    try { await control.query('DROP SCHEMA ' + schema + ' CASCADE'); }
    finally { await control.end(); }
  });
  await migrateDatabase(pool, 'cn', 'CNY');
  const userId = randomUUID(), appId = randomUUID(), otherAppId = randomUUID();
  await pool.query('INSERT INTO users (id,name,email) VALUES ($1,$2,$3)', [userId, 'Identity source', 'owner@example.test']);
  await pool.query('INSERT INTO accounts (id,kind,name,owner_id) VALUES ($1,$2,$3,$4)', [randomUUID(), 'personal', 'Personal', userId]);
  for (const id of [appId, otherAppId]) await pool.query('INSERT INTO apps (id,name,client_secret_hash,redirect_uris) VALUES ($1,$2,$3,$4)', [id, 'Fixture app', Buffer.alloc(32), ['https://client.example.test/callback']]);
  await pool.query('INSERT INTO device_profile_grants VALUES ($1,$2),($1,$3)', [userId, appId, otherAppId]);
  await pool.query('INSERT INTO user_app_authorizations (user_id,app_id) VALUES ($1,$2),($1,$3)', [userId, appId, otherAppId]);
  const otherUserId = randomUUID();
  await pool.query('INSERT INTO users (id,name,email) VALUES ($1,$2,$3)', [otherUserId, 'Another user', 'other@example.test']);
  const subject = randomUUID();
  const login = () => createSession(pool, { issuer: 'https://identity.example.test', subject, name: 'Identity source replacement', email: 'owner@example.test', csrf: randomUUID(), lifetime: 600 });
  const app = Fastify({ bodyLimit: 4096, logger: false });
  registerSharedProfile(app, pool, { preHandler: async (request, reply) => {
    const token = request.headers.authorization;
    if (token !== 'first-app' && token !== 'second-app' && token !== 'other-user') return reply.code(401).send({ error: 'invalid_token' });
    request.deviceGrant = { userId: token === 'other-user' ? otherUserId : userId, appId: token === 'second-app' ? otherAppId : appId, profileSharing: true, appAuthorized: true, lockForWrite: async () => {} };
  } }, { preHandler: [async (request, reply) => {
    if (request.headers['x-csrf'] !== 'valid') return reply.code(403).send({ error: 'invalid_csrf' });
  }] });
  t.after(() => app.close());
  const req = (method, path, payload, token = 'first-app') => app.inject({ method, url: '/api/device/profile' + path, ...(payload === null || payload === undefined ? {} : { payload }), headers: { authorization: token, 'x-csrf': 'valid' } });
  return { app, pool, userId, appId, req, login };
}

test('profile name and normalized avatar are shared across authorized apps and preserved on the next login', async t => {
  const { req, pool, userId, appId, login } = await fixture(t);
  assert.equal((await req('GET', '')).statusCode, 200);
  assert.equal((await req('PATCH', '', { displayName: 'Shared name', email: 'attacker@example.test' })).statusCode, 400);
  const first = (await req('PATCH', '', { displayName: '  Shared name  ' })).json();
  assert.deepEqual([first.displayName, first.email, first.username, first.avatarAvailable], ['Shared name', 'owner@example.test', '', false], JSON.stringify(first));
  const second = (await req('GET', '', null, 'second-app')).json();
  assert.deepEqual([second.id, second.displayName, second.version], [userId, 'Shared name', '2']);
  await login();
  assert.equal((await req('GET', '', null, 'second-app')).json().displayName, 'Shared name');
  const png = await sharp({ create: { width: 20, height: 10, channels: 3, background: { r: 10, g: 20, b: 30 } } }).png().toBuffer();
  const uploaded = await req('PUT', '/avatar', { contentType: 'image/png', dataBase64: png.toString('base64') });
  assert.equal(uploaded.statusCode, 200, uploaded.body);
  assert.equal(uploaded.json().avatarAvailable, true);
  const avatar = await req('GET', '/avatar', null, 'second-app');
  assert.equal(avatar.statusCode, 200);
  assert.equal(avatar.headers['content-type'], 'image/png');
  const decoded = await sharp(avatar.rawPayload).metadata();
  assert.deepEqual([decoded.width, decoded.height, decoded.format], [256, 256, 'png']);
  assert.equal((await req('PATCH', '', { displayName: 'Private' }, 'other-user')).statusCode, 403);
  assert.equal((await req('PUT', '/avatar', { contentType: 'image/svg+xml', dataBase64: Buffer.from('<svg/>').toString('base64') })).statusCode, 400);
  assert.equal((await req('PUT', '/avatar', { contentType: 'image/png', dataBase64: Buffer.alloc(524289).toString('base64') })).statusCode, 400);
  await pool.query('DELETE FROM device_profile_grants WHERE user_id = $1 AND app_id = $2', [userId, appId]);
  assert.equal((await req('PATCH', '', { displayName: 'Revoked' })).statusCode, 403);
  assert.equal((await req('PUT', '/avatar', { contentType: 'image/png', dataBase64: png.toString('base64') })).statusCode, 403);
  assert.equal((await req('GET', '', null, 'second-app')).json().displayName, 'Shared name');
});

test('existing users and insufficient grants preserve working commerce credentials', async t => {
  const { req, pool, userId, login } = await fixture(t);
  assert.equal((await req('PATCH', '', { displayName: 'Shared name' })).statusCode, 200);
  await login();
  const before = (await req('GET', '', null, 'second-app')).json();
  assert.equal(before.displayName, 'Shared name');
  assert.equal((await req('PATCH', '', { displayName: 'Blocked' }, 'other-user')).statusCode, 403);
  assert.equal((await req('GET', '', null, 'other-user')).statusCode, 200);
  const legacy = randomUUID();
  await pool.query('INSERT INTO users (id,name,email) VALUES ($1,$2,$3)', [legacy, 'Legacy', 'legacy@example.test']);
  assert.equal((await req('GET', '', null, 'second-app')).json().version, before.version);
  assert.equal((await req('PATCH', '', { displayName: 'Still not authorized' }, 'other-user')).json().error, 'profile_sharing_required');
  assert.equal((await pool.query('SELECT profile_version FROM users WHERE id = $1', [userId])).rows[0].profile_version.toString(), '2');
});

