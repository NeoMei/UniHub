import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { test } from 'node:test';
import vm from 'node:vm';
import fastify from 'fastify';
import { maskPhoneDisplay, normalizeStoredPhone } from '../src/identity.js';
import { clearSignInExperienceCache, fetchSignInExperience } from '../src/logto-experience.js';
import { registerNativeDeviceAuth } from '../src/native-device-auth.js';

const pinnedAppId = '909e1319-20f9-492c-a659-5d3d24bdcf9a';

function createMockPool() {
  const pending = new Map();
  const requests = [];
  const sessions = new Map();
  const grants = [];
  const existingUsers = [];
  let appEnabled = true;

  const query = async (sql, params = []) => {
    const text = sql.replace(/\s+/g, ' ').trim();
    if (text.startsWith('BEGIN') || text.startsWith('COMMIT') || text.startsWith('ROLLBACK') || text.startsWith('SELECT pg_advisory_')) {
      return { rows: [], rowCount: 0 };
    }
    if (text.startsWith('SELECT 1 FROM apps WHERE id = $1 AND enabled')) {
      return { rows: appEnabled && params[0] === pinnedAppId ? [{ '?column?': 1 }] : [], rowCount: appEnabled && params[0] === pinnedAppId ? 1 : 0 };
    }
    if (text.startsWith('DELETE FROM native_device_requests')) return { rows: [], rowCount: 0 };
    if (text.startsWith('DELETE FROM native_device_authorizations')) return { rows: [], rowCount: 0 };
    if (text.includes('FROM native_device_requests')) {
      return { rows: [{ full: requests.length >= 30 }], rowCount: 1 };
    }
    if (text.startsWith('INSERT INTO native_device_requests')) {
      requests.push(params);
      return { rows: [], rowCount: 1 };
    }
    if (text.startsWith('INSERT INTO native_device_authorizations')) {
      const [id, authHash, appId, sessionId, encryptedFlow, factors] = params;
      pending.set(authHash.toString('hex'), {
        id, app_id: appId, session_id: sessionId, encrypted_flow: encryptedFlow, factors, consumed_at: null,
      });
      return { rows: [], rowCount: 1 };
    }
    if (text.includes('FROM native_device_authorizations')) {
      const [appId, authHash] = params;
      const row = pending.get(authHash.toString('hex'));
      if (!row || row.app_id !== appId || row.consumed_at) return { rows: [], rowCount: 0 };
      return { rows: [row], rowCount: 1 };
    }
    if (text.startsWith('UPDATE native_device_authorizations SET encrypted_flow')) {
      const [id, encryptedFlow] = params;
      for (const row of pending.values()) {
        if (row.id === id) row.encrypted_flow = encryptedFlow;
      }
      return { rows: [], rowCount: 1 };
    }
    if (text.startsWith('UPDATE native_device_authorizations SET consumed_at')) {
      const [id] = params;
      for (const row of pending.values()) {
        if (row.id === id && !row.consumed_at) {
          row.consumed_at = new Date();
          return { rows: [], rowCount: 1 };
        }
      }
      return { rows: [], rowCount: 0 };
    }
    if (text.includes('FROM portal_sessions s JOIN oidc_identities i USING (issuer, subject)')) {
      const session = sessions.get(params[0]);
      return { rows: session ? [session] : [], rowCount: session ? 1 : 0 };
    }
    if (text.includes('FROM accounts') && text.includes('owner_id = $1')) {
      const session = [...sessions.values()].find(s => s.userId === params[0]);
      if (!session) return { rows: [], rowCount: 0 };
      return {
        rows: [{ id: session.activeAccountId, kind: 'personal', name: '个人账户', owner_id: session.userId, role: 'owner', access_tier: 'paid' }],
        rowCount: 1,
      };
    }
    if (text.startsWith('SELECT id FROM accounts WHERE id = $1 FOR SHARE')) {
      return { rows: [{ id: params[0] }], rowCount: 1 };
    }
    if (text.includes('FROM portal_sessions s JOIN oidc_identities i ON i.issuer = s.issuer')) {
      const session = sessions.get(params[0]);
      if (!session) return { rows: [], rowCount: 0 };
      return { rows: [{ id: session.id, user_id: session.userId, expires_at: new Date(Date.now() + 8 * 3600_000) }], rowCount: 1 };
    }
    if (text.startsWith('INSERT INTO user_app_authorizations') || text.startsWith('INSERT INTO device_profile_grants')) {
      return { rows: [], rowCount: 1 };
    }
    if (text.startsWith('INSERT INTO device_authorizations')) {
      const expiresAt = new Date(Date.now() + 8 * 3600_000);
      grants.push({ id: params[0], accountId: params[7], accessTokenHash: params[8] });
      return { rows: [{ expiresAt }], rowCount: 1 };
    }
    if (text.startsWith("SELECT 1 FROM users WHERE email <> '' AND lower(email) = lower($1)")) {
      const hit = existingUsers.some(u => u.email && u.email.toLowerCase() === String(params[0]).toLowerCase());
      return { rows: hit ? [{ '?column?': 1 }] : [], rowCount: hit ? 1 : 0 };
    }
    if (text.startsWith("SELECT 1 FROM users WHERE phone <> '' AND phone = $1")) {
      const hit = existingUsers.some(u => u.phone && u.phone === String(params[0]));
      return { rows: hit ? [{ '?column?': 1 }] : [], rowCount: hit ? 1 : 0 };
    }
    throw new Error(`Unhandled SQL in mock pool: ${text}`);
  };

  return {
    query,
    existingUsers,
    connect: async () => ({ query, release: () => {} }),
    registerSession: (input) => {
      const id = randomUUID();
      const userId = randomUUID();
      const accountId = randomUUID();
      sessions.set(id, {
        id, issuer: input.issuer, subject: input.subject, csrf: input.csrf,
        activeAccountId: accountId, userId, name: input.name || input.fallbackName, email: input.email,
        avatarAvailable: false, profileVersion: 1,
      });
      return id;
    },
    setEnabled: (v) => { appEnabled = v; },
    grants,
  };
}

