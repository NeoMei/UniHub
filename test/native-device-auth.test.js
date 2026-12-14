import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { clearSignInExperienceCache } from '../src/logto-experience.js';

const pinnedAppId = '909e1319-20f9-492c-a659-5d3d24bdcf9a';

async function fixture(t, behavior = {}) {
  const connectionString = process.env.UNIHUB_TEST_DATABASE_URL;
  assert.ok(connectionString, 'set UNIHUB_TEST_DATABASE_URL to a dedicated PostgreSQL test database');
  const control = new pg.Pool({ connectionString });
  const schema = `native_device_${randomBytes(8).toString('hex')}`;
  await control.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({ connectionString, options: `-c search_path=${schema}` });
  t.after(async () => {
    await pool.end();
    try { await control.query(`DROP SCHEMA ${schema} CASCADE`); }
    finally { await control.end(); }
  });

  clearSignInExperienceCache();
  const clientId = 'unihub-native-test';
  const origin = new URL('http://127.0.0.1:14000');
  const callback = new URL('/auth/callback', origin).href;
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
  const state = {
    behavior,
    attempt: null,
    issuer: '',
    subject: 'native-user',
    registrationAttempts: 0,
    registrationProfiles: [],
    oidcExchanges: 0,
  };

  const provider = createServer(async (request, response) => {
    const url = new URL(request.url, `http://${request.headers.host}`);
    const send = (status, value, headers = {}) => {
      response.writeHead(status, { 'content-type': 'application/json', ...headers });
      response.end(value === undefined ? '' : JSON.stringify(value));
    };
    const readBody = async () => {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const text = Buffer.concat(chunks).toString();
      if (url.pathname === '/oidc/token') return new URLSearchParams(text);
      return text ? JSON.parse(text) : null;
    };
    const body = await readBody().catch(() => null);

    if (url.pathname === '/oidc/.well-known/openid-configuration') {
      return send(200, {
        issuer: state.issuer, authorization_endpoint: `${state.issuer}/auth`, token_endpoint: `${state.issuer}/token`,
        userinfo_endpoint: `${state.issuer}/me`, jwks_uri: `${state.issuer}/jwks`,
        id_token_signing_alg_values_supported: ['ES384'], code_challenge_methods_supported: ['S256'],
      });
    }
    if (url.pathname === '/oidc/jwks') {
      return send(200, { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'fixture', alg: 'ES384' }] });
    }
    if (url.pathname === '/oidc/auth') {
      state.attempt = url;
      response.writeHead(303, { location: '/sign-in', 'set-cookie': 'interaction=native; Path=/; HttpOnly' }).end();
      return;
    }
    if (url.pathname === '/oidc/auth/resume') {
      const target = new URL(state.attempt.searchParams.get('redirect_uri'));
      target.search = new URLSearchParams({ state: state.attempt.searchParams.get('state'), code: 'valid-code' });
      response.writeHead(303, { location: target.href }).end();
      return;
    }
    if (url.pathname === '/api/experience') {
      assert.equal(request.method, 'PUT');
      return send(204);
    }
    if (url.pathname === '/api/experience/verification/password'
      || url.pathname === '/api/experience/verification/new-password-identity') {
      if (url.pathname.endsWith('new-password-identity')) state.registrationAttempts += 1;
      if (state.behavior.verifyError) return send(state.behavior.verifyError.status, state.behavior.verifyError.body);
      if (body.password !== 'correct-password') {
        return send(422, { code: 'session.invalid_credentials' });
      }
      return send(200, { verificationId: 'password-verified' });
    }
    if (url.pathname === '/api/experience/identification') {
      assert.equal(body.verificationId, 'password-verified');
      return send(204);
    }
    if (url.pathname === '/api/experience/profile') {
      state.registrationProfiles.push(body);
      return send(204);
    }
    if (url.pathname === '/api/experience/verification/totp/verify') {
      if (body.code !== '654321') return send(400, { code: 'session.mfa.invalid_totp_code' });
      state.behavior.mfaRequired = false;
      return send(200, { verificationId: 'totp-verified' });
    }
    if (url.pathname === '/api/experience/verification/backup-code/verify') {
      if (body.code !== 'BACKUP-1') return send(400, { code: 'session.verification_failed' });
      state.behavior.mfaRequired = false;
      return send(200, { verificationId: 'backup-verified' });
    }
    if (url.pathname === '/api/experience/submit') {
      if (state.behavior.unknownRegistration) {
        response.destroy();
        return;
      }
      if (state.behavior.mfaRequired) {
        return send(403, {
          code: 'session.mfa.require_mfa_verification',
          data: { availableFactors: state.behavior.mfaFactors ?? ['Totp', 'BackupCode'] },
        });
      }
      return send(200, { redirectTo: new URL('/oidc/auth/resume', url).href });
    }
    if (url.pathname === '/oidc/token') {
      state.oidcExchanges += 1;
      const challenge = createHash('sha256').update(body.get('code_verifier') ?? '').digest('base64url');
      if (body.get('code') !== 'valid-code' || challenge !== state.attempt.searchParams.get('code_challenge')) {
        return send(400, { error: 'invalid_grant' });
      }
      const now = Math.floor(Date.now() / 1000);
      const header = { alg: 'ES384', kid: 'fixture' };
      const payload = {
        iss: state.issuer, aud: clientId, sub: state.subject, iat: now, exp: now + 600,
        nonce: state.attempt.searchParams.get('nonce'), name: 'Native User', email: 'native@example.test',
      };
      const unsigned = [header, payload].map(item => Buffer.from(JSON.stringify(item)).toString('base64url')).join('.');
      const signature = sign('sha384', Buffer.from(unsigned), { key: privateKey, dsaEncoding: 'ieee-p1363' });
      return send(200, { token_type: 'Bearer', access_token: 'oidc-access', id_token: `${unsigned}.${signature.toString('base64url')}` });
    }
    return send(404, { error: 'not_found' });
  });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => provider.close(resolve)));
  state.issuer = `http://127.0.0.1:${provider.address().port}/oidc`;

  const app = await buildApp({
    origin, issuer: new URL(state.issuer), clientId, clientSecret: 'fixture-client-secret',
    sessionKey: randomBytes(32), pool, region: 'cn', currency: 'CNY',
  });
  t.after(() => app.close());
  await pool.query("INSERT INTO apps (id,name,client_secret_hash,redirect_uris) VALUES ($1,'SuperWagie',$2,$3)",
    [pinnedAppId, Buffer.alloc(32), ['https://native.example.test/callback']]);

  const request = (path, payload) => app.inject({ method: 'POST', url: `/api/device/native/${path}`, payload });
  const login = () => request('login', { appId: pinnedAppId, username: 'native', password: 'correct-password' });
  const bearer = token => ({ authorization: `Bearer ${token}` });
  return { app, pool, state, request, login, bearer };
}

