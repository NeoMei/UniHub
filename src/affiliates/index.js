import { BillingError, sendBillingError } from '../billing/errors.js';
import { isUuid } from '../database.js';
import {
  batchUpdateAdminAffiliatePartnerRate,
  createPartnerWithdrawal,
  deletePartnerQrAvatar,
  findActivePartnerByCode,
  listAdminAffiliateCommissions,
  listAdminAffiliatePartners,
  listAdminAffiliateWithdrawals,
  listPartnerCommissions,
  listPartnerReferralsAndProducts,
  listPartnerWithdrawals,
  markAffiliateWithdrawalPaid,
  readAdminAffiliateSummary,
  readPartnerOverview,
  REFERRAL_COOKIE_MAX_AGE_SECONDS,
  REFERRAL_COOKIE_NAME,
  rejectAffiliateWithdrawal,
  savePartnerPayoutMethod,
  savePartnerQrAvatar,
  sealReferralCookie,
  unsealReferralCookie,
  updateAdminAffiliatePartner,
} from './ledger.js';

export function buildReferralSetCookie(sessionKey, referralCode, secure = false) {
  const sealed = sealReferralCookie(sessionKey, referralCode);
  if (!sealed) return '';
  return `${REFERRAL_COOKIE_NAME}=${sealed}; Path=/; Max-Age=${REFERRAL_COOKIE_MAX_AGE_SECONDS}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

export function buildClearReferralCookie(secure = false) {
  return `${REFERRAL_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

export function readReferralCookie(request, sessionKey) {
  const header = request?.headers?.cookie;
  if (typeof header !== 'string' || !header) return '';
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const name = trimmed.slice(0, eq).trim();
    if (name !== REFERRAL_COOKIE_NAME) continue;
    const rawVal = trimmed.slice(eq + 1).trim();
    return unsealReferralCookie(sessionKey, rawVal);
  }
  return '';
}

export function partnerReturnTo(value) {
  return value === '/console/partner' || value === '/partner' ? value : null;
}

export function registerAffiliateRoutes(app, pool, auth, write, isPlatformOperator, {
  origin,
  sessionKey,
  region,
  currency,
  deviceAuth = null,
}) {
  const secureCookie = origin?.protocol === 'https:';
  const qrUploadWrite = { ...write, bodyLimit: 4 * 1024 * 1024 };

  async function handleSavePayoutMethod(userId, body, { includeProfileAvatar = false } = {}) {
    await savePartnerPayoutMethod(pool, {
      userId,
      region,
      currency,
      channel: body.channel,
      recipientName: body.recipientName,
      accountIdentifier: body.accountIdentifier,
      qrImage: body.qrImage ?? null,
      setAsDefault: body.setAsDefault !== false,
    });
    return buildPartnerOverview(userId, { includeProfileAvatar });
  }

  async function handleSetDefaultChannel(userId, channel, { includeProfileAvatar = false } = {}) {
    if (!['wechat', 'alipay'].includes(channel)) {
      throw new BillingError('invalid_payout_channel', 400);
    }
    const { rows: [partner] } = await pool.query(
      'SELECT id FROM affiliate_partners WHERE user_id = $1',
      [userId],
    );
    if (!partner) throw new BillingError('partner_not_found', 404);
    const { rowCount: methodExists } = await pool.query(
      'SELECT 1 FROM affiliate_payout_methods WHERE partner_id = $1 AND channel = $2',
      [partner.id, channel],
    );
    if (!methodExists) throw new BillingError('payout_method_not_configured', 409);
    await pool.query(
      'UPDATE affiliate_partners SET default_payout_channel = $2, updated_at = statement_timestamp() WHERE id = $1',
      [partner.id, channel],
    );
    return buildPartnerOverview(userId, { includeProfileAvatar });
  }

  async function handleSaveQrAvatar(userId, body, { includeProfileAvatar = false } = {}) {
    await savePartnerQrAvatar(pool, {
      userId,
      avatarImage: body.avatarImage ?? null,
      useProfileAvatar: body.useProfileAvatar === true,
    });
    return buildPartnerOverview(userId, { includeProfileAvatar });
  }

  async function handleDeleteQrAvatar(userId, { includeProfileAvatar = false } = {}) {
    await deletePartnerQrAvatar(pool, { userId });
    return buildPartnerOverview(userId, { includeProfileAvatar });
  }

  async function buildPartnerOverview(userId, { includeProfileAvatar = false } = {}) {
    const overview = await readPartnerOverview(pool, {
      userId,
      origin,
      region,
      currency,
    });
    if (!includeProfileAvatar) return overview;
    let profileAvatarAvailable = false;
    try {
      const { rows: [avatarRow] } = await pool.query(
        'SELECT (avatar_bytes IS NOT NULL) AS has_avatar FROM users WHERE id = $1',
        [userId],
      );
      profileAvatarAvailable = Boolean(avatarRow?.has_avatar);
    } catch {
      profileAvatarAvailable = false;
    }
    return { ...overview, profileAvatarAvailable };
  }

  async function sendPayoutQr(userId, channel, reply) {
    if (!['wechat', 'alipay'].includes(channel)) {
      return reply.code(400).send({ error: 'invalid_payout_channel' });
    }
    const { rows: [row] } = await pool.query(
      `SELECT m.qr_image_bytes AS bytes, m.qr_content_type AS type
       FROM affiliate_payout_methods m
       JOIN affiliate_partners p ON p.id = m.partner_id
       WHERE p.user_id = $1 AND m.channel = $2`,
      [userId, channel],
    );
    if (!row?.bytes || !['image/png', 'image/jpeg'].includes(row.type)) {
      return reply.code(404).send({ error: 'qr_not_found' });
    }
    return reply
      .type(row.type)
      .header('content-disposition', 'inline')
      .header('cache-control', 'private, no-store')
      .send(row.bytes);
  }

  // Public short referral link: sets 30-day signed HttpOnly cookie & redirects to /register (with optional target product)
  app.get('/r/:code', async (request, reply) => {
    const partner = await findActivePartnerByCode(pool, request.params?.code);
    const requestedAppId = typeof request.query?.app === 'string' && isUuid(request.query.app)
      ? request.query.app.toLowerCase()
      : '';
    if (!partner) {
      return reply.redirect('/register', 303);
    }
    const cookieHeader = buildReferralSetCookie(sessionKey, partner.referral_code, secureCookie);
    if (cookieHeader) {
      reply.header('set-cookie', cookieHeader);
    }
    const params = new URLSearchParams({ ref: partner.referral_code });
    if (requestedAppId) {
      const { rowCount } = await pool.query('SELECT 1 FROM apps WHERE id = $1 AND enabled', [requestedAppId]);
      if (rowCount > 0) params.set('product', requestedAppId);
    }
    return reply.redirect(`/register?${params}`, 303);
  });

  // Partner dashboard endpoints
  app.get('/api/partner/overview', auth, async (request, reply) => {
    try {
      return await readPartnerOverview(pool, {
        userId: request.auth.userId,
        origin,
        region,
        currency,
      });
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.post('/api/partner/payout-methods', qrUploadWrite, async (request, reply) => {
    try {
      const body = request.body ?? {};
      await savePartnerPayoutMethod(pool, {
        userId: request.auth.userId,
        region,
        currency,
        channel: body.channel,
        recipientName: body.recipientName,
        accountIdentifier: body.accountIdentifier,
        qrImage: body.qrImage ?? null,
        setAsDefault: body.setAsDefault !== false,
      });
      return await readPartnerOverview(pool, {
        userId: request.auth.userId,
        origin,
        region,
        currency,
      });
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.put('/api/partner/default-channel', write, async (request, reply) => {
    try {
      const channel = request.body?.channel;
      if (!['wechat', 'alipay'].includes(channel)) {
        throw new BillingError('invalid_payout_channel', 400);
      }
      const { rows: [partner] } = await pool.query(
        'SELECT id FROM affiliate_partners WHERE user_id = $1',
        [request.auth.userId],
      );
      if (!partner) throw new BillingError('partner_not_found', 404);
      const { rowCount: methodExists } = await pool.query(
        'SELECT 1 FROM affiliate_payout_methods WHERE partner_id = $1 AND channel = $2',
        [partner.id, channel],
      );
      if (!methodExists) throw new BillingError('payout_method_not_configured', 409);
      await pool.query(
        'UPDATE affiliate_partners SET default_payout_channel = $2, updated_at = statement_timestamp() WHERE id = $1',
        [partner.id, channel],
      );
      return await readPartnerOverview(pool, {
        userId: request.auth.userId,
        origin,
        region,
        currency,
      });
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.put('/api/partner/qr-avatar', qrUploadWrite, async (request, reply) => {
    try {
      const body = request.body ?? {};
      await savePartnerQrAvatar(pool, {
        userId: request.auth.userId,
        avatarImage: body.avatarImage ?? null,
        useProfileAvatar: body.useProfileAvatar === true,
      });
      return await readPartnerOverview(pool, {
        userId: request.auth.userId,
        origin,
        region,
        currency,
      });
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.delete('/api/partner/qr-avatar', write, async (request, reply) => {
    try {
      await deletePartnerQrAvatar(pool, { userId: request.auth.userId });
      return await readPartnerOverview(pool, {
        userId: request.auth.userId,
        origin,
        region,
        currency,
      });
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.get('/api/partner/payout-methods/:channel/qr', auth, async (request, reply) => {
    const channel = request.params?.channel;
    if (!['wechat', 'alipay'].includes(channel)) {
      return reply.code(400).send({ error: 'invalid_payout_channel' });
    }
    const { rows: [row] } = await pool.query(
      `SELECT m.qr_image_bytes AS bytes, m.qr_content_type AS type
       FROM affiliate_payout_methods m
       JOIN affiliate_partners p ON p.id = m.partner_id
       WHERE p.user_id = $1 AND m.channel = $2`,
      [request.auth.userId, channel],
    );
    if (!row?.bytes || !['image/png', 'image/jpeg'].includes(row.type)) {
      return reply.code(404).send({ error: 'qr_not_found' });
    }
    return reply
      .type(row.type)
      .header('content-disposition', 'inline')
      .header('cache-control', 'private, no-store')
      .send(row.bytes);
  });

  app.get('/api/partner/referrals', auth, async (request, reply) => {
    try {
      return await listPartnerReferralsAndProducts(pool, request.auth.userId, {
        limit: request.query?.limit,
      });
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.get('/api/partner/commissions', auth, async (request, reply) => {
    try {
      const commissions = await listPartnerCommissions(pool, request.auth.userId, {
        limit: request.query?.limit,
      });
      return { commissions };
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.get('/api/partner/withdrawals', auth, async (request, reply) => {
    try {
      const withdrawals = await listPartnerWithdrawals(pool, request.auth.userId, {
        limit: request.query?.limit,
      });
      return { withdrawals };
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.post('/api/partner/withdrawals', write, async (request, reply) => {
    try {
      const body = request.body ?? {};
      const withdrawal = await createPartnerWithdrawal(pool, {
        userId: request.auth.userId,
        channel: body.channel,
        amountMinor: body.amountMinor,
      });
      return reply.code(201).send({ withdrawal });
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  // Native device / embedded app partner endpoints (Bearer device grant)
  if (deviceAuth) {
    const deviceQrUpload = { ...deviceAuth, bodyLimit: 4 * 1024 * 1024 };

    app.get('/api/device/partner/overview', deviceAuth, async (request, reply) => {
      try {
        return await buildPartnerOverview(request.deviceGrant.userId, { includeProfileAvatar: true });
      } catch (error) {
        return sendBillingError(reply, error);
      }
    });

    app.post('/api/device/partner/payout-methods', deviceQrUpload, async (request, reply) => {
      try {
        return await handleSavePayoutMethod(request.deviceGrant.userId, request.body ?? {}, {
          includeProfileAvatar: true,
        });
      } catch (error) {
        return sendBillingError(reply, error);
      }
    });

    app.put('/api/device/partner/default-channel', deviceAuth, async (request, reply) => {
      try {
        return await handleSetDefaultChannel(request.deviceGrant.userId, request.body?.channel, {
          includeProfileAvatar: true,
        });
      } catch (error) {
        return sendBillingError(reply, error);
      }
    });

    app.put('/api/device/partner/qr-avatar', deviceQrUpload, async (request, reply) => {
      try {
        return await handleSaveQrAvatar(request.deviceGrant.userId, request.body ?? {}, {
          includeProfileAvatar: true,
        });
      } catch (error) {
        return sendBillingError(reply, error);
      }
    });

    app.delete('/api/device/partner/qr-avatar', deviceAuth, async (request, reply) => {
      try {
        return await handleDeleteQrAvatar(request.deviceGrant.userId, { includeProfileAvatar: true });
      } catch (error) {
        return sendBillingError(reply, error);
      }
    });

    app.get('/api/device/partner/payout-methods/:channel/qr', deviceAuth, async (request, reply) => (
      sendPayoutQr(request.deviceGrant.userId, request.params?.channel, reply)
    ));

    app.get('/api/device/partner/referrals', deviceAuth, async (request, reply) => {
      try {
        return await listPartnerReferralsAndProducts(pool, request.deviceGrant.userId, {
          limit: request.query?.limit,
        });
      } catch (error) {
        return sendBillingError(reply, error);
      }
    });

    app.get('/api/device/partner/commissions', deviceAuth, async (request, reply) => {
      try {
        const commissions = await listPartnerCommissions(pool, request.deviceGrant.userId, {
          limit: request.query?.limit,
        });
        return { commissions };
      } catch (error) {
        return sendBillingError(reply, error);
      }
    });

    app.get('/api/device/partner/withdrawals', deviceAuth, async (request, reply) => {
      try {
        const withdrawals = await listPartnerWithdrawals(pool, request.deviceGrant.userId, {
          limit: request.query?.limit,
        });
        return { withdrawals };
      } catch (error) {
        return sendBillingError(reply, error);
      }
    });

    app.post('/api/device/partner/withdrawals', deviceAuth, async (request, reply) => {
      try {
        const body = request.body ?? {};
        const withdrawal = await createPartnerWithdrawal(pool, {
          userId: request.deviceGrant.userId,
          channel: body.channel,
          amountMinor: body.amountMinor,
        });
        return reply.code(201).send({ withdrawal });
      } catch (error) {
        return sendBillingError(reply, error);
      }
    });
  }

  // Platform operator admin endpoints
  app.get('/api/admin/affiliates/summary', auth, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    try {
      return await readAdminAffiliateSummary(pool, { region, currency });
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.get('/api/admin/affiliates/withdrawals', auth, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    try {
      const withdrawals = await listAdminAffiliateWithdrawals(pool, {
        status: request.query?.status,
        limit: request.query?.limit,
      });
      return { withdrawals };
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.get('/api/admin/affiliates/withdrawals/:withdrawalId/qr', auth, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    const { withdrawalId } = request.params;
    if (!isUuid(withdrawalId)) return reply.code(400).send({ error: 'invalid_withdrawal' });
    const { rows: [row] } = await pool.query(
      `SELECT snapshot_qr_image_bytes AS bytes, snapshot_qr_content_type AS type
       FROM affiliate_withdrawals
       WHERE id = $1`,
      [withdrawalId],
    );
    if (!row?.bytes || !['image/png', 'image/jpeg'].includes(row.type)) {
      return reply.code(404).send({ error: 'qr_not_found' });
    }
    return reply
      .type(row.type)
      .header('content-disposition', 'inline')
      .header('cache-control', 'private, no-store')
      .send(row.bytes);
  });

  app.post('/api/admin/affiliates/withdrawals/:withdrawalId/mark-paid', write, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    try {
      const body = request.body ?? {};
      const withdrawal = await markAffiliateWithdrawalPaid(pool, {
        withdrawalId: request.params.withdrawalId,
        operatorUserId: request.auth.userId,
        payoutReference: body.payoutReference,
        adminNote: body.adminNote,
      });
      return { withdrawal };
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.post('/api/admin/affiliates/withdrawals/:withdrawalId/reject', write, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    try {
      const body = request.body ?? {};
      const withdrawal = await rejectAffiliateWithdrawal(pool, {
        withdrawalId: request.params.withdrawalId,
        operatorUserId: request.auth.userId,
        adminNote: body.adminNote,
      });
      return { withdrawal };
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.get('/api/admin/affiliates/partners', auth, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    try {
      const partners = await listAdminAffiliatePartners(pool, { limit: request.query?.limit });
      return { partners };
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.patch('/api/admin/affiliates/partners/:partnerId', write, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    try {
      const partner = await updateAdminAffiliatePartner(pool, {
        partnerId: request.params.partnerId,
        status: request.body?.status,
        commissionRateBps: request.body?.commissionRateBps,
      });
      return { partner };
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.post('/api/admin/affiliates/partners/batch-rate', write, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    try {
      return await batchUpdateAdminAffiliatePartnerRate(pool, {
        region,
        currency,
        commissionRateBps: request.body?.commissionRateBps,
      });
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });

  app.get('/api/admin/affiliates/commissions', auth, async (request, reply) => {
    if (!isPlatformOperator(request.auth)) return reply.code(403).send({ error: 'operator_required' });
    try {
      const commissions = await listAdminAffiliateCommissions(pool, {
        status: request.query?.status,
        limit: request.query?.limit,
      });
      return { commissions };
    } catch (error) {
      return sendBillingError(reply, error);
    }
  });
}
