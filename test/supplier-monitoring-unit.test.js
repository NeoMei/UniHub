import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import {
  extractNumericRemainingFromQuotaJson,
  fetchApiRouterProvidersSnapshot,
  fetchLlmRouterChannelsSnapshot,
  queryAliyunBssBalance,
  queryBaiduBceBalance,
  queryCustomHttpProbeBalance,
  queryDeepSeekOfficialBalance,
  queryMoonshotOfficialBalance,
  queryOpenRouterOfficialBalance,
  queryTencentBillingBalance,
  queryVolcengineBillingBalance,
  queryZhipuOfficialQuota,
  validateProbeUrl,
  verifyBaiduAiStudioToken,
} from '../src/suppliers/collectors.js';
import { buildCredentialsHint, sealSupplierSecret, unsealSupplierSecret } from '../src/suppliers/crypto.js';
import { registerAdminSupplierRoutes } from '../src/suppliers/index.js';
import { dispatchSupplierAlertEmail, parseAlertRecipients } from '../src/suppliers/mailer.js';
import { matchHoldToSupplier, projectSupplierReplenishment } from '../src/suppliers/service.js';
import { adminGroups, adminRoute } from '../web/src/lib/admin-navigation.js';
import { isOperatorPath } from '../src/integrations/operator-paths.js';

const { renderPage } = await import('../web/dist/server/entry-server.cjs');

/**
 * In-memory PostgreSQL pool implementing exact SQL semantics of
 * migrations/018_supplier_monitoring.sql + credit_holds for fast, deterministic testing.
 */
