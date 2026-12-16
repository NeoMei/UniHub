import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import Fastify from 'fastify';
import { registerAccountContacts } from '../src/account-contacts.js';
import { createSession, sealSessionOidcTokens, unsealSessionOidcTokens } from '../src/identity.js';

function createMemoryContactPool({ users: initialUsers = [], sessions: initialSessions = [], deviceSharing = true } = {}) {
  const users = new Map(initialUsers.map(u => [u.id, {
    name: '测试用户',
    email: '',
    phone: '',
    avatar_bytes: null,
    profile_version: 1n,
    display_name_customized: false,
    ...u,
  }]));
  const identities = new Map();
  const accounts = new Map();
  const sessions = new Map(initialSessions.map(s => [s.id, { ...s, revoked_at: null }]));
  const flows = new Map();

  for (const s of initialSessions) {
    if (s.issuer && s.subject && s.userId) {
      identities.set(`${s.issuer}|${s.subject}`, s.userId);
    }
  }

  async function query(sql, params = []) {
    const text = sql.replace(/\s+/g, ' ').trim();
    if (text.startsWith('BEGIN') || text.startsWith('COMMIT') || text.startsWith('ROLLBACK') || text.startsWith('SELECT pg_advisory_')) {
      return { rows: [], rowCount: 0 };
    }
    if (text.startsWith('SELECT id, name, email, phone, (avatar_bytes IS NOT NULL)')) {
      const u = users.get(params[0]);
      if (!u) return { rows: [] };
      return {
        rows: [{
          id: u.id,
          name: u.name,
          email: u.email,
          phone: u.phone,
          avatarAvailable: u.avatar_bytes !== null,
          version: u.profile_version,
        }],
      };
    }
    if (text.startsWith('SELECT id, name, email, phone FROM users WHERE id = $1')) {
      const u = users.get(params[0]);
      return { rows: u ? [{ id: u.id, name: u.name, email: u.email, phone: u.phone }] : [] };
    }
    if (text.startsWith('SELECT 1 FROM users WHERE id <> $1 AND email <> \'\' AND lower(email) = lower($2)')) {
      const [userId, targetEmail] = params;
      for (const u of users.values()) {
        if (u.id !== userId && u.email && u.email.toLowerCase() === targetEmail.toLowerCase()) {
          return { rows: [{ '?column?': 1 }] };
        }
      }
      return { rows: [] };
    }
    if (text.startsWith('SELECT 1 FROM users WHERE id <> $1 AND phone <> \'\' AND phone = $2')) {
      const [userId, targetPhone] = params;
      for (const u of users.values()) {
        if (u.id !== userId && u.phone && u.phone === targetPhone) {
          return { rows: [{ '?column?': 1 }] };
        }
      }
      return { rows: [] };
    }
    if (text.startsWith('DELETE FROM account_contact_verifications WHERE expires_at')) {
      const now = Date.now();
      for (const [key, f] of flows.entries()) {
        if (f.expiresAt.getTime() <= now) flows.delete(key);
      }
      return { rows: [], rowCount: 0 };
    }
    if (text.startsWith('SELECT count(*)::int >= 20 AS full FROM account_contact_verifications')) {
      const [sessionId] = params;
      let count = 0;
      for (const f of flows.values()) {
        if (f.sessionId === sessionId && !f.consumedAt && f.expiresAt.getTime() > Date.now()) count += 1;
      }
      return { rows: [{ full: count >= 20 }] };
    }
    if (text.startsWith('INSERT INTO account_contact_verifications')) {
      const [id, flowHash, userId, sessionId, encryptedFlow] = params;
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000);
      flows.set(flowHash.toString('hex'), { id, flowHash, userId, sessionId, encryptedFlow, expiresAt, consumedAt: null });
      return { rows: [{ expiresAt }], rowCount: 1 };
    }
    if (text.startsWith('SELECT id, encrypted_flow, expires_at AS "expiresAt" FROM account_contact_verifications')) {
      const [flowHash, userId, sessionId] = params;
      const record = flows.get(flowHash.toString('hex'));
      if (!record || record.userId !== userId || record.sessionId !== sessionId || record.consumedAt || record.expiresAt.getTime() <= Date.now()) {
        return { rows: [] };
      }
      return { rows: [{ id: record.id, encrypted_flow: record.encryptedFlow, expiresAt: record.expiresAt }] };
    }
    if (text.startsWith('UPDATE account_contact_verifications SET encrypted_flow = $2')) {
      const [flowHash, encryptedFlow, userId, sessionId] = params;
      const record = flows.get(flowHash.toString('hex'));
      if (!record || record.userId !== userId || record.sessionId !== sessionId || record.consumedAt || record.expiresAt.getTime() <= Date.now()) {
        return { rows: [], rowCount: 0 };
      }
      record.encryptedFlow = encryptedFlow;
      return { rows: [], rowCount: 1 };
    }
    if (text.startsWith('UPDATE account_contact_verifications SET consumed_at = statement_timestamp() WHERE id = $1')) {
      for (const record of flows.values()) {
        if (record.id === params[0]) record.consumedAt = new Date();
      }
      return { rows: [], rowCount: 1 };
    }
    if (text.startsWith('UPDATE users SET email = $2, profile_version = profile_version + 1')) {
      const u = users.get(params[0]);
      if (u) {
        u.email = params[1];
        u.profile_version += 1n;
      }
      return { rows: [], rowCount: 1 };
    }
    if (text.startsWith('UPDATE users SET phone = $2, profile_version = profile_version + 1')) {
      const u = users.get(params[0]);
      if (u) {
        u.phone = params[1];
        u.profile_version += 1n;
      }
      return { rows: [], rowCount: 1 };
    }
    if (text.startsWith('UPDATE portal_sessions SET encrypted_oidc_tokens = $2')) {
      const s = sessions.get(params[0]);
      if (s && !s.revoked_at) s.encryptedOidcTokens = params[1];
      return { rows: [], rowCount: 1 };
    }
    if (text.startsWith('SELECT 1 FROM device_profile_grants')) {
      return { rows: deviceSharing ? [{ '?column?': 1 }] : [] };
    }
    if (text.startsWith('SELECT user_id FROM oidc_identities')) {
      const userId = identities.get(`${params[0]}|${params[1]}`);
      return { rows: userId ? [{ user_id: userId }] : [] };
    }
    if (text.startsWith('SELECT display_name FROM agentwiki_login_bindings')) {
      return { rows: [] };
    }
    if (text.startsWith('INSERT INTO users (id, name, email, phone)')) {
      const [id, name, email, phone] = params;
      const existing = users.get(id);
      if (existing) {
        if (email) existing.email = email;
        if (phone) existing.phone = phone;
        if (!existing.display_name_customized) existing.name = name;
      } else {
        users.set(id, { id, name, email, phone, avatar_bytes: null, profile_version: 1n, display_name_customized: false });
      }
      return { rows: [], rowCount: 1 };
    }
    if (text.startsWith('INSERT INTO oidc_identities')) {
      identities.set(`${params[0]}|${params[1]}`, params[2]);
      return { rows: [], rowCount: 1 };
    }
    if (text.startsWith('INSERT INTO accounts')) {
      accounts.set(params[1], { id: params[0], ownerId: params[1] });
      return { rows: [], rowCount: 1 };
    }
    if (text.startsWith('INSERT INTO portal_sessions')) {
      const [id, issuer, subject, csrf, , userId, encryptedOidcTokens] = params;
      sessions.set(id, { id, issuer, subject, csrf, userId, encryptedOidcTokens, revoked_at: null });
      return { rows: [], rowCount: 1 };
    }
    throw new Error(`Unexpected SQL in contact binding test: ${text}`);
  }

  return {
    users,
    sessions,
    flows,
    setDeviceSharing(next) { deviceSharing = next; },
    query,
    async connect() {
      return { query, release() {} };
    },
  };
}

