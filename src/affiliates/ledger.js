import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import sharp from 'sharp';
import { BillingError } from '../billing/errors.js';
import { parseAmountMinor } from '../billing/validation.js';
import { isUuid, transaction } from '../database.js';
import { maskPhoneDisplay } from '../identity.js';

export const DEFAULT_COMMISSION_RATE_BPS = 1000; // 10.00%
export const COMMISSION_FREEZE_DAYS = 7;
export const MIN_WITHDRAWAL_MINOR = 5000n; // 50.00 CNY
export const REFERRAL_COOKIE_NAME = 'unihub_ref';
export const REFERRAL_COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

const REFERRAL_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_QR_INPUT_BYTES = 2 * 1024 * 1024; // 2 MB

export function normalizeReferralCode(value) {
  if (typeof value !== 'string') return '';
  const cleaned = value.replaceAll('\0', '').trim().toUpperCase();
  return /^[A-Z0-9]{6,16}$/.test(cleaned) ? cleaned : '';
}

export function generateReferralCode(length = 8) {
  const bytes = randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += REFERRAL_CODE_ALPHABET[bytes[i] % REFERRAL_CODE_ALPHABET.length];
  }
  return out;
}

export function computeCommissionMinor(baseMinor, rateBps = DEFAULT_COMMISSION_RATE_BPS) {
  const base = typeof baseMinor === 'bigint' ? baseMinor : BigInt(baseMinor);
  const bps = BigInt(rateBps);
  if (base <= 0n || bps <= 0n) return 0n;
  return (base * bps) / 10000n;
}

export function sealReferralCookie(sessionKey, referralCode, nowMs = Date.now()) {
  const code = normalizeReferralCode(referralCode);
  if (!sessionKey || !code) return '';
  const payload = Buffer.from(JSON.stringify({ c: code, t: nowMs }), 'utf8').toString('base64url');
  const sig = createHmac('sha256', sessionKey).update(`ref:${payload}`).digest('base64url');
  return `${payload}.${sig}`;
}

export function unsealReferralCookie(sessionKey, rawValue, nowMs = Date.now()) {
  if (!sessionKey || typeof rawValue !== 'string' || !rawValue.includes('.')) return '';
  const dot = rawValue.indexOf('.');
  const payload = rawValue.slice(0, dot);
  const sig = rawValue.slice(dot + 1);
  if (!payload || !sig) return '';
  const expected = createHmac('sha256', sessionKey).update(`ref:${payload}`).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) return '';
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    const code = normalizeReferralCode(parsed?.c);
    const issuedAt = Number(parsed?.t);
    if (!code || !Number.isFinite(issuedAt)) return '';
    if (nowMs - issuedAt > REFERRAL_COOKIE_MAX_AGE_SECONDS * 1000 || issuedAt > nowMs + 60_000) return '';
    return code;
  } catch {
    return '';
  }
}

export function maskEmailDisplay(email) {
  if (typeof email !== 'string' || !email.includes('@')) return '';
  const [local, domain] = email.trim().split('@');
  if (!local || !domain) return '';
  const prefix = [...local].slice(0, Math.min(2, [...local].length)).join('');
  return `${prefix}***@${domain}`;
}

export function maskReferredUser({ name, email, phone, id }) {
  if (phone) {
    const maskedPhone = maskPhoneDisplay(phone);
    if (maskedPhone) return maskedPhone;
  }
  if (email) {
    const maskedEmail = maskEmailDisplay(email);
    if (maskedEmail) return maskedEmail;
  }
  if (typeof name === 'string' && name.trim()) {
    const chars = [...name.trim()];
    if (chars.length === 1) return `${chars[0]}*`;
    return `${chars[0]}***${chars.length > 2 ? chars[chars.length - 1] : ''}`;
  }
  return typeof id === 'string' && id.length >= 8 ? `用户 ${id.slice(0, 4)}****` : '已注册用户';
}

export function maskPayoutIdentifier(identifier) {
  if (typeof identifier !== 'string') return '';
  const trimmed = identifier.trim();
  if (!trimmed) return '';
  if (trimmed.includes('@')) return maskEmailDisplay(trimmed);
  const chars = [...trimmed];
  if (chars.length <= 4) return `${chars[0]}***`;
  return `${chars.slice(0, 3).join('')}****${chars.slice(-3).join('')}`;
}

export async function normalizePayoutQrInput(qrImage) {
  if (!qrImage || typeof qrImage !== 'object') {
    throw new BillingError('invalid_qr_image', 400);
  }
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(qrImage.contentType) || typeof qrImage.dataBase64 !== 'string') {
    throw new BillingError('invalid_qr_image', 400);
  }
  const compact = qrImage.dataBase64.replace(/\s/g, '');
  let bytes;
  try {
    bytes = Buffer.from(compact, 'base64');
  } catch {
    throw new BillingError('invalid_qr_image', 400);
  }
  if (!bytes.length || bytes.length > MAX_QR_INPUT_BYTES || bytes.toString('base64') !== compact) {
    throw new BillingError('invalid_qr_image', 400);
  }
  try {
    const pngBytes = await sharp(bytes, { failOn: 'error', limitInputPixels: 4096 * 4096 })
      .rotate()
      .resize({ width: 800, height: 800, fit: 'inside', withoutEnlargement: true })
      .toColorspace('srgb')
      .png({ compressionLevel: 9 })
      .toBuffer();
    return { bytes: pngBytes, contentType: 'image/png' };
  } catch {
    throw new BillingError('invalid_qr_image', 400);
  }
}

const QR_AVATAR_OUTER_PX = 160;
const QR_AVATAR_INNER_PX = 140;
const QR_AVATAR_PAD_PX = (QR_AVATAR_OUTER_PX - QR_AVATAR_INNER_PX) / 2;
const QR_AVATAR_INNER_MASK_SVG = Buffer.from(
  `<svg width="${QR_AVATAR_INNER_PX}" height="${QR_AVATAR_INNER_PX}" xmlns="http://www.w3.org/2000/svg"><rect x="0" y="0" width="${QR_AVATAR_INNER_PX}" height="${QR_AVATAR_INNER_PX}" rx="28" ry="28" fill="#ffffff"/></svg>`,
);
const QR_AVATAR_OUTER_BG_SVG = Buffer.from(
  `<svg width="${QR_AVATAR_OUTER_PX}" height="${QR_AVATAR_OUTER_PX}" xmlns="http://www.w3.org/2000/svg"><rect x="1" y="1" width="${QR_AVATAR_OUTER_PX - 2}" height="${QR_AVATAR_OUTER_PX - 2}" rx="34" ry="34" fill="#ffffff" stroke="#DEE8EC" stroke-width="2"/></svg>`,
);

export async function normalizePartnerQrAvatarBytes(rawBytes) {
  if (!Buffer.isBuffer(rawBytes) || !rawBytes.length || rawBytes.length > MAX_QR_INPUT_BYTES) {
    throw new BillingError('invalid_qr_avatar', 400);
  }
  try {
    const roundedInner = await sharp(rawBytes, { failOn: 'error', limitInputPixels: 4096 * 4096 })
      .rotate()
      .resize({ width: QR_AVATAR_INNER_PX, height: QR_AVATAR_INNER_PX, fit: 'cover', position: 'centre' })
      .toColorspace('srgb')
      .ensureAlpha()
      .composite([{ input: QR_AVATAR_INNER_MASK_SVG, blend: 'dest-in' }])
      .png()
      .toBuffer();

    const badgePng = await sharp(QR_AVATAR_OUTER_BG_SVG)
      .composite([{ input: roundedInner, left: QR_AVATAR_PAD_PX, top: QR_AVATAR_PAD_PX }])
      .png({ compressionLevel: 9 })
      .toBuffer();

    return { bytes: badgePng, contentType: 'image/png' };
  } catch {
    throw new BillingError('invalid_qr_avatar', 400);
  }
}

export async function normalizePartnerQrAvatarInput(avatarImage) {
  if (!avatarImage || typeof avatarImage !== 'object') {
    throw new BillingError('invalid_qr_avatar', 400);
  }
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(avatarImage.contentType) || typeof avatarImage.dataBase64 !== 'string') {
    throw new BillingError('invalid_qr_avatar', 400);
  }
  const compact = avatarImage.dataBase64.replace(/\s/g, '');
  let bytes;
  try {
    bytes = Buffer.from(compact, 'base64');
  } catch {
    throw new BillingError('invalid_qr_avatar', 400);
  }
  if (!bytes.length || bytes.length > MAX_QR_INPUT_BYTES || bytes.toString('base64') !== compact) {
    throw new BillingError('invalid_qr_avatar', 400);
  }
  return normalizePartnerQrAvatarBytes(bytes);
}

