import {
  createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID, timingSafeEqual,
} from 'node:crypto';
import { CookieJar } from 'tough-cookie';
import { accountContext } from './accounts.js';
import { assertValidReferralCodeIfPresent } from './affiliates/ledger.js';
import { BillingError } from './billing/errors.js';
import { isUuid, transaction } from './database.js';
import { maskPhoneDisplay, readSession, revokeSession, sealSessionOidcTokens } from './identity.js';
import {
  authenticateWithLogto, bindSecondaryRegistrationContact, companionSignUpIdentifier,
  completeVerificationCodeFlow, ExperienceError, fetchSignInExperience, finalizeRegistrationFlow,
  normalizeIdentifier, resendVerificationCode, secondaryContactBindingCapabilities,
  sendSecondaryRegistrationCode, stageRegistrationVerificationFlow, startVerificationCodeFlow,
  verifyMfaWithLogto,
} from './logto-experience.js';

const sessionLifetime = 8 * 60 * 60;
const supportedFactors = ['Totp', 'BackupCode'];
const defaultCodeResendCooldownMs = 60_000;
const hash = value => createHash('sha256').update(value).digest();
const secret = () => randomBytes(32).toString('base64url');
const validSecret = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);

class NativeError extends Error {
  constructor(status, body) {
    super(body.error);
    this.status = status;
    this.body = body;
  }
}

function onlyFields(body, allowed) {
  return body && typeof body === 'object' && !Array.isArray(body)
    && Object.keys(body).every(key => allowed.includes(key));
}

function resolveAllowedApp(appId, allowedAppIds) {
  if (!isUuid(appId)) return null;
  const normalized = appId.toLowerCase();
  return allowedAppIds.has(normalized) ? normalized : null;
}

async function enabledApp(pool, appId) {
  const { rowCount } = await pool.query('SELECT 1 FROM apps WHERE id = $1 AND enabled', [appId]);
  return rowCount === 1;
}

function seal(sessionKey, value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', sessionKey, iv);
  return Buffer.concat([iv, cipher.update(JSON.stringify(value), 'utf8'), cipher.final(), cipher.getAuthTag()]);
}

function unseal(sessionKey, bytes) {
  try {
    const decipher = createDecipheriv('aes-256-gcm', sessionKey, bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(bytes.length - 16));
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString('utf8'));
  } catch {
    throw new NativeError(409, { error: 'interaction_required' });
  }
}

async function createPending(db, { appId, sessionId = null, flow = null, factors = [] }) {
  const authorizationId = secret();
  await db.query(`INSERT INTO native_device_authorizations
    (id, authorization_hash, app_id, session_id, encrypted_flow, factors, expires_at)
    VALUES ($1, $2, $3, $4, $5, $6, statement_timestamp() + interval '10 minutes')`,
  [randomUUID(), hash(authorizationId), appId, sessionId, flow, factors]);
  return authorizationId;
}

async function readPending(db, { appId, authorizationId, lock = false }) {
  if (!validSecret(authorizationId)) return null;
  const { rows: [pending] } = await db.query(`SELECT id, session_id, encrypted_flow, factors
    FROM native_device_authorizations
    WHERE app_id = $1 AND authorization_hash = $2 AND consumed_at IS NULL AND expires_at > statement_timestamp()
    ${lock ? 'FOR UPDATE' : ''}`, [appId, hash(authorizationId)]);
  return pending ?? null;
}

const payerMembership = `((p.kind = 'personal' AND p.owner_id = i.user_id) OR
  (p.kind = 'enterprise' AND EXISTS (
    SELECT 1 FROM enterprise_members m WHERE m.account_id = p.id AND m.user_id = i.user_id)))`;

async function issueBearer(db, { appId, sessionId, accountId, shareProfile }) {
  await db.query('SELECT id FROM accounts WHERE id = $1 FOR SHARE', [accountId]);
  const { rows: [identity] } = await db.query(`SELECT s.id, i.user_id, s.expires_at
    FROM portal_sessions s
    JOIN oidc_identities i ON i.issuer = s.issuer AND i.subject = s.subject
    JOIN users u ON u.id = i.user_id
    JOIN accounts p ON p.id = $2 AND ${payerMembership}
    JOIN apps a ON a.id = $3 AND a.enabled
    WHERE s.id = $1 AND s.revoked_at IS NULL AND s.expires_at > statement_timestamp()
    FOR SHARE OF s, p, a`, [sessionId, accountId, appId]);
  if (!identity) return null;
  await db.query(`INSERT INTO user_app_authorizations (user_id, app_id) VALUES ($1, $2)
    ON CONFLICT (user_id, app_id) DO UPDATE SET last_authorized_at = statement_timestamp(), revoked_at = NULL`,
  [identity.user_id, appId]);
  if (shareProfile) {
    await db.query(`INSERT INTO device_profile_grants (user_id, app_id) VALUES ($1, $2)
      ON CONFLICT (user_id, app_id) DO UPDATE SET authorized_at = statement_timestamp()`, [identity.user_id, appId]);
  }
  const accessToken = secret();
  const { rows: [grant] } = await db.query(`INSERT INTO device_authorizations
    (id, app_id, intent, device_code_hash, user_code_hash, source_hash, state, session_id, user_id, account_id,
      access_token_hash, profile_sharing, expires_at)
    VALUES ($1, $2, 'login', $3, $4, $5, 'issued', $6, $7, $8, $9, $10,
      LEAST($11, statement_timestamp() + interval '8 hours'))
    RETURNING expires_at AS "expiresAt"`, [
    randomUUID(), appId, randomBytes(32), randomBytes(32), randomBytes(32), sessionId, identity.user_id,
    accountId, hash(accessToken), shareProfile, identity.expires_at,
  ]);
  return { status: 'issued', accessToken, expiresAt: grant.expiresAt.toISOString() };
}

async function sessionResponse(pool, { appId, sessionId }) {
  const session = await readSession(pool, sessionId);
  if (!session) throw new NativeError(409, { error: 'interaction_required' });
  const context = await accountContext(pool, session);
  if (context.accounts.length === 1) {
    const issued = await transaction(pool, db => issueBearer(db, {
      appId, sessionId, accountId: context.accounts[0].id, shareProfile: true,
    }));
    if (!issued) throw new NativeError(403, { error: 'interaction_required' });
    return issued;
  }
  if (!context.accounts.length) throw new NativeError(403, { error: 'interaction_required' });
  const authorizationId = await transaction(pool, db => createPending(db, { appId, sessionId }));
  return {
    status: 'account_required', authorizationId,
    user: { id: session.userId, name: session.name, email: session.email, phone: session.phone ?? '' },
    accounts: context.accounts.map(({ id, name, kind }) => ({ id, name, kind })),
  };
}