async function startMockLogtoServer(t) {
  const state = {
    validTokens: new Map([
      ['tok-email-user', { sub: 'sub-email', hasPassword: true, primaryEmail: 'alice@example.test', primaryPhone: null }],
      ['tok-phone-user', { sub: 'sub-phone', hasPassword: false, primaryEmail: null, primaryPhone: '8613900139000' }],
    ]),
    takenEmails: new Set(['taken-on-logto@example.test']),
    takenPhones: new Set(['8613700137000']),
    records: new Map(),
    password: 'CorrectPassword#1',
    lastStepUpHeaders: [],
    reauthSubject: 'sub-email',
    requireMfaOnReauth: false,
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(body === undefined ? '' : JSON.stringify(body));
    };
    const readJson = async () => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      return chunks.length ? JSON.parse(Buffer.concat(chunks)) : {};
    };

    if (url.pathname === '/oidc/auth') {
      state.lastAuthUrl = url;
      res.writeHead(303, { location: '/sign-in', 'set-cookie': 'logto_exp=1; Path=/; HttpOnly' }).end();
      return;
    }
    if (url.pathname === '/api/experience' && req.method === 'PUT') {
      return send(200, {});
    }
    if (url.pathname === '/api/experience/verification/password' && req.method === 'POST') {
      const body = await readJson();
      if (body.password !== state.password) return send(422, { code: 'session.invalid_credentials' });
      return send(200, { verificationId: 'exp-pwd-1' });
    }
    if (url.pathname === '/api/experience/verification/verification-code' && req.method === 'POST') {
      return send(200, { verificationId: 'exp-code-1' });
    }
    if (url.pathname === '/api/experience/verification/verification-code/verify' && req.method === 'POST') {
      const body = await readJson();
      if (body.code !== '654321') return send(400, { code: 'verification_code.code_mismatch' });
      return send(200, { verificationId: 'exp-code-verified' });
    }
    if (url.pathname === '/api/experience/identification' && req.method === 'POST') {
      return send(204);
    }
    if (url.pathname === '/api/experience/verification/totp/verify' && req.method === 'POST') {
      const body = await readJson();
      if (body.code !== '112233') return send(400, { code: 'session.mfa.invalid_totp_code' });
      state.mfaPassed = true;
      return send(200, { verificationId: 'exp-mfa-ok' });
    }
    if (url.pathname === '/api/experience/submit' && req.method === 'POST') {
      if (state.requireMfaOnReauth && !state.mfaPassed) {
        return send(403, { code: 'session.mfa.require_mfa_verification', data: { availableFactors: ['Totp'] } });
      }
      state.mfaPassed = false;
      return send(200, { redirectTo: '/oidc/auth/resume' });
    }
    if (url.pathname === '/oidc/auth/resume') {
      const redirect = new URL(state.lastAuthUrl.searchParams.get('redirect_uri'));
      redirect.search = new URLSearchParams({
        state: state.lastAuthUrl.searchParams.get('state'),
        code: 'reauth-oidc-code',
      });
      res.writeHead(303, { location: redirect.href }).end();
      return;
    }

    // Account & Verification APIs require opaque user Bearer token
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
    const tokenInfo = state.validTokens.get(bearer);
    if (!tokenInfo) {
      return send(401, { code: 'auth.unauthorized' });
    }

    if (url.pathname === '/api/my-account' && req.method === 'GET') {
      return send(200, {
        id: tokenInfo.sub,
        primaryEmail: tokenInfo.primaryEmail,
        primaryPhone: tokenInfo.primaryPhone,
        hasPassword: tokenInfo.hasPassword,
      });
    }
    if (url.pathname === '/api/verifications/password' && req.method === 'POST') {
      const body = await readJson();
      if (body.password !== state.password) {
        return send(422, { code: 'session.invalid_credentials' });
      }
      const recordId = `rec-pwd-${randomUUID()}`;
      state.records.set(recordId, { userId: tokenInfo.sub, type: 'password', verified: true });
      return send(201, { verificationRecordId: recordId, expiresAt: new Date(Date.now() + 600_000).toISOString() });
    }
    if (url.pathname === '/api/verifications/verification-code' && req.method === 'POST') {
      const body = await readJson();
      const recordId = `rec-code-${randomUUID()}`;
      state.records.set(recordId, {
        userId: tokenInfo.sub,
        identifier: body.identifier,
        templateType: body.templateType ?? 'BindNewIdentifier',
        verified: false,
      });
      return send(201, { verificationRecordId: recordId, expiresAt: new Date(Date.now() + 600_000).toISOString() });
    }
    if (url.pathname === '/api/verifications/verification-code/verify' && req.method === 'POST') {
      const body = await readJson();
      const rec = state.records.get(body.verificationId);
      if (!rec || rec.identifier.type !== body.identifier?.type || rec.identifier.value !== body.identifier?.value) {
        return send(400, { code: 'verification_record.not_found' });
      }
      if (body.code !== '888666') {
        return send(400, { code: 'verification_code.code_mismatch' });
      }
      rec.verified = true;
      return send(200, { verificationRecordId: body.verificationId });
    }
    if (url.pathname === '/api/my-account/primary-phone' && req.method === 'POST') {
      const body = await readJson();
      const stepUp = req.headers['logto-verification-id'];
      state.lastStepUpHeaders.push(stepUp ?? '');
      if (!tokenInfo.freshReauth && (!stepUp || !state.records.get(stepUp)?.verified)) {
        return send(401, { code: 'verification_record.permission_denied' });
      }
      const targetRec = state.records.get(body.newIdentifierVerificationRecordId);
      if (!targetRec?.verified || targetRec.identifier.value !== body.phone) {
        return send(400, { code: 'verification_record.not_found' });
      }
      if (state.takenPhones.has(body.phone)) {
        return send(422, { code: 'user.phone_already_in_use' });
      }
      tokenInfo.primaryPhone = body.phone;
      res.writeHead(204).end();
      return;
    }
    if (url.pathname === '/api/my-account/primary-email' && req.method === 'POST') {
      const body = await readJson();
      const stepUp = req.headers['logto-verification-id'];
      state.lastStepUpHeaders.push(stepUp ?? '');
      if (!tokenInfo.freshReauth && (!stepUp || !state.records.get(stepUp)?.verified)) {
        return send(401, { code: 'verification_record.permission_denied' });
      }
      const targetRec = state.records.get(body.newIdentifierVerificationRecordId);
      if (!targetRec?.verified || targetRec.identifier.value !== body.email) {
        return send(400, { code: 'verification_record.not_found' });
      }
      if (state.takenEmails.has(body.email)) {
        return send(422, { code: 'user.email_already_in_use' });
      }
      tokenInfo.primaryEmail = body.email;
      res.writeHead(204).end();
      return;
    }
    return send(404, { code: 'not_found' });
  });

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const issuer = new URL(`http://127.0.0.1:${server.address().port}/oidc`);
  return { issuer, state };
}