test('native device auth supports capability discovery, email/username login, and email code registration with password retry', async (t) => {
  clearSignInExperienceCache();
  const logtoEvents = [];
  let verifyCodeCount = 0;
  let profilePasswordAttempt = 0;
  let lastAuth = null;

  const provider = createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
    const send = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(data === undefined ? '' : JSON.stringify(data));
    };

    if (url.pathname === '/api/.well-known/sign-in-exp') {
      return send(200, {
        signInMode: 'SignInAndRegister',
        signIn: {
          methods: [
            { identifier: 'email', password: true, verificationCode: true },
            { identifier: 'username', password: true, verificationCode: false },
          ],
        },
        signUp: { identifiers: ['email'], password: true, verify: true },
        forgotPassword: { email: true, phone: false },
        passwordPolicy: {
          length: { min: 10, max: 128 },
          characterTypes: { min: 2 },
          rejects: { repetitionAndSequence: true, pwned: true, userInfo: true },
        },
      });
    }
    if (url.pathname === '/oidc/auth') {
      lastAuth = url;
      res.writeHead(303, { location: '/sign-in', 'set-cookie': 'interaction=test; Path=/; HttpOnly' }).end();
      return;
    }
    if (url.pathname === '/oidc/auth/resume') {
      const target = new URL(lastAuth.searchParams.get('redirect_uri'));
      target.search = new URLSearchParams({ state: lastAuth.searchParams.get('state'), code: 'auth-code-1' });
      res.writeHead(303, { location: target.href }).end();
      return;
    }
    if (url.pathname === '/api/experience' && req.method === 'PUT') {
      logtoEvents.push({ step: 'interaction', event: body.interactionEvent });
      return send(204);
    }
    if (url.pathname === '/api/experience/verification/password') {
      logtoEvents.push({ step: 'password', identifier: body.identifier });
      if (body.password !== 'StrongPass9!') return send(422, { code: 'session.invalid_credentials' });
      return send(200, { verificationId: 'pw-verif-1' });
    }
    if (url.pathname === '/api/experience/verification/verification-code') {
      logtoEvents.push({ step: 'code_send', event: body.interactionEvent, identifier: body.identifier });
      return send(200, { verificationId: 'code-verif-1' });
    }
    if (url.pathname === '/api/experience/verification/verification-code/verify') {
      verifyCodeCount += 1;
      if (body.code === '000000') return send(422, { code: 'verification_code.code_mismatch' });
      if (body.code === '999999') return send(422, { code: 'verification_code.expired' });
      return send(200, { verificationId: 'verified-id-1' });
    }
    if (url.pathname === '/api/experience/profile' && body?.type === 'password') {
      profilePasswordAttempt += 1;
      if (body.value === 'pwned-12345') {
        return send(422, {
          code: 'password.rejected',
          data: [
            { code: 'password_rejected.pwned' },
            { code: 'password_rejected.restricted.sequence' },
          ],
        });
      }
      return send(204);
    }
    if (url.pathname === '/api/experience/identification') return send(204);
    if (url.pathname === '/api/experience/submit') return send(200, { redirectTo: '/oidc/auth/resume' });
    return send(404, { code: 'not_found' });
  });

  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => provider.close(resolve)));

  const issuer = new URL(`http://127.0.0.1:${provider.address().port}/oidc`);
  const origin = new URL('https://unihub.example.test');
  const callback = new URL('/auth/callback', origin);
  const pool = createMockPool();
  const app = fastify();

  registerNativeDeviceAuth(app, pool, {
    deviceAppId: pinnedAppId,
    origin,
    issuer,
    callback,
    sessionKey: randomBytes(32),
    region: 'cn',
    readCapabilities: () => fetchSignInExperience(issuer),
    createAttempt: async () => {
      const capabilities = await fetchSignInExperience(issuer);
      const state = randomBytes(12).toString('base64url');
      const auth = new URL('/oidc/auth', issuer);
      auth.searchParams.set('client_id', 'test-client');
      auth.searchParams.set('redirect_uri', callback.href);
      auth.searchParams.set('state', state);
      return { capabilities, authorization: auth, verifier: 'v', state, nonce: 'n' };
    },
    exchangeAuthorization: async () => ({
      iss: issuer.href, sub: 'sub-email-user', name: 'Alice', email: 'alice@example.com',
    }),
    createPortalSession: input => pool.registerSession(input),
  });
  t.after(() => app.close());

  // 1. Capability discovery filters out legacy username when signUp only uses email
  const methodsRes = await app.inject({ method: 'GET', url: `/api/device/native/methods?appId=${pinnedAppId}` });
  assert.equal(methodsRes.statusCode, 200);
  const methods = methodsRes.json();
  assert.deepEqual(methods.signIn.methods, [
    { identifier: 'email', password: true, verificationCode: true },
  ]);
  assert.deepEqual(methods.signUp, { enabled: true, identifiers: ['email'], password: true, verify: true });
  assert.equal(methods.forgotPassword.url, 'https://unihub.example.test/forgot-password');
  assert.deepEqual(methods.passwordPolicy, {
    minLength: 10, maxLength: 128, characterTypesMin: 2,
    rejectSequences: true, rejectPwned: true, rejectUserInfo: true, asciiPrintableOnly: true,
  });

  // 2. Email password login (explicit identifierType + normalized lowercase)
  const emailLogin = await app.inject({
    method: 'POST', url: '/api/device/native/login',
    payload: { appId: pinnedAppId, identifierType: 'email', identifier: 'Alice@Example.com', password: 'StrongPass9!' },
  });
  assert.equal(emailLogin.statusCode, 200, emailLogin.body);
  assert.equal(emailLogin.json().status, 'issued');
  assert.deepEqual(logtoEvents.at(-1), { step: 'password', identifier: { type: 'email', value: 'alice@example.com' } });

  // 3. Legacy username sign-in is rejected when username is not an active sign-up identifier,
  // while backward-compat auto-detected email in username field continues to work.
  const userLogin = await app.inject({
    method: 'POST', url: '/api/device/native/login',
    payload: { appId: pinnedAppId, username: 'NeoMei', password: 'StrongPass9!' },
  });
  assert.equal(userLogin.statusCode, 422, userLogin.body);

  const legacyEmailLogin = await app.inject({
    method: 'POST', url: '/api/device/native/login',
    payload: { appId: pinnedAppId, username: 'Bob@Example.com', password: 'StrongPass9!' },
  });
  assert.equal(legacyEmailLogin.statusCode, 200, legacyEmailLogin.body);
  assert.deepEqual(logtoEvents.at(-1), { step: 'password', identifier: { type: 'email', value: 'bob@example.com' } });

  // 4. Email verification-code registration + cooldown + wrong code + password retry after code verified
  const sendReg = await app.inject({
    method: 'POST', url: '/api/device/native/code/send',
    payload: { appId: pinnedAppId, intent: 'register', identifierType: 'email', identifier: 'NewUser@Example.com' },
  });
  assert.equal(sendReg.statusCode, 200, sendReg.body);
  const regChallenge = sendReg.json();
  assert.equal(regChallenge.status, 'verification_required');
  assert.equal(regChallenge.identifier, 'newuser@example.com');
  assert.equal(regChallenge.requirePassword, true);

  const earlyResend = await app.inject({
    method: 'POST', url: '/api/device/native/code/resend',
    payload: { appId: pinnedAppId, verificationId: regChallenge.verificationId },
  });
  assert.equal(earlyResend.statusCode, 429);
  assert.equal(earlyResend.json().error, 'rate_limited');

  const wrongCode = await app.inject({
    method: 'POST', url: '/api/device/native/code/verify',
    payload: { appId: pinnedAppId, verificationId: regChallenge.verificationId, code: '000000', password: 'StrongPass9!' },
  });
  assert.equal(wrongCode.statusCode, 422);
  assert.deepEqual(wrongCode.json(), { error: 'invalid_verification_code' });

  // Valid code + rejected password -> preserves verified progress with codeVerified: true
  const weakPwd = await app.inject({
    method: 'POST', url: '/api/device/native/code/verify',
    payload: { appId: pinnedAppId, verificationId: regChallenge.verificationId, code: '123456', password: 'pwned-12345' },
  });
  assert.equal(weakPwd.statusCode, 422);
  assert.deepEqual(weakPwd.json(), {
    error: 'invalid_password',
    password_issues: ['pwned', 'sequential_character'],
    codeVerified: true,
  });
  const countBeforeRetry = verifyCodeCount;

  // Retry with strong password and NO code -> skips code verification and issues session!
  const retryPwd = await app.inject({
    method: 'POST', url: '/api/device/native/code/verify',
    payload: { appId: pinnedAppId, verificationId: regChallenge.verificationId, password: 'StrongPass9!' },
  });
  assert.equal(retryPwd.statusCode, 200, retryPwd.body);
  assert.equal(retryPwd.json().status, 'issued');
  assert.equal(verifyCodeCount, countBeforeRetry);
  assert.equal(profilePasswordAttempt, 2);

  // 5. Email verification-code login
  const sendLogin = await app.inject({
    method: 'POST', url: '/api/device/native/code/send',
    payload: { appId: pinnedAppId, intent: 'login', identifierType: 'email', identifier: 'alice@example.com' },
  });
  assert.equal(sendLogin.statusCode, 200, sendLogin.body);
  assert.equal(sendLogin.json().requirePassword, false);
  const verifyLogin = await app.inject({
    method: 'POST', url: '/api/device/native/code/verify',
    payload: { appId: pinnedAppId, verificationId: sendLogin.json().verificationId, code: '654321' },
  });
  assert.equal(verifyLogin.statusCode, 200, verifyLogin.body);
  assert.equal(verifyLogin.json().status, 'issued');
});

