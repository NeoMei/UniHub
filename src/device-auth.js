import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { BillingError } from './billing/errors.js';
import { accountContext } from './accounts.js';
import { isUuid, transaction } from './database.js';
import { renderDeviceResult, renderDeviceVerification } from './portal.js';
import { productProviderForApp } from './product-provider.js';

const verifyPrefix = '/device/verify/';
const challengeSeconds = 600;
const interval = 5;
const userCodeAlphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const hash = value => createHash('sha256').update(value).digest();
const secret = () => randomBytes(32).toString('base64url');
const validSecret = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);

export function deviceVerificationReturnTo(value) {
  if (typeof value !== 'string' || !value.startsWith(verifyPrefix)) return null;
  return isUuid(value.slice(verifyPrefix.length)) ? value : null;
}

// Only selects the terminal error page when the sealed OIDC attempt is gone.
export function deviceCallbackState(sessionKey, appId, nonce) {
  const tag = createHmac('sha256', sessionKey).update('device-callback:' + appId + ':' + nonce).digest('base64url');
  return nonce + '.' + tag;
}

export function isDeviceCallbackState(sessionKey, appId, state) {
  const parts = /^([A-Za-z0-9_-]{43})\.[A-Za-z0-9_-]{43}$/.exec(state);
  return Boolean(parts && timingSafeEqual(Buffer.from(state), Buffer.from(deviceCallbackState(sessionKey, appId, parts[1]))));
}

function formatUserCode(code) {
  return code.slice(0, 4) + '-' + code.slice(4);
}

async function startDevice(pool, deviceAppId, sourceHash, intent, origin) {
  return transaction(pool, async db => {
    // Serialize admission so parallel starts across workers cannot exceed either limit.
    await db.query('SELECT pg_advisory_xact_lock(46028, 9)');
    await db.query('DELETE FROM device_authorizations WHERE expires_at <= statement_timestamp()');
    const { rows: [limits] } = await db.query(`
      SELECT (SELECT count(*) FROM device_authorizations
         WHERE state IN ('pending', 'approved') AND expires_at > statement_timestamp()) >= 10000 OR
        (SELECT count(*) FROM device_authorizations
         WHERE source_hash = $1 AND created_at > statement_timestamp() - interval '1 minute') >= 30 AS full`,
    [sourceHash]);
    if (limits.full) return { error: 'slow_down' };
    const id = randomUUID();
    const deviceCode = secret();
    const code = Array.from(randomBytes(8), byte => userCodeAlphabet[byte % 32]).join('');
    const { rowCount } = await db.query(`
      INSERT INTO device_authorizations (id, app_id, intent, device_code_hash, user_code_hash, source_hash, expires_at)
      SELECT $1, id, $3, $4, $5, $6, statement_timestamp() + $7 * interval '1 second'
      FROM apps WHERE id = $2 AND enabled FOR SHARE`,
    [id, deviceAppId, intent, hash(deviceCode), hash(id + code), sourceHash, challengeSeconds]);
    if (!rowCount) return { error: 'invalid_app' };
    return { verificationUrl: new URL(verifyPrefix + id, origin).href, userCode: formatUserCode(code),
      deviceCode, interval, expiresIn: challengeSeconds };
  });
}

export async function readDeviceChallenge(db, deviceAppId, id, lock = false) {
  if (!isUuid(id)) return null;
  const { rows: [challenge] } = await db.query(`
    SELECT d.id, d.intent, d.user_code_hash, a.name AS "appName",
      (d.state = 'pending' AND d.expires_at > statement_timestamp()) AS pending
    FROM device_authorizations d JOIN apps a ON a.id = d.app_id
    WHERE d.id = $1 AND a.id = $2 AND a.enabled
    ${lock ? 'FOR UPDATE OF d FOR SHARE OF a' : ''}`, [id, deviceAppId]);
  return challenge;
}

const unavailable = '此设备请求已结束。请回到犇马重新发起登录。';

