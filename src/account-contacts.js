import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { CookieJar } from 'tough-cookie';
import { BillingError, sendBillingError } from './billing/errors.js';
import { transaction } from './database.js';
import {
  maskPhoneDisplay, normalizeStoredPhone, sealSessionOidcTokens, unsealSessionOidcTokens, updateSessionOidcTokens,
} from './identity.js';
import {
  authenticateWithLogto, completeVerificationCodeFlow, ExperienceError, normalizeIdentifier,
  resendVerificationCode, startVerificationCodeFlow, verifyMfaWithLogto,
} from './logto-experience.js';
import { hasProfileSharingGrant, requireDeviceProfileWrite, serializeUserProfile } from './shared-profile.js';

const supportedMfaFactors = ['Totp', 'BackupCode'];
const defaultResendCooldownMs = 60_000;
const hash = value => createHash('sha256').update(value).digest();
const secret = () => randomBytes(32).toString('base64url');
const validSecret = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);

class ContactBindingError extends Error {
  constructor(status, error, message, extras = {}) {
    super(message);
    this.status = status;
    this.error = error;
    this.extras = extras;
  }
}

function onlyFields(body, allowed) {
  return Boolean(body) && typeof body === 'object' && !Array.isArray(body)
    && Object.keys(body).every(key => allowed.includes(key));
}

function sealFlow(sessionKey, { userId, sessionId }, value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', sessionKey, iv);
  cipher.setAAD(Buffer.from(`${userId}:${sessionId}`, 'utf8'));
  return Buffer.concat([iv, cipher.update(JSON.stringify(value), 'utf8'), cipher.final(), cipher.getAuthTag()]);
}

function unsealFlow(sessionKey, { userId, sessionId }, bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 29) {
    throw new ContactBindingError(409, 'flow_expired', '验证流程已失效，请重新发起绑定。');
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', sessionKey, bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from(`${userId}:${sessionId}`, 'utf8'));
    decipher.setAuthTag(bytes.subarray(bytes.length - 16));
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString('utf8'));
  } catch {
    throw new ContactBindingError(409, 'flow_expired', '验证流程已失效，请重新发起绑定。');
  }
}

async function createFlowRecord(db, sessionKey, actor, payload) {
  await db.query('DELETE FROM account_contact_verifications WHERE expires_at <= statement_timestamp()');
  const { rows: [active] } = await db.query(
    `SELECT count(*)::int >= 20 AS full FROM account_contact_verifications
     WHERE session_id = $1 AND consumed_at IS NULL AND expires_at > statement_timestamp()`,
    [actor.sessionId],
  );
  if (active?.full) {
    throw new ContactBindingError(429, 'rate_limited', '操作过于频繁，请稍后再试。', { retry_after: 60 });
  }
  const flowId = secret();
  const encrypted = sealFlow(sessionKey, actor, payload);
  const { rows: [inserted] } = await db.query(
    `INSERT INTO account_contact_verifications (id, flow_hash, user_id, session_id, encrypted_flow, expires_at)
     VALUES ($1, $2, $3, $4, $5, statement_timestamp() + interval '10 minutes')
     RETURNING expires_at AS "expiresAt"`,
    [randomUUID(), hash(flowId), actor.userId, actor.sessionId, encrypted],
  );
  return { flowId, expiresAt: inserted.expiresAt.toISOString() };
}

async function readFlowRecord(db, sessionKey, actor, flowId, { lock = false } = {}) {
  if (!validSecret(flowId)) {
    throw new ContactBindingError(400, 'invalid_request', '验证流程标识无效。');
  }
  const { rows: [row] } = await db.query(
    `SELECT id, encrypted_flow, expires_at AS "expiresAt"
     FROM account_contact_verifications
     WHERE flow_hash = $1 AND user_id = $2 AND session_id = $3
       AND consumed_at IS NULL AND expires_at > statement_timestamp()
     ${lock ? 'FOR UPDATE' : ''}`,
    [hash(flowId), actor.userId, actor.sessionId],
  );
  if (!row) {
    throw new ContactBindingError(409, 'flow_expired', '验证流程已过期或已完成，请重新开始。');
  }
  return {
    id: row.id,
    expiresAt: row.expiresAt.toISOString(),
    flow: unsealFlow(sessionKey, actor, row.encrypted_flow),
  };
}

async function updateFlowRecord(db, sessionKey, actor, flowId, nextFlow) {
  const encrypted = sealFlow(sessionKey, actor, nextFlow);
  const { rowCount } = await db.query(
    `UPDATE account_contact_verifications SET encrypted_flow = $2
     WHERE flow_hash = $1 AND user_id = $3 AND session_id = $4
       AND consumed_at IS NULL AND expires_at > statement_timestamp()`,
    [hash(flowId), encrypted, actor.userId, actor.sessionId],
  );
  if (!rowCount) {
    throw new ContactBindingError(409, 'flow_expired', '验证流程已过期，请重新开始。');
  }
}