test('portal-password.js evaluates UniHub password rules and confirm-password match live on input', async () => {
  const source = await readFile(new URL('../src/portal-password.js', import.meta.url), 'utf8');
  const makeNode = (attrs = {}) => {
    const listeners = new Map();
    const map = new Map(Object.entries(attrs));
    return {
      value: attrs.value ?? '',
      type: attrs.type ?? 'password',
      textContent: '',
      getAttribute: (k) => map.get(k) ?? null,
      setAttribute: (k, v) => map.set(k, String(v)),
      removeAttribute: (k) => map.delete(k),
      addEventListener: (ev, fn) => listeners.set(ev, fn),
      emit: (ev) => listeners.get(ev)?.(),
    };
  };

  const rules = {
    length: makeNode({ 'data-rule': 'length', 'data-state': 'idle' }),
    ascii: makeNode({ 'data-rule': 'ascii', 'data-state': 'idle' }),
    charTypes: makeNode({ 'data-rule': 'charTypes', 'data-state': 'idle' }),
    sequence: makeNode({ 'data-rule': 'sequence', 'data-state': 'idle' }),
    userInfo: makeNode({ 'data-rule': 'userInfo', 'data-state': 'idle' }),
  };
  const passwordInput = makeNode({ id: 'password' });
  const confirmInput = makeNode({ id: 'confirm-password' });
  const confirmFeedback = makeNode({ id: 'confirm-password-feedback' });
  const identifierInput = makeNode({ id: 'verified-account', value: 'alice.chen@example.com' });
  const form = {
    querySelector: (sel) => {
      if (sel === '#password') return passwordInput;
      if (sel === '#confirm-password') return confirmInput;
      if (sel === '#confirm-password-feedback') return confirmFeedback;
      if (sel === '#verified-account, #identifier, #username') return identifierInput;
      return null;
    },
  };
  const container = {
    closest: () => form,
    getAttribute: (k) => k === 'data-password-policy'
      ? JSON.stringify({ minLength: 10, maxLength: 64, characterTypesMin: 2, rejectSequences: true, rejectUserInfo: true })
      : '',
    querySelector: (sel) => {
      const m = /^\[data-rule="([^"]+)"\]$/.exec(sel);
      return m ? rules[m[1]] ?? null : null;
    },
  };
  const toggleBtn = makeNode({ 'data-password-toggle': 'password' });

  const sandbox = {
    document: {
      readyState: 'complete',
      querySelectorAll: (sel) => sel === '[data-password-policy]' ? [container] : sel === '[data-password-toggle]' ? [toggleBtn] : [],
      getElementById: (id) => id === 'password' ? passwordInput : null,
      addEventListener: () => {},
    },
  };
  vm.runInNewContext(source, sandbox);

  // Initially idle
  assert.equal(rules.length.getAttribute('data-state'), 'idle');

  // Weak password: short, sequence 123, contains alice, single char type
  passwordInput.value = 'alice123';
  passwordInput.emit('input');
  assert.equal(rules.length.getAttribute('data-state'), 'fail');
  assert.equal(rules.ascii.getAttribute('data-state'), 'pass');
  assert.equal(rules.charTypes.getAttribute('data-state'), 'pass');
  assert.equal(rules.sequence.getAttribute('data-state'), 'fail');
  assert.equal(rules.userInfo.getAttribute('data-state'), 'fail');
  assert.equal(passwordInput.getAttribute('aria-invalid'), 'true');

  // Non-ASCII character fails ascii rule
  passwordInput.value = 'Strong中文Password!';
  passwordInput.emit('input');
  assert.equal(rules.ascii.getAttribute('data-state'), 'fail');

  // Valid strong password passes all rules
  passwordInput.value = 'X9$mK7!vQ2';
  passwordInput.emit('input');
  assert.equal(rules.length.getAttribute('data-state'), 'pass');
  assert.equal(rules.ascii.getAttribute('data-state'), 'pass');
  assert.equal(rules.charTypes.getAttribute('data-state'), 'pass');
  assert.equal(rules.sequence.getAttribute('data-state'), 'pass');
  assert.equal(rules.userInfo.getAttribute('data-state'), 'pass');
  assert.equal(passwordInput.getAttribute('aria-invalid'), 'false');

  // Confirm password live feedback
  confirmInput.value = 'different';
  confirmInput.emit('input');
  assert.equal(confirmFeedback.getAttribute('data-state'), 'fail');
  confirmInput.value = 'X9$mK7!vQ2';
  confirmInput.emit('input');
  assert.equal(confirmFeedback.getAttribute('data-state'), 'pass');

  // Show/hide password toggle
  toggleBtn.emit('click');
  assert.equal(passwordInput.type, 'text');
  assert.equal(toggleBtn.textContent, '隐藏');
  toggleBtn.emit('click');
  assert.equal(passwordInput.type, 'password');
  assert.equal(toggleBtn.textContent, '显示');

  // Phone number identifier triggers userInfo rule even when typed with +86 prefix
  identifierInput.value = '+86 138 0013 8000';
  passwordInput.value = 'My13800138000!Pass';
  passwordInput.emit('input');
  assert.equal(rules.userInfo.getAttribute('data-state'), 'fail');
});

