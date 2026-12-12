import { sendBillingError } from '../billing/errors.js';
import { isUuid } from '../database.js';
import {
  ackSupplierAlertEvent,
  autoCalibrateSuppliers,
  createSupplierAccount,
  deleteSupplierAccount,
  getSupplierAlertSettings,
  listSupplierSnapshots,
  readSupplierAlertEventsPage,
  readSuppliersDashboard,
  readSupplierTopupsPage,
  readSupplyDemandForecast,
  recordSupplierTopup,
  resetSupplierBalance,
  runSupplierMonitoringCycle,
  sendTestSupplierAlertEmail,
  testSupplierConnection,
  updateSupplierAccount,
  updateSupplierAlertSettings,
  updateSupplierTopupInvoice,
} from './service.js';

export function registerAdminSupplierRoutes(app, pool, auth, write, isPlatformOperator, config) {
  const {
    region,
    currency,
    origin,
    sessionKey,
    routerAdminConfig = {},
    apiRouterAdminConfig = {},
    fxRates = null,
    supplierMailConfig = {},
    allowLoopbackProbes = false,
    sendMailTransport = null,
    supplierFetchImpl = fetch,
  } = config;

  app.get('/api/admin/suppliers', auth, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    reply.header('cache-control', 'no-store');
    try {
      return await readSuppliersDashboard(pool, {
        region,
        currency,
        routerAdminConfig,
        apiRouterAdminConfig,
      });
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.get('/api/admin/suppliers/supply-demand', auth, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    reply.header('cache-control', 'no-store');
    try {
      return await readSupplyDemandForecast(pool, {
        region,
        currency,
        days: request.query?.days,
        fxRates,
        routerAdminConfig,
        apiRouterAdminConfig,
      });
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  const jsonWrite = { ...write, bodyLimit: 32_768 };

  app.post('/api/admin/suppliers', jsonWrite, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    try {
      let supplier = await createSupplierAccount(pool, {
        sessionKey,
        input: request.body ?? {},
      });
      let calibrationReport = null;
      if (request.body?.autoCalibrate === true && request.body?.clearCredentials !== true) {
        const calRes = await autoCalibrateSuppliers(pool, {
          region,
          currency,
          sessionKey,
          origin,
          routerAdminConfig,
          apiRouterAdminConfig,
          fxRates,
          envMailConfig: supplierMailConfig,
          supplierId: supplier.id,
          operatorUserId: request.auth.userId,
          operatorSubject: request.auth.subject,
          allowLoopbackProbes,
          sendMailTransport,
          fetchImpl: supplierFetchImpl,
        });
        supplier = calRes.suppliers[0] ?? supplier;
        calibrationReport = calRes.calibrationReport;
      }
      return reply.code(201).send({ supplier, ...(calibrationReport ? { calibrationReport } : {}) });
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.patch('/api/admin/suppliers/:supplierId', jsonWrite, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    try {
      let supplier = await updateSupplierAccount(pool, {
        supplierId: request.params.supplierId,
        sessionKey,
        input: request.body ?? {},
      });
      let calibrationReport = null;
      if (request.body?.autoCalibrate === true && request.body?.clearCredentials !== true) {
        const calRes = await autoCalibrateSuppliers(pool, {
          region,
          currency,
          sessionKey,
          origin,
          routerAdminConfig,
          apiRouterAdminConfig,
          fxRates,
          envMailConfig: supplierMailConfig,
          supplierId: supplier.id,
          operatorUserId: request.auth.userId,
          operatorSubject: request.auth.subject,
          allowLoopbackProbes,
          sendMailTransport,
          fetchImpl: supplierFetchImpl,
        });
        supplier = calRes.suppliers[0] ?? supplier;
        calibrationReport = calRes.calibrationReport;
      }
      return { supplier, ...(calibrationReport ? { calibrationReport } : {}) };
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.delete('/api/admin/suppliers/:supplierId', write, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    try {
      return await deleteSupplierAccount(pool, {
        supplierId: request.params.supplierId,
      });
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.post('/api/admin/suppliers/:supplierId/reset-balance', write, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    try {
      const supplier = await resetSupplierBalance(pool, {
        supplierId: request.params.supplierId,
        purgeZeroPaidCalibrations: request.body?.purgeZeroPaidCalibrations !== false,
        routerAdminConfig,
        apiRouterAdminConfig,
      });
      return { supplier };
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.post('/api/admin/suppliers/:supplierId/test-connection', jsonWrite, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    try {
      return await testSupplierConnection(pool, {
        supplierId: request.params.supplierId,
        sessionKey,
        input: request.body ?? {},
        routerAdminConfig,
        apiRouterAdminConfig,
        operatorSubject: request.auth.subject,
        allowLoopbackProbes,
        fetchImpl: supplierFetchImpl,
      });
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.post('/api/admin/suppliers/auto-calibrate', write, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    try {
      return await autoCalibrateSuppliers(pool, {
        region,
        currency,
        sessionKey,
        origin,
        routerAdminConfig,
        apiRouterAdminConfig,
        fxRates,
        envMailConfig: supplierMailConfig,
        operatorUserId: request.auth.userId,
        operatorSubject: request.auth.subject,
        allowLoopbackProbes,
        sendMailTransport,
        fetchImpl: supplierFetchImpl,
      });
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.post('/api/admin/suppliers/:supplierId/auto-calibrate', write, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    const { supplierId } = request.params;
    if (!isUuid(supplierId)) return reply.code(400).send({ error: 'invalid_supplier_id' });
    try {
      const res = await autoCalibrateSuppliers(pool, {
        region,
        currency,
        sessionKey,
        origin,
        routerAdminConfig,
        apiRouterAdminConfig,
        fxRates,
        envMailConfig: supplierMailConfig,
        supplierId,
        operatorUserId: request.auth.userId,
        operatorSubject: request.auth.subject,
        allowLoopbackProbes,
        sendMailTransport,
        fetchImpl: supplierFetchImpl,
      });
      return {
        supplier: res.suppliers[0] ?? null,
        checkedAt: res.checkedAt,
        calibrationReport: res.calibrationReport,
      };
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.post('/api/admin/suppliers/sync-all', write, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    try {
      return await runSupplierMonitoringCycle(pool, {
        region,
        currency,
        sessionKey,
        origin,
        routerAdminConfig,
        apiRouterAdminConfig,
        fxRates,
        envMailConfig: supplierMailConfig,
        refreshGatewayBalances: request.body?.refreshGatewayBalances !== false,
        operatorUserId: request.auth.userId,
        operatorSubject: request.auth.subject,
        allowLoopbackProbes,
        sendMailTransport,
        fetchImpl: supplierFetchImpl,
      });
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.post('/api/admin/suppliers/:supplierId/sync', write, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    const { supplierId } = request.params;
    if (!isUuid(supplierId)) return reply.code(400).send({ error: 'invalid_supplier_id' });
    try {
      const res = await runSupplierMonitoringCycle(pool, {
        region,
        currency,
        sessionKey,
        origin,
        routerAdminConfig,
        apiRouterAdminConfig,
        fxRates,
        envMailConfig: supplierMailConfig,
        supplierId,
        refreshGatewayBalances: true,
        operatorUserId: request.auth.userId,
        operatorSubject: request.auth.subject,
        allowLoopbackProbes,
        sendMailTransport,
        fetchImpl: supplierFetchImpl,
      });
      return { supplier: res.suppliers[0] ?? null, checkedAt: res.checkedAt };
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.get('/api/admin/suppliers/:supplierId/snapshots', auth, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    try {
      const snapshots = await listSupplierSnapshots(pool, request.params.supplierId, {
        days: request.query?.days,
      });
      return { snapshots };
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.get('/api/admin/suppliers/topups', auth, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    reply.header('cache-control', 'no-store');
    try {
      return await readSupplierTopupsPage(pool, {
        category: request.query?.category,
        supplierId: request.query?.supplierId,
        invoiceStatus: request.query?.invoiceStatus,
        actionType: request.query?.actionType,
        page: request.query?.page,
        pageSize: request.query?.pageSize,
        limit: request.query?.limit,
      });
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.post('/api/admin/suppliers/:supplierId/topups', jsonWrite, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    try {
      const body = request.body ?? {};
      let liveDeltaQuota = 0;
      let calibrationReport = null;
      if (body.syncLiveBalance === true) {
        const calRes = await autoCalibrateSuppliers(pool, {
          region,
          currency,
          sessionKey,
          origin,
          routerAdminConfig,
          apiRouterAdminConfig,
          fxRates,
          envMailConfig: supplierMailConfig,
          supplierId: request.params.supplierId,
          skipAutoLedgerRecord: true,
          operatorUserId: request.auth.userId,
          operatorSubject: request.auth.subject,
          allowLoopbackProbes,
          sendMailTransport,
          fetchImpl: supplierFetchImpl,
        });
        calibrationReport = calRes.calibrationReport;
        liveDeltaQuota = Number(calibrationReport?.calibrated?.[0]?.delta ?? 0);
      }

      const result = await recordSupplierTopup(pool, {
        supplierId: request.params.supplierId,
        operatorUserId: request.auth.userId,
        currency,
        sessionKey,
        origin,
        routerAdminConfig,
        apiRouterAdminConfig,
        envMailConfig: supplierMailConfig,
        sendMailTransport,
        fetchImpl: supplierFetchImpl,
        input: body.syncLiveBalance === true
          ? { ...body, preserveLiveBalance: body.preserveLiveBalance !== false }
          : body,
        liveDeltaQuota,
      });
      return reply.code(201).send({
        ...result,
        ...(calibrationReport ? { calibrationReport } : {}),
      });
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.patch('/api/admin/suppliers/topups/:topupId', write, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    try {
      const topup = await updateSupplierTopupInvoice(pool, {
        topupId: request.params.topupId,
        invoiceStatus: request.body?.invoiceStatus,
        externalRef: request.body?.externalRef,
      });
      return { topup };
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.get('/api/admin/suppliers/alert-settings', auth, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    try {
      const alertSettings = await getSupplierAlertSettings(pool);
      return { alertSettings };
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.put('/api/admin/suppliers/alert-settings', jsonWrite, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    try {
      const alertSettings = await updateSupplierAlertSettings(pool, {
        sessionKey,
        operatorUserId: request.auth.userId,
        input: request.body ?? {},
      });
      return { alertSettings };
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.post('/api/admin/suppliers/alert-settings/test', write, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    try {
      return await sendTestSupplierAlertEmail(pool, {
        sessionKey,
        origin,
        envMailConfig: supplierMailConfig,
        sendMailTransport,
        fetchImpl: supplierFetchImpl,
      });
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.get('/api/admin/suppliers/alerts', auth, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    reply.header('cache-control', 'no-store');
    try {
      return await readSupplierAlertEventsPage(pool, {
        category: request.query?.category,
        supplierId: request.query?.supplierId,
        level: request.query?.level,
        status: request.query?.status,
        page: request.query?.page,
        pageSize: request.query?.pageSize,
        limit: request.query?.limit,
      });
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.post('/api/admin/suppliers/alerts/:eventId/ack', write, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    try {
      const event = await ackSupplierAlertEvent(pool, {
        eventId: request.params.eventId,
        operatorUserId: request.auth.userId,
      });
      return { event };
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });
}
