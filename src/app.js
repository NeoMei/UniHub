import { agentWikiLogin } from './integrations/agentwiki-login.js';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import secureSession from '@fastify/secure-session';
import fastify from 'fastify';
import * as oidc from 'openid-client';
import { registerAdminEnterprises } from './admin-enterprises.js';
import { registerAccountContacts } from './account-contacts.js';
import { registerSharedProfile } from './shared-profile.js';
import { registerDeviceAccountActivity } from './device-account-activity.js';
import { registerDeviceEnterpriseGroups, registerEnterpriseGroups } from './enterprise-groups.js';
import { accountContext, listPublicApps, portalSession, registerAccountRoutes } from './accounts.js';
import {
  appHandoffPath,
  appHandoffReturnUrl,
  appHandoffTarget,
  issueAppLogin,
  readAppHandoff,
  readAppHandoffReturnTo,
  readAppLogin,
  registerAppRoutes,
} from './apps.js';
import {
  deviceCallbackState, deviceVerificationReturnTo, isDeviceCallbackState, readDeviceChallenge,
  registerDeviceAuth, requireDeviceGrant, unavailableDevicePage,
} from './device-auth.js';
import { registerDeviceCommerce } from './device-commerce.js';
import { registerNativeDeviceAuth } from './native-device-auth.js';
import { registerCommerceRoutes } from './commerce/index.js';
import {
  buildClearReferralCookie,
  buildReferralSetCookie,
  partnerReturnTo,
  readReferralCookie,
  registerAffiliateRoutes,
} from './affiliates/index.js';
import { assertValidReferralCodeIfPresent, findActivePartnerByCode } from './affiliates/ledger.js';
import { BillingError } from './billing/errors.js';
import { registerBillingRoutes } from './billing/index.js';
import { inviteReturnTo, resolveInvitePagePreview } from './billing/seats.js';
import { registerGatewayBillingRoutes } from './gateway/billing-v1.js';
import { notifyRouterKeySync, registerGatewayKeyRoutes } from './gateway/keys.js';
import { registerAppMonitoring } from './integrations/app-monitoring.js';
import { registerPostHogPortal } from './integrations/posthog-portal.js';
import { portalDestination, registerAdminPortals } from './integrations/admin-portals.js';
import { registerRuntimeControlRoutes } from './integrations/runtime-controls.js';
import { registerChannelPolicy } from './payments/channel-policy.js';
import { registerAdminIntegrationRoutes } from './integrations/admin.js';
import { registerAdminSupplierRoutes } from './suppliers/index.js';
import { registerPaymentRoutes } from './payments/index.js';
import { defaultDeviceAppId } from './config.js';
import { isUuid, migrateDatabase } from './database.js';
import { createSession, maskPhoneDisplay, readSession, revokeSession, sealSessionOidcTokens } from './identity.js';
import {
  authenticateWithLogto,
  bindSecondaryRegistrationContact,
  companionSignUpIdentifier,
  completeVerificationCodeFlow,
  ExperienceError,
  fetchSignInExperience,
  finalizeRegistrationFlow,
  normalizeIdentifier,
  resendVerificationCode,
  sendSecondaryRegistrationCode,
  stageRegistrationVerificationFlow,
  startVerificationCodeFlow,
  verifyMfaWithLogto,
} from './logto-experience.js';
import {
  authFormAction,
  buildPageUrl,
  defaultBrand,
  deviceBrand,
  renderDeviceResult,
  renderCodeVerifyForm,
  renderForgotPasswordForm,
  renderExpiredVerification,
  renderLoginForm,
  renderMfaForm,
  renderPortal,
  renderPortalMain,
  renderSecondaryBindForm,
} from './portal.js';

