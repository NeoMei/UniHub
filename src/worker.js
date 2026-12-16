import './integrations/lago.js';
import { deliverMonitoring } from './integrations/app-monitoring.js';
import { settleMaturedAffiliateCommissions } from './affiliates/ledger.js';
import { readLagoEnabled } from './integrations/runtime-controls.js';
import { expireCreditBatches } from './billing/credits.js';
import { processPendingOutbox } from './billing/orders.js';
import { processRenewalCycle } from './billing/subscriptions.js';
import { processRefundRequests } from './billing/refund-processing.js';
import { reconcileExpiredHolds } from './gateway/billing-v1.js';
import { runSupplierMonitoringCycle } from './suppliers/service.js';

export function startBackgroundWorkers(pool, {
  region,
  currency,
  origin = '',
  sessionKey = null,
  routerAdminConfig = {},
  apiRouterAdminConfig = {},
  fxRates = null,
  supplierMailConfig = {},
  lagoConfig = {},
  paymentConfig = {},
  workerConfig = {},
  appMonitoring = null,
  logger = console,
}) {
  const inFlight = new Set();
  const timers = [];

  async function runGuarded(name, fn) {
    if (inFlight.has(name)) return;
    inFlight.add(name);
    try {
      await fn();
    } catch (error) {
      logger?.error?.(`UniHub worker [${name}] error:`, error?.message ?? error);
    } finally {
      inFlight.delete(name);
    }
  }

  function schedule(name, intervalMs, fn) {
    const timer = setInterval(() => { void runGuarded(name, fn); }, intervalMs);
    timer.unref?.();
    timers.push(timer);
  }

  const jobs = {
    outbox: () => processPendingOutbox(pool, { limit: 25, lagoConfig }),
    refunds: () => processRefundRequests(pool, { limit: 25, paymentConfig }),
    holdReconcile: () => reconcileExpiredHolds(pool),
    creditExpire: () => expireCreditBatches(pool),
    renewals: async () => processRenewalCycle(pool, {
      region,
      currency,
      lagoEnabled: await readLagoEnabled(pool, lagoConfig),
    }),
    affiliateSettlements: () => settleMaturedAffiliateCommissions(pool, { limit: 50 }),
    supplierMonitor: async () => {
      if (!sessionKey) return;
      await runSupplierMonitoringCycle(pool, {
        region,
        currency,
        sessionKey,
        origin,
        routerAdminConfig,
        apiRouterAdminConfig,
        fxRates,
        envMailConfig: supplierMailConfig,
      });
    },
  };

  if (workerConfig.enabled !== false) {
    if (appMonitoring) schedule('monitoring', 10_000, () => deliverMonitoring(pool, appMonitoring));
    schedule('outbox', workerConfig.outboxIntervalMs ?? 5000, jobs.outbox);
    schedule('refunds', workerConfig.refundIntervalMs ?? 5000, jobs.refunds);
    schedule('holdReconcile', workerConfig.holdReconcileIntervalMs ?? 30_000, jobs.holdReconcile);
    schedule('creditExpire', workerConfig.creditExpireIntervalMs ?? 60_000, jobs.creditExpire);
    schedule('renewals', workerConfig.renewalIntervalMs ?? 60_000, jobs.renewals);
    schedule('affiliateSettlements', workerConfig.affiliateSettleIntervalMs ?? 60_000, jobs.affiliateSettlements);
    schedule('supplierMonitor', workerConfig.supplierMonitorIntervalMs ?? 900_000, jobs.supplierMonitor);
  }

  return {
    async runOnce() {
      await runGuarded('outbox', jobs.outbox);
      await runGuarded('refunds', jobs.refunds);
      await runGuarded('holdReconcile', jobs.holdReconcile);
      await runGuarded('creditExpire', jobs.creditExpire);
      await runGuarded('renewals', jobs.renewals);
      await runGuarded('affiliateSettlements', jobs.affiliateSettlements);
      await runGuarded('supplierMonitor', jobs.supplierMonitor);
    },
    stop() {
      for (const timer of timers) clearInterval(timer);
      timers.length = 0;
    },
  };
}