test('portal email user binds phone to the same account, enforces step-up, cooldown, and rejects taken phone numbers', async (t) => {
  const { issuer, state } = await startMockLogtoServer(t);
  const sessionKey = randomBytes(32);
  const aliceId = '11111111-1111-4111-8111-111111111111';
  const otherId = '22222222-2222-4222-8222-222222222222';
  const sessionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  const pool = createMemoryContactPool({
    users: [
      { id: aliceId, name: 'Alice', email: 'alice@example.test', phone: '' },
      { id: otherId, name: 'Bob', email: 'bob@example.test', phone: '8613500135000' },
    ],
    sessions: [{
      id: sessionId,
      userId: aliceId,
      issuer: issuer.href,
      subject: 'sub-email',
      csrf: 'csrf-alice',
      encryptedOidcTokens: sealSessionOidcTokens(sessionKey, {
        accessToken: 'tok-email-user',
        refreshToken: '',
        expiresAt: Date.now() + 3600_000,
      }),
    }],
  });

  const app = Fastify({ logger: false });
  const requirePortal = async (request, reply) => {
    if (request.headers['x-session'] !== sessionId) return reply.code(401).send({ error: 'login_required' });
    const s = pool.sessions.get(sessionId);
    request.auth = { id: s.id, userId: s.userId, issuer: s.issuer, subject: s.subject, csrf: s.csrf, encryptedOidcTokens: s.encryptedOidcTokens };
  };
  const verifyCsrf = async (request, reply) => {
    if (request.headers['x-csrf-token'] !== request.auth.csrf) return reply.code(403).send({ error: 'invalid_request' });
  };
  registerAccountContacts(app, pool, {
    issuer,
    callback: new URL('http://127.0.0.1:14000/auth/callback'),
    sessionKey,
    region: 'cn',
    auth: { preHandler: requirePortal },
    write: { preHandler: [requirePortal, verifyCsrf] },
    codeResendCooldownMs: 60_000,
  });
  t.after(() => app.close());

  const headers = { 'x-session': sessionId, 'x-csrf-token': 'csrf-alice' };

  // Auth and CSRF checks
  assert.equal((await app.inject({ url: '/api/me/contact/options' })).statusCode, 401);
  assert.equal((await app.inject({
    method: 'POST', url: '/api/me/contact/verify-identity',
    headers: { 'x-session': sessionId }, payload: { method: 'password', password: 'x' },
  })).statusCode, 403);

  // Options report email bound, phone unbound, password & email_code available
  const options = await app.inject({ url: '/api/me/contact/options', headers });
  assert.equal(options.statusCode, 200);
  assert.deepEqual(options.json(), {
    email: { value: 'alice@example.test', bound: true },
    phone: { value: '', masked: '', bound: false },
    verificationMethods: ['password', 'email_code'],
    currentEmail: 'alice@example.test',
    currentPhoneMasked: '',
    canEditProfile: true,
  });

  // Wrong password rejected with 422
  const badPwd = await app.inject({
    method: 'POST', url: '/api/me/contact/verify-identity',
    headers, payload: { method: 'password', password: 'WrongPassword' },
  });
  assert.equal(badPwd.statusCode, 422);
  assert.equal(badPwd.json().error, 'invalid_credentials');

  // Step 1 succeeds with valid password
  const step1 = await app.inject({
    method: 'POST', url: '/api/me/contact/verify-identity',
    headers, payload: { method: 'password', password: 'CorrectPassword#1' },
  });
  assert.equal(step1.statusCode, 200);
  const { flowId } = step1.json();
  assert.equal(step1.json().status, 'identity_verified');
  assert.ok(flowId);

  // Phone already bound to another UniHub user (Bob: 13500135000) is blocked with 409 before sending SMS
  const duplicateLocal = await app.inject({
    method: 'POST', url: '/api/me/contact/bind/send-code',
    headers, payload: { flowId, identifierType: 'phone', identifier: '13500135000' },
  });
  assert.equal(duplicateLocal.statusCode, 409);
  assert.equal(duplicateLocal.json().error, 'identifier_already_in_use');
  assert.match(duplicateLocal.json().message, /已被其他账号使用/);

  // Send SMS code to valid unbound CN phone 13800138000 -> normalized to 8613800138000
  const sent = await app.inject({
    method: 'POST', url: '/api/me/contact/bind/send-code',
    headers, payload: { flowId, identifierType: 'phone', identifier: '138-0013-8000' },
  });
  assert.equal(sent.statusCode, 200);
  assert.equal(sent.json().identifier, '138****8000');

  // Immediate resend hits 60s cooldown
  const earlyResend = await app.inject({
    method: 'POST', url: '/api/me/contact/bind/send-code',
    headers, payload: { flowId, identifierType: 'phone', identifier: '13800138000' },
  });
  assert.equal(earlyResend.statusCode, 429);
  assert.equal(earlyResend.json().error, 'rate_limited');
  assert.ok(earlyResend.headers['retry-after']);

  // Wrong OTP code returns 422 without consuming flowId
  const badOtp = await app.inject({
    method: 'POST', url: '/api/me/contact/bind/confirm',
    headers, payload: { flowId, code: '000000' },
  });
  assert.equal(badOtp.statusCode, 422);
  assert.equal(badOtp.json().error, 'invalid_verification_code');

  // Correct OTP binds phone to Alice's existing account
  const confirmed = await app.inject({
    method: 'POST', url: '/api/me/contact/bind/confirm',
    headers, payload: { flowId, code: '888666' },
  });
  assert.equal(confirmed.statusCode, 200, confirmed.body);
  assert.deepEqual(confirmed.json(), {
    id: aliceId,
    name: 'Alice',
    displayName: 'Alice',
    email: 'alice@example.test',
    phone: '8613800138000',
    username: '',
    avatarAvailable: false,
    version: '2',
  });
  assert.ok(state.lastStepUpHeaders[0].startsWith('rec-pwd-'));
  assert.equal(state.validTokens.get('tok-email-user').primaryPhone, '8613800138000');

  // Replay of consumed flowId is rejected
  const replay = await app.inject({
    method: 'POST', url: '/api/me/contact/bind/confirm',
    headers, payload: { flowId, code: '888666' },
  });
  assert.equal(replay.statusCode, 409);

  // Subsequent login via phone (even if email claim were omitted) resolves to the exact same Alice userId and keeps both email & phone
  await createSession(pool, {
    issuer: issuer.href,
    subject: 'sub-email',
    name: '',
    email: '',
    phone: '8613800138000',
    csrf: 'csrf-2',
    lifetime: 3600,
    fallbackName: '138****8000',
  });
  const aliceAfterRelogin = pool.users.get(aliceId);
  assert.equal(aliceAfterRelogin.email, 'alice@example.test');
  assert.equal(aliceAfterRelogin.phone, '8613800138000');
});