async function addEnterprise(pool, userId, name = 'Native Team') {
  const accountId = randomUUID();
  await pool.query("INSERT INTO accounts (id,kind,name,owner_id) VALUES ($1,'enterprise',$2,$3)", [accountId, name, userId]);
  await pool.query("INSERT INTO enterprise_members (account_id,user_id,role,can_recharge,can_purchase,has_seat) VALUES ($1,$2,'owner',true,true,true)", [accountId, userId]);
  return accountId;
}

test('native login pins the app and issues a compatible bearer for a single account', async t => {
  const env = await fixture(t);
  const wrongApp = await env.request('login', { appId: randomUUID(), username: 'native', password: 'correct-password' });
  assert.equal(wrongApp.statusCode, 400);
  assert.deepEqual(wrongApp.json(), { error: 'invalid_request' });
  assert.equal((await env.request('login', { appId: pinnedAppId, username: 'native', password: 'correct-password', deviceCode: 'ignored' })).statusCode, 400);

  const response = await env.login();
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().status, 'issued');
  assert.match(response.json().accessToken, /^[A-Za-z0-9_-]{43}$/);
  assert.ok(Number.isFinite(Date.parse(response.json().expiresAt)));
  assert.equal(response.cookies.length, 0);
  assert.equal(env.state.oidcExchanges, 1);
  const token = response.json().accessToken;

  const session = await env.app.inject({ url: '/api/device/session', headers: env.bearer(token) });
  assert.equal(session.statusCode, 200, session.body);
  assert.equal(session.json().user.name, 'Native User');
  assert.equal((await env.app.inject({ url: '/api/device/store', headers: env.bearer(token) })).statusCode, 200);
  assert.equal((await env.app.inject({ url: '/api/device/activity', headers: env.bearer(token) })).statusCode, 200);
  assert.equal((await env.app.inject({ url: '/api/device/keys', headers: env.bearer(token) })).statusCode, 200);
  const profile = await env.app.inject({ method: 'PATCH', url: '/api/device/profile', headers: env.bearer(token), payload: { displayName: 'Shared Native Name' } });
  assert.equal(profile.statusCode, 200, profile.body);
  assert.equal(profile.json().displayName, 'Shared Native Name');

  const legacy = await env.app.inject({ method: 'POST', url: '/api/device/start', payload: { appId: pinnedAppId, intent: 'login' } });
  assert.equal(legacy.statusCode, 200);
  assert.ok(legacy.json().deviceCode);
});