export function unavailableDevicePage(challenge) {
  return challenge ? renderDeviceResult(unavailable) : renderDeviceResult('设备请求无效或已过期，请从应用重新开始。', null);
}

const payerMembership = `((p.kind = 'personal' AND p.owner_id = i.user_id) OR
  (p.kind = 'enterprise' AND EXISTS (
    SELECT 1 FROM enterprise_members m WHERE m.account_id = p.id AND m.user_id = i.user_id)))`;

async function confirmDevice(db, request, sessionKey) {
  const challenge = await readDeviceChallenge(db, request.server.deviceAppId, request.params.id, true);
  if (!challenge?.pending) return { status: 410, html: unavailableDevicePage(challenge) };
  const { decision, userCode, accountId, payerConfirmation, shareProfile } = request.body ?? {};
  if (!['review', 'approve', 'deny'].includes(decision)) {
    return { status: 400, html: renderDeviceResult('请选择设备授权操作。') };
  }
  const session = request.auth;
  const context = await accountContext(db, session);
  const selectedAccount = context.accounts.find(option => option.id === accountId);
  const page = options => renderDeviceVerification({ challenge, ...context, selectedAccountId: selectedAccount?.id, shareProfile: shareProfile === undefined || shareProfile === 'true', ...options });
  const code = typeof userCode === 'string' ? userCode.trim().toUpperCase().replace('-', '') : '';
  if (code.length !== 8 || !timingSafeEqual(hash(challenge.id + code), challenge.user_code_hash)) {
    const { rows: [attempt] } = await db.query(`
      UPDATE device_authorizations SET failed_attempts = failed_attempts + 1,
        state = CASE WHEN failed_attempts + 1 >= 5 THEN 'denied' ELSE state END
      WHERE id = $1 RETURNING state`, [challenge.id]);
    return attempt.state === 'denied'
      ? { status: 429, html: renderDeviceResult(unavailable) }
      : { status: 422, html: page({ message: '设备码不匹配，请核对犇马显示的 8 位设备码。' }) };
  }
  if (decision === 'deny') {
    await db.query("UPDATE device_authorizations SET state = 'denied' WHERE id = $1", [challenge.id]);
    return { status: 200, html: renderDeviceResult('已拒绝此设备的授权请求。') };
  }
  const account = decision === 'review' && (accountId === undefined || accountId === '') && context.accounts.length === 1
    ? context.accounts[0] : selectedAccount;
  if (!account) return { status: 403, html: page({ message: '请选择你有权使用的付款账户。' }) };

  // Bind the visible choice and the portal payer at review time to this session and challenge.
  const proof = createHmac('sha256', sessionKey).update(JSON.stringify([
    'device-payer', challenge.id, challenge.appName, session.id, session.activeAccountId, account.id, account.name,
  ])).digest('base64url');
  if (decision === 'review') {
    return { status: 200, html: page({ userCode: formatUserCode(code), account, payerConfirmation: proof }) };
  }
  if (!validSecret(payerConfirmation) || !timingSafeEqual(Buffer.from(proof), Buffer.from(payerConfirmation))) {
    return { status: 409, html: page({ message: '请重新核对设备码和付款账户后再授权。' }) };
  }
  // Membership writers lock the account first. Re-read eligibility after acquiring that lock.
  await db.query('SELECT id FROM accounts WHERE id = $1 FOR SHARE', [account.id]);
  const { rowCount } = await db.query(`
    UPDATE device_authorizations SET state = 'approved', session_id = $2, user_id = $3, account_id = $4, profile_sharing = $7
    WHERE id = $1 AND expires_at > statement_timestamp() AND EXISTS (
      SELECT 1 FROM portal_sessions s JOIN oidc_identities i USING (issuer, subject)
      JOIN accounts p ON p.id = $4 AND ${payerMembership}
      WHERE s.id = $2 AND i.user_id = $3 AND s.active_account_id = $5 AND p.name = $6 AND s.revoked_at IS NULL
        AND s.expires_at > statement_timestamp() FOR SHARE OF s
    )`, [challenge.id, session.id, session.userId, account.id, session.activeAccountId, account.name, shareProfile === 'true']);
  if (!rowCount) return { status: 409, html: renderDeviceResult('请求或账户已变更，请重新打开设备验证页。') };
  await db.query(`
    INSERT INTO user_app_authorizations (user_id, app_id) VALUES ($1, $2)
    ON CONFLICT (user_id, app_id) DO UPDATE SET last_authorized_at = statement_timestamp(), revoked_at = NULL`,
  [session.userId, request.server.deviceAppId]);
  if (shareProfile === 'true') {
    await db.query('INSERT INTO device_profile_grants (user_id, app_id) VALUES ($1, $2) ON CONFLICT (user_id, app_id) DO UPDATE SET authorized_at = statement_timestamp()', [session.userId, request.server.deviceAppId]);
  }
  return { status: 200, html: renderDeviceResult('已授权。请回到犇马继续。') };
}