function mapLogtoApiError(status, payload, { targetType = 'email', step = 'verify' } = {}) {
  const code = typeof payload?.code === 'string' ? payload.code : '';
  if (status === 401 && code === 'auth.unauthorized') {
    return new ContactBindingError(401, 'oidc_token_expired', '当前认证凭证已过期，请重新验证当前账号身份。', { tokenExpired: true });
  }
  if (status === 401 && code === 'verification_record.permission_denied') {
    return new ContactBindingError(401, 'identity_verification_expired', '当前身份验证已超时（10 分钟有效），请重新验证账号身份。');
  }
  if (
    status === 429
    || code === 'request.message_rate_limited'
    || code === 'connector.rate_limit_exceeded'
    || code.startsWith('session.verification_blocked')
    || code === 'verification_code.exceed_max_try'
  ) {
    return new ContactBindingError(429, 'rate_limited', '验证码发送或尝试次数过多，请稍后再试。', { retry_after: 60 });
  }
  if (
    status === 501
    || code === 'session.connector_not_found'
    || code.startsWith('connector.not_found')
    || code.startsWith('connector.template_not_found')
  ) {
    return new ContactBindingError(502, 'connector_unavailable', '认证服务尚未配置对应的邮件或短信发送通道，请联系管理员。');
  }
  if (code.startsWith('connector.')) {
    return new ContactBindingError(502, 'code_delivery_failed', '验证码发送失败，请稍后重试或联系管理员检查邮件与短信配置。');
  }
  if (['user.email_already_in_use', 'user.phone_already_in_use', 'user.identity_already_in_use'].includes(code)) {
    const label = targetType === 'phone' ? '手机号' : '邮箱';
    return new ContactBindingError(409, 'identifier_already_in_use', `该${label}已被其他账号使用，无法绑定到当前账号。`);
  }
  if (['account_center.not_enabled', 'account_center.field_not_editable', 'account_center.field_not_enabled'].includes(code)) {
    return new ContactBindingError(503, 'contact_binding_unavailable', '认证服务尚未开启邮箱与手机号绑定权限，请联系管理员启用 Logto Account API。');
  }
  if (code === 'verification_code.code_mismatch') {
    return new ContactBindingError(422, 'invalid_verification_code', '验证码不正确，请核对后重试。');
  }
  if (['verification_code.expired', 'verification_code.not_found', 'verification_record.not_found'].includes(code)) {
    return new ContactBindingError(422, 'verification_code_expired', '验证码已过期或不存在，请重新获取验证码。');
  }
  if (['session.invalid_credentials', 'password.invalid'].includes(code) || (step === 'password' && status >= 400 && status < 500)) {
    return new ContactBindingError(422, 'invalid_credentials', '当前登录密码不正确，请核对后重试。');
  }
  if (code.startsWith('session.email_blocklist') || code === 'user.email_not_allowed') {
    return new ContactBindingError(422, 'invalid_identifier', '该邮箱不受支持，请更换其他邮箱地址。');
  }
  if (status >= 400 && status < 500) {
    return new ContactBindingError(422, 'invalid_request', '提交的验证信息无效，请检查后重试。');
  }
  return new ContactBindingError(502, 'upstream_unavailable', '暂时无法连接认证服务，请稍后重试。');
}

function mapExperienceToContactError(error, { step = 'password', mfa = false } = {}) {
  if (!(error instanceof ExperienceError)) {
    return new ContactBindingError(502, 'upstream_unavailable', '暂时无法连接认证服务，请稍后重试。');
  }
  if (error.status === 429 || error.code === 'verification_code.exceed_max_try') {
    return new ContactBindingError(429, 'rate_limited', error.message, { retry_after: 60 });
  }
  if (error.code === 'verification_code.code_mismatch') {
    return new ContactBindingError(422, 'invalid_verification_code', error.message);
  }
  if (['verification_code.expired', 'verification_code.not_found'].includes(error.code)) {
    return new ContactBindingError(422, 'verification_code_expired', error.message);
  }
  if (mfa) {
    return new ContactBindingError(422, 'invalid_mfa_code', error.message || '两步验证码无效，请重试。');
  }
  if (step === 'password' || ['session.invalid_credentials', 'user.user_not_exist'].includes(error.code)) {
    return new ContactBindingError(422, 'invalid_credentials', '当前登录密码不正确，请核对后重试。');
  }
  if (error.status >= 500) {
    return new ContactBindingError(502, 'upstream_unavailable', error.message);
  }
  return new ContactBindingError(422, 'invalid_request', error.message);
}