function createSupplierMemoryPool() {
  const suppliers = new Map(); // id -> row
  const topups = new Map(); // id -> row
  const snapshots = [];
  const alertEvents = new Map(); // id -> row
  const settledHolds = [];
  const apps = new Map();
  const creditBatches = [];
  const wallets = [];
  const users = new Map();
  let alertSettings = null;

  return {
    state: { suppliers, topups, snapshots, alertEvents, settledHolds, apps, creditBatches, wallets, users },
    seedUser(id, name, email) {
      users.set(id, { id, name, email });
    },
    seedApp(id, name) {
      apps.set(id, { id, name });
    },
    seedCreditBatch({
      availableUnits = '0',
      heldUnits = '0',
      frozen = false,
      expiresAt = new Date(Date.now() + 30 * 86_400_000),
    }) {
      creditBatches.push({
        available_units: BigInt(availableUnits),
        held_units: BigInt(heldUnits),
        frozen_for_new_holds: frozen,
        expires_at: expiresAt,
      });
    },
    seedWallet({ region = 'cn', availableMinor = '0' }) {
      wallets.push({
        region,
        available_minor: BigInt(availableMinor),
      });
    },
    seedSettledHold({
      appId = 'app-superwagie',
      status = 'settled',
      settledAt = new Date(),
      authorizedUnits = '1000000',
      settledUnits = '1000000',
      creditsPerCurrency = 100,
      routeId,
      modelId,
      qty = 1,
      officialAmount = null,
    }) {
      settledHolds.push({
        app_id: appId,
        status,
        created_at: settledAt,
        settled_at: status === 'settled' ? settledAt : null,
        authorized_units: authorizedUnits,
        settled_units: status === 'settled' ? settledUnits : '0',
        pricing_snapshot: { routeId, modelId, creditsPerCurrency },
        official_amount_json: officialAmount != null ? { amount: String(officialAmount), actualQty: qty } : { actualQty: qty },
        base_amount_json: officialAmount != null ? { amount: String(officialAmount) } : {},
        actual_usage_json: { routeId, modelId, qty },
      });
    },
    async connect() {
      return {
        query: (sql, params) => this.query(sql, params),
        release() {},
      };
    },
    async query(rawSql, params = []) {
      const sql = rawSql.replace(/\s+/g, ' ').trim();

      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("to_regclass('supplier_accounts')")) {
        return { rows: [{ present: true }], rowCount: 1 };
      }

      // Alert settings singleton
      if (sql.startsWith('INSERT INTO supplier_alert_settings')) {
        if (!alertSettings) {
          alertSettings = {
            singleton: true,
            enabled: true,
            recipients: params[0] || 'ffdeml@gmail.com',
            driver: 'smtp',
            sender_address: '',
            sender_name: 'UniHub 供货商额度监控',
            driver_config_json: {},
            encrypted_driver_secret: null,
            secret_hint: null,
            critical_repeat_minutes: 120,
            warning_repeat_minutes: 1440,
            updated_by: null,
            updated_at: new Date(),
          };
        }
        return { rows: [], rowCount: 1 };
      }
      if (sql === 'SELECT * FROM supplier_alert_settings WHERE singleton = true') {
        return { rows: alertSettings ? [{ ...alertSettings }] : [], rowCount: alertSettings ? 1 : 0 };
      }
      if (sql.startsWith('UPDATE supplier_alert_settings SET')) {
        alertSettings = {
          ...alertSettings,
          enabled: params[0],
          recipients: params[1],
          driver: params[2],
          sender_address: params[3],
          sender_name: params[4],
          driver_config_json: JSON.parse(params[5]),
          encrypted_driver_secret: params[6],
          secret_hint: params[7],
          critical_repeat_minutes: params[8],
          warning_repeat_minutes: params[9],
          updated_by: params[10],
          updated_at: new Date(),
        };
        return { rows: [{ ...alertSettings }], rowCount: 1 };
      }

      // Supplier accounts
      if (sql === 'SELECT COUNT(*)::int AS count FROM supplier_accounts') {
        return { rows: [{ count: suppliers.size }], rowCount: 1 };
      }
      if (sql.startsWith('INSERT INTO supplier_accounts')) {
        const isSeed = params.length === 18;
        const slug = params[1];
        for (const existing of suppliers.values()) {
          if (existing.slug === slug) {
            if (sql.includes('ON CONFLICT (slug) DO NOTHING')) return { rows: [], rowCount: 0 };
            const err = new Error('duplicate slug');
            err.code = '23505';
            throw err;
          }
        }
        const now = isSeed ? new Date() : params[21];
        const row = isSeed
          ? {
              id: params[0],
              slug: params[1],
              name: params[2],
              category: params[3],
              subtype: params[4],
              gateway_scope: params[5],
              risk_level: params[6],
              quota_kind: params[7],
              unit: params[8],
              collector_type: params[9],
              collector_config_json: JSON.parse(params[10]),
              encrypted_credentials: null,
              credentials_hint: null,
              subject_note: params[11],
              recharge_url: params[12],
              warn_threshold: Number(params[13]),
              critical_threshold: Number(params[14]),
              warn_runway_days: Number(params[15]),
              critical_runway_days: Number(params[16]),
              warn_expiry_days: Number(params[17]),
              anchor_balance: 0,
              anchor_at: now,
              latest_balance: null,
              extra_quota_json: {},
              burn_24h: 0,
              burn_7d_avg: 0,
              cost_24h_currency: 0,
              estimated_runway_days: null,
              expires_at: null,
              channels_snapshot_json: [],
              health_status: 'unconfigured',
              consecutive_sync_failures: 0,
              last_synced_at: null,
              last_sync_error: null,
              enabled: true,
              created_at: now,
              updated_at: now,
            }
          : {
              id: params[0],
              slug: params[1],
              name: params[2],
              category: params[3],
              subtype: params[4],
              gateway_scope: params[5],
              risk_level: params[6],
              quota_kind: params[7],
              unit: params[8],
              collector_type: params[9],
              collector_config_json: JSON.parse(params[10]),
              encrypted_credentials: params[11],
              credentials_hint: params[12],
              subject_note: params[13],
              recharge_url: params[14],
              warn_threshold: Number(params[15]),
              critical_threshold: Number(params[16]),
              warn_runway_days: Number(params[17]),
              critical_runway_days: Number(params[18]),
              warn_expiry_days: Number(params[19]),
              anchor_balance: Number(params[20]),
              anchor_at: params[21],
              latest_balance: params[22],
              extra_quota_json: {},
              burn_24h: 0,
              burn_7d_avg: 0,
              cost_24h_currency: 0,
              estimated_runway_days: params[23],
              expires_at: params[24],
              channels_snapshot_json: [],
              health_status: params[25],
              consecutive_sync_failures: 0,
              last_synced_at: null,
              last_sync_error: null,
              enabled: params[26],
              created_at: params[21],
              updated_at: params[21],
            };
        suppliers.set(row.id, row);
        return { rows: [{ ...row }], rowCount: 1 };
      }

      if (sql.startsWith('SELECT * FROM supplier_accounts')) {
        let list = [...suppliers.values()];
        if (sql.includes('WHERE id = $1')) {
          list = list.filter((s) => s.id === params[0]);
        } else if (sql.includes('WHERE enabled = true')) {
          list = list.filter((s) => s.enabled);
        }
        list.sort((a, b) => a.created_at - b.created_at);
        return { rows: list.map((r) => ({ ...r })), rowCount: list.length };
      }

      if (sql.startsWith('SELECT id, slug, name FROM supplier_accounts WHERE id = $1')) {
        const found = suppliers.get(params[0]);
        return { rows: found ? [{ id: found.id, slug: found.slug, name: found.name }] : [], rowCount: found ? 1 : 0 };
      }

      if (sql.startsWith('DELETE FROM supplier_accounts WHERE id = $1')) {
        const existed = suppliers.delete(params[0]);
        if (existed) {
          for (const [tid, t] of topups.entries()) {
            if (t.supplier_id === params[0]) topups.delete(tid);
          }
          for (const [eid, e] of alertEvents.entries()) {
            if (e.supplier_id === params[0]) alertEvents.delete(eid);
          }
        }
        return { rows: [], rowCount: existed ? 1 : 0 };
      }

      if (sql.startsWith('SELECT id, name, category, subtype, health_status')) {
        const list = [...suppliers.values()].filter((s) => s.enabled);
        return { rows: list.map((r) => ({ ...r })), rowCount: list.length };
      }

      if (sql.startsWith('UPDATE supplier_accounts SET latest_balance = $2')) {
        const row = suppliers.get(params[0]);
        const updated = {
          ...row,
          latest_balance: params[1],
          extra_quota_json: JSON.parse(params[2]),
          burn_24h: params[3],
          burn_7d_avg: params[4],
          cost_24h_currency: params[5],
          estimated_runway_days: params[6],
          channels_snapshot_json: JSON.parse(params[7]),
          health_status: params[8],
          consecutive_sync_failures: params[9],
          last_synced_at: params[10],
          last_sync_error: params[11],
          updated_at: params[12],
          anchor_balance: params[13] ?? row.anchor_balance,
          anchor_at: params[14] ?? row.anchor_at,
        };
        suppliers.set(row.id, updated);
        return { rows: [{ ...updated }], rowCount: 1 };
      }

      if (sql.startsWith('UPDATE supplier_accounts SET name = $2')) {
        const row = suppliers.get(params[0]);
        const updated = {
          ...row,
          name: params[1],
          category: params[2],
          subtype: params[3],
          gateway_scope: params[4],
          risk_level: params[5],
          quota_kind: params[6],
          unit: params[7],
          collector_type: params[8],
          collector_config_json: JSON.parse(params[9]),
          encrypted_credentials: params[10],
          credentials_hint: params[11],
          subject_note: params[12],
          recharge_url: params[13],
          warn_threshold: params[14],
          critical_threshold: params[15],
          warn_runway_days: params[16],
          critical_runway_days: params[17],
          warn_expiry_days: params[18],
          expires_at: params[19],
          estimated_runway_days: params[20],
          health_status: params[21],
          enabled: params[22],
          updated_at: params[23],
          consecutive_sync_failures: params[24] ?? row.consecutive_sync_failures,
          last_sync_error: params[25] !== undefined ? params[25] : row.last_sync_error,
        };
        suppliers.set(row.id, updated);
        return { rows: [{ ...updated }], rowCount: 1 };
      }

      if (sql.startsWith('UPDATE supplier_accounts SET unit = $2, quota_kind = $3')) {
        const row = suppliers.get(params[0]);
        const updated = {
          ...row,
          unit: params[1],
          quota_kind: params[2],
          warn_threshold: params[3],
          critical_threshold: params[4],
        };
        suppliers.set(row.id, updated);
        return { rows: [{ ...updated }], rowCount: 1 };
      }

      if (sql.startsWith('UPDATE supplier_accounts SET anchor_balance = 0, anchor_at = $2, latest_balance = NULL')) {
        const row = suppliers.get(params[0]);
        const updated = {
          ...row,
          anchor_balance: 0,
          anchor_at: params[1],
          latest_balance: null,
          estimated_runway_days: params[2],
          health_status: params[3],
          consecutive_sync_failures: 0,
          last_sync_error: null,
          updated_at: params[1],
        };
        suppliers.set(row.id, updated);
        return { rows: [{ ...updated }], rowCount: 1 };
      }

      if (sql.startsWith('UPDATE supplier_accounts SET anchor_balance = $2')) {
        const row = suppliers.get(params[0]);
        const updated = {
          ...row,
          anchor_balance: params[1],
          anchor_at: params[2],
          latest_balance: params[1],
          expires_at: params[3],
          estimated_runway_days: params[4],
          health_status: params[5],
          consecutive_sync_failures: 0,
          last_sync_error: null,
          last_synced_at: row.last_synced_at || params[2],
          updated_at: params[2],
        };
        suppliers.set(row.id, updated);
        return { rows: [{ ...updated }], rowCount: 1 };
      }

      // Settled credit_holds query
      if (sql.includes('FROM credit_holds h LEFT JOIN apps a')) {
        const sinceMs = new Date(params[0]).getTime();
        const inFlightStatuses = new Set(['reserved', 'dispatching', 'in_flight', 'reconciling']);
        const matched = settledHolds
          .filter((h) => (h.status === 'settled' && new Date(h.settled_at).getTime() >= sinceMs) || inFlightStatuses.has(h.status))
          .map((h) => ({
            ...h,
            app_name: apps.get(h.app_id)?.name || String(h.app_id || 'unknown'),
          }));
        return { rows: matched, rowCount: matched.length };
      }
      if (sql.includes('FROM credit_holds WHERE status = \'settled\'')) {
        const sinceMs = new Date(params[0]).getTime();
        const matched = settledHolds.filter((h) => h.status === 'settled' && new Date(h.settled_at).getTime() >= sinceMs);
        return { rows: matched, rowCount: matched.length };
      }
      if (sql.includes('FROM credit_batches')) {
        const nowMs = new Date(params[0]).getTime();
        const active = creditBatches.filter(
          (b) => (b.available_units > 0n || b.held_units > 0n) && !b.frozen_for_new_holds && new Date(b.expires_at).getTime() > nowMs,
        );
        const avail = active.reduce((acc, b) => acc + b.available_units, 0n);
        const held = active.reduce((acc, b) => acc + b.held_units, 0n);
        return {
          rows: [{ available_units: avail.toString(), held_units: held.toString(), active_batch_count: active.length }],
          rowCount: 1,
        };
      }
      if (sql.includes('FROM wallet_accounts WHERE region = $1')) {
        const reg = params[0];
        const sumMinor = wallets
          .filter((w) => w.region === reg)
          .reduce((acc, w) => acc + w.available_minor, 0n);
        return { rows: [{ wallet_available_minor: sumMinor.toString() }], rowCount: 1 };
      }

      // Snapshots
      if (sql.startsWith('DELETE FROM supplier_balance_snapshots WHERE supplier_id = $1')) {
        for (let i = snapshots.length - 1; i >= 0; i--) {
          if (snapshots[i].supplier_id === params[0]) snapshots.splice(i, 1);
        }
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('INSERT INTO supplier_balance_snapshots')) {
        snapshots.push({
          id: snapshots.length + 1,
          supplier_id: params[0],
          balance: params[1],
          burn_24h: params[2],
          health_status: params[3],
          sampled_at: params[4],
        });
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith('SELECT supplier_id, balance, burn_24h, sampled_at FROM supplier_balance_snapshots')) {
        const since = new Date(params[0]).getTime();
        const list = snapshots
          .filter((s) => new Date(s.sampled_at).getTime() >= since)
          .sort((a, b) => new Date(a.sampled_at) - new Date(b.sampled_at));
        return { rows: list, rowCount: list.length };
      }
      if (sql.startsWith('SELECT balance, sampled_at FROM supplier_balance_snapshots')) {
        const cutoff = new Date(params[1]).getTime();
        const found = snapshots
          .filter((s) => s.supplier_id === params[0] && new Date(s.sampled_at).getTime() <= cutoff)
          .sort((a, b) => new Date(b.sampled_at) - new Date(a.sampled_at))[0];
        return { rows: found ? [found] : [], rowCount: found ? 1 : 0 };
      }
      if (sql.startsWith('SELECT balance, burn_24h, health_status, sampled_at FROM supplier_balance_snapshots')) {
        const since = new Date(params[1]).getTime();
        const list = snapshots
          .filter((s) => s.supplier_id === params[0] && new Date(s.sampled_at).getTime() >= since)
          .sort((a, b) => new Date(a.sampled_at) - new Date(b.sampled_at));
        return { rows: list, rowCount: list.length };
      }

      // Topups
      if (sql.startsWith("DELETE FROM supplier_topup_records WHERE supplier_id = $1 AND action_type = 'calibrate' AND paid_amount_minor = 0")) {
        let deleted = 0;
        for (const [tid, t] of topups.entries()) {
          if (t.supplier_id === params[0] && t.action_type === 'calibrate' && Number(t.paid_amount_minor) === 0) {
            topups.delete(tid);
            deleted++;
          }
        }
        return { rows: [], rowCount: deleted };
      }
      if (sql.startsWith('SELECT COUNT(*)::int AS paid_count FROM supplier_topup_records WHERE supplier_id = $1 AND paid_amount_minor > 0')) {
        const paidCount = [...topups.values()].filter(
          (t) => t.supplier_id === params[0] && Number(t.paid_amount_minor) > 0,
        ).length;
        return { rows: [{ paid_count: paidCount }], rowCount: 1 };
      }
      if (sql.startsWith('SELECT supplier_id, action_type, paid_amount_minor, paid_currency, added_quota, balance_after, created_at FROM supplier_topup_records')) {
        const since = new Date(params[0]).getTime();
        const list = [...topups.values()]
          .filter((t) => new Date(t.created_at).getTime() >= since)
          .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
        return { rows: list, rowCount: list.length };
      }
      if (sql.startsWith('INSERT INTO supplier_topup_records')) {
        const row = {
          id: params[0],
          supplier_id: params[1],
          action_type: params[2],
          paid_amount_minor: params[3],
          paid_currency: params[4],
          added_quota: params[5],
          balance_after: params[6],
          new_expires_at: params[7],
          payment_method: params[8],
          external_ref: params[9],
          invoice_status: params[10],
          note: params[11],
          created_by: params[12],
          created_at: params[13],
          updated_at: params[13],
        };
        topups.set(row.id, row);
        return { rows: [{ ...row }], rowCount: 1 };
      }
      if (sql.startsWith('SELECT s.category, COALESCE(SUM(t.paid_amount_minor)')) {
        const cur = params[0];
        const sums = new Map();
        for (const t of topups.values()) {
          if (t.paid_currency !== cur) continue;
          const s = suppliers.get(t.supplier_id);
          if (!s) continue;
          sums.set(s.category, (sums.get(s.category) || 0) + Number(t.paid_amount_minor));
        }
        return {
          rows: [...sums.entries()].map(([category, total_paid_minor]) => ({ category, total_paid_minor })),
          rowCount: sums.size,
        };
      }
      if (sql.startsWith('SELECT COALESCE(SUM(added_quota), 0) AS added FROM supplier_topup_records')) {
        const since = new Date(params[1]).getTime();
        let added = 0;
        for (const t of topups.values()) {
          if (t.supplier_id === params[0] && ['topup', 'pack_purchase'].includes(t.action_type) && new Date(t.created_at).getTime() > since) {
            added += Number(t.added_quota);
          }
        }
        return { rows: [{ added }], rowCount: 1 };
      }
      if (sql.includes('FROM supplier_topup_records t JOIN supplier_accounts s')) {
        let list = [...topups.values()].map((t) => {
          const s = suppliers.get(t.supplier_id) || {};
          const u = users.get(t.created_by);
          return {
            ...t,
            supplier_name: s.name,
            supplier_category: s.category,
            supplier_subtype: s.subtype,
            supplier_unit: s.unit,
            operator_name: u?.name || u?.email || null,
          };
        });
        const catMatch = /s\.category = \$(\d+)/.exec(sql);
        if (catMatch) list = list.filter((r) => r.supplier_category === params[Number(catMatch[1]) - 1]);
        const supMatch = /t\.supplier_id = \$(\d+)/.exec(sql);
        if (supMatch) list = list.filter((r) => r.supplier_id === params[Number(supMatch[1]) - 1]);
        const invMatch = /t\.invoice_status = \$(\d+)/.exec(sql);
        if (invMatch) list = list.filter((r) => r.invoice_status === params[Number(invMatch[1]) - 1]);
        const actMatch = /t\.action_type = \$(\d+)/.exec(sql);
        if (actMatch) list = list.filter((r) => r.action_type === params[Number(actMatch[1]) - 1]);

        if (sql.includes('COUNT(*)::int AS total_count')) {
          const totalPaid = list.reduce((acc, r) => acc + BigInt(r.paid_amount_minor || 0), 0n);
          const pendingInv = list.filter((r) => r.invoice_status === 'pending').length;
          return {
            rows: [{
              total_count: list.length,
              total_paid_minor: totalPaid.toString(),
              pending_invoice_count: pendingInv,
            }],
            rowCount: 1,
          };
        }

        list.sort((a, b) => new Date(b.created_at) - new Date(a.created_at) || String(b.id).localeCompare(String(a.id)));
        const limMatch = /LIMIT \$(\d+)/.exec(sql);
        const offMatch = /OFFSET \$(\d+)/.exec(sql);
        const limit = limMatch ? Number(params[Number(limMatch[1]) - 1]) : list.length;
        const offset = offMatch ? Number(params[Number(offMatch[1]) - 1]) : 0;
        const sliced = list.slice(offset, offset + limit);
        return { rows: sliced, rowCount: sliced.length };
      }
      if (sql.startsWith('UPDATE supplier_topup_records t SET invoice_status = $2')) {
        const row = topups.get(params[0]);
        if (!row) return { rows: [], rowCount: 0 };
        const updated = {
          ...row,
          invoice_status: params[1],
          external_ref: params[2] ?? row.external_ref,
          updated_at: new Date(),
        };
        topups.set(row.id, updated);
        const s = suppliers.get(updated.supplier_id) || {};
        return {
          rows: [{
            ...updated,
            supplier_name: s.name,
            supplier_category: s.category,
            supplier_subtype: s.subtype,
            supplier_unit: s.unit,
          }],
          rowCount: 1,
        };
      }

      // Alert events
      if (sql.startsWith('SELECT COUNT(*)::int AS active_count,') && sql.includes('FROM supplier_alert_events')) {
        const active = [...alertEvents.values()].filter((e) => e.status === 'active');
        const unsent = active.filter((e) => e.delivery_status !== 'sent');
        return { rows: [{ active_count: active.length, unsent_count: unsent.length }], rowCount: 1 };
      }
      if (sql.startsWith('SELECT * FROM supplier_alert_events WHERE supplier_id = $1 AND status IN (\'active\', \'acked\')')) {
        const list = [...alertEvents.values()]
          .filter((e) => e.supplier_id === params[0] && ['active', 'acked'].includes(e.status))
          .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
        return { rows: list, rowCount: list.length };
      }
      if (sql.startsWith('UPDATE supplier_alert_events SET status = \'resolved\'')) {
        let count = 0;
        for (const [id, ev] of alertEvents.entries()) {
          if (ev.supplier_id === params[0] && ['active', 'acked'].includes(ev.status)) {
            alertEvents.set(id, { ...ev, status: 'resolved', resolved_at: params[1] });
            count++;
          }
        }
        return { rows: [], rowCount: count };
      }
      if (sql.startsWith('INSERT INTO supplier_alert_events')) {
        const isRecovered = sql.includes("'recovered'");
        const row = isRecovered
          ? {
              id: params[0],
              supplier_id: params[1],
              category: params[2],
              subtype: params[3],
              level: 'recovered',
              subject: params[4],
              reason: params[5],
              status: 'resolved',
              acked_at: null,
              acked_by: null,
              notification_count: 1,
              last_notified_at: params[6],
              delivery_status: params[7],
              delivery_detail: params[8],
              created_at: params[6],
              resolved_at: params[6],
            }
          : {
              id: params[0],
              supplier_id: params[1],
              category: params[2],
              subtype: params[3],
              level: params[4],
              subject: params[5],
              reason: params[6],
              status: 'active',
              acked_at: null,
              acked_by: null,
              notification_count: 1,
              last_notified_at: params[7],
              delivery_status: params[8],
              delivery_detail: params[9],
              created_at: params[7],
              resolved_at: null,
            };
        alertEvents.set(row.id, row);
        return { rows: [{ ...row }], rowCount: 1 };
      }
      if (sql.startsWith('UPDATE supplier_alert_events SET last_notified_at = $2')) {
        const ev = alertEvents.get(params[0]);
        if (!ev || ev.status !== params[2] || ev.notification_count !== params[3]
            || +ev.last_notified_at !== +params[4] || ev.delivery_status !== params[5]) return { rowCount: 0 };
        alertEvents.set(ev.id, {
          ...ev, status: 'active', last_notified_at: params[1], delivery_status: 'pending', delivery_detail: '',
        });
        return { rowCount: 1 };
      }
      if (sql.startsWith('UPDATE supplier_alert_events SET subject = $2')) {
        const ev = alertEvents.get(params[0]);
        if (ev?.delivery_status !== 'pending' || +ev.last_notified_at !== +params[3]) return { rowCount: 0 };
        const updated = {
          ...ev,
          subject: params[1],
          reason: params[2],
          notification_count: ev.notification_count + 1,
          delivery_status: params[4],
          delivery_detail: params[5],
        };
        alertEvents.set(ev.id, updated);
        return { rows: [updated], rowCount: 1 };
      }
      if (sql.includes('FROM supplier_alert_events e JOIN supplier_accounts s')) {
        let list = [...alertEvents.values()].map((e) => ({
          ...e,
          supplier_name: suppliers.get(e.supplier_id)?.name || '',
        }));
        const catMatch = /e\.category = \$(\d+)/.exec(sql);
        if (catMatch) list = list.filter((e) => e.category === params[Number(catMatch[1]) - 1]);
        const supMatch = /e\.supplier_id = \$(\d+)/.exec(sql);
        if (supMatch) list = list.filter((e) => e.supplier_id === params[Number(supMatch[1]) - 1]);
        const lvlMatch = /e\.level = \$(\d+)/.exec(sql);
        if (lvlMatch) list = list.filter((e) => e.level === params[Number(lvlMatch[1]) - 1]);
        const stMatch = /e\.status = \$(\d+)/.exec(sql);
        if (stMatch) list = list.filter((e) => e.status === params[Number(stMatch[1]) - 1]);

        if (sql.includes('COUNT(*)::int AS total_count')) {
          const activeCount = list.filter((e) => e.status === 'active').length;
          const criticalActiveCount = list.filter((e) => e.status === 'active' && e.level === 'critical').length;
          return {
            rows: [{
              total_count: list.length,
              active_count: activeCount,
              critical_active_count: criticalActiveCount,
            }],
            rowCount: 1,
          };
        }

        list.sort((a, b) => new Date(b.created_at) - new Date(a.created_at) || String(b.id).localeCompare(String(a.id)));
        const limMatch = /LIMIT \$(\d+)/.exec(sql);
        const offMatch = /OFFSET \$(\d+)/.exec(sql);
        const limit = limMatch ? Number(params[Number(limMatch[1]) - 1]) : list.length;
        const offset = offMatch ? Number(params[Number(offMatch[1]) - 1]) : 0;
        const sliced = list.slice(offset, offset + limit);
        return { rows: sliced, rowCount: sliced.length };
      }
      if (sql.startsWith('UPDATE supplier_alert_events SET status = \'acked\'')) {
        const ev = alertEvents.get(params[0]);
        if (!ev || ev.status !== 'active') return { rows: [], rowCount: 0 };
        const updated = { ...ev, status: 'acked', acked_at: params[1], acked_by: params[2] };
        alertEvents.set(ev.id, updated);
        return { rows: [updated], rowCount: 1 };
      }

      throw new Error(`Unhandled SQL in supplier memory pool: ${sql}`);
    },
  };
}

