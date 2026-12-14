import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { BillingError, sendBillingError } from '../billing/errors.js';
import { isUuid, transaction } from '../database.js';

function hashApiKey(secret) {
  return createHash('sha256').update(secret).digest();
}

function generateKeyMaterial() {
  const plaintext = `uh_live_${randomBytes(32).toString('base64url')}`;
  return {
    plaintext,
    prefix: plaintext.slice(0, 16),
    keyHash: hashApiKey(plaintext),
  };
}

function cleanName(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 80 || trimmed.includes('\0')) return null;
  return trimmed;
}

function mapKey(row) {
  return {
    id: row.id,
    accountId: row.account_id,
    appId: row.app_id,
    userId: row.user_id,
    region: row.region,
    currency: row.currency,
    name: row.name,
    keyPrefix: row.key_prefix,
    routerKeyId: row.router_key_id,
    status: row.status,
    lastUsedAt: row.last_used_at,
    createdAt: row.created_at,
    revokedAt: row.revoked_at,
  };
}

async function verifyKeySubjectAccess(connection, { accountId, appId, userId }) {
  // Membership writers serialize on the account. A join in the locking
  // statement could still see the member snapshot from before the wait.
  const { rows: [account] } = await connection.query(
    'SELECT kind, owner_id FROM accounts WHERE id = $1 FOR SHARE', [accountId],
  );
  if (!account) throw new BillingError('account_forbidden', 403);
  if (account.kind === 'personal') {
    if (account.owner_id !== userId) throw new BillingError('account_forbidden', 403);
    return { accountKind: 'personal' };
  }
  const { rows: [member] } = await connection.query(
    'SELECT access_tier FROM enterprise_members WHERE account_id = $1 AND user_id = $2 FOR SHARE',
    [accountId, userId],
  );
  if (!member) throw new BillingError('account_forbidden', 403);
  if (member.access_tier === 'free') throw new BillingError('free_member_token_not_allowed', 403);

  // ALL enterprise members (including owner and admin) must hold an active per-app seat!
  const { rowCount } = await connection.query(`
    SELECT 1 FROM enterprise_app_seats e
    JOIN app_subscriptions s ON s.id = e.subscription_id AND s.account_id = e.account_id AND s.app_id = e.app_id
      AND s.status = 'active' AND s.period_start <= statement_timestamp() AND s.period_end > statement_timestamp()
    WHERE e.account_id = $1 AND e.app_id = $2 AND e.user_id = $3`, [accountId, appId, userId]);
  if (rowCount === 0) throw new BillingError('app_seat_required', 403);
  return { accountKind: 'enterprise' };
}

export async function resolveModelKey(pool, rawKey, { region, currency }) {
  if (typeof rawKey !== 'string' || !rawKey.startsWith('uh_live_') || rawKey.length < 24) {
    throw new BillingError('invalid_api_key', 401);
  }
  const { rows: [keyRow] } = await pool.query(`
    SELECT k.*, a.kind AS account_kind, a.owner_id, m.role AS member_role, m.access_tier
    FROM model_api_keys k
    JOIN accounts a ON a.id = k.account_id
    LEFT JOIN enterprise_members m ON m.account_id = k.account_id AND m.user_id = k.user_id
    WHERE k.key_hash = $1`, [hashApiKey(rawKey)]);
  if (!keyRow || keyRow.status !== 'active') {
    throw new BillingError('invalid_api_key', 401);
  }
  if (keyRow.region !== region || keyRow.currency !== currency) {
    throw new BillingError('region_currency_mismatch', 400);
  }
  if (keyRow.account_kind === 'personal') {
    if (keyRow.owner_id !== keyRow.user_id) throw new BillingError('account_forbidden', 403);
  } else {
    if (!keyRow.member_role) throw new BillingError('account_forbidden', 403);
    if (keyRow.access_tier === 'free') throw new BillingError('free_member_token_not_allowed', 403);
    const { rowCount } = await pool.query(`
      SELECT 1 FROM enterprise_app_seats e
      JOIN app_subscriptions s ON s.id = e.subscription_id AND s.account_id = e.account_id AND s.app_id = e.app_id
        AND s.status = 'active' AND s.period_start <= statement_timestamp() AND s.period_end > statement_timestamp()
      WHERE e.account_id = $1 AND e.app_id = $2 AND e.user_id = $3`,
    [keyRow.account_id, keyRow.app_id, keyRow.user_id]);
    if (rowCount === 0) throw new BillingError('app_seat_required', 403);
  }

  await pool.query('UPDATE model_api_keys SET last_used_at = statement_timestamp() WHERE id = $1', [keyRow.id]);
  return {
    id: keyRow.id,
    accountId: keyRow.account_id,
    accountKind: keyRow.account_kind,
    appId: keyRow.app_id,
    userId: keyRow.user_id,
    region: keyRow.region,
    currency: keyRow.currency,
    keyPrefix: keyRow.key_prefix,
  };
}