function createLogtoAccountClient(issuer, fetchImpl = fetch) {
  return async function callLogto(method, apiPath, accessToken, payload, extraHeaders = {}, context = {}) {
    const url = new URL(apiPath, issuer.origin);
    if (url.origin !== issuer.origin || url.username || url.password) {
      throw new ContactBindingError(502, 'upstream_unavailable', '认证服务地址无效。');
    }
    const headers = {
      accept: 'application/json',
      authorization: `Bearer ${accessToken}`,
      ...extraHeaders,
    };
    if (payload !== undefined) headers['content-type'] = 'application/json';
    let response;
    try {
      response = await fetchImpl(url, {
        method,
        headers,
        body: payload !== undefined ? JSON.stringify(payload) : undefined,
        redirect: 'manual',
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new ContactBindingError(502, 'upstream_unavailable', '暂时无法连接认证服务，请稍后重试。');
    }
    if (response.status === 204) return null;
    const json = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw mapLogtoApiError(response.status, json, context);
    }
    return json;
  };
}

async function readCurrentUserRow(pool, userId) {
  const { rows: [user] } = await pool.query('SELECT id, name, email, phone FROM users WHERE id = $1', [userId]);
  if (!user) throw new ContactBindingError(404, 'profile_not_found', '未找到当前用户资料。');
  return {
    id: user.id,
    name: user.name ?? '',
    email: (user.email ?? '').trim().toLowerCase(),
    phone: normalizeStoredPhone(user.phone ?? ''),
  };
}

async function ensureIdentifierAvailable(db, userId, identifierType, normalizedValue) {
  const { rows } = identifierType === 'email'
    ? await db.query('SELECT 1 FROM users WHERE id <> $1 AND email <> \'\' AND lower(email) = lower($2) LIMIT 1', [userId, normalizedValue])
    : await db.query('SELECT 1 FROM users WHERE id <> $1 AND phone <> \'\' AND phone = $2 LIMIT 1', [userId, normalizedValue]);
  if (rows.length > 0) {
    const label = identifierType === 'phone' ? '手机号' : '邮箱';
    throw new ContactBindingError(409, 'identifier_already_in_use', `该${label}已被其他账号使用，无法绑定到当前账号。`);
  }
}

export function registerAccountContacts(app, pool, {
  issuer, callback, sessionKey, region, auth, write, deviceAuth,
  codeResendCooldownMs = defaultResendCooldownMs,
  createAttempt, exchangeAuthorization, refreshOidcToken, fetchImpl = fetch,
}) {
  const callLogto = createLogtoAccountClient(issuer, fetchImpl);
  const resendSeconds = Math.ceil(codeResendCooldownMs / 1000);

  async function resolveLiveToken(actor, { forceRefresh = false } = {}) {
    const tokens = unsealSessionOidcTokens(sessionKey, actor.encryptedOidcTokens);
    const username = typeof tokens?.username === 'string' ? tokens.username : '';
    const notExpired = tokens?.accessToken && (!tokens.expiresAt || tokens.expiresAt > Date.now() + 15_000);
    if (!forceRefresh && notExpired) {
      return { accessToken: tokens.accessToken, username, tokens };
    }
    if (tokens?.refreshToken && typeof refreshOidcToken === 'function') {
      try {
        const refreshed = await refreshOidcToken(tokens.refreshToken);
        if (refreshed?.accessToken) {
          const next = {
            accessToken: refreshed.accessToken,
            refreshToken: refreshed.refreshToken || tokens.refreshToken,
            expiresAt: refreshed.expiresAt,
            username,
          };
          const sealed = sealSessionOidcTokens(sessionKey, next);
          await updateSessionOidcTokens(pool, actor.sessionId, sealed);
          actor.encryptedOidcTokens = sealed;
          return { accessToken: next.accessToken, username, tokens: next };
        }
      } catch {
        // Fall back to step-up OIDC re-authentication if refresh grant is expired or unavailable.
      }
    }
    return { accessToken: '', username, tokens };
  }

  async function completeOidcReauth(actor, { target, attempt }) {
    if (typeof exchangeAuthorization !== 'function') {
      throw new ContactBindingError(401, 'session_relogin_required', '当前会话认证令牌已失效，请重新登录后再绑定邮箱或手机号。');
    }
    let exchanged;
    try {
      exchanged = await exchangeAuthorization({ target, attempt });
    } catch {
      throw new ContactBindingError(502, 'upstream_unavailable', '认证回调校验失败，请重试。');
    }
    const claims = exchanged?.claims ?? exchanged;
    const oidcTokens = exchanged?.claims ? exchanged.tokens : null;
    if (!claims || claims.iss !== actor.issuer || claims.sub !== actor.subject) {
      throw new ContactBindingError(403, 'identity_mismatch', '所验证的身份与当前登录账号不一致，请确认后重试。');
    }
    if (!oidcTokens?.accessToken) {
      throw new ContactBindingError(502, 'upstream_unavailable', '未能获取账号操作授权令牌，请重新登录后重试。');
    }
    const username = [claims.username, claims.preferred_username].find(v => typeof v === 'string' && v.trim()) ?? '';
    const sealed = sealSessionOidcTokens(sessionKey, { ...oidcTokens, username });
    await updateSessionOidcTokens(pool, actor.sessionId, sealed);
    actor.encryptedOidcTokens = sealed;
    return oidcTokens.accessToken;
  }

  async function readContactOptions(actor, { canEditProfile = true } = {}) {
    const user = await readCurrentUserRow(pool, actor.userId);
    let hasPassword = true;
    const { accessToken } = await resolveLiveToken(actor);
    if (accessToken) {
      try {
        const accountInfo = await callLogto('GET', '/api/my-account', accessToken);
        if (typeof accountInfo?.hasPassword === 'boolean') {
          hasPassword = accountInfo.hasPassword;
        }
      } catch {
        // Keep default capability detection if Account API is unreachable or password field is hidden.
      }
    }
    const verificationMethods = [];
    if (hasPassword || (!user.email && !user.phone)) verificationMethods.push('password');
    if (user.email) verificationMethods.push('email_code');
    if (user.phone) verificationMethods.push('phone_code');
    const maskedPhone = maskPhoneDisplay(user.phone);
    return {
      email: { value: user.email, bound: Boolean(user.email) },
      phone: { value: user.phone, masked: maskedPhone, bound: Boolean(user.phone) },
      verificationMethods,
      currentEmail: user.email,
      currentPhoneMasked: maskedPhone,
      canEditProfile,
    };
  }

  async function sendIdentityVerificationCode(actor, body) {
    if (!onlyFields(body, ['channel', 'flowId']) || !['email', 'phone'].includes(body.channel)
        || (body.flowId !== undefined && !validSecret(body.flowId))) {
      throw new ContactBindingError(400, 'invalid_request', '请选择有效的当前身份验证方式。');
    }
    const user = await readCurrentUserRow(pool, actor.userId);
    const currentTarget = body.channel === 'email' ? user.email : user.phone;
    if (!currentTarget) {
      const label = body.channel === 'phone' ? '手机号' : '邮箱';
      throw new ContactBindingError(400, 'invalid_verification_channel', `当前账号尚未绑定${label}，请改用其他方式验证身份。`);
    }

    let existing = null;
    if (body.flowId) {
      existing = await readFlowRecord(pool, sessionKey, actor, body.flowId);
      if (existing.flow.stage !== 'identity_code_sent' || existing.flow.channel !== body.channel) {
        throw new ContactBindingError(409, 'flow_expired', '验证流程状态已变更，请重新开始。');
      }
      const elapsed = Date.now() - (existing.flow.sentAt ?? 0);
      if (elapsed < codeResendCooldownMs) {
        const retryAfter = Math.max(1, Math.ceil((codeResendCooldownMs - elapsed) / 1000));
        throw new ContactBindingError(429, 'rate_limited', '验证码刚刚已发送，请稍候再重新获取。', { retry_after: retryAfter });
      }
    }

    let { accessToken } = await resolveLiveToken(actor);
    let nextFlow = null;

    if (accessToken && (!existing || existing.flow.mode === 'account_api')) {
      try {
        const sent = await callLogto('POST', '/api/verifications/verification-code', accessToken, {
          identifier: { type: body.channel, value: currentTarget },
          templateType: 'UserPermissionValidation',
        });
        if (!sent?.verificationRecordId) {
          throw new ContactBindingError(502, 'upstream_unavailable', '验证码服务响应异常，请稍后重试。');
        }
        nextFlow = {
          mode: 'account_api',
          stage: 'identity_code_sent',
          channel: body.channel,
          targetValue: currentTarget,
          identityVerificationId: sent.verificationRecordId,
          sentAt: Date.now(),
        };
      } catch (error) {
        if (error instanceof ContactBindingError && error.extras?.tokenExpired) {
          const refreshed = await resolveLiveToken(actor, { forceRefresh: true });
          accessToken = refreshed.accessToken;
          if (accessToken) {
            const sent = await callLogto('POST', '/api/verifications/verification-code', accessToken, {
              identifier: { type: body.channel, value: currentTarget },
              templateType: 'UserPermissionValidation',
            });
            nextFlow = {
              mode: 'account_api',
              stage: 'identity_code_sent',
              channel: body.channel,
              targetValue: currentTarget,
              identityVerificationId: sent.verificationRecordId,
              sentAt: Date.now(),
            };
          }
        } else {
          throw error;
        }
      }
    }

    if (!nextFlow) {
      if (typeof createAttempt !== 'function') {
        throw new ContactBindingError(401, 'session_relogin_required', '当前登录凭证已过期，请重新登录后再绑定邮箱或手机号。');
      }
      try {
        if (existing?.flow.mode === 'oidc_reauth' && existing.flow.jar) {
          const jar = await CookieJar.deserialize(existing.flow.jar);
          const resent = await resendVerificationCode({
            issuer,
            jar,
            interactionEvent: 'SignIn',
            identifierType: body.channel,
            identifierValue: currentTarget,
          });
          nextFlow = {
            ...existing.flow,
            jar: await jar.serialize(),
            oidcVerificationId: resent.verificationId,
            sentAt: Date.now(),
          };
        } else {
          const attempt = await createAttempt();
          const started = await startVerificationCodeFlow({
            issuer,
            authorization: attempt.authorization,
            interactionEvent: 'SignIn',
            identifierType: body.channel,
            identifierValue: currentTarget,
          });
          nextFlow = {
            mode: 'oidc_reauth',
            stage: 'identity_code_sent',
            channel: body.channel,
            targetValue: currentTarget,
            jar: await started.jar.serialize(),
            oidcVerificationId: started.verificationId,
            attempt: {
              authorization: attempt.authorization.href,
              verifier: attempt.verifier,
              state: attempt.state,
              nonce: attempt.nonce,
            },
            sentAt: Date.now(),
          };
        }
      } catch (error) {
        throw mapExperienceToContactError(error, { step: 'code' });
      }
    }

    const targetHint = body.channel === 'phone' ? maskPhoneDisplay(currentTarget) : currentTarget;
    if (existing) {
      await updateFlowRecord(pool, sessionKey, actor, body.flowId, nextFlow);
      return { status: 'code_sent', flowId: body.flowId, channel: body.channel, targetHint, resendAfter: resendSeconds };
    }
    const created = await transaction(pool, db => createFlowRecord(db, sessionKey, actor, nextFlow));
    return { status: 'code_sent', flowId: created.flowId, channel: body.channel, targetHint, resendAfter: resendSeconds };
  }

  async function verifyCurrentIdentity(actor, body) {
    const method = body?.method;
    if (method === 'password') {
      if (!onlyFields(body, ['method', 'password']) || typeof body.password !== 'string' || !body.password) {
        throw new ContactBindingError(400, 'invalid_request', '请输入当前账号的登录密码。');
      }
      let { accessToken, username } = await resolveLiveToken(actor);
      if (accessToken) {
        try {
          const verified = await callLogto('POST', '/api/verifications/password', accessToken, { password: body.password }, {}, { step: 'password' });
          if (!verified?.verificationRecordId) {
            throw new ContactBindingError(502, 'upstream_unavailable', '身份验证响应异常，请重试。');
          }
          const created = await transaction(pool, db => createFlowRecord(db, sessionKey, actor, {
            mode: 'account_api',
            stage: 'identity_verified',
            stepUpRecordId: verified.verificationRecordId,
            verifiedAt: Date.now(),
          }));
          return { status: 'identity_verified', flowId: created.flowId, expiresAt: created.expiresAt };
        } catch (error) {
          if (error instanceof ContactBindingError && error.extras?.tokenExpired) {
            const refreshed = await resolveLiveToken(actor, { forceRefresh: true });
            accessToken = refreshed.accessToken;
            if (accessToken) {
              const verified = await callLogto('POST', '/api/verifications/password', accessToken, { password: body.password }, {}, { step: 'password' });
              const created = await transaction(pool, db => createFlowRecord(db, sessionKey, actor, {
                mode: 'account_api',
                stage: 'identity_verified',
                stepUpRecordId: verified.verificationRecordId,
                verifiedAt: Date.now(),
              }));
              return { status: 'identity_verified', flowId: created.flowId, expiresAt: created.expiresAt };
            }
          } else {
            throw error;
          }
        }
      }

      if (typeof createAttempt !== 'function') {
        throw new ContactBindingError(401, 'session_relogin_required', '当前登录凭证已过期，请重新登录后再绑定邮箱或手机号。');
      }
      const user = await readCurrentUserRow(pool, actor.userId);
      const identifierType = user.email ? 'email' : user.phone ? 'phone' : username ? 'username' : '';
      const identifierValue = user.email || user.phone || username;
      if (!identifierType || !identifierValue) {
        throw new ContactBindingError(401, 'session_relogin_required', '当前会话缺少认证令牌，请重新登录后再绑定邮箱或手机号。');
      }
      const attempt = await createAttempt();
      let result;
      try {
        result = await authenticateWithLogto({
          issuer,
          authorization: attempt.authorization,
          callback,
          registering: false,
          identifierType,
          identifier: identifierValue,
          password: body.password,
        });
      } catch (error) {
        throw mapExperienceToContactError(error, { step: 'password' });
      }
      if (result.mfaRequired) {
        const factors = result.mfaRequired.factors.filter(factor => supportedMfaFactors.includes(factor));
        if (!factors.length) {
          throw new ContactBindingError(422, 'unsupported_mfa', '当前账号启用了暂不支持的两步验证方式，请重新登录后再试。');
        }
        const serializedJar = await result.mfaRequired.jar.serialize();
        const created = await transaction(pool, db => createFlowRecord(db, sessionKey, actor, {
          mode: 'oidc_reauth',
          stage: 'identity_mfa_required',
          factors,
          jar: serializedJar,
          attempt: {
            authorization: attempt.authorization.href,
            verifier: attempt.verifier,
            state: attempt.state,
            nonce: attempt.nonce,
          },
        }));
        return { status: 'mfa_required', flowId: created.flowId, factors };
      }
      await completeOidcReauth(actor, { target: result.target, attempt });
      const created = await transaction(pool, db => createFlowRecord(db, sessionKey, actor, {
        mode: 'account_api',
        stage: 'identity_verified',
        stepUpRecordId: null,
        oidcFreshVerified: true,
        verifiedAt: Date.now(),
      }));
      return { status: 'identity_verified', flowId: created.flowId, expiresAt: created.expiresAt };
    }

    if (method === 'code') {
      if (!onlyFields(body, ['method', 'flowId', 'code']) || !validSecret(body.flowId)
          || typeof body.code !== 'string' || !body.code.trim()) {
        throw new ContactBindingError(400, 'invalid_request', '请输入收到的 6 位验证码。');
      }
      const record = await readFlowRecord(pool, sessionKey, actor, body.flowId);
      const { flow } = record;
      if (flow.stage !== 'identity_code_sent') {
        throw new ContactBindingError(409, 'flow_expired', '验证流程状态已变更，请重新获取验证码。');
      }
      if (flow.mode === 'account_api') {
        let { accessToken } = await resolveLiveToken(actor);
        if (!accessToken) {
          throw new ContactBindingError(401, 'identity_verification_expired', '认证令牌已过期，请重新发送验证码验证身份。');
        }
        let verified;
        try {
          verified = await callLogto('POST', '/api/verifications/verification-code/verify', accessToken, {
            identifier: { type: flow.channel, value: flow.targetValue },
            verificationId: flow.identityVerificationId,
            code: body.code.trim(),
          }, {}, { step: 'code' });
        } catch (error) {
          if (error instanceof ContactBindingError && error.extras?.tokenExpired) {
            const refreshed = await resolveLiveToken(actor, { forceRefresh: true });
            accessToken = refreshed.accessToken;
            if (!accessToken) throw error;
            verified = await callLogto('POST', '/api/verifications/verification-code/verify', accessToken, {
              identifier: { type: flow.channel, value: flow.targetValue },
              verificationId: flow.identityVerificationId,
              code: body.code.trim(),
            }, {}, { step: 'code' });
          } else {
            throw error;
          }
        }
        if (!verified?.verificationRecordId) {
          throw new ContactBindingError(502, 'upstream_unavailable', '身份验证响应异常，请重试。');
        }
        await updateFlowRecord(pool, sessionKey, actor, body.flowId, {
          mode: 'account_api',
          stage: 'identity_verified',
          stepUpRecordId: verified.verificationRecordId,
          verifiedAt: Date.now(),
        });
        return { status: 'identity_verified', flowId: body.flowId, expiresAt: record.expiresAt };
      }

      const jar = await CookieJar.deserialize(flow.jar);
      const attempt = {
        authorization: new URL(flow.attempt.authorization),
        verifier: flow.attempt.verifier,
        state: flow.attempt.state,
        nonce: flow.attempt.nonce,
      };
      let result;
      try {
        result = await completeVerificationCodeFlow({
          issuer,
          authorization: attempt.authorization,
          callback,
          jar,
          interactionEvent: 'SignIn',
          identifierType: flow.channel,
          identifierValue: flow.targetValue,
          verificationId: flow.oidcVerificationId,
          code: body.code.trim(),
        });
      } catch (error) {
        throw mapExperienceToContactError(error, { step: 'code' });
      }
      if (result.mfaRequired) {
        const factors = result.mfaRequired.factors.filter(factor => supportedMfaFactors.includes(factor));
        if (!factors.length) {
          throw new ContactBindingError(422, 'unsupported_mfa', '当前账号启用了暂不支持的两步验证方式，请重新登录后再试。');
        }
        await updateFlowRecord(pool, sessionKey, actor, body.flowId, {
          mode: 'oidc_reauth',
          stage: 'identity_mfa_required',
          factors,
          jar: await result.mfaRequired.jar.serialize(),
          attempt: flow.attempt,
        });
        return { status: 'mfa_required', flowId: body.flowId, factors };
      }
      await completeOidcReauth(actor, { target: result.target, attempt });
      await updateFlowRecord(pool, sessionKey, actor, body.flowId, {
        mode: 'account_api',
        stage: 'identity_verified',
        stepUpRecordId: null,
        oidcFreshVerified: true,
        verifiedAt: Date.now(),
      });
      return { status: 'identity_verified', flowId: body.flowId, expiresAt: record.expiresAt };
    }

    if (method === 'mfa') {
      if (!onlyFields(body, ['method', 'flowId', 'factor', 'code']) || !validSecret(body.flowId)
          || !supportedMfaFactors.includes(body.factor) || typeof body.code !== 'string' || !body.code.trim()) {
        throw new ContactBindingError(400, 'invalid_request', '请选择两步验证方式并输入动态验证码。');
      }
      const record = await readFlowRecord(pool, sessionKey, actor, body.flowId);
      const { flow } = record;
      if (flow.stage !== 'identity_mfa_required' || !Array.isArray(flow.factors) || !flow.factors.includes(body.factor)) {
        throw new ContactBindingError(409, 'flow_expired', '两步验证流程已失效，请重新开始。');
      }
      const jar = await CookieJar.deserialize(flow.jar);
      const attempt = {
        authorization: new URL(flow.attempt.authorization),
        verifier: flow.attempt.verifier,
        state: flow.attempt.state,
        nonce: flow.attempt.nonce,
      };
      let result;
      try {
        result = await verifyMfaWithLogto({
          issuer,
          authorization: attempt.authorization,
          callback,
          jar,
          factor: body.factor,
          code: body.code.trim(),
        });
      } catch (error) {
        throw mapExperienceToContactError(error, { step: 'mfa', mfa: true });
      }
      await completeOidcReauth(actor, { target: result.target, attempt });
      await updateFlowRecord(pool, sessionKey, actor, body.flowId, {
        mode: 'account_api',
        stage: 'identity_verified',
        stepUpRecordId: null,
        oidcFreshVerified: true,
        verifiedAt: Date.now(),
      });
      return { status: 'identity_verified', flowId: body.flowId, expiresAt: record.expiresAt };
    }

    throw new ContactBindingError(400, 'invalid_request', '不支持的身份验证方式。');
  }

  async function sendTargetBindCode(actor, body) {
    if (!onlyFields(body, ['flowId', 'identifierType', 'identifier']) || !validSecret(body.flowId)
        || !['email', 'phone'].includes(body.identifierType) || typeof body.identifier !== 'string') {
      throw new ContactBindingError(400, 'invalid_request', '请填写有效的邮箱或手机号。');
    }
    const normalized = normalizeIdentifier(body.identifierType, body.identifier, region);
    if (!normalized.ok) {
      throw new ContactBindingError(422, 'invalid_identifier', normalized.message);
    }

    const record = await readFlowRecord(pool, sessionKey, actor, body.flowId);
    const { flow } = record;
    if (!['identity_verified', 'target_code_sent'].includes(flow.stage)) {
      throw new ContactBindingError(409, 'identity_verification_required', '请先完成当前账号身份验证。');
    }
    if (flow.stage === 'target_code_sent' && flow.sentAt) {
      const sameTarget = flow.targetType === body.identifierType && flow.targetValue === normalized.value;
      const cooldown = sameTarget ? codeResendCooldownMs : Math.min(codeResendCooldownMs, 10_000);
      const elapsed = Date.now() - flow.sentAt;
      if (elapsed < cooldown) {
        const retryAfter = Math.max(1, Math.ceil((cooldown - elapsed) / 1000));
        throw new ContactBindingError(429, 'rate_limited', '验证码刚刚已发送，请稍候再重新获取。', { retry_after: retryAfter });
      }
    }

    const user = await readCurrentUserRow(pool, actor.userId);
    if (body.identifierType === 'email' && user.email && user.email.toLowerCase() === normalized.value.toLowerCase()) {
      throw new ContactBindingError(409, 'identifier_unchanged', '输入的邮箱与当前账号已绑定邮箱相同。');
    }
    if (body.identifierType === 'phone' && user.phone && user.phone === normalized.value) {
      throw new ContactBindingError(409, 'identifier_unchanged', '输入的手机号与当前账号已绑定手机号相同。');
    }
    await ensureIdentifierAvailable(pool, actor.userId, body.identifierType, normalized.value);

    let { accessToken } = await resolveLiveToken(actor);
    if (!accessToken) {
      throw new ContactBindingError(401, 'identity_verification_expired', '登录认证令牌已过期，请重新验证当前账号身份。');
    }

    let sent;
    try {
      sent = await callLogto('POST', '/api/verifications/verification-code', accessToken, {
        identifier: { type: body.identifierType, value: normalized.value },
      }, {}, { targetType: body.identifierType, step: 'send_target' });
    } catch (error) {
      if (error instanceof ContactBindingError && error.extras?.tokenExpired) {
        const refreshed = await resolveLiveToken(actor, { forceRefresh: true });
        accessToken = refreshed.accessToken;
        if (!accessToken) throw new ContactBindingError(401, 'identity_verification_expired', '登录认证令牌已过期，请重新验证当前账号身份。');
        sent = await callLogto('POST', '/api/verifications/verification-code', accessToken, {
          identifier: { type: body.identifierType, value: normalized.value },
        }, {}, { targetType: body.identifierType, step: 'send_target' });
      } else {
        throw error;
      }
    }
    if (!sent?.verificationRecordId) {
      throw new ContactBindingError(502, 'upstream_unavailable', '验证码发送服务响应异常，请稍后重试。');
    }

    await updateFlowRecord(pool, sessionKey, actor, body.flowId, {
      ...flow,
      stage: 'target_code_sent',
      targetType: body.identifierType,
      targetValue: normalized.value,
      targetVerificationId: sent.verificationRecordId,
      sentAt: Date.now(),
    });

    return {
      status: 'verification_required',
      flowId: body.flowId,
      identifierType: body.identifierType,
      identifier: body.identifierType === 'phone' ? maskPhoneDisplay(normalized.value) : normalized.value,
      resendAfter: resendSeconds,
    };
  }

  async function confirmTargetBind(actor, body, { isDevice = false, grant = null } = {}) {
    if (!onlyFields(body, ['flowId', 'code']) || !validSecret(body.flowId)
        || typeof body.code !== 'string' || !body.code.trim()) {
      throw new ContactBindingError(400, 'invalid_request', '请输入收到的 6 位验证码。');
    }

    const record = await readFlowRecord(pool, sessionKey, actor, body.flowId);
    const { flow } = record;
    if (flow.stage !== 'target_code_sent' || !['email', 'phone'].includes(flow.targetType) || !flow.targetValue || !flow.targetVerificationId) {
      throw new ContactBindingError(409, 'flow_expired', '请先向待绑定的邮箱或手机号发送验证码。');
    }

    await ensureIdentifierAvailable(pool, actor.userId, flow.targetType, flow.targetValue);

    let { accessToken } = await resolveLiveToken(actor);
    if (!accessToken) {
      throw new ContactBindingError(401, 'identity_verification_expired', '登录认证令牌已过期，请重新验证当前账号身份。');
    }

    const verifyPayload = {
      identifier: { type: flow.targetType, value: flow.targetValue },
      verificationId: flow.targetVerificationId,
      code: body.code.trim(),
    };
    let verifiedTarget;
    try {
      verifiedTarget = await callLogto('POST', '/api/verifications/verification-code/verify', accessToken, verifyPayload, {}, {
        targetType: flow.targetType,
        step: 'verify_target',
      });
    } catch (error) {
      if (error instanceof ContactBindingError && error.extras?.tokenExpired) {
        const refreshed = await resolveLiveToken(actor, { forceRefresh: true });
        accessToken = refreshed.accessToken;
        if (!accessToken) throw new ContactBindingError(401, 'identity_verification_expired', '登录认证令牌已过期，请重新验证当前账号身份。');
        verifiedTarget = await callLogto('POST', '/api/verifications/verification-code/verify', accessToken, verifyPayload, {}, {
          targetType: flow.targetType,
          step: 'verify_target',
        });
      } else {
        throw error;
      }
    }
    const newRecordId = verifiedTarget?.verificationRecordId;
    if (!newRecordId) {
      throw new ContactBindingError(502, 'upstream_unavailable', '验证码校验响应异常，请重试。');
    }

    const accountPath = flow.targetType === 'email' ? '/api/my-account/primary-email' : '/api/my-account/primary-phone';
    const accountPayload = flow.targetType === 'email'
      ? { email: flow.targetValue, newIdentifierVerificationRecordId: newRecordId }
      : { phone: flow.targetValue, newIdentifierVerificationRecordId: newRecordId };
    const stepUpHeaders = flow.stepUpRecordId ? { 'logto-verification-id': flow.stepUpRecordId } : {};

    try {
      await callLogto('POST', accountPath, accessToken, accountPayload, stepUpHeaders, {
        targetType: flow.targetType,
        step: 'bind_commit',
      });
    } catch (error) {
      if (error instanceof ContactBindingError && error.extras?.tokenExpired) {
        const refreshed = await resolveLiveToken(actor, { forceRefresh: true });
        accessToken = refreshed.accessToken;
        if (!accessToken) {
          throw new ContactBindingError(401, 'identity_verification_expired', '登录认证令牌已过期，请重新验证当前账号身份。');
        }
        try {
          await callLogto('POST', accountPath, accessToken, accountPayload, stepUpHeaders, {
            targetType: flow.targetType,
            step: 'bind_commit',
          });
        } catch (retryError) {
          if (retryError instanceof ContactBindingError && retryError.error === 'identifier_already_in_use') {
            await updateFlowRecord(pool, sessionKey, actor, body.flowId, {
              mode: 'account_api',
              stage: 'identity_verified',
              stepUpRecordId: flow.stepUpRecordId ?? null,
              oidcFreshVerified: Boolean(flow.oidcFreshVerified),
              verifiedAt: flow.verifiedAt ?? Date.now(),
            }).catch(() => {});
          }
          throw retryError;
        }
      } else {
        if (error instanceof ContactBindingError && error.error === 'identifier_already_in_use') {
          await updateFlowRecord(pool, sessionKey, actor, body.flowId, {
            mode: 'account_api',
            stage: 'identity_verified',
            stepUpRecordId: flow.stepUpRecordId ?? null,
            oidcFreshVerified: Boolean(flow.oidcFreshVerified),
            verifiedAt: flow.verifiedAt ?? Date.now(),
          }).catch(() => {});
        }
        throw error;
      }
    }

    await transaction(pool, async db => {
      if (isDevice && grant) {
        await requireDeviceProfileWrite(db, grant);
      }
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`contact:${flow.targetType}:${flow.targetValue.toLowerCase()}`]);
      const locked = await readFlowRecord(db, sessionKey, actor, body.flowId, { lock: true });
      if (locked.flow.stage !== 'target_code_sent' || locked.flow.targetValue !== flow.targetValue) {
        throw new ContactBindingError(409, 'flow_expired', '绑定请求已处理或已失效。');
      }
      await ensureIdentifierAvailable(db, actor.userId, flow.targetType, flow.targetValue);
      await db.query('UPDATE account_contact_verifications SET consumed_at = statement_timestamp() WHERE id = $1', [locked.id]);
      if (flow.targetType === 'email') {
        await db.query(
          'UPDATE users SET email = $2, profile_version = profile_version + 1, profile_updated_at = statement_timestamp() WHERE id = $1',
          [actor.userId, flow.targetValue],
        );
      } else {
        await db.query(
          'UPDATE users SET phone = $2, profile_version = profile_version + 1, profile_updated_at = statement_timestamp() WHERE id = $1',
          [actor.userId, flow.targetValue],
        );
      }
    });

    const profile = await serializeUserProfile(pool, actor.userId);
    return isDevice ? { ...profile, canEditProfile: true } : profile;
  }

  function sendContactResponse(reply, operation) {
    return operation().catch(error => {
      if (error instanceof BillingError) return sendBillingError(reply, error);
      if (error instanceof ContactBindingError) {
        if (error.extras?.retry_after !== undefined) {
          reply.header('retry-after', String(error.extras.retry_after));
        }
        const { tokenExpired: _ignored, ...publicExtras } = error.extras ?? {};
        return reply.code(error.status).send({ error: error.error, message: error.message, ...publicExtras });
      }
      return reply.code(500).send({ error: 'internal_error', message: '操作未完成，请稍后重试。' });
    });
  }

  function portalActor(request) {
    return {
      userId: request.auth.userId,
      sessionId: request.auth.id,
      issuer: request.auth.issuer,
      subject: request.auth.subject,
      encryptedOidcTokens: request.auth.encryptedOidcTokens ?? null,
    };
  }

  async function deviceWriteActor(request) {
    const grant = request.deviceGrant;
    await transaction(pool, db => requireDeviceProfileWrite(db, grant));
    return {
      grant,
      actor: {
        userId: grant.userId,
        sessionId: grant.sessionId,
        issuer: grant.issuer,
        subject: grant.subject,
        encryptedOidcTokens: grant.encryptedOidcTokens ?? null,
      },
    };
  }

  if (auth && write) {
    app.get('/api/me/contact/options', auth, (_request, reply) => sendContactResponse(reply, async () => (
      readContactOptions(portalActor(_request), { canEditProfile: true })
    )));
    app.post('/api/me/contact/verify-identity/send-code', { ...write, bodyLimit: 4096 }, (request, reply) => sendContactResponse(reply, () => (
      sendIdentityVerificationCode(portalActor(request), request.body)
    )));
    app.post('/api/me/contact/verify-identity', { ...write, bodyLimit: 4096 }, (request, reply) => sendContactResponse(reply, () => (
      verifyCurrentIdentity(portalActor(request), request.body)
    )));
    app.post('/api/me/contact/bind/send-code', { ...write, bodyLimit: 4096 }, (request, reply) => sendContactResponse(reply, () => (
      sendTargetBindCode(portalActor(request), request.body)
    )));
    app.post('/api/me/contact/bind/confirm', { ...write, bodyLimit: 4096 }, (request, reply) => sendContactResponse(reply, () => (
      confirmTargetBind(portalActor(request), request.body)
    )));
  }

  if (deviceAuth) {
    app.get('/api/device/profile/contact/options', deviceAuth, (request, reply) => sendContactResponse(reply, async () => {
      const grant = request.deviceGrant;
      const canEdit = grant.profileSharing && grant.appAuthorized
        ? await hasProfileSharingGrant(pool, grant.userId, grant.appId)
        : false;
      return readContactOptions({
        userId: grant.userId,
        sessionId: grant.sessionId,
        issuer: grant.issuer,
        subject: grant.subject,
        encryptedOidcTokens: grant.encryptedOidcTokens ?? null,
      }, { canEditProfile: Boolean(canEdit) });
    }));
    app.post('/api/device/profile/contact/verify-identity/send-code', { ...deviceAuth, bodyLimit: 4096 }, (request, reply) => sendContactResponse(reply, async () => {
      const { actor } = await deviceWriteActor(request);
      return sendIdentityVerificationCode(actor, request.body);
    }));
    app.post('/api/device/profile/contact/verify-identity', { ...deviceAuth, bodyLimit: 4096 }, (request, reply) => sendContactResponse(reply, async () => {
      const { actor } = await deviceWriteActor(request);
      return verifyCurrentIdentity(actor, request.body);
    }));
    app.post('/api/device/profile/contact/bind/send-code', { ...deviceAuth, bodyLimit: 4096 }, (request, reply) => sendContactResponse(reply, async () => {
      const { actor } = await deviceWriteActor(request);
      return sendTargetBindCode(actor, request.body);
    }));
    app.post('/api/device/profile/contact/bind/confirm', { ...deviceAuth, bodyLimit: 4096 }, (request, reply) => sendContactResponse(reply, async () => {
      const { actor, grant } = await deviceWriteActor(request);
      return confirmTargetBind(actor, request.body, { isDevice: true, grant });
    }));
  }
}