// Both token exchange and bearer use check the original session, user, payer and app authorization.
export const liveGrantFrom = `
  FROM device_authorizations d
  JOIN apps a ON a.id = d.app_id AND a.enabled
  JOIN portal_sessions s ON s.id = d.session_id AND s.revoked_at IS NULL AND s.expires_at > statement_timestamp()
  JOIN oidc_identities i ON i.issuer = s.issuer AND i.subject = s.subject AND i.user_id = d.user_id
  JOIN users u ON u.id = d.user_id
  JOIN user_app_authorizations ua ON ua.app_id = d.app_id AND ua.user_id = d.user_id AND ua.revoked_at IS NULL
  JOIN accounts p ON p.id = d.account_id AND ${payerMembership}
  LEFT JOIN enterprise_members em ON em.account_id = p.id AND em.user_id = i.user_id`;

async function exchangeDevice(pool, deviceAppId, deviceCode) {
  return transaction(pool, async db => {
    const { rows: [row] } = await db.query(`
      SELECT d.id, d.state, d.next_poll_at > statement_timestamp() AS early, a.enabled,
        d.expires_at <= statement_timestamp() AS expired
      FROM device_authorizations d JOIN apps a ON a.id = d.app_id
      WHERE d.app_id = $1 AND d.device_code_hash = $2 FOR UPDATE OF d`, [deviceAppId, hash(deviceCode)]);
    if (!row || row.expired || row.state === 'issued') return { error: 'expired_token' };
    if (!row.enabled || row.state === 'denied') return { error: 'access_denied' };
    if (row.early) return { error: 'slow_down' };
    if (row.state === 'pending') {
      await db.query(`UPDATE device_authorizations SET next_poll_at = statement_timestamp() + $2 * interval '1 second'
        WHERE id = $1`, [row.id, interval]);
      return { error: 'authorization_pending' };
    }
    const accessToken = secret();
    const { rows: [grant] } = await db.query(`
      UPDATE device_authorizations target SET state = 'issued', access_token_hash = $2,
        expires_at = LEAST(s.expires_at, statement_timestamp() + interval '8 hours')
      ${liveGrantFrom}
      WHERE target.id = d.id AND d.id = $1 AND d.state = 'approved' AND d.expires_at > statement_timestamp()
      RETURNING target.expires_at AS "expiresAt"`, [row.id, hash(accessToken)]);
    return grant ? { accessToken, expiresAt: grant.expiresAt.toISOString() } : { error: 'access_denied' };
  });
}