test('device passwordless phone user binds email via phone code step-up, checks shareProfile consent, and handles Logto-side conflict cleanly', async (t) => {
  const { issuer } = await startMockLogtoServer(t);
  const sessionKey = randomBytes(32);
  const phoneUserId = '33333333-3333-4333-8333-333333333333';
  const sessionId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  const pool = createMemoryContactPool({
    users: [{ id: phoneUserId, name: '139****9000', email: '', phone: '8613900139000' }],
    sessions: [{
      id: sessionId,
      userId: phoneUserId,
      issuer: issuer.href,
      subject: 'sub-phone',
      csrf: 'csrf-phone',
      encryptedOidcTokens: sealSessionOidcTokens(sessionKey, {
        accessToken: 'tok-phone-user',
        refreshToken: '',
        expiresAt: Date.now() + 3600_000,
      }),
    }],
    deviceSharing: false,
  });

  let profileSharing = false;
  const app = Fastify({ logger: false });
  const deviceAuth = {
    preHandler: async (request) => {
      const s = pool.sessions.get(sessionId);
      request.deviceGrant = {
        userId: phoneUserId,
        appId: '909e1319-20f9-492c-a659-5d3d24bdcf9a',
        sessionId,
        issuer: s.issuer,
        subject: s.subject,
        encryptedOidcTokens: s.encryptedOidcTokens,
        profileSharing,
        appAuthorized: true,
        lockForWrite: async () => {},
      };
    },
  };
  registerAccountContacts(app, pool, {
    issuer,
    callback: new URL('http://127.0.0.1:14000/auth/callback'),
    sessionKey,
    region: 'cn',
    deviceAuth,
    codeResendCooldownMs: 5,
  });
  t.after(() => app.close());

  // Options detects passwordless SMS user (hasPassword: false) -> only phone_code verification method, canEditProfile: false
  const roOptions = await app.inject({ url: '/api/device/profile/contact/options' });
  assert.equal(roOptions.statusCode, 200);
  assert.deepEqual(roOptions.json().verificationMethods, ['phone_code']);
  assert.equal(roOptions.json().canEditProfile, false);

  // Without shareProfile consent, write endpoints return 403 profile_sharing_required
  const denied = await app.inject({
    method: 'POST', url: '/api/device/profile/contact/verify-identity/send-code',
    payload: { channel: 'phone' },
  });
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.json().error, 'profile_sharing_required');

  // Enable shareProfile
  profileSharing = true;
  pool.setDeviceSharing(true);

  const codeSent = await app.inject({
    method: 'POST', url: '/api/device/profile/contact/verify-identity/send-code',
    payload: { channel: 'phone' },
  });
  assert.equal(codeSent.statusCode, 200);
  assert.equal(codeSent.json().targetHint, '139****9000');
  const { flowId } = codeSent.json();

  const verifiedIdentity = await app.inject({
    method: 'POST', url: '/api/device/profile/contact/verify-identity',
    payload: { method: 'code', flowId, code: '888666' },
  });
  assert.equal(verifiedIdentity.statusCode, 200);
  assert.equal(verifiedIdentity.json().status, 'identity_verified');

  // Attempt binding an email already registered in Logto (but not in local users cache) -> Logto 422 mapped to 409, keeping step-up flow reusable!
  await app.inject({
    method: 'POST', url: '/api/device/profile/contact/bind/send-code',
    payload: { flowId, identifierType: 'email', identifier: 'taken-on-logto@example.test' },
  });
  const upstreamConflict = await app.inject({
    method: 'POST', url: '/api/device/profile/contact/bind/confirm',
    payload: { flowId, code: '888666' },
  });
  assert.equal(upstreamConflict.statusCode, 409);
  assert.equal(upstreamConflict.json().error, 'identifier_already_in_use');

  // Retry right away on the same flowId with an available email -> succeeds without re-verifying Step 1!
  const retrySend = await app.inject({
    method: 'POST', url: '/api/device/profile/contact/bind/send-code',
    payload: { flowId, identifierType: 'email', identifier: 'NewEmail@Example.test' },
  });
  assert.equal(retrySend.statusCode, 200);
  assert.equal(retrySend.json().identifier, 'newemail@example.test');

  const bound = await app.inject({
    method: 'POST', url: '/api/device/profile/contact/bind/confirm',
    payload: { flowId, code: '888666' },
  });
  assert.equal(bound.statusCode, 200, bound.body);
  assert.equal(bound.json().email, 'newemail@example.test');
  assert.equal(bound.json().phone, '8613900139000');
  assert.equal(bound.json().canEditProfile, true);
});