function cleanText(value, maxLength, errorCode) {
  if (typeof value !== 'string' || value.includes('\0')) throw new BillingError(errorCode, 400);
  const trimmed = value.trim();
  const len = [...trimmed].length;
  if (len < 1 || len > maxLength) throw new BillingError(errorCode, 400);
  return trimmed;
}

function withdrawalNo() {
  return `WD-${Date.now().toString(36).toUpperCase()}-${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`;
}

export async function findActivePartnerByCode(db, rawCode) {
  const code = normalizeReferralCode(rawCode);
  if (!code) return null;
  const { rows: [partner] } = await db.query(
    `SELECT id, user_id, referral_code, commission_rate_bps, status, region, currency
     FROM affiliate_partners
     WHERE referral_code = $1 AND status = 'active'`,
    [code],
  );
  return partner ?? null;
}

export async function assertValidReferralCodeIfPresent(db, rawCode) {
  if (rawCode === undefined || rawCode === null) return '';
  if (typeof rawCode !== 'string') throw new BillingError('invalid_referral_code', 422);
  const trimmed = rawCode.trim();
  if (!trimmed) return '';
  const partner = await findActivePartnerByCode(db, trimmed);
  if (!partner) throw new BillingError('invalid_referral_code', 422);
  return partner.referral_code;
}

export async function bindReferralForNewUser(connection, {
  userId,
  referralCode,
  source = 'web_register',
}) {
  const code = normalizeReferralCode(referralCode);
  if (!isUuid(userId) || !code) return null;
  if (!['link_cookie', 'web_register', 'device_register'].includes(source)) return null;

  const partner = await findActivePartnerByCode(connection, code);
  if (!partner || partner.user_id === userId) return null;

  const { rows: [bound] } = await connection.query(
    `INSERT INTO affiliate_referrals (
       referred_user_id, partner_id, partner_user_id, referral_code_used, attribution_source
     ) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (referred_user_id) DO NOTHING
     RETURNING *`,
    [userId, partner.id, partner.user_id, partner.referral_code, source],
  );
  return bound ?? null;
}

export async function recordAffiliateCommissionOnPayment(connection, payment, {
  freezeDays = COMMISSION_FREEZE_DAYS,
} = {}) {
  if (!payment?.id || !payment.account_id || !payment.initiator_user_id) return null;

  const { rowCount: existing } = await connection.query(
    'SELECT 1 FROM affiliate_commissions WHERE payment_order_id = $1',
    [payment.id],
  );
  if (existing) return null;

  // Strictly personal self-recharge only ("不接受代充")
  const { rows: [account] } = await connection.query(
    'SELECT id, kind, owner_id FROM accounts WHERE id = $1',
    [payment.account_id],
  );
  if (!account || account.kind !== 'personal' || account.owner_id !== payment.initiator_user_id) {
    return null;
  }

  const { rows: [referral] } = await connection.query(
    'SELECT partner_id, referred_user_id FROM affiliate_referrals WHERE referred_user_id = $1',
    [payment.initiator_user_id],
  );
  if (!referral) return null;

  const { rows: [partner] } = await connection.query(
    'SELECT * FROM affiliate_partners WHERE id = $1 FOR UPDATE',
    [referral.partner_id],
  );
  if (!partner || partner.status !== 'active' || partner.user_id === payment.initiator_user_id) {
    return null;
  }
  if (partner.region !== payment.region || partner.currency !== payment.currency) {
    return null;
  }

  const paidBaseMinor = BigInt(payment.amount_minor);
  const rateBps = Number(partner.commission_rate_bps);
  const commissionMinor = computeCommissionMinor(paidBaseMinor, rateBps);
  if (commissionMinor <= 0n) return null;

  const { rows: [created] } = await connection.query(
    `INSERT INTO affiliate_commissions (
       id, payment_order_id, partner_id, referred_user_id, payer_account_id,
       region, currency, rate_bps, paid_base_minor, refunded_base_minor,
       initial_commission_minor, effective_commission_minor, reversed_commission_minor,
       status, settle_after
     ) VALUES (
       $1, $2, $3, $4, $5,
       $6, $7, $8, $9, 0,
       $10, $10, 0,
       'pending', COALESCE($11::timestamptz, statement_timestamp()) + ($12::integer * interval '1 day')
     ) RETURNING *`,
    [
      randomUUID(),
      payment.id,
      partner.id,
      referral.referred_user_id,
      payment.account_id,
      payment.region,
      payment.currency,
      rateBps,
      paidBaseMinor.toString(),
      commissionMinor.toString(),
      payment.paid_at ?? null,
      freezeDays,
    ],
  );

  await connection.query(
    `UPDATE affiliate_partners
     SET pending_minor = pending_minor + $1, updated_at = statement_timestamp()
     WHERE id = $2`,
    [commissionMinor.toString(), partner.id],
  );

  return created;
}

export async function reverseAffiliateCommissionOnRefund(connection, {
  paymentOrderId,
  refundAmountMinor,
  idempotencyKey,
}) {
  const refundDelta = BigInt(refundAmountMinor);
  if (!paymentOrderId || refundDelta <= 0n || !idempotencyKey) return null;

  const { rows: [commission] } = await connection.query(
    'SELECT * FROM affiliate_commissions WHERE payment_order_id = $1 FOR UPDATE',
    [paymentOrderId],
  );
  if (!commission) return null;

  const ledgerKey = `affiliate:clawback:${idempotencyKey}`;
  const { rowCount: duplicateLedger } = await connection.query(
    'SELECT 1 FROM affiliate_ledger_entries WHERE idempotency_key = $1',
    [ledgerKey],
  );
  if (duplicateLedger) return null;

  const paidBase = BigInt(commission.paid_base_minor);
  const prevRefundedBase = BigInt(commission.refunded_base_minor);
  const nextRefundedBase = prevRefundedBase + refundDelta > paidBase
    ? paidBase
    : prevRefundedBase + refundDelta;
  const netRetainedBase = paidBase - nextRefundedBase;
  const targetCommission = computeCommissionMinor(netRetainedBase, Number(commission.rate_bps));
  const currentEffective = BigInt(commission.effective_commission_minor);
  const clawbackMinor = currentEffective > targetCommission ? currentEffective - targetCommission : 0n;
  const nextReversedMinor = BigInt(commission.initial_commission_minor) - targetCommission;

  const { rows: [partner] } = await connection.query(
    'SELECT * FROM affiliate_partners WHERE id = $1 FOR UPDATE',
    [commission.partner_id],
  );
  if (!partner) throw new Error('Affiliate partner missing for commission');

  if (commission.status === 'pending') {
    const prevPending = BigInt(partner.pending_minor);
    if (prevPending < clawbackMinor) {
      throw new Error('Affiliate pending balance underflow on refund clawback');
    }
    const nextPending = prevPending - clawbackMinor;
    const nextStatus = targetCommission === 0n ? 'reversed' : 'pending';

    const { rows: [updatedCommission] } = await connection.query(
      `UPDATE affiliate_commissions
       SET refunded_base_minor = $2,
           effective_commission_minor = $3,
           reversed_commission_minor = $4,
           status = $5,
           updated_at = statement_timestamp()
       WHERE id = $1
       RETURNING *`,
      [
        commission.id,
        nextRefundedBase.toString(),
        targetCommission.toString(),
        nextReversedMinor.toString(),
        nextStatus,
      ],
    );

    await connection.query(
      `UPDATE affiliate_partners
       SET pending_minor = $2, updated_at = statement_timestamp()
       WHERE id = $1`,
      [partner.id, nextPending.toString()],
    );

    return { outcome: 'pending_reduced', clawbackMinor, commission: updatedCommission };
  }

  // Already settled (or partially_reversed / reversed after settlement)
  const nextStatus = targetCommission === 0n ? 'reversed' : 'partially_reversed';
  const { rows: [updatedCommission] } = await connection.query(
    `UPDATE affiliate_commissions
     SET refunded_base_minor = $2,
         effective_commission_minor = $3,
         reversed_commission_minor = $4,
         status = $5,
         updated_at = statement_timestamp()
     WHERE id = $1
     RETURNING *`,
    [
      commission.id,
      nextRefundedBase.toString(),
      targetCommission.toString(),
      nextReversedMinor.toString(),
      nextStatus,
    ],
  );

  if (clawbackMinor === 0n) {
    return { outcome: 'settled_unchanged', clawbackMinor: 0n, commission: updatedCommission };
  }

  const availBefore = BigInt(partner.available_minor);
  const deducted = availBefore < clawbackMinor ? availBefore : clawbackMinor;
  const shortfall = clawbackMinor - deducted;
  const nextAvailable = availBefore - deducted;
  const nextArrears = BigInt(partner.arrears_minor) + shortfall;
  const nextClawedBack = BigInt(partner.clawed_back_minor) + clawbackMinor;

  await connection.query(
    `UPDATE affiliate_partners
     SET available_minor = $2,
         arrears_minor = $3,
         clawed_back_minor = $4,
         updated_at = statement_timestamp()
     WHERE id = $1`,
    [partner.id, nextAvailable.toString(), nextArrears.toString(), nextClawedBack.toString()],
  );

  await connection.query(
    `INSERT INTO affiliate_ledger_entries (
       id, partner_id, region, currency, entry_type, delta_minor,
       available_after_minor, withdrawing_after_minor, arrears_after_minor,
       ref_type, ref_id, idempotency_key
     ) VALUES ($1, $2, $3, $4, 'commission_clawback', $5, $6, $7, $8, 'affiliate_commission', $9, $10)`,
    [
      randomUUID(),
      partner.id,
      commission.region,
      commission.currency,
      (-clawbackMinor).toString(),
      nextAvailable.toString(),
      partner.withdrawing_minor,
      nextArrears.toString(),
      commission.id,
      ledgerKey,
    ],
  );

  return {
    outcome: shortfall > 0n ? 'settled_arrears_recorded' : 'settled_deducted',
    clawbackMinor,
    commission: updatedCommission,
  };
}