function passwordIssues(error) {
  const issues = Array.isArray(error.issues) && error.issues.length ? error.issues : [{ code: error.code }];
  const mapped = issues.map(issue => {
    switch (issue?.code) {
      case 'password_rejected.too_short': return 'too_short';
      case 'password_rejected.too_long': return 'too_long';
      case 'password_rejected.character_types': return 'letter_case_and_digit_required';
      case 'password_rejected.unsupported_characters': return 'control_character';
      case 'password_rejected.restricted.repetition': return 'repeated_character';
      case 'password_rejected.restricted.sequence': return 'sequential_character';
      case 'password_rejected.pwned': return 'pwned';
      case 'password_rejected.restricted.user_info':
      case 'password_rejected.user_info': return 'contains_user_info';
      case 'password_rejected.restricted.words': return 'restricted_word';
      case 'user.same_password': return 'same_password';
      default: return null;
    }
  }).filter(Boolean);
  return [...new Set(mapped)];
}

function experienceFailure(error, {
  registering = false, resettingPassword = false, mfa = false, verificationCode = false, codeVerified = false,
} = {}) {
  const settingPassword = registering || resettingPassword;
  if (!(error instanceof ExperienceError)) return { status: 502, body: { error: 'interaction_required' } };
  if (error.status === 429 || error.code === 'verification_code.exceed_max_try') {
    return { status: 429, body: { error: 'rate_limited', retry_after: 60 }, retryAfter: 60 };
  }
  if (verificationCode && error.code === 'verification_code.code_mismatch') {
    return { status: 422, body: { error: 'invalid_verification_code' } };
  }
  if (verificationCode && ['verification_code.expired', 'verification_code.not_found'].includes(error.code)) {
    return { status: 422, body: { error: 'verification_code_expired' } };
  }
  if (settingPassword && (error.field === 'password' || error.code.startsWith('password_rejected.') || error.code === 'password.rejected' || error.code === 'user.same_password')) {
    const body = { error: 'invalid_password', password_issues: passwordIssues(error) };
    if (codeVerified) body.codeVerified = true;
    return { status: 422, body };
  }
  if (registering && ['user.username_already_in_use', 'user.identity_already_in_use', 'user.email_already_in_use', 'user.phone_already_in_use'].includes(error.code)) {
    return { status: 409, body: { error: 'registration_conflict' } };
  }
  if (resettingPassword && error.code === 'user.user_not_exist') {
    return { status: 404, body: { error: 'user_not_found' } };
  }
  if (['session.invalid_credentials', 'user.user_not_exist'].includes(error.code)) {
    return registering
      ? { status: 422, body: { error: 'invalid_password', password_issues: [], ...(codeVerified ? { codeVerified: true } : {}) } }
      : { status: mfa ? 422 : 401, body: { error: 'invalid_credentials' } };
  }
  if (mfa && error.status >= 400 && error.status < 500) return { status: 422, body: { error: 'invalid_credentials' } };
  if (error.status >= 500) return { status: 502, body: { error: 'interaction_required' } };
  return { status: settingPassword ? 422 : 409, body: { error: settingPassword ? 'invalid_request' : 'interaction_required' } };
}

function sendFailure(reply, failure) {
  const retryAfter = failure.retryAfter ?? (failure.body?.error === 'rate_limited' ? failure.body.retry_after : undefined);
  if (retryAfter !== undefined) reply.header('retry-after', String(retryAfter));
  return reply.code(failure.status).send(failure.body);
}

function sendError(reply, error, options) {
  if (error instanceof NativeError) return sendFailure(reply, { status: error.status, body: error.body });
  if (error instanceof BillingError && error.code === 'invalid_referral_code') {
    return sendFailure(reply, { status: 422, body: { error: 'invalid_referral_code' } });
  }
  return sendFailure(reply, experienceFailure(error, options));
}

async function exchangeForSession({
  target, attempt, issuer, sessionKey, exchangeAuthorization, createPortalSession, referralCode = '', referralSource = 'device_register',
}) {
  const exchanged = await exchangeAuthorization({ target, attempt });
  const claims = exchanged?.claims ?? exchanged;
  const oidcTokens = exchanged?.claims ? exchanged.tokens : null;
  if (!claims || claims.iss !== issuer.href || typeof claims.sub !== 'string' || !claims.sub || claims.sub.includes('\0')) {
    throw new NativeError(502, { error: 'interaction_required' });
  }
  const name = [claims.name, claims.username, claims.preferred_username].find(value => typeof value === 'string' && value.trim()) ?? '';
  const phone = typeof claims.phone_number === 'string' ? claims.phone_number : '';
  const username = [claims.username, claims.preferred_username].find(value => typeof value === 'string' && value.trim()) ?? '';
  const encryptedOidcTokens = oidcTokens?.accessToken
    ? sealSessionOidcTokens(sessionKey, { ...oidcTokens, username })
    : null;
  return createPortalSession({
    issuer: claims.iss, subject: claims.sub, name, email: claims.email ?? '', phone,
    fallbackName: claims.email || maskPhoneDisplay(phone) || '',
    csrf: secret(), lifetime: sessionLifetime, encryptedOidcTokens,
    ...(referralCode ? { referralCode, referralSource } : {}),
  });
}

async function withRegistrationLock(pool, key, run) {
  const db = await pool.connect();
  let locked = false;
  try {
    await db.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [key]);
    locked = true;
    return await run(db);
  } finally {
    try { if (locked) await db.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [key]); }
    finally { db.release(); }
  }
}

async function admitNativeRequest(pool, { appId, sourceHash }) {
  return transaction(pool, async db => {
    await db.query('SELECT pg_advisory_xact_lock(46028, 20)');
    await db.query("DELETE FROM native_device_requests WHERE created_at <= statement_timestamp() - interval '1 minute'");
    await db.query('DELETE FROM native_device_authorizations WHERE expires_at <= statement_timestamp()');
    const { rows: [usage] } = await db.query(`SELECT count(*) >= 30 AS full FROM native_device_requests
      WHERE app_id = $1 AND source_hash = $2 AND created_at > statement_timestamp() - interval '1 minute'`, [appId, sourceHash]);
    if (usage.full) return false;
    await db.query('INSERT INTO native_device_requests (id, app_id, source_hash) VALUES ($1, $2, $3)', [randomUUID(), appId, sourceHash]);
    return true;
  });
}