async function exchangeDeviceForApp(pool, sessionKey, grant, targetAppId) {
  return transaction(pool, async db => {
    await db.query('SELECT pg_advisory_xact_lock(46028, 9)');
    await db.query('DELETE FROM device_authorizations WHERE expires_at <= statement_timestamp()');
    const sourceHash = createHmac('sha256', sessionKey)
      .update(`device-exchange:${grant.grantId}:${targetAppId}`)
      .digest();
    const { rows: [limits] } = await db.query(`
      SELECT (SELECT count(*) FROM device_authorizations
        WHERE source_hash = $1 AND created_at > statement_timestamp() - interval '1 minute') >= 30 AS full`,
    [sourceHash]);
    if (limits?.full) return { error: 'slow_down' };

    // Membership writers lock the account first. Re-read source grant eligibility after acquiring that lock.
    await db.query('SELECT id FROM accounts WHERE id = $1 FOR SHARE', [grant.accountId]);
    const { rows: [live] } = await db.query(`
      SELECT d.id, s.id AS "sessionId", i.user_id AS "userId",
        LEAST(s.expires_at, d.expires_at, statement_timestamp() + interval '8 hours') AS "expiresAt",
        COALESCE(d.profile_sharing, false) AS "profileSharing"
      ${liveGrantFrom}
      WHERE d.id = $1 AND d.state = 'issued' AND d.expires_at > statement_timestamp()
      FOR SHARE OF d, s, p`,
    [grant.grantId]);
    if (!live || live.userId !== grant.userId) return { error: 'invalid_token' };

    const { rows: [targetApp] } = await db.query(
      'SELECT id, name FROM apps WHERE id = $1 AND enabled FOR SHARE',
      [targetAppId],
    );
    if (!targetApp) return { error: 'invalid_app' };

    await db.query(`
      INSERT INTO user_app_authorizations (user_id, app_id) VALUES ($1, $2)
      ON CONFLICT (user_id, app_id) DO UPDATE SET last_authorized_at = statement_timestamp(), revoked_at = NULL`,
    [live.userId, targetAppId]);
    if (live.profileSharing) {
      await db.query(`
        INSERT INTO device_profile_grants (user_id, app_id) VALUES ($1, $2)
        ON CONFLICT (user_id, app_id) DO UPDATE SET authorized_at = statement_timestamp()`,
      [live.userId, targetAppId]);
    }

    const accessToken = secret();
    const { rows: [issued] } = await db.query(`
      INSERT INTO device_authorizations
        (id, app_id, intent, device_code_hash, user_code_hash, source_hash, state, session_id, user_id, account_id,
          access_token_hash, profile_sharing, expires_at)
      VALUES ($1, $2, 'login', $3, $4, $5, 'issued', $6, $7, $8, $9, $10, $11)
      RETURNING expires_at AS "expiresAt"`,
    [
      randomUUID(), targetAppId, randomBytes(32), randomBytes(32), sourceHash,
      live.sessionId, live.userId, grant.accountId, hash(accessToken), live.profileSharing, live.expiresAt,
    ]);
    return {
      status: 'issued',
      appId: targetAppId,
      provider: productProviderForApp({ id: targetApp.id, name: targetApp.name }),
      accessToken,
      expiresAt: issued.expiresAt.toISOString(),
      exchanged: true,
    };
  });
}

function bearerToken(request) {
  return /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(request.headers.authorization ?? '')?.[1];
}

async function lockDeviceGrant(db, grantId) {
  const { rowCount } = await db.query(`
    SELECT 1 ${liveGrantFrom}
    WHERE d.id = $1 AND d.state = 'issued' AND d.expires_at > statement_timestamp()
    FOR SHARE OF d, s, a`, [grantId]);
  if (!rowCount) throw new BillingError('invalid_token', 401);
}

