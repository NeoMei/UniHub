import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { isUuid, transaction } from './database.js';

const appFields = 'id, name, description, redirect_uris AS "redirectUris", enabled';
const appPath = '/api/admin/apps/:appId';
const appError = { error: 'invalid_app' };
const forbidden = { error: 'app_forbidden' };
const invalidLogin = { error: 'invalid_app_login' };
const invalidHandoff = { error: 'invalid_app_handoff' };
const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);
const handoffPages = new Map([
  ['checkout', '/console/store'],
  ['recharge', '/console/wallet'],
  ['issue_key', '/console/keys'],
  ['models', '/console/models'],
]);

function hash(value) {
  return createHash('sha256').update(value).digest();
}

function validRedirect(value) {
  if (typeof value !== 'string' || Buffer.byteLength(value) > 1024
    || /[\s\u0000-\u001f\u007f\\#]/u.test(value) || !/^https?:\/\//i.test(value)) return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || (url.protocol === 'http:' && loopback.has(url.hostname)))
      && !url.username && !url.password && !url.searchParams.has('code') && !url.searchParams.has('state');
  } catch {
    return false;
  }
}

function readSettings(body, enabled = body?.enabled) {
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  const description = body?.description === undefined ? '' : typeof body.description === 'string' ? body.description.trim() : null;
  const redirectUris = body?.redirectUris;
  if (!name || name.length > 160 || name.includes('\0')
    || description === null || description.length > 500 || description.includes('\0')
    || !Array.isArray(redirectUris) || redirectUris.length < 1
    || redirectUris.length > 20 || !redirectUris.every(validRedirect) || typeof enabled !== 'boolean') return null;
  return { name, description, redirectUris: [...new Set(redirectUris)], enabled };
}

async function readAppRedirect(pool, { app_id: appId, redirect_uri: redirectUri, state }) {
  if (!isUuid(appId) || !validRedirect(redirectUri) || typeof state !== 'string' || !state || Buffer.byteLength(state) > 256) return null;
  const { rows: [registered] } = await pool.query(
    'SELECT id, name FROM apps WHERE id = $1 AND enabled AND $2 = ANY(redirect_uris)', [appId, redirectUri],
  );
  return registered ? { appId, appName: registered.name, redirectUri, state } : null;
}

export async function readAppLogin(pool, query) {
  const registered = await readAppRedirect(pool, query);
  return registered ? { appId: registered.appId, redirectUri: registered.redirectUri, state: registered.state } : null;
}

function validProductContext(value) {
  return value === undefined || (typeof value === 'string' && value.length > 0
    && Buffer.byteLength(value) <= 160 && !/[\u0000-\u001f\u007f]/u.test(value));
}

export async function readAppHandoff(pool, query) {
  if (!handoffPages.has(query.action) || !validProductContext(query.sku_id) || !validProductContext(query.tier_id)) return null;
  const registered = await readAppRedirect(pool, query);
  return registered ? {
    ...registered,
    action: query.action,
    skuId: query.sku_id ?? '',
    tierId: query.tier_id ?? '',
  } : null;
}

function handoffQuery(handoff) {
  return new URLSearchParams({
    app_id: handoff.appId,
    redirect_uri: handoff.redirectUri,
    action: handoff.action,
    state: handoff.state,
    ...(handoff.skuId ? { sku_id: handoff.skuId } : {}),
    ...(handoff.tierId ? { tier_id: handoff.tierId } : {}),
  });
}

export function appHandoffPath(handoff) {
  return `/handoff?${handoffQuery(handoff)}`;
}

export function appHandoffTarget(handoff) {
  return `${handoffPages.get(handoff.action)}?${handoffQuery(handoff)}`;
}

export async function readAppHandoffReturnTo(pool, value) {
  if (typeof value !== 'string' || value.length > 4096 || !value.startsWith('/handoff?')) return null;
  const target = new URL(value, 'http://unihub.local');
  if (target.origin !== 'http://unihub.local' || target.pathname !== '/handoff' || target.hash
    || [...target.searchParams.keys()].some((key) => target.searchParams.getAll(key).length !== 1)) return null;
  const handoff = await readAppHandoff(pool, Object.fromEntries(target.searchParams));
  return handoff ? appHandoffPath(handoff) : null;
}

export function appHandoffReturnUrl(handoff) {
  const separator = handoff.redirectUri.includes('?') ? '&' : '?';
  return `${handoff.redirectUri}${separator}${new URLSearchParams({ state: handoff.state })}`;
}

export async function issueAppLogin(pool, sessionId, { appId, redirectUri, state }, registration) {
  const code = randomBytes(32).toString('base64url');
  const issued = await transaction(pool, async (connection) => {
    const { rowCount } = await connection.query(`
      INSERT INTO app_login_codes (code_hash, app_id, session_id, redirect_uri, registration_email, expires_at)
      SELECT $1, a.id, s.id, $4, $5, statement_timestamp() + interval '2 minutes'
      FROM apps a CROSS JOIN portal_sessions s
      WHERE a.id = $2 AND a.enabled AND $4 = ANY(a.redirect_uris)
        AND s.id = $3 AND s.revoked_at IS NULL AND s.expires_at > statement_timestamp()
      FOR SHARE OF a, s`, [hash(code), appId, sessionId, redirectUri, registration?.appId === appId ? registration.email : null]);
    if (rowCount !== 1) return false;
    await connection.query(`
      INSERT INTO user_app_authorizations (user_id, app_id, first_authorized_at, last_authorized_at, revoked_at)
      SELECT i.user_id, $2, statement_timestamp(), statement_timestamp(), NULL
      FROM portal_sessions s
      JOIN oidc_identities i USING (issuer, subject)
      WHERE s.id = $1
      ON CONFLICT (user_id, app_id) DO UPDATE
      SET last_authorized_at = statement_timestamp(), revoked_at = NULL`, [sessionId, appId]);
    return true;
  });
  if (!issued) return null;
  const target = new URL(redirectUri).href;
  const separator = target.includes('?') ? '&' : '?';
  return `${target}${separator}${new URLSearchParams({ code, state })}`;
}

export function readAppCredentials(header) {
  if (typeof header !== 'string' || header.length > 256) return null;
  const match = /^Basic ([A-Za-z0-9+/]+=*)$/i.exec(header);
  if (!match) return null;
  const credentials = Buffer.from(match[1], 'base64').toString('utf8');
  const separator = credentials.indexOf(':');
  const id = credentials.slice(0, separator);
  if (separator < 0 || !isUuid(id)) return null;
  return { id, secretHash: hash(credentials.slice(separator + 1)) };
}

async function exchange(pool, credentials, body) {
  if (!credentials) return { status: 401 };
  return transaction(pool, async (connection) => {
    const { rows: [app] } = await connection.query(
      'SELECT enabled, client_secret_hash FROM apps WHERE id = $1 FOR SHARE', [credentials.id],
    );
    if (!app?.enabled || !timingSafeEqual(app.client_secret_hash, credentials.secretHash)) return { status: 401 };
    const { code, redirectUri } = body ?? {};
    if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(code) || !validRedirect(redirectUri)) return { status: 400 };

    const codeHash = hash(code);
    const { rows: [session] } = await connection.query(`
      SELECT s.id, i.user_id AS "userId", w.local_id AS "localUserId", c.registration_email AS "registrationEmail"
      FROM app_login_codes c
      JOIN apps a ON a.id = c.app_id
      JOIN portal_sessions s ON s.id = c.session_id
      JOIN oidc_identities i USING (issuer, subject)
      LEFT JOIN agentwiki_login_bindings w ON w.app_id = c.app_id AND w.issuer = s.issuer AND w.subject = s.subject
      WHERE c.code_hash = $1 AND c.app_id = $2 AND c.redirect_uri = $3 AND $3 = ANY(a.redirect_uris)
        AND s.revoked_at IS NULL AND s.expires_at > statement_timestamp()
      FOR SHARE OF s`, [codeHash, credentials.id, redirectUri]);
    if (!session) return { status: 400 };

    const { rowCount } = await connection.query(`
      UPDATE app_login_codes SET used_at = statement_timestamp()
      WHERE code_hash = $1 AND used_at IS NULL AND expires_at > statement_timestamp()`, [codeHash]);
    return rowCount === 1 ? { status: 200, userId: session.userId, localUserId: session.localUserId, registrationEmail: session.registrationEmail } : { status: 400 };
  });
}

