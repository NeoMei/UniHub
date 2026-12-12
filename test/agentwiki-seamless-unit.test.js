import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import test from 'node:test';
import fastify from 'fastify';
import { CookieJar } from 'tough-cookie';
import { validateDraftInput, validateRoutePricingPublishInput } from '../src/commerce/validation.js';
import { ExperienceError } from '../src/logto-experience.js';
import { registerDeviceCommerce } from '../src/device-commerce.js';
import { registerNativeDeviceAuth } from '../src/native-device-auth.js';
import {
  AGENTWIKI_APP_ID,
  AGENTWIKI_TIER_ENTITLEMENTS,
  buildAgentWikiCards,
  buildAgentWikiRoutes,
  seedAgentWiki,
} from '../src/seed/agentwiki.js';

const superwagieId = '909e1319-20f9-492c-a659-5d3d24bdcf9a';

test('AgentWiki declarative seed cards and routes pass commerce validation and margin guards in CN and US', () => {
  for (const [isUs, creditsPerCurrency] of [[false, 200], [true, 1500]]) {
    const { personalCards, enterpriseCards } = buildAgentWikiCards(isUs);
    assert.equal(personalCards.length, 7);
    assert.equal(enterpriseCards.length, 3);

    const byTier = new Map([...personalCards, ...enterpriseCards].map((c) => [c.tierId, c]));
    assert.ok(byTier.get('plus_monthly').tierRank < byTier.get('plus_yearly').tierRank);
    assert.ok(byTier.get('plus_yearly').tierRank < byTier.get('pro_monthly').tierRank);
    assert.ok(byTier.get('pro_monthly').tierRank < byTier.get('pro_yearly').tierRank);

    for (const [accountKind, cards] of [['personal', personalCards], ['enterprise', enterpriseCards]]) {
      for (const card of cards) {
        const parsed = validateDraftInput({ accountKind, ...card });
        assert.ok(parsed, `${accountKind} card ${card.tierId} (isUs=${isUs}) must be valid`);

        // Full-cost >= +200% net profit guard: after 10% affiliate commission + 0.6% payment fee,
        // net revenue must be >= 3.0x (100% upstream AI burn + ECS/DB/storage/CDN egress infra).
        const infraMinorByTier = isUs
          ? { plus: 55, pro: 120, ent: 200, pack_1000: 3, pack_5000: 12, pack_20000: 45, ent_pack_30000: 65 }
          : { plus: 360, pro: 800, ent: 1350, pack_1000: 20, pack_5000: 80, pack_20000: 300, ent_pack_30000: 450 };

        if (card.productType === 'membership') {
          assert.ok(parsed.rule.entitlementKeys.length >= 9, `${card.tierId} must carry space/page/storage/bandwidth entitlements`);
          const months = parsed.rule.billingCycle === 'yearly' ? 12 : 1;
          const totalCredits = (parsed.rule.baseCredits + parsed.rule.bonusCredits) * months;
          const lowestPriceMinor = parsed.rule.recurringPriceMinor ?? parsed.rule.priceMinor;
          const maxUpstreamMinor = (totalCredits * 100) / creditsPerCurrency;
          const tierPrefix = card.tierId.startsWith('plus') ? 'plus' : card.tierId.startsWith('pro') ? 'pro' : 'ent';
          const fullCostMinor = maxUpstreamMinor + infraMinorByTier[tierPrefix] * months;
          const netAfterAffiliateAndFee = lowestPriceMinor * (1 - 0.10 - 0.006);
          const netCostProfitRatio = (netAfterAffiliateAndFee - fullCostMinor) / fullCostMinor;
          assert.ok(
            netCostProfitRatio >= 2.0,
            `${card.tierId} (isUs=${isUs}) full-cost net profit below +200% redline: ratio=${(netCostProfitRatio * 100).toFixed(1)}%`,
          );
        } else {
          const lowestPriceMinor = parsed.rule.memberPriceMinor ?? parsed.rule.priceMinor;
          const maxUpstreamMinor = (parsed.rule.packCredits * 100) / creditsPerCurrency;
          const fullCostMinor = maxUpstreamMinor + infraMinorByTier[card.tierId];
          const netAfterAffiliateAndFee = lowestPriceMinor * (1 - 0.10 - 0.006);
          const netCostProfitRatio = (netAfterAffiliateAndFee - fullCostMinor) / fullCostMinor;
          assert.ok(
            netCostProfitRatio >= 2.0,
            `${card.tierId} (isUs=${isUs}) pack full-cost net profit below +200% redline: ratio=${(netCostProfitRatio * 100).toFixed(1)}%`,
          );
        }
      }
    }

    assert.ok(AGENTWIKI_TIER_ENTITLEMENTS.free.includes('quota:max_spaces=2'));
    assert.ok(AGENTWIKI_TIER_ENTITLEMENTS.free.includes('quota:max_bandwidth_gb=1'));
    assert.ok(AGENTWIKI_TIER_ENTITLEMENTS.plus.includes('quota:max_spaces=8'));
    assert.ok(AGENTWIKI_TIER_ENTITLEMENTS.plus.includes('quota:max_bandwidth_gb=10'));
    assert.ok(AGENTWIKI_TIER_ENTITLEMENTS.pro.includes('quota:max_spaces=30'));
    assert.ok(AGENTWIKI_TIER_ENTITLEMENTS.pro.includes('quota:max_bandwidth_gb=30'));
    assert.ok(AGENTWIKI_TIER_ENTITLEMENTS.enterprise.includes('quota:max_spaces=unlimited'));
    assert.ok(AGENTWIKI_TIER_ENTITLEMENTS.enterprise.includes('quota:max_bandwidth_gb_per_seat=50'));

    const routes = buildAgentWikiRoutes(isUs);
    assert.ok(routes.length >= 3);
    if (!isUs) {
      assert.ok(routes.some((r) => r.modelId === 'deepseek-flash'));
      assert.ok(routes.some((r) => r.modelId === 'deepseek-v4-pro'));
    }

    for (const accountKind of ['personal', 'enterprise']) {
      const parsedRoutes = validateRoutePricingPublishInput({
        accountKind,
        creditsPerCurrency,
        routes,
      });
      assert.equal(parsedRoutes.error, undefined, `routes (${accountKind}, isUs=${isUs}) failed: ${parsedRoutes.error}`);
    }
  }
});