export async function settleMaturedAffiliateCommissions(pool, { limit = 50 } = {}) {
  const { rows: due } = await pool.query(
    `SELECT c.id
     FROM affiliate_commissions c
     WHERE c.status = 'pending'
       AND c.settle_after <= statement_timestamp()
       AND NOT EXISTS (
         SELECT 1 FROM refund_requests r
         WHERE r.payment_order_id = c.payment_order_id
           AND r.status IN ('processing', 'abnormal')
       )
     ORDER BY c.settle_after ASC, c.id ASC
     LIMIT $1`,
    [limit],
  );

  let settled = 0;
  for (const candidate of due) {
    const didSettle = await transaction(pool, async (connection) => {
      const { rows: [commission] } = await connection.query(
        `SELECT * FROM affiliate_commissions
         WHERE id = $1 AND status = 'pending' AND settle_after <= statement_timestamp()
         FOR UPDATE`,
        [candidate.id],
      );
      if (!commission) return false;

      const { rowCount: inFlightRefund } = await connection.query(
        `SELECT 1 FROM refund_requests
         WHERE payment_order_id = $1 AND status IN ('processing', 'abnormal')`,
        [commission.payment_order_id],
      );
      if (inFlightRefund > 0) return false;

      const { rows: [partner] } = await connection.query(
        'SELECT * FROM affiliate_partners WHERE id = $1 FOR UPDATE',
        [commission.partner_id],
      );
      if (!partner) throw new Error('Affiliate partner missing during settlement');

      const effective = BigInt(commission.effective_commission_minor);
      const prevPending = BigInt(partner.pending_minor);
      if (prevPending < effective) {
        throw new Error('Affiliate pending balance underflow during settlement');
      }
      const nextPending = prevPending - effective;

      if (effective === 0n) {
        await connection.query(
          `UPDATE affiliate_commissions
           SET status = 'reversed', settled_at = statement_timestamp(), updated_at = statement_timestamp()
           WHERE id = $1`,
          [commission.id],
        );
        await connection.query(
          `UPDATE affiliate_partners SET pending_minor = $2, updated_at = statement_timestamp() WHERE id = $1`,
          [partner.id, nextPending.toString()],
        );
        return true;
      }

      const prevArrears = BigInt(partner.arrears_minor);
      const offset = prevArrears < effective ? prevArrears : effective;
      const addedAvailable = effective - offset;
      const nextArrears = prevArrears - offset;
      const nextAvailable = BigInt(partner.available_minor) + addedAvailable;
      const nextSettledEarned = BigInt(partner.settled_earned_minor) + effective;
      const nextStatus = BigInt(commission.refunded_base_minor) > 0n ? 'partially_reversed' : 'settled';

      await connection.query(
        `UPDATE affiliate_commissions
         SET status = $2, settled_at = statement_timestamp(), updated_at = statement_timestamp()
         WHERE id = $1`,
        [commission.id, nextStatus],
      );

      await connection.query(
        `UPDATE affiliate_partners
         SET pending_minor = $2,
             available_minor = $3,
             arrears_minor = $4,
             settled_earned_minor = $5,
             updated_at = statement_timestamp()
         WHERE id = $1`,
        [
          partner.id,
          nextPending.toString(),
          nextAvailable.toString(),
          nextArrears.toString(),
          nextSettledEarned.toString(),
        ],
      );

      await connection.query(
        `INSERT INTO affiliate_ledger_entries (
           id, partner_id, region, currency, entry_type, delta_minor,
           available_after_minor, withdrawing_after_minor, arrears_after_minor,
           ref_type, ref_id, idempotency_key
         ) VALUES ($1, $2, $3, $4, 'commission_settle', $5, $6, $7, $8, 'affiliate_commission', $9, $10)`,
        [
          randomUUID(),
          partner.id,
          commission.region,
          commission.currency,
          effective.toString(),
          nextAvailable.toString(),
          partner.withdrawing_minor,
          nextArrears.toString(),
          commission.id,
          `affiliate:settle:${commission.id}`,
        ],
      );

      return true;
    });

    if (didSettle) settled += 1;
  }

  return { settled };
}

export async function savePartnerPayoutMethod(pool, {
  userId,
  region,
  currency,
  channel,
  recipientName,
  accountIdentifier,
  qrImage, // optional for alipay, mandatory on initial creation for wechat
  setAsDefault = true,
}) {
  if (!['wechat', 'alipay'].includes(channel)) {
    throw new BillingError('invalid_payout_channel', 400);
  }
  const cleanRecipient = cleanText(recipientName, 80, 'invalid_recipient_name');
  const cleanIdentifier = cleanText(accountIdentifier, 160, 'invalid_account_identifier');
  const normalizedQr = qrImage ? await normalizePayoutQrInput(qrImage) : null;

  return transaction(pool, async (connection) => {
    await connection.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 71))', [userId]);
    let { rows: [partner] } = await connection.query(
      'SELECT * FROM affiliate_partners WHERE user_id = $1 FOR UPDATE',
      [userId],
    );

    if (!partner) {
      let created = null;
      for (let attempt = 0; attempt < 12; attempt += 1) {
        const candidateCode = generateReferralCode(8);
        const { rows: [inserted] } = await connection.query(
          `INSERT INTO affiliate_partners (
             id, user_id, referral_code, commission_rate_bps, status,
             default_payout_channel, region, currency
           ) VALUES ($1, $2, $3, $4, 'active', $5, $6, $7)
           ON CONFLICT (referral_code) DO NOTHING
           RETURNING *`,
          [randomUUID(), userId, candidateCode, DEFAULT_COMMISSION_RATE_BPS, channel, region, currency],
        );
        if (inserted) {
          created = inserted;
          break;
        }
      }
      if (!created) throw new BillingError('referral_code_generation_failed', 503);
      partner = created;
    }

    const { rows: [existingMethod] } = await connection.query(
      `SELECT channel, (qr_image_bytes IS NOT NULL) AS has_qr
       FROM affiliate_payout_methods
       WHERE partner_id = $1 AND channel = $2`,
      [partner.id, channel],
    );

    if (channel === 'wechat' && !normalizedQr && !existingMethod?.has_qr) {
      throw new BillingError('wechat_qr_required', 400);
    }

    if (normalizedQr) {
      await connection.query(
        `INSERT INTO affiliate_payout_methods (
           partner_id, channel, recipient_name, account_identifier, qr_image_bytes, qr_content_type, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, statement_timestamp())
         ON CONFLICT (partner_id, channel) DO UPDATE SET
           recipient_name = EXCLUDED.recipient_name,
           account_identifier = EXCLUDED.account_identifier,
           qr_image_bytes = EXCLUDED.qr_image_bytes,
           qr_content_type = EXCLUDED.qr_content_type,
           updated_at = statement_timestamp()`,
        [partner.id, channel, cleanRecipient, cleanIdentifier, normalizedQr.bytes, normalizedQr.contentType],
      );
    } else {
      await connection.query(
        `INSERT INTO affiliate_payout_methods (
           partner_id, channel, recipient_name, account_identifier, updated_at
         ) VALUES ($1, $2, $3, $4, statement_timestamp())
         ON CONFLICT (partner_id, channel) DO UPDATE SET
           recipient_name = EXCLUDED.recipient_name,
           account_identifier = EXCLUDED.account_identifier,
           updated_at = statement_timestamp()`,
        [partner.id, channel, cleanRecipient, cleanIdentifier],
      );
    }

    if (setAsDefault || !partner.default_payout_channel) {
      const { rows: [updatedPartner] } = await connection.query(
        `UPDATE affiliate_partners
         SET default_payout_channel = $2, updated_at = statement_timestamp()
         WHERE id = $1
         RETURNING *`,
        [partner.id, channel],
      );
      partner = updatedPartner;
    } else if (partner.default_payout_channel === channel) {
      const { rows: configuredMethods } = await connection.query(
        `SELECT channel, recipient_name, account_identifier,
                (qr_image_bytes IS NOT NULL) AS has_qr, updated_at
         FROM affiliate_payout_methods
         WHERE partner_id = $1
         ORDER BY channel ASC`,
        [partner.id],
      );
      const fallback = configuredMethods.find((m) => m.channel !== channel);
      if (fallback) {
        const { rows: [updatedPartner] } = await connection.query(
          `UPDATE affiliate_partners
           SET default_payout_channel = $2, updated_at = statement_timestamp()
           WHERE id = $1
           RETURNING *`,
          [partner.id, fallback.channel],
        );
        partner = updatedPartner;
      }
    }

    return partner;
  });
}