export function requireDeviceGrant(pool) {
  return async function deviceGrantPreHandler(request, reply) {
    const token = bearerToken(request);
    if (token) {
      const allowedAppIds = request.server.nativeAppIds
        ? [...request.server.nativeAppIds]
        : [request.server.deviceAppId];
      const { rows: [grant] } = await pool.query(`
        SELECT d.id AS "grantId", d.app_id AS "appId", a.name AS "appName", d.account_id AS "accountId",
          p.kind AS "accountKind", COALESCE(p.name, '') AS "accountName", em.role AS "memberRole",
          d.user_id AS "userId",
          s.id AS "sessionId", s.issuer, s.subject, s.encrypted_oidc_tokens AS "encryptedOidcTokens",
          COALESCE(u.name, '') AS name, COALESCE(u.email, '') AS email, COALESCE(u.phone, '') AS phone, LEAST(s.expires_at, d.expires_at) AS "expiresAt",
          COALESCE(em.access_tier, 'paid') AS "accessTier",
          COALESCE(d.profile_sharing, false) AS "profileSharing", ua.revoked_at IS NULL AS "appAuthorized"
        ${liveGrantFrom}
        WHERE d.access_token_hash = $1 AND d.app_id = ANY($2::uuid[]) AND d.state = 'issued' AND d.expires_at > statement_timestamp()`,
      [hash(token), allowedAppIds]);
      if (grant) {
        request.deviceGrant = { ...grant, provider: productProviderForApp({ id: grant.appId, name: grant.appName }),
          expiresAt: grant.expiresAt.toISOString(),
          lockForWrite: db => lockDeviceGrant(db, grant.grantId), appAuthorized: grant.appAuthorized };
        return;
      }
    }
    return reply.header('www-authenticate', 'Bearer').code(401).send({ error: 'invalid_token' });
  };
}