test('expired or missing session OIDC token seamlessly refreshes via OIDC step-up (including MFA) and rejects subject mismatch', async (t) => {
  const { issuer, state } = await startMockLogtoServer(t);
  state.requireMfaOnReauth = true;
  state.validTokens.set('tok-fresh-reauth', {
    sub: 'sub-email',
    hasPassword: true,
    primaryEmail: 'alice@example.test',
    primaryPhone: null,
    freshReauth: true,
  });

  const sessionKey = randomBytes(32);
  const aliceId = '11111111-1111-4111-8111-111111111111';
  const sessionId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const callback = new URL('http://127.0.0.1:14000/auth/callback');

  const pool = createMemoryContactPool({
    users: [{ id: aliceId, name: 'Alice', email: 'alice@example.test', phone: '' }],
    sessions: [{
      id: sessionId,
      userId: aliceId,
      issuer: issuer.href,
      subject: 'sub-email',
      csrf: 'csrf-reauth',
      encryptedOidcTokens: null, // Simulates pre-upgrade or expired token session
    }],
  });

  const app = Fastify({ logger: false });
  const requirePortal = async (request) => {
    const s = pool.sessions.get(sessionId);
    request.auth = { id: s.id, userId: s.userId, issuer: s.issuer, subject: s.subject, csrf: s.csrf, encryptedOidcTokens: s.encryptedOidcTokens };
  };
  registerAccountContacts(app, pool, {
    issuer,
    callback,
    sessionKey,
    region: 'cn',
    auth: { preHandler: requirePortal },
    write: { preHandler: requirePortal },
    createAttempt: async () => {
      const stateParam = 'oidc-state-1';
      const authorization = new URL('/oidc/auth', issuer.origin);
      authorization.search = new URLSearchParams({
        client_id: 'unihub-test',
        redirect_uri: callback.href,
        state: stateParam,
      }).toString();
      return { authorization, verifier: 'v1', state: stateParam, nonce: 'n1' };
    },
    exchangeAuthorization: async () => ({
      claims: { iss: issuer.href, sub: state.reauthSubject, email: 'alice@example.test' },
      tokens: { accessToken: 'tok-fresh-reauth', refreshToken: 'rt-1', expiresAt: Date.now() + 3600_000 },
    }),
  });
  t.after(() => app.close());

  // 1. Subject mismatch during OIDC re-auth is strictly rejected with 403
  state.requireMfaOnReauth = false;
  state.reauthSubject = 'sub-attacker';
  const mismatched = await app.inject({
    method: 'POST', url: '/api/me/contact/verify-identity',
    payload: { method: 'password', password: 'CorrectPassword#1' },
  });
  assert.equal(mismatched.statusCode, 403);
  assert.equal(mismatched.json().error, 'identity_mismatch');
  assert.equal(pool.sessions.get(sessionId).encryptedOidcTokens, null);

  // 2. Valid subject with MFA enabled completes MFA step-up, updates session encryptedOidcTokens, and binds phone
  state.requireMfaOnReauth = true;
  state.reauthSubject = 'sub-email';
  const mfaPrompt = await app.inject({
    method: 'POST', url: '/api/me/contact/verify-identity',
    payload: { method: 'password', password: 'CorrectPassword#1' },
  });
  assert.equal(mfaPrompt.statusCode, 200);
  assert.equal(mfaPrompt.json().status, 'mfa_required');
  assert.deepEqual(mfaPrompt.json().factors, ['Totp']);
  const { flowId } = mfaPrompt.json();

  const mfaOk = await app.inject({
    method: 'POST', url: '/api/me/contact/verify-identity',
    payload: { method: 'mfa', flowId, factor: 'Totp', code: '112233' },
  });
  assert.equal(mfaOk.statusCode, 200);
  assert.equal(mfaOk.json().status, 'identity_verified');

  const unsealed = unsealSessionOidcTokens(sessionKey, pool.sessions.get(sessionId).encryptedOidcTokens);
  assert.equal(unsealed.accessToken, 'tok-fresh-reauth');

  await app.inject({
    method: 'POST', url: '/api/me/contact/bind/send-code',
    payload: { flowId, identifierType: 'phone', identifier: '13600136000' },
  });
  const bound = await app.inject({
    method: 'POST', url: '/api/me/contact/bind/confirm',
    payload: { flowId, code: '888666' },
  });
  assert.equal(bound.statusCode, 200);
  assert.equal(bound.json().phone, '8613600136000');
  assert.equal(bound.json().email, 'alice@example.test');
});