export function registerAppRoutes(app, pool, auth, write, isPlatformOperator, { protectedAppIds = [], onRevokeModelKeys, monitoringOwner } = {}) {
  const protectedIds = new Set([...protectedAppIds].map((id) => String(id).toLowerCase()));

  async function readAppBlockingReasons(db, appId, enabled) {
    const reasons = [];
    if (protectedIds.has(appId.toLowerCase())) reasons.push('configured_device_app');
    const { rows: [flags] } = await db.query(`
      SELECT
        (
          EXISTS (SELECT 1 FROM commerce_orders WHERE app_id = $1)
          OR EXISTS (SELECT 1 FROM payment_orders WHERE device_app_id = $1)
          OR EXISTS (SELECT 1 FROM app_subscriptions WHERE app_id = $1)
          OR EXISTS (SELECT 1 FROM subscription_upgrades WHERE app_id = $1)
        ) AS "ordersOrSubscriptions",
        (
          EXISTS (SELECT 1 FROM credit_batches WHERE app_id = $1)
          OR EXISTS (SELECT 1 FROM credit_holds WHERE app_id = $1)
          OR EXISTS (SELECT 1 FROM credit_ledger_entries WHERE app_id = $1)
          OR EXISTS (SELECT 1 FROM platform_cost_differences WHERE app_id = $1)
        ) AS "billingLedger",
        (
          EXISTS (SELECT 1 FROM enterprise_app_seat_contracts WHERE app_id = $1)
          OR EXISTS (SELECT 1 FROM enterprise_app_seats WHERE app_id = $1)
          OR EXISTS (SELECT 1 FROM enterprise_member_cycle_usage WHERE app_id = $1)
        ) AS "enterpriseSeats",
        (
          EXISTS (SELECT 1 FROM commerce_versions WHERE app_id = $1)
          OR EXISTS (SELECT 1 FROM route_pricing_versions WHERE app_id = $1)
          OR EXISTS (SELECT 1 FROM product_card_drafts WHERE app_id = $1)
          OR EXISTS (SELECT 1 FROM model_api_keys WHERE app_id = $1)
          OR EXISTS (SELECT 1 FROM user_app_authorizations WHERE app_id = $1)
          OR EXISTS (SELECT 1 FROM agentwiki_login_bindings WHERE app_id = $1)
          OR EXISTS (SELECT 1 FROM device_authorizations WHERE app_id = $1)
          OR EXISTS (SELECT 1 FROM device_profile_grants WHERE app_id = $1)
          OR EXISTS (SELECT 1 FROM native_device_authorizations WHERE app_id = $1)
          OR EXISTS (SELECT 1 FROM native_device_registrations WHERE app_id = $1)
          OR EXISTS (SELECT 1 FROM app_login_codes WHERE app_id = $1 AND used_at IS NOT NULL)
        ) AS "hasPurgeableConfig"`, [appId]);
    if (flags?.ordersOrSubscriptions) reasons.push('orders_or_subscriptions');
    if (flags?.billingLedger) reasons.push('billing_ledger');
    if (flags?.enterpriseSeats) reasons.push('enterprise_seats');
    if (reasons.length === 0 && enabled && flags?.hasPurgeableConfig) {
      reasons.push('must_disable_first');
    }
    return reasons;
  }

  async function attachDeleteStatus(db, registered, platform) {
    if (!platform) return registered;
    const reasons = await readAppBlockingReasons(db, registered.id, registered.enabled);
    return { ...registered, canDelete: reasons.length === 0, deleteBlockReasons: reasons };
  }
  app.get('/api/handoff', async (request, reply) => {
    const handoff = await readAppHandoff(pool, request.query);
    if (!handoff) return reply.code(400).send(invalidHandoff);
    return { handoff: { ...handoff, returnUrl: appHandoffReturnUrl(handoff) } };
  });

  app.get('/api/admin/apps', auth, async (request, reply) => {
    const platform = isPlatformOperator(request.auth);
    const { rows } = await pool.query(`
      SELECT a.id, a.name, a.description, a.redirect_uris AS "redirectUris", a.enabled,
        (SELECT count(*)::int FROM app_operators o WHERE o.app_id = a.id) AS "operatorCount",
        (SELECT count(*)::int FROM commerce_versions v WHERE v.app_id = a.id) AS "publishedVersionCount"
      FROM apps a
      WHERE $1 OR EXISTS (SELECT 1 FROM app_operators o WHERE o.app_id = a.id AND o.user_id = $2)
      ORDER BY a.name, a.id`, [platform, request.auth.userId]);
    if (!platform && rows.length === 0) return reply.code(403).send(forbidden);
    const monitor = platform && monitoringOwner && request.auth.userId === monitoringOwner.userId
      && request.auth.email?.toLowerCase() === monitoringOwner.email;
    return { apps: rows, ...(monitor && { canManageMonitoring: true }) };
  });

  app.post('/api/admin/apps', { ...write, bodyLimit: 32_768 }, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send(forbidden);
    const settings = readSettings(request.body, request.body?.enabled === undefined ? true : request.body.enabled);
    if (!settings) return reply.code(400).send(appError);
    const clientSecret = randomBytes(32).toString('base64url');
    const { rows: [created] } = await pool.query(`
      INSERT INTO apps (id, name, description, client_secret_hash, redirect_uris, enabled)
      VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${appFields}`,
    [randomUUID(), settings.name, settings.description, hash(clientSecret), settings.redirectUris, settings.enabled]);
    return reply.code(201).send({ app: created, clientSecret });
  });

  app.get(appPath, auth, async (request, reply) => {
    const { appId } = request.params;
    if (!isUuid(appId)) return reply.code(400).send(appError);
    const platform = isPlatformOperator(request.auth);
    const { rows: [registered] } = await pool.query(`
      SELECT ${appFields} FROM apps
      WHERE id = $1 AND ($2 OR EXISTS (SELECT 1 FROM app_operators WHERE app_id = $1 AND user_id = $3))`,
    [appId, platform, request.auth.userId]);
    if (!registered) return reply.code(403).send(forbidden);
    return { app: await attachDeleteStatus(pool, registered, platform) };
  });

  app.put(appPath, { ...write, bodyLimit: 32_768 }, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send(forbidden);
    const { appId } = request.params;
    const settings = readSettings(request.body);
    if (!isUuid(appId) || !settings) return reply.code(400).send(appError);
    const updated = await transaction(pool, async (connection) => {
      const { rows: [registered] } = await connection.query(`
        UPDATE apps SET name = $1, description = $2, redirect_uris = $3, enabled = $4, updated_at = statement_timestamp()
        WHERE id = $5 RETURNING ${appFields}`,
      [settings.name, settings.description, settings.redirectUris, settings.enabled, appId]);
      if (!registered) return null;
      await connection.query(`
        DELETE FROM app_login_codes
        WHERE app_id = $1 AND used_at IS NULL AND (NOT $2 OR NOT redirect_uri = ANY($3::text[]))`,
      [appId, registered.enabled, registered.redirectUris]);
      return attachDeleteStatus(connection, registered, true);
    });
    return updated ? { app: updated } : reply.code(404).send({ error: 'app_not_found' });
  });

  app.delete(appPath, write, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send(forbidden);
    const { appId } = request.params;
    if (!isUuid(appId)) return reply.code(400).send(appError);
    const outcome = await transaction(pool, async (connection) => {
      const { rows: [registered] } = await connection.query(
        'SELECT id, enabled FROM apps WHERE id = $1 FOR UPDATE',
        [appId],
      );
      if (!registered) return { status: 404 };
      const reasons = await readAppBlockingReasons(connection, appId, registered.enabled);
      if (reasons.length > 0) return { status: 409, reasons };
      await connection.query('SAVEPOINT before_app_delete');
      let activeKeyIds = [];
      try {
        if (!registered.enabled) {
          await connection.query("SELECT set_config('unihub.purging_disabled_app_id', $1, true)", [appId]);
        }
        const deletedKeys = await connection.query(
          'DELETE FROM model_api_keys WHERE app_id = $1 RETURNING id, status',
          [appId],
        );
        activeKeyIds = deletedKeys.rows.filter((r) => r.status === 'active').map((r) => r.id);
        await connection.query('DELETE FROM product_card_drafts WHERE app_id = $1', [appId]);
        await connection.query('DELETE FROM commerce_versions WHERE app_id = $1', [appId]);
        await connection.query('DELETE FROM route_pricing_versions WHERE app_id = $1', [appId]);
        await connection.query('DELETE FROM device_authorizations WHERE app_id = $1', [appId]);
        await connection.query('DELETE FROM agentwiki_login_bindings WHERE app_id = $1', [appId]);
        await connection.query('DELETE FROM user_app_authorizations WHERE app_id = $1', [appId]);
        await connection.query('DELETE FROM enterprise_member_limits WHERE app_id = $1', [appId]);
        await connection.query('DELETE FROM app_login_codes WHERE app_id = $1', [appId]);
        await connection.query('DELETE FROM app_operators WHERE app_id = $1', [appId]);
        await connection.query('DELETE FROM apps WHERE id = $1', [appId]);
      } catch (err) {
        if (err?.code === '23503') {
          await connection.query('ROLLBACK TO SAVEPOINT before_app_delete');
          return { status: 409, reasons: ['referenced_records'] };
        }
        throw err;
      }
      return { status: 204, activeKeyIds };
    });
    if (outcome.status === 404) return reply.code(404).send({ error: 'app_not_found' });
    if (outcome.status === 409) return reply.code(409).send({ error: 'app_in_use', reasons: outcome.reasons });
    if (outcome.activeKeyIds.length > 0 && onRevokeModelKeys) {
      await onRevokeModelKeys(outcome.activeKeyIds);
    }
    return reply.code(204).send();
  });

  app.post(`${appPath}/rotate-secret`, write, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send(forbidden);
    const { appId } = request.params;
    if (!isUuid(appId)) return reply.code(400).send(appError);
    const clientSecret = randomBytes(32).toString('base64url');
    const { rowCount } = await pool.query(
      'UPDATE apps SET client_secret_hash = $1, updated_at = statement_timestamp() WHERE id = $2',
      [hash(clientSecret), appId],
    );
    if (rowCount !== 1) return reply.code(404).send({ error: 'app_not_found' });
    return { appId, clientSecret };
  });

  app.get('/api/me/authorized-apps', auth, async (request) => {
    const { rows } = await pool.query(`
      SELECT a.id AS "appId", a.name, a.description,
        u.first_authorized_at AS "firstAuthorizedAt", u.last_authorized_at AS "lastAuthorizedAt"
      FROM user_app_authorizations u
      JOIN apps a ON a.id = u.app_id
      WHERE u.user_id = $1 AND u.revoked_at IS NULL
      ORDER BY u.last_authorized_at DESC, a.name`, [request.auth.userId]);
    return { authorizedApps: rows };
  });

  app.delete('/api/me/authorized-apps/:appId', write, async (request, reply) => {
    const { appId } = request.params;
    if (!isUuid(appId)) return reply.code(400).send(appError);
    await transaction(pool, async (connection) => {
      await connection.query(`
        UPDATE user_app_authorizations SET revoked_at = statement_timestamp()
        WHERE user_id = $1 AND app_id = $2 AND revoked_at IS NULL`, [request.auth.userId, appId]);
      await connection.query(`
        DELETE FROM app_login_codes c
        USING portal_sessions s, oidc_identities i
        WHERE c.session_id = s.id AND s.issuer = i.issuer AND s.subject = i.subject
          AND i.user_id = $1 AND c.app_id = $2 AND c.used_at IS NULL`, [request.auth.userId, appId]);
      await connection.query(
        'DELETE FROM device_profile_grants WHERE user_id = $1 AND app_id = $2',
        [request.auth.userId, appId],
      );
    });
    return reply.code(204).send();
  });

  app.get(`${appPath}/operators`, auth, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send(forbidden);
    const { appId } = request.params;
    if (!isUuid(appId)) return reply.code(400).send(appError);
    const { rows } = await pool.query(`
      SELECT u.id, u.name, u.email FROM app_operators o JOIN users u ON u.id = o.user_id
      WHERE o.app_id = $1 ORDER BY u.name, u.id`, [appId]);
    return { operators: rows };
  });

  // Email is not unique across identity providers. Require the user ID on ambiguity.
  app.post(`${appPath}/operators`, write, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send(forbidden);
    const { appId } = request.params;
    const email = request.body?.email;
    if (!isUuid(appId) || typeof email !== 'string' || email.length > 320 ||
        !/^[^\s@\0]+@[^\s@\0]+$/u.test(email)) return reply.code(400).send({ error: 'invalid_operator_email' });
    const { rows: [result] } = await pool.query(`
      WITH matches AS (
        SELECT id FROM users WHERE lower(email) = lower($2) LIMIT 2
      ), granted AS (
        INSERT INTO app_operators (app_id, user_id)
        SELECT a.id, m.id FROM apps a CROSS JOIN matches m
        WHERE a.id = $1 AND (SELECT count(*) FROM matches) = 1
        ON CONFLICT (app_id, user_id) DO UPDATE SET user_id = EXCLUDED.user_id
        RETURNING user_id
      )
      SELECT (SELECT count(*)::int FROM matches) AS matches, EXISTS(SELECT 1 FROM granted) AS granted`,
    [appId, email.trim()]);
    if (result.matches > 1) return reply.code(409).send({ error: 'ambiguous_operator_email' });
    if (!result.granted) return reply.code(404).send({ error: 'app_or_user_not_found' });
    return reply.code(204).send();
  });

  const operatorPath = `${appPath}/operators/:userId`;
  async function editOperator(request, reply) {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send(forbidden);
    const { appId, userId } = request.params;
    if (!isUuid(appId) || !isUuid(userId)) return reply.code(400).send(appError);
    if (request.method === 'DELETE') {
      await pool.query('DELETE FROM app_operators WHERE app_id = $1 AND user_id = $2', [appId, userId]);
    } else {
      const { rowCount } = await pool.query(`
        INSERT INTO app_operators (app_id, user_id)
        SELECT a.id, u.id FROM apps a CROSS JOIN users u WHERE a.id = $1 AND u.id = $2
        ON CONFLICT (app_id, user_id) DO UPDATE SET user_id = EXCLUDED.user_id`, [appId, userId]);
      if (!rowCount) return reply.code(404).send({ error: 'app_or_user_not_found' });
    }
    return reply.code(204).send();
  }
  app.put(operatorPath, write, editOperator);
  app.delete(operatorPath, write, editOperator);

  app.post('/api/apps/login/exchange', async (request, reply) => {
    const result = await exchange(pool, readAppCredentials(request.headers.authorization), request.body);
    if (result.status === 401) reply.header('www-authenticate', 'Basic realm="UniHub apps"');
    if (result.status !== 200) return reply.code(result.status).send(invalidLogin);
    return { userId: result.userId, ...(result.localUserId ? { localUserId: result.localUserId } : {}),
      ...(result.registrationEmail ? { registrationEmail: result.registrationEmail } : {}) };
  });
}