test('phone normalization, masking, and native device passwordless SMS registration/login flow', async (t) => {
  assert.equal(normalizeStoredPhone('+86 138-0013-8000'), '8613800138000');
  assert.equal(normalizeStoredPhone('13800138000'), '13800138000');
  assert.equal(normalizeStoredPhone('abc'), '');
  assert.equal(maskPhoneDisplay('8613800138000'), '138****8000');
  assert.equal(maskPhoneDisplay('+86 138 0013 8000'), '138****8000');
  assert.equal(maskPhoneDisplay('13800138000'), '138****8000');
  assert.equal(maskPhoneDisplay('+1 415 555 0100'), '+1415****0100');
  assert.equal(maskPhoneDisplay('1234567'), '12****67');
  assert.equal(maskPhoneDisplay(''), '');

  clearSignInExperienceCache();
  const capturedSessions = [];
  const logtoEvents = [];
  let lastAuth = null;

  const provider = createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
    const send = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(data === undefined ? '' : JSON.stringify(data));
    };

    if (url.pathname === '/api/.well-known/sign-in-exp') {
      return send(200, {
        signInMode: 'SignInAndRegister',
        signIn: {
          methods: [
            { identifier: 'phone', password: false, verificationCode: true },
            { identifier: 'email', password: true, verificationCode: true },
          ],
        },
        signUp: { identifiers: ['phone', 'email'], password: false, verify: true },
        forgotPassword: { email: true, phone: true },
      });
    }
    if (url.pathname === '/oidc/auth') {
      lastAuth = url;
      res.writeHead(303, { location: '/sign-in', 'set-cookie': 'interaction=sms; Path=/; HttpOnly' }).end();
      return;
    }
    if (url.pathname === '/oidc/auth/resume') {
      const target = new URL(lastAuth.searchParams.get('redirect_uri'));
      target.search = new URLSearchParams({ state: lastAuth.searchParams.get('state'), code: 'sms-auth-code' });
      res.writeHead(303, { location: target.href }).end();
      return;
    }
    if (url.pathname === '/api/experience' && req.method === 'PUT') {
      logtoEvents.push({ step: 'interaction', event: body.interactionEvent });
      return send(204);
    }
    if (url.pathname === '/api/experience/verification/verification-code') {
      logtoEvents.push({ step: 'code_send', event: body.interactionEvent, identifier: body.identifier });
      return send(200, { verificationId: 'sms-verif-1' });
    }
    if (url.pathname === '/api/experience/verification/verification-code/verify') {
      logtoEvents.push({ step: 'code_verify', identifier: body.identifier, code: body.code });
      return send(200, { verificationId: 'sms-verified-1' });
    }
    if (url.pathname === '/api/experience/identification') return send(204);
    if (url.pathname === '/api/experience/submit') return send(200, { redirectTo: '/oidc/auth/resume' });
    return send(404, { code: 'not_found' });
  });

  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => provider.close(resolve)));

  const issuer = new URL(`http://127.0.0.1:${provider.address().port}/oidc`);
  const origin = new URL('https://unihub.example.test');
  const callback = new URL('/auth/callback', origin);
  const pool = createMockPool();
  const app = fastify();

  registerNativeDeviceAuth(app, pool, {
    deviceAppId: pinnedAppId,
    origin,
    issuer,
    callback,
    sessionKey: randomBytes(32),
    region: 'cn',
    readCapabilities: () => fetchSignInExperience(issuer),
    createAttempt: async () => {
      const capabilities = await fetchSignInExperience(issuer);
      const state = randomBytes(12).toString('base64url');
      const auth = new URL('/oidc/auth', issuer);
      auth.searchParams.set('client_id', 'test-client');
      auth.searchParams.set('redirect_uri', callback.href);
      auth.searchParams.set('state', state);
      return { capabilities, authorization: auth, verifier: 'v', state, nonce: 'n' };
    },
    exchangeAuthorization: async () => ({
      iss: issuer.href, sub: 'sub-sms-user', phone_number: '+8613800138000',
    }),
    createPortalSession: input => {
      capturedSessions.push(input);
      return pool.registerSession(input);
    },
  });
  t.after(() => app.close());

  const methodsRes = await app.inject({ method: 'GET', url: `/api/device/native/methods?appId=${pinnedAppId}` });
  assert.equal(methodsRes.statusCode, 200);
  assert.deepEqual(methodsRes.json().signUp, { enabled: true, identifiers: ['phone', 'email'], password: false, verify: true });
  assert.equal(methodsRes.json().forgotPassword.phone, true);

  // Send SMS code for passwordless registration with CN 11-digit phone number
  const sendRes = await app.inject({
    method: 'POST', url: '/api/device/native/code/send',
    payload: { appId: pinnedAppId, intent: 'register', identifierType: 'phone', identifier: '138 0013-8000' },
  });
  assert.equal(sendRes.statusCode, 200, sendRes.body);
  const sent = sendRes.json();
  assert.equal(sent.identifierType, 'phone');
  assert.equal(sent.identifier, '8613800138000');
  assert.equal(sent.requirePassword, false);

  // Verify SMS code without password -> issues bearer and masks fallback display name + stores phone
  const verifyRes = await app.inject({
    method: 'POST', url: '/api/device/native/code/verify',
    payload: { appId: pinnedAppId, verificationId: sent.verificationId, code: '654321' },
  });
  assert.equal(verifyRes.statusCode, 200, verifyRes.body);
  assert.equal(verifyRes.json().status, 'issued');
  assert.equal(capturedSessions.length, 1);
  assert.equal(capturedSessions[0].phone, '+8613800138000');
  assert.equal(capturedSessions[0].fallbackName, '138****8000');

  // Verify SMS code login also works cleanly
  const loginSend = await app.inject({
    method: 'POST', url: '/api/device/native/code/send',
    payload: { appId: pinnedAppId, intent: 'login', identifierType: 'phone', identifier: '13800138000' },
  });
  assert.equal(loginSend.statusCode, 200, loginSend.body);
  const loginVerify = await app.inject({
    method: 'POST', url: '/api/device/native/code/verify',
    payload: { appId: pinnedAppId, verificationId: loginSend.json().verificationId, code: '654321' },
  });
  assert.equal(loginVerify.statusCode, 200, loginVerify.body);
  assert.equal(loginVerify.json().status, 'issued');
});

