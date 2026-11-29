import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import secureSession from '@fastify/secure-session';
import fastify from 'fastify';
import * as oidc from 'openid-client';
import { accountContext, registerAccountRoutes } from './accounts.js';
import { issueAppLogin, readAppLogin, registerAppRoutes } from './apps.js';
import { registerCommerceRoutes } from './commerce/index.js';
import { registerBillingRoutes } from './billing/index.js';
import { registerGatewayBillingRoutes } from './gateway/billing-v1.js';
import { registerGatewayKeyRoutes } from './gateway/keys.js';
import { portalDestination, registerAdminPortals } from './integrations/admin-portals.js';
import { registerAdminIntegrationRoutes } from './integrations/admin.js';
import { registerPaymentRoutes } from './payments/index.js';
import { migrateDatabase } from './database.js';
import { createSession, readSession, revokeSession } from './identity.js';
import { authenticateWithLogto, ExperienceError } from './logto-experience.js';
import { renderLoginForm, renderPortal, renderPortalMain } from './portal.js';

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
function renderSsrFallbackShell(context, failed) {
  return `<div id="root">${renderPortalMain(context, failed)}</div>`;
}

export async function buildApp({
  origin, issuer, clientId, clientSecret, sessionKey, pool, region, currency, operatorSubjects = new Set(),
  paymentConfig = {}, gatewayServiceToken = '', allowedGatewayVersions, fxRates = null, lagoConfig = {},
  routerAdminConfig = {},
}) {
  await migrateDatabase(pool, region, currency);
  const execution = [oidc.enableNonRepudiationChecks];
  if (issuer.protocol === 'http:') execution.push(oidc.allowInsecureRequests);
  const client = await oidc.discovery(issuer, clientId, clientSecret, oidc.ClientSecretBasic(clientSecret), {
    execute: execution,
  });
  const callback = new URL('/auth/callback', origin);
  const stylesheet = await readFile(new URL('./portal.css', import.meta.url), 'utf8');
  const app = fastify({
    logger: true, logController: new fastify.LogController({ disableRequestLogging: true }), bodyLimit: 4096,
  });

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
  async function requireSession(request, reply) {
    request.auth = await readUserSession(request);
    if (!request.auth) return reply.code(401).send({ error: 'login_required' });
  }

  async function verifyCsrf(request, reply) {
    const token = request.headers['x-csrf-token'] ?? request.body?.csrf;
    if (token !== request.auth.csrf) return reply.code(403).send({ error: 'invalid_request' });
  }

  app.decorateRequest('auth', null);
  const auth = { preHandler: requireSession };
  const write = { preHandler: [requireSession, verifyCsrf] };
  const isPlatformOperator = (session) => session.issuer === issuer.href && operatorSubjects.has(session.subject);
  registerAdminPortals(app, auth, readUserSession, isPlatformOperator);
  registerAccountRoutes(app, pool, auth, write, {
    isPlatformOperator,
    region,
    currency,
    allowSandboxSettle: paymentConfig?.allowSandboxSettle !== false,
  });
  registerAppRoutes(app, pool, auth, write, isPlatformOperator);
  registerCommerceRoutes(app, pool, auth, write, isPlatformOperator, { region, currency });
  registerPaymentRoutes(app, pool, auth, write, { region, currency, paymentConfig });
  registerBillingRoutes(app, pool, auth, write, isPlatformOperator, { region, currency, lagoConfig });
  registerGatewayKeyRoutes(app, pool, auth, write, { region, currency, routerAdminConfig });
  registerGatewayBillingRoutes(app, pool, { region, currency, gatewayServiceToken, allowedGatewayVersions, fxRates });
  registerAdminIntegrationRoutes(app, pool, auth, write, isPlatformOperator, { region, currency, lagoConfig });

  async function serveSpaOrPortal(request, reply) {
    const session = await readSession(pool, request.session.get('sessionId'));
    const context = session ? await accountContext(pool, session) : null;
    const failed = request.query?.login === 'failed';
    try {
      const html = await readFile(path.join(webDistDir, 'index.html'), 'utf8');
      const withShell = html.replace('<div id="root"></div>', renderSsrFallbackShell(context, failed));
      return reply.type('text/html; charset=utf-8').send(withShell);
    } catch {
      return reply.type('text/html; charset=utf-8').send(renderPortal(context, failed));
    }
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
  for (const spaPath of ['/docs', '/about', '/brand', '/handoff', '/invite/:token', '/console', '/console/*', '/admin', '/admin/*']) {
    app.get(spaPath, serveSpaOrPortal);
  }
  app.get('/portal.css', async (_request, reply) => reply.type('text/css; charset=utf-8').send(stylesheet));
  app.get('/health', async () => ({ status: 'ok', region, currency }));

  async function openLogin(request, reply) {
    reply.header('referrer-policy', 'strict-origin');
    const returnTo = portalDestination(request.query.portal);
    const appParameters = ['app_id', 'redirect_uri', 'state'].some((key) => Object.hasOwn(request.query, key));
    const handoff = appParameters ? await readAppLogin(pool, request.query) : null;
    if (appParameters && !handoff) return reply.code(400).send({ error: 'invalid_app_login' });

    const session = await readSession(pool, request.session.get('sessionId'));
    if (session) {
      if (!handoff) return reply.redirect(returnTo);
      const target = await issueAppLogin(pool, session.id, handoff);
      return target ? reply.redirect(target, 303) : reply.code(400).send({ error: 'invalid_app_login' });
    }

    const form = { registering: request.routeOptions.url === '/register', csrf: oidc.randomState(),
      handoff, returnTo, expiresAt: Date.now() + loginLifetime };
    request.session.regenerate();
    request.session.set('form', form);
    return reply.type('text/html; charset=utf-8').send(renderLoginForm(form));
  }

  async function submitLogin(request, reply) {
    reply.header('referrer-policy', 'strict-origin');
    const form = request.session.get('form');
    const registering = request.routeOptions.url === '/register';
    if (!form || form.expiresAt <= Date.now()) {
      return reply.redirect(registering ? '/register' : '/login', 303);
    }
    if (form.registering !== registering || request.body?.csrf !== form.csrf ||
        (request.headers.origin && request.headers.origin !== origin.origin)) {
      return reply.code(403).send({ error: 'invalid_request' });
    }
    const { username, password } = request.body;
    const renderError = (status, message) => reply.code(status).type('text/html; charset=utf-8').send(renderLoginForm(form, message));
    if (typeof username !== 'string' || !username.trim() || typeof password !== 'string' || !password) {
      return renderError(422, '请输入用户名和密码。');
    }
    const verifier = oidc.randomPKCECodeVerifier();
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const authorization = oidc.buildAuthorizationUrl(client, {
      redirect_uri: callback.href, scope: 'openid profile email', response_mode: 'query',
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256', state, nonce,
    });
    let target;
    try {
      target = await authenticateWithLogto({ issuer, authorization, callback, registering, username: username.trim(), password });
    } catch (error) {
      return error instanceof ExperienceError ? renderError(error.status, error.message)
        : renderError(502, '暂时无法连接认证服务，请稍后重试。');
    }
    request.session.regenerate();
    request.session.set('login', { verifier, state, nonce, handoff: form.handoff, returnTo: form.returnTo,
      expiresAt: Date.now() + loginLifetime });
    return reply.redirect(target, 303);
  }
  for (const path of ['/login', '/register']) {
    app.get(path, openLogin);
    app.post(path, submitLogin);
  }

  app.get('/auth/callback', async (request, reply) => {
    const attempt = request.session.get('login');
    const responseUrl = new URL(callback);
    responseUrl.search = new URL(request.url, origin).search;
    const states = responseUrl.searchParams.getAll('state');
    if (!attempt || Date.now() >= attempt.expiresAt || states.length !== 1 || states[0] !== attempt.state) {
      return reply.redirect('/?login=failed', 303);
    }

    request.session.regenerate();
    let claims;
    try {
      const response = await oidc.authorizationCodeGrant(client, responseUrl, {
        pkceCodeVerifier: attempt.verifier,
        expectedState: attempt.state,
        expectedNonce: attempt.nonce,
      });
      claims = response.claims();
    } catch {
      return reply.redirect('/?login=failed', 303);
    }

    if (!claims || claims.iss !== issuer.href || typeof claims.sub !== 'string' || !claims.sub || claims.sub.includes('\0')) {
      return reply.redirect('/?login=failed', 303);
    }
    const sessionId = await createSession(pool, {
      issuer: claims.iss,
      subject: claims.sub,
      name: typeof claims.name === 'string' ? claims.name.replaceAll('\0', '').slice(0, 160) : '',
      email: typeof claims.email === 'string' ? claims.email.replaceAll('\0', '').slice(0, 254) : '',
      csrf: oidc.randomState(),
      lifetime: sessionLifetime,
    });
    request.session.set('sessionId', sessionId);
    if (!attempt.handoff) return reply.redirect(attempt.returnTo ?? '/', 303);
    const target = await issueAppLogin(pool, sessionId, attempt.handoff);
    return target ? reply.redirect(target, 303) : reply.redirect('/?login=failed', 303);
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