export function registerDeviceAuth(app, pool, { deviceAppId, nativeAppIds, origin, sessionKey, readUserSession, write }) {
  const allowedNativeAppIds = new Set([
    deviceAppId.toLowerCase(),
    ...(nativeAppIds ? [...nativeAppIds].map((id) => String(id).toLowerCase()) : []),
  ]);
  app.decorate('deviceAppId', deviceAppId);
  app.decorate('nativeAppIds', allowedNativeAppIds);
  app.decorateRequest('deviceGrant', null);
  app.post('/api/device/start', async (request, reply) => {
    const { appId, intent } = request.body ?? {};
    if (!isUuid(appId) || appId.toLowerCase() !== deviceAppId) return reply.code(400).send({ error: 'invalid_app' });
    if (!['login', 'register'].includes(intent)) return reply.code(400).send({ error: 'invalid_request' });
    // Behind a reverse proxy, its connections share a quota. Forwarded headers do not identify a peer.
    const peer = request.raw.socket.remoteAddress ?? 'unknown';
    const sourceHash = createHmac('sha256', sessionKey).update('device-start:' + peer).digest();
    const result = await startDevice(pool, deviceAppId, sourceHash, intent, origin);
    if (result.error === 'slow_down') return reply.header('retry-after', '60').code(429).send(result);
    return result.error ? reply.code(400).send(result) : result;
  });

  app.get(verifyPrefix + ':id', async (request, reply) => {
    // Chromium sends an opaque Origin for form POSTs from a no-referrer page.
    // Keep the origin available for consent without disclosing the challenge path.
    reply.header('referrer-policy', 'strict-origin');
    const challenge = await readDeviceChallenge(pool, deviceAppId, request.params.id);
    if (!challenge?.pending) return reply.code(410).type('text/html').send(unavailableDevicePage(challenge));
    const session = await readUserSession(request);
    if (!session) {
      const params = new URLSearchParams({ return_to: verifyPrefix + challenge.id });
      if (typeof request.query?.ref === 'string' && /^[A-Za-z0-9]{6,16}$/.test(request.query.ref.trim())) {
        params.set('ref', request.query.ref.trim().toUpperCase());
      }
      return reply.redirect('/' + challenge.intent + '?' + params, 303);
    }
    const context = await accountContext(pool, session);
    return reply.type('text/html').send(renderDeviceVerification({ challenge, ...context }));
  });

  async function sessionError(request, reply, status) {
    const challenge = await readDeviceChallenge(pool, deviceAppId, request.params.id);
    const html = challenge?.pending
      ? renderDeviceResult(status === 401 ? '登录已过期。请回到犇马重新登录。' : '验证请求无效。请重新打开设备核对页。')
      : unavailableDevicePage(challenge);
    return reply.header('referrer-policy', 'strict-origin').code(status).type('text/html').send(html);
  }

  app.post(verifyPrefix + ':id', { ...write, config: { sessionError } }, async (request, reply) => {
    reply.header('referrer-policy', 'strict-origin');
    if (request.headers.origin && request.headers.origin !== origin.origin) {
      if (request.headers.accept?.includes('text/html')) return sessionError(request, reply, 403);
      return reply.code(403).send({ error: 'invalid_request' });
    }
    const { status, html } = await transaction(pool, db => confirmDevice(db, request, sessionKey));
    return reply.code(status).type('text/html').send(html);
  });

  app.post('/api/device/token', async (request, reply) => {
    const { appId, deviceCode } = request.body ?? {};
    if (!isUuid(appId) || appId.toLowerCase() !== deviceAppId || !validSecret(deviceCode)) return reply.code(400).send({ error: 'expired_token' });
    const result = await exchangeDevice(pool, deviceAppId, deviceCode);
    if (result.error === 'slow_down') return reply.header('retry-after', String(interval)).code(429).send(result);
    return result.error ? reply.code(400).send(result) : result;
  });

  const bearer = { preHandler: requireDeviceGrant(pool) };
  app.get('/api/device/session', bearer, async (request, reply) => {
    // A relying backend must be able to verify the audience before accepting a
    // device credential. Keep the original response for existing native clients.
    const expected = request.query.appId;
    if (expected !== undefined && (!isUuid(expected) || expected.toLowerCase() !== request.deviceGrant.appId
      || !request.deviceGrant.appAuthorized)) {
      return reply.code(403).send({ error: 'app_forbidden' });
    }
    const {
      userId: id, name, email, phone = '', accountId,
      accountKind = null, accountName = '', memberRole = null,
      accessTier, expiresAt, provider,
    } = request.deviceGrant;
    return {
      ...(expected === undefined ? {} : { appId: request.deviceGrant.appId }),
      user: { id, name, email, phone }, accountId, accountKind, accountName, memberRole, accessTier,
      usageMode: accessTier === 'free' ? 'included' : 'paid', provider, expiresAt,
    };
  });
  app.post('/api/device/exchange', { ...bearer, bodyLimit: 4096 }, async (request, reply) => {
    const body = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)
        || Object.keys(body).length !== 1 || typeof body.appId !== 'string') {
      return reply.code(400).send({ error: 'invalid_request' });
    }
    const targetAppId = isUuid(body.appId) ? body.appId.toLowerCase() : null;
    if (!targetAppId || !allowedNativeAppIds.has(targetAppId)) {
      return reply.code(400).send({ error: 'invalid_app' });
    }
    const currentAppId = String(request.deviceGrant.appId || '').toLowerCase();
    if (currentAppId === targetAppId) {
      return {
        status: 'issued',
        appId: targetAppId,
        provider: request.deviceGrant.provider,
        accessToken: bearerToken(request),
        expiresAt: request.deviceGrant.expiresAt,
        exchanged: false,
      };
    }
    const result = await exchangeDeviceForApp(pool, sessionKey, request.deviceGrant, targetAppId);
    if (result.error === 'slow_down') return reply.header('retry-after', '60').code(429).send(result);
    if (result.error === 'invalid_token') return reply.header('www-authenticate', 'Bearer').code(401).send(result);
    if (result.error) return reply.code(400).send(result);
    return result;
  });
  app.post('/api/device/logout', async (request, reply) => {
    const token = bearerToken(request);
    if (!token) return reply.header('www-authenticate', 'Bearer').code(401).send({ error: 'invalid_token' });
    await pool.query(`UPDATE device_authorizations SET state = 'denied', access_token_hash = NULL
      WHERE access_token_hash = $1 AND state = 'issued'`, [hash(token)]);
    return reply.code(204).send();
  });
}
