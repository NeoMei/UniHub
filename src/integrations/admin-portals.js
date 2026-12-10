import { isOperatorPath } from './operator-paths.js';

const portals = new Set(['llmrouter', 'apirouter', 'auth', 'paylab']);

export function portalDestination(name) {
  if (typeof name !== 'string') return '/';
  const path = '/' + name;
  return portals.has(name) || isOperatorPath(path) ? path : '/';
}

function loginRequired(request, reply, name) {
  reply.header('cache-control', 'no-store');
  if (portals.has(name) && request.headers['sec-fetch-mode'] === 'navigate' &&
      request.headers['sec-fetch-dest'] === 'document') {
    return reply.redirect(`/login?portal=${name}`, 303);
  }
  return reply.code(401).send({ error: 'login_required' });
}

export function registerAdminPortals(app, auth, readUserSession, isPlatformOperator, { apiRouterPublicOrigin = 'https://apirouter.quukk.com' } = {}) {
  app.get('/internal/portals/operator', auth, async (request, reply) =>
    isPlatformOperator(request.auth)
      ? reply.header('x-unihub-operator-subject', Buffer.from(request.auth.subject).toString('base64url')).code(204).send()
      : reply.code(403).send({ error: 'forbidden' }));
  app.get('/internal/portals/login', async (request, reply) => {
    const name = String(request.headers['x-original-uri'] ?? '').split(/[/?]/)[1];
    return loginRequired(request, reply, name);
  });
  async function wanliu(request, reply) {
    const session = await readUserSession(request);
    if (!session) return loginRequired(request, reply, 'llmrouter');
    if (!isPlatformOperator(session)) return reply.code(403).send({ error: 'forbidden' });
    return reply.header('cache-control', 'no-store')
      .header('referrer-policy', 'no-referrer')
      .redirect('https://llmrouter.quukk.com/operator-console', 303);
  }
  async function apirouter(request, reply) {
    const session = await readUserSession(request);
    if (!session) return loginRequired(request, reply, 'apirouter');
    if (!isPlatformOperator(session)) return reply.code(403).send({ error: 'forbidden' });
    const targetOrigin = String(apiRouterPublicOrigin || 'https://apirouter.quukk.com').replace(/\/+$/, '');
    return reply.header('cache-control', 'no-store')
      .header('referrer-policy', 'no-referrer')
      .redirect(`${targetOrigin}/operator-console`, 303);
  }
  app.get('/llmrouter', wanliu);
  app.get('/llmrouter/', wanliu);
  app.get('/apirouter', apirouter);
  app.get('/apirouter/', apirouter);
}