test('HKDF + AES-256-GCM 凭据加密、防篡改校验与脱敏掩码生成', () => {
  const sessionKey = randomBytes(32);
  const rawCreds = { accessKeyId: 'LTAI5t9876543210x9Q', accessKeySecret: 'top-secret-bss-key' };
  const sealed = sealSupplierSecret(sessionKey, rawCreds);
  assert.match(sealed, /^v1\./);
  assert.doesNotMatch(sealed, /LTAI5t/);
  assert.doesNotMatch(sealed, /top-secret/);

  const unsealed = unsealSupplierSecret(sessionKey, sealed);
  assert.deepEqual(unsealed, rawCreds);

  // Wrong key or tampered ciphertext must fail authentication
  assert.throws(() => unsealSupplierSecret(randomBytes(32), sealed));
  const tampered = sealed.slice(0, -2) + (sealed.endsWith('A') ? 'B' : 'A');
  assert.throws(() => unsealSupplierSecret(sessionKey, tampered));

  assert.equal(buildCredentialsHint('aliyun_bss', rawCreds), '阿里云 RAM: LTAI5t****x9Q');
  assert.equal(buildCredentialsHint('deepseek_official', { apiKey: 'sk-123456789abcdef' }), 'Key: sk-12****cdef');
});

test('全套官方高稳额度采集器签名与响应解析（阿里云 BSS、火山 Billing V4、腾讯 TC3、百度 BCE、DeepSeek/Moonshot/OpenRouter、网关 PAT & APIRouter & SSRF 防护）', async () => {
  // 1. Aliyun BssOpenApi (QueryAccountBalance + QueryResourcePackageInstances)
  const aliyunCalls = [];
  const aliyunRes = await queryAliyunBssBalance({
    accessKeyId: 'LTAI5tTestKey',
    accessKeySecret: 'AliyunSecret123',
    endpoint: 'https://bssopenapi.aliyuncs.com',
    fetchImpl: async (url, init) => {
      aliyunCalls.push({ url, body: init.body });
      if (init.body.includes('Action=QueryAccountBalance')) {
        assert.match(init.body, /Signature=/);
        return new Response(JSON.stringify({
          Code: '200',
          Success: true,
          Data: { AvailableAmount: '8,420.50', AvailableCashAmount: '8,420.50', CreditAmount: '0.00', Currency: 'CNY' },
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        Code: '200',
        Success: true,
        Data: {
          Instances: {
            Instance: [
              { Status: 'Available', PackageType: 'bailian_tokens', RemainingAmount: '4500000', TotalAmount: '5000000', ExpiryTime: '2027-06-01T00:00:00Z' },
            ],
          },
        },
      }), { status: 200 });
    },
  });
  assert.equal(aliyunRes.balance, 8420.5);
  assert.equal(aliyunRes.extra.activeResourcePackagesCount, 1);
  assert.equal(aliyunCalls.length, 2);
  assert.equal(aliyunCalls[0].url, 'https://business.aliyuncs.com/');

  // 2. Volcengine Billing V4 HMAC-SHA256 (QueryBalanceAcct)
  const volcRes = await queryVolcengineBillingBalance({
    accessKeyId: 'AKLTVolcTest',
    accessKeySecret: 'VolcSecretKey',
    fetchImpl: async (url, init) => {
      assert.match(url, /Action=QueryBalanceAcct&Version=2022-01-01/);
      assert.match(init.headers.Authorization, /^HMAC-SHA256 Credential=AKLTVolcTest\/\d{8}\/cn-beijing\/billing\/request/);
      return new Response(JSON.stringify({
        ResponseMetadata: { RequestId: 'req-1', Action: 'QueryBalanceAcct' },
        Result: { AccountID: 210049, AvailableBalance: '1,260.80', CashBalance: '1,260.80', ArrearsBalance: '0.00', Currency: 'CNY' },
      }), { status: 200 });
    },
  });
  assert.equal(volcRes.balance, 1260.8);

  // 3. Tencent Cloud TC3-HMAC-SHA256 (cents -> yuan) & Baidu BCE V1
  const tencentRes = await queryTencentBillingBalance({
    secretId: 'AKIDTencent',
    secretKey: 'TencentSecret',
    fetchImpl: async (_url, init) => {
      assert.match(init.headers.Authorization, /^TC3-HMAC-SHA256 Credential=AKIDTencent\//);
      return new Response(JSON.stringify({ Response: { RealBalance: 35680, OweAmount: 0 } }), { status: 200 });
    },
  });
  assert.equal(tencentRes.balance, 356.8);

  const bceRes = await queryBaiduBceBalance({
    accessKeyId: 'BCEAK123',
    accessKeySecret: 'BCESK456',
    fetchImpl: async (_url, init) => {
      assert.match(init.headers.Authorization, /^bce-auth-v1\/BCEAK123\//);
      return new Response(JSON.stringify({ balance: '920.45' }), { status: 200 });
    },
  });
  assert.equal(bceRes.balance, 920.45);

  // 4. DeepSeek / Moonshot / OpenRouter Official APIs
  const dsRes = await queryDeepSeekOfficialBalance({
    apiKey: 'sk-ds',
    fetchImpl: async () => new Response(JSON.stringify({
      is_available: true,
      balance_infos: [{ currency: 'CNY', total_balance: '3650.80', topped_up_balance: '3650.80', granted_balance: '0.00' }],
    }), { status: 200 }),
  });
  assert.equal(dsRes.balance, 3650.8);

  const moonRes = await queryMoonshotOfficialBalance({
    apiKey: 'sk-moon',
    fetchImpl: async () => new Response(JSON.stringify({
      code: 0, status: true, data: { available_balance: 680.25, cash_balance: 680.25, voucher_balance: 0 },
    }), { status: 200 }),
  });
  assert.equal(moonRes.balance, 680.25);
  assert.equal(moonRes.unit, 'CNY');

  const kimiCodingRes = await queryMoonshotOfficialBalance({
    apiKey: 'sk-kimi-coding-key-123',
    fetchImpl: async (url) => {
      if (String(url).endsWith('/me')) {
        return new Response(JSON.stringify({ user_level_name: 'Allegro', status: 'USER_STATUS_NORMAL' }), { status: 200 });
      }
      return new Response(JSON.stringify({
        usage: { limit: '100', used: '19', remaining: '81', resetTime: '2026-12-17T16:03:37Z' },
        limits: [{ window: { duration: 300 }, detail: { limit: '100', remaining: '100' } }],
        booster_wallet: { balance: { amount: '7500000000' } },
      }), { status: 200 });
    },
  });
  assert.equal(kimiCodingRes.balance, 81);
  assert.equal(kimiCodingRes.unit, '%');
  assert.match(kimiCodingRes.extra.planSummary, /Allegro 套餐.*81%.*100%.*¥75\.00/);

  const zhipuCodingRes = await queryZhipuOfficialQuota({
    apiKey: 'zhipu-key-123',
    fetchImpl: async () => new Response(JSON.stringify({
      code: 200,
      success: true,
      data: {
        level: 'max',
        limits: [
          { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 1 },
          { type: 'TOKENS_LIMIT', unit: 6, number: 1, percentage: 4 },
          { type: 'TIME_LIMIT', unit: 5, number: 1, usage: 4000, currentValue: 8, remaining: 3992, percentage: 1 },
        ],
      },
    }), { status: 200 }),
  });
  assert.equal(zhipuCodingRes.balance, 96);
  assert.equal(zhipuCodingRes.unit, '%');
  assert.match(zhipuCodingRes.extra.planSummary, /GLM Coding MAX.*96%.*99%.*3992\/4000/);

  const orRes = await queryOpenRouterOfficialBalance({
    apiKey: 'sk-or',
    fetchImpl: async () => new Response(JSON.stringify({ data: { total_credits: 500, total_usage: 142.5 } }), { status: 200 }),
  });
  assert.equal(orRes.balance, 357.5);

  // 5. LLMRouter Scoped PAT & APIRouter Native Snapshot
  const llmSnap = await fetchLlmRouterChannelsSnapshot({
    baseUrl: 'http://127.0.0.1:13010',
    pat: 'pat_readonly_123',
    refreshChannelIds: [1],
    fetchImpl: async (url) => {
      if (url.endsWith('/api/status')) {
        return new Response(JSON.stringify({ success: true, data: { quota_per_unit: 500000, usd_exchange_rate: 7.2 } }), { status: 200 });
      }
      if (url.includes('/update_balance/1')) {
        return new Response(JSON.stringify({ success: true, balance: 100 }), { status: 200 });
      }
      return new Response(JSON.stringify({
        success: true,
        data: {
          items: [
            { id: 1, name: 'DeepSeek CN', type: 43, status: 1, balance: 100, balance_updated_time: 1700000000, used_quota: 2500000, models: 'deepseek-flash' },
            { id: 8, name: 'Kimi Highspeed', type: 58, status: 3, balance: 0, used_quota: 500000, reason: 'Insufficient balance' },
          ],
        },
      }), { status: 200 });
    },
  });
  assert.equal(llmSnap.channels.length, 2);
  assert.equal(llmSnap.channels[1].status, 3);
  assert.equal(llmSnap.channels[1].autoDisabledReason, 'Insufficient balance');

  const apirSnap = await fetchApiRouterProvidersSnapshot({
    baseUrl: 'http://127.0.0.1:14200',
    adminToken: 'stale_token',
    operatorSubject: 'op-sub',
    refreshQuotas: true,
    fetchImpl: async (url, init) => {
      if (!init.headers['X-UniHub-Operator-Subject']) {
        return new Response(JSON.stringify({ error: 'operator_auth_required' }), { status: 401 });
      }
      if (url.endsWith('/quotas/probe')) return new Response(JSON.stringify({ ok: true }), { status: 200 });
      return new Response(JSON.stringify({
        providers: [{ id: 'shibo', name: '世舶科技', enabled: true }],
        keys: [{
          id: 'k1',
          providerId: 'shibo',
          label: 'Shibo Primary',
          status: 'active',
          remainingQuota: {
            amountUnit: '分',
            balanceAmount: 0,
            couponAmount: 0,
            packageRemainingQuota: 5487,
            packageTotalQuota: 5600,
            packageUnlimited: false,
            quotaUnit: '次',
          },
        }],
        routes: [],
      }), { status: 200 });
    },
  });
  assert.equal(extractNumericRemainingFromQuotaJson(apirSnap.keys[0].remainingQuota), 5487);

  // 6. Custom HTTP JSONPath Probe (MCP supplier) & SSRF protection
  assert.throws(() => validateProbeUrl('http://169.254.169.254/latest/meta-data'), /probe_url_private_ip_blocked/);
  assert.throws(() => validateProbeUrl('http://api.tavily.com/usage'), /probe_url_https_required/);

  const mcpRes = await queryCustomHttpProbeBalance({
    config: { url: 'https://api.tavily.com/usage', limitPath: 'account.plan_limit', usedPath: 'account.plan_usage' },
    credentials: { apiKey: 'tvly-live-key' },
    fetchImpl: async (_url, init) => {
      assert.equal(init.headers.Authorization, 'Bearer tvly-live-key');
      return new Response(JSON.stringify({ account: { plan_limit: 30000, plan_usage: 11550 } }), { status: 200 });
    },
  });
  assert.equal(mcpRes.balance, 18450);

  // 7. Native hash routeId + modelPrefixes attribution accuracy & explicit vendor prefix guard
  const qwenNativeHold = {
    pricing_snapshot: { routeId: 'native:21439b36800d4faabbf8fde4754a9479', modelId: 'qwen3.7-plus' },
    actual_usage_json: { routeId: 'native:21439b36800d4faabbf8fde4754a9479', modelId: 'qwen3.7-plus' },
  };
  assert.equal(matchHoldToSupplier(qwenNativeHold, { routePrefixes: ['ali:'] }, 'aliyun-bailian'), true);
  assert.equal(matchHoldToSupplier(qwenNativeHold, { routePrefixes: ['volc:'] }, 'volcengine-ark'), false);
  assert.equal(matchHoldToSupplier(qwenNativeHold, { routePrefixes: ['deepseek:'] }, 'deepseek-official'), false);

  const volcHostedDeepseekHold = {
    pricing_snapshot: { routeId: 'volc:deepseek-v4-1-flash', modelId: 'deepseek-v4-1-flash' },
    actual_usage_json: { routeId: 'volc:deepseek-v4-1-flash', modelId: 'deepseek-v4-1-flash' },
  };
  assert.equal(matchHoldToSupplier(volcHostedDeepseekHold, { routePrefixes: ['volc:'] }, 'volcengine-ark'), true);
  assert.equal(matchHoldToSupplier(volcHostedDeepseekHold, { routePrefixes: ['deepseek:'], modelPrefixes: ['deepseek-'] }, 'deepseek-official'), false);

  // 8. Baidu AI Studio Access Token online liveness probe (GET https://aistudio.baidu.com/llm/lmapi/v3/models)
  const aiStudioOk = await verifyBaiduAiStudioToken({
    apiKey: 'aistudio-token-valid-40chars',
    fetchImpl: async (url, init) => {
      assert.equal(String(url), 'https://aistudio.baidu.com/llm/lmapi/v3/models');
      assert.equal(init.headers.Authorization, 'Bearer aistudio-token-valid-40chars');
      return new Response(JSON.stringify({ data: [{ id: 'embedding-v1' }, { id: 'ernie-4.5-turbo' }] }), { status: 200 });
    },
  });
  assert.equal(aiStudioOk.valid, true);
  assert.equal(aiStudioOk.endpointHost, 'aistudio.baidu.com');
  assert.equal(aiStudioOk.availableModelsCount, 2);

  await assert.rejects(
    () => verifyBaiduAiStudioToken({
      apiKey: 'expired-token',
      fetchImpl: async () => new Response(JSON.stringify({ error: { message: 'Unauthorized' } }), { status: 401 }),
    }),
    /aistudio_token_HTTP_401/,
  );
});

test('本地真实 TCP SMTP 服务验证邮件投递协议（UTF-8 Base64 多部分邮件直发 ffdeml@gmail.com）', async (t) => {
  const receivedFrames = [];
  let dataMode = false;
  let mailData = '';

  const smtpServer = net.createServer((socket) => {
    socket.setEncoding('utf8');
    socket.write('220 mock-smtp.local ESMTP Ready\r\n');
    let buf = '';
    socket.on('data', (chunk) => {
      if (dataMode) {
        mailData += chunk;
        if (mailData.includes('\r\n.\r\n')) {
          dataMode = false;
          socket.write('250 2.0.0 Queued\r\n');
        }
        return;
      }
      buf += chunk;
      const lines = buf.split('\r\n');
      buf = lines.pop() ?? '';
      for (const cmd of lines) {
        receivedFrames.push(cmd);
        if (cmd.startsWith('EHLO')) socket.write('250-mock-smtp.local\r\n250 AUTH LOGIN PLAIN\r\n');
        else if (cmd === 'AUTH LOGIN') socket.write('334 VXNlcm5hbWU6\r\n');
        else if (receivedFrames.at(-2) === 'AUTH LOGIN') socket.write('334 UGFzc3dvcmQ6\r\n');
        else if (receivedFrames.at(-3) === 'AUTH LOGIN') socket.write('235 2.7.0 Authenticated\r\n');
        else if (cmd.startsWith('MAIL FROM:')) socket.write('250 2.1.0 OK\r\n');
        else if (cmd.startsWith('RCPT TO:')) socket.write('250 2.1.5 OK\r\n');
        else if (cmd === 'DATA') {
          dataMode = true;
          socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
        } else if (cmd === 'QUIT') {
          socket.write('221 Bye\r\n');
          socket.end();
        }
      }
    });
  });

  await new Promise((resolve) => smtpServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => smtpServer.close(resolve)));
  const port = smtpServer.address().port;

  const recipients = parseAlertRecipients('ffdeml@gmail.com');
  assert.deepEqual(recipients, ['ffdeml@gmail.com']);

  const res = await dispatchSupplierAlertEmail({
    alertSettings: {
      driver: 'smtp',
      senderAddress: 'noreply@quukk.com',
      senderName: 'UniHub 额度监控',
      driverConfig: { host: '127.0.0.1', port, secure: false, username: 'smtp-user' },
    },
    decryptedSecret: { password: 'smtp-secret-password' },
    envMailConfig: {},
    recipients,
    subject: '[UniHub P0 紧急][LLM 供应商] 百度飞桨 OCR 余额预警',
    text: '剩余 1400 页',
    html: '<p>剩余 1400 页</p>',
  });

  assert.equal(res.status, 'sent');
  assert.ok(receivedFrames.includes('AUTH LOGIN'));
  assert.ok(receivedFrames.includes('MAIL FROM:<noreply@quukk.com>'));
  assert.ok(receivedFrames.includes('RCPT TO:<ffdeml@gmail.com>'));
  assert.match(mailData, /To: ffdeml@gmail\.com/);
  assert.match(mailData, /Subject: =\?UTF-8\?B\?/);
  assert.ok(mailData.includes(Buffer.from('剩余 1400 页', 'utf8').toString('base64')));
});

test('Fastify 管理端全链路：LLM vs API/MCP 分类隔离、OCR 账本核减、ffdeml@gmail.com 告警冷却/静默/充值恢复闭环与 SSR 零内联样式', async (t) => {
  const pool = createSupplierMemoryPool();
  const operatorId = randomUUID();
  pool.seedUser(operatorId, '平台管理员', 'neomei@quukk.com');
  const sessionKey = randomBytes(32);
  const sentEmails = [];

  let isOperator = true;
  const app = Fastify({ logger: false, bodyLimit: 4096 });
  t.after(() => app.close());

  const requireAuth = async (req) => {
    req.auth = { userId: operatorId, csrf: 'csrf-tok-1', subject: isOperator ? 'op-sub' : 'user-sub' };
  };
  const verifyCsrf = async (req, reply) => {
    if (req.headers['x-csrf-token'] !== req.auth.csrf) return reply.code(403).send({ error: 'invalid_request' });
  };

  let mockDeepSeekBalance = 860.5;
  registerAdminSupplierRoutes(
    app,
    pool,
    { preHandler: requireAuth },
    { preHandler: [requireAuth, verifyCsrf] },
    (auth) => auth.subject === 'op-sub',
    {
      region: 'cn',
      currency: 'CNY',
      origin: new URL('https://unihub.quukk.com'),
      sessionKey,
      apiRouterAdminConfig: { baseUrl: 'http://apirouter.internal', token: 'apir-tok' },
      allowLoopbackProbes: true,
      sendMailTransport: async (mail) => {
        sentEmails.push(mail);
        return { detail: `已投递至 ${mail.recipients.join(', ')}` };
      },
      supplierFetchImpl: async (url) => {
        if (String(url).includes('apirouter.internal/api/admin/quotas/probe')) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (String(url).includes('apirouter.internal/api/admin/overview')) {
          return new Response(JSON.stringify({
            providers: [{ id: 'shibo', name: '世舶科技', enabled: true }],
            keys: [{ id: 'k1', providerId: 'shibo', label: 'Shibo Primary', status: 'active', remainingQuota: { packageRemainingQuota: 46820, packageTotalQuota: 50000 } }],
            routes: [],
          }), { status: 200 });
        }
        if (String(url).includes('api.deepseek.com/user/balance')) {
          return new Response(JSON.stringify({
            is_available: true,
            balance_infos: [{ currency: 'CNY', total_balance: String(mockDeepSeekBalance), granted_balance: '0', topped_up_balance: String(mockDeepSeekBalance) }],
          }), { status: 200 });
        }
        if (String(url).includes('https://mcp.example.test/credits')) {
          return new Response(JSON.stringify({ data: { remaining: 18500 } }), { status: 200 });
        }
        if (String(url).includes('aistudio.baidu.com/llm/lmapi/v3/models')) {
          return new Response(JSON.stringify({ data: [{ id: 'embedding-v1' }, { id: 'ernie-4.5-turbo' }] }), { status: 200 });
        }
        return new Response('{}', { status: 404 });
      },
    },
  );

  // 1. Navigation & operator permission boundaries
  assert.equal(isOperatorPath('/admin/suppliers'), true);
  assert.deepEqual(adminRoute('/admin/suppliers', { isPlatformOperator: true }), { page: 'suppliers' });
  assert.deepEqual(adminRoute('/admin/suppliers', { isPlatformOperator: false, operatorApps: [{ id: 'a1' }] }), { page: 'forbidden' });
  const navGroups = adminGroups({ isPlatformOperator: true }, null, 'personal');
  const accountingGroup = navGroups.find((g) => g.label === '账务与对账');
  assert.ok(accountingGroup.items.some((i) => i.page === 'suppliers' && i.href === '/admin/suppliers'));

  isOperator = false;
  const forbiddenRes = await app.inject({ method: 'GET', url: '/api/admin/suppliers' });
  assert.equal(forbiddenRes.statusCode, 403);
  isOperator = true;

  // 2. Initial dashboard load seeds 6 real LLM suppliers (no kwai-vanchin) + 1 API supplier (Shibo) and ffdeml@gmail.com
  const dash1 = (await app.inject({ method: 'GET', url: '/api/admin/suppliers' })).json();
  assert.equal(dash1.alertSettings.recipients, 'ffdeml@gmail.com');
  assert.equal(dash1.summary.llm.total, 6);
  assert.equal(dash1.summary.apiMcp.total, 1);
  assert.equal(dash1.suppliers.some((s) => s.slug === 'kwai-vanchin'), false);

  const ocrSupplier = dash1.suppliers.find((s) => s.slug === 'baidu-paddleocr');
  const shiboSupplier = dash1.suppliers.find((s) => s.slug === 'shibo-tender-api');
  assert.equal(ocrSupplier.category, 'llm');
  assert.equal(ocrSupplier.subtype, 'llm_model');
  assert.equal(ocrSupplier.collectorType, 'aistudio_daily_quota');
  assert.equal(ocrSupplier.quotaKind, 'subscription_plan');
  assert.equal(ocrSupplier.collectorConfig.dailyLimit, 20000);
  assert.equal(ocrSupplier.warnThreshold, 4000);
  assert.equal(ocrSupplier.criticalThreshold, 1000);
  assert.equal(ocrSupplier.supportsApiCalibration, true);
  assert.equal(ocrSupplier.autoCalibrateReady, true);
  assert.equal(shiboSupplier.category, 'api_mcp');
  assert.equal(shiboSupplier.subtype, 'data_api');

  // 3. Reject mismatched category & subtype (e.g. llm + mcp_server)
  const badCatRes = await app.inject({
    method: 'POST',
    url: '/api/admin/suppliers',
    headers: { 'x-csrf-token': 'csrf-tok-1' },
    payload: { slug: 'bad-pair', name: '错误分类', category: 'llm', subtype: 'mcp_server', unit: 'CNY' },
  });
  assert.equal(badCatRes.statusCode, 400);
  assert.equal(badCatRes.json().error, 'invalid_supplier_category_subtype_pair');

  // 4. Add a new MCP Tool Supplier under api_mcp / mcp_server
  const addMcpRes = await app.inject({
    method: 'POST',
    url: '/api/admin/suppliers',
    headers: { 'x-csrf-token': 'csrf-tok-1' },
    payload: {
      slug: 'tavily-search-mcp',
      name: 'Tavily 联网深度搜索 MCP',
      category: 'api_mcp',
      subtype: 'mcp_server',
      gatewayScope: 'mcp_gateway',
      riskLevel: 'p1',
      quotaKind: 'unit_pack',
      unit: 'Credits',
      collectorType: 'custom_http_probe',
      collectorConfig: { url: 'https://mcp.example.test/credits', balancePath: 'data.remaining' },
      credentials: { apiKey: 'tvly-secret-token' },
      warnThreshold: 4000,
      criticalThreshold: 1000,
    },
  });
  assert.equal(addMcpRes.statusCode, 201, addMcpRes.body);
  assert.equal(addMcpRes.json().supplier.category, 'api_mcp');
  assert.equal(addMcpRes.json().supplier.subtype, 'mcp_server');

  // 4b. Verify Baidu AI Studio default daily auto-reset free quota (20,000 pages/day) + online Access Token liveness verification
  const mountPaddleTokenRes = await app.inject({
    method: 'PATCH',
    url: `/api/admin/suppliers/${ocrSupplier.id}`,
    headers: { 'x-csrf-token': 'csrf-tok-1' },
    payload: {
      credentials: { apiKey: 'aistudio-token-live-001' },
      autoCalibrate: true,
    },
  });
  assert.equal(mountPaddleTokenRes.statusCode, 200);
  assert.equal(mountPaddleTokenRes.json().supplier.latestBalance, 20000);
  assert.equal(mountPaddleTokenRes.json().supplier.healthStatus, 'healthy');
  assert.equal(mountPaddleTokenRes.json().supplier.extraQuota.mode, 'aistudio_daily_quota');
  assert.equal(mountPaddleTokenRes.json().supplier.extraQuota.dailyAutoReset, true);
  assert.equal(mountPaddleTokenRes.json().supplier.extraQuota.tokenVerified, true);

  const aiStudioConnRes = await app.inject({
    method: 'POST',
    url: `/api/admin/suppliers/${ocrSupplier.id}/test-connection`,
    headers: { 'x-csrf-token': 'csrf-tok-1' },
    payload: {},
  });
  assert.equal(aiStudioConnRes.statusCode, 200);
  assert.equal(aiStudioConnRes.json().ok, true);
  assert.equal(aiStudioConnRes.json().connectedToExternalPlatform, true);
  assert.equal(aiStudioConnRes.json().verifiedReceipt.mode, 'aistudio_daily_quota');
  assert.equal(aiStudioConnRes.json().verifiedReceipt.tokenValidOnBaiduAiStudio, true);
  assert.equal(aiStudioConnRes.json().verifiedReceipt.dailyLimitPages, 20000);

  // Verify free daily auto-reset quota (20,000 pages/day) does NOT inflate paid backendSupplySummary cash/pack pools
  const sdWhileCyclic = (await app.inject({ method: 'GET', url: '/api/admin/suppliers/supply-demand?days=14' })).json();
  assert.equal(sdWhileCyclic.backendSupplySummary.byCategory.llm.cyclicCalibratedCount, 1);
  assert.equal(sdWhileCyclic.backendSupplySummary.byCategory.llm.depletableCalibratedCount, 0);
  assert.equal(sdWhileCyclic.backendSupplySummary.byCategory.llm.packEquivalentCurrency, 0);
  assert.equal(sdWhileCyclic.backendSupplySummary.byCategory.llm.totalEquivalentCurrency, 0);

  // Switch Baidu OCR to manual prepaid pack ledger_deduction mode to exercise anchor deduction, P1/P0 alerts & 2.0x pack replenishment
  const switchLedgerRes = await app.inject({
    method: 'PATCH',
    url: `/api/admin/suppliers/${ocrSupplier.id}`,
    headers: { 'x-csrf-token': 'csrf-tok-1' },
    payload: {
      collectorType: 'ledger_deduction',
      quotaKind: 'unit_pack',
      warnThreshold: 5000,
      criticalThreshold: 2000,
      clearCredentials: true,
      autoCalibrate: false,
    },
  });
  assert.equal(switchLedgerRes.statusCode, 200);
  assert.equal(switchLedgerRes.json().supplier.supportsApiCalibration, false);
  await app.inject({
    method: 'POST',
    url: `/api/admin/suppliers/${ocrSupplier.id}/reset-balance`,
    headers: { 'x-csrf-token': 'csrf-tok-1' },
    payload: { purgeZeroPaidCalibrations: true },
  });

  // 5. Calibrate Baidu OCR to 6,000 pages (> 5,000 warn threshold -> healthy, 0 emails),
  //    then settle 1,200 pages -> remaining 4,800 pages, runway 4.0 days (<= 5,000 warn -> P1 email),
  //    then settle 3,400 more pages -> remaining 1,400 pages (<= 2,000 critical -> P0 escalation email bypassing cooldown!)
  const calRes = await app.inject({
    method: 'POST',
    url: `/api/admin/suppliers/${ocrSupplier.id}/topups`,
    headers: { 'x-csrf-token': 'csrf-tok-1' },
    payload: { actionType: 'calibrate', addedQuota: 6000, paidAmountMinor: 0 },
  });
  assert.equal(calRes.statusCode, 201);
  assert.equal(calRes.json().supplier.latestBalance, 6000);
  assert.equal(calRes.json().supplier.healthStatus, 'healthy');
  assert.equal(sentEmails.length, 0);

  pool.seedSettledHold({
    settledAt: new Date(Date.now() + 500),
    routeId: 'baidu:PaddleOCR-VL-1.8',
    modelId: 'PaddleOCR-VL-1.8',
    qty: 1200,
    officialAmount: 36,
  });

  const warnSyncRes = await app.inject({
    method: 'POST',
    url: '/api/admin/suppliers/sync-all',
    headers: { 'x-csrf-token': 'csrf-tok-1' },
    payload: { refreshGatewayBalances: true },
  });
  assert.equal(warnSyncRes.statusCode, 200);
  assert.equal(warnSyncRes.json().suppliers.find((s) => s.slug === 'baidu-paddleocr').latestBalance, 4800);
  assert.equal(warnSyncRes.json().suppliers.find((s) => s.slug === 'baidu-paddleocr').healthStatus, 'warning');
  assert.equal(sentEmails.length, 1);
  assert.deepEqual(sentEmails[0].recipients, ['ffdeml@gmail.com']);
  assert.match(sentEmails[0].subject, /\[UniHub P1 预警\]\[LLM 供应商\].*百度飞桨/);

  // Legacy 1.6 settled holds also continue attributing to baidu-paddleocr
  pool.seedSettledHold({
    settledAt: new Date(Date.now() + 1000),
    routeId: 'baidu:PaddleOCR-VL-1.6',
    modelId: 'PaddleOCR-VL-1.6',
    qty: 3400,
    officialAmount: 102,
  });

  const syncRes = await app.inject({
    method: 'POST',
    url: '/api/admin/suppliers/sync-all',
    headers: { 'x-csrf-token': 'csrf-tok-1' },
    payload: { refreshGatewayBalances: true },
  });
  assert.equal(syncRes.statusCode, 200);
  const syncedList = syncRes.json().suppliers;
  const syncedOcr = syncedList.find((s) => s.slug === 'baidu-paddleocr');
  const syncedShibo = syncedList.find((s) => s.slug === 'shibo-tender-api');
  const syncedMcp = syncedList.find((s) => s.slug === 'tavily-search-mcp');

  assert.equal(syncedOcr.latestBalance, 1400);
  assert.equal(syncedOcr.burn24h, 4600);
  assert.equal(syncedOcr.healthStatus, 'critical');
  assert.equal(syncedShibo.latestBalance, 46820);
  assert.equal(syncedShibo.healthStatus, 'healthy');
  assert.equal(syncedMcp.latestBalance, 18500);
  assert.equal(syncedMcp.healthStatus, 'healthy');

  // Verify P0 Critical escalation email sent immediately to ffdeml@gmail.com with [LLM 供应商] category prefix!
  assert.equal(sentEmails.length, 2);
  assert.deepEqual(sentEmails[1].recipients, ['ffdeml@gmail.com']);
  assert.match(sentEmails[1].subject, /\[UniHub P0 紧急\]\[LLM 供应商\].*百度飞桨/);

  // Immediate re-sync respects 2-hour cooldown (no duplicate email spam!)
  await app.inject({
    method: 'POST',
    url: '/api/admin/suppliers/sync-all',
    headers: { 'x-csrf-token': 'csrf-tok-1' },
    payload: {},
  });
  assert.equal(sentEmails.length, 2);

  // Operator acknowledges the active P0 alert
  const alertsList = (await app.inject({ method: 'GET', url: '/api/admin/suppliers/alerts' })).json().events;
  const activeAlert = alertsList.find((e) => e.status === 'active');
  assert.ok(activeAlert);
  assert.equal(activeAlert.level, 'critical');
  const ackRes = await app.inject({
    method: 'POST',
    url: `/api/admin/suppliers/alerts/${activeAlert.id}/ack`,
    headers: { 'x-csrf-token': 'csrf-tok-1' },
    payload: {},
  });
  assert.equal(ackRes.statusCode, 200);
  assert.equal(ackRes.json().event.status, 'acked');

  // 6. Recharge +30,000 pages (paid ¥900 = 90000 minor) -> balance rises to 31,400 (runway 6.8d > 5d) -> healthy -> sends Recovery email!
  const topupRes = await app.inject({
    method: 'POST',
    url: `/api/admin/suppliers/${ocrSupplier.id}/topups`,
    headers: { 'x-csrf-token': 'csrf-tok-1' },
    payload: {
      actionType: 'pack_purchase',
      addedQuota: 30000,
      paidAmountMinor: 90000,
      paymentMethod: '企业支付宝',
      externalRef: 'BD-20261212',
      invoiceStatus: 'pending',
    },
  });
  assert.equal(topupRes.statusCode, 201);
  assert.equal(topupRes.json().supplier.latestBalance, 31400);
  assert.equal(topupRes.json().supplier.healthStatus, 'healthy');
  assert.equal(sentEmails.length, 3);
  assert.match(sentEmails[2].subject, /\[UniHub 已恢复\]\[LLM 供应商\]/);

  // Categorized topup ledger filtering & invoice status toggle
  const llmTopups = (await app.inject({ method: 'GET', url: '/api/admin/suppliers/topups?category=llm' })).json().topups;
  const apiTopups = (await app.inject({ method: 'GET', url: '/api/admin/suppliers/topups?category=api_mcp' })).json().topups;
  assert.equal(llmTopups.length, 2);
  assert.equal(apiTopups.length, 0);

  const invRes = await app.inject({
    method: 'PATCH',
    url: `/api/admin/suppliers/topups/${topupRes.json().topup.id}`,
    headers: { 'x-csrf-token': 'csrf-tok-1' },
    payload: { invoiceStatus: 'received' },
  });
  assert.equal(invRes.statusCode, 200);
  assert.equal(invRes.json().topup.invoiceStatus, 'received');

  // 6b. Dynamic Supply-Demand & Replenishment Forecast endpoint (/api/admin/suppliers/supply-demand)
  pool.seedApp('app-superwagie', 'SuperWagie 桌面智能体');
  pool.seedApp('app-agentwiki', 'AgentWiki 知识库');
  // Seed active unconsumed frontend credit batch (500,000 credits = ¥5,000 retail) + wallet (¥1,000)
  pool.seedCreditBatch({ availableUnits: (500_000n * 1_000_000n).toString() });
  pool.seedWallet({ region: 'cn', availableMinor: '100000' });
  // Seed an active in-flight hold (2,000 credits) + an API/MCP settled hold from AgentWiki
  pool.seedSettledHold({
    appId: 'app-superwagie',
    status: 'in_flight',
    authorizedUnits: (2_000n * 1_000_000n).toString(),
    routeId: 'ali:qwen3.8-max',
    modelId: 'qwen3.8-max',
  });
  pool.seedSettledHold({
    appId: 'app-agentwiki',
    settledAt: new Date(Date.now() - 3600_000),
    settledUnits: (30_000n * 1_000_000n).toString(), // 30,000 credits = ¥300 retail
    routeId: 'shibo:bid:search',
    modelId: 'shibo:bid:search',
    qty: 1500,
    officialAmount: 55.56,
  });

  const sdRes = await app.inject({ method: 'GET', url: '/api/admin/suppliers/supply-demand?days=14' });
  assert.equal(sdRes.statusCode, 200);
  const sd = sdRes.json();
  assert.equal(sd.days, 14);
  assert.equal(sd.dailySeries.length, 14);
  assert.equal(sd.frontendSummary.inFlight.activeHoldCount, 1);
  assert.equal(sd.frontendSummary.inFlight.authorizedCredits, 2000);
  assert.equal(sd.frontendSummary.pendingLiability.unconsumedCredits, 500000);
  assert.equal(sd.frontendSummary.pendingLiability.walletBalanceCurrency, 1000);
  assert.equal(sd.frontendSummary.pendingLiability.totalRetailLiabilityCurrency, 6000);
  assert.ok(sd.backendSupplySummary.totalEquivalentSupplyCurrency > 0);
  assert.ok(sd.backendSupplySummary.liabilityCoveragePct > 0);
  assert.ok(sd.appDrivers.some((a) => a.appName === 'AgentWiki 知识库'));
  assert.ok(sd.appDrivers.some((a) => a.appName === 'SuperWagie 桌面智能体'));

  // Verify projectSupplierReplenishment scenario math (1.0x vs 2.0x growth + lead time trigger)
  const ocrForecastBase = sd.supplierForecasts.find((s) => s.slug === 'baidu-paddleocr');
  assert.ok(ocrForecastBase);
  const proj1x = projectSupplierReplenishment(ocrForecastBase, { growthMultiplier: 1.0, leadTimeDays: 3, targetBufferDays: 30 });
  const proj2x = projectSupplierReplenishment(ocrForecastBase, { growthMultiplier: 2.0, leadTimeDays: 3, targetBufferDays: 30 });
  assert.equal(proj1x.forecastPoints.length, 14);
  assert.ok(proj2x.projectedDailyBurn > proj1x.projectedDailyBurn);
  assert.ok(proj2x.daysToCritical < proj1x.daysToCritical);
  assert.ok(proj2x.recommendedTopupQuota > proj1x.recommendedTopupQuota);
  assert.ok(proj2x.recommendedTopupCashCurrency > 0);

  // 6c. One-Click Auto-Calibration & Save-and-Calibrate & Official-Site Auto-Topup Detection
  const dsSupplier = dash1.suppliers.find((s) => s.slug === 'deepseek-official');
  assert.equal(dsSupplier.supportsApiCalibration, true);
  assert.equal(dsSupplier.autoCalibrateReady, false);
  assert.equal(shiboSupplier.supportsApiCalibration, true);
  assert.equal(shiboSupplier.autoCalibrateReady, true);
  assert.equal(ocrSupplier.supportsApiCalibration, true);

  // Mount DeepSeek API key with autoCalibrate=true -> immediately calibrates to 860.5 CNY in 1 step!
  const patchDsRes = await app.inject({
    method: 'PATCH',
    url: `/api/admin/suppliers/${dsSupplier.id}`,
    headers: { 'x-csrf-token': 'csrf-tok-1' },
    payload: {
      credentials: { apiKey: 'sk-deepseek-live-key' },
      autoCalibrate: true,
    },
  });
  assert.equal(patchDsRes.statusCode, 200);
  assert.equal(patchDsRes.json().supplier.latestBalance, 860.5);
  assert.equal(patchDsRes.json().supplier.autoCalibrateReady, true);
  assert.equal(patchDsRes.json().calibrationReport.calibrated[0].latestBalance, 860.5);

  // Simulate manual placeholder 50,000 on Shibo, then click One-Click Auto-Calibrate -> overwrites with live 46,820!
  await app.inject({
    method: 'POST',
    url: `/api/admin/suppliers/${shiboSupplier.id}/topups`,
    headers: { 'x-csrf-token': 'csrf-tok-1' },
    payload: { actionType: 'calibrate', addedQuota: 50000, paidAmountMinor: 0 },
  });
  const autoCalAllRes = await app.inject({
    method: 'POST',
    url: '/api/admin/suppliers/auto-calibrate',
    headers: { 'x-csrf-token': 'csrf-tok-1' },
    payload: {},
  });
  assert.equal(autoCalAllRes.statusCode, 200);
  const calReport = autoCalAllRes.json().calibrationReport;
  assert.ok(calReport.calibrated.some((c) => c.slug === 'shibo-tender-api' && c.previousBalance === 50000 && c.latestBalance === 46820));
  assert.ok(calReport.needsCredentials.some((c) => c.slug === 'aliyun-bailian'));
  assert.ok(calReport.manualOnly.some((c) => c.slug === 'baidu-paddleocr'));

  // Simulate external recharge on DeepSeek official console (860.5 -> 2860.5 CNY) -> routine sync auto-detects & logs arrival!
  mockDeepSeekBalance = 2860.5;
  await app.inject({
    method: 'POST',
    url: '/api/admin/suppliers/sync-all',
    headers: { 'x-csrf-token': 'csrf-tok-1' },
    payload: {},
  });
  const afterAutoTopup = (await app.inject({ method: 'GET', url: '/api/admin/suppliers/topups?category=llm' })).json().topups;
  assert.ok(afterAutoTopup.some((t) => t.paymentMethod === '接口自动感知到账' && t.balanceAfter === 2860.5));

  // 6d. Supplier deletion protects real paid financial records (409) while cleanly removing zero-paid suppliers
  const delPaidRes = await app.inject({
    method: 'DELETE',
    url: `/api/admin/suppliers/${ocrSupplier.id}`,
    headers: { 'x-csrf-token': 'csrf-tok-1' },
  });
  assert.equal(delPaidRes.statusCode, 409);
  assert.equal(delPaidRes.json().error, 'supplier_has_paid_records');

  const addedMcpId = addMcpRes.json().supplier.id;
  const delFreeRes = await app.inject({
    method: 'DELETE',
    url: `/api/admin/suppliers/${addedMcpId}`,
    headers: { 'x-csrf-token': 'csrf-tok-1' },
  });
  assert.equal(delFreeRes.statusCode, 200);
  assert.equal(delFreeRes.json().deleted, true);
  const afterDelDash = (await app.inject({ method: 'GET', url: '/api/admin/suppliers' })).json();
  assert.equal(afterDelDash.suppliers.some((s) => s.id === addedMcpId), false);

  // 6e. Server-side pagination & multi-dimensional filtering for topups & alert events
  const pagedTopupsP1 = (await app.inject({
    method: 'GET',
    url: '/api/admin/suppliers/topups?category=llm&page=1&pageSize=2',
  })).json();
  assert.equal(pagedTopupsP1.page, 1);
  assert.equal(pagedTopupsP1.pageSize, 2);
  assert.equal(pagedTopupsP1.topups.length, 2);
  assert.ok(pagedTopupsP1.total >= 4);
  assert.equal(pagedTopupsP1.hasNext, true);
  assert.ok(Number(pagedTopupsP1.summary.filteredPaidMinor) >= 90000);

  const pagedTopupsP2 = (await app.inject({
    method: 'GET',
    url: '/api/admin/suppliers/topups?category=llm&page=2&pageSize=2',
  })).json();
  assert.equal(pagedTopupsP2.page, 2);
  assert.ok(pagedTopupsP2.topups.length >= 2);
  assert.notEqual(pagedTopupsP1.topups[0].id, pagedTopupsP2.topups[0].id);

  const onlyPackTopups = (await app.inject({
    method: 'GET',
    url: `/api/admin/suppliers/topups?supplierId=${ocrSupplier.id}&actionType=pack_purchase&invoiceStatus=received`,
  })).json();
  assert.equal(onlyPackTopups.total, 1);
  assert.equal(onlyPackTopups.topups[0].externalRef, 'BD-20261212');

  const pagedAlertsP1 = (await app.inject({
    method: 'GET',
    url: '/api/admin/suppliers/alerts?page=1&pageSize=1',
  })).json();
  assert.equal(pagedAlertsP1.page, 1);
  assert.equal(pagedAlertsP1.pageSize, 1);
  assert.equal(pagedAlertsP1.events.length, 1);
  assert.ok(pagedAlertsP1.total >= 2);
  assert.equal(pagedAlertsP1.hasNext, true);

  // 6f. Native hash routeId (qwen3.7-plus) real burn attribution + reset-balance clearing unverified placeholder balances
  const aliSupplier = dash1.suppliers.find((s) => s.slug === 'aliyun-bailian');
  pool.seedSettledHold({
    appId: 'app-superwagie',
    settledAt: new Date(Date.now() - 1800_000),
    settledUnits: (650n * 1_000_000n).toString(),
    routeId: 'native:21439b36800d4faabbf8fde4754a9479',
    modelId: 'qwen3.7-plus',
    qty: 1,
    officialAmount: 6.49,
  });
  await app.inject({
    method: 'POST',
    url: `/api/admin/suppliers/${aliSupplier.id}/topups`,
    headers: { 'x-csrf-token': 'csrf-tok-1' },
    payload: { actionType: 'calibrate', addedQuota: 3000, paidAmountMinor: 0 },
  });
  const aliSyncedRes = await app.inject({
    method: 'POST',
    url: `/api/admin/suppliers/${aliSupplier.id}/sync`,
    headers: { 'x-csrf-token': 'csrf-tok-1' },
    payload: {},
  });
  assert.equal(aliSyncedRes.statusCode, 200);
  assert.equal(aliSyncedRes.json().supplier.burn24h, 6.49);

  const resetAliRes = await app.inject({
    method: 'POST',
    url: `/api/admin/suppliers/${aliSupplier.id}/reset-balance`,
    headers: { 'x-csrf-token': 'csrf-tok-1' },
    payload: { purgeZeroPaidCalibrations: true },
  });
  assert.equal(resetAliRes.statusCode, 200);
  assert.equal( resetAliRes.json().supplier.latestBalance, null);
  assert.equal(resetAliRes.json().supplier.healthStatus, 'unconfigured');

  // 6g. Shibo default thresholds (1,000 / 300) + Two-Step API-connected ledger recording preserves live API balance without fake inflation
  assert.equal(shiboSupplier.warnThreshold, 1000);
  assert.equal(shiboSupplier.criticalThreshold, 300);
  const shiboLedgerOnlyRes = await app.inject({
    method: 'POST',
    url: `/api/admin/suppliers/${shiboSupplier.id}/topups`,
    headers: { 'x-csrf-token': 'csrf-tok-1' },
    payload: {
      actionType: 'pack_purchase',
      paidAmountMinor: 20000,
      addedQuota: 5600,
      paymentMethod: '企业支付宝',
      externalRef: 'SHIBO-INV-001',
      invoiceStatus: 'pending',
      syncLiveBalance: true,
      preserveLiveBalance: true,
    },
  });
  assert.equal(shiboLedgerOnlyRes.statusCode, 201);
  assert.equal(shiboLedgerOnlyRes.json().supplier.latestBalance, 46820);
  assert.equal(shiboLedgerOnlyRes.json().topup.paidAmountMinor, 20000);
  assert.equal(shiboLedgerOnlyRes.json().topup.balanceAfter, 46820);
  assert.equal(shiboLedgerOnlyRes.json().topup.invoiceStatus, 'pending');

  // 6h. Reject autofilled email address as cloud AccessKeyId and support 1-click clearCredentials
  const badEmailAkRes = await app.inject({
    method: 'PATCH',
    url: `/api/admin/suppliers/${aliSupplier.id}`,
    headers: { 'x-csrf-token': 'csrf-tok-1' },
    payload: {
      credentials: { accessKeyId: 'ffdeml@gmail.com', accessKeySecret: 'browser-autofill-pwd' },
      autoCalibrate: true,
    },
  });
  assert.equal(badEmailAkRes.statusCode, 400);
  assert.equal(badEmailAkRes.json().error, 'invalid_cloud_access_key_id');

  const clearDsCredRes = await app.inject({
    method: 'PATCH',
    url: `/api/admin/suppliers/${dsSupplier.id}`,
    headers: { 'x-csrf-token': 'csrf-tok-1' },
    payload: { clearCredentials: true, autoCalibrate: false },
  });
  assert.equal(clearDsCredRes.statusCode, 200);
  assert.equal(clearDsCredRes.json().supplier.credentialsHint, null);
  assert.equal(clearDsCredRes.json().supplier.credentialsMounted, false);

  // 6i. Live connection test & upstream receipt inspection distinguishes real external APIs from local-only ledger deduction
  const shiboTestConnRes = await app.inject({
    method: 'POST',
    url: `/api/admin/suppliers/${shiboSupplier.id}/test-connection`,
    headers: { 'x-csrf-token': 'csrf-tok-1' },
    payload: {},
  });
  assert.equal(shiboTestConnRes.statusCode, 200);
  assert.equal(shiboTestConnRes.json().ok, true);
  assert.equal(shiboTestConnRes.json().connectedToExternalPlatform, true);
  assert.equal(shiboTestConnRes.json().balance, 46820);
  assert.equal(shiboTestConnRes.json().verifiedReceipt.packageTotalQuota, 50000);

  const ocrTestConnRes = await app.inject({
    method: 'POST',
    url: `/api/admin/suppliers/${ocrSupplier.id}/test-connection`,
    headers: { 'x-csrf-token': 'csrf-tok-1' },
    payload: {},
  });
  assert.equal(ocrTestConnRes.statusCode, 200);
  assert.equal(ocrTestConnRes.json().ok, true);
  assert.equal(ocrTestConnRes.json().connectedToExternalPlatform, false);
  assert.equal(ocrTestConnRes.json().verifiedReceipt.mode, 'local_unihub_ledger_only');

  // 7. SSR rendering of /admin/suppliers and all ?tab= subpages must contain zero inline style="..." attributes (strict CSP style-src 'self')
  const ssrPageData = {
    session: {
      csrf: 'csrf-tok-1',
      region: 'cn',
      currency: 'CNY',
      isPlatformOperator: true,
      user: { id: operatorId, name: '平台管理员', email: 'neomei@quukk.com' },
      accounts: [],
    },
    publicApps: [],
    regionInfo: { region: 'cn', currency: 'CNY' },
  };
  const ssrHtml = renderPage(ssrPageData, new URL('https://unihub.quukk.com/admin/suppliers'));

  assert.match(ssrHtml, /供货商额度与充值/);
  assert.match(ssrHtml, /前端消耗 vs 后端供应/);
  assert.match(ssrHtml, /LLM 模型供应商/);
  assert.match(ssrHtml, /API 与 MCP 供应商/);
  assert.match(ssrHtml, /ffdeml@gmail\.com/);
  assert.doesNotMatch(ssrHtml, /\sstyle=/i);

  for (const [subTab, expectedHeading] of [
    ['replenish', /后端货源补货时机排期表/],
    ['forecast', /动态供需推演与补货时机预测/],
    ['ledger', /供货商充值与采购台账/],
    ['alerts', /供货商邮件预警通道设置/],
  ]) {
    const subHtml = renderPage(ssrPageData, new URL(`https://unihub.quukk.com/admin/suppliers?tab=${subTab}`));
    assert.match(subHtml, expectedHeading, `Expected heading for ?tab=${subTab}`);
    assert.doesNotMatch(subHtml, /\sstyle=/i, `Inline style detected on ?tab=${subTab}`);
  }
});

test('真实 Chromium + 严格 CSP 端到端回归：五级功能子页、列表分页、补货排期与水位重算零 CSP 违规', async (t) => {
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

  const pool = createSupplierMemoryPool();
  const operatorId = randomUUID();
  pool.seedUser(operatorId, 'NeoMei', 'neomei@quukk.com');
  pool.seedApp('app-superwagie', 'SuperWagie');
  pool.seedCreditBatch({ availableUnits: (200_000n * 1_000_000n).toString() });
  pool.seedSettledHold({
    appId: 'app-superwagie',
    settledAt: new Date(Date.now() - 60_000),
    settledUnits: (15_000n * 1_000_000n).toString(),
    routeId: 'baidu:PaddleOCR-VL-1.8',
    modelId: 'PaddleOCR-VL-1.8',
    qty: 2500,
    officialAmount: 75,
  });
  pool.seedSettledHold({
    appId: 'app-superwagie',
    settledAt: new Date(Date.now() - 7200_000),
    settledUnits: (20n * 1_000_000n).toString(),
    routeId: 'volc:doubao-seedream-5-5-261028',
    modelId: 'doubao-seedream-5-5-261028',
    qty: 1,
    officialAmount: 0.2,
  });
  const sessionPayload = {
    csrf: 'browser-op-csrf',
    region: 'cn',
    currency: 'CNY',
    isPlatformOperator: true,
    operatorApps: [],
    user: { id: operatorId, name: 'NeoMei', email: 'neomei@quukk.com', phone: '' },
    accounts: [],
  };

  let originUrl = new URL('http://127.0.0.1:0');
  const app = Fastify({ logger: false, bodyLimit: 4096, forceCloseConnections: true });
  let browser;
  t.after(async () => {
    try { await browser?.close(); }
    finally { await app.close(); }
  });

  app.addHook('onRequest', async (_request, reply) => {
    reply.headers({
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
    });
  });

  const requireAuth = async (req) => {
    req.auth = { userId: operatorId, csrf: sessionPayload.csrf, subject: 'op-sub' };
  };
  const verifyCsrf = async (req, reply) => {
    if (req.headers['x-csrf-token'] !== req.auth.csrf) return reply.code(403).send({ error: 'invalid_request' });
  };

  registerAdminSupplierRoutes(
    app,
    pool,
    { preHandler: requireAuth },
    { preHandler: [requireAuth, verifyCsrf] },
    () => true,
    {
      region: 'cn',
      currency: 'CNY',
      get origin() { return originUrl; },
      sessionKey: randomBytes(32),
      apiRouterAdminConfig: { baseUrl: 'http://127.0.0.1:14200', token: '' },
      sendMailTransport: async () => ({ detail: 'sent' }),
      supplierFetchImpl: async (url) => {
        if (String(url).includes('127.0.0.1:14200/api/admin/quotas/probe')) {
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        }
        if (String(url).includes('127.0.0.1:14200/api/admin/overview')) {
          return new Response(JSON.stringify({
            providers: [{ id: 'shibo', name: '世舶科技', enabled: true }],
            keys: [{
              id: 'pk_1',
              providerId: 'shibo',
              label: 'Shibo Primary',
              status: 'active',
              remainingQuota: { packageRemainingQuota: 5487, packageTotalQuota: 5600, quotaUnit: '次' },
            }],
            routes: [],
          }), { status: 200 });
        }
        if (String(url).includes('aistudio.baidu.com/llm/lmapi/v3/models')) {
          return new Response(JSON.stringify({ data: [{ id: 'embedding-v1' }, { id: 'PaddleOCR-VL-1.8' }] }), { status: 200 });
        }
        return new Response('{}', { status: 404 });
      },
    },
  );

  app.get('/api/session', async () => sessionPayload);
  app.get('/api/apps/public', async () => ({ apps: [], region: 'cn', currency: 'CNY' }));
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
        // try next
      }
    }
    return reply.code(404).send({ error: 'not_found' });
  });

  app.get('/admin/suppliers', async (request, reply) => {
    const pageData = {
      session: sessionPayload,
      publicApps: [],
      regionInfo: { region: 'cn', currency: 'CNY' },
      handoff: null,
      handoffError: false,
    };
    const markup = renderPage(pageData, new URL(request.url, originUrl));
    const json = JSON.stringify(pageData).replace(/[<>&]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
    const shell = `<div id="root" class="spa-rendered">${markup}</div><template id="portal-data">${json}</template>`;
    return reply.type('text/html; charset=utf-8').send(webIndex.replace('<div id="root"></div>', () => shell));
  });

  const seeded = (await app.inject({ method: 'GET', url: '/api/admin/suppliers' })).json();
  const alertId = randomUUID();
  pool.state.alertEvents.set(alertId, {
    id: alertId, supplier_id: seeded.suppliers[0].id, category: 'llm', subtype: 'llm_model',
    level: 'critical', status: 'active', notification_count: 22, created_at: new Date(),
    delivery_status: 'skipped_unconfigured', delivery_detail: '测试发信配置缺失',
  });
  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  originUrl = new URL(address);

  browser = await chromium.launch({ executablePath: execPath });
  const context = await browser.newContext({ viewport: { width: 1440, height: 920 } });
  context.setDefaultTimeout(30_000);
  const page = await context.newPage();
  const pageErrors = [];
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

  await page.goto(`${address}/admin/suppliers`, { waitUntil: 'networkidle' });
  await page.locator('h1', { hasText: '供货商额度与充值' }).waitFor({ state: 'visible' });

  // Verify both categorized sections render immediately on the default Accounts subpage, with active 4-per-page pagination on LLM section
  const llmSection = page.locator('section[aria-label="LLM 模型供应商分区"]');
  const apiSection = page.locator('section[aria-label="API 与 MCP 供应商分区"]');
  await llmSection.waitFor({ state: 'visible' });
  await apiSection.waitFor({ state: 'visible' });
  assert.ok(await page.getByText('邮件预警：ffdeml@gmail.com').isVisible());
  assert.match(await page.getByRole('alert').textContent(), /1 条活跃预警/);
  await page.getByRole('button', { name: '检查邮件设置' }).click();
  await page.getByRole('button', { name: '收起通道配置' }).click();
  const skippedRow = page.getByRole('row').filter({ hasText: '测试发信配置缺失' });
  assert.match(await skippedRow.textContent(), /未发送/);
  assert.doesNotMatch(await skippedRow.textContent(), /累计通知/);
  await page.getByRole('tab', { name: /供货商账户与水位/ }).click();
  assert.equal(await llmSection.locator('article.sup-card').count(), 4);

  // Navigate LLM section pager to Page 2 (shows remaining 2 of 6 LLM suppliers) and back to Page 1
  const llmPager = llmSection.locator('nav[aria-label="LLM 模型供应商分页"]');
  assert.match(await llmPager.textContent(), /第 1 \/ 2 页/);
  await llmPager.getByRole('button', { name: '下一页' }).click();
  assert.equal(await llmSection.locator('article.sup-card').count(), 2);
  assert.ok(await llmSection.locator('article.sup-card', { hasText: '智谱 AI' }).isVisible());
  await llmPager.getByRole('button', { name: '上一页' }).click();
  assert.equal(await llmSection.locator('article.sup-card').count(), 4);

  // Test progressive route & channel disclosure inside a card and compact table layout mode
  const ocrCard = page.locator('article.sup-card', { hasText: '百度飞桨 AI Studio' });
  await ocrCard.getByRole('button', { name: /展开路由与渠道/ }).click();
  assert.match(await ocrCard.textContent(), /PaddleOCR-VL-1\.8/);
  await ocrCard.getByRole('button', { name: /收起明细/ }).click();

  await page.locator('div[aria-label="展示布局切换"]').getByRole('button', { name: '列表' }).click();
  await page.locator('section[aria-label="供货商紧凑列表视图"]').waitFor({ state: 'visible' });
  await page.locator('div[aria-label="展示布局切换"]').getByRole('button', { name: '卡片' }).click();

  // Click One-Click Auto-Calibrate button:
  // - Shibo auto-calibrates to live 5,487 次 (healthy, above 1,000 warnThreshold)
  // - Baidu AI Studio auto-calibrates daily free quota (20,000 - 2,500 used today = 17,500 页, daily 00:00 reset)
  await page.getByRole('button', { name: '一键自动校准' }).click();
  await page.locator('[role="status"]', { hasText: '一键自动校准完成' }).waitFor({ state: 'visible' });
  const shiboCard = page.locator('article.sup-card', { hasText: '世舶科技' });
  assert.match(await shiboCard.textContent(), /5,487 次/);
  assert.match(await shiboCard.textContent(), /水位充足/);
  assert.match(await ocrCard.textContent(), /今日剩余免费配额/);
  assert.match(await ocrCard.textContent(), /17,500 页/);
  assert.match(await ocrCard.textContent(), /每日 00:00 重置/);

  // Verify Two-Step Official Recharge & Invoice Bookkeeping Modal on API-connected Shibo preserves live 5,487 次 without fake inflation!
  await shiboCard.getByRole('button', { name: '充值指引 / 记台账' }).click();
  const shiboDialog = page.getByRole('dialog', { name: '登记供货商充值或校准' });
  await shiboDialog.waitFor({ state: 'visible' });
  assert.match(await shiboDialog.textContent(), /第一步 · 官网实付/);
  assert.match(await shiboDialog.textContent(), /第二步 · 同步与记票/);
  await shiboDialog.locator('input[type="number"]').first().fill('200');
  await shiboDialog.getByRole('button', { name: '同步官网余量并登记财务台账' }).click();
  await page.locator('[role="status"]', { hasText: '已从官方接口同步' }).waitFor({ state: 'visible' });
  assert.match(await shiboCard.textContent(), /5,487 次/);

  // Filter to API / MCP section only, then switch back to All
  await page.locator('div[aria-label="按供应商类别切换"]').getByRole('tab', { name: /API \/ MCP 供应商/ }).click();
  assert.equal(await page.locator('section[aria-label="LLM 模型供应商分区"]').count(), 0);
  assert.equal(await page.locator('section[aria-label="API 与 MCP 供应商分区"]').count(), 1);
  await page.locator('div[aria-label="按供应商类别切换"]').getByRole('tab', { name: /全部分区视图/ }).click();

  // Verify Baidu AI Studio Config Modal: 2-column CSS grid alignment (P1/P0 thresholds & 5/2 runway days side-by-side) + live Token probe,
  // then switch to manual ledger_deduction to also verify prepaid pack deduction & replenishment workflow end-to-end
  // Keep the trend response pending until the operator can already see the fields.
  const trend = Promise.withResolvers();
  await page.route('**/api/admin/suppliers/*/snapshots?days=14', async route => {
    await trend.promise;
    await route.continue();
  }, { times: 1 });
  await ocrCard.getByRole('button', { name: '配置与趋势' }).click();
  const ocrDailyCfg = page.getByRole('dialog', { name: '供货商采集配置与趋势' });
  await ocrDailyCfg.waitFor({ state: 'visible' });
  assert.match(await ocrDailyCfg.textContent(), /每日自动重置免费配额上限/);
  assert.match(await ocrDailyCfg.textContent(), /飞桨 AI Studio Access Token/);
  const p1Box = await ocrDailyCfg.getByLabel(/P1 预警水位线/).boundingBox();
  trend.resolve();
  await ocrDailyCfg.getByRole('img', { name: '供货商剩余额度变化趋势图' }).waitFor();
  const p0Box = await ocrDailyCfg.getByLabel(/P0 紧急水位线/).boundingBox();
  assert.ok(p1Box && p0Box && Math.abs(p1Box.y - p0Box.y) <= 2, `Expected P1/P0 threshold inputs aligned side-by-side, got y=${p1Box?.y} vs ${p0Box?.y}`);
  const warnDayBox = await ocrDailyCfg.getByLabel('预警天数').boundingBox();
  const critDayBox = await ocrDailyCfg.getByLabel('紧急天数').boundingBox();
  assert.ok(warnDayBox && critDayBox && Math.abs(warnDayBox.y - critDayBox.y) <= 2, `Expected runway days inputs side-by-side, got y=${warnDayBox?.y} vs ${critDayBox?.y}`);

  await ocrDailyCfg.locator('input[name="sup_readonly_api_key"]').fill('aistudio-token-demo-123456');
  await ocrDailyCfg.getByRole('button', { name: '测试平台连通性 & 查看原始回执' }).click();
  await ocrDailyCfg.locator('pre.sup-conn-receipt', { hasText: 'tokenValidOnBaiduAiStudio' }).waitFor({ state: 'visible' });

  await ocrDailyCfg.getByLabel('高稳额度采集方式').selectOption('ledger_deduction');
  const p1AfterSwitch = await ocrDailyCfg.getByLabel(/P1 预警水位线/).boundingBox();
  const p0AfterSwitch = await ocrDailyCfg.getByLabel(/P0 紧急水位线/).boundingBox();
  assert.ok(p1AfterSwitch && p0AfterSwitch && Math.abs(p1AfterSwitch.y - p0AfterSwitch.y) <= 2, 'Expected P1/P0 threshold inputs to remain aligned after switching to ledger_deduction');
  await ocrDailyCfg.getByLabel(/P1 预警水位线/).fill('5000');
  await ocrDailyCfg.getByLabel(/P0 紧急水位线/).fill('2000');
  await ocrDailyCfg.getByRole('button', { name: '保存配置' }).click();
  await page.locator('[role="status"]', { hasText: '已保存' }).waitFor({ state: 'visible' });

  // Calibrate/Topup manual-anchor Baidu OCR via Two-Step modal (requires explicit input, zero fake auto-prefill)
  await ocrCard.getByRole('button', { name: '线下充值登记 / 校准' }).click();
  const dialog = page.getByRole('dialog', { name: '登记供货商充值或校准' });
  await dialog.waitFor({ state: 'visible' });
  assert.match(await dialog.textContent(), /第二步 · 到账回填/);
  await dialog.getByLabel('登记类型').selectOption('calibrate');
  assert.equal(await dialog.locator('input[type="number"]').first().inputValue(), '');
  await dialog.locator('input[type="number"]').first().fill('20000');
  await dialog.getByRole('button', { name: '确认已在官网到账 · 入账并重算水位' }).click();
  await page.locator('[role="status"]', { hasText: '已登记' }).waitFor({ state: 'visible' });
  assert.match(await ocrCard.textContent(), /20,000 页/);

  // Trigger sync-all so Baidu OCR burn24h (2,500 pages/day) populates and activates dynamic forecast curve!
  await page.getByRole('button', { name: '立即全量巡检' }).click();
  await page.locator('[role="status"]', { hasText: '已完成全量巡检' }).waitFor({ state: 'visible' });

  // Verify unconfigured card shows context-aware '待配密钥取数', long runway caps at '> 365 天' (never '15000 天'), and '重置为待校准' restores clean state!
  const volcCard = page.locator('article.sup-card', { hasText: '火山引擎' });
  assert.match(await volcCard.textContent(), /待配密钥取数/);
  await volcCard.getByRole('button', { name: '线下充值登记 / 校准' }).click();
  const volcDialog = page.getByRole('dialog', { name: '登记供货商充值或校准' });
  await volcDialog.waitFor({ state: 'visible' });
  await volcDialog.locator('input[type="number"]').first().fill('3000');
  await volcDialog.getByRole('button', { name: '确认已在官网到账 · 入账并重算水位' }).click();
  await page.locator('[role="status"]', { hasText: '已登记' }).waitFor({ state: 'visible' });
  assert.match(await volcCard.textContent(), /> 365 天/);
  assert.doesNotMatch(await volcCard.textContent(), /15000 天/);

  await volcCard.getByRole('button', { name: '线下充值登记 / 校准' }).click();
  await volcDialog.waitFor({ state: 'visible' });
  await volcDialog.getByRole('button', { name: '重置为待校准' }).click();
  await page.locator('[role="status"]', { hasText: '已清空' }).waitFor({ state: 'visible' });
  assert.match(await volcCard.textContent(), /待配密钥取数/);

  // Switch to Subpage 2: Replenishment Schedule (?tab=replenish), simulate 2.0x growth, test 1-click recommended replenishment guide, then jump to Forecast curve
  const subnav = page.locator('nav[aria-label="供货商管理功能分页"]');
  await subnav.getByRole('tab', { name: /补货排期与建议/ }).click();
  assert.match(page.url(), /\?tab=replenish/);
  const replenishPanel = page.locator('section[aria-label="后端货源补货时机排期与建议"]');
  await replenishPanel.waitFor({ state: 'visible' });
  await replenishPanel.getByRole('button', { name: '2.0x' }).click();
  assert.match(await replenishPanel.textContent(), /2\.0x \(\+100%\)/);

  const ocrPlanRow = replenishPanel.locator('.sup-fc-plan-row', { hasText: '百度飞桨 AI Studio' });
  await ocrPlanRow.getByRole('button', { name: '去官网补货 & 记账' }).click();
  const prefilledDialog = page.getByRole('dialog', { name: '登记供货商充值或校准' });
  await prefilledDialog.waitFor({ state: 'visible' });
  assert.match(await prefilledDialog.textContent(), /建议官网采购量：/);
  const prefilledVal = await prefilledDialog.locator('input[type="number"]').first().inputValue();
  assert.ok(Number(prefilledVal) > 50000, `Expected prefilled recommended quota > 50000, got ${prefilledVal}`);
  await prefilledDialog.getByRole('button', { name: '取消' }).click();

  // Click supplier name in Replenishment Schedule -> jumps directly to Subpage 3: Dynamic Supply-Demand Forecast (?tab=forecast) focused on native unit curve!
  await ocrPlanRow.getByRole('button', { name: '百度飞桨 AI Studio' }).click();
  assert.match(page.url(), /\?tab=forecast/);
  const forecastPanel = page.locator('section[aria-label="前端消耗与后端供应动态预测"]');
  await forecastPanel.waitFor({ state: 'visible' });
  // Zero clunky <select> dropdowns inside ?tab=forecast — replaced by 1-click Left Supplier Switcher Rail!
  assert.equal(await forecastPanel.locator('select').count(), 0);
  const switcherRail = forecastPanel.locator('nav[aria-label="供货商一键切换导航"]');
  await switcherRail.waitFor({ state: 'visible' });
  await forecastPanel.locator('svg[aria-label="近14天每日消耗趋势与7日均线图"]').waitFor({ state: 'visible' });
  await forecastPanel.locator('svg[aria-label="前后端供需历史与未来14天补货推演图"]').waitFor({ state: 'visible' });
  assert.match(await forecastPanel.textContent(), /原生单位：页/);

  // Test Y-axis zoom toggle on single supplier view, then 1-click switch via Left Rail to Overview and Shibo!
  await forecastPanel.getByRole('button', { name: '纵轴：放大看变化细节' }).click();
  await forecastPanel.getByRole('button', { name: '纵轴：从 0 看剩余比例' }).waitFor({ state: 'visible' });

  await switcherRail.getByRole('button', { name: /全平台消耗与续航总览/ }).click();
  await forecastPanel.locator('svg[aria-label="近14天每日花费柱状图"]').waitFor({ state: 'visible' });
  const runwayBox = forecastPanel.locator('div[aria-label="各家余量够用多久直观对比"]');
  await runwayBox.waitFor({ state: 'visible' });
  assert.match(await runwayBox.textContent(), /仅够 4 天/);
  assert.match(await runwayBox.textContent(), /近期 0 消耗 · 充足/);

  await switcherRail.getByRole('button', { name: /世舶科技/ }).click();
  assert.match(await forecastPanel.textContent(), /原生单位：次/);
  assert.match(await forecastPanel.textContent(), /5,487 次/);

  // Switch to Subpage 4: Topup & Procurement Ledger (?tab=ledger) and Subpage 5: Email Alerts & Settings (?tab=alerts)
  await subnav.getByRole('tab', { name: /充值与采购台账/ }).click();
  assert.match(page.url(), /\?tab=ledger/);
  await page.locator('nav[aria-label="充值与采购台账分页"]').waitFor({ state: 'visible' });

  await subnav.getByRole('tab', { name: /邮件预警与通知/ }).click();
  assert.match(page.url(), /\?tab=alerts/);
  await page.getByRole('button', { name: '编辑发信与收件配置' }).click();
  await page.getByRole('button', { name: '收起通道配置' }).click();

  // Return to Subpage 1: Supplier Accounts, verify Aliyun RAM guide & autofill email rejection, trend modal, and delete unused zero-paid supplier on Page 2
  await subnav.getByRole('tab', { name: /供货商账户与水位/ }).click();
  const aliCard = page.locator('article.sup-card', { hasText: '阿里云 · 百炼' });
  await aliCard.getByRole('button', { name: '配置与趋势' }).click();
  const aliCfgDialog = page.getByRole('dialog', { name: '供货商采集配置与趋势' });
  await aliCfgDialog.waitFor({ state: 'visible' });
  assert.match(await aliCfgDialog.textContent(), /只读财务密钥说明/);
  await aliCfgDialog.locator('input[name="sup_readonly_ak_id"]').fill('ffdeml@gmail.com');
  await aliCfgDialog.locator('input[name="sup_readonly_ak_secret"]').fill('autofilled-pwd');
  await aliCfgDialog.getByRole('button', { name: '保存并自动校准' }).click();
  assert.match(await aliCfgDialog.textContent(), /AccessKeyId 不能填写登录邮箱/);
  await aliCfgDialog.getByRole('button', { name: '关闭', exact: true }).click();

  await ocrCard.getByRole('button', { name: '配置与趋势' }).click();
  const cfgDialog = page.getByRole('dialog', { name: '供货商采集配置与趋势' });
  await cfgDialog.waitFor({ state: 'visible' });
  assert.match(await cfgDialog.textContent(), /本地核减模式（无外部连接）/);
  await cfgDialog.getByRole('button', { name: '核验本地账本匹配规则' }).click();
  await cfgDialog.locator('pre.sup-conn-receipt', { hasText: 'local_unihub_ledger_only' }).waitFor({ state: 'visible' });
  await cfgDialog.locator('svg[aria-label="供货商剩余额度变化趋势图"]').waitFor({ state: 'visible' });
  await cfgDialog.getByRole('button', { name: '关闭', exact: true }).click();

  await shiboCard.getByRole('button', { name: '配置与趋势' }).click();
  const shiboCfgDialog = page.getByRole('dialog', { name: '供货商采集配置与趋势' });
  await shiboCfgDialog.waitFor({ state: 'visible' });
  assert.match(await shiboCfgDialog.textContent(), /平台连接链路/);
  await shiboCfgDialog.getByRole('button', { name: '测试平台连通性 & 查看原始回执' }).click();
  await shiboCfgDialog.locator('pre.sup-conn-receipt', { hasText: '实测直连供货商接口成功' }).waitFor({ state: 'visible' });
  assert.match(await shiboCfgDialog.textContent(), /5487/);
  await shiboCfgDialog.getByRole('button', { name: '关闭', exact: true }).click();

  await llmPager.getByRole('button', { name: '下一页' }).click();
  const zhipuCard = page.locator('article.sup-card', { hasText: '智谱 AI' });
  await zhipuCard.getByRole('button', { name: '配置与趋势' }).click();
  const delDialog = page.getByRole('dialog', { name: '供货商采集配置与趋势' });
  await delDialog.waitFor({ state: 'visible' });
  await delDialog.getByRole('button', { name: '删除供货商' }).click();
  await delDialog.getByRole('button', { name: '确认删除该账户' }).click();
  await page.locator('[role="status"]', { hasText: '已删除未产生实付财务记录的供货商' }).waitFor({ state: 'visible' });
  assert.equal(await page.locator('article.sup-card', { hasText: '智谱 AI' }).count(), 0);

  const violations = await page.evaluate(() => window.__cspViolations);
  assert.deepEqual(violations, [], `CSP violations detected: ${violations.join(', ')}`);
  assert.deepEqual(pageErrors, [], `Browser errors detected: ${pageErrors.join('; ')}`);
});
