import { createHash, randomBytes } from 'node:crypto';
import { isUuid, transaction } from '../database.js';
import { BillingError } from './errors.js';

function hashToken(token) {
  return createHash('sha256').update(token).digest();
}

async function managerAccount(connection, accountId, userId) {
  const { rows: [account] } = await connection.query(`
    SELECT a.id, a.kind, m.role, m.can_purchase, m.can_recharge
    FROM accounts a JOIN enterprise_members m ON m.account_id = a.id AND m.user_id = $2
    WHERE a.id = $1 AND a.kind = 'enterprise'`, [accountId, userId]);
  if (!account || !['owner', 'admin'].includes(account.role)) throw new BillingError('account_forbidden', 403);
  return account;
}

function mapSeat(row) {
  return {
    accountId: row.account_id,
    appId: row.app_id,
    subscriptionId: row.subscription_id,
    userId: row.user_id,
    assignedBy: row.assigned_by,
    assignedAt: row.assigned_at,
  };
}

export async function assignEnterpriseSeat(pool, { accountId, appId, subscriptionId, userId, assignedBy }) {
  if (![accountId, appId, subscriptionId, userId, assignedBy].every(isUuid)) {
    throw new BillingError('invalid_seat_request', 400);
  }
  return transaction(pool, async (connection) => {
    await connection.query(`SELECT id FROM accounts WHERE id = $1 AND kind = 'enterprise' FOR UPDATE`, [accountId]);
    await managerAccount(connection, accountId, assignedBy);
    const { rows: [subscription] } = await connection.query(`
      SELECT id, app_id, account_id, seat_count FROM app_subscriptions
      WHERE id = $1 AND account_id = $2 AND app_id = $3 AND status = 'active'
        AND period_start <= statement_timestamp() AND period_end > statement_timestamp()
      FOR UPDATE`, [subscriptionId, accountId, appId]);
    if (!subscription) throw new BillingError('subscription_not_found', 404);
    const { rows: [member] } = await connection.query(
      'SELECT access_tier FROM enterprise_members WHERE account_id = $1 AND user_id = $2', [accountId, userId],
    );
    if (!member) throw new BillingError('member_not_found', 404);
    if (member.access_tier === 'free') throw new BillingError('free_member_no_seat', 409);
    const { rows: [existing] } = await connection.query(`
      SELECT * FROM enterprise_app_seats
      WHERE account_id = $1 AND app_id = $2 AND subscription_id = $3 AND user_id = $4
      FOR UPDATE`, [accountId, appId, subscriptionId, userId]);
    if (existing) return { seat: mapSeat(existing), duplicate: true };
    const { rows: [count] } = await connection.query(
      'SELECT count(*)::int AS count FROM enterprise_app_seats WHERE subscription_id = $1', [subscriptionId],
    );
    if (count.count >= subscription.seat_count) throw new BillingError('seat_limit_reached', 409);
    const { rows: [created] } = await connection.query(`
      INSERT INTO enterprise_app_seats (account_id, app_id, subscription_id, user_id, assigned_by)
      VALUES ($1, $2, $3, $4, $5) RETURNING *`, [accountId, appId, subscriptionId, userId, assignedBy]);
    return { seat: mapSeat(created), duplicate: false };
  });
}

export async function revokeEnterpriseSeat(pool, { accountId, appId, subscriptionId, userId, revokedBy }) {
  if (![accountId, appId, subscriptionId, userId, revokedBy].every(isUuid)) {
    throw new BillingError('invalid_seat_request', 400);
  }
  return transaction(pool, async (connection) => {
    await managerAccount(connection, accountId, revokedBy);
    // Serialize revocation with renewal so a stale request cannot silently revoke only the old seat.
    const { rowCount: active } = await connection.query(`
      SELECT 1 FROM app_subscriptions
      WHERE id = $1 AND account_id = $2 AND app_id = $3 AND status = 'active' FOR SHARE`,
    [subscriptionId, accountId, appId]);
    if (!active) return { removed: false };
    const { rowCount } = await connection.query(`
      DELETE FROM enterprise_app_seats
      WHERE account_id = $1 AND app_id = $2 AND subscription_id = $3 AND user_id = $4`,
    [accountId, appId, subscriptionId, userId]);
    return { removed: rowCount === 1 };
  });
}

