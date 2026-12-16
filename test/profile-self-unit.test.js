import assert from 'node:assert/strict';
import { test } from 'node:test';
import Fastify from 'fastify';
import sharp from 'sharp';
import { registerSharedProfile } from '../src/shared-profile.js';

function createMemoryProfilePool(initial) {
  const user = {
    id: '11111111-1111-4111-8111-111111111111',
    name: '初始用户',
    email: 'user@example.test',
    phone: '',
    avatar_bytes: null,
    avatar_content_type: null,
    profile_version: 1n,
    display_name_customized: false,
    ...initial,
  };
  return {
    user,
    async query(sql, params) {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      if (normalized.startsWith('SELECT id, name, email, phone, (avatar_bytes IS NOT NULL)')) {
        if (params[0] !== user.id) return { rows: [] };
        return {
          rows: [{
            id: user.id,
            name: user.name,
            email: user.email,
            phone: user.phone,
            avatarAvailable: user.avatar_bytes !== null,
            version: user.profile_version,
          }],
        };
      }
      if (normalized.startsWith('SELECT avatar_bytes AS bytes, avatar_content_type AS type FROM users')) {
        if (params[0] !== user.id) return { rows: [] };
        return { rows: [{ bytes: user.avatar_bytes, type: user.avatar_content_type }] };
      }
      if (normalized.startsWith('UPDATE users SET name = $2, display_name_customized = true')) {
        if (params[0] === user.id) {
          user.name = params[1];
          user.display_name_customized = true;
          user.profile_version += 1n;
        }
        return { rowCount: 1, rows: [] };
      }
      if (normalized.startsWith('UPDATE users SET avatar_bytes = $2, avatar_content_type = $3')) {
        if (params[0] === user.id) {
          user.avatar_bytes = params[1];
          user.avatar_content_type = params[2];
          user.profile_version += 1n;
        }
        return { rowCount: 1, rows: [] };
      }
      if (normalized.startsWith('UPDATE users SET avatar_bytes = NULL, avatar_content_type = NULL')) {
        if (params[0] === user.id) {
          user.avatar_bytes = null;
          user.avatar_content_type = null;
          user.profile_version += 1n;
        }
        return { rowCount: 1, rows: [] };
      }
      if (normalized.startsWith('SELECT 1 FROM device_profile_grants')) {
        return { rows: user.deviceProfileGranted ? [{ '?column?': 1 }] : [] };
      }
      if (normalized.startsWith('BEGIN') || normalized.startsWith('COMMIT') || normalized.startsWith('ROLLBACK')) {
        return { rows: [] };
      }
      throw new Error(`Unexpected SQL in test: ${normalized}`);
    },
    async connect() {
      return {
        query: (...args) => this.query(...args),
        release() {},
      };
    },
  };
}

