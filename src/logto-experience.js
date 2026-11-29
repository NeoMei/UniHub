import { CookieJar } from 'tough-cookie';

export class ExperienceError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function upstreamError() {
  return new ExperienceError(502, '暂时无法连接认证服务，请稍后重试。');
}

async function checkResult(response, registering, mfa = false) {
  if (response.ok) return;
  const { code } = await response.json().catch(() => ({}));
  if (response.status === 429 || code?.startsWith('session.verification_blocked')) {
    throw new ExperienceError(429, '尝试次数过多，请稍后再试。');
  }
  if (['user.username_already_in_use', 'user.identity_already_in_use'].includes(code)) {
    throw new ExperienceError(422, '该用户名已被使用。');
  }
  if (response.status >= 400 && response.status < 500) {
    if (mfa) throw new ExperienceError(422, '两步验证码或备用码无效，请重试。');
    throw new ExperienceError(422, registering ? '注册未完成，请检查用户名和密码是否符合要求。' : '登录未完成，请检查用户名和密码。');
  }
  throw upstreamError();
}

function createClient(issuer, jar) {
  const signal = AbortSignal.timeout(15000);
  const endpoint = new URL('/api/experience', issuer);
  async function send(url, method = 'GET', payload) {
    if (url.origin !== issuer.origin || url.username || url.password) throw upstreamError();
    const headers = { cookie: await jar.getCookieString(url.href) };
    if (payload !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(url, { method, headers, signal, redirect: 'manual', body: JSON.stringify(payload) });
    for (const cookie of response.headers.getSetCookie()) await jar.setCookie(cookie, url.href);
    return response;
  }
  async function api(method, path, data, registering = false, mfa = false) {
    const response = await send(new URL(endpoint.href + path), method, data);
    await checkResult(response, registering, mfa);
    return response;
  }
  return { send, api, endpoint };
}

async function finishInteraction({ issuer, authorization, callback, send, registering }, submitted) {
  async function resumeAuthorization(response) {
    const { redirectTo } = await response.json();
    const resume = new URL(redirectTo, issuer.origin);
    if (resume.origin !== issuer.origin || !resume.pathname.startsWith(authorization.pathname + '/')) throw upstreamError();
    const result = await send(resume);
    const location = result.headers.get('location');
    if (!location || ![302, 303].includes(result.status)) throw upstreamError();
    return new URL(location, issuer.origin);
  }
  let target = await resumeAuthorization(submitted);
  const clientId = authorization.searchParams.get('client_id');
  if (target.origin === issuer.origin && target.pathname === '/consent' && target.searchParams.get('app_id') === clientId) {
    const consent = new URL('/api/interaction/consent', issuer);
    const info = await send(consent);
    if (!info.ok) throw upstreamError();
    const consentData = await info.json().catch(() => null);
    const { application, redirectUri, missingOIDCScope = [], missingResourceScopes = [], organizations = [] } = consentData ?? {};
    if (!consentData || application?.id !== clientId || redirectUri !== callback.href ||
        !Array.isArray(organizations) || organizations.length ||
        !Array.isArray(missingResourceScopes) || missingResourceScopes.length ||
        !Array.isArray(missingOIDCScope) || !missingOIDCScope.every((scope) => ['openid', 'profile', 'email'].includes(scope))) {
      throw upstreamError();
    }
    const grant = await send(consent, 'POST', {});
    await checkResult(grant, registering);
    target = await resumeAuthorization(grant);
  }
  if (target.origin !== callback.origin || target.pathname !== callback.pathname || target.username || target.password ||
      target.hash || target.searchParams.getAll('state').length !== 1 ||
      target.searchParams.get('state') !== authorization.searchParams.get('state') ||
      target.searchParams.getAll('code').length !== 1 || !target.searchParams.get('code')) throw upstreamError();
  return target.pathname + target.search;
}

// The jar belongs to one authentication flow. The browser receives only UniHub cookies.
export async function authenticateWithLogto({ issuer, authorization, callback, registering, username, password }) {
  const jar = new CookieJar();
  const { send, api, endpoint } = createClient(issuer, jar);

  const start = await send(authorization);
  const page = new URL(start.headers.get('location') ?? '', issuer.origin);
  if (![302, 303].includes(start.status) || page.origin !== issuer.origin || page.pathname !== '/sign-in') {
    throw upstreamError();
  }
  await api('PUT', '', { interactionEvent: registering ? 'Register' : 'SignIn' }, registering);
  const verification = await api('POST', registering ? '/verification/new-password-identity' : '/verification/password', {
    identifier: { type: 'username', value: username }, password,
  }, registering);
  const { verificationId } = await verification.json();
  if (!verificationId || typeof verificationId !== 'string') throw upstreamError();
  await api('POST', '/identification', { verificationId }, registering);
  const submitted = await send(new URL(endpoint.href + '/submit'), 'POST');
  if (submitted.status === 403 && !registering) {
    const body = await submitted.json().catch(() => null);
    if (body?.code === 'session.mfa.require_mfa_verification') {
      const factors = Array.isArray(body?.data?.availableFactors) ? body.data.availableFactors : [];
      return { mfaRequired: { factors, jar } };
    }
    throw new ExperienceError(422, '登录未完成，请检查用户名和密码。');
  }
  await checkResult(submitted, registering);
  return { target: await finishInteraction({ issuer, authorization, callback, send, registering }, submitted) };
}

const mfaRoutes = new Map([
  ['Totp', '/verification/totp/verify'],
  ['BackupCode', '/verification/backup-code/verify'],
]);

export async function verifyMfaWithLogto({ issuer, authorization, callback, jar, factor, code }) {
  const path = mfaRoutes.get(factor);
  if (!path || typeof code !== 'string' || !code.trim()) {
    throw new ExperienceError(422, '请选择两步验证方式并输入验证码。');
  }
  const { send, api } = createClient(issuer, jar);
  await api('POST', path, { code: code.trim() }, false, true);
  const submitted = await api('POST', '/submit', undefined, false, true);
  return { target: await finishInteraction({ issuer, authorization, callback, send, registering: false }, submitted) };
}