export async function listEnterpriseSeats(pool, { accountId, appId, requestedBy }) {
  await transaction(pool, (connection) => managerAccount(connection, accountId, requestedBy));
  const { rows } = await pool.query(`
    SELECT e.account_id, e.app_id, e.subscription_id, e.user_id, e.assigned_by, e.assigned_at
    FROM enterprise_app_seats e
    JOIN app_subscriptions s ON s.id = e.subscription_id AND s.account_id = e.account_id AND s.app_id = e.app_id
      AND s.status = 'active' AND s.period_start <= statement_timestamp() AND s.period_end > statement_timestamp()
    WHERE e.account_id = $1 AND e.app_id = $2
    ORDER BY e.assigned_at, e.user_id`, [accountId, appId]);
  return rows.map(mapSeat);
}

export async function createEnterpriseInvite(pool, {
  accountId, createdBy, region, expiresAt: rawExpiresAt, role = 'member', accessTier = 'paid',
}) {
  if (!isUuid(accountId) || !isUuid(createdBy) || !['admin', 'member'].includes(role) || !['free', 'paid'].includes(accessTier)) {
    throw new BillingError('invalid_invite', 400);
  }
  const expiresAt = new Date(rawExpiresAt);
  if (Number.isNaN(expiresAt.getTime()) || expiresAt <= new Date() || expiresAt.getTime() > Date.now() + 30 * 86400_000) {
    throw new BillingError('invalid_invite_expiry', 400);
  }
  const token = randomBytes(32).toString('base64url');
  await transaction(pool, async (connection) => {
    await managerAccount(connection, accountId, createdBy);
    await connection.query(`
      INSERT INTO enterprise_invites (token_hash, account_id, region, role, created_by, expires_at, access_tier)
      VALUES ($1, $2, $3, $4, $5, $6, $7)`, [hashToken(token), accountId, region, role, createdBy, expiresAt, accessTier]);
  });
  return { token, accountId, region, role, accessTier, expiresAt };
}

export const INVITE_TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;

export function inviteReturnTo(value) {
  if (typeof value !== 'string') return null;
  return /^\/invite\/[A-Za-z0-9_-]{32,128}$/.test(value) ? value : null;
}

export function maskInviteEmail(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  const at = trimmed.lastIndexOf('@');
  if (at <= 0 || at === trimmed.length - 1) return '';
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  if (!domain.includes('.')) return '';
  let maskedLocal;
  if (local.length <= 1) maskedLocal = '*';
  else if (local.length === 2) maskedLocal = `${local[0]}*`;
  else if (local.length <= 4) maskedLocal = `${local[0]}***`;
  else maskedLocal = `${local.slice(0, 2)}***${local.slice(-1)}`;
  return `${maskedLocal}@${domain}`;
}

export function maskInvitePhone(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!/^\+?\d{7,15}$/.test(trimmed)) return '';
  const prefixLen = trimmed.startsWith('+') && trimmed.length >= 11 ? 6 : 3;
  return `${trimmed.slice(0, prefixLen)}****${trimmed.slice(-4)}`;
}

export function formatInviteSender({ name, email, role }) {
  const rawName = typeof name === 'string' ? name.trim() : '';
  const rawEmail = typeof email === 'string' ? email.trim() : '';
  let emailHint = maskInviteEmail(rawEmail);
  let displayName = '';

  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawName)) {
    displayName = maskInviteEmail(rawName);
    if (rawEmail && rawEmail.toLowerCase() === rawName.toLowerCase()) emailHint = '';
  } else if (/^\+?\d{7,15}$/.test(rawName)) {
    displayName = maskInvitePhone(rawName);
  } else if (rawName) {
    displayName = rawName;
  } else if (emailHint) {
    displayName = emailHint;
    emailHint = '';
  } else {
    displayName = '企业管理员';
  }

  return {
    name: displayName,
    emailHint: emailHint || null,
    role: ['owner', 'admin', 'member'].includes(role) ? role : null,
  };
}

