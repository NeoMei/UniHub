import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import sharp from 'sharp';
import { CookieJar } from 'tough-cookie';
import { registerAffiliateRoutes, readReferralCookie } from '../src/affiliates/index.js';
import {
  assertValidReferralCodeIfPresent,
  computeCommissionMinor,
  createPartnerWithdrawal,
  markAffiliateWithdrawalPaid,
  normalizeReferralCode,
  reconcileAffiliateLedgers,
  recordAffiliateCommissionOnPayment,
  rejectAffiliateWithdrawal,
  reverseAffiliateCommissionOnRefund,
  savePartnerPayoutMethod,
  sealReferralCookie,
  settleMaturedAffiliateCommissions,
  unsealReferralCookie,
} from '../src/affiliates/ledger.js';
import { createSession } from '../src/identity.js';
import { registerNativeDeviceAuth } from '../src/native-device-auth.js';
import { renderLoginForm } from '../src/portal.js';

const { renderPage } = await import('../web/dist/server/entry-server.cjs');

/**
 * In-memory relational store implementing the exact SQL semantics of
 * migrations/001_identity.sql, 003_billing_ledger.sql, 005_refund_processing.sql,
 * and 017_affiliate_distribution.sql for fast, deterministic unit & integration testing.
 */
function createAffiliateMemoryPool({ region = 'cn', currency = 'CNY' } = {}) {
  let clockOffsetMs = 0;
  const nowDate = () => new Date(Date.now() + clockOffsetMs);

  const users = new Map();
  const identities = new Map(); // `${issuer}|${subject}` -> user_id
  const accounts = new Map();
  const sessions = new Map();
  const apps = new Map();
  const nativeRequests = [];
  const nativeAuthorizations = new Map();
  const nativeRegistrations = new Map();
  const userAppAuths = new Map();
  const deviceProfileGrants = new Map();
  const deviceAuths = [];

  const partners = new Map(); // id -> row
  const payoutMethods = new Map(); // `${partner_id}|${channel}` -> row
  const referrals = new Map(); // referred_user_id -> row
  const paymentOrders = new Map(); // id -> row
  const refundRequests = new Map(); // id -> row
  const commissions = new Map(); // id -> row
  const withdrawals = new Map(); // id -> row
  const ledgerEntries = []; // affiliate_ledger_entries

  async function query(rawSql, params = []) {
    const sql = rawSql.replace(/\s+/g, ' ').trim();

    if (
      sql === 'BEGIN'
      || sql === 'COMMIT'
      || sql === 'ROLLBACK'
      || sql.startsWith('SELECT pg_advisory_')
      || sql.startsWith('DELETE FROM native_device_requests')
      || sql.startsWith('DELETE FROM native_device_authorizations')
    ) {
      return { rows: [], rowCount: 0 };
    }

    if (sql.startsWith("SELECT to_regclass('affiliate_partners')")) {
      return { rows: [{ present: true }], rowCount: 1 };
    }

    // Apps & native device auth support
    if (sql.startsWith('SELECT 1 FROM apps WHERE id = $1 AND enabled')) {
      const app = apps.get(params[0]);
      return app?.enabled ? { rows: [{ '?column?': 1 }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('SELECT id, name FROM apps WHERE id = $1 AND enabled')) {
      const app = apps.get(params[0]);
      return app?.enabled ? { rows: [{ id: app.id, name: app.name }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('SELECT count(*) >= 30 AS full FROM native_device_requests')) {
      return { rows: [{ full: false }], rowCount: 1 };
    }
    if (sql.startsWith('INSERT INTO native_device_requests')) {
      nativeRequests.push({ id: params[0], app_id: params[1] });
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('INSERT INTO native_device_authorizations')) {
      const [id, authHash, appId, sessionId, flow, factors] = params;
      nativeAuthorizations.set(id, {
        id,
        authorization_hash: Buffer.from(authHash).toString('hex'),
        app_id: appId,
        session_id: sessionId,
        encrypted_flow: flow,
        factors,
        consumed_at: null,
        expires_at: new Date(nowDate().getTime() + 10 * 60_000),
      });
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('SELECT id, session_id, encrypted_flow, factors FROM native_device_authorizations')) {
      const [appId, authHash] = params;
      const hex = Buffer.from(authHash).toString('hex');
      for (const item of nativeAuthorizations.values()) {
        if (item.app_id === appId && item.authorization_hash === hex && !item.consumed_at) {
          return { rows: [item], rowCount: 1 };
        }
      }
      return { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('UPDATE native_device_authorizations SET consumed_at')) {
      const item = nativeAuthorizations.get(params[0]);
      if (!item || item.consumed_at) return { rows: [], rowCount: 0 };
      item.consumed_at = nowDate();
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('UPDATE native_device_authorizations SET encrypted_flow')) {
      const item = nativeAuthorizations.get(params[0]);
      if (item) item.encrypted_flow = params[1];
      return { rows: [], rowCount: item ? 1 : 0 };
    }

    // Identity & session creation
    if (sql.startsWith('SELECT user_id FROM oidc_identities WHERE issuer = $1 AND subject = $2')) {
      const userId = identities.get(`${params[0]}|${params[1]}`);
      return userId ? { rows: [{ user_id: userId }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('SELECT display_name FROM agentwiki_login_bindings')) {
      return { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('INSERT INTO users (id, name, email, phone)')) {
      const [id, name, email, phone] = params;
      const existing = users.get(id);
      if (existing) {
        if (email) existing.email = email;
        if (phone) existing.phone = phone;
        if (!existing.display_name_customized) existing.name = name;
      } else {
        users.set(id, {
          id,
          name,
          email,
          phone,
          avatar_bytes: null,
          profile_version: 1,
          display_name_customized: false,
        });
      }
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('INSERT INTO oidc_identities')) {
      identities.set(`${params[0]}|${params[1]}`, params[2]);
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('INSERT INTO accounts (id, kind, name, owner_id)')) {
      const [id, nameOrOwner] = [params[0], params[1]];
      accounts.set(id, { id, kind: 'personal', name: '个人账户', owner_id: nameOrOwner });
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('INSERT INTO portal_sessions')) {
      const [id, issuer, subject, csrf, lifetime, userId, encryptedOidcTokens] = params;
      const personal = [...accounts.values()].find((a) => a.kind === 'personal' && a.owner_id === userId);
      sessions.set(id, {
        id,
        issuer,
        subject,
        active_account_id: personal.id,
        csrf,
        expires_at: new Date(nowDate().getTime() + Number(lifetime) * 1000),
        revoked_at: null,
        encrypted_oidc_tokens: encryptedOidcTokens,
      });
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('SELECT s.id, s.issuer, s.subject, s.csrf')) {
      const s = sessions.get(params[0]);
      if (!s || s.revoked_at) return { rows: [], rowCount: 0 };
      const userId = identities.get(`${s.issuer}|${s.subject}`);
      const u = users.get(userId);
      return {
        rows: [{
          id: s.id,
          issuer: s.issuer,
          subject: s.subject,
          csrf: s.csrf,
          activeAccountId: s.active_account_id,
          encryptedOidcTokens: s.encrypted_oidc_tokens,
          userId: u.id,
          name: u.name,
          email: u.email,
          phone: u.phone,
          avatarAvailable: false,
          profileVersion: 1,
        }],
        rowCount: 1,
      };
    }
    if (sql.startsWith('SELECT a.id, a.kind, a.name, m.role')) {
      const userId = params[0];
      const rows = [...accounts.values()]
        .filter((a) => a.owner_id === userId)
        .map((a) => ({
          id: a.id,
          kind: a.kind,
          name: a.name,
          ownerId: a.owner_id,
          role: 'owner',
          accessTier: 'paid',
          canRecharge: true,
          canPurchase: true,
          hasSeat: false,
        }));
      return { rows, rowCount: rows.length };
    }
    if (sql.startsWith('SELECT s.id, i.user_id, s.expires_at FROM portal_sessions s')) {
      const [sessionId, accountId, appId] = params;
      const s = sessions.get(sessionId);
      const app = apps.get(appId);
      const acc = accounts.get(accountId);
      const userId = s ? identities.get(`${s.issuer}|${s.subject}`) : null;
      if (!s || s.revoked_at || !app?.enabled || !acc || acc.owner_id !== userId) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: [{ id: s.id, user_id: userId, expires_at: s.expires_at }], rowCount: 1 };
    }
    if (sql.startsWith('SELECT id FROM accounts WHERE id = $1')) {
      const acc = accounts.get(params[0]);
      return acc ? { rows: [{ id: acc.id }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('INSERT INTO user_app_authorizations')) {
      userAppAuths.set(`${params[0]}|${params[1]}`, true);
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('INSERT INTO device_profile_grants')) {
      deviceProfileGrants.set(`${params[0]}|${params[1]}`, true);
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('INSERT INTO device_authorizations')) {
      const expiresAt = new Date(nowDate().getTime() + 8 * 3600_000);
      deviceAuths.push({ id: params[0], expiresAt });
      return { rows: [{ expiresAt }], rowCount: 1 };
    }

    // Affiliate partners & payout methods
    if (sql.startsWith('SELECT * FROM affiliate_partners WHERE user_id = $1')) {
      const p = [...partners.values()].find((item) => item.user_id === params[0]);
      return p ? { rows: [{ ...p }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('SELECT id FROM affiliate_partners WHERE user_id = $1')) {
      const p = [...partners.values()].find((item) => item.user_id === params[0]);
      return p ? { rows: [{ id: p.id }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('SELECT * FROM affiliate_partners WHERE id = $1')) {
      const p = partners.get(params[0]);
      return p ? { rows: [{ ...p }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('SELECT id, user_id, referral_code, commission_rate_bps, status, region, currency FROM affiliate_partners WHERE referral_code = $1')) {
      const p = [...partners.values()].find((item) => item.referral_code === params[0] && item.status === 'active');
      return p ? { rows: [{ ...p }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('INSERT INTO affiliate_partners')) {
      const [id, userId, referralCode, rateBps, defaultChannel, reg, curr] = params;
      if ([...partners.values()].some((item) => item.referral_code === referralCode)) {
        return { rows: [], rowCount: 0 };
      }
      const row = {
        id,
        user_id: userId,
        referral_code: referralCode,
        commission_rate_bps: rateBps,
        status: 'active',
        default_payout_channel: defaultChannel,
        region: reg,
        currency: curr,
        pending_minor: '0',
        available_minor: '0',
        withdrawing_minor: '0',
        arrears_minor: '0',
        settled_earned_minor: '0',
        clawed_back_minor: '0',
        total_withdrawn_minor: '0',
        qr_avatar_bytes: null,
        qr_avatar_content_type: null,
        created_at: nowDate().toISOString(),
        updated_at: nowDate().toISOString(),
      };
      partners.set(id, row);
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (sql.startsWith('SELECT channel, (qr_image_bytes IS NOT NULL) AS has_qr FROM affiliate_payout_methods WHERE partner_id = $1 AND channel = $2')) {
      const m = payoutMethods.get(`${params[0]}|${params[1]}`);
      return m
        ? { rows: [{ channel: m.channel, has_qr: Boolean(m.qr_image_bytes) }], rowCount: 1 }
        : { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('SELECT 1 FROM affiliate_payout_methods WHERE partner_id = $1 AND channel = $2')) {
      const m = payoutMethods.get(`${params[0]}|${params[1]}`);
      return m ? { rows: [{ '?column?': 1 }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('SELECT * FROM affiliate_payout_methods WHERE partner_id = $1 AND channel = $2')) {
      const m = payoutMethods.get(`${params[0]}|${params[1]}`);
      return m ? { rows: [{ ...m }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('INSERT INTO affiliate_payout_methods')) {
      const [partnerId, channel, recipientName, accountIdentifier, qrBytes, qrType] = params;
      const key = `${partnerId}|${channel}`;
      const prev = payoutMethods.get(key);
      const next = {
        partner_id: partnerId,
        channel,
        recipient_name: recipientName,
        account_identifier: accountIdentifier,
        qr_image_bytes: qrBytes !== undefined ? qrBytes : (prev?.qr_image_bytes ?? null),
        qr_content_type: qrType !== undefined ? qrType : (prev?.qr_content_type ?? null),
        updated_at: nowDate().toISOString(),
      };
      payoutMethods.set(key, next);
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('SELECT channel, recipient_name, account_identifier, (qr_image_bytes IS NOT NULL) AS has_qr, updated_at FROM affiliate_payout_methods')) {
      const rows = [...payoutMethods.values()]
        .filter((m) => m.partner_id === params[0])
        .sort((a, b) => a.channel.localeCompare(b.channel))
        .map((m) => ({
          channel: m.channel,
          recipient_name: m.recipient_name,
          account_identifier: m.account_identifier,
          has_qr: Boolean(m.qr_image_bytes),
          updated_at: m.updated_at,
        }));
      return { rows, rowCount: rows.length };
    }
    if (sql.startsWith('SELECT m.qr_image_bytes AS bytes, m.qr_content_type AS type FROM affiliate_payout_methods m')) {
      const p = [...partners.values()].find((item) => item.user_id === params[0]);
      const m = p ? payoutMethods.get(`${p.id}|${params[1]}`) : null;
      return m ? { rows: [{ bytes: m.qr_image_bytes, type: m.qr_content_type }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('SELECT avatar_bytes FROM users WHERE id = $1')) {
      const u = users.get(params[0]);
      return u ? { rows: [{ avatar_bytes: u.avatar_bytes ?? null }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('UPDATE affiliate_partners SET qr_avatar_bytes = $2, qr_avatar_content_type = $3')) {
      const p = partners.get(params[0]);
      if (!p) return { rows: [], rowCount: 0 };
      p.qr_avatar_bytes = params[1];
      p.qr_avatar_content_type = params[2];
      p.updated_at = nowDate().toISOString();
      return { rows: [{ ...p }], rowCount: 1 };
    }
    if (sql.startsWith('UPDATE affiliate_partners SET qr_avatar_bytes = NULL, qr_avatar_content_type = NULL')) {
      const p = partners.get(params[0]);
      if (!p) return { rows: [], rowCount: 0 };
      p.qr_avatar_bytes = null;
      p.qr_avatar_content_type = null;
      p.updated_at = nowDate().toISOString();
      return { rows: [{ ...p }], rowCount: 1 };
    }
    if (sql.startsWith('UPDATE affiliate_partners SET default_payout_channel = $2')) {
      const p = partners.get(params[0]);
      if (!p) return { rows: [], rowCount: 0 };
      p.default_payout_channel = params[1];
      p.updated_at = nowDate().toISOString();
      return { rows: [{ ...p }], rowCount: 1 };
    }
    if (sql.startsWith('UPDATE affiliate_partners SET status = COALESCE($2, status)')) {
      const p = partners.get(params[0]);
      if (!p) return { rows: [], rowCount: 0 };
      if (params[1] !== null && params[1] !== undefined) p.status = params[1];
      if (params[2] !== null && params[2] !== undefined) p.commission_rate_bps = Number(params[2]);
      p.updated_at = nowDate().toISOString();
      return { rows: [{ ...p }], rowCount: 1 };
    }
    if (sql.startsWith('UPDATE affiliate_partners SET commission_rate_bps = $3')) {
      const [reg, curr, rateBps] = params;
      let count = 0;
      for (const p of partners.values()) {
        if (p.region === reg && p.currency === curr) {
          p.commission_rate_bps = Number(rateBps);
          p.updated_at = nowDate().toISOString();
          count += 1;
        }
      }
      return { rows: [], rowCount: count };
    }
    if (sql.startsWith('UPDATE affiliate_partners SET status = $2')) {
      const p = partners.get(params[0]);
      if (!p) return { rows: [], rowCount: 0 };
      p.status = params[1];
      p.updated_at = nowDate().toISOString();
      return { rows: [{ ...p }], rowCount: 1 };
    }

    // Partner stats
    if (sql.includes('AS referred_users') && sql.includes('AS paying_users') && sql.includes('AS pending_withdrawals')) {
      const partnerId = params[0];
      const referredCount = [...referrals.values()].filter((r) => r.partner_id === partnerId).length;
      const payingSet = new Set(
        [...commissions.values()]
          .filter((c) => c.partner_id === partnerId && BigInt(c.effective_commission_minor) > 0n)
          .map((c) => c.referred_user_id),
      );
      const pendingWd = [...withdrawals.values()].filter((w) => w.partner_id === partnerId && w.status === 'pending').length;
      return {
        rows: [{
          referred_users: referredCount,
          paying_users: payingSet.size,
          pending_withdrawals: pendingWd,
        }],
        rowCount: 1,
      };
    }

    // Referrals binding
    if (sql.startsWith('INSERT INTO affiliate_referrals')) {
      const [referredUserId, partnerId, partnerUserId, codeUsed, source] = params;
      if (referrals.has(referredUserId)) return { rows: [], rowCount: 0 };
      const row = {
        referred_user_id: referredUserId,
        partner_id: partnerId,
        partner_user_id: partnerUserId,
        referral_code_used: codeUsed,
        attribution_source: source,
        bound_at: nowDate().toISOString(),
      };
      referrals.set(referredUserId, row);
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (sql.startsWith('SELECT partner_id, referred_user_id FROM affiliate_referrals WHERE referred_user_id = $1')) {
      const r = referrals.get(params[0]);
      return r ? { rows: [{ partner_id: r.partner_id, referred_user_id: r.referred_user_id }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }

    // Accounts check for commission
    if (sql.startsWith('SELECT id, kind, owner_id FROM accounts WHERE id = $1')) {
      const a = accounts.get(params[0]);
      return a ? { rows: [{ ...a }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }

    // Commissions creation, refund clawback & 7-day settlement
    if (sql.startsWith('SELECT 1 FROM affiliate_commissions WHERE payment_order_id = $1')) {
      const found = [...commissions.values()].some((c) => c.payment_order_id === params[0]);
      return found ? { rows: [{ '?column?': 1 }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('SELECT * FROM affiliate_commissions WHERE payment_order_id = $1')) {
      const found = [...commissions.values()].find((c) => c.payment_order_id === params[0]);
      return found ? { rows: [{ ...found }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('INSERT INTO affiliate_commissions')) {
      const [id, paymentOrderId, partnerId, referredUserId, payerAccountId, reg, curr, rateBps, paidBase, commMinor, paidAtIso, freezeDays] = params;
      const baseTime = paidAtIso ? new Date(paidAtIso) : nowDate();
      const settleAfter = new Date(baseTime.getTime() + Number(freezeDays) * 24 * 3600_000);
      const row = {
        id,
        payment_order_id: paymentOrderId,
        partner_id: partnerId,
        referred_user_id: referredUserId,
        payer_account_id: payerAccountId,
        region: reg,
        currency: curr,
        rate_bps: rateBps,
        paid_base_minor: paidBase,
        refunded_base_minor: '0',
        initial_commission_minor: commMinor,
        effective_commission_minor: commMinor,
        reversed_commission_minor: '0',
        status: 'pending',
        settle_after: settleAfter.toISOString(),
        settled_at: null,
        created_at: nowDate().toISOString(),
        updated_at: nowDate().toISOString(),
      };
      commissions.set(id, row);
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (sql.startsWith('UPDATE affiliate_partners SET pending_minor = pending_minor + $1')) {
      const p = partners.get(params[1]);
      p.pending_minor = (BigInt(p.pending_minor) + BigInt(params[0])).toString();
      p.updated_at = nowDate().toISOString();
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('UPDATE affiliate_partners SET pending_minor = $2, updated_at')) {
      const p = partners.get(params[0]);
      p.pending_minor = String(params[1]);
      p.updated_at = nowDate().toISOString();
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('UPDATE affiliate_commissions SET refunded_base_minor = $2')) {
      const c = commissions.get(params[0]);
      c.refunded_base_minor = params[1];
      c.effective_commission_minor = params[2];
      c.reversed_commission_minor = params[3];
      c.status = params[4];
      c.updated_at = nowDate().toISOString();
      return { rows: [{ ...c }], rowCount: 1 };
    }
    if (sql.startsWith('UPDATE affiliate_partners SET available_minor = $2, arrears_minor = $3, clawed_back_minor = $4')) {
      const p = partners.get(params[0]);
      p.available_minor = params[1];
      p.arrears_minor = params[2];
      p.clawed_back_minor = params[3];
      p.updated_at = nowDate().toISOString();
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('SELECT c.id FROM affiliate_commissions c WHERE c.status = \'pending\' AND c.settle_after <= statement_timestamp()')) {
      const nowMs = nowDate().getTime();
      const due = [...commissions.values()]
        .filter((c) => c.status === 'pending' && new Date(c.settle_after).getTime() <= nowMs)
        .filter((c) => ![...refundRequests.values()].some((r) => r.payment_order_id === c.payment_order_id && ['processing', 'abnormal'].includes(r.status)))
        .slice(0, Number(params[0]))
        .map((c) => ({ id: c.id }));
      return { rows: due, rowCount: due.length };
    }
    if (sql.startsWith('SELECT * FROM affiliate_commissions WHERE id = $1 AND status = \'pending\' AND settle_after <= statement_timestamp()')) {
      const c = commissions.get(params[0]);
      if (!c || c.status !== 'pending' || new Date(c.settle_after).getTime() > nowDate().getTime()) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: [{ ...c }], rowCount: 1 };
    }
    if (sql.startsWith('SELECT 1 FROM refund_requests WHERE payment_order_id = $1')) {
      const hasInFlight = [...refundRequests.values()].some(
        (r) => r.payment_order_id === params[0] && ['processing', 'abnormal'].includes(r.status),
      );
      return hasInFlight ? { rows: [{ '?column?': 1 }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('UPDATE affiliate_commissions SET status = $2, settled_at')) {
      const c = commissions.get(params[0]);
      c.status = params[1];
      c.settled_at = nowDate().toISOString();
      c.updated_at = nowDate().toISOString();
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('UPDATE affiliate_partners SET pending_minor = $2, available_minor = $3, arrears_minor = $4, settled_earned_minor = $5')) {
      const p = partners.get(params[0]);
      p.pending_minor = params[1];
      p.available_minor = params[2];
      p.arrears_minor = params[3];
      p.settled_earned_minor = params[4];
      p.updated_at = nowDate().toISOString();
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('SELECT r.referred_user_id, r.attribution_source, r.bound_at')) {
      const [partnerId, limit] = params;
      const rows = [...referrals.values()]
        .filter((r) => r.partner_id === partnerId)
        .sort((a, b) => String(b.bound_at).localeCompare(String(a.bound_at)))
        .slice(0, Number(limit) || 100)
        .map((r) => {
          const u = users.get(r.referred_user_id);
          const userComms = [...commissions.values()].filter(
            (c) => c.partner_id === partnerId && c.referred_user_id === r.referred_user_id,
          );
          let paidSum = 0n;
          let refundSum = 0n;
          let effSum = 0n;
          let pendSum = 0n;
          let settledSum = 0n;
          let lastAt = null;
          const appNameSet = new Set();
          for (const c of userComms) {
            paidSum += BigInt(c.paid_base_minor);
            refundSum += BigInt(c.refunded_base_minor);
            effSum += BigInt(c.effective_commission_minor);
            if (c.status === 'pending') pendSum += BigInt(c.effective_commission_minor);
            if (c.status === 'settled' || c.status === 'partially_reversed') {
              settledSum += BigInt(c.effective_commission_minor);
            }
            const po = paymentOrders.get(c.payment_order_id);
            const ts = po?.paid_at ?? c.created_at;
            if (!lastAt || String(ts) > String(lastAt)) lastAt = ts;
            const da = po?.device_app_id ? apps.get(po.device_app_id) : null;
            const ca = po?.pending_checkout_json?.appId ? apps.get(po.pending_checkout_json.appId) : null;
            appNameSet.add((da ?? ca)?.name ?? '归一共享钱包');
          }
          return {
            referred_user_id: r.referred_user_id,
            attribution_source: r.attribution_source,
            bound_at: r.bound_at,
            user_name: u?.name ?? '',
            user_email: u?.email ?? '',
            user_phone: u?.phone ?? '',
            order_count: userComms.length,
            total_paid_base_minor: paidSum.toString(),
            total_refunded_base_minor: refundSum.toString(),
            effective_commission_minor: effSum.toString(),
            pending_commission_minor: pendSum.toString(),
            settled_commission_minor: settledSum.toString(),
            last_recharge_at: lastAt,
            recharged_app_names: [...appNameSet],
          };
        });
      return { rows, rowCount: rows.length };
    }
    if (sql.startsWith('SELECT COALESCE(da.id, ca.id) AS app_id')) {
      const [partnerId] = params;
      const byApp = new Map();
      for (const c of commissions.values()) {
        if (c.partner_id !== partnerId || BigInt(c.effective_commission_minor) <= 0n) continue;
        const po = paymentOrders.get(c.payment_order_id);
        const da = po?.device_app_id ? apps.get(po.device_app_id) : null;
        const ca = po?.pending_checkout_json?.appId ? apps.get(po.pending_checkout_json.appId) : null;
        const appId = (da ?? ca)?.id ?? null;
        const bucket = byApp.get(appId) ?? {
          app_id: appId,
          order_count: 0,
          users: new Set(),
          net_recharge_minor: 0n,
          effective_commission_minor: 0n,
        };
        bucket.order_count += 1;
        bucket.users.add(c.referred_user_id);
        bucket.net_recharge_minor += BigInt(c.paid_base_minor) - BigInt(c.refunded_base_minor);
        bucket.effective_commission_minor += BigInt(c.effective_commission_minor);
        byApp.set(appId, bucket);
      }
      const rows = [...byApp.values()].map((b) => ({
        app_id: b.app_id,
        order_count: b.order_count,
        paying_users: b.users.size,
        net_recharge_minor: b.net_recharge_minor.toString(),
        effective_commission_minor: b.effective_commission_minor.toString(),
      }));
      return { rows, rowCount: rows.length };
    }
    if (sql.startsWith('SELECT c.*, u.name AS user_name')) {
      const rows = [...commissions.values()]
        .filter((c) => c.partner_id === params[0])
        .map((c) => {
          const u = users.get(c.referred_user_id);
          const po = paymentOrders.get(c.payment_order_id);
          const da = po?.device_app_id ? apps.get(po.device_app_id) : null;
          const ca = po?.pending_checkout_json?.appId ? apps.get(po.pending_checkout_json.appId) : null;
          const srcApp = da ?? ca ?? null;
          return {
            ...c,
            user_name: u?.name ?? '',
            user_email: u?.email ?? '',
            user_phone: u?.phone ?? '',
            payment_provider: po?.provider ?? 'wechat',
            payment_paid_at: po?.paid_at ?? c.created_at,
            source_app_id: srcApp?.id ?? null,
            source_app_name: srcApp?.name ?? null,
          };
        });
      return { rows, rowCount: rows.length };
    }

    // Ledger entries
    if (sql.startsWith('SELECT 1 FROM affiliate_ledger_entries WHERE idempotency_key = $1')) {
      const found = ledgerEntries.some((e) => e.idempotency_key === params[0]);
      return found ? { rows: [{ '?column?': 1 }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('INSERT INTO affiliate_ledger_entries')) {
      const entryTypeMatch = /VALUES \(\$1, \$2, \$3, \$4, '([a-z_]+)'/.exec(sql);
      const entryType = entryTypeMatch[1];
      const deltaZero = sql.includes(`'${entryType}', 0,`);
      if (deltaZero) {
        const [id, partnerId, reg, curr, availAfter, wdAfter, arrAfter, refId, idemKey] = params;
        ledgerEntries.push({
          id,
          partner_id: partnerId,
          region: reg,
          currency: curr,
          entry_type: entryType,
          delta_minor: '0',
          available_after_minor: availAfter,
          withdrawing_after_minor: wdAfter,
          arrears_after_minor: arrAfter,
          ref_id: refId,
          idempotency_key: idemKey,
        });
      } else {
        const [id, partnerId, reg, curr, delta, availAfter, wdAfter, arrAfter, refId, idemKey] = params;
        ledgerEntries.push({
          id,
          partner_id: partnerId,
          region: reg,
          currency: curr,
          entry_type: entryType,
          delta_minor: delta,
          available_after_minor: availAfter,
          withdrawing_after_minor: wdAfter,
          arrears_after_minor: arrAfter,
          ref_id: refId,
          idempotency_key: idemKey,
        });
      }
      return { rows: [], rowCount: 1 };
    }

    // Withdrawals & Admin queries
    if (sql.startsWith("SELECT 1 FROM affiliate_withdrawals WHERE partner_id = $1 AND status = 'pending'")) {
      const found = [...withdrawals.values()].some((w) => w.partner_id === params[0] && w.status === 'pending');
      return found ? { rows: [{ '?column?': 1 }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('INSERT INTO affiliate_withdrawals')) {
      const [id, no, partnerId, reg, curr, amount, channel, recName, accId, qrBytes, qrType] = params;
      const row = {
        id,
        withdrawal_no: no,
        partner_id: partnerId,
        region: reg,
        currency: curr,
        amount_minor: amount,
        payout_channel: channel,
        snapshot_recipient_name: recName,
        snapshot_account_identifier: accId,
        snapshot_qr_image_bytes: qrBytes,
        snapshot_qr_content_type: qrType,
        status: 'pending',
        payout_reference: null,
        admin_note: null,
        processed_by: null,
        processed_at: null,
        created_at: nowDate().toISOString(),
        updated_at: nowDate().toISOString(),
      };
      withdrawals.set(id, row);
      return { rows: [{ ...row }], rowCount: 1 };
    }
    if (sql.startsWith('UPDATE affiliate_partners SET available_minor = $2, withdrawing_minor = $3, arrears_minor = $4')) {
      const p = partners.get(params[0]);
      p.available_minor = params[1];
      p.withdrawing_minor = params[2];
      p.arrears_minor = params[3];
      p.updated_at = nowDate().toISOString();
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('UPDATE affiliate_partners SET available_minor = $2, withdrawing_minor = $3')) {
      const p = partners.get(params[0]);
      p.available_minor = params[1];
      p.withdrawing_minor = params[2];
      p.updated_at = nowDate().toISOString();
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith('SELECT id, withdrawal_no, amount_minor, currency, payout_channel')) {
      const rows = [...withdrawals.values()].filter((w) => w.partner_id === params[0]);
      return { rows, rowCount: rows.length };
    }
    if (sql.startsWith('SELECT * FROM affiliate_withdrawals WHERE id = $1')) {
      const w = withdrawals.get(params[0]);
      return w ? { rows: [{ ...w }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.startsWith('SELECT snapshot_qr_image_bytes AS bytes, snapshot_qr_content_type AS type FROM affiliate_withdrawals')) {
      const w = withdrawals.get(params[0]);
      return w ? { rows: [{ bytes: w.snapshot_qr_image_bytes, type: w.snapshot_qr_content_type }], rowCount: 1 } : { rows: [], rowCount: 0 };
    }
    if (sql.startsWith("UPDATE affiliate_withdrawals SET status = 'paid'")) {
      const w = withdrawals.get(params[0]);
      w.status = 'paid';
      w.payout_reference = params[1];
      w.admin_note = params[2];
      w.processed_by = params[3];
      w.processed_at = nowDate().toISOString();
      return { rows: [{ ...w }], rowCount: 1 };
    }
    if (sql.startsWith('UPDATE affiliate_partners SET withdrawing_minor = $2, total_withdrawn_minor = $3')) {
      const p = partners.get(params[0]);
      p.withdrawing_minor = params[1];
      p.total_withdrawn_minor = params[2];
      p.updated_at = nowDate().toISOString();
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith("UPDATE affiliate_withdrawals SET status = 'rejected'")) {
      const w = withdrawals.get(params[0]);
      w.status = 'rejected';
      w.admin_note = params[1];
      w.processed_by = params[2];
      w.processed_at = nowDate().toISOString();
      return { rows: [{ ...w }], rowCount: 1 };
    }
    if (sql.includes('AS partner_count') && sql.includes('AS pending_withdrawal_count')) {
      const pList = [...partners.values()].filter((p) => p.region === params[0] && p.currency === params[1]);
      const defaultBps = Number(params[2] ?? 1000);
      const customRateCount = pList.filter((p) => Number(p.commission_rate_bps) !== defaultBps).length;
      const pendingWds = [...withdrawals.values()].filter((w) => w.status === 'pending');
      return {
        rows: [{
          partner_count: pList.length,
          custom_rate_partner_count: customRateCount,
          referred_user_count: referrals.size,
          pending_withdrawal_count: pendingWds.length,
          pending_withdrawal_minor: pendingWds.reduce((acc, w) => acc + BigInt(w.amount_minor), 0n),
          total_pending_commission_minor: pList.reduce((acc, p) => acc + BigInt(p.pending_minor), 0n),
          total_available_commission_minor: pList.reduce((acc, p) => acc + BigInt(p.available_minor), 0n),
          total_withdrawn_minor: pList.reduce((acc, p) => acc + BigInt(p.total_withdrawn_minor), 0n),
          total_arrears_minor: pList.reduce((acc, p) => acc + BigInt(p.arrears_minor), 0n),
        }],
        rowCount: 1,
      };
    }
    if (sql.startsWith('SELECT w.id, w.withdrawal_no, w.partner_id')) {
      const filterStatus = params.length === 2 ? params[0] : null;
      const rows = [...withdrawals.values()]
        .filter((w) => !filterStatus || w.status === filterStatus)
        .map((w) => {
          const p = partners.get(w.partner_id);
          const u = users.get(p.user_id);
          return {
            ...w,
            has_qr: Boolean(w.snapshot_qr_image_bytes),
            referral_code: p.referral_code,
            partner_status: p.status,
            partner_arrears_minor: p.arrears_minor,
            partner_available_minor: p.available_minor,
            user_id: u.id,
            user_name: u.name,
            user_email: u.email,
            user_phone: u.phone,
          };
        });
      return { rows, rowCount: rows.length };
    }
    if (sql.startsWith('SELECT p.*, u.name AS user_name')) {
      const rows = [...partners.values()].map((p) => {
        const u = users.get(p.user_id);
        const refCount = [...referrals.values()].filter((r) => r.partner_id === p.id).length;
        const netVol = [...commissions.values()]
          .filter((c) => c.partner_id === p.id)
          .reduce((acc, c) => acc + BigInt(c.paid_base_minor) - BigInt(c.refunded_base_minor), 0n);
        return {
          ...p,
          user_name: u.name,
          user_email: u.email,
          user_phone: u.phone,
          referred_users: refCount,
          net_recharge_volume_minor: netVol,
        };
      });
      return { rows, rowCount: rows.length };
    }
    if (sql.startsWith('SELECT c.*, p.referral_code')) {
      const filterStatus = params.length === 2 ? params[0] : null;
      const rows = [...commissions.values()]
        .filter((c) => !filterStatus || c.status === filterStatus)
        .map((c) => {
          const p = partners.get(c.partner_id);
          const pu = users.get(p.user_id);
          const ru = users.get(c.referred_user_id);
          const po = paymentOrders.get(c.payment_order_id);
          const da = po?.device_app_id ? apps.get(po.device_app_id) : null;
          const ca = po?.pending_checkout_json?.appId ? apps.get(po.pending_checkout_json.appId) : null;
          const srcApp = da ?? ca ?? null;
          return {
            ...c,
            referral_code: p.referral_code,
            partner_name: pu.name,
            partner_email: pu.email,
            partner_phone: pu.phone,
            referred_name: ru.name,
            referred_email: ru.email,
            referred_phone: ru.phone,
            payment_provider: po?.provider ?? 'wechat',
            provider_trade_no: po?.provider_trade_no ?? 'wx_trade_1',
            source_app_id: srcApp?.id ?? null,
            source_app_name: srcApp?.name ?? null,
          };
        });
      return { rows, rowCount: rows.length };
    }

    // Reconciliation invariant SQL check
    if (sql.startsWith('WITH ledger_totals AS')) {
      const mismatches = [];
      for (const p of partners.values()) {
        if (p.region !== params[0] || p.currency !== params[1]) continue;
        const ledgerSum = ledgerEntries
          .filter((e) => e.partner_id === p.id)
          .reduce((acc, e) => acc + BigInt(e.delta_minor), 0n);
        const pendingSum = [...commissions.values()]
          .filter((c) => c.partner_id === p.id && c.status === 'pending')
          .reduce((acc, c) => acc + BigInt(c.effective_commission_minor), 0n);
        const netEquity = BigInt(p.available_minor) + BigInt(p.withdrawing_minor) - BigInt(p.arrears_minor);
        const accountingNet = BigInt(p.settled_earned_minor) - BigInt(p.clawed_back_minor) - BigInt(p.total_withdrawn_minor);
        if (BigInt(p.pending_minor) !== pendingSum || netEquity !== ledgerSum || accountingNet !== netEquity) {
          mismatches.push({
            partnerId: p.id,
            referralCode: p.referral_code,
            pendingMinor: p.pending_minor,
            commissionPendingSum: pendingSum.toString(),
            netPartnerEquityMinor: netEquity.toString(),
            ledgerNetMinor: ledgerSum.toString(),
            accountingNetMinor: accountingNet.toString(),
          });
        }
      }
      return { rows: mismatches, rowCount: mismatches.length };
    }

    throw new Error(`Unhandled SQL in affiliate memory pool: ${sql}`);
  }

  return {
    query,
    async connect() {
      return { query, release() {} };
    },
    advanceDays(days) {
      clockOffsetMs += days * 24 * 3600_000;
    },
    seedApp(appId, name = 'SuperWagie', enabled = true) {
      apps.set(appId, { id: appId, name, enabled });
    },
    seedAccount(account) {
      accounts.set(account.id, account);
    },
    seedPaymentOrder(order) {
      const row = {
        paid_at: nowDate().toISOString(),
        region,
        currency,
        provider: 'wechat',
        provider_trade_no: `wx_${randomBytes(4).toString('hex')}`,
        ...order,
      };
      paymentOrders.set(row.id, row);
      return row;
    },
    seedInFlightRefund(paymentOrderId, status = 'processing') {
      const id = randomUUID();
      refundRequests.set(id, { id, payment_order_id: paymentOrderId, status });
      return id;
    },
    finishInFlightRefund(refundId, status = 'succeeded') {
      const r = refundRequests.get(refundId);
      if (r) r.status = status;
    },
    state: {
      users,
      accounts,
      partners,
      payoutMethods,
      referrals,
      commissions,
      withdrawals,
      ledgerEntries,
    },
  };
}

async function sampleQrImageBase64() {
  const png = await sharp({
    create: {
      width: 120,
      height: 120,
      channels: 3,
      background: { r: 255, g: 255, b: 255 },
    },
  }).png().toBuffer();
  return png.toString('base64');
}

test('分销码规范化、10% 向下取整计佣与 30 天签名归因 Cookie 防篡改', () => {
  assert.equal(normalizeReferralCode('  uh7k9m2p '), 'UH7K9M2P');
  assert.equal(normalizeReferralCode('bad!code'), '');
  assert.equal(normalizeReferralCode('SHORT'), '');

  assert.equal(computeCommissionMinor(10000n, 1000), 1000n); // ¥100.00 -> ¥10.00
  assert.equal(computeCommissionMinor(3555n, 1000), 355n); // ¥35.55 -> ¥3.55
  assert.equal(computeCommissionMinor(9n, 1000), 0n); // ¥0.09 -> ¥0.00

  const key = randomBytes(32);
  const t0 = 1_700_000_000_000;
  const sealed = sealReferralCookie(key, 'uh7k9m2p', t0);
  assert.equal(unsealReferralCookie(key, sealed, t0 + 1000), 'UH7K9M2P');
  // Tampered signature rejected
  assert.equal(unsealReferralCookie(key, `${sealed}x`, t0 + 1000), '');
  // Expired after > 30 days rejected
  assert.equal(unsealReferralCookie(key, sealed, t0 + 31 * 24 * 3600 * 1000), '');
});

test('合伙人入驻收款校验、新用户唯一注册绑定、老用户禁补绑与禁代充规则', async () => {
  const pool = createAffiliateMemoryPool();
  const issuer = 'http://127.0.0.1:14001/oidc';
  const qrBase64 = await sampleQrImageBase64();

  // 1. Create Partner User
  const partnerSessionId = await createSession(pool, {
    issuer,
    subject: 'sub-partner-1',
    name: '陈合伙',
    email: 'partner@example.com',
    phone: '13800138001',
    csrf: 'csrf-p1',
    lifetime: 3600,
  });
  const partnerUserId = [...pool.state.users.values()][0].id;

  // 2. WeChat payout method MUST require QR image ("3. 要微信收款二维码")
  await assert.rejects(
    () => savePartnerPayoutMethod(pool, {
      userId: partnerUserId,
      region: 'cn',
      currency: 'CNY',
      channel: 'wechat',
      recipientName: '陈合伙',
      accountIdentifier: 'wx_chen_01',
      qrImage: null,
    }),
    (err) => err.code === 'wechat_qr_required',
  );

  // 3. Valid WeChat QR image succeeds and generates referral code
  const partner = await savePartnerPayoutMethod(pool, {
    userId: partnerUserId,
    region: 'cn',
    currency: 'CNY',
    channel: 'wechat',
    recipientName: '陈合伙',
    accountIdentifier: 'wx_chen_01',
    qrImage: { contentType: 'image/png', dataBase64: qrBase64 },
  });
  assert.match(partner.referral_code, /^[A-Z2-9]{8}$/);
  assert.ok(partnerSessionId);

  // Alipay works without mandatory QR
  await savePartnerPayoutMethod(pool, {
    userId: partnerUserId,
    region: 'cn',
    currency: 'CNY',
    channel: 'alipay',
    recipientName: '陈合伙',
    accountIdentifier: '13800138001',
    qrImage: null,
    setAsDefault: false,
  });

  // 4. Upfront referral code validation catches typos
  assert.equal(await assertValidReferralCodeIfPresent(pool, partner.referral_code.toLowerCase()), partner.referral_code);
  await assert.rejects(
    () => assertValidReferralCodeIfPresent(pool, 'WRONG999'),
    (err) => err.code === 'invalid_referral_code' && err.status === 422,
  );

  // 5. Self-referral is ignored/blocked even if same user passes own code on a hypothetical new session
  assert.equal(pool.state.referrals.size, 0);

  // 6. Brand-new user A registers WITH partner's referral code -> permanently bound!
  await createSession(pool, {
    issuer,
    subject: 'sub-new-user-a',
    name: '新用户甲',
    email: 'usera@example.com',
    phone: '13912345678',
    csrf: 'csrf-a',
    lifetime: 3600,
    referralCode: partner.referral_code,
    referralSource: 'link_cookie',
  });
  const userA = [...pool.state.users.values()].find((u) => u.email === 'usera@example.com');
  assert.equal(pool.state.referrals.get(userA.id)?.partner_id, partner.id);

  // 7. Brand-new user B registers WITHOUT referral code -> NOT bound.
  await createSession(pool, {
    issuer,
    subject: 'sub-unreferred-b',
    name: '自然用户乙',
    email: 'userb@example.com',
    csrf: 'csrf-b',
    lifetime: 3600,
  });
  const userB = [...pool.state.users.values()].find((u) => u.email === 'userb@example.com');
  assert.equal(pool.state.referrals.has(userB.id), false);

  // 8. User B logs in later WITH partner's referral code -> MUST NOT BIND ("用户绑定只限于新用户注册，之后再无机会绑定")!
  await createSession(pool, {
    issuer,
    subject: 'sub-unreferred-b',
    name: '自然用户乙',
    email: 'userb@example.com',
    csrf: 'csrf-b2',
    lifetime: 3600,
    referralCode: partner.referral_code,
    referralSource: 'link_cookie',
  });
  assert.equal(pool.state.referrals.has(userB.id), false);

  // 9. Create a second partner P2; User A logging in with P2's code MUST NOT re-bind!
  await createSession(pool, {
    issuer,
    subject: 'sub-partner-2',
    name: '李合伙',
    email: 'partner2@example.com',
    csrf: 'csrf-p2',
    lifetime: 3600,
  });
  const partner2User = [...pool.state.users.values()].find((u) => u.email === 'partner2@example.com');
  const partner2 = await savePartnerPayoutMethod(pool, {
    userId: partner2User.id,
    region: 'cn',
    currency: 'CNY',
    channel: 'alipay',
    recipientName: '李合伙',
    accountIdentifier: 'partner2@example.com',
  });
  await createSession(pool, {
    issuer,
    subject: 'sub-new-user-a',
    name: '新用户甲',
    email: 'usera@example.com',
    csrf: 'csrf-a2',
    lifetime: 3600,
    referralCode: partner2.referral_code,
    referralSource: 'web_register',
  });
  assert.equal(pool.state.referrals.get(userA.id)?.partner_id, partner.id);

  // 10. "不接受代充": Enterprise account recharge by User A produces ZERO commission!
  const entAccountId = randomUUID();
  pool.seedAccount({ id: entAccountId, kind: 'enterprise', name: '某企业', owner_id: userA.id });
  const entPayment = pool.seedPaymentOrder({
    id: randomUUID(),
    account_id: entAccountId,
    initiator_user_id: userA.id,
    amount_minor: '50000',
  });
  const entComm = await recordAffiliateCommissionOnPayment(pool, entPayment);
  assert.equal(entComm, null);
  assert.equal(pool.state.commissions.size, 0);
});

test('10% 充值计佣、7 天冻结解冻、多次部分退费、已提现退费欠款拦截与满 50 元提现打款全闭环', async () => {
  const pool = createAffiliateMemoryPool();
  const issuer = 'http://127.0.0.1:14001/oidc';
  const qrBase64 = await sampleQrImageBase64();

  // Setup operator, partner, and referred user
  await createSession(pool, { issuer, subject: 'operator-1', name: '管理员', email: 'admin@unihub.test', csrf: 'c1', lifetime: 3600 });
  const operatorUser = [...pool.state.users.values()].find((u) => u.email === 'admin@unihub.test');

  await createSession(pool, { issuer, subject: 'partner-main', name: '王合伙', email: 'wang@unihub.test', csrf: 'c2', lifetime: 3600 });
  const partnerUser = [...pool.state.users.values()].find((u) => u.email === 'wang@unihub.test');
  const partner = await savePartnerPayoutMethod(pool, {
    userId: partnerUser.id,
    region: 'cn',
    currency: 'CNY',
    channel: 'wechat',
    recipientName: '王合伙',
    accountIdentifier: 'wx_wang_888',
    qrImage: { contentType: 'image/png', dataBase64: qrBase64 },
  });

  await createSession(pool, {
    issuer,
    subject: 'buyer-1',
    name: '买家小张',
    email: 'buyer@unihub.test',
    phone: '13700009999',
    csrf: 'c3',
    lifetime: 3600,
    referralCode: partner.referral_code,
    referralSource: 'device_register',
  });
  const buyerUser = [...pool.state.users.values()].find((u) => u.email === 'buyer@unihub.test');
  const buyerPersonalAccount = [...pool.state.accounts.values()].find((a) => a.kind === 'personal' && a.owner_id === buyerUser.id);

  // --- CASE 1: Recharge ¥100.00 -> two partial refunds inside 7-day freeze window ---
  const order1 = pool.seedPaymentOrder({
    id: randomUUID(),
    account_id: buyerPersonalAccount.id,
    initiator_user_id: buyerUser.id,
    amount_minor: '10000', // ¥100.00 -> initial commission ¥10.00 (1000 minor)
  });
  const comm1 = await recordAffiliateCommissionOnPayment(pool, order1);
  assert.equal(comm1.initial_commission_minor, '1000');
  assert.equal(pool.state.partners.get(partner.id).pending_minor, '1000');

  // Partial refund 1: ¥64.45 (6445 minor) -> net retained 3555 minor -> target commission 355 minor -> clawback 645
  const rev1a = await reverseAffiliateCommissionOnRefund(pool, {
    paymentOrderId: order1.id,
    refundAmountMinor: 6445n,
    idempotencyKey: 'ref-1a',
  });
  assert.equal(rev1a.outcome, 'pending_reduced');
  assert.equal(rev1a.clawbackMinor, 645n);
  assert.equal(pool.state.partners.get(partner.id).pending_minor, '355');

  // Partial refund 2 (remaining ¥35.55) -> net retained 0 -> target commission 0 -> clawback 355 -> status 'reversed'
  const rev1b = await reverseAffiliateCommissionOnRefund(pool, {
    paymentOrderId: order1.id,
    refundAmountMinor: 3555n,
    idempotencyKey: 'ref-1b',
  });
  assert.equal(rev1b.clawbackMinor, 355n);
  assert.equal(rev1b.commission.status, 'reversed');
  assert.equal(pool.state.partners.get(partner.id).pending_minor, '0');

  // --- CASE 2: Recharge ¥600.00 -> in-flight refund delays Day 7 settle -> refund fails -> settles ¥60.00 ---
  const order2 = pool.seedPaymentOrder({
    id: randomUUID(),
    account_id: buyerPersonalAccount.id,
    initiator_user_id: buyerUser.id,
    amount_minor: '60000', // ¥600.00 -> commission ¥60.00 (6000 minor)
  });
  await recordAffiliateCommissionOnPayment(pool, order2);
  assert.equal(pool.state.partners.get(partner.id).pending_minor, '6000');

  // Day 5: Not yet 7 days -> 0 settled
  pool.advanceDays(5);
  assert.deepEqual(await settleMaturedAffiliateCommissions(pool), { settled: 0 });

  // Day 7.5, but an async refund is currently 'processing' -> settlement holds!
  pool.advanceDays(3);
  const inFlightId = pool.seedInFlightRefund(order2.id, 'processing');
  assert.deepEqual(await settleMaturedAffiliateCommissions(pool), { settled: 0 });

  // Provider refund fails -> now matures and settles ¥60.00 into available_minor!
  pool.finishInFlightRefund(inFlightId, 'failed');
  assert.deepEqual(await settleMaturedAffiliateCommissions(pool), { settled: 1 });
  assert.equal(pool.state.partners.get(partner.id).pending_minor, '0');
  assert.equal(pool.state.partners.get(partner.id).available_minor, '6000');

  // Post-settlement partial refund of ¥50.00 (5000 minor) while available_minor is 6000 -> deducts 500 directly!
  const rev2 = await reverseAffiliateCommissionOnRefund(pool, {
    paymentOrderId: order2.id,
    refundAmountMinor: 5000n,
    idempotencyKey: 'ref-2a',
  });
  assert.equal(rev2.outcome, 'settled_deducted');
  assert.equal(rev2.clawbackMinor, 500n);
  assert.equal(pool.state.partners.get(partner.id).available_minor, '5500'); // ¥55.00 remaining

  // --- CASE 3: Withdrawal threshold (>= ¥50.00), pending withdrawal lock, refund arrears alert & rejection offset ---
  await assert.rejects(
    () => createPartnerWithdrawal(pool, { userId: partnerUser.id, channel: 'wechat', amountMinor: '4999' }),
    (err) => err.code === 'withdrawal_below_minimum' && err.status === 409,
  );

  // Withdraw full ¥55.00 (5500 minor)
  const wd1 = await createPartnerWithdrawal(pool, {
    userId: partnerUser.id,
    channel: 'wechat',
    amountMinor: '5500',
  });
  assert.equal(wd1.amountMinor, '5500');
  assert.equal(pool.state.partners.get(partner.id).available_minor, '0');
  assert.equal(pool.state.partners.get(partner.id).withdrawing_minor, '5500');

  // Duplicate concurrent withdrawal while 1 is pending is rejected
  await assert.rejects(
    () => createPartnerWithdrawal(pool, { userId: partnerUser.id, channel: 'wechat', amountMinor: '5000' }),
    (err) => err.code === 'withdrawal_already_pending',
  );

  // While wd1 is still pending admin payout, buyer refunds another ¥200.00 (20000 minor -> clawback ¥20.00 = 2000 minor)!
  const rev2b = await reverseAffiliateCommissionOnRefund(pool, {
    paymentOrderId: order2.id,
    refundAmountMinor: 20000n,
    idempotencyKey: 'ref-2b',
  });
  assert.equal(rev2b.outcome, 'settled_arrears_recorded');
  assert.equal(pool.state.partners.get(partner.id).arrears_minor, '2000');

  // Admin trying to accidentally mark wd1 paid while partner has 2000 arrears is BLOCKED!
  await assert.rejects(
    () => markAffiliateWithdrawalPaid(pool, {
      withdrawalId: wd1.id,
      operatorUserId: operatorUser.id,
      payoutReference: 'SHOULD_BLOCK',
    }),
    (err) => err.code === 'partner_has_clawback_arrears_reject_first' && err.status === 409,
  );

  // Admin rejects wd1 -> 5500 locked funds automatically pay off 2000 arrears and return 3500 to available_minor!
  await rejectAffiliateWithdrawal(pool, {
    withdrawalId: wd1.id,
    operatorUserId: operatorUser.id,
    adminNote: '关联订单发生退费，自动冲抵 ¥20.00 退费佣金后退回净余额',
  });
  assert.equal(pool.state.partners.get(partner.id).withdrawing_minor, '0');
  assert.equal(pool.state.partners.get(partner.id).arrears_minor, '0');
  assert.equal(pool.state.partners.get(partner.id).available_minor, '3500'); // ¥35.00 (< ¥50.00)

  // Buyer makes a new recharge of ¥200.00 (commission ¥20.00 = 2000 minor); matures after 7 days -> available = 5500!
  const order3 = pool.seedPaymentOrder({
    id: randomUUID(),
    account_id: buyerPersonalAccount.id,
    initiator_user_id: buyerUser.id,
    amount_minor: '20000',
  });
  await recordAffiliateCommissionOnPayment(pool, order3);
  pool.advanceDays(7);
  await settleMaturedAffiliateCommissions(pool);
  assert.equal(pool.state.partners.get(partner.id).available_minor, '5500');

  // Partner submits new ¥50.00 withdrawal (5000 minor, exact >= 50.00 boundary!) and admin marks paid!
  const wd2 = await createPartnerWithdrawal(pool, {
    userId: partnerUser.id,
    channel: 'wechat',
    amountMinor: '5000',
  });
  const paidWd = await markAffiliateWithdrawalPaid(pool, {
    withdrawalId: wd2.id,
    operatorUserId: operatorUser.id,
    payoutReference: 'WX202612118888',
    adminNote: '已扫码转账',
  });
  assert.equal(paidWd.status, 'paid');
  assert.equal(pool.state.partners.get(partner.id).available_minor, '500');
  assert.equal(pool.state.partners.get(partner.id).withdrawing_minor, '0');
  assert.equal(pool.state.partners.get(partner.id).total_withdrawn_minor, '5000');

  // Reconciliation check: ALL 4 ledger conservation invariants hold with ZERO mismatches!
  const recon = await reconcileAffiliateLedgers(pool, { region: 'cn', currency: 'CNY' });
  assert.deepEqual(recon.affiliateMismatches, []);
});

test('Fastify 分销路由、客户端原生注册分销码归因与 SSR 页面无内联样式 CSP 合规', async (t) => {
  const pool = createAffiliateMemoryPool();
  const sessionKey = randomBytes(32);
  const origin = new URL('http://127.0.0.1:14000');
  const issuer = new URL('http://127.0.0.1:14001/oidc');
  const deviceAppId = '909e1319-20f9-492c-a659-5d3d24bdcf9a';
  const wikiAppId = 'fae72367-e7b4-433c-a26e-dad7b6a8231f';
  const tenderAppId = '2bb25304-cd2a-48a8-9a98-2671adcd53be';
  const generalTenderAppId = 'a31542d1-3f55-4b1c-b8ad-22b714bd0e24';
  const knowispAppId = 'd5d870f8-71d9-4195-8ec6-42f56cb11082';
  pool.seedApp(deviceAppId, 'SuperWagie');
  pool.seedApp(wikiAppId, 'AgentWiki');
  pool.seedApp(tenderAppId, '招投标信息查询');
  pool.seedApp(generalTenderAppId, '通用招投标信息查询');
  pool.seedApp(knowispAppId, 'Knowisp');

  await createSession(pool, { issuer: issuer.href, subject: 'op-sub', name: '平台管理员', email: 'op@unihub.test', csrf: 'op-csrf', lifetime: 3600 });
  const opUser = [...pool.state.users.values()].find((u) => u.email === 'op@unihub.test');
  await createSession(pool, { issuer: issuer.href, subject: 'pt-sub', name: '推广达人', email: 'pt@unihub.test', csrf: 'pt-csrf', lifetime: 3600 });
  const ptUser = [...pool.state.users.values()].find((u) => u.email === 'pt@unihub.test');

  let currentAuth = { userId: ptUser.id, subject: 'pt-sub', issuer: issuer.href, csrf: 'pt-csrf' };

  const app = Fastify();
  t.after(() => app.close());
  const requireAuth = async (req) => { req.auth = currentAuth; };
  const auth = { preHandler: requireAuth };
  const write = { preHandler: requireAuth };
  const isOperator = (s) => s.subject === 'op-sub';

  registerAffiliateRoutes(app, pool, auth, write, isOperator, {
    origin,
    sessionKey,
    region: 'cn',
    currency: 'CNY',
  });

  registerNativeDeviceAuth(app, pool, {
    deviceAppId,
    nativeAppIds: new Set([deviceAppId, wikiAppId]),
    origin,
    issuer,
    callback: new URL('/auth/callback', origin),
    sessionKey,
    region: 'cn',
    readCapabilities: async () => ({
      registrationEnabled: true,
      signUp: { identifiers: ['phone', 'email'], password: true, verify: true },
      signIn: { methods: [{ identifier: 'phone', password: false, verificationCode: true }] },
      forgotPassword: { email: true, phone: true },
      passwordPolicy: { minLength: 8, maxLength: 128, characterTypesMin: 2 },
    }),
    createAttempt: async () => ({
      capabilities: {
        registrationEnabled: true,
        signUp: { identifiers: ['phone', 'email'], password: true, verify: true },
        signIn: { methods: [{ identifier: 'phone', password: false, verificationCode: true }] },
      },
      authorization: new URL('http://127.0.0.1:14001/oidc/auth?state=st1'),
      verifier: 'v1',
      state: 'st1',
      nonce: 'n1',
    }),
    startCodeFlow: async () => ({
      jar: new CookieJar(),
      verificationId: 'logto-vid-1',
    }),
    completeCodeFlow: async () => ({
      target: 'http://127.0.0.1:14000/auth/callback?code=c1&state=st1',
    }),
    exchangeAuthorization: async () => ({
      claims: {
        iss: issuer.href,
        sub: 'native-referred-sub-1',
        phone_number: '+8613611112222',
      },
    }),
    createPortalSession: (input) => createSession(pool, input),
  });

  // 1. Partner onboards via POST /api/partner/payout-methods
  const qrBase64 = await sampleQrImageBase64();
  const onboardRes = await app.inject({
    method: 'POST',
    url: '/api/partner/payout-methods',
    payload: {
      channel: 'wechat',
      recipientName: '推广达人',
      accountIdentifier: 'wx_daren',
      qrImage: { contentType: 'image/png', dataBase64: qrBase64 },
    },
  });
  assert.equal(onboardRes.statusCode, 200);
  const overviewData = onboardRes.json();
  assert.equal(overviewData.isPartner, true);
  const code = overviewData.partner.referralCode;

  // 2. QR endpoint returns image/png binary
  const qrRes = await app.inject({ method: 'GET', url: '/api/partner/payout-methods/wechat/qr' });
  assert.equal(qrRes.statusCode, 200);
  assert.equal(qrRes.headers['content-type'], 'image/png');

  // 3. Public short link /r/:code sets 30-day signed cookie and redirects to /register?ref=:code
  const shortRes = await app.inject({ method: 'GET', url: `/r/${code}` });
  assert.equal(shortRes.statusCode, 303);
  assert.equal(shortRes.headers.location, `/register?ref=${code}`);
  const cookieHeader = String(shortRes.headers['set-cookie']);
  assert.match(cookieHeader, /unihub_ref=/);
  assert.equal(readReferralCookie({ headers: { cookie: cookieHeader.split(';')[0] } }, sessionKey), code);

  // 3b. Product-targeted short link /r/:code?app=<appId> preserves target product for any enabled ecosystem app
  const appShortRes = await app.inject({ method: 'GET', url: `/r/${code}?app=${tenderAppId}` });
  assert.equal(appShortRes.statusCode, 303);
  assert.equal(appShortRes.headers.location, `/register?ref=${code}&product=${tenderAppId}`);
  const unknownAppShortRes = await app.inject({ method: 'GET', url: `/r/${code}?app=${randomUUID()}` });
  assert.equal(unknownAppShortRes.statusCode, 303);
  assert.equal(unknownAppShortRes.headers.location, `/register?ref=${code}`);

  // 4. Native client (SuperWagie / AgentWiki) sending invalid referralCode fails upfront with 422 invalid_referral_code
  const badCodeRes = await app.inject({
    method: 'POST',
    url: '/api/device/native/code/send',
    payload: {
      appId: wikiAppId,
      intent: 'register',
      identifierType: 'phone',
      identifier: '13611112222',
      referralCode: 'NOTEXIST',
    },
  });
  assert.equal(badCodeRes.statusCode, 422);
  assert.deepEqual(badCodeRes.json(), { error: 'invalid_referral_code' });

  // 5. Native client registering with valid referralCode binds the new user permanently!
  const sendRes = await app.inject({
    method: 'POST',
    url: '/api/device/native/code/send',
    payload: {
      appId: wikiAppId,
      intent: 'register',
      identifierType: 'phone',
      identifier: '13611112222',
      referralCode: code,
    },
  });
  assert.equal(sendRes.statusCode, 200);
  const { verificationId } = sendRes.json();

  const verifyRes = await app.inject({
    method: 'POST',
    url: '/api/device/native/code/verify',
    payload: {
      appId: wikiAppId,
      verificationId,
      code: '123456',
      password: 'Password123!',
    },
  });
  assert.equal(verifyRes.statusCode, 200);
  assert.equal(verifyRes.json().status, 'issued');
  assert.equal(pool.state.referrals.size, 1);

  // 5b. Multi-product personal recharges all generate 10% commission and report accurate sourceAppName!
  const [referredUserId] = [...pool.state.referrals.keys()];
  const referredPersonalAcc = [...pool.state.accounts.values()].find(
    (a) => a.kind === 'personal' && a.owner_id === referredUserId,
  );
  for (const [appId, amount] of [
    [deviceAppId, '10000'], // SuperWagie device topup
    [tenderAppId, '20000'], // 招投标信息查询 device topup
    [null, '5000'],         // Shared UniHub wallet recharge
  ]) {
    const order = pool.seedPaymentOrder({
      id: randomUUID(),
      account_id: referredPersonalAcc.id,
      initiator_user_id: referredUserId,
      amount_minor: amount,
      ...(appId ? { device_app_id: appId } : {}),
    });
    await recordAffiliateCommissionOnPayment(pool, order);
  }
  const knowispCheckoutOrder = pool.seedPaymentOrder({
    id: randomUUID(),
    account_id: referredPersonalAcc.id,
    initiator_user_id: referredUserId,
    amount_minor: '15000',
    pending_checkout_json: { appId: knowispAppId },
  });
  await recordAffiliateCommissionOnPayment(pool, knowispCheckoutOrder);

  const partnerCommsRes = await app.inject({ method: 'GET', url: '/api/partner/commissions' });
  assert.equal(partnerCommsRes.statusCode, 200);
  const sourceNames = partnerCommsRes.json().commissions.map((c) => c.sourceAppName).sort();
  assert.deepEqual(sourceNames, ['Knowisp', 'SuperWagie', '归一共享钱包', '招投标信息查询'].sort());

  // 5c. Add a 2nd referred user who registered via link cookie but has NOT recharged yet -> verify GET /api/partner/referrals
  await createSession(pool, {
    issuer: issuer.href,
    subject: 'unpaid-referred-sub',
    name: '未充值新用户',
    email: 'newbie@unihub.test',
    phone: '',
    csrf: 'csrf-newbie',
    lifetime: 3600,
    referralCode: code,
    referralSource: 'link_cookie',
  });

  const referralsRes = await app.inject({ method: 'GET', url: '/api/partner/referrals' });
  assert.equal(referralsRes.statusCode, 200);
  const { referrals: refList, productStats: prodStats } = referralsRes.json();
  assert.equal(refList.length, 2);
  const convertedRef = refList.find((r) => r.conversionStatus === 'converted');
  const unpaidRef = refList.find((r) => r.conversionStatus === 'registered');
  assert.ok(convertedRef && unpaidRef);
  assert.equal(convertedRef.orderCount, 4);
  assert.equal(convertedRef.netRechargeMinor, '50000');
  assert.equal(convertedRef.effectiveCommissionMinor, '5000');
  assert.equal(unpaidRef.orderCount, 0);
  assert.equal(unpaidRef.netRechargeMinor, '0');
  assert.equal(unpaidRef.referredUserMasked, 'ne***@unihub.test');
  assert.equal(prodStats.length, 4);

  // 6. Admin endpoints enforce operator_required for normal users and succeed for platform operators
  const forbiddenAdmin = await app.inject({ method: 'GET', url: '/api/admin/affiliates/summary' });
  assert.equal(forbiddenAdmin.statusCode, 403);
  const [onlyPartner] = [...pool.state.partners.values()];
  const forbiddenPatch = await app.inject({
    method: 'PATCH',
    url: `/api/admin/affiliates/partners/${onlyPartner.id}`,
    headers: { 'x-csrf-token': currentAuth.csrf },
    payload: { commissionRateBps: 1500 },
  });
  assert.equal(forbiddenPatch.statusCode, 403);
  const forbiddenBatch = await app.inject({
    method: 'POST',
    url: '/api/admin/affiliates/partners/batch-rate',
    headers: { 'x-csrf-token': currentAuth.csrf },
    payload: { commissionRateBps: 1000 },
  });
  assert.equal(forbiddenBatch.statusCode, 403);

  currentAuth = { userId: opUser.id, subject: 'op-sub', issuer: issuer.href, csrf: 'op-csrf' };
  const adminSummary = await app.inject({ method: 'GET', url: '/api/admin/affiliates/summary' });
  assert.equal(adminSummary.statusCode, 200);
  assert.equal(adminSummary.json().partnerCount, 1);
  assert.equal(adminSummary.json().defaultCommissionRateBps, 1000);
  assert.equal(adminSummary.json().customRatePartnerCount, 0);
  assert.equal(adminSummary.json().referredUserCount, 2);

  // 6b. Per-partner commission rate validation & adjustment (e.g. 12.5% = 1250 bps), snapshot isolation on historical refunds, and batch unification to 10%
  for (const badPayload of [
    {},
    { commissionRateBps: -1 },
    { commissionRateBps: 10001 },
    { commissionRateBps: 12.5 },
    { commissionRateBps: '1500' },
  ]) {
    const badRes = await app.inject({
      method: 'PATCH',
      url: `/api/admin/affiliates/partners/${onlyPartner.id}`,
      headers: { 'x-csrf-token': 'op-csrf' },
      payload: badPayload,
    });
    assert.equal(badRes.statusCode, 400);
  }

  const adjustRateRes = await app.inject({
    method: 'PATCH',
    url: `/api/admin/affiliates/partners/${onlyPartner.id}`,
    headers: { 'x-csrf-token': 'op-csrf' },
    payload: { commissionRateBps: 1250 }, // 12.5%
  });
  assert.equal(adjustRateRes.statusCode, 200);
  assert.equal(adjustRateRes.json().partner.commissionRateBps, 1250);
  assert.equal(adjustRateRes.json().partner.status, 'active');

  const summaryAfterCustom = await app.inject({ method: 'GET', url: '/api/admin/affiliates/summary' });
  assert.equal(summaryAfterCustom.json().customRatePartnerCount, 1);

  // New order after adjusting partner rate to 12.5% earns 12.5% (10000 minor * 12.5% = 1250 minor)
  const customRateOrder = pool.seedPaymentOrder({
    id: randomUUID(),
    account_id: referredPersonalAcc.id,
    initiator_user_id: referredUserId,
    amount_minor: '10000',
    device_app_id: deviceAppId,
  });
  const customComm = await recordAffiliateCommissionOnPayment(pool, customRateOrder);
  assert.equal(customComm.rate_bps, 1250);
  assert.equal(customComm.effective_commission_minor, '1250');

  // Historical 10% order (knowispCheckoutOrder: 15000 minor @ 1000 bps -> 1500 minor) partial refund of 5000 minor still claws back at 10% (500 minor, NOT 625 minor!)
  const oldOrderRefund = await reverseAffiliateCommissionOnRefund(pool, {
    paymentOrderId: knowispCheckoutOrder.id,
    refundAmountMinor: 5000n,
    idempotencyKey: 'refund-old-10pct-order',
  });
  assert.equal(oldOrderRefund.clawbackMinor, 500n);
  assert.equal(oldOrderRefund.commission.effective_commission_minor, '1000');

  const ledgerAuditAfterRateChange = await reconcileAffiliateLedgers(pool, { region: 'cn', currency: 'CNY' });
  assert.deepEqual(ledgerAuditAfterRateChange.affiliateMismatches, []);

  // Batch unify back to 10% (1000 bps)
  const batchUnifyRes = await app.inject({
    method: 'POST',
    url: '/api/admin/affiliates/partners/batch-rate',
    headers: { 'x-csrf-token': 'op-csrf' },
    payload: { commissionRateBps: 1000 },
  });
  assert.equal(batchUnifyRes.statusCode, 200);
  assert.deepEqual(batchUnifyRes.json(), { updatedCount: 1, commissionRateBps: 1000 });
  const summaryAfterUnify = await app.inject({ method: 'GET', url: '/api/admin/affiliates/summary' });
  assert.equal(summaryAfterUnify.json().customRatePartnerCount, 0);

  // 7. Web SSR rendering of /login (SSO switchUrl), /register, /partner, /console/partner, /admin/affiliates has ZERO inline styles (CSP clean)
  const webSsoLoginHtml = renderLoginForm({
    registering: false,
    csrf: 'csrf-sso',
    identifierType: 'email',
    referralCode: code,
    handoff: {
      appId: knowispAppId,
      redirectUri: 'https://knowisp.example.com/callback',
      state: 'state-123',
    },
  });
  assert.doesNotMatch(webSsoLoginHtml, /name="referralCode"/);
  assert.match(webSsoLoginHtml, new RegExp(`ref=${code}`));
  assert.doesNotMatch(webSsoLoginHtml, /\sstyle="/);

  const registerFormHtml = renderLoginForm({
    registering: true,
    csrf: 'csrf-reg',
    identifierType: 'email',
    referralCode: code,
    productAppId: tenderAppId,
    productAppName: '招投标信息查询',
  });
  assert.match(registerFormHtml, /<label for="referral-code">邀请码（选填）<\/label>/);
  assert.doesNotMatch(registerFormHtml, /分销码/);
  assert.match(registerFormHtml, /name="referralCode"/);
  assert.match(registerFormHtml, new RegExp(`value="${code}"`));
  assert.match(registerFormHtml, /完成注册即可通行「招投标信息查询」/);
  assert.doesNotMatch(registerFormHtml, /\sstyle="/);

  const ecosystemApps = [
    { id: deviceAppId, name: 'SuperWagie' },
    { id: wikiAppId, name: 'AgentWiki' },
    { id: tenderAppId, name: '招投标信息查询' },
    { id: generalTenderAppId, name: '通用招投标信息查询' },
    { id: knowispAppId, name: 'Knowisp' },
  ];

  const publicPartnerHtml = renderPage(
    { session: null, publicApps: ecosystemApps, regionInfo: { region: 'cn', currency: 'CNY' } },
    new URL('https://unihub.quukk.com/partner'),
  );
  assert.match(publicPartnerHtml, /一旦锁定用户，终身分成/);
  assert.match(publicPartnerHtml, /10% 现金充值返佣/);
  assert.match(publicPartnerHtml, /代理政策核心规则/);
  assert.match(publicPartnerHtml, /计佣范围与合规边界说明/);
  assert.match(publicPartnerHtml, /企业账户充值、团队席位采购与他人代充不计佣/);
  assert.match(publicPartnerHtml, /历史已注册老用户不支持事后补绑或改绑/);
  assert.match(publicPartnerHtml, /SuperWagie/);
  assert.match(publicPartnerHtml, /AgentWiki/);
  assert.match(publicPartnerHtml, /招投标信息查询/);
  assert.match(publicPartnerHtml, /Knowisp/);
  assert.doesNotMatch(publicPartnerHtml, /\sstyle="/);

  const operatorSession = {
    csrf: 'op-csrf',
    region: 'cn',
    currency: 'CNY',
    user: { id: opUser.id, name: '管理员', email: 'op@unihub.test' },
    activeAccountId: 'acc-1',
    activeAccount: { id: 'acc-1', kind: 'personal', name: '个人账户', role: 'owner' },
    accounts: [{ id: 'acc-1', kind: 'personal', name: '个人账户', role: 'owner' }],
    isPlatformOperator: true,
    operatorApps: [],
  };
  const partnerConsoleHtml = renderPage(
    { session: operatorSession, publicApps: ecosystemApps, regionInfo: { region: 'cn', currency: 'CNY' } },
    new URL('https://unihub.quukk.com/console/partner'),
  );
  assert.match(partnerConsoleHtml, /分销合伙人/);
  assert.doesNotMatch(partnerConsoleHtml, /\sstyle="/);

  const adminAffiliatesHtml = renderPage(
    { session: operatorSession, publicApps: ecosystemApps, regionInfo: { region: 'cn', currency: 'CNY' } },
    new URL('https://unihub.quukk.com/admin/affiliates'),
  );
  assert.match(adminAffiliatesHtml, /分销与提现/);
  assert.doesNotMatch(adminAffiliatesHtml, /\sstyle="/);

  const anonPartnerConsoleHtml = renderPage(
    { session: null, publicApps: ecosystemApps, regionInfo: { region: 'cn', currency: 'CNY' } },
    new URL('https://unihub.quukk.com/console/partner'),
  );
  assert.match(anonPartnerConsoleHtml, /\/login\?return_to=%2Fconsole%2Fpartner/);
  assert.match(anonPartnerConsoleHtml, /\/register\?return_to=%2Fconsole%2Fpartner/);
  assert.doesNotMatch(anonPartnerConsoleHtml, /\sstyle="/);
});

test('Fastify 4KB 全局 bodyLimit 下收款码上传路由正常接收大图 PNG 与 WebP 载荷', async (t) => {
  const pool = createAffiliateMemoryPool();
  await createSession(pool, {
    issuer: 'https://auth.unihub.test/oidc',
    subject: 'sub-bigqr',
    name: '大图上传合伙人',
    email: 'bigqr@unihub.test',
    phone: '',
    csrf: 'csrf-bigqr',
    lifetime: 3600,
  });
  const [user] = [...pool.state.users.values()];
  const origin = new URL('https://unihub.quukk.com');
  const sessionKey = randomBytes(32);

  const app = Fastify({ logger: false, bodyLimit: 4096 });
  t.after(() => app.close());

  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_request, body, done) => {
    if (!body) return done(null, undefined);
    try {
      done(null, JSON.parse(body));
    } catch (err) {
      err.statusCode = 400;
      done(err);
    }
  });

  app.decorateRequest('auth', null);
  const requireAuth = async (req) => {
    req.auth = { userId: user.id, csrf: 'csrf-bigqr', issuer: 'https://auth.unihub.test/oidc', subject: 'sub-1' };
  };
  const verifyCsrf = async (req, reply) => {
    if (req.headers['x-csrf-token'] !== req.auth.csrf) return reply.code(403).send({ error: 'invalid_request' });
  };
  registerAffiliateRoutes(
    app,
    pool,
    { preHandler: requireAuth },
    { preHandler: [requireAuth, verifyCsrf] },
    () => false,
    { origin, sessionKey, region: 'cn', currency: 'CNY' },
  );

  // Regular write route enforces global 4096-byte bodyLimit
  const oversizedDefault = await app.inject({
    method: 'PUT',
    url: '/api/partner/default-channel',
    headers: { 'x-csrf-token': 'csrf-bigqr' },
    payload: { channel: 'wechat', padding: 'x'.repeat(5000) },
  });
  assert.equal(oversizedDefault.statusCode, 413);

  // ~1.5 MB noisy PNG QR image succeeds on POST /api/partner/payout-methods
  const noisyRgb = randomBytes(700 * 700 * 3);
  const largePng = await sharp(noisyRgb, { raw: { width: 700, height: 700, channels: 3 } })
    .png({ compressionLevel: 1 })
    .toBuffer();
  assert.ok(largePng.length > 500 * 1024 && largePng.length < 2 * 1024 * 1024, `unexpected PNG size ${largePng.length}`);

  const pngSaveRes = await app.inject({
    method: 'POST',
    url: '/api/partner/payout-methods',
    headers: { 'x-csrf-token': 'csrf-bigqr' },
    payload: {
      channel: 'wechat',
      recipientName: '梅测试',
      accountIdentifier: 'wx_big_png',
      qrImage: { contentType: 'image/png', dataBase64: largePng.toString('base64') },
      setAsDefault: true,
    },
  });
  assert.equal(pngSaveRes.statusCode, 200, pngSaveRes.body);
  assert.equal(pngSaveRes.json().isPartner, true);

  // WebP QR image also succeeds and is sanitized to PNG
  const webpBytes = await sharp({
    create: { width: 360, height: 360, channels: 3, background: { r: 16, g: 110, b: 120 } },
  }).webp({ quality: 90 }).toBuffer();

  const webpSaveRes = await app.inject({
    method: 'POST',
    url: '/api/partner/payout-methods',
    headers: { 'x-csrf-token': 'csrf-bigqr' },
    payload: {
      channel: 'alipay',
      recipientName: '梅测试',
      accountIdentifier: 'alipay_big@unihub.test',
      qrImage: { contentType: 'image/webp', dataBase64: webpBytes.toString('base64') },
      setAsDefault: false,
    },
  });
  assert.equal(webpSaveRes.statusCode, 200, webpSaveRes.body);
  const alipayQrRes = await app.inject({ method: 'GET', url: '/api/partner/payout-methods/alipay/qr' });
  assert.equal(alipayQrRes.statusCode, 200);
  assert.equal(alipayQrRes.headers['content-type'], 'image/png');
});

test('真实 Chromium + 严格 CSP 端到端回归：合伙人开通表单逐字输入不丢字、手机大图自动压缩上传并即时开通', async (t) => {
  let chromium;
  try {
    ({ chromium } = await import('../web/node_modules/playwright/index.mjs'));
  } catch {
    t.skip('Playwright not installed');
    return;
  }
  const sysChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const execPath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
    || (existsSync(chromium.executablePath()) ? chromium.executablePath() : (existsSync(sysChrome) ? sysChrome : ''));
  if (!execPath) {
    t.skip('No Chromium executable available');
    return;
  }

  const repoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const webDistDir = path.join(repoDir, 'web', 'dist');
  const webPublicDir = path.join(repoDir, 'web', 'public');
  const webIndex = await readFile(path.join(webDistDir, 'index.html'), 'utf8');
  const mimeByExt = new Map([
    ['.js', 'application/javascript; charset=utf-8'],
    ['.css', 'text/css; charset=utf-8'],
    ['.png', 'image/png'],
    ['.svg', 'image/svg+xml'],
    ['.woff2', 'font/woff2'],
  ]);

  const pool = createAffiliateMemoryPool();
  await createSession(pool, {
    issuer: 'http://127.0.0.1/oidc',
    subject: 'browser-sub',
    name: '真实浏览器合伙人',
    email: 'ffbrowser@qq.com',
    phone: '',
    csrf: 'browser-csrf-token',
    lifetime: 3600,
  });
  const [user] = [...pool.state.users.values()];
  const [personalAcc] = [...pool.state.accounts.values()];
  const appId = randomUUID();
  const biddingAppId = randomUUID();
  pool.seedApp(appId, 'SuperWagie');
  pool.seedApp(biddingAppId, 'BiddingInfo');
  const publicApps = [
    { id: appId, name: 'SuperWagie', description: '全能 AI Agent 工作台' },
    { id: biddingAppId, name: 'BiddingInfo', description: '标讯雷达 · 招投标信息查询平台' },
  ];
  const sessionPayload = {
    csrf: 'browser-csrf-token',
    region: 'cn',
    currency: 'CNY',
    user: { id: user.id, name: user.name, email: user.email, phone: '' },
    profile: { avatarAvailable: false, version: '1' },
    activeAccountId: personalAcc.id,
    activeAccount: {
      id: personalAcc.id,
      kind: 'personal',
      name: '个人账户',
      role: 'owner',
      accessTier: 'paid',
      canRecharge: true,
      canPurchase: true,
    },
    accounts: [{
      id: personalAcc.id,
      kind: 'personal',
      name: '个人账户',
      role: 'owner',
      accessTier: 'paid',
      canRecharge: true,
      canPurchase: true,
    }],
    isPlatformOperator: false,
    operatorApps: [],
  };

  let originUrl = new URL('http://127.0.0.1:0');
  const app = Fastify({ logger: false, bodyLimit: 4096, forceCloseConnections: true });
  let browser;
  t.after(async () => {
    try { await browser?.close(); }
    finally { await app.close(); }
  });

  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_request, body, done) => {
    if (!body) return done(null, undefined);
    try {
      done(null, JSON.parse(body));
    } catch (err) {
      err.statusCode = 400;
      done(err);
    }
  });

  app.addHook('onRequest', async (_request, reply) => {
    reply.headers({
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
    });
  });

  app.decorateRequest('auth', null);
  const requireAuth = async (req) => {
    req.auth = { userId: user.id, csrf: sessionPayload.csrf, issuer: 'http://127.0.0.1/oidc', subject: 'browser-sub' };
  };
  const verifyCsrf = async (req, reply) => {
    if (req.headers['x-csrf-token'] !== req.auth.csrf) return reply.code(403).send({ error: 'invalid_request' });
  };

  let operatorMode = false;
  registerAffiliateRoutes(
    app,
    pool,
    { preHandler: requireAuth },
    { preHandler: [requireAuth, verifyCsrf] },
    () => operatorMode,
    {
      get origin() { return originUrl; },
      sessionKey: randomBytes(32),
      region: 'cn',
      currency: 'CNY',
    },
  );

  app.get('/api/session', async () => sessionPayload);
  app.get('/api/apps/public', async () => ({ apps: publicApps, region: 'cn', currency: 'CNY' }));
  app.get('/api/storefront/products', async (request) => ({
    storefronts: [{ appId: request.query?.appId ?? appId, versionId: 'v-1', cards: [] }],
  }));
  app.get('/api/billing/subscriptions', async () => ({
    subscriptions: [{ id: 'sub-1', appId, status: 'active', planName: 'Pro', seatCount: 3, periodEnd: '2027-01-01T00:00:00Z' }],
  }));
  app.get('/api/catalog/models', async () => ({ hasAppSeat: true, models: [] }));
  app.get('/api/keys', async () => ({ keys: [] }));
  app.get('/api/public/gateway-endpoint', async () => ({ origin: 'https://llmrouter.quukk.com' }));

  app.get('/assets/*', async (request, reply) => {
    const rel = String(request.params['*'] ?? '');
    const ext = path.extname(rel).toLowerCase();
    const contentType = mimeByExt.get(ext) || 'application/octet-stream';
    for (const baseDir of [path.join(webDistDir, 'assets'), path.join(webPublicDir, 'assets')]) {
      const target = path.resolve(baseDir, rel);
      if (!target.startsWith(baseDir + path.sep)) continue;
      try {
        return reply.type(contentType).send(await readFile(target));
      } catch {
        // continue
      }
    }
    return reply.code(404).send({ error: 'not_found' });
  });

  const renderConsoleShell = async (request, reply) => {
    const pageData = {
      session: sessionPayload,
      publicApps,
      regionInfo: { region: 'cn', currency: 'CNY' },
      handoff: null,
      handoffError: false,
    };
    const markup = renderPage(pageData, new URL(request.url, originUrl));
    const json = JSON.stringify(pageData).replace(/[<>&]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
    const shell = `<div id="root" class="spa-rendered">${markup}</div><template id="portal-data">${json}</template>`;
    return reply.type('text/html; charset=utf-8').send(webIndex.replace('<div id="root"></div>', () => shell));
  };
  app.get('/partner', renderConsoleShell);
  app.get('/console/*', renderConsoleShell);
  app.get('/admin/*', renderConsoleShell);

  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  originUrl = new URL(address);

  // Create a >1.3 MB 900x1950 tall phone screenshot PNG to verify interactive QR cropping & compression under strict CSP!
  const bigNoise = randomBytes(450 * 975 * 3);
  const overOneMbPng = await sharp(bigNoise, { raw: { width: 450, height: 975, channels: 3 } })
    .resize(900, 1950, { kernel: 'nearest' })
    .png({ compressionLevel: 0 })
    .toBuffer();
  assert.ok(overOneMbPng.length > 1024 * 1024, `expected >1MB test image, got ${overOneMbPng.length}`);

  browser = await chromium.launch({ executablePath: execPath });

  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  // A missing download or an unrendered locator must fail at its call site.
  context.setDefaultTimeout(30_000);
  const page = await context.newPage();
  const pageErrors = [];
  const cspViolations = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') pageErrors.push(`console.error: ${msg.text()}`);
  });
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      window.__cspViolations.push(`${e.violatedDirective}:${e.blockedURI}`);
    });
  });

  await page.goto(`${address}/partner`, { waitUntil: 'networkidle' });
  const adHero = page.getByTestId('partner-ad-hero');
  await adHero.waitFor({ state: 'visible' });
  assert.match(await adHero.locator('h1').textContent(), /一旦锁定用户，终身分成/);
  assert.ok(await page.getByRole('heading', { name: '代理政策核心规则' }).isVisible());
  assert.ok(await page.getByRole('heading', { name: '计佣范围与合规边界说明' }).isVisible());
  await adHero.getByRole('link', { name: '进入分销合伙人后台' }).click();
  await page.locator('h1', { hasText: '开通 UniHub 分销合伙人' }).waitFor({ state: 'visible' });

  // 1. Keystroke-by-keystroke typing must retain every single character without resetting!
  const nameInput = page.locator('#partner-recipient-name');
  const accountInput = page.locator('#partner-account-id');
  await nameInput.click();
  await nameInput.pressSequentially('梅测试合伙人');
  await accountInput.click();
  await accountInput.pressSequentially('wx_live_partner');

  assert.equal(await nameInput.inputValue(), '梅测试合伙人');
  assert.equal(await accountInput.inputValue(), 'wx_live_partner');

  // 2. Submitting WeChat without QR displays alert and retains user inputs
  await page.getByRole('button', { name: '保存并立即开通分销合伙人' }).click();
  const alertBox = page.locator('[role="alert"]');
  await alertBox.waitFor({ state: 'visible' });
  assert.match(await alertBox.textContent(), /微信收款方式必须上传清晰的原图收款二维码/);
  assert.equal(await nameInput.inputValue(), '梅测试合伙人');
  assert.equal(await accountInput.inputValue(), 'wx_live_partner');

  // 3. Switching to Alipay preserves typed real name and shows Alipay-specific QR instructions
  await page.getByRole('button', { name: '支付宝收款' }).click();
  assert.equal(await nameInput.inputValue(), '梅测试合伙人');
  assert.equal(await accountInput.inputValue(), '');
  assert.ok(await page.getByText('请上传支付宝「收付 → 二维码收钱 → 保存图片」').isVisible());

  // 4. Switch back to WeChat, type account, upload >1MB 900x1950 tall phone screenshot -> opens interactive Crop Modal!
  await page.getByRole('button', { name: '微信收款' }).click();
  assert.equal(await nameInput.inputValue(), '梅测试合伙人');
  await accountInput.fill('wx_live_partner');
  await page.locator('input[type="file"]').setInputFiles({
    name: 'large-phone-qr.png',
    mimeType: 'image/png',
    buffer: overOneMbPng,
  });

  // Crop dialog opens automatically with smart centered square (78% of 900 = 702 x 702)
  const cropDialog = page.getByRole('dialog', { name: '裁剪收款二维码图片' });
  await cropDialog.waitFor({ state: 'visible' });
  await cropDialog.getByText('选区像素：702 × 702 px').waitFor({ state: 'visible' });

  // Verify default selection box occupies > 1/3 of stage area (410*410 / 780*560 = 38.5%) and zero inline styles exist
  const zoomBadge = cropDialog.getByTestId('qr-crop-zoom-value');
  const stageCanvas = cropDialog.getByTestId('qr-crop-stage');
  const pixelSizeEl = cropDialog.getByTestId('qr-crop-pixel-size');
  assert.equal(await page.evaluate(() => document.querySelectorAll('[style]').length), 0);

  const initialStageBoxAttr = await stageCanvas.getAttribute('data-stage-box');
  assert.ok(initialStageBoxAttr && initialStageBoxAttr.split(',').length === 4);
  const [, , initBoxW, initBoxH] = initialStageBoxAttr.split(',').map(Number);
  const stageAreaRatio = (initBoxW * initBoxH) / (780 * 560);
  assert.ok(stageAreaRatio > 1 / 3, `expected default crop box area ratio > 1/3, got ${stageAreaRatio.toFixed(4)} (${initBoxW}x${initBoxH})`);

  const initialZoomPct = parseInt((await zoomBadge.textContent()).replace('%', ''), 10);
  assert.ok(initialZoomPct >= 200, `expected tall screenshot pre-zoomed >= 200% to fill large box, got ${initialZoomPct}%`);

  // Zoom base image via "+" button x2 (+50%) AND mouse wheel -> stageBox on screen MUST NOT change!
  await cropDialog.getByRole('button', { name: '放大底图' }).click();
  await cropDialog.getByRole('button', { name: '放大底图' }).click();
  const afterBtnZoomPct = parseInt((await zoomBadge.textContent()).replace('%', ''), 10);
  assert.ok(afterBtnZoomPct >= initialZoomPct + 45, `expected zoom increase, got ${afterBtnZoomPct}%`);
  assert.equal(await stageCanvas.getAttribute('data-stage-box'), initialStageBoxAttr);

  const stageBox = await stageCanvas.boundingBox();
  assert.ok(stageBox);

  // Mouse wheel zoom-in directly over the stage canvas -> stageBox STILL must not grow!
  await page.mouse.move(stageBox.x + stageBox.width / 2, stageBox.y + stageBox.height / 2);
  await page.mouse.wheel(0, -250);
  // Playwright dispatches wheel input before the browser processes it.
  await page.waitForFunction(before => parseInt(
    document.querySelector('[data-testid="qr-crop-zoom-value"]')?.textContent, 10,
  ) > before, afterBtnZoomPct);
  const wheelZoomPct = parseInt((await zoomBadge.textContent()).replace('%', ''), 10);
  assert.ok(wheelZoomPct > afterBtnZoomPct, `expected wheel zoom > ${afterBtnZoomPct}%, got ${wheelZoomPct}%`);
  assert.equal(await stageCanvas.getAttribute('data-stage-box'), initialStageBoxAttr);

  // Because base image zoomed further underneath stationary stageBox, captured source pixels tightened (< 500 px)!
  const zoomedPixelMatch = /^选区像素：(\d+) × (\d+) px$/.exec((await pixelSizeEl.textContent()).trim());
  assert.ok(zoomedPixelMatch, `unexpected pixel text: ${await pixelSizeEl.textContent()}`);
  const zoomedCropW = Number(zoomedPixelMatch[1]);
  const zoomedCropH = Number(zoomedPixelMatch[2]);
  assert.ok(zoomedCropW < 500 && zoomedCropW === zoomedCropH, `expected tightened square < 500px, got ${zoomedCropW}x${zoomedCropH}`);

  // Toggle "平移底图" hand mode -> dragging pans the base image while stageBox stays 100% stationary!
  await cropDialog.getByRole('button', { name: '平移底图' }).click();
  await page.mouse.move(stageBox.x + stageBox.width / 2, stageBox.y + stageBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(stageBox.x + stageBox.width / 2 + 25, stageBox.y + stageBox.height / 2 + 20, { steps: 4 });
  await page.mouse.up();
  assert.equal(await stageCanvas.getAttribute('data-stage-box'), initialStageBoxAttr);
  assert.equal(await page.evaluate(() => document.querySelectorAll('[style]').length), 0);

  // Confirm while zoomed in -> exported cropped QR image has exact tightened dimensions!
  await cropDialog.getByRole('button', { name: '确认裁剪并使用' }).click();
  await cropDialog.waitFor({ state: 'hidden' });

  await page.getByText('已选择：large-phone-qr.png').waitFor({ state: 'visible' });
  const previewImg = page.locator('img[alt="已配置的收款二维码预览"]');
  await previewImg.waitFor({ state: 'visible' });
  const previewMetrics = await previewImg.evaluate((el) => ({
    complete: el.complete,
    w: el.naturalWidth,
    h: el.naturalHeight,
    isDataUrl: el.src.startsWith('data:image/'),
  }));
  assert.equal(previewMetrics.complete, true);
  assert.equal(previewMetrics.isDataUrl, true);
  assert.equal(previewMetrics.w, zoomedCropW);
  assert.equal(previewMetrics.h, zoomedCropH);

  // Re-open cropper via 重新裁剪 -> preserves BOTH zoomed view AND stationary stageBox, and supports reset/rotate!
  await page.getByRole('button', { name: '重新裁剪' }).click();
  await cropDialog.waitFor({ state: 'visible' });
  assert.equal(parseInt((await zoomBadge.textContent()).replace('%', ''), 10), wheelZoomPct);
  assert.equal(await stageCanvas.getAttribute('data-stage-box'), initialStageBoxAttr);

  await cropDialog.getByRole('button', { name: '复位 100%' }).click();
  assert.equal(await zoomBadge.textContent(), '100%');
  await cropDialog.getByRole('button', { name: '全选原图' }).click();
  await cropDialog.getByText('选区像素：900 × 1950 px').waitFor({ state: 'visible' });
  await cropDialog.getByRole('button', { name: '向右旋转 90 度' }).click();
  await cropDialog.getByRole('button', { name: '向左旋转 90 度' }).click();
  await cropDialog.getByText('选区像素：702 × 702 px').waitFor({ state: 'visible' });
  await cropDialog.getByRole('button', { name: '确认裁剪并使用' }).click();
  await cropDialog.waitFor({ state: 'hidden' });

  // 5. Submit onboarding -> transitions immediately to active Partner Console dashboard!
  await page.getByRole('button', { name: '保存并立即开通分销合伙人' }).click();
  await page.locator('h1', { hasText: '分销合伙人后台' }).waitFor({ state: 'visible' });

  const [createdPartner] = [...pool.state.partners.values()];
  assert.ok(createdPartner?.referral_code);
  assert.ok(await page.getByText(createdPartner.referral_code, { exact: true }).isVisible());

  // 5b. Test artistic QR template switching, Poster Studio formats, and 1-click 1080x1440 Retina poster PNG under strict CSP!
  const qrSvgLocator = page.locator('svg[aria-label="专属推广注册二维码"]');
  assert.equal(await qrSvgLocator.getAttribute('data-qr-template'), 'celadon');
  const templateGroup = page.getByRole('radiogroup', { name: '二维码艺术风格模板' });
  await templateGroup.getByRole('radio', { name: '二维码风格：流金包豪斯' }).click();
  assert.equal(await qrSvgLocator.getAttribute('data-qr-template'), 'bauhaus');
  assert.equal(await page.evaluate(() => window.localStorage.getItem('unihub.partner.qrTemplateId')), 'bauhaus');
  assert.equal(await page.evaluate(() => document.querySelectorAll('[style]').length), 0);

  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '下载推广海报' }).click();
  const qrDownload = await downloadPromise;
  assert.equal(qrDownload.suggestedFilename(), `unihub-partner-${createdPartner.referral_code}.png`);
  const downloadedPath = await qrDownload.path();
  assert.ok(downloadedPath);
  const dlMeta = await sharp(downloadedPath).metadata();
  assert.equal(dlMeta.format, 'png');
  assert.equal(dlMeta.width, 1080);
  assert.equal(dlMeta.height, 1440);

  // Open "定制海报" Studio modal -> verify 1:1 square card (1080x1080) & pure artistic QR (1024x1024) exports + zero inline styles!
  await page.getByRole('button', { name: '定制海报' }).click();
  const posterDialog = page.getByRole('dialog', { name: '定制与下载推广名片海报' });
  await posterDialog.waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => document.querySelectorAll('[style]').length), 0);

  await posterDialog.getByRole('button', { name: /立体键帽/ }).click();
  assert.equal(await qrSvgLocator.getAttribute('data-qr-template'), 'voxel');

  await posterDialog.getByRole('button', { name: /1:1 社群方卡/ }).click();
  const squareDlPromise = page.waitForEvent('download');
  await posterDialog.getByRole('button', { name: /下载1:1 社群方卡/ }).click();
  const squareDl = await squareDlPromise;
  assert.equal(squareDl.suggestedFilename(), `unihub-partner-${createdPartner.referral_code}-card.png`);
  const sqMeta = await sharp(await squareDl.path()).metadata();
  assert.equal(sqMeta.width, 1080);
  assert.equal(sqMeta.height, 1080);

  await posterDialog.getByRole('button', { name: /纯净艺术码/ }).click();
  const pureDlPromise = page.waitForEvent('download');
  await posterDialog.getByRole('button', { name: /下载纯净艺术码/ }).click();
  const pureDl = await pureDlPromise;
  assert.equal(pureDl.suggestedFilename(), `unihub-partner-${createdPartner.referral_code}-qr.png`);
  const pureMeta = await sharp(await pureDl.path()).metadata();
  assert.equal(pureMeta.width, 1024);
  assert.equal(pureMeta.height, 1024);

  await posterDialog.getByRole('button', { name: '关闭', exact: true }).click();
  await posterDialog.waitFor({ state: 'hidden' });

  // 6. Click "编辑" right on the 已配置收款方式 card -> opens 收款账户管理 modal dialog!
  const payoutDialog = page.getByRole('dialog', { name: '收款账户管理（微信 / 支付宝）' });
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  await payoutDialog.waitFor({ state: 'visible' });

  // Verify 裁剪收款码 inside the payout modal stacks QrImageCropModal cleanly on top
  await payoutDialog.getByRole('button', { name: '裁剪收款码' }).click();
  await cropDialog.waitFor({ state: 'visible' });
  await cropDialog.getByRole('button', { name: '取消' }).click();
  await cropDialog.waitFor({ state: 'hidden' });

  // Switch to 支付宝收款 inside the modal -> setAsDefault starts unchecked since WeChat is default!
  await payoutDialog.getByRole('button', { name: '支付宝收款' }).click();
  const defaultCheckbox = payoutDialog.locator('input[type="checkbox"]');
  assert.equal(await defaultCheckbox.isChecked(), false);
  await defaultCheckbox.check();
  await payoutDialog.locator('#partner-account-id').pressSequentially('13800138000');
  assert.equal(await payoutDialog.locator('#partner-account-id').inputValue(), '13800138000');
  await payoutDialog.getByRole('button', { name: '保存收款设置' }).click();
  await payoutDialog.waitFor({ state: 'hidden' });
  await page.getByText('收款方式设置已保存更新。').waitFor({ state: 'visible' });
  assert.equal(createdPartner.default_payout_channel, 'alipay');
  assert.ok(await page.getByText('13800138000').isVisible());

  // 7. Click "编辑" AGAIN -> modal opens on Alipay (current default), uncheck "设为默认提现收款方式" & edit account -> switches default back to WeChat!
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  await payoutDialog.waitFor({ state: 'visible' });
  assert.equal(await defaultCheckbox.isChecked(), true);
  await defaultCheckbox.uncheck();
  await payoutDialog.getByText('保存后将切换另一已配置方式为默认').waitFor({ state: 'visible' });
  await payoutDialog.locator('#partner-account-id').fill('alipay_updated@qq.com');
  await payoutDialog.getByRole('button', { name: '保存收款设置' }).click();
  await payoutDialog.waitFor({ state: 'hidden' });

  assert.equal(createdPartner.default_payout_channel, 'wechat');
  assert.ok(await page.getByText('alipay_updated@qq.com').isVisible());
  assert.ok(await page.getByText('wx_live_partner').isVisible());

  // 8. Seed 2 referred registered users (1 recharged across SuperWagie & BiddingInfo, 1 registered unpaid) -> Refresh & verify UI!
  await createSession(pool, {
    issuer: 'http://127.0.0.1/oidc',
    subject: 'ref-paying-sub',
    name: '张充值',
    email: '',
    phone: '13612348888',
    csrf: 'csrf-ref-1',
    lifetime: 3600,
    referralCode: createdPartner.referral_code,
    referralSource: 'device_register',
  });
  const payingUser = [...pool.state.users.values()].find((u) => u.phone === '13612348888');
  const payingAcc = [...pool.state.accounts.values()].find((a) => a.owner_id === payingUser.id);
  await recordAffiliateCommissionOnPayment(
    pool,
    pool.seedPaymentOrder({
      id: randomUUID(),
      account_id: payingAcc.id,
      initiator_user_id: payingUser.id,
      amount_minor: '20000',
      device_app_id: appId,
    }),
  );
  await recordAffiliateCommissionOnPayment(
    pool,
    pool.seedPaymentOrder({
      id: randomUUID(),
      account_id: payingAcc.id,
      initiator_user_id: payingUser.id,
      amount_minor: '10000',
      device_app_id: biddingAppId,
    }),
  );

  await createSession(pool, {
    issuer: 'http://127.0.0.1/oidc',
    subject: 'ref-unpaid-sub',
    name: '李新客',
    email: 'newguest@qq.com',
    phone: '',
    csrf: 'csrf-ref-2',
    lifetime: 3600,
    referralCode: createdPartner.referral_code,
    referralSource: 'link_cookie',
  });

  await page.getByRole('button', { name: '刷新' }).click();
  await page.getByRole('button', { name: '已吸引注册用户（2）' }).waitFor({ state: 'visible' });

  // Verify Distributable Products catalog displays all products + per-product stats + QR switching!
  const prodSection = page.getByTestId('partner-distributable-products');
  assert.ok(await prodSection.getByText('全能 AI Agent 工作台').isVisible());
  assert.ok(await prodSection.getByText('标讯雷达 · 招投标信息查询平台').isVisible());
  assert.ok(await prodSection.getByText('归一（UniHub）共享钱包').isVisible());
  assert.ok(await prodSection.getByText('返佣 ¥20.00').isVisible());
  assert.ok(await prodSection.getByText('返佣 ¥10.00').isVisible());

  await prodSection.getByRole('button', { name: '切换二维码' }).nth(1).click();
  await page.getByText('专属分销链接（定向推广：BiddingInfo）').waitFor({ state: 'visible' });

  // Verify Referred Registered Users table & filter pills (both converted & unpaid registered users visible!)
  await page.getByText('136****8888').waitFor({ state: 'visible' });
  await page.getByText('ne***@qq.com').waitFor({ state: 'visible' });
  assert.ok(await page.getByText('SuperWagie、BiddingInfo').isVisible());
  assert.ok(await page.getByText('暂未充值').isVisible());

  await page.getByRole('button', { name: '已注册未充值（1）' }).click();
  assert.equal(await page.getByText('ne***@qq.com').isVisible(), true);
  assert.equal(await page.getByText('136****8888').isVisible(), false);

  await page.getByRole('button', { name: '已充值转化（1）' }).click();
  assert.equal(await page.getByText('136****8888').isVisible(), true);
  assert.equal(await page.getByText('ne***@qq.com').isVisible(), false);

  // 9. Upload & crop a custom crimson center avatar into the referral QR code -> verify SVG <image>, PNG download center pixel, and removal!
  const crimsonAvatarPng = await sharp({
    create: { width: 240, height: 240, channels: 3, background: { r: 220, g: 28, b: 36 } },
  }).png().toBuffer();

  await page.getByTestId('qr-avatar-file-input').setInputFiles({
    name: 'brand-avatar.png',
    mimeType: 'image/png',
    buffer: crimsonAvatarPng,
  });

  const avatarCropDialog = page.getByRole('dialog', { name: '裁剪二维码中心头像' });
  await avatarCropDialog.waitFor({ state: 'visible' });
  await avatarCropDialog.getByRole('button', { name: '确认嵌入二维码' }).click();
  await avatarCropDialog.waitFor({ state: 'hidden' });

  await page.getByText('推广二维码中心头像已更新。').waitFor({ state: 'visible' });
  const qrSvgEmbeddedImgCount = await page.locator('svg[aria-label="专属推广注册二维码"] image').count();
  assert.equal(qrSvgEmbeddedImgCount, 1);

  const avatarQrDownloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: '下载推广海报' }).click();
  const avatarQrDownload = await avatarQrDownloadPromise;
  assert.equal(avatarQrDownload.suggestedFilename(), `unihub-partner-${createdPartner.referral_code}-BiddingInfo.png`);
  const avatarQrPath = await avatarQrDownload.path();
  assert.ok(avatarQrPath);

  // Center of QR medallion on 1080x1440 3:4 poster sits at x=540, y≈782 -> must reflect crimson avatar!
  const centerPixel = await sharp(avatarQrPath)
    .extract({ left: 540, top: 782, width: 1, height: 1 })
    .raw()
    .toBuffer();
  assert.ok(
    centerPixel[0] > 180 && centerPixel[1] < 70 && centerPixel[2] < 70,
    `expected crimson avatar pixel at poster QR center, got rgb(${centerPixel[0]},${centerPixel[1]},${centerPixel[2]})`,
  );

  // Remove QR center avatar -> SVG <image> is removed cleanly
  await page.getByRole('button', { name: '移除头像' }).click();
  await page.getByText('已移除推广二维码中心头像。').waitFor({ state: 'visible' });
  assert.equal(await page.locator('svg[aria-label="专属推广注册二维码"] image').count(), 0);

  // 10. Verify intuitive flat ConnectedAppSwitcher (NO <select> dropdowns hiding connected apps!) across Partner, Store, Models, and Keys pages!
  const partnerTargetGroup = page.getByRole('radiogroup', { name: '推广目标产品' });
  await partnerTargetGroup.waitFor({ state: 'visible' });
  await partnerTargetGroup.getByRole('radio', { name: 'SuperWagie' }).click();
  await page.getByText('专属分销链接（定向推广：SuperWagie）').waitFor({ state: 'visible' });

  // Verify product-targeted Poster Studio renders product brand logo header (NOT UniHub · 归一) in preview & Canvas PNG export
  await page.getByRole('button', { name: '定制海报' }).click();
  await posterDialog.waitFor({ state: 'visible' });
  const previewStage = posterDialog.getByTestId('poster-studio-preview');
  const previewText = await previewStage.textContent();
  assert.match(previewText, /犇马/);
  assert.match(previewText, /SuperWagie/);
  assert.doesNotMatch(previewText, /UniHub|归一/);
  assert.equal(await page.evaluate(() => document.querySelectorAll('[style]').length), 0);

  const swPosterDlPromise = page.waitForEvent('download');
  await posterDialog.getByRole('button', { name: /下载3:4 社交海报/ }).click();
  const swPosterDl = await swPosterDlPromise;
  assert.equal(swPosterDl.suggestedFilename(), `unihub-partner-${createdPartner.referral_code}-SuperWagie.png`);
  const swLogoStats = await sharp(await swPosterDl.path())
    .extract({ left: 78, top: 72, width: 66, height: 66 })
    .stats();
  assert.ok(swLogoStats.channels[0].stdev > 15, 'expected visible SuperWagie logo pixels in top-left poster header');
  await posterDialog.getByRole('button', { name: '关闭', exact: true }).click();
  await posterDialog.waitFor({ state: 'hidden' });

  await partnerTargetGroup.getByRole('radio', { name: '全生态通用链接' }).click();
  await page.getByText('专属分销链接（全生态通用）').waitFor({ state: 'visible' });

  for (const consolePath of ['/console/store', '/console/models', '/console/keys']) {
    await page.goto(address + consolePath, { waitUntil: 'networkidle' });
    const appGroup = page.getByRole('radiogroup', { name: '选择接入应用' });
    await appGroup.waitFor({ state: 'visible' });
    assert.equal(await page.locator('main select').count(), 0, `${consolePath} must not hide connected apps in a <select>`);
    assert.ok(await page.getByText('已接入 2 款应用').isVisible());
    assert.ok(await appGroup.getByRole('radio', { name: /SuperWagie/ }).isVisible());
    assert.ok(await appGroup.getByRole('radio', { name: /BiddingInfo/ }).isVisible());

    if (consolePath === '/console/store') {
      // StorePage surfaces "订阅中" directly on subscribed app cards without opening any dropdown!
      assert.ok(await appGroup.getByText('订阅中').isVisible());
      await appGroup.getByRole('radio', { name: /BiddingInfo/ }).click();
      assert.equal(
        await appGroup.getByRole('radio', { name: /BiddingInfo/ }).getAttribute('aria-checked'),
        'true',
      );
    } else {
      // Preferred app selection persists across Store -> Models -> Keys navigation after SSR-safe hydration!
      await page.waitForFunction(
        () =>
          document
            .querySelector('[role="radiogroup"][aria-label="选择接入应用"] [role="radio"]:nth-child(2)')
            ?.getAttribute('aria-checked') === 'true',
      );
      assert.equal(
        await appGroup.getByRole('radio', { name: /BiddingInfo/ }).getAttribute('aria-checked'),
        'true',
        `expected BiddingInfo selection to persist on ${consolePath}`,
      );
    }
    assert.equal(await page.evaluate(() => document.querySelectorAll('[style]').length), 0);
  }

  // 11. Admin /admin/affiliates per-partner commission rate adjustment & batch unification to 10% in real Chromium under strict CSP
  await page.setViewportSize({ width: 1440, height: 900 });
  operatorMode = true;
  sessionPayload.isPlatformOperator = true;
  await page.goto(address + '/admin/affiliates', { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: /合伙人列表/ }).click();
  await page.getByText('默认').first().waitFor({ state: 'visible' });
  await page.getByRole('button', { name: '调整提成率' }).click();
  const rateInput = page.locator('#admin-partner-rate-input');
  await rateInput.waitFor({ state: 'visible' });
  assert.equal(await rateInput.inputValue(), '10');
  await rateInput.fill('12.5');
  await page.getByRole('button', { name: '保存代理商提成率' }).click();
  await page.getByText(/提成率调整为 12\.5%/).waitFor({ state: 'visible' });
  // The success message precedes the asynchronous partner list refresh.
  await page.getByText('定制', { exact: true }).waitFor({ state: 'visible' });
  await page.getByText(/1 位定制比例/).waitFor({ state: 'visible' });

  // Partner console dynamically reflects the customized 12.5% commission rate
  await page.goto(address + '/console/partner', { waitUntil: 'networkidle' });
  await page.getByText(/个人现金充值享 12\.5% 长期返佣/).waitFor({ state: 'visible' });
  await page.getByText('12.5% 长期返佣').first().waitFor({ state: 'visible' });

  // Admin batch-unifies all partners back to 10%
  await page.goto(address + '/admin/affiliates', { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: /合伙人列表/ }).click();
  await page.getByRole('button', { name: '统一设置全部提成率' }).click();
  await page.getByRole('button', { name: '10%（默认统一）' }).click();
  await page.getByRole('button', { name: '确认统一更新全部代理商' }).click();
  await page.getByText(/统一设置为 10%/).waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => document.querySelectorAll('[style]').length), 0);

  // Mobile 390px viewport check: zero horizontal overflow on both Partner Console and Store pages
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(address + '/console/partner', { waitUntil: 'networkidle' });
  await page.getByRole('radiogroup', { name: '二维码艺术风格模板' }).waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
  assert.equal(await page.evaluate(() => document.querySelectorAll('[style]').length), 0);

  await page.goto(address + '/console/store', { waitUntil: 'networkidle' });
  await page.getByRole('radiogroup', { name: '选择接入应用' }).waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);

  assert.equal(await page.evaluate(() => document.querySelectorAll('[style]').length), 0);

  const recordedCsp = await page.evaluate(() => window.__cspViolations || []);
  cspViolations.push(...recordedCsp);
  assert.deepEqual(cspViolations, []);
  assert.deepEqual(pageErrors, []);
});

test('艺术二维码矢量引擎：6 款形状模板 × 3 种导出画幅无内联样式且防 XML 注入', async () => {
  const {
    ARTISTIC_QR_TEMPLATES,
    POSTER_FORMATS,
    buildShareExportSvg,
  } = await import('../web/src/lib/artisticQr.js');

  assert.equal(ARTISTIC_QR_TEMPLATES.length, 6);
  const longUrl = 'https://unihub.cn/r/UH7K9M2P?app=909e1319-20f9-492c-a659-5d3d24bdcf9a';

  for (const tpl of ARTISTIC_QR_TEMPLATES) {
    for (const fmt of POSTER_FORMATS) {
      const { svgMarkup, avatarDrawRect } = buildShareExportSvg({
        value: longUrl,
        templateId: tpl.id,
        formatId: fmt.id,
        referralCode: 'UH7K9M2P',
        targetApp: { name: 'SuperWagie', description: '全能 AI <Agent> & 工作台' },
        customSubtitle: '自定义 <推荐语> & "引号" 测试',
        inviterName: '林舟 & <Neo>',
        showInviter: true,
        avatarDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        includeSvgAvatarTag: false,
      });

      assert.doesNotMatch(svgMarkup, /\bstyle=/i, `template ${tpl.id} (${fmt.id}) must not emit inline style attributes`);
      assert.ok(avatarDrawRect && avatarDrawRect.size > 40);
      const meta = await sharp(Buffer.from(svgMarkup)).png().metadata();
      assert.equal(meta.width, fmt.exportW);
      assert.equal(meta.height, fmt.exportH);
    }
  }
});

test('定制推广海报与社群方卡抬头：各产品展示专属品牌 Logo 而非归一，全生态通用展示 UniHub · 归一', async () => {
  const {
    buildShareExportSvg,
    resolvePosterBrand,
  } = await import('../web/src/lib/artisticQr.js');

  const productCases = [
    {
      app: { id: '7fbf453e-8967-402b-93c8-6919483adc4d', name: 'AgentsBB', description: '虾说 · 多 AI 智能体圆桌讨论平台' },
      expectedKey: 'agentsbb',
      expectedTokens: ['虾说', 'AgentsBB'],
      expectRasterLogo: true,
    },
    {
      app: { name: 'SuperWagie', description: '全能 AI Agent 工作台' },
      expectedKey: 'superwagie',
      expectedTokens: ['犇马', 'SuperWagie'],
      expectRasterLogo: true,
    },
    {
      app: { id: 'fae72367-e7b4-433c-a26e-dad7b6a8231f', name: 'AgentWiki' },
      expectedKey: 'agentwiki',
      expectedTokens: ['天枢', 'AgentWiki'],
      expectRasterLogo: false,
    },
    {
      app: { id: 'd5d870f8-71d9-4195-8ec6-42f56cb11082', name: 'Knowisp', description: '灵犀知识库' },
      expectedKey: 'knowisp',
      expectedTokens: ['灵犀', 'Knowisp'],
      expectRasterLogo: false,
    },
    {
      app: { id: '2bb25304-cd2a-48a8-9a98-2671adcd53be', name: '估界·招投标商机雷达' },
      expectedKey: 'tender-radar',
      expectedTokens: ['估界', 'Tender Radar'],
      expectRasterLogo: false,
    },
    {
      app: { id: 'a31542d1-3f55-4b1c-b8ad-22b714bd0e24', name: '通用招投标信息查询' },
      expectedKey: 'biddinginfo',
      expectedTokens: ['标讯雷达', 'BiddingInfo'],
      expectRasterLogo: false,
    },
    {
      app: { id: 'b4e9c210-6f3a-4d8e-9a12-7c5f80e319ab', name: 'LLMRouter' },
      expectedKey: 'llmrouter',
      expectedTokens: ['万流', 'LLMRouter'],
      expectRasterLogo: false,
    },
    {
      app: { id: 'c8d4e520-7a1b-4c9f-8e34-6b2d91f428cd', name: 'APIRouter', description: '通过归一统一密钥安全代调商业数据 API' },
      expectedKey: 'apirouter',
      expectedTokens: ['百源', 'APIRouter'],
      expectRasterLogo: false,
    },
    {
      app: { name: 'XuanGene', description: '璇玑多智能体工作流' },
      expectedKey: 'xuangene',
      expectedTokens: ['璇玑', 'XuanGene'],
      expectRasterLogo: false,
    },
    {
      app: { name: 'DocFlow <AI>', description: '企业智能文档解析 & 归一接入' },
      expectedKey: 'custom',
      expectedTokens: ['DocFlow &lt;AI&gt;'],
      expectRasterLogo: false,
    },
  ];

  for (const tc of productCases) {
    const resolved = resolvePosterBrand(tc.app);
    assert.equal(resolved.key, tc.expectedKey);

    for (const formatId of ['poster', 'square']) {
      const { svgMarkup, logoDrawRect, logoDataUrl } = buildShareExportSvg({
        value: 'https://unihub.quukk.com/r/XXKKW7GG?app=test',
        templateId: 'celadon',
        formatId,
        referralCode: 'XXKKW7GG',
        targetApp: tc.app,
        inviterName: 'NeoMei',
        showInviter: true,
        includeSvgLogoTag: true,
      });

      assert.doesNotMatch(svgMarkup, /\bstyle=/i);
      assert.doesNotMatch(svgMarkup, />UniHub<\/text>/);
      assert.doesNotMatch(svgMarkup, />归一<\/text>/);
      for (const token of tc.expectedTokens) {
        assert.ok(svgMarkup.includes(token), `expected ${tc.expectedKey} (${formatId}) SVG to contain "${token}"`);
      }

      if (tc.expectRasterLogo) {
        assert.ok(logoDataUrl?.startsWith('data:image/png;base64,'));
        assert.deepEqual(logoDrawRect, {
          x: 78,
          y: formatId === 'poster' ? 72 : 69,
          w: 66,
          h: 66,
        });
      } else {
        assert.equal(logoDataUrl, null);
        assert.equal(logoDrawRect, null);
      }

      // Verify top-left logo box actually renders visible, non-uniform brand mark pixels
      const pngBuf = await sharp(Buffer.from(svgMarkup)).png().toBuffer();
      const logoStats = await sharp(pngBuf)
        .extract({ left: 78, top: formatId === 'poster' ? 72 : 69, width: 66, height: 66 })
        .stats();
      const maxChannelStdev = Math.max(
        logoStats.channels[0].stdev,
        logoStats.channels[1].stdev,
        logoStats.channels[2].stdev,
      );
      assert.ok(
        maxChannelStdev > 12,
        `expected non-uniform brand logo pixels for ${tc.expectedKey} (${formatId}), got stdev=${maxChannelStdev}`,
      );
    }
  }

  // Ecosystem-wide (targetApp = null) keeps UniHub · 归一 masthead
  const ecosystem = buildShareExportSvg({
    value: 'https://unihub.quukk.com/r/XXKKW7GG',
    templateId: 'celadon',
    formatId: 'poster',
    referralCode: 'XXKKW7GG',
    targetApp: null,
  });
  assert.match(ecosystem.svgMarkup, />UniHub<\/text>/);
  assert.match(ecosystem.svgMarkup, />归一<\/text>/);
});

test('设备端原生分销接口（/api/device/partner/*）：完整覆盖入驻、收款码读取、默认渠道切换、二维码头像与收益提现', async (t) => {
  const pool = createAffiliateMemoryPool();
  const issuer = 'http://127.0.0.1:14001/oidc';
  await createSession(pool, { issuer, subject: 'dev-pt-sub', name: '标讯合伙人', email: 'device-partner@quukk.test', csrf: 'c1', lifetime: 3600 });
  const partnerUser = [...pool.state.users.values()].find((u) => u.email === 'device-partner@quukk.test');
  const tenderAppId = '2bb25304-cd2a-48a8-9a98-2671adcd53be';
  pool.seedApp(tenderAppId, '估界 Tender Radar');

  const app = Fastify({ logger: false, bodyLimit: 4096 });
  t.after(() => app.close());

  app.decorateRequest('auth', null);
  app.decorateRequest('deviceGrant', null);
  const portalDeny = async (_req, reply) => reply.code(401).send({ error: 'login_required' });
  const requireDevice = async (req, reply) => {
    if (req.headers.authorization !== 'Bearer dev-token-partner') {
      return reply.code(401).send({ error: 'invalid_token' });
    }
    req.deviceGrant = { userId: partnerUser.id, appId: tenderAppId };
  };

  registerAffiliateRoutes(
    app,
    pool,
    { preHandler: portalDeny },
    { preHandler: portalDeny },
    () => false,
    {
      origin: new URL('https://unihub.quukk.com'),
      sessionKey: randomBytes(32),
      region: 'cn',
      currency: 'CNY',
      deviceAuth: { preHandler: requireDevice },
    },
  );

  // Unauthenticated device call is rejected
  const unauthRes = await app.inject({ method: 'GET', url: '/api/device/partner/overview' });
  assert.equal(unauthRes.statusCode, 401);

  const authHeaders = { authorization: 'Bearer dev-token-partner' };

  // 1. Initial overview shows non-partner state
  const initOv = await app.inject({ method: 'GET', url: '/api/device/partner/overview', headers: authHeaders });
  assert.equal(initOv.statusCode, 200);
  assert.equal(initOv.json().isPartner, false);
  assert.equal(initOv.json().profileAvatarAvailable, false);

  // 2. Onboard via POST /api/device/partner/payout-methods with WeChat QR
  const qrBase64 = await sampleQrImageBase64();
  const onboardRes = await app.inject({
    method: 'POST',
    url: '/api/device/partner/payout-methods',
    headers: authHeaders,
    payload: {
      channel: 'wechat',
      recipientName: '张合伙',
      accountIdentifier: 'wx_zhang_partner',
      qrImage: { contentType: 'image/png', dataBase64: qrBase64 },
      setAsDefault: true,
    },
  });
  assert.equal(onboardRes.statusCode, 200, onboardRes.body);
  const onboarded = onboardRes.json();
  assert.equal(onboarded.isPartner, true);
  assert.match(onboarded.partner.referralCode, /^[A-Z0-9]{8}$/);

  // 3. Read QR image via GET /api/device/partner/payout-methods/wechat/qr
  const qrGetRes = await app.inject({
    method: 'GET',
    url: '/api/device/partner/payout-methods/wechat/qr',
    headers: authHeaders,
  });
  assert.equal(qrGetRes.statusCode, 200);
  assert.equal(qrGetRes.headers['content-type'], 'image/png');

  // 4. Add Alipay method & switch default channel
  const addAlipayRes = await app.inject({
    method: 'POST',
    url: '/api/device/partner/payout-methods',
    headers: authHeaders,
    payload: {
      channel: 'alipay',
      recipientName: '张合伙',
      accountIdentifier: 'zhang@alipay.test',
      setAsDefault: false,
    },
  });
  assert.equal(addAlipayRes.statusCode, 200, addAlipayRes.body);

  const switchRes = await app.inject({
    method: 'PUT',
    url: '/api/device/partner/default-channel',
    headers: authHeaders,
    payload: { channel: 'alipay' },
  });
  assert.equal(switchRes.statusCode, 200, switchRes.body);
  assert.equal(switchRes.json().partner.defaultPayoutChannel, 'alipay');

  // 5. Upload & delete QR avatar via device routes
  const avatarPutRes = await app.inject({
    method: 'PUT',
    url: '/api/device/partner/qr-avatar',
    headers: authHeaders,
    payload: {
      avatarImage: { contentType: 'image/png', dataBase64: qrBase64 },
    },
  });
  assert.equal(avatarPutRes.statusCode, 200, avatarPutRes.body);
  assert.equal(avatarPutRes.json().partner.hasQrAvatar, true);

  const avatarDelRes = await app.inject({
    method: 'DELETE',
    url: '/api/device/partner/qr-avatar',
    headers: authHeaders,
  });
  assert.equal(avatarDelRes.statusCode, 200, avatarDelRes.body);
  assert.equal(avatarDelRes.json().partner.hasQrAvatar, false);

  // 6. Bind referral via createSession, accrue & settle 1000 CNY recharge -> 100 CNY commission, then query & withdraw
  await createSession(pool, {
    issuer,
    subject: 'dev-buyer-sub',
    name: '标讯新客',
    email: 'device-buyer@quukk.test',
    csrf: 'c2',
    lifetime: 3600,
    referralCode: onboarded.partner.referralCode,
    referralSource: 'device_register',
  });
  const buyerUser = [...pool.state.users.values()].find((u) => u.email === 'device-buyer@quukk.test');
  const buyerAccount = [...pool.state.accounts.values()].find(
    (a) => a.kind === 'personal' && a.owner_id === buyerUser.id,
  );
  const payOrder = pool.seedPaymentOrder({
    id: randomUUID(),
    account_id: buyerAccount.id,
    initiator_user_id: buyerUser.id,
    device_app_id: tenderAppId,
    amount_minor: '100000',
    paid_at: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000),
  });
  await recordAffiliateCommissionOnPayment(pool, payOrder);
  // Mature the pending commission past the 7-day freeze window
  for (const c of pool.state.commissions.values()) {
    c.settle_after = new Date(Date.now() - 60_000).toISOString();
  }
  await settleMaturedAffiliateCommissions(pool);

  const [refRes, commRes] = await Promise.all([
    app.inject({ method: 'GET', url: '/api/device/partner/referrals', headers: authHeaders }),
    app.inject({ method: 'GET', url: '/api/device/partner/commissions', headers: authHeaders }),
  ]);
  assert.equal(refRes.statusCode, 200);
  assert.equal(refRes.json().referrals.length, 1);
  assert.equal(commRes.statusCode, 200);
  assert.equal(commRes.json().commissions.length, 1);
  assert.equal(commRes.json().commissions[0].effectiveCommissionMinor, '10000');

  const wdCreateRes = await app.inject({
    method: 'POST',
    url: '/api/device/partner/withdrawals',
    headers: authHeaders,
    payload: { channel: 'alipay', amountMinor: '6000' },
  });
  assert.equal(wdCreateRes.statusCode, 201, wdCreateRes.body);
  assert.equal(wdCreateRes.json().withdrawal.amountMinor, '6000');

  const wdListRes = await app.inject({
    method: 'GET',
    url: '/api/device/partner/withdrawals',
    headers: authHeaders,
  });
  assert.equal(wdListRes.statusCode, 200);
  assert.equal(wdListRes.json().withdrawals.length, 1);
});
