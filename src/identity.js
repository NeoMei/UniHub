import { randomUUID } from 'node:crypto';
import { isUuid, transaction } from './database.js';

export function normalizeStoredPhone(value) {
  if (typeof value !== 'string') return '';
  let digits = value.replaceAll('\0', '').trim().replace(/[\s\-()]+/g, '');
  if (digits.startsWith('+')) digits = digits.slice(1);
  return /^\d{7,15}$/.test(digits) ? digits : '';
}

export function maskPhoneDisplay(value) {
  if (typeof value !== 'string') return '';
  const hasPlus = value.replaceAll('\0', '').trim().startsWith('+');
  const digits = normalizeStoredPhone(value);
  if (!digits) return '';
  const cnMatch = /^86(1[3-9]\d{9})$/.exec(digits);
  if (cnMatch) {
    const local = cnMatch[1];
    return `${local.slice(0, 3)}****${local.slice(-4)}`;
  }
  if (!hasPlus && /^1[3-9]\d{9}$/.test(digits)) {
    return `${digits.slice(0, 3)}****${digits.slice(-4)}`;
  }
  if (digits.length >= 11) {
    return `+${digits.slice(0, 4)}****${digits.slice(-4)}`;
  }
  if (digits.length <= 7) {
    return `${digits.slice(0, 2)}****${digits.slice(-2)}`;
  }
  return `${digits.slice(0, 3)}****${digits.slice(-4)}`;
}

export async function createSession(pool, { issuer, subject, name, email, phone = '', csrf, lifetime, fallbackName, wikiProof }) {
  return transaction(pool, async (connection) => {
    await connection.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify([issuer, subject])]);
    const { rows: [identity] } = await connection.query(
      'SELECT user_id FROM oidc_identities WHERE issuer = $1 AND subject = $2', [issuer, subject],
    );
    if (wikiProof) {
      const inserted = await connection.query(`INSERT INTO agentwiki_login_bindings
        (app_id,issuer,local_id,display_name,subject) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (app_id,issuer,local_id) DO UPDATE SET subject=EXCLUDED.subject
        WHERE agentwiki_login_bindings.subject=EXCLUDED.subject`,
      [wikiProof.appId, issuer, wikiProof.localId, wikiProof.name || wikiProof.sourceEmail, subject]);
      if (inserted.rowCount !== 1) throw new Error('AgentWiki identity binding conflict');
    }
    const normalizedPhone = normalizeStoredPhone(phone);
    if (!name) {
      const { rows: [binding] } = await connection.query('SELECT display_name FROM agentwiki_login_bindings WHERE issuer=$1 AND subject=$2 LIMIT 1', [issuer, subject]);
      name = binding?.display_name || fallbackName || email || maskPhoneDisplay(normalizedPhone) || '';
    }
    name = name.replaceAll('\0', '').slice(0, 160);
    email = typeof email === 'string' ? email.replaceAll('\0', '').slice(0, 254) : '';
    const userId = identity?.user_id ?? randomUUID();
    await connection.query(`
      INSERT INTO users (id, name, email, phone) VALUES ($1, $2, $3, $4)
      ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email,
        phone = CASE WHEN EXCLUDED.phone <> '' THEN EXCLUDED.phone ELSE users.phone END,
        name = CASE WHEN users.display_name_customized THEN users.name ELSE EXCLUDED.name END`, [userId, name, email, normalizedPhone]);
    if (!identity) {
      await connection.query('INSERT INTO oidc_identities (issuer, subject, user_id) VALUES ($1, $2, $3)', [issuer, subject, userId]);
      await connection.query(`
        INSERT INTO accounts (id, kind, name, owner_id) VALUES ($1, 'personal', '个人账户', $2)`, [randomUUID(), userId]);
    }
    const id = randomUUID();
    await connection.query(`
      INSERT INTO portal_sessions (id, issuer, subject, active_account_id, csrf, expires_at)
      SELECT $1, $2, $3, id, $4, now() + $5::integer * interval '1 second'
      FROM accounts WHERE kind = 'personal' AND owner_id = $6`, [id, issuer, subject, csrf, lifetime, userId]);
    return id;
  });
}

export async function readSession(pool, id) {
  if (!isUuid(id)) return null;
  const { rows: [session] } = await pool.query(`
    SELECT s.id, s.issuer, s.subject, s.csrf, s.active_account_id AS "activeAccountId",
      u.id AS "userId", u.name, u.email, u.phone,
      (u.avatar_bytes IS NOT NULL) AS "avatarAvailable",
      u.profile_version AS "profileVersion"
    FROM portal_sessions s
    JOIN oidc_identities i USING (issuer, subject)
    JOIN users u ON u.id = i.user_id
    WHERE s.id = $1 AND s.revoked_at IS NULL AND s.expires_at > now()`, [id]);
  return session ?? null;
}

export async function revokeSession(pool, id) {
  await pool.query('UPDATE portal_sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL', [id]);
}