export async function savePartnerQrAvatar(pool, {
  userId,
  avatarImage = null,
  useProfileAvatar = false,
}) {
  const { rows: [partner] } = await pool.query(
    'SELECT * FROM affiliate_partners WHERE user_id = $1',
    [userId],
  );
  if (!partner) {
    throw new BillingError('partner_not_found', 404);
  }

  let normalized;
  if (useProfileAvatar) {
    const { rows: [user] } = await pool.query(
      'SELECT avatar_bytes FROM users WHERE id = $1',
      [userId],
    );
    if (!user?.avatar_bytes) {
      throw new BillingError('profile_avatar_not_found', 404);
    }
    normalized = await normalizePartnerQrAvatarBytes(Buffer.from(user.avatar_bytes));
  } else {
    normalized = await normalizePartnerQrAvatarInput(avatarImage);
  }

  await pool.query(
    `UPDATE affiliate_partners
     SET qr_avatar_bytes = $2, qr_avatar_content_type = $3, updated_at = statement_timestamp()
     WHERE id = $1`,
    [partner.id, normalized.bytes, normalized.contentType],
  );
}

export async function deletePartnerQrAvatar(pool, { userId }) {
  const { rows: [partner] } = await pool.query(
    'SELECT * FROM affiliate_partners WHERE user_id = $1',
    [userId],
  );
  if (!partner) {
    throw new BillingError('partner_not_found', 404);
  }
  await pool.query(
    `UPDATE affiliate_partners
     SET qr_avatar_bytes = NULL, qr_avatar_content_type = NULL, updated_at = statement_timestamp()
     WHERE id = $1`,
    [partner.id],
  );
}

function serializePartnerRow(partner, origin) {
  const netSettledEarned = BigInt(partner.settled_earned_minor) - BigInt(partner.clawed_back_minor);
  const totalEstimatedEarned = netSettledEarned + BigInt(partner.pending_minor);
  const canWithdraw = partner.status === 'active'
    && BigInt(partner.arrears_minor) === 0n
    && BigInt(partner.available_minor) >= MIN_WITHDRAWAL_MINOR;

  const shareUrl = origin ? new URL(`/r/${partner.referral_code}`, origin).href : `/r/${partner.referral_code}`;
  const registerUrl = origin
    ? new URL(`/register?ref=${partner.referral_code}`, origin).href
    : `/register?ref=${partner.referral_code}`;
  const hasQrAvatar = Boolean(partner.qr_avatar_bytes && partner.qr_avatar_bytes.length > 0);
  const qrAvatarDataUrl = hasQrAvatar
    ? `data:${partner.qr_avatar_content_type || 'image/png'};base64,${Buffer.from(partner.qr_avatar_bytes).toString('base64')}`
    : null;

  return {
    id: partner.id,
    userId: partner.user_id,
    referralCode: partner.referral_code,
    shareUrl,
    registerUrl,
    hasQrAvatar,
    qrAvatarDataUrl,
    commissionRateBps: Number(partner.commission_rate_bps),
    freezeDays: COMMISSION_FREEZE_DAYS,
    minWithdrawalMinor: MIN_WITHDRAWAL_MINOR.toString(),
    status: partner.status,
    defaultPayoutChannel: partner.default_payout_channel,
    region: partner.region,
    currency: partner.currency,
    pendingMinor: BigInt(partner.pending_minor).toString(),
    availableMinor: BigInt(partner.available_minor).toString(),
    withdrawingMinor: BigInt(partner.withdrawing_minor).toString(),
    arrearsMinor: BigInt(partner.arrears_minor).toString(),
    settledEarnedMinor: BigInt(partner.settled_earned_minor).toString(),
    clawedBackMinor: BigInt(partner.clawed_back_minor).toString(),
    netSettledEarnedMinor: netSettledEarned.toString(),
    totalEarnedMinor: totalEstimatedEarned.toString(),
    totalWithdrawnMinor: BigInt(partner.total_withdrawn_minor).toString(),
    canWithdraw,
    createdAt: partner.created_at,
    updatedAt: partner.updated_at,
  };
}

export async function readPartnerOverview(pool, { userId, origin, region, currency }) {
  const { rows: [partner] } = await pool.query(
    'SELECT * FROM affiliate_partners WHERE user_id = $1',
    [userId],
  );
  if (!partner) {
    return {
      isPartner: false,
      program: {
        commissionRateBps: DEFAULT_COMMISSION_RATE_BPS,
        freezeDays: COMMISSION_FREEZE_DAYS,
        minWithdrawalMinor: MIN_WITHDRAWAL_MINOR.toString(),
        supportedChannels: ['wechat', 'alipay'],
        region,
        currency,
      },
      partner: null,
      payoutMethods: [],
      stats: { referredUsers: 0, payingUsers: 0, pendingWithdrawals: 0 },
    };
  }

  const [{ rows: methods }, { rows: [stats] }] = await Promise.all([
    pool.query(
      `SELECT channel, recipient_name, account_identifier,
              (qr_image_bytes IS NOT NULL) AS has_qr, updated_at
       FROM affiliate_payout_methods
       WHERE partner_id = $1
       ORDER BY channel ASC`,
      [partner.id],
    ),
    pool.query(
      `SELECT
         (SELECT count(*)::int FROM affiliate_referrals WHERE partner_id = $1) AS referred_users,
         (SELECT count(DISTINCT referred_user_id)::int
          FROM affiliate_commissions
          WHERE partner_id = $1 AND effective_commission_minor > 0) AS paying_users,
         (SELECT count(*)::int FROM affiliate_withdrawals WHERE partner_id = $1 AND status = 'pending') AS pending_withdrawals`,
      [partner.id],
    ),
  ]);

  return {
    isPartner: true,
    program: {
      commissionRateBps: Number(partner.commission_rate_bps),
      freezeDays: COMMISSION_FREEZE_DAYS,
      minWithdrawalMinor: MIN_WITHDRAWAL_MINOR.toString(),
      supportedChannels: ['wechat', 'alipay'],
      region: partner.region,
      currency: partner.currency,
    },
    partner: serializePartnerRow(partner, origin),
    payoutMethods: methods.map((m) => ({
      channel: m.channel,
      recipientName: m.recipient_name,
      accountIdentifier: m.account_identifier,
      hasQr: Boolean(m.has_qr),
      qrUrl: m.has_qr ? `/api/partner/payout-methods/${m.channel}/qr?v=${new Date(m.updated_at).getTime()}` : null,
      updatedAt: m.updated_at,
    })),
    stats: {
      referredUsers: stats?.referred_users ?? 0,
      payingUsers: stats?.paying_users ?? 0,
      pendingWithdrawals: stats?.pending_withdrawals ?? 0,
    },
  };
}

