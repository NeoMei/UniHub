import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { bindReferralForNewUser } from './affiliates/ledger.js';
import { isUuid, transaction } from './database.js';

export function sealSessionOidcTokens(sessionKey, value) {
  if (!sessionKey || !value || typeof value.accessToken !== 'string' || !value.accessToken) return null;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', sessionKey, iv);
  return Buffer.concat([iv, cipher.update(JSON.stringify(value), 'utf8'), cipher.final(), cipher.getAuthTag()]);
}

export function unsealSessionOidcTokens(sessionKey, bytes) {
  if (!sessionKey || !Buffer.isBuffer(bytes) || bytes.length < 29) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', sessionKey, bytes.subarray(0, 12));
    decipher.setAuthTag(bytes.subarray(bytes.length - 16));
    const parsed = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString('utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export async function updateSessionOidcTokens(pool, sessionId, encryptedOidcTokens) {
  if (!isUuid(sessionId)) return;
  await pool.query(
    'UPDATE portal_sessions SET encrypted_oidc_tokens = $2 WHERE id = $1 AND revoked_at IS NULL',
    [sessionId, encryptedOidcTokens ?? null],
  );
}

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

export async function createSession(pool, {
  issuer, subject, name, email, phone = '', csrf, lifetime, fallbackName, wikiProof, encryptedOidcTokens = null,
  referralCode = '', referralSource = 'web_register',
}) {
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
      ON CONFLICT (id) DO UPDATE SET
        email = CASE WHEN EXCLUDED.email <> '' THEN EXCLUDED.email ELSE users.email END,
        phone = CASE WHEN EXCLUDED.phone <> '' THEN EXCLUDED.phone ELSE users.phone END,
        name = CASE WHEN users.display_name_customized THEN users.name ELSE EXCLUDED.name END`, [userId, name, email, normalizedPhone]);
    if (!identity) {
      await connection.query('INSERT INTO oidc_identities (issuer, subject, user_id) VALUES ($1, $2, $3)', [issuer, subject, userId]);
      await connection.query(`
        INSERT INTO accounts (id, kind, name, owner_id) VALUES ($1, 'personal', '个人账户', $2)`, [randomUUID(), userId]);
      if (referralCode && !wikiProof) {
        await bindReferralForNewUser(connection, {
          userId,
          referralCode,
          source: referralSource,
        });
      }
    }
    const id = randomUUID();
    await connection.query(`
      INSERT INTO portal_sessions (id, issuer, subject, active_account_id, csrf, expires_at, encrypted_oidc_tokens)
      SELECT $1, $2, $3, id, $4, now() + $5::integer * interval '1 second', $7
      FROM accounts WHERE kind = 'personal' AND owner_id = $6`, [id, issuer, subject, csrf, lifetime, userId, encryptedOidcTokens]);
    return id;
  });
}

export async function readSession(pool, id) {
  if (!isUuid(id)) return null;
  const { rows: [session] } = await pool.query(`
    SELECT s.id, s.issuer, s.subject, s.csrf, s.active_account_id AS "activeAccountId",
      s.encrypted_oidc_tokens AS "encryptedOidcTokens",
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
  await pool.query('UPDATE portal_sessions SET revoked_at = now(), encrypted_oidc_tokens = NULL WHERE id = $1 AND revoked_at IS NULL', [id]);
}