export async function previewEnterpriseInvite(pool, { token, region }) {
  if (typeof token !== 'string' || !INVITE_TOKEN_RE.test(token)) {
    throw new BillingError('invalid_invite', 400);
  }
  const { rows: [invite] } = await pool.query(`
    SELECT i.region, i.role, i.access_tier, i.expires_at, i.claimed_by,
      a.name AS account_name,
      u.name AS inviter_name,
      u.email AS inviter_email,
      (u.avatar_bytes IS NOT NULL) AS inviter_avatar_available,
      u.profile_version AS inviter_profile_version,
      m.role AS inviter_role
    FROM enterprise_invites i
    JOIN accounts a ON a.id = i.account_id AND a.kind = 'enterprise'
    JOIN users u ON u.id = i.created_by
    LEFT JOIN enterprise_members m ON m.account_id = i.account_id AND m.user_id = i.created_by
    WHERE i.token_hash = $1`, [hashToken(token)]);
  if (!invite) throw new BillingError('invite_not_found', 404);
  if (invite.region !== region) throw new BillingError('invite_region_mismatch', 400);
  if (invite.claimed_by) throw new BillingError('invite_already_claimed', 409);
  if (new Date(invite.expires_at) <= new Date()) throw new BillingError('invite_expired', 409);
  const avatarAvailable = Boolean(invite.inviter_avatar_available);
  const avatarVersion = invite.inviter_profile_version ? `?v=${encodeURIComponent(String(invite.inviter_profile_version))}` : '';
  return {
    status: 'valid',
    enterpriseName: invite.account_name,
    inviter: {
      ...formatInviteSender({
        name: invite.inviter_name,
        email: invite.inviter_email,
        role: invite.inviter_role,
      }),
      avatarAvailable,
      avatarUrl: avatarAvailable ? `/api/invites/${encodeURIComponent(token)}/inviter-avatar${avatarVersion}` : null,
    },
    role: invite.role,
    accessTier: invite.access_tier,
    expiresAt: new Date(invite.expires_at).toISOString(),
  };
}

export async function readInviteSenderAvatar(pool, { token, region }) {
  if (typeof token !== 'string' || !INVITE_TOKEN_RE.test(token)) {
    throw new BillingError('invalid_invite', 400);
  }
  const { rows: [invite] } = await pool.query(`
    SELECT i.region, i.expires_at, i.claimed_by,
      u.avatar_bytes AS bytes,
      u.avatar_content_type AS content_type
    FROM enterprise_invites i
    JOIN accounts a ON a.id = i.account_id AND a.kind = 'enterprise'
    JOIN users u ON u.id = i.created_by
    WHERE i.token_hash = $1`, [hashToken(token)]);
  if (!invite) throw new BillingError('invite_not_found', 404);
  if (invite.region !== region) throw new BillingError('invite_region_mismatch', 400);
  if (invite.claimed_by) throw new BillingError('invite_already_claimed', 409);
  if (new Date(invite.expires_at) <= new Date()) throw new BillingError('invite_expired', 409);
  if (!invite.bytes || !['image/png', 'image/jpeg'].includes(invite.content_type)) {
    throw new BillingError('avatar_not_found', 404);
  }
  return { bytes: invite.bytes, contentType: invite.content_type };
}

const previewStatusByError = {
  invalid_invite: 'invalid',
  invite_not_found: 'not_found',
  invite_region_mismatch: 'region_mismatch',
  invite_already_claimed: 'already_claimed',
  invite_expired: 'expired',
};