export async function listPartnerReferralsAndProducts(pool, userId, { limit = 100 } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 200);
  const { rows: [partner] } = await pool.query(
    'SELECT * FROM affiliate_partners WHERE user_id = $1',
    [userId],
  );
  if (!partner) {
    return { referrals: [], productStats: [] };
  }

  const [{ rows: refRows }, { rows: prodRows }] = await Promise.all([
    pool.query(
      `SELECT r.referred_user_id, r.attribution_source, r.bound_at,
              u.name AS user_name, u.email AS user_email, u.phone AS user_phone,
              COUNT(c.id)::int AS order_count,
              COALESCE(SUM(c.paid_base_minor), 0)::text AS total_paid_base_minor,
              COALESCE(SUM(c.refunded_base_minor), 0)::text AS total_refunded_base_minor,
              COALESCE(SUM(c.effective_commission_minor), 0)::text AS effective_commission_minor,
              COALESCE(SUM(CASE WHEN c.status = 'pending' THEN c.effective_commission_minor ELSE 0 END), 0)::text AS pending_commission_minor,
              COALESCE(SUM(CASE WHEN c.status IN ('settled', 'partially_reversed') THEN c.effective_commission_minor ELSE 0 END), 0)::text AS settled_commission_minor,
              MAX(COALESCE(p.paid_at, c.created_at)) AS last_recharge_at,
              ARRAY_REMOVE(ARRAY_AGG(DISTINCT COALESCE(da.name, ca.name, CASE WHEN c.id IS NOT NULL THEN '归一共享钱包' ELSE NULL END)), NULL) AS recharged_app_names
       FROM affiliate_referrals r
       JOIN users u ON u.id = r.referred_user_id
       LEFT JOIN affiliate_commissions c ON c.partner_id = r.partner_id AND c.referred_user_id = r.referred_user_id
       LEFT JOIN payment_orders p ON p.id = c.payment_order_id
       LEFT JOIN apps da ON da.id = p.device_app_id
       LEFT JOIN apps ca ON ca.id = CASE
         WHEN (p.pending_checkout_json->>'appId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         THEN (p.pending_checkout_json->>'appId')::uuid
         ELSE NULL
       END
       WHERE r.partner_id = $1
       GROUP BY r.referred_user_id, r.attribution_source, r.bound_at, u.name, u.email, u.phone
       ORDER BY r.bound_at DESC, r.referred_user_id ASC
       LIMIT $2`,
      [partner.id, safeLimit],
    ),
    pool.query(
      `SELECT COALESCE(da.id, ca.id) AS app_id,
              COUNT(c.id)::int AS order_count,
              COUNT(DISTINCT c.referred_user_id)::int AS paying_users,
              COALESCE(SUM(c.paid_base_minor - c.refunded_base_minor), 0)::text AS net_recharge_minor,
              COALESCE(SUM(c.effective_commission_minor), 0)::text AS effective_commission_minor
       FROM affiliate_commissions c
       JOIN payment_orders p ON p.id = c.payment_order_id
       LEFT JOIN apps da ON da.id = p.device_app_id
       LEFT JOIN apps ca ON ca.id = CASE
         WHEN (p.pending_checkout_json->>'appId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         THEN (p.pending_checkout_json->>'appId')::uuid
         ELSE NULL
       END
       WHERE c.partner_id = $1 AND c.effective_commission_minor > 0
       GROUP BY COALESCE(da.id, ca.id)`,
      [partner.id],
    ),
  ]);

  const currency = partner.currency || 'CNY';
  const referrals = refRows.map((row, idx) => {
    const paidBase = BigInt(row.total_paid_base_minor ?? '0');
    const refundedBase = BigInt(row.total_refunded_base_minor ?? '0');
    const netRecharge = paidBase > refundedBase ? paidBase - refundedBase : 0n;
    const orderCount = Number(row.order_count ?? 0);
    const conversionStatus = orderCount === 0
      ? 'registered'
      : netRecharge > 0n
        ? 'converted'
        : 'refunded';

    return {
      key: `${String(row.referred_user_id).slice(0, 8)}-${idx}`,
      referredUserMasked: maskReferredUser({
        id: row.referred_user_id,
        name: row.user_name,
        email: row.user_email,
        phone: row.user_phone,
      }),
      attributionSource: row.attribution_source,
      boundAt: row.bound_at,
      conversionStatus,
      orderCount,
      currency,
      totalPaidBaseMinor: paidBase.toString(),
      totalRefundedBaseMinor: refundedBase.toString(),
      netRechargeMinor: netRecharge.toString(),
      effectiveCommissionMinor: BigInt(row.effective_commission_minor ?? '0').toString(),
      pendingCommissionMinor: BigInt(row.pending_commission_minor ?? '0').toString(),
      settledCommissionMinor: BigInt(row.settled_commission_minor ?? '0').toString(),
      lastRechargeAt: row.last_recharge_at ?? null,
      rechargedAppNames: Array.isArray(row.recharged_app_names) ? row.recharged_app_names : [],
    };
  });

  const productStats = prodRows.map((row) => ({
    appId: row.app_id ?? null,
    orderCount: Number(row.order_count ?? 0),
    payingUsers: Number(row.paying_users ?? 0),
    currency,
    netRechargeMinor: BigInt(row.net_recharge_minor ?? '0').toString(),
    effectiveCommissionMinor: BigInt(row.effective_commission_minor ?? '0').toString(),
  }));

  return { referrals, productStats };
}

export async function listPartnerCommissions(pool, userId, { limit = 50 } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const { rows: [partner] } = await pool.query(
    'SELECT id FROM affiliate_partners WHERE user_id = $1',
    [userId],
  );
  if (!partner) return [];

  const { rows } = await pool.query(
    `SELECT c.*, u.name AS user_name, u.email AS user_email, u.phone AS user_phone,
            p.provider AS payment_provider, p.paid_at AS payment_paid_at,
            p.device_app_id, p.pending_checkout_json,
            COALESCE(da.name, ca.name) AS source_app_name,
            COALESCE(da.id, ca.id) AS source_app_id
     FROM affiliate_commissions c
     JOIN users u ON u.id = c.referred_user_id
     JOIN payment_orders p ON p.id = c.payment_order_id
     LEFT JOIN apps da ON da.id = p.device_app_id
     LEFT JOIN apps ca ON ca.id = CASE
       WHEN (p.pending_checkout_json->>'appId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       THEN (p.pending_checkout_json->>'appId')::uuid
       ELSE NULL
     END
     WHERE c.partner_id = $1
     ORDER BY c.created_at DESC, c.id DESC
     LIMIT $2`,
    [partner.id, safeLimit],
  );

  return rows.map((row) => ({
    id: row.id,
    paymentOrderId: row.payment_order_id,
    sourceAppId: row.source_app_id ?? null,
    sourceAppName: row.source_app_name ?? '归一共享钱包',
    referredUserMasked: maskReferredUser({
      id: row.referred_user_id,
      name: row.user_name,
      email: row.user_email,
      phone: row.user_phone,
    }),
    paymentProvider: row.payment_provider,
    currency: row.currency,
    rateBps: Number(row.rate_bps),
    paidBaseMinor: BigInt(row.paid_base_minor).toString(),
    refundedBaseMinor: BigInt(row.refunded_base_minor).toString(),
    initialCommissionMinor: BigInt(row.initial_commission_minor).toString(),
    effectiveCommissionMinor: BigInt(row.effective_commission_minor).toString(),
    reversedCommissionMinor: BigInt(row.reversed_commission_minor).toString(),
    status: row.status,
    settleAfter: row.settle_after,
    settledAt: row.settled_at,
    paidAt: row.payment_paid_at ?? row.created_at,
    createdAt: row.created_at,
  }));
}

export async function listPartnerWithdrawals(pool, userId, { limit = 50 } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const { rows: [partner] } = await pool.query(
    'SELECT id FROM affiliate_partners WHERE user_id = $1',
    [userId],
  );
  if (!partner) return [];

  const { rows } = await pool.query(
    `SELECT id, withdrawal_no, amount_minor, currency, payout_channel,
            snapshot_recipient_name, snapshot_account_identifier,
            status, payout_reference, admin_note, processed_at, created_at
     FROM affiliate_withdrawals
     WHERE partner_id = $1
     ORDER BY created_at DESC, id DESC
     LIMIT $2`,
    [partner.id, safeLimit],
  );

  return rows.map((row) => ({
    id: row.id,
    withdrawalNo: row.withdrawal_no,
    amountMinor: BigInt(row.amount_minor).toString(),
    currency: row.currency,
    payoutChannel: row.payout_channel,
    recipientName: row.snapshot_recipient_name,
    accountIdentifierMasked: maskPayoutIdentifier(row.snapshot_account_identifier),
    status: row.status,
    payoutReference: row.payout_reference,
    adminNote: row.admin_note,
    processedAt: row.processed_at,
    createdAt: row.created_at,
  }));
}