test('native device registration API supports optional email/phone secondary binding, conflict guard, skip, and token isolation', async (t) => {
  clearSignInExperienceCache();
  const otherAppId = '909e1319-20f9-492c-a659-5d3d24bdcf9b';
  const capturedSessions = [];
  const createdAccounts = [];
  const logtoTakenEmails = new Set(['logto-used@example.test']);
  const verifications = new Map();
  let codeSeq = 0;
  let currentProfile = {};
  let lastState = '';
  let failNextSubmit = false;

  const provider = createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(body === undefined ? '' : JSON.stringify(body));
    };
    const readJson = async () => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      return chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
    };

    if (url.pathname === '/api/.well-known/sign-in-exp') {
      return send(200, {
        signInMode: 'SignInAndRegister',
        signUp: { identifiers: ['phone', 'email'], password: true, verify: true },
        signIn: {
          methods: [
            { identifier: 'phone', password: true, verificationCode: true },
            { identifier: 'email', password: true, verificationCode: true },
          ],
        },
        forgotPassword: { email: true, phone: true },
        passwordPolicy: { length: { min: 8 } },
      });
    }
    if (url.pathname === '/oidc/auth') {
      lastState = url.searchParams.get('state') ?? '';
      currentProfile = {};
      res.writeHead(303, { location: '/sign-in', 'set-cookie': 'interaction=natbind; Path=/; HttpOnly' }).end();
      return;
    }
    if (url.pathname === '/oidc/auth/resume') {
      const target = new URL('https://unihub.example.test/auth/callback');
      target.search = new URLSearchParams({ state: lastState, code: 'oidc-code-bind' });
      res.writeHead(303, { location: target.href }).end();
      return;
    }
    if (url.pathname.startsWith('/api/experience')) {
      const body = await readJson();
      if (url.pathname === '/api/experience' && req.method === 'PUT') return send(204);
      if (url.pathname === '/api/experience/verification/verification-code') {
        codeSeq += 1;
        const vid = `nat-vid-${codeSeq}`;
        verifications.set(vid, { identifier: body.identifier, verified: false });
        return send(200, { verificationId: vid });
      }
      if (url.pathname === '/api/experience/verification/verification-code/verify') {
        if (body.code !== '654321') return send(400, { code: 'verification_code.code_mismatch' });
        const rec = verifications.get(body.verificationId);
        if (!rec || rec.identifier.type !== body.identifier.type || rec.identifier.value !== body.identifier.value) {
          return send(400, { code: 'verification_code.not_found' });
        }
        rec.verified = true;
        return send(200, { verificationId: body.verificationId });
      }
      if (url.pathname === '/api/experience/profile') {
        if (body.type === 'password') {
          currentProfile.password = body.value;
          return send(204);
        }
        if (body.type === 'email' || body.type === 'phone') {
          const rec = verifications.get(body.verificationId);
          if (!rec?.verified) return send(404, { code: 'session.verification_session_not_found' });
          if (body.type === 'email') {
            if (logtoTakenEmails.has(rec.identifier.value)) return send(422, { code: 'user.email_already_in_use' });
            currentProfile.email = rec.identifier.value;
          } else {
            currentProfile.phone = rec.identifier.value;
          }
          return send(204);
        }
        return send(400, { code: 'guard.invalid_input' });
      }
      if (url.pathname === '/api/experience/identification') {
        createdAccounts.push({ sub: `sub-nat-${createdAccounts.length + 1}`, ...currentProfile });
        return send(201);
      }
      if (url.pathname === '/api/experience/submit') {
        if (failNextSubmit) {
          failNextSubmit = false;
          return send(503, {});
        }
        return send(200, { redirectTo: new URL('/oidc/auth/resume', url).href });
      }
    }
    return send(404, {});
  });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => provider.close(resolve)));

  const issuer = new URL(`http://127.0.0.1:${provider.address().port}/oidc`);
  const origin = new URL('https://unihub.example.test');
  const callback = new URL('/auth/callback', origin);
  const pool = createMockPool();
  pool.existingUsers.push({ email: 'db-used@example.test', phone: '8613500135000' });
  const app = fastify();

  registerNativeDeviceAuth(app, pool, {
    deviceAppId: pinnedAppId,
    nativeAppIds: [pinnedAppId, otherAppId],
    origin, issuer, callback, sessionKey: randomBytes(32), region: 'cn',
    codeResendCooldownMs: 60_000,
    readCapabilities: () => fetchSignInExperience(issuer),
    createAttempt: async () => {
      const capabilities = await fetchSignInExperience(issuer);
      const state = randomBytes(12).toString('base64url');
      const auth = new URL('/oidc/auth', issuer);
      auth.searchParams.set('client_id', 'test-client');
      auth.searchParams.set('redirect_uri', callback.href);
      auth.searchParams.set('state', state);
      return { capabilities, authorization: auth, verifier: 'v', state, nonce: 'n' };
    },
    exchangeAuthorization: async () => {
      const latest = createdAccounts.at(-1);
      return {
        iss: issuer.href,
        sub: latest.sub,
        email: latest.email ?? '',
        phone_number: latest.phone ? `+${latest.phone}` : '',
      };
    },
    createPortalSession: input => {
      capturedSessions.push(input);
      return pool.registerSession(input);
    },
  });
  t.after(() => app.close());

  // 1. Capability discovery exposes secondaryContactBinding
  const methodsRes = await app.inject({ method: 'GET', url: `/api/device/native/methods?appId=${pinnedAppId}` });
  assert.equal(methodsRes.statusCode, 200);
  assert.deepEqual(methodsRes.json().secondaryContactBinding, {
    enabled: true,
    optional: true,
    byPrimary: { phone: 'email', email: 'phone' },
  });

  // 2. Phone signup with allowSecondaryBinding: true -> bind Email
  const send1 = await app.inject({
    method: 'POST', url: '/api/device/native/code/send',
    payload: {
      appId: pinnedAppId, intent: 'register', identifierType: 'phone',
      identifier: '13800138009', allowSecondaryBinding: true,
    },
  });
  assert.equal(send1.statusCode, 200, send1.body);
  assert.equal(send1.json().secondaryBindingType, 'email');

  // Cannot use verificationId on /register/bind/*
  const wrongTokenOnBind = await app.inject({
    method: 'POST', url: '/api/device/native/register/bind/skip',
    payload: { appId: pinnedAppId, bindingId: send1.json().verificationId },
  });
  assert.equal(wrongTokenOnBind.statusCode, 409);

  const verify1 = await app.inject({
    method: 'POST', url: '/api/device/native/code/verify',
    payload: {
      appId: pinnedAppId, verificationId: send1.json().verificationId,
      code: '654321', password: 'StrongPassword9!',
    },
  });
  assert.equal(verify1.statusCode, 200, verify1.body);
  const bindChallenge = verify1.json();
  assert.equal(bindChallenge.status, 'secondary_binding_optional');
  assert.equal(bindChallenge.primaryIdentifierType, 'phone');
  assert.equal(bindChallenge.primaryIdentifier, '8613800138009');
  assert.equal(bindChallenge.secondaryIdentifierType, 'email');
  assert.equal(bindChallenge.optional, true);
  assert.equal(createdAccounts.length, 0, 'account must not be created before bind or skip');

  // Token isolation: bindingId rejected by /mfa, /code/verify, and /authorize
  assert.equal((await app.inject({
    method: 'POST', url: '/api/device/native/mfa',
    payload: { appId: pinnedAppId, authorizationId: bindChallenge.bindingId, factor: 'Totp', code: '123456' },
  })).statusCode, 400);
  assert.equal((await app.inject({
    method: 'POST', url: '/api/device/native/code/verify',
    payload: { appId: pinnedAppId, verificationId: bindChallenge.bindingId, code: '654321' },
  })).statusCode, 409);

  // Wrong secondary type rejected (phone signup cannot bind phone)
  assert.equal((await app.inject({
    method: 'POST', url: '/api/device/native/register/bind/send',
    payload: { appId: pinnedAppId, bindingId: bindChallenge.bindingId, identifierType: 'phone', identifier: '13900139000' },
  })).statusCode, 400);

  // Invalid email format rejected with 422
  assert.equal((await app.inject({
    method: 'POST', url: '/api/device/native/register/bind/send',
    payload: { appId: pinnedAppId, bindingId: bindChallenge.bindingId, identifier: 'not-an-email' },
  })).statusCode, 422);

  // Local DB conflict rejected with 409 without sending code
  const seqBeforeDbConflict = codeSeq;
  const dbConflict = await app.inject({
    method: 'POST', url: '/api/device/native/register/bind/send',
    payload: { appId: pinnedAppId, bindingId: bindChallenge.bindingId, identifier: 'DB-USED@example.test' },
  });
  assert.equal(dbConflict.statusCode, 409);
  assert.deepEqual(dbConflict.json(), { error: 'identifier_already_in_use', identifierType: 'email' });
  assert.equal(codeSeq, seqBeforeDbConflict);

  // Logto-side conflict on confirm returns 409 and does NOT create an orphan phone-only account!
  const sendLogtoConflict = await app.inject({
    method: 'POST', url: '/api/device/native/register/bind/send',
    payload: { appId: pinnedAppId, bindingId: bindChallenge.bindingId, identifier: 'logto-used@example.test' },
  });
  assert.equal(sendLogtoConflict.statusCode, 200, sendLogtoConflict.body);
  const confirmLogtoConflict = await app.inject({
    method: 'POST', url: '/api/device/native/register/bind/confirm',
    payload: { appId: pinnedAppId, bindingId: bindChallenge.bindingId, code: '654321' },
  });
  assert.equal(confirmLogtoConflict.statusCode, 409);
  assert.deepEqual(confirmLogtoConflict.json(), { error: 'identifier_already_in_use', identifierType: 'email' });
  assert.equal(createdAccounts.length, 0);

  // Fresh email -> send -> early resend (429) -> wrong code (422) -> transient 502 submit retry -> issued with BOTH phone & email!
  const sendFresh = await app.inject({
    method: 'POST', url: '/api/device/native/register/bind/send',
    payload: { appId: pinnedAppId, bindingId: bindChallenge.bindingId, identifierType: 'email', identifier: 'Bound@Example.Test' },
  });
  assert.equal(sendFresh.statusCode, 200, sendFresh.body);
  assert.equal(sendFresh.json().identifier, 'bound@example.test');

  const earlyResend = await app.inject({
    method: 'POST', url: '/api/device/native/register/bind/resend',
    payload: { appId: pinnedAppId, bindingId: bindChallenge.bindingId },
  });
  assert.equal(earlyResend.statusCode, 429);

  const badCode = await app.inject({
    method: 'POST', url: '/api/device/native/register/bind/confirm',
    payload: { appId: pinnedAppId, bindingId: bindChallenge.bindingId, code: '000000' },
  });
  assert.equal(badCode.statusCode, 422);
  assert.deepEqual(badCode.json(), { error: 'invalid_verification_code' });

  failNextSubmit = true;
  const submitFail = await app.inject({
    method: 'POST', url: '/api/device/native/register/bind/confirm',
    payload: { appId: pinnedAppId, bindingId: bindChallenge.bindingId, code: '654321' },
  });
  assert.equal(submitFail.statusCode, 502);
  assert.equal(createdAccounts.length, 1);

  const retryConfirm = await app.inject({
    method: 'POST', url: '/api/device/native/register/bind/confirm',
    payload: { appId: pinnedAppId, bindingId: bindChallenge.bindingId },
  });
  assert.equal(retryConfirm.statusCode, 200, retryConfirm.body);
  assert.equal(retryConfirm.json().status, 'issued');
  assert.equal(createdAccounts.length, 1, 'retry must not create a second account');
  assert.equal(capturedSessions[0].phone, '+8613800138009');
  assert.equal(capturedSessions[0].email, 'bound@example.test');

  // Replaying consumed bindingId is rejected
  assert.equal((await app.inject({
    method: 'POST', url: '/api/device/native/register/bind/skip',
    payload: { appId: pinnedAppId, bindingId: bindChallenge.bindingId },
  })).statusCode, 409);

  // 3. Email signup with allowSecondaryBinding: true -> skip -> issued with email only
  const send2 = await app.inject({
    method: 'POST', url: '/api/device/native/code/send',
    payload: {
      appId: pinnedAppId, intent: 'register', identifierType: 'email',
      identifier: 'skipper@example.test', allowSecondaryBinding: true,
    },
  });
  assert.equal(send2.statusCode, 200);
  assert.equal(send2.json().secondaryBindingType, 'phone');
  const verify2 = await app.inject({
    method: 'POST', url: '/api/device/native/code/verify',
    payload: {
      appId: pinnedAppId, verificationId: send2.json().verificationId,
      code: '654321', password: 'StrongPassword9!',
    },
  });
  assert.equal(verify2.statusCode, 200);
  assert.equal(verify2.json().status, 'secondary_binding_optional');
  assert.equal(verify2.json().secondaryIdentifierType, 'phone');

  const skip2 = await app.inject({
    method: 'POST', url: '/api/device/native/register/bind/skip',
    payload: { appId: pinnedAppId, bindingId: verify2.json().bindingId },
  });
  assert.equal(skip2.statusCode, 200, skip2.body);
  assert.equal(skip2.json().status, 'issued');
  assert.equal(capturedSessions[1].email, 'skipper@example.test');
  assert.equal(capturedSessions[1].phone, '');
});