export async function resolveInvitePagePreview(pool, { token, region }) {
  try {
    return await previewEnterpriseInvite(pool, { token, region });
  } catch (error) {
    if (error instanceof BillingError && Object.hasOwn(previewStatusByError, error.code)) {
      return { status: previewStatusByError[error.code] };
    }
    throw error;
  }
}

export async function claimEnterpriseInvite(pool, { token, userId, region }) {
  if (typeof token !== 'string' || token.length < 32 || !isUuid(userId)) throw new BillingError('invalid_invite', 400);
  return transaction(pool, async (connection) => {
    const { rows: [invite] } = await connection.query(
      'SELECT * FROM enterprise_invites WHERE token_hash = $1 FOR UPDATE', [hashToken(token)],
    );
    if (!invite) throw new BillingError('invite_not_found', 404);
    if (invite.region !== region) throw new BillingError('invite_region_mismatch', 400);
    if (invite.claimed_by) throw new BillingError('invite_already_claimed', 409);
    if (new Date(invite.expires_at) <= new Date()) throw new BillingError('invite_expired', 409);
    const { rows: [account] } = await connection.query(
      'SELECT name FROM accounts WHERE id = $1', [invite.account_id],
    );
    await connection.query(`
      INSERT INTO enterprise_members (account_id, user_id, role, can_recharge, can_purchase, has_seat, access_tier)
      VALUES ($1, $2, $3, false, false, false, $4)
      ON CONFLICT (account_id, user_id) DO UPDATE SET role =
        CASE WHEN enterprise_members.role = 'owner' THEN enterprise_members.role ELSE EXCLUDED.role END`,
    [invite.account_id, userId, invite.role, invite.access_tier]);
    await connection.query(`
      UPDATE enterprise_invites SET claimed_by = $1, claimed_at = statement_timestamp()
      WHERE token_hash = $2`, [userId, invite.token_hash]);
    return {
      accountId: invite.account_id,
      enterpriseName: account?.name ?? '',
      role: invite.role,
      accessTier: invite.access_tier,
      claimed: true,
    };
  });
}

export async function setMemberLimit(pool, { accountId, appId, userId, cycleLimitUnits, updatedBy }) {
  if (![accountId, appId, userId, updatedBy].every(isUuid)) throw new BillingError('invalid_member_limit', 400);
  if (cycleLimitUnits !== null && (!/^(?:0|[1-9]\d*)$/.test(String(cycleLimitUnits)))) {
    throw new BillingError('invalid_member_limit', 400);
  }
  return transaction(pool, async (connection) => {
    await managerAccount(connection, accountId, updatedBy);
    const { rowCount } = await connection.query(`
      INSERT INTO enterprise_member_limits (account_id, app_id, user_id, cycle_limit_units)
      SELECT $1, $2, $3, $4
      WHERE EXISTS (SELECT 1 FROM enterprise_members WHERE account_id = $1 AND user_id = $3)
      ON CONFLICT (account_id, app_id, user_id)
      DO UPDATE SET cycle_limit_units = EXCLUDED.cycle_limit_units`, [accountId, appId, userId, cycleLimitUnits]);
    if (!rowCount) throw new BillingError('member_not_found', 404);
    return { accountId, appId, userId, cycleLimitUnits: cycleLimitUnits === null ? null : String(cycleLimitUnits) };
  });
}

export async function hasEnterpriseAppSeat(pool, { accountId, appId, userId }) {
  const { rowCount } = await pool.query(`
    SELECT 1 FROM enterprise_app_seats e
    JOIN app_subscriptions s ON s.id = e.subscription_id AND s.account_id = e.account_id AND s.app_id = e.app_id
      AND s.status = 'active' AND s.period_start <= statement_timestamp() AND s.period_end > statement_timestamp()
    WHERE e.account_id = $1 AND e.app_id = $2 AND e.user_id = $3`,
  [accountId, appId, userId]);
  return rowCount === 1;
}