test('native account authorization is short lived, one time and bound to the selected payer and sharing choice', async t => {
  const env = await fixture(t);
  const first = (await env.login()).json();
  const userId = (await env.app.inject({ url: '/api/device/session', headers: env.bearer(first.accessToken) })).json().user.id;
  const enterpriseId = await addEnterprise(env.pool, userId);

  const selection = await env.login();
  assert.equal(selection.statusCode, 200, selection.body);
  assert.equal(selection.json().status, 'account_required');
  assert.match(selection.json().authorizationId, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(selection.json().accessToken, undefined);
  assert.deepEqual(selection.json().user, { id: userId, name: 'Native User', email: 'native@example.test', phone: '' });
  assert.deepEqual(selection.json().accounts.find(account => account.id === enterpriseId), { id: enterpriseId, name: 'Native Team', kind: 'enterprise' });
  const authorizationId = selection.json().authorizationId;
  const { rows: portalSessions } = await env.pool.query('SELECT id FROM portal_sessions');
  assert.ok(portalSessions.every(session => session.id !== authorizationId));
  assert.equal((await env.app.inject({ url: '/api/device/session', headers: env.bearer(authorizationId) })).statusCode, 401);
  assert.equal((await env.request('authorize', { appId: randomUUID(), authorizationId, accountId: enterpriseId, shareProfile: false })).statusCode, 400);
  assert.equal((await env.request('authorize', { appId: pinnedAppId, authorizationId, accountId: randomUUID(), shareProfile: false })).statusCode, 403);

  const authorized = await env.request('authorize', { appId: pinnedAppId, authorizationId, accountId: enterpriseId, shareProfile: false });
  assert.equal(authorized.statusCode, 200, authorized.body);
  const token = authorized.json().accessToken;
  assert.equal((await env.app.inject({ url: '/api/device/session', headers: env.bearer(token) })).json().accountId, enterpriseId);
  assert.equal((await env.app.inject({ method: 'PATCH', url: '/api/device/profile', headers: env.bearer(token), payload: { displayName: 'Forbidden' } })).statusCode, 403);
  const replay = await env.request('authorize', { appId: pinnedAppId, authorizationId, accountId: enterpriseId, shareProfile: false });
  assert.equal(replay.statusCode, 409);
  assert.deepEqual(replay.json(), { error: 'interaction_required' });

  const sharedSelection = (await env.login()).json();
  const shared = await env.request('authorize', { appId: pinnedAppId, authorizationId: sharedSelection.authorizationId, accountId: enterpriseId, shareProfile: true });
  assert.equal((await env.app.inject({ method: 'PATCH', url: '/api/device/profile', headers: env.bearer(shared.json().accessToken), payload: { displayName: 'Shared Again' } })).statusCode, 200);

  const expiredSelection = (await env.login()).json();
  await env.pool.query("UPDATE native_device_authorizations SET expires_at = statement_timestamp() - interval '1 second' WHERE session_id = (SELECT id FROM portal_sessions ORDER BY expires_at DESC LIMIT 1)");
  assert.equal((await env.request('authorize', { appId: pinnedAppId, authorizationId: expiredSelection.authorizationId, accountId: enterpriseId, shareProfile: false })).statusCode, 409);

  await env.pool.query('UPDATE user_app_authorizations SET revoked_at = statement_timestamp() WHERE user_id = $1 AND app_id = $2', [userId, pinnedAppId]);
  assert.equal((await env.app.inject({ url: '/api/device/session', headers: env.bearer(token) })).statusCode, 401);
});

test('native authorization rejects portal session and enterprise membership revocation', async t => {
  const env = await fixture(t);
  const first = (await env.login()).json();
  const userId = (await env.app.inject({ url: '/api/device/session', headers: env.bearer(first.accessToken) })).json().user.id;
  const enterpriseId = await addEnterprise(env.pool, userId);
  const selection = (await env.login()).json();
  const token = (await env.request('authorize', { appId: pinnedAppId, authorizationId: selection.authorizationId, accountId: enterpriseId, shareProfile: false })).json().accessToken;
  await env.pool.query('DELETE FROM enterprise_members WHERE account_id = $1 AND user_id = $2', [enterpriseId, userId]);
  assert.equal((await env.app.inject({ url: '/api/device/session', headers: env.bearer(token) })).statusCode, 401);

  const personal = (await env.login()).json();
  await env.pool.query("UPDATE portal_sessions SET revoked_at = statement_timestamp() WHERE id = (SELECT session_id FROM device_authorizations WHERE access_token_hash IS NOT NULL AND state = 'issued' ORDER BY created_at DESC LIMIT 1)");
  assert.equal((await env.app.inject({ url: '/api/device/session', headers: env.bearer(personal.accessToken) })).statusCode, 401);
});

test('native MFA consumes the interaction, supports backup codes and preserves account selection', async t => {
  const env = await fixture(t, { mfaRequired: true, mfaFactors: ['Totp', 'BackupCode', 'WebAuthn'] });
  const pending = await env.login();
  assert.equal(pending.statusCode, 200, pending.body);
  assert.deepEqual(pending.json().factors, ['Totp', 'BackupCode']);
  assert.equal(pending.json().status, 'mfa_required');
  const authorizationId = pending.json().authorizationId;
  assert.equal((await env.request('mfa', { appId: pinnedAppId, authorizationId, factor: 'WebAuthn', code: '654321' })).statusCode, 400);
  assert.equal((await env.request('mfa', { appId: pinnedAppId, authorizationId, factor: 'Totp', code: '000000' })).json().error, 'invalid_credentials');
  const issued = await env.request('mfa', { appId: pinnedAppId, authorizationId, factor: 'Totp', code: '654321' });
  assert.equal(issued.statusCode, 200, issued.body);
  assert.equal(issued.json().status, 'issued');
  assert.equal((await env.request('mfa', { appId: pinnedAppId, authorizationId, factor: 'Totp', code: '654321' })).statusCode, 409);

  const userId = (await env.app.inject({ url: '/api/device/session', headers: env.bearer(issued.json().accessToken) })).json().user.id;
  const enterpriseId = await addEnterprise(env.pool, userId);
  env.state.behavior.mfaRequired = true;
  const second = (await env.login()).json();
  assert.equal(second.status, 'mfa_required');
  const selected = await env.request('mfa', { appId: pinnedAppId, authorizationId: second.authorizationId, factor: 'BackupCode', code: 'BACKUP-1' });
  assert.equal(selected.statusCode, 200, selected.body);
  assert.equal(selected.json().status, 'account_required');
  assert.notEqual(selected.json().authorizationId, second.authorizationId);
  const token = (await env.request('authorize', { appId: pinnedAppId, authorizationId: selected.json().authorizationId, accountId: enterpriseId, shareProfile: true })).json().accessToken;
  assert.equal((await env.app.inject({ url: '/api/device/session', headers: env.bearer(token) })).statusCode, 200);

  env.state.behavior.mfaRequired = true;
  const expired = (await env.login()).json();
  await env.pool.query("UPDATE native_device_authorizations SET expires_at = statement_timestamp() - interval '1 second' WHERE session_id IS NULL");
  assert.equal((await env.request('mfa', { appId: pinnedAppId, authorizationId: expired.authorizationId, factor: 'Totp', code: '654321' })).statusCode, 409);
});

test('native registration persists idempotent responses without storing a password or OIDC code', async t => {
  const env = await fixture(t);
  const input = { appId: pinnedAppId, username: 'new-native', password: 'correct-password', email: 'new@example.test', displayName: 'New Native', idempotencyKey: randomUUID() };
  const first = await env.request('register', input);
  assert.equal(first.statusCode, 201, first.body);
  assert.equal(first.json().status, 'CREATED');
  assert.equal(first.json().loginRequired, true);
  assert.match(first.json().registrationId, /^[0-9a-f-]{36}$/);
  assert.notEqual(first.json().registrationId, 'valid-code');
  assert.ok(env.state.registrationProfiles.some(profile => profile.type === 'name' && profile.value === 'New Native'));
  assert.ok(env.state.registrationProfiles.some(profile => profile.type === 'primaryEmail' && profile.value === 'new@example.test'));
  const replay = await env.request('register', input);
  assert.equal(replay.statusCode, first.statusCode);
  assert.deepEqual(replay.json(), first.json());
  const recovered = await env.request('register', { ...input, password: undefined });
  assert.equal(recovered.statusCode, first.statusCode);
  assert.deepEqual(recovered.json(), first.json());
  const metadataConflict = await env.request('register', { ...input, displayName: 'Different', password: undefined });
  assert.equal(metadataConflict.statusCode, 409);
  assert.deepEqual(metadataConflict.json(), { error: 'idempotency_conflict' });
  const missingPassword = await env.request('register', { ...input, username: 'missing-native-password', idempotencyKey: randomUUID(), password: undefined });
  assert.equal(missingPassword.statusCode, 400);
  assert.deepEqual(missingPassword.json(), { error: 'platform_registration_password_required' });
  assert.equal(env.state.registrationAttempts, 1);
  const conflict = await env.request('register', { ...input, displayName: 'Changed' });
  assert.equal(conflict.statusCode, 409);
  assert.deepEqual(conflict.json(), { error: 'idempotency_conflict' });
  assert.equal(env.state.registrationAttempts, 1);
  assert.equal((await env.pool.query('SELECT count(*)::int AS count FROM portal_sessions')).rows[0].count, 0);
  assert.equal((await env.pool.query('SELECT count(*)::int AS count FROM device_authorizations')).rows[0].count, 0);
  const { rows: [stored] } = await env.pool.query('SELECT request_hmac, response FROM native_device_registrations');
  assert.equal(stored.request_hmac.length, 32);
  assert.ok(!JSON.stringify(stored.response).includes('correct-password'));
  assert.ok(!JSON.stringify(stored.response).includes('valid-code'));
});

test('native registration serializes concurrent requests and never retries an uncertain account creation', async t => {
  const env = await fixture(t);
  const input = { appId: pinnedAppId, username: 'concurrent-native', password: 'correct-password', idempotencyKey: randomUUID() };
  const responses = await Promise.all(Array.from({ length: 8 }, () => env.request('register', input)));
  for (const response of responses) {
    assert.equal(response.statusCode, 201, response.body);
    assert.deepEqual(response.json(), responses[0].json());
  }
  assert.equal(env.state.registrationAttempts, 1);

  const duplicateInput = { ...input, username: 'duplicate-native', idempotencyKey: randomUUID() };
  env.state.behavior.verifyError = { status: 422, body: { code: 'user.username_already_in_use' } };
  const duplicate = await env.request('register', duplicateInput);
  assert.equal(duplicate.statusCode, 409);
  assert.deepEqual(duplicate.json(), { error: 'registration_conflict' });
  assert.equal((await env.request('register', duplicateInput)).statusCode, 409);
  assert.equal(env.state.registrationAttempts, 2);

  const unknownInput = { ...input, username: 'unknown-native', idempotencyKey: randomUUID() };
  env.state.behavior.verifyError = null;
  env.state.behavior.unknownRegistration = true;
  const unknown = await env.request('register', unknownInput);
  assert.equal(unknown.statusCode, 202, unknown.body);
  assert.equal(unknown.json().status, 'UNKNOWN');
  assert.equal(unknown.json().loginRequired, false);
  assert.ok(unknown.json().registrationId);
  env.state.behavior.unknownRegistration = false;
  const unknownReplay = await env.request('register', unknownInput);
  assert.equal(unknownReplay.statusCode, 202);
  assert.deepEqual(unknownReplay.json(), unknown.json());
  assert.equal(env.state.registrationAttempts, 3);
});

test('native password admission is source limited and purges expired authorizations', async t => {
  const env = await fixture(t);
  for (let index = 0; index < 30; index++) {
    assert.equal((await env.login()).statusCode, 200);
  }
  const limitedLogin = await env.login();
  assert.equal(limitedLogin.statusCode, 429);
  assert.deepEqual(limitedLogin.json(), { error: 'rate_limited', retry_after: 60 });
  const limitedRegistration = await env.request('register', {
    appId: pinnedAppId, username: 'rate-limited-native', password: 'correct-password', idempotencyKey: randomUUID(),
  });
  assert.equal(limitedRegistration.statusCode, 429);
  assert.equal(env.state.oidcExchanges, 30);
  assert.equal(env.state.registrationAttempts, 0);
  const { rows: requests } = await env.pool.query('SELECT source_hash FROM native_device_requests');
  assert.equal(requests.length, 30);
  assert.ok(requests.every(row => row.source_hash.length === 32));
});

test('native login removes expired pending authorization records', async t => {
  const env = await fixture(t);
  const first = (await env.login()).json();
  const userId = (await env.app.inject({ url: '/api/device/session', headers: env.bearer(first.accessToken) })).json().user.id;
  await addEnterprise(env.pool, userId);
  const selection = (await env.login()).json();
  await env.pool.query('UPDATE native_device_authorizations SET expires_at = statement_timestamp() - interval \'1 second\' WHERE authorization_hash IS NOT NULL');
  assert.equal(selection.status, 'account_required');
  await env.login();
  const { rows: expired } = await env.pool.query('SELECT count(*)::int AS count FROM native_device_authorizations WHERE expires_at <= statement_timestamp()');
  assert.equal(expired[0].count, 0);
});

test('native registration enforces the shared 80-code-point display name limit', async t => {
  const env = await fixture(t);
  const response = await env.request('register', {
    appId: pinnedAppId, username: 'long-native-name', password: 'correct-password',
    displayName: '界'.repeat(81), idempotencyKey: randomUUID(),
  });
  assert.equal(response.statusCode, 400);
  assert.deepEqual(response.json(), { error: 'invalid_request' });
  assert.equal(env.state.registrationAttempts, 0);
  const { rows: registrations } = await env.pool.query('SELECT count(*)::int AS count FROM native_device_registrations');
  assert.equal(registrations[0].count, 0);
});

test('native authentication exposes stable JSON errors and rejects disabled applications', async t => {
  const env = await fixture(t);
  const badLogin = await env.request('login', { appId: pinnedAppId, username: 'native', password: 'wrong-password' });
  assert.equal(badLogin.statusCode, 401);
  assert.deepEqual(badLogin.json(), { error: 'invalid_credentials' });
  env.state.behavior.verifyError = { status: 422, body: { code: 'password_rejected.too_short' } };
  const password = await env.request('register', { appId: pinnedAppId, username: 'password-native', password: 'correct-password', idempotencyKey: randomUUID() });
  assert.equal(password.statusCode, 422);
  assert.deepEqual(password.json(), { error: 'invalid_password', password_issues: ['too_short'] });
  env.state.behavior.verifyError = { status: 429, body: { code: 'session.verification_blocked' } };
  const limited = await env.login();
  assert.equal(limited.statusCode, 429);
  assert.deepEqual(limited.json(), { error: 'rate_limited', retry_after: 60 });
  assert.equal(limited.headers['retry-after'], '60');
  const limitedRegistrationInput = { appId: pinnedAppId, username: 'limited-native', password: 'correct-password', idempotencyKey: randomUUID() };
  const limitedRegistration = await env.request('register', limitedRegistrationInput);
  assert.equal(limitedRegistration.statusCode, 429);
  assert.equal(limitedRegistration.headers['retry-after'], '60');
  const limitedReplay = await env.request('register', limitedRegistrationInput);
  assert.equal(limitedReplay.statusCode, 429);
  assert.deepEqual(limitedReplay.json(), limitedRegistration.json());
  assert.equal(limitedReplay.headers['retry-after'], '60');
  env.state.behavior.verifyError = null;
  await env.pool.query('UPDATE apps SET enabled = false WHERE id = $1', [pinnedAppId]);
  assert.equal((await env.login()).statusCode, 400);
});