test('portal self-profile APIs support reading/editing displayName and uploading/removing normalized avatars', async (t) => {
  const pool = createMemoryProfilePool();
  const app = Fastify({ bodyLimit: 4096, logger: false });
  const deviceAuth = { preHandler: async (_req, reply) => reply.code(401).send({ error: 'invalid_token' }) };
  const requirePortal = async (request, reply) => {
    if (request.headers['x-test-session'] !== 'ok') return reply.code(401).send({ error: 'login_required' });
    request.auth = { userId: pool.user.id, csrf: 'valid-csrf' };
  };
  const verifyCsrf = async (request, reply) => {
    if (request.headers['x-csrf-token'] !== request.auth.csrf) return reply.code(403).send({ error: 'invalid_request' });
  };
  registerSharedProfile(app, pool, deviceAuth, { preHandler: [requirePortal, verifyCsrf] }, { preHandler: requirePortal });
  t.after(() => app.close());

  const headers = { 'x-test-session': 'ok', 'x-csrf-token': 'valid-csrf' };

  // Auth & CSRF guards
  assert.equal((await app.inject({ url: '/api/me/profile' })).statusCode, 401);
  assert.equal((await app.inject({ method: 'PATCH', url: '/api/me/profile', headers: { 'x-test-session': 'ok' }, payload: { displayName: 'No CSRF' } })).statusCode, 403);

  // Initial read & missing avatar
  const initial = await app.inject({ url: '/api/me/profile', headers });
  assert.equal(initial.statusCode, 200);
  assert.deepEqual(initial.json(), {
    id: pool.user.id,
    name: '初始用户',
    displayName: '初始用户',
    email: 'user@example.test',
    phone: '',
    username: '',
    avatarAvailable: false,
    version: '1',
  });
  assert.equal((await app.inject({ url: '/api/me/avatar', headers })).statusCode, 404);

  // Update displayName + validation
  assert.equal((await app.inject({ method: 'PATCH', url: '/api/me/profile', headers, payload: { displayName: 'a', email: 'hack@evil.test' } })).statusCode, 400);
  assert.equal((await app.inject({ method: 'PATCH', url: '/api/me/profile', headers, payload: { displayName: '中'.repeat(81) } })).statusCode, 400);
  assert.equal((await app.inject({ method: 'PATCH', url: '/api/me/profile', headers, payload: { displayName: 'bad\0name' } })).statusCode, 400);

  const renamed = await app.inject({ method: 'PATCH', url: '/api/me/profile', headers, payload: { displayName: '  林远  ' } });
  assert.equal(renamed.statusCode, 200);
  assert.equal(renamed.json().displayName, '林远');
  assert.equal(renamed.json().version, '2');
  assert.equal(pool.user.display_name_customized, true);

  // Reject bad avatars
  assert.equal((await app.inject({ method: 'PUT', url: '/api/me/avatar', headers, payload: { contentType: 'image/svg+xml', dataBase64: Buffer.from('<svg/>').toString('base64') } })).statusCode, 400);
  assert.equal((await app.inject({ method: 'PUT', url: '/api/me/avatar', headers, payload: { contentType: 'image/png', dataBase64: Buffer.from('not-a-png').toString('base64') } })).statusCode, 400);

  // Upload valid JPEG -> normalized to 256x256 sRGB PNG
  const jpeg = await sharp({ create: { width: 48, height: 32, channels: 3, background: { r: 8, g: 127, b: 140 } } }).jpeg().toBuffer();
  const uploaded = await app.inject({
    method: 'PUT',
    url: '/api/me/avatar',
    headers,
    payload: { contentType: 'image/jpeg', dataBase64: jpeg.toString('base64') },
  });
  assert.equal(uploaded.statusCode, 200, uploaded.body);
  assert.equal(uploaded.json().avatarAvailable, true);
  assert.equal(uploaded.json().version, '3');

  const fetched = await app.inject({ url: '/api/me/avatar', headers });
  assert.equal(fetched.statusCode, 200);
  assert.equal(fetched.headers['content-type'], 'image/png');
  assert.equal(fetched.headers['content-disposition'], 'inline');
  assert.equal(fetched.headers['cache-control'], 'private, no-store');
  const meta = await sharp(fetched.rawPayload).metadata();
  assert.deepEqual([meta.width, meta.height, meta.format], [256, 256, 'png']);

  // Delete avatar -> clears bytes & increments version
  const removed = await app.inject({ method: 'DELETE', url: '/api/me/avatar', headers });
  assert.equal(removed.statusCode, 200);
  assert.equal(removed.json().avatarAvailable, false);
  assert.equal(removed.json().version, '4');
  assert.equal((await app.inject({ url: '/api/me/avatar', headers })).statusCode, 404);
});