const loginLifetime = 10 * 60 * 1000;
const sessionLifetime = 8 * 60 * 60;
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webDistDir = path.join(rootDir, 'web', 'dist');
const webPublicDir = path.join(rootDir, 'web', 'public');
const mimeByExt = new Map([
  ['.js', 'application/javascript; charset=utf-8'],
  ['.mjs', 'application/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'],
  ['.ico', 'image/x-icon'],
  ['.json', 'application/json; charset=utf-8'],
  ['.woff2', 'font/woff2'],
]);
export async function buildApp({
  origin, issuer, clientId, clientSecret, sessionKey, pool, region, currency, operatorSubjects = new Set(), postHog = null, appMonitoring = null,
  deviceAppId = defaultDeviceAppId, nativeAppIds, paymentConfig = {}, gatewayServiceToken = '', allowedGatewayVersions, fxRates = null, lagoConfig = {},
  routeCatalogUrl, routeCatalogToken, apiRouterCatalogUrl, apiRouterCatalogToken,
  routerAdminConfig = {}, apiRouterAdminConfig = {}, codeResendCooldownMs = 60_000, agentWikiConfig = null,
  supplierMailConfig = {}, allowLoopbackProbes = false, sendMailTransport = null, supplierFetchImpl = fetch,
}) {
  await migrateDatabase(pool, region, currency);
  const execution = [oidc.enableNonRepudiationChecks];
  if (issuer.protocol === 'http:') execution.push(oidc.allowInsecureRequests);
  const client = await oidc.discovery(issuer, clientId, clientSecret, oidc.ClientSecretBasic(clientSecret), {
    execute: execution,
  });
  const callback = new URL('/auth/callback', origin);
  const stylesheet = await readFile(new URL('./portal.css', import.meta.url), 'utf8');
  const passwordScript = await readFile(new URL('./portal-password.js', import.meta.url), 'utf8');
  const app = fastify({
    logger: true, logController: new fastify.LogController({ disableRequestLogging: true }), bodyLimit: 4096,
  });

  const wikiLogin = agentWikiLogin({ config: agentWikiConfig, app });

  app.register(secureSession, {
    key: sessionKey,
    expiry: sessionLifetime,
    cookieName: 'unihub_session',
    cookie: {
      path: '/', httpOnly: true, sameSite: 'lax', secure: origin.protocol === 'https:', maxAge: sessionLifetime,
    },
  });
  app.decorateRequest('rawBody', '');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    request.rawBody = body;
    if (!body) return done(null, undefined);
    try {
      done(null, JSON.parse(body));
    } catch (error) {
      error.statusCode = 400;
      done(error);
    }
  });
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (request, body, done) => {
    request.rawBody = body;
    done(null, Object.fromEntries(new URLSearchParams(body)));
  });
  app.addHook('onRequest', async (_request, reply) => {
    reply.headers({
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
    });
  });

  const readUserSession = (request) => readSession(pool, request.session.get('sessionId'));
  function rejectSession(request, reply, status, error) {
    const renderError = request.routeOptions.config?.sessionError;
    if (renderError && request.headers.accept?.includes('text/html')) return renderError(request, reply, status);
    return reply.code(status).send({ error });
  }
  async function requireSession(request, reply) {
    request.auth = await readUserSession(request);
    if (!request.auth) return rejectSession(request, reply, 401, 'login_required');
  }

  async function verifyCsrf(request, reply) {
    const token = request.headers['x-csrf-token'] ?? request.body?.csrf;
    if (token !== request.auth.csrf) return rejectSession(request, reply, 403, 'invalid_request');
  }

  app.decorateRequest('auth', null);
  const auth = { preHandler: requireSession };
  const write = { preHandler: [requireSession, verifyCsrf] };
  const isPlatformOperator = (session) => session.issuer === issuer.href && operatorSubjects.has(session.subject);
  registerAdminPortals(app, auth, readUserSession, isPlatformOperator, {
    apiRouterPublicOrigin: apiRouterAdminConfig?.publicOrigin,
    apiRouterSsoSecret: apiRouterAdminConfig?.token || gatewayServiceToken,
  });
  registerPostHogPortal(app, {
    config: postHog, origin, readUserSession, isPlatformOperator, byId: id => readSession(pool, id),
  });
  const portalOptions = {
    isPlatformOperator,
    region,
    currency,
    allowSandboxSettle: paymentConfig?.allowSandboxSettle !== false,
    routerAdminConfig,
  };
  const allowedNativeAppIds = new Set([
    deviceAppId.toLowerCase(),
    ...(nativeAppIds ? [...nativeAppIds].map((id) => String(id).toLowerCase()) : []),
  ]);
  registerDeviceAuth(app, pool, { deviceAppId, nativeAppIds: allowedNativeAppIds, origin, sessionKey, readUserSession, write });
  registerNativeDeviceAuth(app, pool, {
    deviceAppId, nativeAppIds: allowedNativeAppIds, origin, issuer, callback, sessionKey, region,
    codeResendCooldownMs,
    readCapabilities: () => fetchSignInExperience(issuer),
    createAttempt: async () => {
      const capabilities = await fetchSignInExperience(issuer);
      return { capabilities, ...await buildOidcAttempt(capabilities, deviceBrand) };
    },
    exchangeAuthorization: async ({ target, attempt }) => {
      const response = await oidc.authorizationCodeGrant(client, new URL(target, origin), {
        pkceCodeVerifier: attempt.verifier,
        expectedState: attempt.state,
        expectedNonce: attempt.nonce,
      });
      return { claims: response.claims(), tokens: extractOidcTokens(response) };
    },
    createPortalSession: input => createSession(pool, input),
  });
  const deviceBearer = { preHandler: requireDeviceGrant(pool) };
  registerAppMonitoring(app, pool, {
    config: appMonitoring, deviceBearer, auth, write, owner: postHog, isPlatformOperator,
  });
  registerSharedProfile(app, pool, deviceBearer, write, auth);
  registerAccountContacts(app, pool, {
    issuer, callback, sessionKey, region, auth, write,
    deviceAuth: deviceBearer,
    codeResendCooldownMs,
    createAttempt: async () => {
      const capabilities = await fetchSignInExperience(issuer);
      return buildOidcAttempt(capabilities, defaultBrand);
    },
    exchangeAuthorization: async ({ target, attempt }) => {
      const response = await oidc.authorizationCodeGrant(client, new URL(target, origin), {
        pkceCodeVerifier: attempt.verifier,
        expectedState: attempt.state,
        expectedNonce: attempt.nonce,
      });
      return { claims: response.claims(), tokens: extractOidcTokens(response) };
    },
    refreshOidcToken: async (refreshToken) => {
      const response = await oidc.refreshTokenGrant(client, refreshToken);
      return extractOidcTokens(response);
    },
  });
  const nativePricingBaseUrl = routerAdminConfig?.nativePricingBaseUrl
    || routerAdminConfig?.statusBaseUrl
    || routerAdminConfig?.baseUrl;
  registerDeviceCommerce(app, pool, requireDeviceGrant(pool), {
    region,
    currency,
    nativeAppIds: allowedNativeAppIds,
    lagoConfig,
    paymentConfig,
    routerCatalogConfig: {
      routeCatalogUrl,
      routeCatalogToken,
      apiRouterCatalogUrl,
      apiRouterCatalogToken,
      nativePricingBaseUrl,
    },
  });
  registerAccountRoutes(app, pool, auth, write, portalOptions);
  registerAdminEnterprises(app, pool, auth, write, isPlatformOperator);
  registerEnterpriseGroups(app, pool, auth, write, isPlatformOperator);
  registerDeviceEnterpriseGroups(app, pool, deviceBearer);
  registerAppRoutes(app, pool, auth, write, isPlatformOperator, {
    monitoringOwner: appMonitoring && postHog,
    protectedAppIds: allowedNativeAppIds,
    onRevokeModelKeys: (keyIds) => Promise.all(
      keyIds.map((keyId) => notifyRouterKeySync(routerAdminConfig, { action: 'revoke', keyId })),
    ),
  });
  registerCommerceRoutes(app, pool, auth, write, isPlatformOperator, {
    region, currency, routeCatalogUrl, routeCatalogToken, apiRouterCatalogUrl, apiRouterCatalogToken, nativePricingBaseUrl,
  });
  registerPaymentRoutes(app, pool, auth, write, { region, currency, paymentConfig });
  registerBillingRoutes(app, pool, auth, write, isPlatformOperator, { region, currency, lagoConfig, paymentConfig });
  registerAffiliateRoutes(app, pool, auth, write, isPlatformOperator, { origin, sessionKey, region, currency, deviceAuth: deviceBearer });
  registerGatewayKeyRoutes(app, pool, auth, write, { region, currency, routerAdminConfig });
  registerGatewayBillingRoutes(app, pool, {
    region, currency, gatewayServiceToken, allowedGatewayVersions, fxRates,
    routeCatalogUrl, routeCatalogToken, apiRouterCatalogUrl, apiRouterCatalogToken,
  });
  registerDeviceAccountActivity(app, pool, { region, currency, routerAdminConfig });
  registerChannelPolicy(app, pool, write, isPlatformOperator, region);
  registerRuntimeControlRoutes(app, pool, auth, write, isPlatformOperator, { region, currency, lagoConfig, routerAdminConfig });
  registerAdminIntegrationRoutes(app, pool, auth, write, isPlatformOperator, {
    region, currency, origin, issuer, clientId, clientSecret, operatorSubjects, lagoConfig, paymentConfig,
    postHogUserId: postHog?.userId, monitoring: !!appMonitoring,
    routerAdminConfig, apiRouterAdminConfig, gatewayServiceToken, allowedGatewayVersions, fxRates,
  });
  registerAdminSupplierRoutes(app, pool, auth, write, isPlatformOperator, {
    region, currency, origin, sessionKey, routerAdminConfig, apiRouterAdminConfig, fxRates,
    supplierMailConfig, allowLoopbackProbes, sendMailTransport, supplierFetchImpl,
  });

  // Load the HTML and its matching renderer together for the lifetime of this service release.
  const webIndex = await readFile(path.join(webDistDir, 'index.html'), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  const { renderPage } = await import('../web/dist/server/entry-server.cjs').catch(error => {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
    return {};
  });

  async function serveSpaOrPortal(request, reply) {
    const session = await readSession(pool, request.session.get('sessionId'));
    const failed = request.query?.login === 'failed';
    if (!webIndex || !renderPage) {
      const context = session ? await accountContext(pool, session) : null;
      if (!webIndex) return reply.type('text/html; charset=utf-8').send(renderPortal(context, failed));
      const fallback = `<div id="root"></div><noscript>${renderPortalMain(context, failed)}</noscript>`;
      return reply.type('text/html; charset=utf-8').send(webIndex.replace('<div id="root"></div>', () => fallback));
    }

    const hasHandoff = ['app_id', 'redirect_uri', 'action'].some(key => Object.hasOwn(request.query, key));
    const inviteToken = request.routeOptions.url === '/invite/:token' ? request.params?.token : null;
    const [userSession, publicApps, handoff, invitePreview] = await Promise.all([
      session ? portalSession(pool, session, portalOptions) : null,
      listPublicApps(pool),
      hasHandoff ? readAppHandoff(pool, request.query) : null,
      inviteToken ? resolveInvitePagePreview(pool, { token: inviteToken, region }) : null,
    ]);
    const page = {
      session: userSession, publicApps, regionInfo: { region, currency },
      handoff: handoff && { ...handoff, returnUrl: appHandoffReturnUrl(handoff) },
      handoffError: hasHandoff && !handoff,
      ...(invitePreview ? { invitePreview: { token: inviteToken, ...invitePreview } } : {}),
    };
    const markup = renderPage(page, new URL(request.url, origin));
    // Template text is inert. Escape HTML delimiters and entity starts in user-controlled strings.
    const data = JSON.stringify(page).replace(/[<>&]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
    const shell = `<div id="root" class="spa-rendered">${markup}</div><template id="portal-data">${data}</template>`
      + `<noscript><link rel="stylesheet" href="/portal.css">${renderPortalMain(userSession, failed)}</noscript>`;
    return reply.type('text/html; charset=utf-8').send(webIndex.replace('<div id="root"></div>', () => shell));
  }

  app.get('/assets/*', async (request, reply) => {
    const rel = String(request.params['*'] ?? '');
    if (!rel || rel.includes('\0') || rel.includes('..')) return reply.code(404).send({ error: 'not_found' });
    const ext = path.extname(rel).toLowerCase();
    const contentType = mimeByExt.get(ext);
    if (!contentType) return reply.code(404).send({ error: 'not_found' });
    for (const baseDir of [path.join(webDistDir, 'assets'), path.join(webPublicDir, 'assets')]) {
      const target = path.resolve(baseDir, rel);
      if (!target.startsWith(baseDir + path.sep)) continue;
      try {
        const bytes = await readFile(target);
        return reply.type(contentType).send(bytes);
      } catch {
        // Try next directory
      }
    }
    return reply.code(404).send({ error: 'not_found' });
  });

  app.get('/', serveSpaOrPortal);
  for (const spaPath of ['/docs', '/about', '/brand', '/partner', '/invite/:token', '/console', '/console/*', '/admin', '/admin/*']) {
    app.get(spaPath, serveSpaOrPortal);
  }
  app.get('/handoff', async (request, reply) => {
    const handoff = await readAppHandoff(pool, request.query);
    if (!handoff) return reply.code(400).send({ error: 'invalid_app_handoff' });
    const session = await readSession(pool, request.session.get('sessionId'));
    if (!session) {
      const wantsRegister = request.query?.intent === 'register';
      const authPath = wantsRegister ? '/register' : '/login';
      const params = new URLSearchParams({ return_to: appHandoffPath(handoff) });
      const rawRef = typeof request.query?.ref === 'string' ? request.query.ref.trim() : '';
      if (/^[A-Za-z0-9]{6,16}$/.test(rawRef)) {
        params.set('ref', rawRef.toUpperCase());
      }
      if (wantsRegister || params.has('ref')) {
        params.set('product', handoff.appId);
      }
      return reply.redirect(`${authPath}?${params.toString()}`, 303);
    }
    return reply.redirect(appHandoffTarget(handoff), 303);
  });
  app.get('/portal.css', async (_request, reply) => reply.type('text/css; charset=utf-8').send(stylesheet));
  app.get('/portal-password.js', async (_request, reply) => reply.type('text/javascript; charset=utf-8').send(passwordScript));
  app.get('/health', async () => ({ status: 'ok', region, currency }));

  // Only a challenge for the enabled, pinned app can select device branding.
  // Later steps read the return path from the sealed session or pending server-side flow.
  async function identityBrand(reply, returnTo) {
    const path = deviceVerificationReturnTo(returnTo);
    if (!path) return defaultBrand;
    const challenge = await readDeviceChallenge(pool, deviceAppId, path.slice('/device/verify/'.length));
    if (challenge?.pending) return deviceBrand;
    reply.code(410).type('text/html').send(unavailableDevicePage(challenge));
    return null;
  }

  function invalidForm(reply, brand) {
    if (brand === deviceBrand) {
      return reply.code(403).type('text/html').send(renderDeviceResult('验证请求无效。请回到犇马重新发起登录。'));
    }
    return reply.code(403).send({ error: 'invalid_request' });
  }

  async function resolveAuthContext(request, reply) {
    const appParameters = ['app_id', 'redirect_uri', 'state'].some((key) => Object.hasOwn(request.query, key));
    const hasReturnTo = Object.hasOwn(request.query, 'return_to');
    if (hasReturnTo && (appParameters || Object.hasOwn(request.query, 'portal'))) {
      reply.code(400).send({ error: 'invalid_request' });
      return null;
    }
    const returnTo = hasReturnTo
      ? deviceVerificationReturnTo(request.query.return_to)
        ?? inviteReturnTo(request.query.return_to)
        ?? partnerReturnTo(request.query.return_to)
        ?? await readAppHandoffReturnTo(pool, request.query.return_to)
      : portalDestination(request.query.portal);
    if (hasReturnTo && !returnTo) {
      reply.code(400).send({ error: 'invalid_app_handoff' });
      return null;
    }
    const handoff = appParameters ? await readAppLogin(pool, request.query) : null;
    if (appParameters && !handoff) {
      reply.code(400).send({ error: 'invalid_app_login' });
      return null;
    }
    const brand = await identityBrand(reply, returnTo);
    return brand && { handoff, returnTo, brand };
  }

  // A stale POST can only start a new GET. It cannot authenticate or resume a
  // verification. Revalidate the registered application and callback first.
  async function restartForm(request, reply, path, original) {
    if (request.headers.origin && request.headers.origin !== origin.origin) {
      return reply.code(403).send({ error: 'invalid_request' });
    }
    const context = Object.keys(request.query).length
      ? await resolveAuthContext(request, reply) : original ?? {};
    if (context) return reply.redirect(buildPageUrl(path, context), 303);
  }

  function verificationActions(context) {
    return {
      verifyAction: authFormAction('/auth/code/verify', context),
      resendAction: authFormAction('/auth/code/resend', context),
    };
  }

  function secondaryBindActions(context) {
    return {
      sendAction: authFormAction('/register/bind/send', context),
      resendAction: authFormAction('/register/bind/resend', context),
      confirmAction: authFormAction('/register/bind/confirm', context),
      changeAction: authFormAction('/register/bind/change', context),
      skipAction: authFormAction('/register/bind/skip', context),
      loginUrl: buildPageUrl('/login', context),
    };
  }

  async function isIdentifierTakenInUsers(identifierType, normalizedValue) {
    const { rows } = identifierType === 'email'
      ? await pool.query("SELECT 1 FROM users WHERE email <> '' AND lower(email) = lower($1) LIMIT 1", [normalizedValue])
      : await pool.query("SELECT 1 FROM users WHERE phone <> '' AND phone = $1 LIMIT 1", [normalizedValue]);
    return rows.length > 0;
  }

  function pickAuthSelection({ registering, capabilities, query }) {
    const requestedMethod = typeof query?.method === 'string' ? query.method : '';
    const requestedMode = typeof query?.mode === 'string' ? query.mode : '';
    if (registering) {
      const ids = capabilities.signUp.identifiers;
      const identifierType = ids.includes(requestedMethod) ? requestedMethod : ids[0];
      const authMode = (identifierType === 'email' || identifierType === 'phone') && capabilities.signUp.verify
        ? 'code'
        : 'password';
      return { identifierType, authMode };
    }
    const methods = capabilities.signIn.methods;
    const chosen = methods.find((m) => m.identifier === requestedMethod) ?? methods[0];
    let authMode = chosen.password ? 'password' : 'code';
    if (requestedMode === 'code' && chosen.verificationCode) authMode = 'code';
    if (requestedMode === 'password' && chosen.password) authMode = 'password';
    return { identifierType: chosen.identifier, authMode };
  }

  function extractOidcTokens(response) {
    if (!response || typeof response.access_token !== 'string' || !response.access_token) return null;
    const ttlSeconds = Number(response.expires_in) > 0 ? Number(response.expires_in) : 3600;
    return {
      accessToken: response.access_token,
      refreshToken: typeof response.refresh_token === 'string' ? response.refresh_token : '',
      expiresAt: Date.now() + (ttlSeconds * 1000),
    };
  }

  async function buildOidcAttempt(_capabilities, brand) {
    const verifier = oidc.randomPKCECodeVerifier();
    const randomState = oidc.randomState();
    const state = brand === deviceBrand ? deviceCallbackState(sessionKey, deviceAppId, randomState) : randomState;
    const nonce = oidc.randomNonce();
    const authorization = oidc.buildAuthorizationUrl(client, {
      redirect_uri: callback.href,
      scope: 'openid profile email phone',
      response_mode: 'query',
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
      state,
      nonce,
    });
    return { verifier, state, nonce, authorization };
  }

  function saveBoundedEntry(map, entry) {
    const now = Date.now();
    for (const [id, item] of map) {
      if (item.expiresAt <= now) map.delete(id);
    }
    while (map.size >= 5000) {
      const oldest = map.keys().next().value;
      if (!oldest) break;
      map.delete(oldest);
    }
    const id = oidc.randomState();
    map.set(id, entry);
    return id;
  }

  const pendingMfa = new Map();
  const pendingVerification = new Map();
  app.addHook('onClose', async () => {
    pendingMfa.clear();
    pendingVerification.clear();
  });

  async function openLogin(request, reply) {
    reply.header('referrer-policy', 'strict-origin');
    const context = await resolveAuthContext(request, reply);
    if (!context) return;
    const { handoff, returnTo, brand } = context;

    const registering = request.routeOptions.url === '/register';
    const deviceReturn = deviceVerificationReturnTo(returnTo);
    const session = await readSession(pool, request.session.get('sessionId'));
    if (session && !deviceReturn) {
      if (!handoff) return reply.redirect(returnTo);
      const target = await issueAppLogin(pool, session.id, handoff, request.session.get('wikiRegistration'));
      return target ? reply.redirect(target, 303) : reply.code(400).send({ error: 'invalid_app_login' });
    }

    const capabilities = await fetchSignInExperience(issuer);
    const { identifierType, authMode } = pickAuthSelection({ registering, capabilities, query: request.query });
    let cookieReferralCode = readReferralCookie(request, sessionKey);
    let initialReferralCode = cookieReferralCode;
    if (typeof request.query?.ref === 'string' && request.query.ref.trim()) {
      const rawRef = request.query.ref.trim().slice(0, 16).toUpperCase();
      const activePartner = await findActivePartnerByCode(pool, rawRef);
      if (activePartner) {
        cookieReferralCode = activePartner.referral_code;
        initialReferralCode = activePartner.referral_code;
        const setCookie = buildReferralSetCookie(sessionKey, activePartner.referral_code, origin.protocol === 'https:');
        if (setCookie) reply.header('set-cookie', setCookie);
      } else if (registering) {
        initialReferralCode = rawRef;
      }
    }
    let productAppId = '';
    let productAppName = '';
    if (typeof request.query?.product === 'string' && isUuid(request.query.product)) {
      const normalizedProdId = request.query.product.toLowerCase();
      const { rows: [prodApp] } = await pool.query('SELECT id, name FROM apps WHERE id = $1 AND enabled', [normalizedProdId]);
      if (prodApp) {
        productAppId = prodApp.id;
        productAppName = prodApp.name;
      }
    }
    const form = {
      registering,
      intent: registering ? 'register' : 'login',
      csrf: oidc.randomState(),
      handoff,
      returnTo,
      identifierType,
      authMode,
      referralCode: initialReferralCode,
      cookieReferralCode,
      productAppId,
      productAppName,
      expiresAt: Date.now() + loginLifetime,
    };
    request.session.regenerate(deviceReturn ? ['sessionId'] : []);
    request.session.set('form', form);
    const inviteReturn = inviteReturnTo(returnTo);
    const invitePreview = inviteReturn
      ? await resolveInvitePagePreview(pool, { token: inviteReturn.slice('/invite/'.length), region })
      : null;
    const inviteNotice = invitePreview?.status === 'valid'
      ? `正在接受「${invitePreview.enterpriseName}」的企业邀请（邀请人：${invitePreview.inviter.name}），完成${registering ? '注册' : '登录'}后将返回认领页。`
      : '';
    const notice = !registering && request.query?.reset === '1' ? '密码已重置，请使用新密码登录。'
      : inviteNotice
      || (!registering && wikiLogin && handoff?.appId === wikiLogin.appId
        && capabilities.registrationEnabled && capabilities.signUp.verify && capabilities.signUp.identifiers.includes('email')
        && capabilities.signIn.methods.some(method => method.identifier === 'email' && method.password)
        ? '首次使用原 AgentWiki 邮箱和密码登录时，还需验证一次邮箱。' : '');
    return reply.type('text/html; charset=utf-8')
      .send(renderLoginForm({ ...form, capabilities, region, brand }, '', { notice }));
  }

  app.get('/forgot-password', async (request, reply) => {
    reply.header('referrer-policy', 'strict-origin');
    const context = await resolveAuthContext(request, reply);
    if (!context) return;
    const { handoff, returnTo, brand } = context;

    const capabilities = await fetchSignInExperience(issuer);
    const enabled = [];
    if (capabilities.forgotPassword.email) enabled.push('email');
    if (capabilities.forgotPassword.phone) enabled.push('phone');
    const requestedMethod = typeof request.query?.method === 'string' ? request.query.method : '';
    const identifierType = enabled.includes(requestedMethod) ? requestedMethod : (enabled[0] ?? 'email');

    const form = {
      registering: false,
      intent: 'forgot_password',
      csrf: oidc.randomState(),
      handoff,
      returnTo,
      identifierType,
      expiresAt: Date.now() + loginLifetime,
    };
    request.session.regenerate();
    request.session.set('form', form);
    return reply.type('text/html; charset=utf-8')
      .send(renderForgotPasswordForm({ ...form, capabilities, region, brand }));
  });

  async function submitLogin(request, reply) {
    reply.header('referrer-policy', 'strict-origin');
    const form = request.session.get('form');
    const brand = await identityBrand(reply, form?.returnTo);
    if (!brand) return;
    const registering = request.routeOptions.url === '/register';
    if (!form || form.expiresAt <= Date.now()) {
      return restartForm(request, reply, registering ? '/register' : '/login', form);
    }
    if (form.registering !== registering || request.body?.csrf !== form.csrf ||
        (request.headers.origin && request.headers.origin !== origin.origin)) {
      return invalidForm(reply, brand);
    }
    const capabilities = await fetchSignInExperience(issuer);
    const requestedType = typeof request.body?.identifierType === 'string'
      ? request.body.identifierType
      : (form.identifierType ?? 'username');
    const rawIdentifier = request.body?.identifier ?? request.body?.username;
    const password = request.body?.password;
    const hasReferralField = registering && Object.hasOwn(request.body ?? {}, 'referralCode');
    const submittedReferralRaw = hasReferralField && typeof request.body.referralCode === 'string'
      ? request.body.referralCode.trim()
      : '';
    const referralCodeDisplay = registering
      ? (hasReferralField ? submittedReferralRaw.toUpperCase() : (form.referralCode ?? ''))
      : '';
    const viewModel = { ...form, brand, capabilities, identifierType: requestedType, authMode: 'password', region };
    const renderError = (status, message, field = '', invalidCredentials = false) => reply.code(status).type('text/html; charset=utf-8')
      .send(renderLoginForm(viewModel, message, {
        field,
        invalidCredentials,
        identifierValue: typeof rawIdentifier === 'string' ? rawIdentifier.trim() : '',
        referralCodeValue: referralCodeDisplay,
      }));

    if (registering && !capabilities.registrationEnabled) {
      return renderError(403, '当前站点暂未开放自助注册。');
    }
    if (registering) {
      if (!capabilities.signUp.identifiers.includes(requestedType)) {
        return renderError(422, '当前未开启该注册方式，请切换其他方式。');
      }
      if ((requestedType === 'email' || requestedType === 'phone') && capabilities.signUp.verify) {
        return renderError(422, '邮箱或手机号注册需先完成验证码校验。');
      }
    } else {
      const signInMethod = capabilities.signIn.methods.find((m) => m.identifier === requestedType && m.password);
      if (!signInMethod) {
        return renderError(422, '当前未开启该方式的密码登录，请切换其他登录方式。');
      }
    }

    if (requestedType === 'username') {
      if (typeof rawIdentifier !== 'string' || !rawIdentifier.trim() || typeof password !== 'string' || !password) {
        return renderError(422, '请输入用户名和密码。');
      }
    }
    const normalized = normalizeIdentifier(requestedType, rawIdentifier, region);
    if (!normalized.ok) {
      return renderError(422, normalized.message);
    }
    if (typeof password !== 'string' || !password) {
      return renderError(422, '请输入密码。');
    }
    if (registering && Object.hasOwn(request.body, 'confirmPassword') && request.body.confirmPassword !== password) {
      return renderError(422, '两次输入的密码不一致，请重新输入。', 'password');
    }

    let referralCode = '';
    let referralSource = 'web_register';
    if (registering) {
      if (hasReferralField) {
        if (submittedReferralRaw) {
          try {
            referralCode = await assertValidReferralCodeIfPresent(pool, submittedReferralRaw);
            referralSource = referralCode === form.cookieReferralCode ? 'link_cookie' : 'web_register';
          } catch (error) {
            if (error instanceof BillingError && error.code === 'invalid_referral_code') {
              return renderError(422, '邀请码无效或已停用，请核对后重试（若无邀请码请留空）。');
            }
            throw error;
          }
        }
      } else {
        const cookieRef = readReferralCookie(request, sessionKey);
        if (cookieRef) {
          referralCode = cookieRef;
          referralSource = 'link_cookie';
        }
      }
    }

    const { verifier, state, nonce, authorization } = await buildOidcAttempt(capabilities, brand);
    let result;
    try {
      result = await authenticateWithLogto({
        issuer,
        authorization,
        callback,
        registering,
        identifierType: requestedType,
        identifier: normalized.value,
        password,
      });
    } catch (error) {
      if (!registering && requestedType === 'email' && wikiLogin && form.handoff?.appId === wikiLogin.appId &&
          capabilities.registrationEnabled && capabilities.signUp.verify && capabilities.signUp.identifiers.includes('email') &&
          error instanceof ExperienceError && ['session.invalid_credentials', 'user.user_not_exist'].includes(error.code)) {
        try {
          const sourceEmail = rawIdentifier.trim();
          const proof = await wikiLogin.verify(sourceEmail, password, request.ip);
          if (proof) return await sendVerification(request, reply, {
            form, brand, capabilities, intent: 'register', identifierType: 'email', value: normalized.value, display: sourceEmail,
            wikiProof: { ...proof, sourceEmail }, registrationPassword: password, renderError,
          });
        } catch (migrationError) {
          return migrationError instanceof ExperienceError ? renderError(migrationError.status, migrationError.message)
            : renderError(503, '暂时无法验证原 AgentWiki 账号，请稍后重试。');
        }
      }
      return error instanceof ExperienceError ? renderError(error.status, error.message, registering ? error.field : '', error.code === 'session.invalid_credentials')
        : renderError(502, '暂时无法连接认证服务，请稍后重试。');
    }
    if (result.mfaRequired) {
      const factors = result.mfaRequired.factors.filter((factor) => factor === 'Totp' || factor === 'BackupCode');
      if (!factors.length) {
        return renderError(422, '当前账号已启用暂不支持网页验证的两步认证方式，请联系管理员或改用验证器动态码。');
      }
      const expiresAt = Date.now() + loginLifetime;
      const mfaCsrf = oidc.randomState();
      const mfaId = saveBoundedEntry(pendingMfa, {
        jar: result.mfaRequired.jar, authorization, verifier, state, nonce,
        handoff: form.handoff, returnTo: form.returnTo, factors, expiresAt,
      });
      request.session.regenerate();
      request.session.set('mfa', { mfaId, csrf: mfaCsrf, expiresAt, returnTo: deviceVerificationReturnTo(form.returnTo) ?? inviteReturnTo(form.returnTo) });
      return reply.type('text/html; charset=utf-8').send(renderMfaForm({ brand, csrf: mfaCsrf, factors, loginUrl: buildPageUrl('/login', form), action: authFormAction('/login/mfa', form) }));
    }
    request.session.regenerate();
    request.session.set('login', {
      verifier, state, nonce, handoff: form.handoff, returnTo: form.returnTo,
      ...(referralCode ? { referralCode, referralSource } : {}),
      expiresAt: Date.now() + loginLifetime,
    });
    return reply.redirect(result.target, 303);
  }
  for (const path of ['/login', '/register']) {
    app.get(path, openLogin);
    app.post(path, submitLogin);
  }

  const intentToEvent = new Map([
    ['register', 'Register'],
    ['login', 'SignIn'],
    ['forgot_password', 'ForgotPassword'],
  ]);

  app.post('/auth/code/send', async (request, reply) => {
    reply.header('referrer-policy', 'strict-origin');
    const form = request.session.get('form');
    const brand = await identityBrand(reply, form?.returnTo);
    if (!brand) return;
    const intent = typeof request.body?.intent === 'string' ? request.body.intent : '';
    const fallbackPath = intent === 'register' ? '/register' : intent === 'forgot_password' ? '/forgot-password' : '/login';
    if (!form || form.expiresAt <= Date.now()) {
      return restartForm(request, reply, fallbackPath, form);
    }
    if (request.body?.csrf !== form.csrf || form.intent !== intent || !intentToEvent.has(intent) ||
        (request.headers.origin && request.headers.origin !== origin.origin)) {
      return invalidForm(reply, brand);
    }

    const capabilities = await fetchSignInExperience(issuer);
    const identifierType = typeof request.body?.identifierType === 'string' ? request.body.identifierType : form.identifierType;
    const rawIdentifier = typeof request.body?.identifier === 'string' ? request.body.identifier.trim() : '';
    const hasReferralField = intent === 'register' && Object.hasOwn(request.body ?? {}, 'referralCode');
    const submittedReferralRaw = hasReferralField && typeof request.body.referralCode === 'string'
      ? request.body.referralCode.trim()
      : '';
    const referralCodeDisplay = intent === 'register'
      ? (hasReferralField ? submittedReferralRaw.toUpperCase() : (form.referralCode ?? ''))
      : '';
    const renderSourceError = (status, message) => {
      const view = { ...form, brand, capabilities, identifierType, authMode: 'code', region };
      const html = intent === 'forgot_password'
        ? renderForgotPasswordForm(view, message, { identifierValue: rawIdentifier })
        : renderLoginForm(view, message, { identifierValue: rawIdentifier, referralCodeValue: referralCodeDisplay });
      return reply.code(status).type('text/html; charset=utf-8').send(html);
    };

    const allowed = intent === 'register'
      ? capabilities.registrationEnabled && capabilities.signUp.identifiers.includes(identifierType) && capabilities.signUp.verify
      : intent === 'login'
        ? capabilities.signIn.methods.some((m) => m.identifier === identifierType && m.verificationCode)
        : Boolean(capabilities.forgotPassword?.[identifierType]);
    if (!allowed || !['email', 'phone'].includes(identifierType)) {
      return renderSourceError(422, '当前认证服务未开启该验证码方式。');
    }

    const normalized = normalizeIdentifier(identifierType, rawIdentifier, region);
    if (!normalized.ok) {
      return renderSourceError(422, normalized.message);
    }

    let referralCode = '';
    let referralSource = 'web_register';
    if (intent === 'register') {
      if (hasReferralField) {
        if (submittedReferralRaw) {
          try {
            referralCode = await assertValidReferralCodeIfPresent(pool, submittedReferralRaw);
            referralSource = referralCode === form.cookieReferralCode ? 'link_cookie' : 'web_register';
          } catch (error) {
            if (error instanceof BillingError && error.code === 'invalid_referral_code') {
              return renderSourceError(422, '邀请码无效或已停用，请核对后重试（若无邀请码请留空）。');
            }
            throw error;
          }
        }
      } else {
        const cookieRef = readReferralCookie(request, sessionKey);
        if (cookieRef) {
          referralCode = cookieRef;
          referralSource = 'link_cookie';
        }
      }
    }

    return sendVerification(request, reply, {
      form, brand, capabilities, intent, identifierType, value: normalized.value, display: rawIdentifier,
      referralCode, referralSource, renderError: renderSourceError,
    });
  });

  async function sendVerification(request, reply, {
    form, brand, capabilities, intent, identifierType, value, display, wikiProof, registrationPassword, passwordNotice,
    referralCode = '', referralSource = 'web_register', renderError,
  }) {
    const interactionEvent = intentToEvent.get(intent);
    const { verifier, state, nonce, authorization } = await buildOidcAttempt(capabilities, brand);
    let flow;
    try {
      flow = await startVerificationCodeFlow({
        issuer,
        authorization,
        interactionEvent,
        identifierType,
        identifierValue: value, registrationPassword,
      });
    } catch (error) {
      if (wikiProof && registrationPassword !== undefined && error instanceof ExperienceError && error.field === 'password') {
        return sendVerification(request, reply, {
          form, brand, capabilities, intent, identifierType, value, display, wikiProof, renderError,
          passwordNotice: '原密码不符合归一（UniHub）的密码规则。请验证邮箱并设置归一（UniHub）密码，AgentWiki 原密码继续有效。',
        });
      }
      return error instanceof ExperienceError ? renderError(error.status, error.message)
        : renderError(502, '暂时无法连接认证服务，请稍后重试。');
    }

    const expiresAt = Date.now() + loginLifetime;
    const verifyCsrf = oidc.randomState();
    const requirePassword = registrationPassword === undefined && (intent === 'forgot_password' || (intent === 'register' && capabilities.signUp.password));
    const secondaryIdentifierType = intent === 'register' && !wikiProof
      ? companionSignUpIdentifier(identifierType, capabilities)
      : null;
    const returnPath = buildPageUrl(
      intent === 'register' ? '/register' : intent === 'forgot_password' ? '/forgot-password' : '/login',
      form,
      { method: identifierType, ...(intent === 'login' ? { mode: 'code' } : {}) },
    );
    const verifyId = saveBoundedEntry(pendingVerification, {
      wikiProof,
      jar: flow.jar,
      authorization,
      verifier,
      state,
      nonce,
      verificationId: flow.verificationId,
      progress: {},
      stage: 'primary_verify',
      secondaryIdentifierType,
      secondary: null,
      secondaryBoundEmail: '',
      interactionEvent,
      intent,
      identifierType,
      identifierValue: value,
      displayIdentifier: display,
      requirePassword,
      passwordPolicy: capabilities.passwordPolicy,
      handoff: form.handoff,
      returnTo: form.returnTo,
      returnPath,
      referralCode,
      referralSource,
      expiresAt,
      sentAt: Date.now(),
    });
    request.session.regenerate();
    request.session.set('verify', { verifyId, csrf: verifyCsrf, expiresAt, intent, returnTo: deviceVerificationReturnTo(form.returnTo) ?? inviteReturnTo(form.returnTo) });
    return reply.type('text/html; charset=utf-8').send(renderCodeVerifyForm({
      brand,
      csrf: verifyCsrf,
      ...verificationActions(form),
      intent,
      identifierType,
      identifierValue: display,
      secondaryIdentifierType,
      requirePassword,
      passwordPolicy: capabilities.passwordPolicy,
      returnPath,
    }, '', passwordNotice ?? '验证码已发送，请注意查收。'));
  }

  function isCreatedRegistration(pending) {
    return pending.intent === 'register' && pending.progress.identified;
  }

  function finishPendingRegistrationLogin(request, reply, sessionVerify, pending, target) {
    // Only the completed email registration from this app can provision a
    // fresh local profile. Confirm the subject's email again at the callback.
    const registeredEmail = pending.identifierType === 'email'
      ? pending.identifierValue
      : (pending.secondaryBoundEmail || undefined);
    const wikiRegistrationEmail = wikiLogin && pending.handoff?.appId === wikiLogin.appId
      && pending.intent === 'register' && registeredEmail ? registeredEmail : undefined;
    pendingVerification.delete(sessionVerify.verifyId);
    request.session.regenerate();
    request.session.set('login', {
      verifier: pending.verifier, state: pending.state, nonce: pending.nonce,
      wikiRegistrationEmail, wikiProof: pending.wikiProof, handoff: pending.handoff, returnTo: pending.returnTo,
      ...(pending.referralCode ? { referralCode: pending.referralCode, referralSource: pending.referralSource } : {}),
      expiresAt: Date.now() + loginLifetime,
    });
    return reply.redirect(target, 303);
  }

  function renderPendingSecondaryBind(reply, {
    brand, csrf, pending, status = 200, message = '', notice = '',
    secondaryIdentifierValue = pending.secondary?.displayIdentifier ?? '',
    conflictLoginUrl = '',
  }) {
    return reply.code(status).type('text/html; charset=utf-8').send(renderSecondaryBindForm({
      brand,
      csrf,
      ...secondaryBindActions(pending),
      primaryIdentifierType: pending.identifierType,
      primaryIdentifierValue: pending.displayIdentifier,
      secondaryIdentifierType: pending.secondaryIdentifierType,
      secondaryIdentifierValue,
      secondaryCodeSent: Boolean(pending.secondary?.verificationId),
      requirePassword: pending.requirePassword,
      registered: isCreatedRegistration(pending),
      conflictLoginUrl,
      region,
    }, message, notice));
  }

  async function resolveSecondaryBindSession(request, reply) {
    reply.header('referrer-policy', 'strict-origin');
    const sessionVerify = request.session.get('verify');
    const pending = sessionVerify?.verifyId ? pendingVerification.get(sessionVerify.verifyId) : null;
    const returnTo = pending?.returnTo ?? sessionVerify?.returnTo;
    const brand = await identityBrand(reply, returnTo);
    if (!brand) return null;
    if (!sessionVerify || !pending || pending.expiresAt <= Date.now()) {
      if (sessionVerify?.verifyId) pendingVerification.delete(sessionVerify.verifyId);
      if (request.query.app_id || request.query.return_to || request.query.portal) {
        const restart = pending?.intent === 'register' && !isCreatedRegistration(pending) ? '/register' : '/login';
        await restartForm(request, reply, restart);
        return null;
      }
      reply.code(410).type('text/html; charset=utf-8')
        .send(renderExpiredVerification(pending?.intent ?? sessionVerify?.intent,
          pending?.returnPath, brand, returnTo ?? undefined));
      return null;
    }
    if (request.body?.csrf !== sessionVerify.csrf ||
        (request.headers.origin && request.headers.origin !== origin.origin)) {
      invalidForm(reply, brand);
      return null;
    }
    if (pending.intent !== 'register' || pending.stage !== 'secondary_bind' || !pending.secondaryIdentifierType) {
      invalidForm(reply, brand);
      return null;
    }
    return { sessionVerify, pending, brand };
  }

  app.post('/auth/code/resend', async (request, reply) => {
    reply.header('referrer-policy', 'strict-origin');
    const sessionVerify = request.session.get('verify');
    const pending = sessionVerify?.verifyId ? pendingVerification.get(sessionVerify.verifyId) : null;
    const returnTo = pending?.returnTo ?? sessionVerify?.returnTo;
    const brand = await identityBrand(reply, returnTo);
    if (!brand) return;
    if (!sessionVerify || !pending || pending.expiresAt <= Date.now()) {
      if (sessionVerify?.verifyId) pendingVerification.delete(sessionVerify.verifyId);
      if (request.query.app_id || request.query.return_to || request.query.portal) {
        const restart = pending?.intent === 'register' && !isCreatedRegistration(pending) ? '/register' : '/login';
        return restartForm(request, reply, restart);
      }
      return reply.code(410).type('text/html; charset=utf-8')
        .send(renderExpiredVerification(pending?.intent ?? sessionVerify?.intent,
          pending?.returnPath, brand, returnTo ?? undefined));
    }
    if (request.body?.csrf !== sessionVerify.csrf ||
        (request.headers.origin && request.headers.origin !== origin.origin)) {
      return invalidForm(reply, brand);
    }
    const renderVerify = (status, message = '', notice = '') => reply.code(status).type('text/html; charset=utf-8')
      .send(renderCodeVerifyForm({
        brand,
        csrf: sessionVerify.csrf,
        ...verificationActions(pending),
        verified: Boolean(pending.progress.verifiedId),
        registered: isCreatedRegistration(pending),
        intent: pending.intent,
        identifierType: pending.identifierType,
        identifierValue: pending.displayIdentifier,
        secondaryIdentifierType: pending.secondaryIdentifierType,
        requirePassword: pending.requirePassword,
        passwordPolicy: pending.passwordPolicy,
        returnPath: isCreatedRegistration(pending) ? buildPageUrl('/login', pending) : pending.returnPath,
      }, message, notice));

    if (pending.progress.verifiedId || pending.busy) return renderVerify(409, '验证码已确认或正在处理，请继续当前流程。');
    if (Date.now() - pending.sentAt < codeResendCooldownMs) {
      return renderVerify(429, '验证码刚刚已发送，请稍候再重新获取。');
    }
    pending.busy = true;
    try {
      const resent = await resendVerificationCode({
        issuer,
        jar: pending.jar,
        interactionEvent: pending.interactionEvent,
        identifierType: pending.identifierType,
        identifierValue: pending.identifierValue,
      });
      pending.verificationId = resent.verificationId;
      pending.sentAt = Date.now();
    } catch (error) {
      return error instanceof ExperienceError ? renderVerify(error.status, error.message)
        : renderVerify(502, '暂时无法连接认证服务，请稍后重试。');
    } finally {
      pending.busy = false;
    }
    return renderVerify(200, '', '新的验证码已发送，请注意查收。');
  });

  app.post('/auth/code/verify', async (request, reply) => {
    reply.header('referrer-policy', 'strict-origin');
    const sessionVerify = request.session.get('verify');
    const pending = sessionVerify?.verifyId ? pendingVerification.get(sessionVerify.verifyId) : null;
    const returnTo = pending?.returnTo ?? sessionVerify?.returnTo;
    const brand = await identityBrand(reply, returnTo);
    if (!brand) return;
    if (!sessionVerify || !pending || pending.expiresAt <= Date.now()) {
      if (sessionVerify?.verifyId) pendingVerification.delete(sessionVerify.verifyId);
      if (request.query.app_id || request.query.return_to || request.query.portal) {
        const restart = pending?.intent === 'register' && !isCreatedRegistration(pending) ? '/register' : '/login';
        return restartForm(request, reply, restart);
      }
      return reply.code(410).type('text/html; charset=utf-8')
        .send(renderExpiredVerification(pending?.intent ?? sessionVerify?.intent,
          pending?.returnPath, brand, returnTo ?? undefined));
    }
    if (request.body?.csrf !== sessionVerify.csrf ||
        (request.headers.origin && request.headers.origin !== origin.origin)) {
      return invalidForm(reply, brand);
    }
    const renderError = (status, message, field = '') => reply.code(status).type('text/html; charset=utf-8')
      .send(renderCodeVerifyForm({
        brand,
        csrf: sessionVerify.csrf,
        ...verificationActions(pending),
        field: pending.requirePassword ? field : '',
        verified: Boolean(pending.progress.verifiedId),
        registered: isCreatedRegistration(pending),
        intent: pending.intent,
        identifierType: pending.identifierType,
        identifierValue: pending.displayIdentifier,
        secondaryIdentifierType: pending.secondaryIdentifierType,
        requirePassword: pending.requirePassword,
        passwordPolicy: pending.passwordPolicy,
        returnPath: isCreatedRegistration(pending) ? buildPageUrl('/login', pending) : pending.returnPath,
      }, message));

    const code = request.body?.code;
    const password = request.body?.password;
    if (pending.stage === 'secondary_bind' && pending.secondaryIdentifierType) {
      return renderPendingSecondaryBind(reply, {
        brand, csrf: sessionVerify.csrf, pending,
        notice: '请完成可选绑定，或直接跳过完成注册。',
      });
    }
    if (pending.busy) return renderError(409, '请求正在处理，请稍候。');
    if (!pending.progress.verifiedId && (typeof code !== 'string' || !code.trim())) {
      return renderError(422, '请输入验证码。');
    }
    if (isCreatedRegistration(pending) && password !== undefined) {
      return renderError(409, '账号已创建，此步骤仅用于继续登录。');
    }
    if (pending.requirePassword && !isCreatedRegistration(pending)) {
      if (typeof password !== 'string' || !password) {
        return renderError(422, pending.intent === 'forgot_password' ? '请输入新密码。' : '请设置登录密码。');
      }
      if (request.body.confirmPassword !== password) {
        return renderError(422, '两次输入的密码不一致，请重新输入。', 'password');
      }
    }

    const shouldOfferSecondaryBind = pending.intent === 'register'
      && !pending.wikiProof
      && Boolean(pending.secondaryIdentifierType)
      && !isCreatedRegistration(pending);

    let result;
    pending.busy = true;
    try {
      if (pending.wikiProof && !await wikiLogin.stillEligible(pending.wikiProof)) {
        pendingVerification.delete(sessionVerify.verifyId);
        return renderError(409, '原 AgentWiki 账号已变更，请重新登录。');
      }
      if (shouldOfferSecondaryBind) {
        await stageRegistrationVerificationFlow({
          issuer,
          jar: pending.jar,
          identifierType: pending.identifierType,
          identifierValue: pending.identifierValue,
          verificationId: pending.verificationId,
          code,
          password: pending.requirePassword ? password : undefined,
          progress: pending.progress,
        });
        pending.stage = 'secondary_bind';
        pending.secondary = null;
        pending.expiresAt = Date.now() + loginLifetime;
        request.session.set('verify', { ...sessionVerify, expiresAt: pending.expiresAt });
        return renderPendingSecondaryBind(reply, {
          brand, csrf: sessionVerify.csrf, pending,
        });
      }
      result = await completeVerificationCodeFlow({
        issuer,
        authorization: pending.authorization,
        callback,
        jar: pending.jar,
        interactionEvent: pending.interactionEvent,
        identifierType: pending.identifierType,
        identifierValue: pending.identifierValue,
        verificationId: pending.verificationId,
        progress: pending.progress,
        code,
        password: pending.requirePassword ? password : undefined,
      });
    } catch (error) {
      return error instanceof ExperienceError ? renderError(error.status, error.message, error.field)
        : renderError(502, '暂时无法连接认证服务，请稍后重试。');
    } finally {
      pending.busy = false;
    }

    if (result.resetComplete) {
      pendingVerification.delete(sessionVerify.verifyId);
      request.session.delete();
      return reply.redirect(buildPageUrl('/login', pending, { reset: '1' }), 303);
    }
    if (result.mfaRequired) {
      const wikiRegistrationEmail = wikiLogin && pending.handoff?.appId === wikiLogin.appId &&
        pending.intent === 'register' && pending.identifierType === 'email' ? pending.identifierValue : undefined;
      pendingVerification.delete(sessionVerify.verifyId);
      const factors = result.mfaRequired.factors.filter((factor) => factor === 'Totp' || factor === 'BackupCode');
      if (!factors.length) {
        return renderError(422, '当前账号已启用暂不支持网页验证的两步认证方式，请联系管理员或改用验证器动态码。');
      }
      const expiresAt = Date.now() + loginLifetime;
      const mfaCsrf = oidc.randomState();
      const mfaId = saveBoundedEntry(pendingMfa, {
        jar: result.mfaRequired.jar, authorization: pending.authorization, wikiRegistrationEmail, wikiProof: pending.wikiProof,
        verifier: pending.verifier, state: pending.state, nonce: pending.nonce,
        handoff: pending.handoff, returnTo: pending.returnTo,
        referralCode: pending.referralCode, referralSource: pending.referralSource,
        factors, expiresAt,
      });
      request.session.regenerate();
      request.session.set('mfa', { mfaId, csrf: mfaCsrf, expiresAt, returnTo: deviceVerificationReturnTo(pending.returnTo) ?? inviteReturnTo(pending.returnTo) });
      return reply.type('text/html; charset=utf-8').send(renderMfaForm({ brand, csrf: mfaCsrf, factors, loginUrl: buildPageUrl('/login', pending), action: authFormAction('/login/mfa', pending) }));
    }
    return finishPendingRegistrationLogin(request, reply, sessionVerify, pending, result.target);
  });

  async function handleSecondaryBindSend(request, reply) {
    const resolved = await resolveSecondaryBindSession(request, reply);
    if (!resolved) return;
    const { sessionVerify, pending, brand } = resolved;
    const targetType = pending.secondaryIdentifierType;
    const targetLabel = targetType === 'phone' ? '手机号' : '邮箱';
    const rawIdentifier = typeof request.body?.identifier === 'string' ? request.body.identifier.trim() : '';

    if (pending.busy) {
      return renderPendingSecondaryBind(reply, {
        brand, csrf: sessionVerify.csrf, pending, status: 409, message: '请求正在处理，请稍候。',
        secondaryIdentifierValue: rawIdentifier,
      });
    }
    if (isCreatedRegistration(pending)) {
      return renderPendingSecondaryBind(reply, {
        brand, csrf: sessionVerify.csrf, pending, status: 409, message: '账号已创建，请点击继续登录。',
      });
    }
    const normalized = normalizeIdentifier(targetType, rawIdentifier, region);
    if (!normalized.ok) {
      return renderPendingSecondaryBind(reply, {
        brand, csrf: sessionVerify.csrf, pending, status: 422, message: normalized.message,
        secondaryIdentifierValue: rawIdentifier,
      });
    }
    if (pending.secondary?.sentAt) {
      const sameTarget = pending.secondary.identifierValue === normalized.value;
      const cooldown = sameTarget ? codeResendCooldownMs : Math.min(codeResendCooldownMs, 10_000);
      if (Date.now() - pending.secondary.sentAt < cooldown) {
        return renderPendingSecondaryBind(reply, {
          brand, csrf: sessionVerify.csrf, pending, status: 429, message: '验证码刚刚已发送，请稍候再重新获取。',
          secondaryIdentifierValue: rawIdentifier,
        });
      }
    }
    if (await isIdentifierTakenInUsers(targetType, normalized.value)) {
      return renderPendingSecondaryBind(reply, {
        brand, csrf: sessionVerify.csrf, pending, status: 409,
        message: `该${targetLabel}已注册过账号，无法重复绑定。如果你之前已用该${targetLabel}注册过，建议直接登录原账号以免创建重复账号；或更换其他${targetLabel} / 暂不绑定。`,
        secondaryIdentifierValue: rawIdentifier,
        conflictLoginUrl: buildPageUrl('/login', pending, { method: targetType }),
      });
    }

    pending.busy = true;
    try {
      const sent = await sendSecondaryRegistrationCode({
        issuer,
        jar: pending.jar,
        identifierType: targetType,
        identifierValue: normalized.value,
      });
      pending.secondary = {
        identifierType: targetType,
        identifierValue: normalized.value,
        displayIdentifier: rawIdentifier,
        verificationId: sent.verificationId,
        sentAt: Date.now(),
      };
    } catch (error) {
      const message = error instanceof ExperienceError ? error.message : '暂时无法连接认证服务，请稍后重试。';
      const status = error instanceof ExperienceError ? error.status : 502;
      return renderPendingSecondaryBind(reply, {
        brand, csrf: sessionVerify.csrf, pending, status, message,
        secondaryIdentifierValue: rawIdentifier,
      });
    } finally {
      pending.busy = false;
    }
    return renderPendingSecondaryBind(reply, {
      brand, csrf: sessionVerify.csrf, pending,
      notice: `验证码已发送至${targetLabel}，请注意查收。`,
    });
  }

  async function handleSecondaryBindResend(request, reply) {
    const resolved = await resolveSecondaryBindSession(request, reply);
    if (!resolved) return;
    const { sessionVerify, pending, brand } = resolved;
    if (pending.busy) {
      return renderPendingSecondaryBind(reply, {
        brand, csrf: sessionVerify.csrf, pending, status: 409, message: '请求正在处理，请稍候。',
      });
    }
    if (!pending.secondary?.verificationId || isCreatedRegistration(pending)) {
      return renderPendingSecondaryBind(reply, {
        brand, csrf: sessionVerify.csrf, pending, status: 409, message: '请先输入待绑定的邮箱或手机号并获取验证码。',
      });
    }
    if (Date.now() - pending.secondary.sentAt < codeResendCooldownMs) {
      return renderPendingSecondaryBind(reply, {
        brand, csrf: sessionVerify.csrf, pending, status: 429, message: '验证码刚刚已发送，请稍候再重新获取。',
      });
    }
    pending.busy = true;
    try {
      const resent = await sendSecondaryRegistrationCode({
        issuer,
        jar: pending.jar,
        identifierType: pending.secondary.identifierType,
        identifierValue: pending.secondary.identifierValue,
      });
      pending.secondary.verificationId = resent.verificationId;
      pending.secondary.sentAt = Date.now();
    } catch (error) {
      const message = error instanceof ExperienceError ? error.message : '暂时无法连接认证服务，请稍后重试。';
      const status = error instanceof ExperienceError ? error.status : 502;
      return renderPendingSecondaryBind(reply, {
        brand, csrf: sessionVerify.csrf, pending, status, message,
      });
    } finally {
      pending.busy = false;
    }
    return renderPendingSecondaryBind(reply, {
      brand, csrf: sessionVerify.csrf, pending,
      notice: '新的验证码已发送，请注意查收。',
    });
  }

  async function handleSecondaryBindChange(request, reply) {
    const resolved = await resolveSecondaryBindSession(request, reply);
    if (!resolved) return;
    const { sessionVerify, pending, brand } = resolved;
    if (pending.busy) {
      return renderPendingSecondaryBind(reply, {
        brand, csrf: sessionVerify.csrf, pending, status: 409, message: '请求正在处理，请稍候。',
      });
    }
    const previousDisplay = pending.secondary?.displayIdentifier ?? '';
    pending.secondary = null;
    return renderPendingSecondaryBind(reply, {
      brand, csrf: sessionVerify.csrf, pending,
      secondaryIdentifierValue: previousDisplay,
    });
  }

  async function handleSecondaryBindConfirm(request, reply) {
    const resolved = await resolveSecondaryBindSession(request, reply);
    if (!resolved) return;
    const { sessionVerify, pending, brand } = resolved;
    const targetType = pending.secondaryIdentifierType;
    const targetLabel = targetType === 'phone' ? '手机号' : '邮箱';
    if (pending.busy) {
      return renderPendingSecondaryBind(reply, {
        brand, csrf: sessionVerify.csrf, pending, status: 409, message: '请求正在处理，请稍候。',
      });
    }
    if (isCreatedRegistration(pending)) {
      return renderPendingSecondaryBind(reply, {
        brand, csrf: sessionVerify.csrf, pending, status: 409, message: '账号已创建，请点击继续登录。',
      });
    }
    if (!pending.secondary?.verificationId) {
      return renderPendingSecondaryBind(reply, {
        brand, csrf: sessionVerify.csrf, pending, status: 409, message: `请先向待绑定的${targetLabel}发送验证码。`,
      });
    }
    const code = request.body?.code;
    if (typeof code !== 'string' || !code.trim()) {
      return renderPendingSecondaryBind(reply, {
        brand, csrf: sessionVerify.csrf, pending, status: 422, message: '请输入验证码。',
      });
    }

    let result;
    pending.busy = true;
    try {
      if (!pending.progress.secondaryBound) {
        if (await isIdentifierTakenInUsers(targetType, pending.secondary.identifierValue)) {
          const conflictingDisplay = pending.secondary.displayIdentifier;
          pending.secondary = null;
          return renderPendingSecondaryBind(reply, {
            brand, csrf: sessionVerify.csrf, pending, status: 409,
            message: `该${targetLabel}已注册过账号，无法重复绑定。如果你之前已用该${targetLabel}注册过，建议直接登录原账号以免创建重复账号；或更换其他${targetLabel} / 暂不绑定。`,
            secondaryIdentifierValue: conflictingDisplay,
            conflictLoginUrl: buildPageUrl('/login', pending, { method: targetType }),
          });
        }
        await bindSecondaryRegistrationContact({
          issuer,
          jar: pending.jar,
          identifierType: targetType,
          identifierValue: pending.secondary.identifierValue,
          verificationId: pending.secondary.verificationId,
          code,
        });
        pending.progress.secondaryBound = true;
        if (targetType === 'email') {
          pending.secondaryBoundEmail = pending.secondary.identifierValue;
        }
      }
      result = await finalizeRegistrationFlow({
        issuer,
        authorization: pending.authorization,
        callback,
        jar: pending.jar,
        identifierType: pending.identifierType,
        progress: pending.progress,
      });
    } catch (error) {
      if (error instanceof ExperienceError && ['user.email_already_in_use', 'user.phone_already_in_use', 'user.identity_already_in_use'].includes(error.code)) {
        const conflictingDisplay = pending.secondary?.displayIdentifier ?? '';
        pending.secondary = null;
        return renderPendingSecondaryBind(reply, {
          brand, csrf: sessionVerify.csrf, pending, status: 409,
          message: `该${targetLabel}已注册过账号，无法重复绑定。如果你之前已用该${targetLabel}注册过，建议直接登录原账号以免创建重复账号；或更换其他${targetLabel} / 暂不绑定。`,
          secondaryIdentifierValue: conflictingDisplay,
          conflictLoginUrl: buildPageUrl('/login', pending, { method: targetType }),
        });
      }
      const message = error instanceof ExperienceError ? error.message : '暂时无法连接认证服务，请稍后重试。';
      const status = error instanceof ExperienceError ? error.status : 502;
      return renderPendingSecondaryBind(reply, {
        brand, csrf: sessionVerify.csrf, pending, status, message,
      });
    } finally {
      pending.busy = false;
    }
    return finishPendingRegistrationLogin(request, reply, sessionVerify, pending, result.target);
  }

  async function handleSecondaryBindSkip(request, reply) {
    const resolved = await resolveSecondaryBindSession(request, reply);
    if (!resolved) return;
    const { sessionVerify, pending, brand } = resolved;
    if (pending.busy) {
      return renderPendingSecondaryBind(reply, {
        brand, csrf: sessionVerify.csrf, pending, status: 409, message: '请求正在处理，请稍候。',
      });
    }
    let result;
    pending.busy = true;
    try {
      result = await finalizeRegistrationFlow({
        issuer,
        authorization: pending.authorization,
        callback,
        jar: pending.jar,
        identifierType: pending.identifierType,
        progress: pending.progress,
      });
    } catch (error) {
      const message = error instanceof ExperienceError ? error.message : '暂时无法连接认证服务，请稍后重试。';
      const status = error instanceof ExperienceError ? error.status : 502;
      return renderPendingSecondaryBind(reply, {
        brand, csrf: sessionVerify.csrf, pending, status, message,
      });
    } finally {
      pending.busy = false;
    }
    return finishPendingRegistrationLogin(request, reply, sessionVerify, pending, result.target);
  }

  // Canonical paths live under /register/bind/* so reverse proxies reserving /auth/* for the
  // operator Logto console never intercept public registration forms; /auth/register/bind/*
  // aliases are kept for backward compatibility.
  for (const prefix of ['/register/bind', '/auth/register/bind']) {
    app.post(`${prefix}/send`, handleSecondaryBindSend);
    app.post(`${prefix}/resend`, handleSecondaryBindResend);
    app.post(`${prefix}/change`, handleSecondaryBindChange);
    app.post(`${prefix}/confirm`, handleSecondaryBindConfirm);
    app.post(`${prefix}/skip`, handleSecondaryBindSkip);
  }

  app.post('/login/mfa', async (request, reply) => {
    reply.header('referrer-policy', 'strict-origin');
    const sessionMfa = request.session.get('mfa');
    const pending = sessionMfa?.mfaId ? pendingMfa.get(sessionMfa.mfaId) : null;
    const returnTo = pending?.returnTo ?? sessionMfa?.returnTo;
    const brand = await identityBrand(reply, returnTo);
    if (!brand) return;
    if (!sessionMfa || !pending || pending.expiresAt <= Date.now()) {
      if (sessionMfa?.mfaId) pendingMfa.delete(sessionMfa.mfaId);
      return restartForm(request, reply, '/login', pending ?? { returnTo: returnTo ?? '/' });
    }
    if (request.body?.csrf !== sessionMfa.csrf ||
        (request.headers.origin && request.headers.origin !== origin.origin)) {
      return invalidForm(reply, brand);
    }
    const { factor, code } = request.body;
    if (!pending.factors.includes(factor)) {
      return invalidForm(reply, brand);
    }
    const renderError = (status, message) => reply.code(status).type('text/html; charset=utf-8')
      .send(renderMfaForm({ brand, csrf: sessionMfa.csrf, factors: pending.factors, loginUrl: buildPageUrl('/login', pending), action: authFormAction('/login/mfa', pending) }, message));
    if (typeof code !== 'string' || !code.trim()) {
      return renderError(422, '请输入两步验证码。');
    }
    let result;
    try {
      result = await verifyMfaWithLogto({
        issuer, authorization: pending.authorization, callback, jar: pending.jar, factor, code,
      });
    } catch (error) {
      return error instanceof ExperienceError ? renderError(error.status, error.message)
        : renderError(502, '暂时无法连接认证服务，请稍后重试。');
    }
    pendingMfa.delete(sessionMfa.mfaId);
    request.session.regenerate();
    request.session.set('login', {
      verifier: pending.verifier, state: pending.state, nonce: pending.nonce,
      wikiRegistrationEmail: pending.wikiRegistrationEmail, wikiProof: pending.wikiProof,
      handoff: pending.handoff, returnTo: pending.returnTo,
      ...(pending.referralCode ? { referralCode: pending.referralCode, referralSource: pending.referralSource } : {}),
      expiresAt: Date.now() + loginLifetime,
    });
    return reply.redirect(result.target, 303);
  });

  app.get('/auth/callback', async (request, reply) => {
    const attempt = request.session.get('login');
    const brand = await identityBrand(reply, attempt?.returnTo);
    if (!brand) return;
    const responseUrl = new URL(callback);
    responseUrl.search = new URL(request.url, origin).search;
    const states = responseUrl.searchParams.getAll('state');
    const previous = request.session.get('completedAppLogin');
    if (!attempt && states.length === 1 && states[0] === previous?.state && previous.expiresAt > Date.now()) {
      return reply.redirect(buildPageUrl('/login', previous), 303);
    }
    const failed = () => {
      if (brand === deviceBrand || (states.length === 1 && isDeviceCallbackState(sessionKey, deviceAppId, states[0]))) {
        return reply.code(400).type('text/html').send(renderDeviceResult('此登录回调已失效。请返回犇马查看登录状态，需要时重新登录。'));
      }
      const matchesApp = attempt?.handoff && states.length === 1 && states[0] === attempt.state;
      return reply.redirect(matchesApp ? buildPageUrl('/login', attempt) : '/?login=failed', 303);
    };
    if (!attempt || Date.now() >= attempt.expiresAt || states.length !== 1 || states[0] !== attempt.state) {
      return failed();
    }

    request.session.regenerate();
    let claims;
    let verifiedEmail;
    let oidcTokens = null;
    try {
      const response = await oidc.authorizationCodeGrant(client, responseUrl, {
        pkceCodeVerifier: attempt.verifier,
        expectedState: attempt.state,
        expectedNonce: attempt.nonce,
      });
      claims = response.claims();
      oidcTokens = extractOidcTokens(response);
      if ((attempt.wikiProof || attempt.wikiRegistrationEmail) && claims?.sub) {
        const profile = await oidc.fetchUserInfo(client, response.access_token, claims.sub);
        if (profile.email_verified === true && typeof profile.email === 'string') verifiedEmail = profile.email.toLowerCase();
      }
    } catch {
      return failed();
    }

    if (!claims || claims.iss !== issuer.href || typeof claims.sub !== 'string' || !claims.sub || claims.sub.includes('\0')) {
      return failed();
    }
    const proof = attempt.wikiProof;
    if (proof && (!wikiLogin || attempt.handoff?.appId !== wikiLogin.appId ||
        verifiedEmail !== proof.sourceEmail.toLowerCase() || !await wikiLogin.stillEligible(proof))) {
      return failed();
    }
    const rawName = [claims.name, claims.username, claims.preferred_username].find(v => typeof v === 'string' && v.trim());
    const rawUsername = [claims.username, claims.preferred_username].find(v => typeof v === 'string' && v.trim()) ?? '';
    const phone = typeof claims.phone_number === 'string' ? claims.phone_number : '';
    const encryptedOidcTokens = oidcTokens?.accessToken
      ? sealSessionOidcTokens(sessionKey, { ...oidcTokens, username: rawUsername })
      : null;
    const sessionId = await createSession(pool, {
      issuer: claims.iss, subject: claims.sub, name: rawName ?? '', email: verifiedEmail ?? claims.email ?? '', phone,
      fallbackName: verifiedEmail || claims.email || maskPhoneDisplay(phone) || '', wikiProof: proof && { ...proof, appId: wikiLogin.appId },
      csrf: oidc.randomState(), lifetime: sessionLifetime, encryptedOidcTokens,
      referralCode: attempt.referralCode ?? '',
      referralSource: attempt.referralSource ?? 'web_register',
    });
    if (attempt.referralCode || readReferralCookie(request, sessionKey)) {
      reply.header('set-cookie', buildClearReferralCookie(origin.protocol === 'https:'));
    }
    request.session.set('sessionId', sessionId);
    if (wikiLogin && attempt.handoff?.appId === wikiLogin.appId) {
      // A browser refresh after the OIDC callback may only restart navigation.
      // Neither a credential nor a new login session is issued from this receipt.
      request.session.set('completedAppLogin', {
        state: attempt.state, handoff: attempt.handoff, expiresAt: Date.now() + loginLifetime,
      });
      if (verifiedEmail && verifiedEmail === attempt.wikiRegistrationEmail?.toLowerCase()) {
        request.session.set('wikiRegistration', { appId: wikiLogin.appId, email: verifiedEmail });
      }
    }
    if (!attempt.handoff) return reply.redirect(attempt.returnTo ?? '/', 303);
    const target = await issueAppLogin(pool, sessionId, attempt.handoff, request.session.get('wikiRegistration'));
    return target ? reply.redirect(target, 303) : reply.code(400).send({ error: 'invalid_app_login' });
  });

  app.post('/logout', async (request, reply) => {
    const session = await readSession(pool, request.session.get('sessionId'));
    if (!session) return reply.redirect('/', 303);
    if (request.body?.csrf !== session.csrf) return reply.code(403).send({ error: 'invalid_request' });

    await revokeSession(pool, session.id);
    request.session.delete();
    return reply.redirect('/', 303);
  });

  return app;
}