async function isIdentifierTakenInUsers(pool, identifierType, normalizedValue) {
  const { rows } = identifierType === 'email'
    ? await pool.query("SELECT 1 FROM users WHERE email <> '' AND lower(email) = lower($1) LIMIT 1", [normalizedValue])
    : await pool.query("SELECT 1 FROM users WHERE phone <> '' AND phone = $1 LIMIT 1", [normalizedValue]);
  return rows.length > 0;
}

export function registerNativeDeviceAuth(app, pool, {
  deviceAppId, nativeAppIds, origin, issuer, callback, sessionKey, region, readCapabilities = () => fetchSignInExperience(issuer),
  createAttempt, exchangeAuthorization, createPortalSession,
  codeResendCooldownMs = defaultCodeResendCooldownMs,
  startCodeFlow = startVerificationCodeFlow,
  resendCodeFlow = resendVerificationCode,
  completeCodeFlow = completeVerificationCodeFlow,
  stageRegistrationFlow = stageRegistrationVerificationFlow,
  sendSecondaryCodeFlow = sendSecondaryRegistrationCode,
  bindSecondaryFlow = bindSecondaryRegistrationContact,
  finalizeRegistration = finalizeRegistrationFlow,
}) {
  const normalizedDefaultAppId = deviceAppId.toLowerCase();
  const allowedAppIds = new Set([
    normalizedDefaultAppId,
    ...(nativeAppIds ? [...nativeAppIds].map(id => String(id).toLowerCase()) : []),
  ]);
  const invalid = () => new NativeError(400, { error: 'invalid_request' });
  const admit = async (request, reply, appId) => {
    const peer = request.raw.socket.remoteAddress ?? 'unknown';
    const sourceHash = createHmac('sha256', sessionKey).update('native-device:' + peer).digest();
    const allowed = await admitNativeRequest(pool, { appId, sourceHash });
    if (allowed) return true;
    sendFailure(reply, { status: 429, body: { error: 'rate_limited', retry_after: 60 }, retryAfter: 60 });
    return false;
  };

  app.get('/api/device/native/methods', async (request, reply) => {
    const queryAppId = request.query?.appId;
    const appId = queryAppId === undefined ? normalizedDefaultAppId : resolveAllowedApp(queryAppId, allowedAppIds);
    if (!appId || !await enabledApp(pool, appId)) return sendError(reply, invalid());
    const capabilities = await readCapabilities();
    const forgotEnabled = Boolean(capabilities.forgotPassword?.email || capabilities.forgotPassword?.phone);
    return {
      signIn: {
        methods: capabilities.signIn.methods.map(({ identifier, password, verificationCode }) => ({
          identifier, password: Boolean(password), verificationCode: Boolean(verificationCode),
        })),
      },
      signUp: {
        enabled: Boolean(capabilities.registrationEnabled),
        identifiers: capabilities.signUp.identifiers,
        password: Boolean(capabilities.signUp.password),
        verify: Boolean(capabilities.signUp.verify),
      },
      secondaryContactBinding: secondaryContactBindingCapabilities(capabilities),
      forgotPassword: {
        email: Boolean(capabilities.forgotPassword?.email),
        phone: Boolean(capabilities.forgotPassword?.phone),
        url: forgotEnabled && origin ? new URL('/forgot-password', origin).href : null,
      },
      passwordPolicy: {
        minLength: capabilities.passwordPolicy.minLength,
        maxLength: capabilities.passwordPolicy.maxLength,
        characterTypesMin: capabilities.passwordPolicy.characterTypesMin,
        rejectSequences: capabilities.passwordPolicy.rejectSequences !== false,
        rejectPwned: capabilities.passwordPolicy.rejectPwned !== false,
        rejectUserInfo: capabilities.passwordPolicy.rejectUserInfo !== false,
        asciiPrintableOnly: true,
      },
    };
  });

  app.post('/api/device/native/login', async (request, reply) => {
    const body = request.body;
    const appId = resolveAllowedApp(body?.appId, allowedAppIds);
    if (!onlyFields(body, ['appId', 'identifierType', 'identifier', 'username', 'password']) || !appId
      || typeof body.password !== 'string' || !body.password) return sendError(reply, invalid());
    const hasIdentifier = body.identifier !== undefined;
    const hasUsername = body.username !== undefined;
    if (hasIdentifier === hasUsername) return sendError(reply, invalid());
    const rawIdentifier = hasIdentifier ? body.identifier : body.username;
    if (typeof rawIdentifier !== 'string') return sendError(reply, invalid());
    if (body.identifierType !== undefined && !['email', 'username', 'phone'].includes(body.identifierType)) {
      return sendError(reply, invalid());
    }
    const trimmedIdentifier = rawIdentifier.trim();
    const requestedType = body.identifierType ?? (trimmedIdentifier.includes('@') ? 'email' : 'username');
    if (!await enabledApp(pool, appId)) return sendError(reply, invalid());
    const identifier = normalizeIdentifier(requestedType, rawIdentifier, region);
    if (!identifier.ok) return sendError(reply, invalid());
    try {
      if (!await admit(request, reply, appId)) return;
      const attempt = await createAttempt();
      if (!attempt.capabilities.signIn.methods.some(method => method.identifier === requestedType && method.password)) {
        throw new NativeError(422, { error: 'invalid_request' });
      }
      const result = await authenticateWithLogto({
        issuer, authorization: attempt.authorization, callback, registering: false,
        identifierType: requestedType, identifier: identifier.value, password: body.password,
      });
      if (result.mfaRequired) {
        const factors = result.mfaRequired.factors.filter(factor => supportedFactors.includes(factor));
        if (!factors.length) throw new NativeError(409, { error: 'interaction_required' });
        const flow = seal(sessionKey, {
          kind: 'mfa',
          authorization: attempt.authorization.href, verifier: attempt.verifier, state: attempt.state,
          nonce: attempt.nonce, jar: await result.mfaRequired.jar.serialize(),
        });
        const authorizationId = await transaction(pool, db => createPending(db, { appId, flow, factors }));
        return { status: 'mfa_required', authorizationId, factors };
      }
      const sessionId = await exchangeForSession({ target: result.target, attempt, issuer, sessionKey, exchangeAuthorization, createPortalSession });
      return await sessionResponse(pool, { appId, sessionId });
    } catch (error) {
      return sendError(reply, error);
    }
  });

  const interactionEventForIntent = (intent) => (
    intent === 'register' ? 'Register' : intent === 'forgot_password' ? 'ForgotPassword' : 'SignIn'
  );

  app.post('/api/device/native/code/send', async (request, reply) => {
    const body = request.body;
    const appId = resolveAllowedApp(body?.appId, allowedAppIds);
    if (!onlyFields(body, ['appId', 'intent', 'identifierType', 'identifier', 'referralCode', 'allowSecondaryBinding']) || !appId
      || !['register', 'login', 'forgot_password'].includes(body.intent) || !['email', 'phone'].includes(body.identifierType)
      || typeof body.identifier !== 'string'
      || (body.referralCode !== undefined && typeof body.referralCode !== 'string')
      || (body.allowSecondaryBinding !== undefined && typeof body.allowSecondaryBinding !== 'boolean')) return sendError(reply, invalid());
    if (!await enabledApp(pool, appId)) return sendError(reply, invalid());
    const normalized = normalizeIdentifier(body.identifierType, body.identifier, region);
    if (!normalized.ok) return sendError(reply, invalid());
    try {
      const referralCode = body.intent === 'register' && body.referralCode?.trim()
        ? await assertValidReferralCodeIfPresent(pool, body.referralCode)
        : '';
      if (!await admit(request, reply, appId)) return;
      const attempt = await createAttempt();
      const allowed = body.intent === 'register'
        ? attempt.capabilities.registrationEnabled
          && attempt.capabilities.signUp.identifiers.includes(body.identifierType)
          && attempt.capabilities.signUp.verify
        : body.intent === 'forgot_password'
          ? Boolean(attempt.capabilities.forgotPassword?.[body.identifierType])
          : attempt.capabilities.signIn.methods.some(method => method.identifier === body.identifierType && method.verificationCode);
      if (!allowed) throw new NativeError(422, { error: 'invalid_request' });
      const interactionEvent = interactionEventForIntent(body.intent);
      const flow = await startCodeFlow({
        issuer, authorization: attempt.authorization, interactionEvent,
        identifierType: body.identifierType, identifierValue: normalized.value,
      });
      const requirePassword = body.intent === 'forgot_password'
        || (body.intent === 'register' && Boolean(attempt.capabilities.signUp.password));
      const secondaryIdentifierType = body.intent === 'register'
        ? companionSignUpIdentifier(body.identifierType, attempt.capabilities)
        : null;
      const allowSecondaryBinding = Boolean(body.allowSecondaryBinding && secondaryIdentifierType);
      const sealed = seal(sessionKey, {
        kind: 'verification_code',
        authorization: attempt.authorization.href, verifier: attempt.verifier, state: attempt.state, nonce: attempt.nonce,
        jar: await flow.jar.serialize(), logtoVerificationId: flow.verificationId,
        intent: body.intent, identifierType: body.identifierType, identifierValue: normalized.value,
        requirePassword, referralCode, secondaryIdentifierType, allowSecondaryBinding,
        progress: {}, sentAt: Date.now(),
      });
      const verificationId = await transaction(pool, db => createPending(db, { appId, flow: sealed, factors: [] }));
      return {
        status: 'verification_required', verificationId, intent: body.intent,
        identifierType: body.identifierType, identifier: normalized.value,
        requirePassword, resendAfter: Math.ceil(codeResendCooldownMs / 1000),
        ...(body.intent === 'register' ? { secondaryBindingType: secondaryIdentifierType } : {}),
      };
    } catch (error) {
      return sendError(reply, error, {
        registering: body.intent === 'register',
        resettingPassword: body.intent === 'forgot_password',
        verificationCode: true,
      });
    }
  });

  app.post('/api/device/native/code/resend', async (request, reply) => {
    const body = request.body;
    const appId = resolveAllowedApp(body?.appId, allowedAppIds);
    if (!onlyFields(body, ['appId', 'verificationId']) || !appId
      || !validSecret(body.verificationId)) return sendError(reply, invalid());
    if (!await enabledApp(pool, appId)) return sendError(reply, invalid());
    let flow = null;
    try {
      if (!await admit(request, reply, appId)) return;
      const pending = await readPending(pool, { appId, authorizationId: body.verificationId });
      if (!pending?.encrypted_flow || pending.session_id) throw new NativeError(409, { error: 'interaction_required' });
      flow = unseal(sessionKey, pending.encrypted_flow);
      if (flow.kind !== 'verification_code' || flow.progress?.verifiedId) throw new NativeError(409, { error: 'interaction_required' });
      const elapsed = Date.now() - (flow.sentAt ?? 0);
      if (elapsed < codeResendCooldownMs) {
        const retryAfter = Math.max(1, Math.ceil((codeResendCooldownMs - elapsed) / 1000));
        return sendFailure(reply, { status: 429, body: { error: 'rate_limited', retry_after: retryAfter }, retryAfter });
      }
      const jar = await CookieJar.deserialize(flow.jar);
      const interactionEvent = interactionEventForIntent(flow.intent);
      const resent = await resendCodeFlow({
        issuer, jar, interactionEvent,
        identifierType: flow.identifierType, identifierValue: flow.identifierValue,
      });
      const updated = seal(sessionKey, {
        ...flow, jar: await jar.serialize(), logtoVerificationId: resent.verificationId, sentAt: Date.now(),
      });
      await transaction(pool, async db => {
        const current = await readPending(db, { appId, authorizationId: body.verificationId, lock: true });
        if (!current || current.id !== pending.id) throw new NativeError(409, { error: 'interaction_required' });
        await db.query('UPDATE native_device_authorizations SET encrypted_flow = $2 WHERE id = $1', [current.id, updated]);
      });
      return {
        status: 'verification_required', verificationId: body.verificationId, intent: flow.intent,
        identifierType: flow.identifierType, identifier: flow.identifierValue,
        requirePassword: Boolean(flow.requirePassword), resendAfter: Math.ceil(codeResendCooldownMs / 1000),
      };
    } catch (error) {
      return sendError(reply, error, {
        registering: flow?.intent === 'register',
        resettingPassword: flow?.intent === 'forgot_password',
        verificationCode: true,
      });
    }
  });

  app.post('/api/device/native/code/verify', async (request, reply) => {
    const body = request.body;
    const appId = resolveAllowedApp(body?.appId, allowedAppIds);
    if (!onlyFields(body, ['appId', 'verificationId', 'code', 'password', 'referralCode', 'allowSecondaryBinding']) || !appId
      || !validSecret(body.verificationId)
      || (body.code !== undefined && typeof body.code !== 'string')
      || (body.password !== undefined && typeof body.password !== 'string')
      || (body.referralCode !== undefined && typeof body.referralCode !== 'string')
      || (body.allowSecondaryBinding !== undefined && typeof body.allowSecondaryBinding !== 'boolean')) return sendError(reply, invalid());
    if (!await enabledApp(pool, appId)) return sendError(reply, invalid());
    let pending = null;
    let flow = null;
    let progress = {};
    let jar = null;
    try {
      pending = await readPending(pool, { appId, authorizationId: body.verificationId });
      if (!pending?.encrypted_flow || pending.session_id) throw new NativeError(409, { error: 'interaction_required' });
      flow = unseal(sessionKey, pending.encrypted_flow);
      if (flow.kind !== 'verification_code') throw new NativeError(409, { error: 'interaction_required' });
      const effectiveReferralCode = flow.intent === 'register'
        ? (body.referralCode !== undefined
            ? (body.referralCode.trim() ? await assertValidReferralCodeIfPresent(pool, body.referralCode) : '')
            : (flow.referralCode ?? ''))
        : '';
      progress = { ...(flow.progress ?? {}) };
      if (!progress.verifiedId && (!body.code || !body.code.trim())) throw invalid();
      if (flow.requirePassword && (!body.password || !body.password.length)) throw invalid();
      jar = await CookieJar.deserialize(flow.jar);

      const deferForSecondaryBind = flow.intent === 'register'
        && Boolean(flow.secondaryIdentifierType)
        && (body.allowSecondaryBinding ?? Boolean(flow.allowSecondaryBinding));
      if (deferForSecondaryBind) {
        await stageRegistrationFlow({
          issuer,
          jar,
          identifierType: flow.identifierType,
          identifierValue: flow.identifierValue,
          verificationId: flow.logtoVerificationId,
          code: body.code,
          password: flow.requirePassword ? body.password : undefined,
          progress,
        });
        const secondaryFlow = seal(sessionKey, {
          kind: 'register_secondary_bind',
          authorization: flow.authorization,
          verifier: flow.verifier,
          state: flow.state,
          nonce: flow.nonce,
          jar: await jar.serialize(),
          primaryIdentifierType: flow.identifierType,
          primaryIdentifierValue: flow.identifierValue,
          secondaryIdentifierType: flow.secondaryIdentifierType,
          secondary: null,
          referralCode: effectiveReferralCode,
          progress,
        });
        const bindingId = await transaction(pool, async db => {
          const current = await readPending(db, { appId, authorizationId: body.verificationId, lock: true });
          if (!current || current.id !== pending.id) throw new NativeError(409, { error: 'interaction_required' });
          await db.query('UPDATE native_device_authorizations SET consumed_at = statement_timestamp() WHERE id = $1', [current.id]);
          return createPending(db, { appId, flow: secondaryFlow, factors: [] });
        });
        return {
          status: 'secondary_binding_optional',
          bindingId,
          primaryIdentifierType: flow.identifierType,
          primaryIdentifier: flow.identifierValue,
          secondaryIdentifierType: flow.secondaryIdentifierType,
          optional: true,
          expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        };
      }

      const interactionEvent = interactionEventForIntent(flow.intent);
      const result = await completeCodeFlow({
        issuer, authorization: new URL(flow.authorization), callback, jar, interactionEvent,
        identifierType: flow.identifierType, identifierValue: flow.identifierValue,
        verificationId: flow.logtoVerificationId, code: body.code,
        password: flow.requirePassword ? body.password : undefined,
        progress,
      });
      await transaction(pool, async db => {
        const current = await readPending(db, { appId, authorizationId: body.verificationId, lock: true });
        if (!current || current.id !== pending.id) throw new NativeError(409, { error: 'interaction_required' });
        await db.query('UPDATE native_device_authorizations SET consumed_at = statement_timestamp() WHERE id = $1', [current.id]);
      });
      if (result.resetComplete) {
        return { status: 'password_reset' };
      }
      if (result.mfaRequired) {
        const factors = result.mfaRequired.factors.filter(factor => supportedFactors.includes(factor));
        if (!factors.length) throw new NativeError(409, { error: 'interaction_required' });
        const mfaFlow = seal(sessionKey, {
          kind: 'mfa',
          authorization: flow.authorization, verifier: flow.verifier, state: flow.state,
          nonce: flow.nonce, jar: await result.mfaRequired.jar.serialize(),
          referralCode: effectiveReferralCode,
        });
        const authorizationId = await transaction(pool, db => createPending(db, { appId, flow: mfaFlow, factors }));
        return { status: 'mfa_required', authorizationId, factors };
      }
      const attempt = {
        authorization: new URL(flow.authorization), verifier: flow.verifier, state: flow.state, nonce: flow.nonce,
      };
      const sessionId = await exchangeForSession({
        target: result.target, attempt, issuer, sessionKey, exchangeAuthorization, createPortalSession,
        referralCode: effectiveReferralCode, referralSource: 'device_register',
      });
      return await sessionResponse(pool, { appId, sessionId });
    } catch (error) {
      if (pending && flow && jar && progress.verifiedId) {
        const updated = seal(sessionKey, { ...flow, jar: await jar.serialize(), progress });
        await transaction(pool, async db => {
          const current = await readPending(db, { appId, authorizationId: body.verificationId, lock: true });
          if (current && current.id === pending.id) {
            await db.query('UPDATE native_device_authorizations SET encrypted_flow = $2 WHERE id = $1', [current.id, updated]);
          }
        }).catch(() => {});
      }
      return sendError(reply, error, {
        registering: flow?.intent === 'register',
        resettingPassword: flow?.intent === 'forgot_password',
        verificationCode: true,
        codeVerified: Boolean(progress.verifiedId),
      });
    }
  });

  app.post('/api/device/native/register/bind/send', async (request, reply) => {
    const body = request.body;
    const appId = resolveAllowedApp(body?.appId, allowedAppIds);
    if (!onlyFields(body, ['appId', 'bindingId', 'identifierType', 'identifier']) || !appId
      || !validSecret(body.bindingId)
      || (body.identifierType !== undefined && !['email', 'phone'].includes(body.identifierType))
      || typeof body.identifier !== 'string') return sendError(reply, invalid());
    if (!await enabledApp(pool, appId)) return sendError(reply, invalid());
    try {
      if (!await admit(request, reply, appId)) return;
      const pending = await readPending(pool, { appId, authorizationId: body.bindingId });
      if (!pending?.encrypted_flow || pending.session_id) throw new NativeError(409, { error: 'interaction_required' });
      const flow = unseal(sessionKey, pending.encrypted_flow);
      if (flow.kind !== 'register_secondary_bind' || flow.progress?.identified) {
        throw new NativeError(409, { error: 'interaction_required' });
      }
      const targetType = flow.secondaryIdentifierType;
      if (!['email', 'phone'].includes(targetType)
        || (body.identifierType !== undefined && body.identifierType !== targetType)) {
        throw invalid();
      }
      const normalized = normalizeIdentifier(targetType, body.identifier, region);
      if (!normalized.ok) {
        throw new NativeError(422, { error: 'invalid_identifier', message: normalized.message });
      }
      if (flow.secondary?.sentAt) {
        const sameTarget = flow.secondary.identifierValue === normalized.value;
        const cooldown = sameTarget ? codeResendCooldownMs : Math.min(codeResendCooldownMs, 10_000);
        const elapsed = Date.now() - flow.secondary.sentAt;
        if (elapsed < cooldown) {
          const retryAfter = Math.max(1, Math.ceil((cooldown - elapsed) / 1000));
          return sendFailure(reply, { status: 429, body: { error: 'rate_limited', retry_after: retryAfter }, retryAfter });
        }
      }
      if (await isIdentifierTakenInUsers(pool, targetType, normalized.value)) {
        throw new NativeError(409, { error: 'identifier_already_in_use', identifierType: targetType });
      }
      const jar = await CookieJar.deserialize(flow.jar);
      const sent = await sendSecondaryCodeFlow({
        issuer, jar, identifierType: targetType, identifierValue: normalized.value,
      });
      const updated = seal(sessionKey, {
        ...flow,
        jar: await jar.serialize(),
        secondary: {
          identifierType: targetType,
          identifierValue: normalized.value,
          verificationId: sent.verificationId,
          sentAt: Date.now(),
        },
      });
      await transaction(pool, async db => {
        const current = await readPending(db, { appId, authorizationId: body.bindingId, lock: true });
        if (!current || current.id !== pending.id) throw new NativeError(409, { error: 'interaction_required' });
        await db.query('UPDATE native_device_authorizations SET encrypted_flow = $2 WHERE id = $1', [current.id, updated]);
      });
      return {
        status: 'verification_required',
        bindingId: body.bindingId,
        identifierType: targetType,
        identifier: normalized.value,
        resendAfter: Math.ceil(codeResendCooldownMs / 1000),
      };
    } catch (error) {
      return sendError(reply, error, { registering: true, verificationCode: true });
    }
  });

  app.post('/api/device/native/register/bind/resend', async (request, reply) => {
    const body = request.body;
    const appId = resolveAllowedApp(body?.appId, allowedAppIds);
    if (!onlyFields(body, ['appId', 'bindingId']) || !appId || !validSecret(body.bindingId)) {
      return sendError(reply, invalid());
    }
    if (!await enabledApp(pool, appId)) return sendError(reply, invalid());
    try {
      if (!await admit(request, reply, appId)) return;
      const pending = await readPending(pool, { appId, authorizationId: body.bindingId });
      if (!pending?.encrypted_flow || pending.session_id) throw new NativeError(409, { error: 'interaction_required' });
      const flow = unseal(sessionKey, pending.encrypted_flow);
      if (flow.kind !== 'register_secondary_bind' || flow.progress?.identified || !flow.secondary?.verificationId) {
        throw new NativeError(409, { error: 'interaction_required' });
      }
      const elapsed = Date.now() - (flow.secondary.sentAt ?? 0);
      if (elapsed < codeResendCooldownMs) {
        const retryAfter = Math.max(1, Math.ceil((codeResendCooldownMs - elapsed) / 1000));
        return sendFailure(reply, { status: 429, body: { error: 'rate_limited', retry_after: retryAfter }, retryAfter });
      }
      const jar = await CookieJar.deserialize(flow.jar);
      const resent = await sendSecondaryCodeFlow({
        issuer, jar,
        identifierType: flow.secondary.identifierType,
        identifierValue: flow.secondary.identifierValue,
      });
      const updated = seal(sessionKey, {
        ...flow,
        jar: await jar.serialize(),
        secondary: {
          ...flow.secondary,
          verificationId: resent.verificationId,
          sentAt: Date.now(),
        },
      });
      await transaction(pool, async db => {
        const current = await readPending(db, { appId, authorizationId: body.bindingId, lock: true });
        if (!current || current.id !== pending.id) throw new NativeError(409, { error: 'interaction_required' });
        await db.query('UPDATE native_device_authorizations SET encrypted_flow = $2 WHERE id = $1', [current.id, updated]);
      });
      return {
        status: 'verification_required',
        bindingId: body.bindingId,
        identifierType: flow.secondary.identifierType,
        identifier: flow.secondary.identifierValue,
        resendAfter: Math.ceil(codeResendCooldownMs / 1000),
      };
    } catch (error) {
      return sendError(reply, error, { registering: true, verificationCode: true });
    }
  });

  app.post('/api/device/native/register/bind/confirm', async (request, reply) => {
    const body = request.body;
    const appId = resolveAllowedApp(body?.appId, allowedAppIds);
    if (!onlyFields(body, ['appId', 'bindingId', 'code']) || !appId
      || !validSecret(body.bindingId)
      || (body.code !== undefined && typeof body.code !== 'string')) return sendError(reply, invalid());
    if (!await enabledApp(pool, appId)) return sendError(reply, invalid());
    let pending = null;
    let flow = null;
    let progress = {};
    let jar = null;
    try {
      pending = await readPending(pool, { appId, authorizationId: body.bindingId });
      if (!pending?.encrypted_flow || pending.session_id) throw new NativeError(409, { error: 'interaction_required' });
      flow = unseal(sessionKey, pending.encrypted_flow);
      if (flow.kind !== 'register_secondary_bind') throw new NativeError(409, { error: 'interaction_required' });
      progress = { ...(flow.progress ?? {}) };
      jar = await CookieJar.deserialize(flow.jar);

      if (!progress.identified && !progress.secondaryBound) {
        if (!flow.secondary?.verificationId) throw new NativeError(409, { error: 'interaction_required' });
        if (!body.code || !body.code.trim()) throw invalid();
        const targetType = flow.secondary.identifierType;
        if (await isIdentifierTakenInUsers(pool, targetType, flow.secondary.identifierValue)) {
          const cleared = seal(sessionKey, { ...flow, secondary: null, progress });
          await transaction(pool, async db => {
            const current = await readPending(db, { appId, authorizationId: body.bindingId, lock: true });
            if (current && current.id === pending.id) {
              await db.query('UPDATE native_device_authorizations SET encrypted_flow = $2 WHERE id = $1', [current.id, cleared]);
            }
          }).catch(() => {});
          throw new NativeError(409, { error: 'identifier_already_in_use', identifierType: targetType });
        }
        try {
          await bindSecondaryFlow({
            issuer,
            jar,
            identifierType: targetType,
            identifierValue: flow.secondary.identifierValue,
            verificationId: flow.secondary.verificationId,
            code: body.code,
          });
        } catch (error) {
          if (error instanceof ExperienceError && ['user.email_already_in_use', 'user.phone_already_in_use', 'user.identity_already_in_use'].includes(error.code)) {
            const cleared = seal(sessionKey, { ...flow, jar: await jar.serialize(), secondary: null, progress });
            await transaction(pool, async db => {
              const current = await readPending(db, { appId, authorizationId: body.bindingId, lock: true });
              if (current && current.id === pending.id) {
                await db.query('UPDATE native_device_authorizations SET encrypted_flow = $2 WHERE id = $1', [current.id, cleared]);
              }
            }).catch(() => {});
            throw new NativeError(409, { error: 'identifier_already_in_use', identifierType: targetType });
          }
          throw error;
        }
        progress.secondaryBound = true;
      }

      const result = await finalizeRegistration({
        issuer,
        authorization: new URL(flow.authorization),
        callback,
        jar,
        identifierType: flow.primaryIdentifierType,
        progress,
      });
      await transaction(pool, async db => {
        const current = await readPending(db, { appId, authorizationId: body.bindingId, lock: true });
        if (!current || current.id !== pending.id) throw new NativeError(409, { error: 'interaction_required' });
        await db.query('UPDATE native_device_authorizations SET consumed_at = statement_timestamp() WHERE id = $1', [current.id]);
      });
      const attempt = {
        authorization: new URL(flow.authorization), verifier: flow.verifier, state: flow.state, nonce: flow.nonce,
      };
      const sessionId = await exchangeForSession({
        target: result.target, attempt, issuer, sessionKey, exchangeAuthorization, createPortalSession,
        referralCode: flow.referralCode ?? '', referralSource: 'device_register',
      });
      return await sessionResponse(pool, { appId, sessionId });
    } catch (error) {
      if (pending && flow && jar && (progress.secondaryBound || progress.identified)) {
        const updated = seal(sessionKey, { ...flow, jar: await jar.serialize(), progress });
        await transaction(pool, async db => {
          const current = await readPending(db, { appId, authorizationId: body.bindingId, lock: true });
          if (current && current.id === pending.id) {
            await db.query('UPDATE native_device_authorizations SET encrypted_flow = $2 WHERE id = $1', [current.id, updated]);
          }
        }).catch(() => {});
      }
      return sendError(reply, error, { registering: true, verificationCode: true });
    }
  });

  app.post('/api/device/native/register/bind/skip', async (request, reply) => {
    const body = request.body;
    const appId = resolveAllowedApp(body?.appId, allowedAppIds);
    if (!onlyFields(body, ['appId', 'bindingId']) || !appId || !validSecret(body.bindingId)) {
      return sendError(reply, invalid());
    }
    if (!await enabledApp(pool, appId)) return sendError(reply, invalid());
    let pending = null;
    let flow = null;
    let progress = {};
    let jar = null;
    try {
      pending = await readPending(pool, { appId, authorizationId: body.bindingId });
      if (!pending?.encrypted_flow || pending.session_id) throw new NativeError(409, { error: 'interaction_required' });
      flow = unseal(sessionKey, pending.encrypted_flow);
      if (flow.kind !== 'register_secondary_bind') throw new NativeError(409, { error: 'interaction_required' });
      progress = { ...(flow.progress ?? {}) };
      jar = await CookieJar.deserialize(flow.jar);

      const result = await finalizeRegistration({
        issuer,
        authorization: new URL(flow.authorization),
        callback,
        jar,
        identifierType: flow.primaryIdentifierType,
        progress,
      });
      await transaction(pool, async db => {
        const current = await readPending(db, { appId, authorizationId: body.bindingId, lock: true });
        if (!current || current.id !== pending.id) throw new NativeError(409, { error: 'interaction_required' });
        await db.query('UPDATE native_device_authorizations SET consumed_at = statement_timestamp() WHERE id = $1', [current.id]);
      });
      const attempt = {
        authorization: new URL(flow.authorization), verifier: flow.verifier, state: flow.state, nonce: flow.nonce,
      };
      const sessionId = await exchangeForSession({
        target: result.target, attempt, issuer, sessionKey, exchangeAuthorization, createPortalSession,
        referralCode: flow.referralCode ?? '', referralSource: 'device_register',
      });
      return await sessionResponse(pool, { appId, sessionId });
    } catch (error) {
      if (pending && flow && jar && progress.identified) {
        const updated = seal(sessionKey, { ...flow, jar: await jar.serialize(), progress });
        await transaction(pool, async db => {
          const current = await readPending(db, { appId, authorizationId: body.bindingId, lock: true });
          if (current && current.id === pending.id) {
            await db.query('UPDATE native_device_authorizations SET encrypted_flow = $2 WHERE id = $1', [current.id, updated]);
          }
        }).catch(() => {});
      }
      return sendError(reply, error, { registering: true });
    }
  });

  app.post('/api/device/native/authorize', async (request, reply) => {
    const body = request.body;
    const appId = resolveAllowedApp(body?.appId, allowedAppIds);
    if (!onlyFields(body, ['appId', 'authorizationId', 'accountId', 'shareProfile']) || !appId
      || !validSecret(body.authorizationId) || !isUuid(body.accountId) || typeof body.shareProfile !== 'boolean') {
      return sendError(reply, invalid());
    }
    if (!await enabledApp(pool, appId)) return sendError(reply, invalid());
    try {
      return await transaction(pool, async db => {
        const pending = await readPending(db, { appId, authorizationId: body.authorizationId, lock: true });
        if (!pending?.session_id || pending.encrypted_flow) throw new NativeError(409, { error: 'interaction_required' });
        const issued = await issueBearer(db, {
          appId, sessionId: pending.session_id, accountId: body.accountId.toLowerCase(), shareProfile: body.shareProfile,
        });
        if (!issued) throw new NativeError(403, { error: 'interaction_required' });
        const { rowCount } = await db.query(`UPDATE native_device_authorizations SET consumed_at = statement_timestamp()
          WHERE id = $1 AND consumed_at IS NULL`, [pending.id]);
        if (!rowCount) throw new NativeError(409, { error: 'interaction_required' });
        return issued;
      });
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post('/api/device/native/mfa', async (request, reply) => {
    const body = request.body;
    const appId = resolveAllowedApp(body?.appId, allowedAppIds);
    if (!onlyFields(body, ['appId', 'authorizationId', 'factor', 'code']) || !appId
      || !validSecret(body.authorizationId) || !supportedFactors.includes(body.factor)
      || typeof body.code !== 'string' || !body.code.trim()) return sendError(reply, invalid());
    if (!await enabledApp(pool, appId)) return sendError(reply, invalid());
    try {
      const pending = await readPending(pool, { appId, authorizationId: body.authorizationId });
      if (!pending?.encrypted_flow || pending.session_id || !pending.factors.includes(body.factor)) {
        throw new NativeError(pending ? 400 : 409, { error: pending ? 'invalid_request' : 'interaction_required' });
      }
      const flow = unseal(sessionKey, pending.encrypted_flow);
      if (flow.kind !== 'mfa') throw new NativeError(409, { error: 'interaction_required' });
      const result = await verifyMfaWithLogto({
        issuer, authorization: new URL(flow.authorization), callback,
        jar: await CookieJar.deserialize(flow.jar), factor: body.factor, code: body.code,
      });
      await transaction(pool, async db => {
        const current = await readPending(db, { appId, authorizationId: body.authorizationId, lock: true });
        if (!current || current.id !== pending.id) throw new NativeError(409, { error: 'interaction_required' });
        await db.query('UPDATE native_device_authorizations SET consumed_at = statement_timestamp() WHERE id = $1', [current.id]);
      });
      const attempt = {
        authorization: new URL(flow.authorization), verifier: flow.verifier, state: flow.state, nonce: flow.nonce,
      };
      const sessionId = await exchangeForSession({
        target: result.target, attempt, issuer, sessionKey, exchangeAuthorization, createPortalSession,
        referralCode: flow.referralCode ?? '', referralSource: 'device_register',
      });
      return await sessionResponse(pool, { appId, sessionId });
    } catch (error) {
      return sendError(reply, error, { mfa: true });
    }
  });

  app.post('/api/device/native/register', async (request, reply) => {
    const body = request.body;
    const appId = resolveAllowedApp(body?.appId, allowedAppIds);
    if (!onlyFields(body, ['appId', 'username', 'password', 'email', 'displayName', 'idempotencyKey', 'referralCode'])
      || !appId || typeof body.username !== 'string'
      || (body.referralCode !== undefined && typeof body.referralCode !== 'string')
      || (body.password !== undefined && (typeof body.password !== 'string' || !body.password)) || !isUuid(body.idempotencyKey)) return sendError(reply, invalid());
    if (!await enabledApp(pool, appId)) return sendError(reply, invalid());
    const identifier = normalizeIdentifier('username', body.username, region);
    const email = body.email === undefined ? null : normalizeIdentifier('email', body.email, region);
    const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : body.displayName;
    if (!identifier.ok || (email && !email.ok)
      || (body.email !== undefined && (typeof body.email !== 'string' || !body.email.trim()))
      || (body.displayName !== undefined && (typeof displayName !== 'string' || !displayName || [...displayName].length > 80 || displayName.includes('\0')))) {
      return sendError(reply, invalid());
    }
    const rawReferralCode = typeof body.referralCode === 'string' ? body.referralCode.trim() : '';
    const normalized = {
      appId, username: identifier.value, password: body.password ?? null,
      email: email?.value ?? null, displayName: displayName ?? null,
      ...(rawReferralCode ? { referralCode: rawReferralCode.toUpperCase() } : {}),
    };
    const metadataHmac = createHmac('sha256', sessionKey).update('native-register-metadata:' + JSON.stringify({ ...normalized, password: undefined })).digest();
    const requestHmac = createHmac('sha256', sessionKey).update('native-register:' + JSON.stringify(normalized)).digest();
    const idempotencyKey = body.idempotencyKey.toLowerCase();
    if (!await admit(request, reply, appId)) return;
    const outcome = await withRegistrationLock(pool, `${appId}:${idempotencyKey}`, async db => {
      const { rows: [existing] } = await db.query(`SELECT registration_id, metadata_hmac, request_hmac, http_status, response
        FROM native_device_registrations WHERE app_id = $1 AND idempotency_key = $2`, [appId, idempotencyKey]);
      if (existing) {
        if (!timingSafeEqual(existing.metadata_hmac, metadataHmac)) return { status: 409, body: { error: 'idempotency_conflict' } };
        if (body.password !== undefined && !timingSafeEqual(existing.request_hmac, requestHmac)) return { status: 409, body: { error: 'idempotency_conflict' } };
        if (existing.response) return { status: existing.http_status, body: existing.response };
        const unknown = { registrationId: existing.registration_id, status: 'UNKNOWN', loginRequired: false };
        await db.query(`UPDATE native_device_registrations SET http_status = 202, response = $2, completed_at = statement_timestamp()
          WHERE registration_id = $1 AND response IS NULL`, [existing.registration_id, unknown]);
        return { status: 202, body: unknown };
      }
      if (body.password === undefined) return { status: 400, body: { error: 'platform_registration_password_required' } };
      let validatedReferralCode = '';
      if (rawReferralCode) {
        try {
          validatedReferralCode = await assertValidReferralCodeIfPresent(db, rawReferralCode);
        } catch (error) {
          if (error instanceof BillingError && error.code === 'invalid_referral_code') {
            return { status: 422, body: { error: 'invalid_referral_code' } };
          }
          throw error;
        }
      }
      const registrationId = randomUUID();
      await db.query(`INSERT INTO native_device_registrations (registration_id, app_id, idempotency_key, metadata_hmac, request_hmac)
        VALUES ($1, $2, $3, $4, $5)`, [registrationId, appId, idempotencyKey, metadataHmac, requestHmac]);
      let result;
      try {
        const attempt = await createAttempt();
        if (!attempt.capabilities.registrationEnabled || !attempt.capabilities.signUp.identifiers.includes('username')
          || !attempt.capabilities.signUp.password) throw new NativeError(422, { error: 'invalid_request' });
        const registration = await authenticateWithLogto({
          issuer, authorization: attempt.authorization, callback, registering: true,
          identifierType: 'username', identifier: normalized.username, password: normalized.password,
          email: normalized.email ?? undefined, displayName: normalized.displayName ?? undefined,
        });
        if (registration.mfaRequired) throw new NativeError(409, { error: 'interaction_required' });
        if (validatedReferralCode && registration.target && exchangeAuthorization && createPortalSession) {
          const tempSessionId = await exchangeForSession({
            target: registration.target, attempt, issuer, sessionKey, exchangeAuthorization, createPortalSession,
            referralCode: validatedReferralCode, referralSource: 'device_register',
          });
          await revokeSession(pool, tempSessionId);
        }
        result = { status: 201, body: { registrationId, status: 'CREATED', loginRequired: true } };
      } catch (error) {
        result = error instanceof NativeError ? { status: error.status, body: error.body }
          : error instanceof ExperienceError && error.status < 500 ? experienceFailure(error, { registering: true })
            : { status: 202, body: { registrationId, status: 'UNKNOWN', loginRequired: false } };
      }
      await db.query(`UPDATE native_device_registrations SET http_status = $2, response = $3, completed_at = statement_timestamp()
        WHERE registration_id = $1 AND response IS NULL`, [registrationId, result.status, result.body]);
      return result;
    });
    return sendFailure(reply, outcome);
  });
}