test('SSR renders /console/profile with avatar editor, display name form, and header avatar link', async () => {
  const { renderPage } = await import('../web/dist/server/entry-server.cjs');
  const html = renderPage({
    session: {
      user: { id: 'u-1', name: '林远', email: 'linyuan@xinghe.cn', phone: '8613800138000' },
      profile: { avatarAvailable: true, version: '5' },
      activeAccountId: 'acc-1',
      activeAccount: { id: 'acc-1', kind: 'personal', name: '个人账户', role: null },
      accounts: [{ id: 'acc-1', kind: 'personal', name: '个人账户', role: null }],
      region: 'cn',
      currency: 'CNY',
      csrf: 'csrf-1',
    },
    publicApps: [],
    regionInfo: { region: 'cn', currency: 'CNY' },
  }, new URL('/console/profile', 'https://unihub.quukk.com'));

  assert.match(html, /个人资料/);
  assert.match(html, /更换头像/);
  assert.match(html, /移除头像/);
  assert.match(html, /更换邮箱/);
  assert.match(html, /绑定手机号/);
  assert.match(html, /更换手机号/);
  assert.match(html, /138\*\*\*\*8000/);
  assert.match(html, /邮箱与手机号可绑定在同一账号下/);
  assert.match(html, /src="\/api\/me\/avatar\?v=5"/);
  assert.match(html, /id="unihub-display-name"/);
  assert.match(html, /value="林远"/);
  assert.match(html, /href="\/console\/profile"/);

  const unboundEmailHtml = renderPage({
    session: {
      user: { id: 'u-2', name: '138****8000', email: '', phone: '8613800138000' },
      profile: { avatarAvailable: false, version: '1' },
      activeAccountId: 'acc-2',
      activeAccount: { id: 'acc-2', kind: 'personal', name: '个人账户', role: null },
      accounts: [{ id: 'acc-2', kind: 'personal', name: '个人账户', role: null }],
      region: 'cn',
      currency: 'CNY',
      csrf: 'csrf-2',
    },
    publicApps: [],
    regionInfo: { region: 'cn', currency: 'CNY' },
  }, new URL('/console/profile', 'https://unihub.quukk.com'));
  assert.match(unboundEmailHtml, /绑定邮箱/);
  assert.match(unboundEmailHtml, /未绑定/);
  assert.match(unboundEmailHtml, /更换手机号/);

  const overviewUnboundHtml = renderPage({
    session: {
      user: { id: 'u-2', name: '138****8000', email: '', phone: '8613800138000' },
      profile: { avatarAvailable: false, version: '1' },
      activeAccountId: 'acc-2',
      activeAccount: { id: 'acc-2', kind: 'personal', name: '个人账户', role: null },
      accounts: [{ id: 'acc-2', kind: 'personal', name: '个人账户', role: null }],
      region: 'cn',
      currency: 'CNY',
      csrf: 'csrf-2',
    },
    publicApps: [],
    regionInfo: { region: 'cn', currency: 'CNY' },
  }, new URL('/console', 'https://unihub.quukk.com'));
  assert.match(overviewUnboundHtml, /去绑定邮箱/);
  assert.match(overviewUnboundHtml, /href="\/console\/profile\?bind=email"/);

  const securityHtml = renderPage({
    session: {
      user: { id: 'u-2', name: '138****8000', email: '', phone: '8613800138000' },
      profile: { avatarAvailable: false, version: '1' },
      activeAccountId: 'acc-2',
      activeAccount: { id: 'acc-2', kind: 'personal', name: '个人账户', role: null },
      accounts: [{ id: 'acc-2', kind: 'personal', name: '个人账户', role: null }],
      region: 'cn',
      currency: 'CNY',
      csrf: 'csrf-2',
    },
    publicApps: [],
    regionInfo: { region: 'cn', currency: 'CNY' },
  }, new URL('/console/security', 'https://unihub.quukk.com'));
  assert.match(securityHtml, /邮箱与手机号绑定/);
  assert.match(securityHtml, /href="\/console\/profile\?bind=email"/);
  assert.match(securityHtml, /href="\/console\/profile\?bind=phone"/);
});

test('device profile reports canEditProfile and supports deleting avatar when sharing is granted', async (t) => {
  const pool = createMemoryProfilePool({ deviceProfileGranted: true });
  const app = Fastify({ bodyLimit: 4096, logger: false });
  let sharingEnabled = false;
  const deviceAuth = {
    preHandler: async (request) => {
      request.deviceGrant = {
        userId: pool.user.id,
        appId: '22222222-2222-4222-8222-222222222222',
        profileSharing: sharingEnabled,
        appAuthorized: true,
        lockForWrite: async () => {},
      };
    },
  };
  registerSharedProfile(app, pool, deviceAuth, { preHandler: async () => {} });
  t.after(() => app.close());

  const readOnly = await app.inject({ url: '/api/device/profile' });
  assert.equal(readOnly.statusCode, 200);
  assert.equal(readOnly.json().canEditProfile, false);
  assert.equal((await app.inject({ method: 'DELETE', url: '/api/device/profile/avatar' })).statusCode, 403);

  sharingEnabled = true;
  const editable = await app.inject({ url: '/api/device/profile' });
  assert.equal(editable.statusCode, 200);
  assert.equal(editable.json().canEditProfile, true);

  const png = await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 8, g: 127, b: 140 } } }).png().toBuffer();
  const putRes = await app.inject({
    method: 'PUT',
    url: '/api/device/profile/avatar',
    payload: { contentType: 'image/png', dataBase64: png.toString('base64') },
  });
  assert.equal(putRes.statusCode, 200);
  assert.equal(putRes.json().avatarAvailable, true);
  assert.equal(putRes.json().canEditProfile, true);

  const delRes = await app.inject({ method: 'DELETE', url: '/api/device/profile/avatar' });
  assert.equal(delRes.statusCode, 200);
  assert.equal(delRes.json().avatarAvailable, false);
  assert.equal(delRes.json().canEditProfile, true);
  assert.equal((await app.inject({ url: '/api/device/profile/avatar' })).statusCode, 404);
});
