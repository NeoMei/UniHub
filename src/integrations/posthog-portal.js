import { createHash, randomBytes } from 'node:crypto';
import { internalOrigin } from '../monitoring/protocol.js';
import { isUuid } from '../uuid.js';

const host = 'analytics.quukk.com';
const service = 'http://127.0.0.1:18441';
const proofCookie = '__Host-posthog-proof';
const digest = value => createHash('sha256').update(value).digest('base64url');
const random = () => randomBytes(32).toString('base64url');
const valid = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);

export function readPostHogConfig(env) {
  const { POSTHOG_OWNER_USER_ID: userId, POSTHOG_OWNER_EMAIL: email, POSTHOG_SERVICE_PASSWORD: password } = env;
  if (!userId && !email && !password) return null;
  if (!isUuid(userId) || !/^\S+@\S+$/.test(email ?? '') || !password || password.length < 32 || password.length > 72) {
    throw new Error('PostHog requires an owner ID, email and independent service password');
  }
  return { userId, email: email.toLowerCase(), password, service: internalOrigin(env.POSTHOG_INTERNAL_ORIGIN, service) };
}

// Never accept an upstream URL, an email or an account selector from the browser.
export async function nativeLogin(config, fetchImpl, timeout = 12000) {
  const response = await fetchImpl((config.service ?? service) + '/api/login/', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeout),
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-Proto': 'https' },
    body: JSON.stringify({ email: config.email, password: config.password }),
  });
  await response.body?.cancel();
  if (!response.ok) return null;
  const cookies = response.headers.getSetCookie().filter(c => /^(sessionid|posthog_csrftoken)=/.test(c));
  const nativeCookie = cookies.find(c => c.startsWith('sessionid='));
  if (!nativeCookie || !/;\s*httponly\b/i.test(nativeCookie)) return null;
  const session = nativeCookie.split(';')[0].slice('sessionid='.length);
  if (!session || cookies.some(c => /;\s*domain=/i.test(c))) return null;
  return { key: digest(session), cookies: cookies.map(c => /;\s*secure\b/i.test(c) ? c : c + '; Secure') };
}

export function registerPostHogPortal(app, { config, origin, readUserSession, byId, isPlatformOperator, fetchImpl = fetch }) {
  if (!config) return;
  // Single UniHub instance. A restart invalidates outstanding handoffs and console grants.
  const grants = new Map();
  const codes = new Map();
  const authorized = s => s && isPlatformOperator(s) && s.userId === config.userId && s.email?.toLowerCase() === config.email;
  function store(map, key, value, ttl) {
    for (const [k, v] of map) if (v.expires <= Date.now()) map.delete(k);
    if (map.size >= 256) map.delete(map.keys().next().value);
    map.set(key, { ...value, expires: Date.now() + ttl });
  }
  function fromIngress(req, reply) {
    if (req.headers.host !== host || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.ip)) {
      return reply.code(404).send();
    }
  }
  const local = { preHandler: async (req, reply) => fromIngress(req, reply), exposeHeadRoute: false };
  app.get('/internal/posthog/start', local, async (_, reply) => {
    const proof = random();
    reply.setCookie(proofCookie, proof, { path: '/', httpOnly: true, secure: true, sameSite: 'lax', maxAge: 180 });
    return reply.redirect(new URL('/posthog?challenge=' + digest(proof), origin).href, 303);
  });
  app.get('/posthog', { exposeHeadRoute: false }, async (req, reply) => {
    const session = await readUserSession(req);
    if (!session) return reply.redirect('/login?portal=posthog', 303);
    if (!authorized(session)) return reply.code(403).send({ error: 'posthog_operator_required' });
    const { challenge } = req.query;
    if (challenge === undefined) return reply.redirect('https://' + host + '/_unihub/start', 303);
    if (!valid(challenge)) return reply.code(400).send({ error: 'invalid_challenge' });
    const code = random();
    store(codes, digest(code), { challenge, sessionId: session.id }, 60000);
    return reply.redirect('https://' + host + '/_unihub/finish?code=' + code, 303);
  });
  app.get('/internal/posthog/finish', local, async (req, reply) => {
    const { code } = req.query;
    const proof = req.cookies[proofCookie];
    const ticket = valid(code) && codes.get(digest(code));
    if (!ticket || ticket.expires <= Date.now() || !valid(proof) || ticket.challenge !== digest(proof)) {
      return reply.code(403).send({ error: 'invalid_posthog_handoff' });
    }
    codes.delete(digest(code));
    reply.clearCookie(proofCookie, { path: '/', secure: true, httpOnly: true, sameSite: 'lax' });
    if (!authorized(await byId(ticket.sessionId))) return reply.code(403).send();
    const login = await nativeLogin(config, fetchImpl).catch(() => null);
    if (!login) return reply.code(502).send({ error: 'posthog_login_failed' });
    store(grants, login.key, { sessionId: ticket.sessionId }, 8 * 3600000);
    for (const cookie of login.cookies) reply.header('set-cookie', cookie);
    return reply.redirect('/', 303);
  });
  // Nginx asks on console requests only. Device ingestion never receives an admin session.
  app.get('/internal/posthog/check', local, async (req, reply) => {
    const grant = req.cookies.sessionid && grants.get(digest(req.cookies.sessionid));
    if (!grant || grant.expires <= Date.now() || !authorized(await byId(grant.sessionId))) {
      return reply.code(401).send();
    }
    return reply.code(204).send();
  });
}