export async function notifyRouterKeySync(routerAdminConfig, event) {
  const targets = [];
  if (routerAdminConfig?.baseUrl) {
    targets.push({ baseUrl: routerAdminConfig.baseUrl, token: routerAdminConfig.token });
  }
  if (Array.isArray(routerAdminConfig?.additionalTargets)) {
    for (const target of routerAdminConfig.additionalTargets) {
      if (target?.baseUrl) targets.push({ baseUrl: target.baseUrl, token: target.token });
    }
  }
  if (targets.length === 0) return;
  await Promise.all(targets.map(async (target) => {
    try {
      const baseUrl = String(target.baseUrl).replace(/\/+$/, '');
      await fetch(`${baseUrl}/api/internal/unihub/keys/sync`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(target.token ? { 'x-unihub-service-token': target.token } : {}),
        },
        body: JSON.stringify(event),
      });
    } catch {
      // Best-effort cache sync: authoritative verification runs via /internal/billing/v1/*.
    }
  }));
}

function readAppBasicCredentials(header) {
  if (typeof header !== 'string' || header.length > 256) return null;
  const match = /^Basic ([A-Za-z0-9+/]+=*)$/i.exec(header);
  if (!match) return null;
  const decoded = Buffer.from(match[1], 'base64').toString('utf8');
  const sep = decoded.indexOf(':');
  if (sep < 0) return null;
  const appId = decoded.slice(0, sep);
  if (!isUuid(appId)) return null;
  return { appId: appId.toLowerCase(), secretHash: hashApiKey(decoded.slice(sep + 1)) };
}

export function createDeviceKeyHandlers(pool, { region, currency, routerAdminConfig = {} }) {
  const context = request => ({ accountId: request.deviceGrant.accountId, userId: request.deviceGrant.userId, appId: request.deviceGrant.appId });
  const lock = (grant, connection) => grant.lockForWrite(connection);
  const listKeys = async request => {
    const { accountId, userId, appId } = context(request);
    const { rows } = await pool.query('SELECT * FROM model_api_keys WHERE account_id = $1 AND user_id = $2 AND app_id = $3 ORDER BY created_at DESC LIMIT 100', [accountId, userId, appId]);
    return { keys: rows.map(mapKey) };
  };
  const createKey = async (request, reply) => {
    try {
      const { accountId, userId, appId } = context(request);
      const name = cleanName(request.body?.name ?? 'Default API Key');
      if (!name) throw new BillingError('invalid_key_request', 400);
      const material = generateKeyMaterial();
      const row = await transaction(pool, async connection => {
        await lock(request.deviceGrant, connection);
        await verifyKeySubjectAccess(connection, { accountId, appId, userId });
        const id = randomUUID();
        const { rows } = await connection.query('INSERT INTO model_api_keys (id,account_id,app_id,user_id,region,currency,name,key_prefix,key_hash,router_key_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *', [id, accountId, appId, userId, region, currency, name, material.prefix, material.keyHash, 'rk_' + id.slice(0, 12)]);
        return rows[0];
      });
      const key = mapKey(row);
      await notifyRouterKeySync(routerAdminConfig, { action: 'create', key });
      return reply.code(201).send({ key, plaintextKey: material.plaintext });
    } catch (error) { return sendBillingError(reply, error); }
  };
  const rotateKey = async (request, reply) => {
    try {
      if (!isUuid(request.params.keyId)) throw new BillingError('invalid_key_request', 400);
      const { accountId, userId, appId } = context(request);
      const material = generateKeyMaterial();
      const created = await transaction(pool, async connection => {
        await lock(request.deviceGrant, connection);
        await connection.query('SELECT id FROM accounts WHERE id = $1 FOR SHARE', [accountId]);
        const { rows: [existing] } = await connection.query('SELECT * FROM model_api_keys WHERE id = $1 AND account_id = $2 AND user_id = $3 AND app_id = $4 AND status = $5 FOR UPDATE', [request.params.keyId, accountId, userId, appId, 'active']);
        if (!existing) throw new BillingError('key_not_found', 404);
        await verifyKeySubjectAccess(connection, { accountId, appId, userId });
        await connection.query("UPDATE model_api_keys SET status = 'revoked', revoked_at = statement_timestamp() WHERE id = $1", [existing.id]);
        const id = randomUUID();
        const { rows } = await connection.query('INSERT INTO model_api_keys (id,account_id,app_id,user_id,region,currency,name,key_prefix,key_hash,router_key_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *', [id, accountId, appId, userId, region, currency, existing.name, material.prefix, material.keyHash, 'rk_' + id.slice(0, 12)]);
        return rows[0];
      });
      const key = mapKey(created);
      await notifyRouterKeySync(routerAdminConfig, { action: 'rotate', rotatedFromId: request.params.keyId, key });
      return reply.code(201).send({ key, plaintextKey: material.plaintext, rotatedFromId: request.params.keyId });
    } catch (error) { return sendBillingError(reply, error); }
  };
  const revokeKey = async (request, reply) => {
    try {
      if (!isUuid(request.params.keyId)) throw new BillingError('invalid_key_request', 400);
      const { accountId, userId, appId } = context(request);
      const rowCount = await transaction(pool, async connection => {
        await lock(request.deviceGrant, connection);
        const result = await connection.query("UPDATE model_api_keys SET status = 'revoked', revoked_at = statement_timestamp() WHERE id = $1 AND account_id = $2 AND user_id = $3 AND app_id = $4 AND status = 'active'", [request.params.keyId, accountId, userId, appId]);
        return result.rowCount;
      });
      if (!rowCount) return reply.code(404).send({ error: 'key_not_found' });
      await notifyRouterKeySync(routerAdminConfig, { action: 'revoke', keyId: request.params.keyId });
      return reply.code(204).send();
    } catch (error) { return sendBillingError(reply, error); }
  };
  return { listKeys, createKey, rotateKey, revokeKey };
}