export async function createPartnerWithdrawal(pool, {
  userId,
  channel,
  amountMinor, // optional; defaults to full available_minor
}) {
  if (channel !== undefined && !['wechat', 'alipay'].includes(channel)) {
    throw new BillingError('invalid_payout_channel', 400);
  }
  const requestedAmount = amountMinor === undefined || amountMinor === null || amountMinor === ''
    ? null
    : parseAmountMinor(amountMinor);
  if (amountMinor !== undefined && amountMinor !== null && amountMinor !== '' && !requestedAmount) {
    throw new BillingError('invalid_withdrawal_amount', 400);
  }

  return transaction(pool, async (connection) => {
    const { rows: [partner] } = await connection.query(
      'SELECT * FROM affiliate_partners WHERE user_id = $1 FOR UPDATE',
      [userId],
    );
    if (!partner) throw new BillingError('partner_not_found', 404);
    if (partner.status !== 'active') throw new BillingError('partner_suspended', 403);
    if (BigInt(partner.arrears_minor) > 0n) throw new BillingError('partner_has_clawback_arrears', 409);

    const { rowCount: existingPending } = await connection.query(
      "SELECT 1 FROM affiliate_withdrawals WHERE partner_id = $1 AND status = 'pending'",
      [partner.id],
    );
    if (existingPending > 0) throw new BillingError('withdrawal_already_pending', 409);

    const available = BigInt(partner.available_minor);
    const amount = requestedAmount ?? available;
    if (amount < MIN_WITHDRAWAL_MINOR) {
      throw new BillingError('withdrawal_below_minimum', 409, {
        minWithdrawalMinor: MIN_WITHDRAWAL_MINOR.toString(),
      });
    }
    if (amount > available) {
      throw new BillingError('insufficient_available_commission', 409);
    }

    const chosenChannel = channel ?? partner.default_payout_channel;
    if (!chosenChannel) throw new BillingError('payout_method_required', 409);

    const { rows: [method] } = await connection.query(
      'SELECT * FROM affiliate_payout_methods WHERE partner_id = $1 AND channel = $2',
      [partner.id, chosenChannel],
    );
    if (!method) throw new BillingError('payout_method_not_configured', 409);
    if (chosenChannel === 'wechat' && !method.qr_image_bytes) {
      throw new BillingError('wechat_qr_required', 409);
    }

    const nextAvailable = available - amount;
    const nextWithdrawing = BigInt(partner.withdrawing_minor) + amount;
    const id = randomUUID();
    const no = withdrawalNo();

    const { rows: [withdrawal] } = await connection.query(
      `INSERT INTO affiliate_withdrawals (
         id, withdrawal_no, partner_id, region, currency, amount_minor,
         payout_channel, snapshot_recipient_name, snapshot_account_identifier,
         snapshot_qr_image_bytes, snapshot_qr_content_type, status
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'pending')
       RETURNING id, withdrawal_no, amount_minor, currency, payout_channel,
                 snapshot_recipient_name, snapshot_account_identifier, status, created_at`,
      [
        id,
        no,
        partner.id,
        partner.region,
        partner.currency,
        amount.toString(),
        chosenChannel,
        method.recipient_name,
        method.account_identifier,
        method.qr_image_bytes,
        method.qr_content_type,
      ],
    );

    await connection.query(
      `UPDATE affiliate_partners
       SET available_minor = $2, withdrawing_minor = $3, updated_at = statement_timestamp()
       WHERE id = $1`,
      [partner.id, nextAvailable.toString(), nextWithdrawing.toString()],
    );

    await connection.query(
      `INSERT INTO affiliate_ledger_entries (
         id, partner_id, region, currency, entry_type, delta_minor,
         available_after_minor, withdrawing_after_minor, arrears_after_minor,
         ref_type, ref_id, idempotency_key
       ) VALUES ($1, $2, $3, $4, 'withdrawal_lock', 0, $5, $6, $7, 'affiliate_withdrawal', $8, $9)`,
      [
        randomUUID(),
        partner.id,
        partner.region,
        partner.currency,
        nextAvailable.toString(),
        nextWithdrawing.toString(),
        partner.arrears_minor,
        id,
        `affiliate:withdrawal:${id}:lock`,
      ],
    );

    return {
      id: withdrawal.id,
      withdrawalNo: withdrawal.withdrawal_no,
      amountMinor: BigInt(withdrawal.amount_minor).toString(),
      currency: withdrawal.currency,
      payoutChannel: withdrawal.payout_channel,
      recipientName: withdrawal.snapshot_recipient_name,
      accountIdentifierMasked: maskPayoutIdentifier(withdrawal.snapshot_account_identifier),
      status: withdrawal.status,
      createdAt: withdrawal.created_at,
    };
  });
}

export async function readAdminAffiliateSummary(pool, { region, currency }) {
  const { rows: [summary] } = await pool.query(
    `SELECT
       (SELECT count(*)::int FROM affiliate_partners WHERE region = $1 AND currency = $2) AS partner_count,
       (SELECT count(*)::int FROM affiliate_partners WHERE region = $1 AND currency = $2 AND commission_rate_bps <> $3) AS custom_rate_partner_count,
       (SELECT count(*)::int FROM affiliate_referrals r
        JOIN affiliate_partners p ON p.id = r.partner_id
        WHERE p.region = $1 AND p.currency = $2) AS referred_user_count,
       (SELECT count(*)::int FROM affiliate_withdrawals
        WHERE region = $1 AND currency = $2 AND status = 'pending') AS pending_withdrawal_count,
       COALESCE((SELECT sum(amount_minor) FROM affiliate_withdrawals
        WHERE region = $1 AND currency = $2 AND status = 'pending'), 0)::bigint AS pending_withdrawal_minor,
       COALESCE((SELECT sum(pending_minor) FROM affiliate_partners
        WHERE region = $1 AND currency = $2), 0)::bigint AS total_pending_commission_minor,
       COALESCE((SELECT sum(available_minor) FROM affiliate_partners
        WHERE region = $1 AND currency = $2), 0)::bigint AS total_available_commission_minor,
       COALESCE((SELECT sum(total_withdrawn_minor) FROM affiliate_partners
        WHERE region = $1 AND currency = $2), 0)::bigint AS total_withdrawn_minor,
       COALESCE((SELECT sum(arrears_minor) FROM affiliate_partners
        WHERE region = $1 AND currency = $2), 0)::bigint AS total_arrears_minor`,
    [region, currency, DEFAULT_COMMISSION_RATE_BPS],
  );

  return {
    region,
    currency,
    defaultCommissionRateBps: DEFAULT_COMMISSION_RATE_BPS,
    partnerCount: summary?.partner_count ?? 0,
    customRatePartnerCount: summary?.custom_rate_partner_count ?? 0,
    referredUserCount: summary?.referred_user_count ?? 0,
    pendingWithdrawalCount: summary?.pending_withdrawal_count ?? 0,
    pendingWithdrawalMinor: (summary?.pending_withdrawal_minor ?? 0n).toString(),
    totalPendingCommissionMinor: (summary?.total_pending_commission_minor ?? 0n).toString(),
    totalAvailableCommissionMinor: (summary?.total_available_commission_minor ?? 0n).toString(),
    totalWithdrawnMinor: (summary?.total_withdrawn_minor ?? 0n).toString(),
    totalArrearsMinor: (summary?.total_arrears_minor ?? 0n).toString(),
  };
}