test('lowercases stored mixed-case email during identity code verification and retries commit on token expiration', async (t) => {
  const { issuer, state } = await startMockLogtoServer(t);
  state.validTokens.set('tok-initial', {
    sub: 'sub-mixed',
    hasPassword: true,
    primaryEmail: 'alice@example.test',
    primaryPhone: null,
  });
  state.validTokens.set('tok-refreshed', {
    sub: 'sub-mixed',
    hasPassword: true,
    primaryEmail: 'alice@example.test',
    primaryPhone: null,
  });

  const sessionKey = randomBytes(32);
  const userId = '33333333-3333-4333-8333-333333333333';
  const sessionId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const sealedTokens = sealSessionOidcTokens(sessionKey, {
    accessToken: 'tok-initial',
    refreshToken: 'rt-mixed',
    expiresAt: Date.now() + 3600_000,
    username: '',
  });
  const pool = createMemoryContactPool({
    users: [{ id: userId, name: 'Alice', email: 'Alice@Example.Test', phone: '' }],
    sessions: [{
      id: sessionId,
      userId,
      issuer: issuer.href,
      subject: 'sub-mixed',
      csrf: 'csrf-mixed',
      encryptedOidcTokens: sealedTokens,
    }],
  });

  let refreshCount = 0;
  const app = Fastify({ logger: false });
  const requirePortal = async (request) => {
    const s = pool.sessions.get(sessionId);
    request.auth = { id: s.id, userId: s.userId, issuer: s.issuer, subject: s.subject, csrf: s.csrf, encryptedOidcTokens: s.encryptedOidcTokens };
  };
  registerAccountContacts(app, pool, {
    issuer,
    callback: new URL('http://127.0.0.1:14000/auth/callback'),
    sessionKey,
    region: 'cn',
    auth: { preHandler: requirePortal },
    write: { preHandler: requirePortal },
    refreshOidcToken: async (refreshToken) => {
      assert.equal(refreshToken, 'rt-mixed');
      refreshCount += 1;
      return { accessToken: 'tok-refreshed', refreshToken: 'rt-mixed-2', expiresAt: Date.now() + 3600_000 };
    },
  });
  t.after(() => app.close());

  // Step 1: Send identity code -> must lowercase stored email so Logto recognizes existing primaryEmail
  const sentIdentity = await app.inject({
    method: 'POST', url: '/api/me/contact/verify-identity/send-code',
    payload: { channel: 'email' },
  });
  assert.equal(sentIdentity.statusCode, 200);
  assert.equal(sentIdentity.json().targetHint, 'alice@example.test');
  const { flowId } = sentIdentity.json();

  const verified = await app.inject({
    method: 'POST', url: '/api/me/contact/verify-identity',
    payload: { method: 'code', flowId, code: '888666' },
  });
  assert.equal(verified.statusCode, 200);

  const sentTarget = await app.inject({
    method: 'POST', url: '/api/me/contact/bind/send-code',
    payload: { flowId, identifierType: 'phone', identifier: '13512345678' },
  });
  assert.equal(sentTarget.statusCode, 200);

  // Expire initial token right before confirm -> confirmTargetBind must refresh & succeed
  state.validTokens.delete('tok-initial');
  const confirmed = await app.inject({
    method: 'POST', url: '/api/me/contact/bind/confirm',
    payload: { flowId, code: '888666' },
  });
  assert.equal(confirmed.statusCode, 200, confirmed.body);
  assert.equal(confirmed.json().phone, '8613512345678');
  assert.equal(refreshCount, 1);
});