test('native code endpoints support forgot_password intent with password policy retry and completion', async (t) => {
  const pendingRows = new Map();
  let requestCount = 0;

  const client = {
    async query(sql, params = []) {
      if (sql.startsWith('BEGIN') || sql.startsWith('COMMIT') || sql.startsWith('ROLLBACK') || sql.includes('pg_advisory_xact_lock')) {
        return { rowCount: 0, rows: [] };
      }
      if (sql.startsWith('DELETE FROM native_device_requests') || sql.startsWith('DELETE FROM native_device_authorizations')) {
        return { rowCount: 0, rows: [] };
      }
      if (sql.includes('SELECT count(*) >= 30 AS full FROM native_device_requests')) {
        return { rowCount: 1, rows: [{ full: requestCount >= 30 }] };
      }
      if (sql.startsWith('INSERT INTO native_device_requests')) {
        requestCount += 1;
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes('SELECT 1 FROM apps WHERE id = $1 AND enabled')) {
        return { rowCount: params[0] === AGENTWIKI_APP_ID ? 1 : 0, rows: [{ '?column?': 1 }] };
      }
      if (sql.startsWith('INSERT INTO native_device_authorizations')) {
        const [id, authHash, appId, sessionId, encryptedFlow, factors] = params;
        pendingRows.set(authHash.toString('hex'), {
          id,
          app_id: appId,
          session_id: sessionId,
          encrypted_flow: encryptedFlow,
          factors,
          consumed_at: null,
        });
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes('FROM native_device_authorizations')) {
        const [appId, authHash] = params;
        const row = pendingRows.get(authHash.toString('hex'));
        if (!row || row.app_id !== appId || row.consumed_at) return { rowCount: 0, rows: [] };
        return { rowCount: 1, rows: [row] };
      }
      if (sql.startsWith('UPDATE native_device_authorizations SET encrypted_flow = $2')) {
        const [id, updated] = params;
        for (const row of pendingRows.values()) {
          if (row.id === id) row.encrypted_flow = updated;
        }
        return { rowCount: 1, rows: [] };
      }
      if (sql.startsWith('UPDATE native_device_authorizations SET consumed_at')) {
        const [id] = params;
        for (const row of pendingRows.values()) {
          if (row.id === id) row.consumed_at = new Date();
        }
        return { rowCount: 1, rows: [] };
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    },
    release() {},
  };

  const pool = {
    query: (sql, params) => client.query(sql, params),
    connect: async () => client,
  };

  const eventsSeen = [];
  const app = fastify();
  t.after(() => app.close());

  registerNativeDeviceAuth(app, pool, {
    deviceAppId: superwagieId,
    nativeAppIds: new Set([superwagieId, AGENTWIKI_APP_ID]),
    origin: new URL('https://unihub.quukk.com'),
    issuer: new URL('https://auth.quukk.com/oidc'),
    callback: new URL('https://unihub.quukk.com/auth/callback'),
    sessionKey: randomBytes(32),
    region: 'cn',
    createAttempt: async () => ({
      authorization: new URL('https://auth.quukk.com/oidc/auth?client_id=c&state=s'),
      verifier: 'verifier',
      state: 's',
      nonce: 'n',
      capabilities: {
        registrationEnabled: true,
        signIn: { methods: [{ identifier: 'email', password: true, verificationCode: true }] },
        signUp: { identifiers: ['email', 'phone'], password: true, verify: true },
        forgotPassword: { email: true, phone: true },
        passwordPolicy: { minLength: 8, maxLength: 256, characterTypesMin: 2 },
      },
    }),
    startCodeFlow: async ({ interactionEvent, identifierValue }) => {
      eventsSeen.push({ step: 'start', interactionEvent, identifierValue });
      if (identifierValue === 'missing@example.com') {
        throw new ExperienceError(422, '未找到该邮箱对应的账号', 'user.user_not_exist');
      }
      return { jar: new CookieJar(), verificationId: 'logto-ver-1' };
    },
    completeCodeFlow: async ({ interactionEvent, code, password, progress }) => {
      eventsSeen.push({ step: 'complete', interactionEvent, code, hasVerified: Boolean(progress.verifiedId) });
      if (!progress.verifiedId) {
        if (code !== '654321') {
          throw new ExperienceError(422, '验证码错误', 'verification_code.code_mismatch');
        }
        progress.verifiedId = 'verified-logto-id';
        progress.identified = true;
      }
      if (password === 'weak') {
        throw new ExperienceError(422, '密码过短', 'password_rejected.too_short', 'password', [
          { code: 'password_rejected.too_short' },
        ]);
      }
      return { resetComplete: true };
    },
    exchangeAuthorization: async () => { throw new Error('should not exchange OIDC on password reset'); },
    createPortalSession: async () => { throw new Error('should not create portal session on password reset'); },
  });

  // 1. Non-existent account returns 404 user_not_found
  const missingRes = await app.inject({
    method: 'POST',
    url: '/api/device/native/code/send',
    payload: {
      appId: AGENTWIKI_APP_ID,
      intent: 'forgot_password',
      identifierType: 'email',
      identifier: 'missing@example.com',
    },
  });
  assert.equal(missingRes.statusCode, 404);
  assert.deepEqual(missingRes.json(), { error: 'user_not_found' });

  // 2. Valid account starts ForgotPassword verification code flow with requirePassword=true
  const sendRes = await app.inject({
    method: 'POST',
    url: '/api/device/native/code/send',
    payload: {
      appId: AGENTWIKI_APP_ID,
      intent: 'forgot_password',
      identifierType: 'email',
      identifier: 'Reader@Example.com',
    },
  });
  assert.equal(sendRes.statusCode, 200);
  const sentBody = sendRes.json();
  assert.equal(sentBody.status, 'verification_required');
  assert.equal(sentBody.intent, 'forgot_password');
  assert.equal(sentBody.requirePassword, true);
  const { verificationId } = sentBody;

  // 3. Valid code + weak password preserves codeVerified=true so user can retry password without re-sending code
  const weakRes = await app.inject({
    method: 'POST',
    url: '/api/device/native/code/verify',
    payload: {
      appId: AGENTWIKI_APP_ID,
      verificationId,
      code: '654321',
      password: 'weak',
    },
  });
  assert.equal(weakRes.statusCode, 422);
  assert.deepEqual(weakRes.json(), {
    error: 'invalid_password',
    password_issues: ['too_short'],
    codeVerified: true,
  });

  // 4. Retrying with strong password (no code needed now!) succeeds and consumes authorization
  const resetRes = await app.inject({
    method: 'POST',
    url: '/api/device/native/code/verify',
    payload: {
      appId: AGENTWIKI_APP_ID,
      verificationId,
      password: 'StrongPassword123',
    },
  });
  assert.equal(resetRes.statusCode, 200);
  assert.deepEqual(resetRes.json(), { status: 'password_reset' });

  // 5. Replaying consumed verificationId is rejected
  const replayRes = await app.inject({
    method: 'POST',
    url: '/api/device/native/code/verify',
    payload: {
      appId: AGENTWIKI_APP_ID,
      verificationId,
      password: 'StrongPassword123',
    },
  });
  assert.equal(replayRes.statusCode, 409);
  assert.equal(eventsSeen[0].interactionEvent, 'ForgotPassword');
});

test('seedAgentWiki honors explicit appId on fresh DB and reuses existing AgentWiki app when present', async () => {
  const customId = '12345678-1234-4123-8123-123456789abc';
  const insertedIds = [];
  const makeMockPool = (existingRow = null) => {
    const client = {
      async query(sql, params = []) {
        if (sql.startsWith('BEGIN') || sql.startsWith('COMMIT') || sql.startsWith('ROLLBACK')) {
          return { rowCount: 0, rows: [] };
        }
        if (sql.includes('SELECT id, name, description') && sql.includes('FROM apps')) {
          return existingRow ? { rowCount: 1, rows: [existingRow] } : { rowCount: 0, rows: [] };
        }
        if (sql.includes('INSERT INTO apps')) {
          insertedIds.push(params[0]);
          return {
            rowCount: 1,
            rows: [{ id: params[0], name: params[1], description: params[2], redirectUris: params[4], enabled: true }],
          };
        }
        if (sql.includes('FROM commerce_versions')) {
          return { rowCount: 0, rows: [] };
        }
        if (sql.includes('INSERT INTO product_card_drafts')) {
          return {
            rowCount: 1,
            rows: [{
              id: params[0],
              product_type: params[5],
              tier_id: params[6],
              tier_rank: params[7],
              rule_json: JSON.parse(params[8]),
              display_json: JSON.parse(params[9]),
            }],
          };
        }
        if (sql.includes('INSERT INTO commerce_versions') || sql.includes('INSERT INTO route_pricing_versions')) {
          return { rowCount: 1, rows: [] };
        }
        throw new Error(`Unexpected SQL in seed test: ${sql}`);
      },
      release() {},
    };
    return { connect: async () => client };
  };

  // Fresh DB honors supplied appId
  const fresh = await seedAgentWiki(makeMockPool(null), {
    operatorUserId: '00000000-0000-4000-8000-000000000099',
    region: 'cn',
    currency: 'CNY',
    appId: customId,
  });
  assert.equal(fresh.app.id, customId);
  assert.deepEqual(insertedIds, [customId]);

  // Existing AgentWiki row is reused without inserting a duplicate
  const existing = await seedAgentWiki(
    makeMockPool({ id: AGENTWIKI_APP_ID, name: 'AgentWiki', description: 'Existing', redirectUris: [], enabled: true }),
    {
      operatorUserId: '00000000-0000-4000-8000-000000000099',
      region: 'cn',
      currency: 'CNY',
      appId: customId,
    },
  );
  assert.equal(existing.app.id, AGENTWIKI_APP_ID);
  assert.equal(insertedIds.length, 1);
});

test('device store memberships query projects entitlementKeys from order card snapshot', async (t) => {
  let membershipsSql = '';
  const accountId = '11111111-1111-4111-8111-111111111111';
  const userId = '22222222-2222-4222-8222-222222222222';
  const pool = {
    async query(sql) {
      if (sql.includes('FROM accounts')) {
        return { rows: [{ id: accountId, kind: 'personal', name: 'Personal', role: 'owner', can_purchase: true }] };
      }
      if (sql.includes('FROM users')) {
        return { rows: [{ id: userId, name: 'Test', email: 'test@example.com' }] };
      }
      if (sql.includes('FROM commerce_versions')) {
        return { rows: [] };
      }
      if (sql.includes('FROM wallet_accounts')) {
        return { rows: [{ account_id: accountId, region: 'cn', currency: 'CNY', available_minor: '0', frozen_minor: '0', arrears_minor: '0', frozen_reason: null }] };
      }
      if (sql.includes('FROM credit_batches')) {
        return { rows: [{ availableUnits: '0', heldUnits: '0' }] };
      }
      if (sql.includes('FROM app_subscriptions')) {
        membershipsSql = sql;
        return {
          rows: [{
            id: 'sub-1',
            tierId: 'plus_monthly',
            name: '天枢 Plus 月卡',
            tierRank: 40,
            seatCount: 1,
            status: 'active',
            current: true,
            autoRenew: false,
            periodEnd: '2027-01-11T00:00:00.000Z',
            billingCycle: 'monthly',
            entitlementKeys: [...AGENTWIKI_TIER_ENTITLEMENTS.plus],
          }],
        };
      }
      if (sql.includes('FROM commerce_orders') || sql.includes('FROM payment_orders') || sql.includes('FROM payment_channel_policies')) {
        return { rows: [] };
      }
      return { rows: [] };
    },
  };

  const app = fastify();
  t.after(() => app.close());
  registerDeviceCommerce(app, pool, async (req) => {
    req.deviceGrant = { accountId, userId, appId: AGENTWIKI_APP_ID, appName: 'AgentWiki', lockForWrite: async () => {} };
  }, { region: 'cn', currency: 'CNY' });

  const res = await app.inject({ method: 'GET', url: '/api/device/store' });
  assert.equal(res.statusCode, 200);
  assert.match(membershipsSql, /entitlementKeys/);
  const body = res.json();
  assert.equal(body.memberships.length, 1);
  assert.deepEqual(body.memberships[0].entitlementKeys, [...AGENTWIKI_TIER_ENTITLEMENTS.plus]);
});