export async function listAdminAffiliateWithdrawals(pool, { status = 'all', limit = 100 } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 200);
  const filterStatus = ['pending', 'paid', 'rejected'].includes(status) ? status : null;
  const params = filterStatus ? [filterStatus, safeLimit] : [safeLimit];
  const whereSql = filterStatus ? 'WHERE w.status = $1' : '';
  const limitPlaceholder = filterStatus ? '$2' : '$1';

  const { rows } = await pool.query(
    `SELECT w.id, w.withdrawal_no, w.partner_id, w.amount_minor, w.currency, w.payout_channel,
            w.snapshot_recipient_name, w.snapshot_account_identifier,
            (w.snapshot_qr_image_bytes IS NOT NULL) AS has_qr,
            w.status, w.payout_reference, w.admin_note, w.processed_by, w.processed_at, w.created_at,
            p.referral_code, p.status AS partner_status, p.arrears_minor AS partner_arrears_minor,
            p.available_minor AS partner_available_minor,
            u.id AS user_id, u.name AS user_name, u.email AS user_email, u.phone AS user_phone
     FROM affiliate_withdrawals w
     JOIN affiliate_partners p ON p.id = w.partner_id
     JOIN users u ON u.id = p.user_id
     ${whereSql}
     ORDER BY CASE WHEN w.status = 'pending' THEN 0 ELSE 1 END ASC, w.created_at DESC, w.id DESC
     LIMIT ${limitPlaceholder}`,
    params,
  );

  return rows.map((row) => ({
    id: row.id,
    withdrawalNo: row.withdrawal_no,
    partnerId: row.partner_id,
    referralCode: row.referral_code,
    partnerStatus: row.partner_status,
    partnerArrearsMinor: BigInt(row.partner_arrears_minor).toString(),
    partnerAvailableMinor: BigInt(row.partner_available_minor).toString(),
    hasArrearsAlert: row.status === 'pending' && BigInt(row.partner_arrears_minor) > 0n,
    partnerUser: {
      id: row.user_id,
      name: row.user_name,
      email: row.user_email,
      phone: row.user_phone ?? '',
    },
    amountMinor: BigInt(row.amount_minor).toString(),
    currency: row.currency,
    payoutChannel: row.payout_channel,
    recipientName: row.snapshot_recipient_name,
    accountIdentifier: row.snapshot_account_identifier,
    hasQr: Boolean(row.has_qr),
    qrUrl: row.has_qr ? `/api/admin/affiliates/withdrawals/${row.id}/qr` : null,
    status: row.status,
    payoutReference: row.payout_reference,
    adminNote: row.admin_note,
    processedBy: row.processed_by,
    processedAt: row.processed_at,
    createdAt: row.created_at,
  }));
}

export async function markAffiliateWithdrawalPaid(pool, {
  withdrawalId,
  operatorUserId,
  payoutReference = '',
  adminNote = '',
}) {
  if (!isUuid(withdrawalId)) throw new BillingError('invalid_withdrawal', 400);
  const cleanRef = typeof payoutReference === 'string' && !payoutReference.includes('\0')
    ? payoutReference.trim().slice(0, 160)
    : '';
  const cleanNote = typeof adminNote === 'string' && !adminNote.includes('\0')
    ? adminNote.trim().slice(0, 500)
    : '';

  return transaction(pool, async (connection) => {
    const { rows: [withdrawal] } = await connection.query(
      'SELECT * FROM affiliate_withdrawals WHERE id = $1 FOR UPDATE',
      [withdrawalId],
    );
    if (!withdrawal) throw new BillingError('withdrawal_not_found', 404);
    if (withdrawal.status !== 'pending') throw new BillingError('withdrawal_not_pending', 409);

    const { rows: [partner] } = await connection.query(
      'SELECT * FROM affiliate_partners WHERE id = $1 FOR UPDATE',
      [withdrawal.partner_id],
    );
    if (!partner) throw new BillingError('partner_not_found', 404);

    if (BigInt(partner.arrears_minor) > 0n) {
      throw new BillingError('partner_has_clawback_arrears_reject_first', 409, {
        arrearsMinor: BigInt(partner.arrears_minor).toString(),
      });
    }

    const amount = BigInt(withdrawal.amount_minor);
    const prevWithdrawing = BigInt(partner.withdrawing_minor);
    if (prevWithdrawing < amount) throw new Error('Partner withdrawing balance underflow');
    const nextWithdrawing = prevWithdrawing - amount;
    const nextTotalWithdrawn = BigInt(partner.total_withdrawn_minor) + amount;

    const { rows: [updated] } = await connection.query(
      `UPDATE affiliate_withdrawals
       SET status = 'paid',
           payout_reference = $2,
           admin_note = $3,
           processed_by = $4,
           processed_at = statement_timestamp(),
           updated_at = statement_timestamp()
       WHERE id = $1
       RETURNING id, withdrawal_no, status, payout_reference, admin_note, processed_at`,
      [withdrawal.id, cleanRef || null, cleanNote || null, operatorUserId],
    );

    await connection.query(
      `UPDATE affiliate_partners
       SET withdrawing_minor = $2, total_withdrawn_minor = $3, updated_at = statement_timestamp()
       WHERE id = $1`,
      [partner.id, nextWithdrawing.toString(), nextTotalWithdrawn.toString()],
    );

    await connection.query(
      `INSERT INTO affiliate_ledger_entries (
         id, partner_id, region, currency, entry_type, delta_minor,
         available_after_minor, withdrawing_after_minor, arrears_after_minor,
         ref_type, ref_id, idempotency_key
       ) VALUES ($1, $2, $3, $4, 'withdrawal_paid', $5, $6, $7, $8, 'affiliate_withdrawal', $9, $10)`,
      [
        randomUUID(),
        partner.id,
        withdrawal.region,
        withdrawal.currency,
        (-amount).toString(),
        partner.available_minor,
        nextWithdrawing.toString(),
        partner.arrears_minor,
        withdrawal.id,
        `affiliate:withdrawal:${withdrawal.id}:paid`,
      ],
    );

    return updated;
  });
}

export async function rejectAffiliateWithdrawal(pool, {
  withdrawalId,
  operatorUserId,
  adminNote,
}) {
  if (!isUuid(withdrawalId)) throw new BillingError('invalid_withdrawal', 400);
  const cleanNote = cleanText(adminNote, 500, 'rejection_reason_required');

  return transaction(pool, async (connection) => {
    const { rows: [withdrawal] } = await connection.query(
      'SELECT * FROM affiliate_withdrawals WHERE id = $1 FOR UPDATE',
      [withdrawalId],
    );
    if (!withdrawal) throw new BillingError('withdrawal_not_found', 404);
    if (withdrawal.status !== 'pending') throw new BillingError('withdrawal_not_pending', 409);

    const { rows: [partner] } = await connection.query(
      'SELECT * FROM affiliate_partners WHERE id = $1 FOR UPDATE',
      [withdrawal.partner_id],
    );
    if (!partner) throw new BillingError('partner_not_found', 404);

    const amount = BigInt(withdrawal.amount_minor);
    const prevWithdrawing = BigInt(partner.withdrawing_minor);
    if (prevWithdrawing < amount) throw new Error('Partner withdrawing balance underflow');
    const nextWithdrawing = prevWithdrawing - amount;

    // Automatically offset any clawback arrears accrued while the withdrawal was pending
    const prevArrears = BigInt(partner.arrears_minor);
    const offset = prevArrears < amount ? prevArrears : amount;
    const returnedAvailable = amount - offset;
    const nextArrears = prevArrears - offset;
    const nextAvailable = BigInt(partner.available_minor) + returnedAvailable;

    const { rows: [updated] } = await connection.query(
      `UPDATE affiliate_withdrawals
       SET status = 'rejected',
           admin_note = $2,
           processed_by = $3,
           processed_at = statement_timestamp(),
           updated_at = statement_timestamp()
       WHERE id = $1
       RETURNING id, withdrawal_no, status, admin_note, processed_at`,
      [withdrawal.id, cleanNote, operatorUserId],
    );

    await connection.query(
      `UPDATE affiliate_partners
       SET available_minor = $2,
           withdrawing_minor = $3,
           arrears_minor = $4,
           updated_at = statement_timestamp()
       WHERE id = $1`,
      [partner.id, nextAvailable.toString(), nextWithdrawing.toString(), nextArrears.toString()],
    );

    await connection.query(
      `INSERT INTO affiliate_ledger_entries (
         id, partner_id, region, currency, entry_type, delta_minor,
         available_after_minor, withdrawing_after_minor, arrears_after_minor,
         ref_type, ref_id, idempotency_key
       ) VALUES ($1, $2, $3, $4, 'withdrawal_reject', 0, $5, $6, $7, 'affiliate_withdrawal', $8, $9)`,
      [
        randomUUID(),
        partner.id,
        withdrawal.region,
        withdrawal.currency,
        nextAvailable.toString(),
        nextWithdrawing.toString(),
        nextArrears.toString(),
        withdrawal.id,
        `affiliate:withdrawal:${withdrawal.id}:rejected`,
      ],
    );

    return updated;
  });
}