export function registerGatewayKeyRoutes(app, pool, auth, write, { region, currency, routerAdminConfig = {} }) {
  app.get('/api/keys', auth, async (request, reply) => {
    try {
      const accountId = request.auth.activeAccountId;
      const appId = request.query?.appId;
      if (appId && !isUuid(appId)) throw new BillingError('invalid_app', 400);
      const { rows } = await pool.query(`
        SELECT k.* FROM model_api_keys k
        WHERE k.account_id = $1 AND k.user_id = $2
          AND ($3::uuid IS NULL OR k.app_id = $3)
        ORDER BY k.created_at DESC LIMIT 100`, [accountId, request.auth.userId, appId ?? null]);
      return { keys: rows.map(mapKey) };
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.post('/api/keys', write, async (request, reply) => {
    try {
      const body = request.body ?? {};
      const appId = body.appId;
      const name = cleanName(body.name ?? 'Default API Key');
      if (!isUuid(appId) || !name) throw new BillingError('invalid_key_request', 400);
      const accountId = request.auth.activeAccountId;
      const material = generateKeyMaterial();

      const created = await transaction(pool, async (connection) => {
        const { rowCount: appOk } = await connection.query(
          'SELECT 1 FROM apps WHERE id = $1 AND enabled', [appId],
        );
        if (!appOk) throw new BillingError('app_unavailable', 404);
        await verifyKeySubjectAccess(connection, { accountId, appId, userId: request.auth.userId });
        const id = randomUUID();
        const { rows: [row] } = await connection.query(`
          INSERT INTO model_api_keys (
            id, account_id, app_id, user_id, region, currency, name, key_prefix, key_hash, router_key_id
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
          RETURNING *`, [
          id, accountId, appId, request.auth.userId, region, currency, name,
          material.prefix, material.keyHash, `rk_${id.slice(0, 12)}`,
        ]);
        return row;
      });
      const mapped = mapKey(created);
      await notifyRouterKeySync(routerAdminConfig, { action: 'create', key: mapped });
      return reply.code(201).send({ key: mapped, plaintextKey: material.plaintext });
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.post('/api/keys/:keyId/rotate', write, async (request, reply) => {
    try {
      const { keyId } = request.params;
      if (!isUuid(keyId)) throw new BillingError('invalid_key_request', 400);
      const accountId = request.auth.activeAccountId;
      const material = generateKeyMaterial();

      const created = await transaction(pool, async (connection) => {
        // Match membership writes' account-first lock order before locking the key.
        await connection.query('SELECT id FROM accounts WHERE id = $1 FOR SHARE', [accountId]);
        const { rows: [existing] } = await connection.query(`
          SELECT * FROM model_api_keys
          WHERE id = $1 AND account_id = $2 AND user_id = $3 FOR UPDATE`,
        [keyId, accountId, request.auth.userId]);
        if (!existing || existing.status !== 'active') throw new BillingError('key_not_found', 404);
        await verifyKeySubjectAccess(connection, { accountId, appId: existing.app_id, userId: request.auth.userId });

        await connection.query(
          "UPDATE model_api_keys SET status = 'revoked', revoked_at = statement_timestamp() WHERE id = $1",
          [existing.id],
        );
        const newId = randomUUID();
        const { rows: [row] } = await connection.query(`
          INSERT INTO model_api_keys (
            id, account_id, app_id, user_id, region, currency, name, key_prefix, key_hash, router_key_id
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
          RETURNING *`, [
          newId, existing.account_id, existing.app_id, existing.user_id, region, currency,
          existing.name, material.prefix, material.keyHash, `rk_${newId.slice(0, 12)}`,
        ]);
        return row;
      });
      const mapped = mapKey(created);
      await notifyRouterKeySync(routerAdminConfig, { action: 'rotate', rotatedFromId: keyId, key: mapped });
      return reply.code(201).send({ key: mapped, plaintextKey: material.plaintext, rotatedFromId: keyId });
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.delete('/api/keys/:keyId', write, async (request, reply) => {
    try {
      const { keyId } = request.params;
      if (!isUuid(keyId)) throw new BillingError('invalid_key_request', 400);
      const { rowCount } = await pool.query(`
        UPDATE model_api_keys SET status = 'revoked', revoked_at = statement_timestamp()
        WHERE id = $1 AND account_id = $2 AND user_id = $3 AND status = 'active'`,
      [keyId, request.auth.activeAccountId, request.auth.userId]);
      if (rowCount === 0) return reply.code(404).send({ error: 'key_not_found' });
      await notifyRouterKeySync(routerAdminConfig, { action: 'revoke', keyId });
      return reply.code(204).send();
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  // Server-to-server Mode-2 managed key provisioning for registered Web apps (Basic appId:clientSecret).
  app.post('/api/apps/keys/ensure', { bodyLimit: 4096 }, async (request, reply) => {
    try {
      const creds = readAppBasicCredentials(request.headers.authorization);
      if (!creds) {
        reply.header('www-authenticate', 'Basic realm="UniHub apps"');
        return reply.code(401).send({ error: 'invalid_app_credentials' });
      }
      const body = request.body ?? {};
      const userId = typeof body.userId === 'string' && isUuid(body.userId) ? body.userId.toLowerCase() : null;
      const requestedAccountId = body.accountId === undefined || body.accountId === null
        ? null
        : (typeof body.accountId === 'string' && isUuid(body.accountId) ? body.accountId.toLowerCase() : 'invalid');
      const name = cleanName(body.name ?? 'Managed App Key');
      const rotate = body.rotate === true;
      if (!userId || requestedAccountId === 'invalid' || !name) {
        throw new BillingError('invalid_key_request', 400);
      }

      const material = generateKeyMaterial();
      const outcome = await transaction(pool, async (connection) => {
        const { rows: [appRow] } = await connection.query(
          'SELECT id, enabled, client_secret_hash FROM apps WHERE id = $1 FOR SHARE',
          [creds.appId],
        );
        if (!appRow?.enabled || !timingSafeEqual(appRow.client_secret_hash, creds.secretHash)) {
          return { unauthorized: true };
        }
        const { rowCount: authorized } = await connection.query(
          'SELECT 1 FROM user_app_authorizations WHERE user_id = $1 AND app_id = $2 AND revoked_at IS NULL',
          [userId, creds.appId],
        );
        if (authorized === 0) throw new BillingError('app_authorization_required', 403);

        let accountId = requestedAccountId;
        if (!accountId) {
          const { rows: [personal] } = await connection.query(
            "SELECT id FROM accounts WHERE kind = 'personal' AND owner_id = $1 LIMIT 1",
            [userId],
          );
          if (!personal) throw new BillingError('account_forbidden', 403);
          accountId = personal.id;
        }
        await verifyKeySubjectAccess(connection, { accountId, appId: creds.appId, userId });

        if (rotate) {
          await connection.query(`
            UPDATE model_api_keys SET status = 'revoked', revoked_at = statement_timestamp()
            WHERE account_id = $1 AND app_id = $2 AND user_id = $3 AND name = $4 AND status = 'active'`,
          [accountId, creds.appId, userId, name]);
        }

        const id = randomUUID();
        const { rows: [row] } = await connection.query(`
          INSERT INTO model_api_keys (
            id, account_id, app_id, user_id, region, currency, name, key_prefix, key_hash, router_key_id
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
          RETURNING *`, [
          id, accountId, creds.appId, userId, region, currency, name,
          material.prefix, material.keyHash, `rk_${id.slice(0, 12)}`,
        ]);
        return { row };
      });

      if (outcome.unauthorized) {
        reply.header('www-authenticate', 'Basic realm="UniHub apps"');
        return reply.code(401).send({ error: 'invalid_app_credentials' });
      }
      const mapped = mapKey(outcome.row);
      await notifyRouterKeySync(routerAdminConfig, { action: 'create', key: mapped });
      return reply.code(201).send({ key: mapped, plaintextKey: material.plaintext });
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });
}