export async function listAdminAffiliatePartners(pool, { limit = 100 } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 200);
  const { rows } = await pool.query(
    `SELECT p.*, u.name AS user_name, u.email AS user_email, u.phone AS user_phone,
            (SELECT count(*)::int FROM affiliate_referrals r WHERE r.partner_id = p.id) AS referred_users,
            COALESCE((SELECT sum(c.paid_base_minor - c.refunded_base_minor)
             FROM affiliate_commissions c WHERE c.partner_id = p.id), 0)::bigint AS net_recharge_volume_minor
     FROM affiliate_partners p
     JOIN users u ON u.id = p.user_id
     ORDER BY p.created_at DESC, p.id DESC
     LIMIT $1`,
    [safeLimit],
  );

  return rows.map((row) => ({
    ...serializePartnerRow(row, null),
    user: {
      id: row.user_id,
      name: row.user_name,
      email: row.user_email,
      phone: row.user_phone ?? '',
    },
    referredUsers: row.referred_users,
    netRechargeVolumeMinor: BigInt(row.net_recharge_volume_minor).toString(),
  }));
}

function assertValidCommissionRateBps(rateBps) {
  if (
    typeof rateBps !== 'number'
    || !Number.isInteger(rateBps)
    || rateBps < 0
    || rateBps > 10000
  ) {
    throw new BillingError('invalid_commission_rate', 400);
  }
  return rateBps;
}

export async function updateAdminAffiliatePartner(pool, {
  partnerId,
  status,
  commissionRateBps,
}) {
  if (!isUuid(partnerId)) {
    throw new BillingError('invalid_partner', 400);
  }
  const hasStatus = status !== undefined;
  const hasRate = commissionRateBps !== undefined;
  if (!hasStatus && !hasRate) {
    throw new BillingError('invalid_partner_update', 400);
  }
  if (hasStatus && !['active', 'suspended'].includes(status)) {
    throw new BillingError('invalid_partner_status', 400);
  }
  const nextRateBps = hasRate ? assertValidCommissionRateBps(commissionRateBps) : null;

  const { rows: [updated] } = await pool.query(
    `UPDATE affiliate_partners
     SET status = COALESCE($2, status),
         commission_rate_bps = COALESCE($3, commission_rate_bps),
         updated_at = statement_timestamp()
     WHERE id = $1
     RETURNING id, user_id, referral_code, commission_rate_bps, status, updated_at`,
    [partnerId, hasStatus ? status : null, nextRateBps],
  );
  if (!updated) throw new BillingError('partner_not_found', 404);
  return {
    id: updated.id,
    userId: updated.user_id,
    referralCode: updated.referral_code,
    commissionRateBps: Number(updated.commission_rate_bps),
    status: updated.status,
    updatedAt: updated.updated_at,
  };
}

export async function updateAdminAffiliatePartnerStatus(pool, { partnerId, status }) {
  if (!isUuid(partnerId) || !['active', 'suspended'].includes(status)) {
    throw new BillingError('invalid_partner_status', 400);
  }
  return updateAdminAffiliatePartner(pool, { partnerId, status });
}

export async function batchUpdateAdminAffiliatePartnerRate(pool, {
  region,
  currency,
  commissionRateBps,
}) {
  const nextRateBps = assertValidCommissionRateBps(commissionRateBps);
  const { rowCount } = await pool.query(
    `UPDATE affiliate_partners
     SET commission_rate_bps = $3, updated_at = statement_timestamp()
     WHERE region = $1 AND currency = $2`,
    [region, currency, nextRateBps],
  );
  return {
    updatedCount: rowCount ?? 0,
    commissionRateBps: nextRateBps,
  };
}

export async function listAdminAffiliateCommissions(pool, { status = 'all', limit = 100 } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 200);
  const filterStatus = ['pending', 'settled', 'partially_reversed', 'reversed'].includes(status) ? status : null;
  const params = filterStatus ? [filterStatus, safeLimit] : [safeLimit];
  const whereSql = filterStatus ? 'WHERE c.status = $1' : '';
  const limitPlaceholder = filterStatus ? '$2' : '$1';

  const { rows } = await pool.query(
    `SELECT c.*, p.referral_code,
            pu.name AS partner_name, pu.email AS partner_email, pu.phone AS partner_phone,
            ru.name AS referred_name, ru.email AS referred_email, ru.phone AS referred_phone,
            po.provider AS payment_provider, po.provider_trade_no,
            COALESCE(da.name, ca.name) AS source_app_name,
            COALESCE(da.id, ca.id) AS source_app_id
     FROM affiliate_commissions c
     JOIN affiliate_partners p ON p.id = c.partner_id
     JOIN users pu ON pu.id = p.user_id
     JOIN users ru ON ru.id = c.referred_user_id
     JOIN payment_orders po ON po.id = c.payment_order_id
     LEFT JOIN apps da ON da.id = po.device_app_id
     LEFT JOIN apps ca ON ca.id = CASE
       WHEN (po.pending_checkout_json->>'appId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       THEN (po.pending_checkout_json->>'appId')::uuid
       ELSE NULL
     END
     ${whereSql}
     ORDER BY c.created_at DESC, c.id DESC
     LIMIT ${limitPlaceholder}`,
    params,
  );

  return rows.map((row) => ({
    id: row.id,
    paymentOrderId: row.payment_order_id,
    sourceAppId: row.source_app_id ?? null,
    sourceAppName: row.source_app_name ?? '归一共享钱包',
    paymentProvider: row.payment_provider,
    providerTradeNo: row.provider_trade_no,
    partnerId: row.partner_id,
    referralCode: row.referral_code,
    partnerUser: {
      name: row.partner_name,
      email: row.partner_email,
      phone: row.partner_phone ?? '',
    },
    referredUser: {
      id: row.referred_user_id,
      name: row.referred_name,
      email: row.referred_email,
      phone: row.referred_phone ?? '',
    },
    currency: row.currency,
    rateBps: Number(row.rate_bps),
    paidBaseMinor: BigInt(row.paid_base_minor).toString(),
    refundedBaseMinor: BigInt(row.refunded_base_minor).toString(),
    initialCommissionMinor: BigInt(row.initial_commission_minor).toString(),
    effectiveCommissionMinor: BigInt(row.effective_commission_minor).toString(),
    reversedCommissionMinor: BigInt(row.reversed_commission_minor).toString(),
    status: row.status,
    settleAfter: row.settle_after,
    settledAt: row.settled_at,
    createdAt: row.created_at,
  }));
}

export async function reconcileAffiliateLedgers(connection, { region, currency }) {
  const { rows: [tableCheck] } = await connection.query(
    "SELECT to_regclass('affiliate_partners') IS NOT NULL AS present",
  );
  if (!tableCheck?.present) {
    return { affiliateMismatches: [] };
  }

  const { rows: affiliateMismatches } = await connection.query(
    `WITH ledger_totals AS (
       SELECT partner_id, COALESCE(sum(delta_minor), 0)::bigint AS net_minor
       FROM affiliate_ledger_entries
       GROUP BY partner_id
     ),
     pending_totals AS (
       SELECT partner_id, COALESCE(sum(effective_commission_minor), 0)::bigint AS pending_sum
       FROM affiliate_commissions
       WHERE status = 'pending'
       GROUP BY partner_id
     )
     SELECT p.id AS "partnerId", p.referral_code AS "referralCode",
            p.pending_minor::text AS "pendingMinor",
            COALESCE(pt.pending_sum, 0)::text AS "commissionPendingSum",
            (p.available_minor + p.withdrawing_minor - p.arrears_minor)::text AS "netPartnerEquityMinor",
            COALESCE(lt.net_minor, 0)::text AS "ledgerNetMinor",
            (p.settled_earned_minor - p.clawed_back_minor - p.total_withdrawn_minor)::text AS "accountingNetMinor"
     FROM affiliate_partners p
     LEFT JOIN ledger_totals lt ON lt.partner_id = p.id
     LEFT JOIN pending_totals pt ON pt.partner_id = p.id
     WHERE p.region = $1 AND p.currency = $2
       AND (
         p.pending_minor <> COALESCE(pt.pending_sum, 0)
         OR (p.available_minor + p.withdrawing_minor - p.arrears_minor) <> COALESCE(lt.net_minor, 0)
         OR (p.settled_earned_minor - p.clawed_back_minor - p.total_withdrawn_minor)
              <> (p.available_minor + p.withdrawing_minor - p.arrears_minor)
       )`,
    [region, currency],
  );

  return { affiliateMismatches };
}
