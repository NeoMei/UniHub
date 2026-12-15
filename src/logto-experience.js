import { CookieJar } from 'tough-cookie';

const ALLOWED_IDENTIFIERS = new Set(['username', 'email', 'phone']);
const ALLOWED_CONSENT_SCOPES = new Set(['openid', 'profile', 'email', 'phone']);
const SIGN_IN_EXP_TTL_MS = 30_000;
const signInExpCache = new Map();

export class ExperienceError extends Error {
  constructor(status, message, code = '', field = '', issues = []) {
    super(message);
    this.status = status;
    this.code = code;
    this.field = field;
    this.issues = issues;
  }
}

function upstreamError() {
  return new ExperienceError(502, '暂时无法连接认证服务，请稍后重试。');
}

export function clearSignInExperienceCache() {
  signInExpCache.clear();
}

export function defaultSignInExperience() {
  return {
    signInMode: 'SignInAndRegister',
    registrationEnabled: true,
    signUp: {
      identifiers: ['username'],
      password: true,
      verify: false,
    },
    signIn: {
      methods: [{ identifier: 'username', password: true, verificationCode: false }],
    },
    forgotPassword: {
      email: false,
      phone: false,
    },
    passwordPolicy: {
      minLength: 8,
      maxLength: 256,
      characterTypesMin: 1,
      rejectSequences: true,
      rejectPwned: true,
      rejectUserInfo: true,
    },
    usernamePolicy: {
      minLength: 1,
      maxLength: 128,
      allowedChars: { lowercase: true, uppercase: true, numbers: true, underscore: true },
    },
  };
}

export function normalizeSignInExperience(raw) {
  const defaults = defaultSignInExperience();
  if (!raw || typeof raw !== 'object') return defaults;

  const signInMode = ['SignInAndRegister', 'SignIn', 'Register'].includes(raw.signInMode)
    ? raw.signInMode
    : defaults.signInMode;

  const rawSignUpIds = Array.isArray(raw.signUp?.identifiers)
    ? raw.signUp.identifiers.filter((id) => ALLOWED_IDENTIFIERS.has(id))
    : [];
  const signUpIdentifiers = rawSignUpIds.length ? [...new Set(rawSignUpIds)] : defaults.signUp.identifiers;

  const rawMethods = Array.isArray(raw.signIn?.methods)
    ? raw.signIn.methods
      .filter((m) => m && ALLOWED_IDENTIFIERS.has(m.identifier) && (m.password || m.verificationCode))
      .map((m) => ({
        identifier: m.identifier,
        password: Boolean(m.password),
        verificationCode: Boolean(m.verificationCode),
      }))
    : [];
  const filteredMethods = !signUpIdentifiers.includes('username') && rawMethods.some((m) => m.identifier !== 'username')
    ? rawMethods.filter((m) => m.identifier !== 'username')
    : rawMethods;
  const signInMethods = filteredMethods.length ? filteredMethods : defaults.signIn.methods;

  const minLen = Number(raw.passwordPolicy?.length?.min);
  const maxLen = Number(raw.passwordPolicy?.length?.max);
  const charTypes = Number(raw.passwordPolicy?.characterTypes?.min);
  const uMin = Number(raw.usernamePolicy?.minLength);
  const uMax = Number(raw.usernamePolicy?.maxLength);

  return {
    signInMode,
    registrationEnabled: signInMode !== 'SignIn',
    signUp: {
      identifiers: signUpIdentifiers,
      password: typeof raw.signUp?.password === 'boolean' ? raw.signUp.password : defaults.signUp.password,
      verify: typeof raw.signUp?.verify === 'boolean' ? raw.signUp.verify : defaults.signUp.verify,
    },
    signIn: {
      methods: signInMethods,
    },
    forgotPassword: {
      email: Boolean(raw.forgotPassword?.email),
      phone: Boolean(raw.forgotPassword?.phone),
    },
    passwordPolicy: {
      minLength: Number.isInteger(minLen) && minLen > 0 ? minLen : defaults.passwordPolicy.minLength,
      maxLength: Number.isInteger(maxLen) && maxLen > 0 ? maxLen : defaults.passwordPolicy.maxLength,
      characterTypesMin: Number.isInteger(charTypes) && charTypes > 0 ? charTypes : defaults.passwordPolicy.characterTypesMin,
      rejectSequences: raw.passwordPolicy?.rejects?.repetitionAndSequence !== false,
      rejectPwned: raw.passwordPolicy?.rejects?.pwned !== false,
      rejectUserInfo: raw.passwordPolicy?.rejects?.userInfo !== false,
    },
    usernamePolicy: {
      minLength: Number.isInteger(uMin) && uMin > 0 ? uMin : defaults.usernamePolicy.minLength,
      maxLength: Number.isInteger(uMax) && uMax > 0 ? uMax : defaults.usernamePolicy.maxLength,
      allowedChars: raw.usernamePolicy?.allowedChars && typeof raw.usernamePolicy.allowedChars === 'object'
        ? raw.usernamePolicy.allowedChars
        : defaults.usernamePolicy.allowedChars,
    },
  };
}

export async function fetchSignInExperience(issuer, { force = false } = {}) {
  const key = issuer.origin;
  const now = Date.now();
  if (!force) {
    const cached = signInExpCache.get(key);
    if (cached && cached.expiresAt > now) return cached.value;
  }
  const url = new URL('/api/.well-known/sign-in-exp', issuer.origin);
  let value = defaultSignInExperience();
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(5000),
    });
    if (response.ok) {
      const json = await response.json().catch(() => null);
      if (json && typeof json === 'object') {
        value = normalizeSignInExperience(json);
      }
    }
  } catch {
    // Fall back to default username+password capabilities when endpoint is unavailable.
  }
  if (signInExpCache.size > 50) signInExpCache.clear();
  signInExpCache.set(key, { value, expiresAt: now + SIGN_IN_EXP_TTL_MS });
  return value;
}

export function companionSignUpIdentifier(identifierType, capabilities) {
  if (!capabilities?.registrationEnabled || !capabilities?.signUp?.verify) return null;
  const ids = Array.isArray(capabilities.signUp.identifiers) ? capabilities.signUp.identifiers : [];
  if (identifierType === 'phone' && ids.includes('email')) return 'email';
  if (identifierType === 'email' && ids.includes('phone')) return 'phone';
  return null;
}

export function secondaryContactBindingCapabilities(capabilities) {
  const byPrimary = {};
  const ids = Array.isArray(capabilities?.signUp?.identifiers) ? capabilities.signUp.identifiers : [];
  if (ids.includes('phone') && companionSignUpIdentifier('phone', capabilities) === 'email') {
    byPrimary.phone = 'email';
  }
  if (ids.includes('email') && companionSignUpIdentifier('email', capabilities) === 'phone') {
    byPrimary.email = 'phone';
  }
  return {
    enabled: Object.keys(byPrimary).length > 0,
    optional: true,
    byPrimary,
  };
}

export function normalizeIdentifier(type, rawValue, region = 'cn') {
  if (!ALLOWED_IDENTIFIERS.has(type)) {
    return { ok: false, message: '不支持的账号类型。' };
  }
  if (typeof rawValue !== 'string' || !rawValue.trim()) {
    const label = type === 'email' ? '邮箱地址' : type === 'phone' ? '手机号' : '用户名';
    return { ok: false, message: `请输入${label}。` };
  }
  const trimmed = rawValue.trim();
  if (type === 'email') {
    const value = trimmed.toLowerCase();
    if (value.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
      return { ok: false, message: '请输入有效的邮箱地址。' };
    }
    return { ok: true, value };
  }
  if (type === 'phone') {
    let digits = trimmed.replace(/[\s\-()]+/g, '');
    if (digits.startsWith('+')) {
      digits = digits.slice(1);
    } else if (region === 'cn' && /^1[3-9]\d{9}$/.test(digits)) {
      digits = `86${digits}`;
    } else if (region === 'us' && /^\d{10}$/.test(digits)) {
      digits = `1${digits}`;
    }
    if (!/^\d{7,15}$/.test(digits)) {
      return { ok: false, message: '请输入有效的手机号（中国大陆 11 位手机号，或含国际区号的号码）。' };
    }
    return { ok: true, value: digits };
  }
  return { ok: true, value: trimmed };
}

function passwordIssueMessage(issue) {
  const { min, max } = issue?.interpolation ?? {};
  switch (issue?.code) {
    case 'password_rejected.too_short':
      return Number.isSafeInteger(min) && min > 0 ? `密码长度不足，至少需要 ${min} 位字符。` : '密码太短，请增加长度。';
    case 'password_rejected.too_long':
      return Number.isSafeInteger(max) && max > 0 ? `密码太长，最多可用 ${max} 位字符。` : '密码太长，请缩短后重试。';
    case 'password_rejected.character_types':
      return Number.isInteger(min) && min >= 1 && min <= 4
        ? `密码复杂度不足，请在大写字母、小写字母、数字和符号中至少使用 ${min} 类。`
        : '密码复杂度不足，请混合使用字母、数字或符号。';
    case 'password_rejected.unsupported_characters':
      return '含有不支持的字符，请使用半角英文字母、数字、空格或标点。';
    case 'password_rejected.pwned':
      return '这个密码出现在已知泄露密码库中，有泄露风险。请换一个未使用过的密码。';
    case 'password_rejected.restricted.sequence':
      return '连续字符过多。请避开连续的字母、数字或相邻键盘按键，例如 abc、123、qwerty。';
    case 'password_rejected.restricted.repetition':
      return '重复字符过多，请减少相同字符的连续使用。';
    case 'password_rejected.restricted.user_info':
    case 'password_rejected.user_info':
      return '密码与账号信息过于相似，请避开姓名、邮箱前缀或手机号。';
    case 'password_rejected.restricted.words':
      return '密码包含受限词语，请换一组不同的字符。';
    case 'password_rejected.same_password':
    case 'user.same_password':
      return '新密码不能与原密码相同，请更换其他密码。';
    default:
      return '';
  }
}

function mapExperienceError(status, payload, { event = 'SignIn', identifierType = 'username', mfa = false } = {}) {
  const code = typeof payload?.code === 'string' ? payload.code : '';
  const data = payload?.data;

  if (status === 429 || code.startsWith('session.verification_blocked')) {
    return new ExperienceError(429, '尝试次数过多，请稍后再试。', code);
  }
  if (status === 501 || code === 'session.connector_not_found' || code.startsWith('connector.not_found')) {
    return new ExperienceError(502, '认证服务尚未配置对应的邮件或短信发送通道，请联系管理员或改用其他方式。', code);
  }
  if (code.startsWith('connector.')) {
    return new ExperienceError(502, '验证码发送失败，请稍后重试或联系管理员检查短信与邮件配置。', code);
  }
  if (['user.username_already_in_use', 'user.identity_already_in_use'].includes(code)) {
    return new ExperienceError(422, '该用户名已被使用。', code);
  }
  if (code === 'user.email_already_in_use') {
    return new ExperienceError(422, '该邮箱已注册，请直接登录或找回密码。', code);
  }
  if (code === 'user.phone_already_in_use') {
    return new ExperienceError(422, '该手机号已注册，请直接登录或找回密码。', code);
  }
  if (code.startsWith('session.email_blocklist') || code === 'user.email_not_allowed') {
    return new ExperienceError(422, '该邮箱不受支持，请更换其他邮箱地址。', code);
  }
  if (code === 'session.sso_enabled') {
    return new ExperienceError(422, '该邮箱域名需使用企业单点登录，请更换其他邮箱。', code);
  }
  if (code === 'user.username_should_not_start_with_number') {
    return new ExperienceError(422, '用户名不能以数字开头，请以英文字母或下划线开头。', code);
  }
  if (code === 'user.invalid_username' || (code === 'guard.invalid_input' && identifierType === 'username' && event === 'Register')) {
    return new ExperienceError(422, '用户名格式不符合要求：仅支持英文字母、数字和下划线（不能使用邮箱或特殊符号）。', code);
  }
  if (code === 'password.rejected' || code.startsWith('password_rejected.') || code === 'user.same_password') {
    const issues = code === 'password.rejected' && Array.isArray(data) ? data : [{ code, interpolation: data }];
    const messages = new Set(issues.map(passwordIssueMessage).filter(Boolean));
    if (!messages.size) messages.add('密码未通过安全检查，请尝试使用密码管理器生成的新密码。');
    return new ExperienceError(422, [...messages].join('\n'), code, 'password', issues);
  }
  if (code === 'verification_code.expired' || code === 'verification_code.not_found') {
    return new ExperienceError(422, '验证码已过期或不存在，请重新获取。', code);
  }
  if (code === 'verification_code.code_mismatch' || code === 'verification_code.exceed_max_try') {
    return new ExperienceError(422, '验证码不正确或尝试次数过多，请核对后重试。', code);
  }
  if (code === 'session.invalid_credentials' && event === 'SignIn') {
    const label = identifierType === 'email' ? '邮箱' : identifierType === 'phone' ? '手机号' : '用户名';
    return new ExperienceError(422, `${label}或密码不匹配，请核对后重试。`, code);
  }
  if (code === 'user.user_not_exist' && (event === 'ForgotPassword' || event === 'SignIn')) {
    if (identifierType === 'phone') {
      return new ExperienceError(422, '未找到该手机号对应的账号，请确认输入是否正确或先注册新账号。', code);
    }
    if (identifierType === 'email') {
      return new ExperienceError(422, '未找到该邮箱对应的账号，请确认输入是否正确或先注册新账号。', code);
    }
    return new ExperienceError(422, '未找到该账号，请确认输入是否正确或先注册新账号。', code);
  }
  if (status >= 400 && status < 500) {
    if (mfa) return new ExperienceError(422, '两步验证码或备用码无效，请重试。', code);
    if (event === 'Register') {
      if (identifierType === 'phone') return new ExperienceError(422, '注册未完成，请检查手机号、验证码和密码是否符合要求。', code);
      if (identifierType === 'email') return new ExperienceError(422, '注册未完成，请检查邮箱、验证码和密码是否符合要求。', code);
      return new ExperienceError(422, '注册未完成，请检查用户名和密码是否符合要求。', code);
    }
    if (event === 'ForgotPassword') return new ExperienceError(422, '密码重置未完成，请检查验证码和新密码后重试。', code);
    if (identifierType === 'phone') return new ExperienceError(422, '登录未完成，请检查手机号和验证码或密码。', code);
    if (identifierType === 'email') return new ExperienceError(422, '登录未完成，请检查邮箱和验证码或密码。', code);
    return new ExperienceError(422, '登录未完成，请检查用户名和密码。', code);
  }
  return upstreamError();
}

async function checkResult(response, context) {
  if (response.ok) return;
  const payload = await response.json().catch(() => ({}));
  throw mapExperienceError(response.status, payload, context);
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
  async function api(method, path, data, context = {}) {
    const response = await send(new URL(endpoint.href + path), method, data);
    await checkResult(response, context);
    return response;
  }
  return { send, api, endpoint };
}

async function startInteraction({ issuer, authorization, interactionEvent, identifierType = 'username' }) {
  const jar = new CookieJar();
  const client = createClient(issuer, jar);
  const start = await client.send(authorization);
  const page = new URL(start.headers.get('location') ?? '', issuer.origin);
  if (![302, 303].includes(start.status) || page.origin !== issuer.origin || page.pathname !== '/sign-in') {
    throw upstreamError();
  }
  await client.api('PUT', '', { interactionEvent }, { event: interactionEvent, identifierType });
  return { jar, ...client };
}

async function finishInteraction({ issuer, authorization, callback, send, event, identifierType = 'username' }, submitted) {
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
        !Array.isArray(missingOIDCScope) || !missingOIDCScope.every((scope) => ALLOWED_CONSENT_SCOPES.has(scope))) {
      throw upstreamError();
    }
    const grant = await send(consent, 'POST', {});
    await checkResult(grant, { event, identifierType });
    target = await resumeAuthorization(grant);
  }
  if (target.origin !== callback.origin || target.pathname !== callback.pathname || target.username || target.password ||
      target.hash || target.searchParams.getAll('state').length !== 1 ||
      target.searchParams.get('state') !== authorization.searchParams.get('state') ||
      target.searchParams.getAll('code').length !== 1 || !target.searchParams.get('code')) throw upstreamError();
  return target.pathname + target.search;
}

// The jar belongs to one authentication flow. The browser receives only UniHub cookies.
export async function authenticateWithLogto({
  issuer,
  authorization,
  callback,
  registering,
  identifierType = 'username',
  username,
  identifier,
  password,
  email,
  displayName,
}) {
  const event = registering ? 'Register' : 'SignIn';
  const value = identifier ?? username;
  const context = { event, identifierType };
  const { jar, send, api, endpoint } = await startInteraction({
    issuer, authorization, interactionEvent: event, identifierType,
  });

  const verification = await api(
    'POST',
    registering ? '/verification/new-password-identity' : '/verification/password',
    { identifier: { type: identifierType, value }, password },
    context,
  );
  const { verificationId } = await verification.json();
  if (!verificationId || typeof verificationId !== 'string') throw upstreamError();
  await api('POST', '/identification', { verificationId }, context);
  if (registering && displayName !== undefined) {
    await api('POST', '/profile', { type: 'name', value: displayName }, context);
  }
  if (registering && email !== undefined) {
    await api('POST', '/profile', { type: 'primaryEmail', value: email }, context);
  }
  const submitted = await send(new URL(endpoint.href + '/submit'), 'POST');
  if (submitted.status === 403 && !registering) {
    const body = await submitted.json().catch(() => null);
    if (body?.code === 'session.mfa.require_mfa_verification') {
      const factors = Array.isArray(body?.data?.availableFactors) ? body.data.availableFactors : [];
      return { mfaRequired: { factors, jar } };
    }
    throw mapExperienceError(403, body, context);
  }
  await checkResult(submitted, context);
  return { target: await finishInteraction({ issuer, authorization, callback, send, event, identifierType }, submitted) };
}

export async function startVerificationCodeFlow({
  issuer,
  authorization,
  interactionEvent,
  identifierType,
  identifierValue,
  registrationPassword,
}) {
  if (!['Register', 'SignIn', 'ForgotPassword'].includes(interactionEvent)) {
    throw new ExperienceError(400, '无效的认证流程。');
  }
  if (!['email', 'phone'].includes(identifierType)) {
    throw new ExperienceError(422, '验证码仅支持邮箱或手机号。');
  }
  const context = { event: interactionEvent, identifierType };
  const { jar, api } = await startInteraction({
    issuer, authorization, interactionEvent, identifierType,
  });
  // Logto retains the password profile inside this registration interaction.
  // UniHub keeps only its cookie jar while the user verifies their mailbox.
  if (interactionEvent === 'Register' && registrationPassword !== undefined) {
    await api('POST', '/profile', { type: 'password', value: registrationPassword }, context);
  }
  const sent = await api('POST', '/verification/verification-code', {
    interactionEvent,
    identifier: { type: identifierType, value: identifierValue },
  }, context);
  const { verificationId } = await sent.json().catch(() => ({}));
  if (!verificationId || typeof verificationId !== 'string') throw upstreamError();
  return { jar, verificationId };
}

export async function resendVerificationCode({
  issuer,
  jar,
  interactionEvent,
  identifierType,
  identifierValue,
}) {
  const context = { event: interactionEvent, identifierType };
  const { api } = createClient(issuer, jar);
  const sent = await api('POST', '/verification/verification-code', {
    interactionEvent,
    identifier: { type: identifierType, value: identifierValue },
  }, context);
  const { verificationId } = await sent.json().catch(() => ({}));
  if (!verificationId || typeof verificationId !== 'string') throw upstreamError();
  return { verificationId };
}

export async function completeVerificationCodeFlow({
  issuer,
  authorization,
  callback,
  jar,
  interactionEvent,
  identifierType,
  identifierValue,
  verificationId,
  code,
  password,
  progress = {},
}) {
  const context = { event: interactionEvent, identifierType };
  const { send, api, endpoint } = createClient(issuer, jar);
  if (!progress.verifiedId) {
    if (typeof code !== 'string' || !code.trim()) throw new ExperienceError(422, '请输入验证码。');
    const verified = await api('POST', '/verification/verification-code/verify', {
      identifier: { type: identifierType, value: identifierValue },
      verificationId,
      code: code.trim(),
    }, context);
    const payload = await verified.json();
    if (!payload?.verificationId || typeof payload.verificationId !== 'string') throw upstreamError();
    progress.verifiedId = payload.verificationId;
  }
  if (!progress.identified) {
    if (interactionEvent === 'Register' && password) {
      await api('POST', '/profile', { type: 'password', value: password }, context);
    }
    await api('POST', '/identification', { verificationId: progress.verifiedId }, context);
    progress.identified = true;
  }

  if (interactionEvent === 'ForgotPassword') {
    await api('PUT', '/profile/password', { password }, context);
    await api('POST', '/submit', undefined, context);
    return { resetComplete: true };
  }

  const submitted = await send(new URL(endpoint.href + '/submit'), 'POST');
  if (submitted.status === 403 && interactionEvent === 'SignIn') {
    const body = await submitted.json().catch(() => null);
    if (body?.code === 'session.mfa.require_mfa_verification') {
      const factors = Array.isArray(body?.data?.availableFactors) ? body.data.availableFactors : [];
      return { mfaRequired: { factors, jar } };
    }
    throw mapExperienceError(403, body, context);
  }
  await checkResult(submitted, context);
  return {
    target: await finishInteraction({
      issuer, authorization, callback, send, event: interactionEvent, identifierType,
    }, submitted),
  };
}

export async function stageRegistrationVerificationFlow({
  issuer,
  jar,
  identifierType,
  identifierValue,
  verificationId,
  code,
  password,
  progress = {},
}) {
  if (!['email', 'phone'].includes(identifierType)) {
    throw new ExperienceError(422, '验证码注册仅支持邮箱或手机号。');
  }
  const context = { event: 'Register', identifierType };
  const { api } = createClient(issuer, jar);
  if (!progress.verifiedId) {
    if (typeof code !== 'string' || !code.trim()) throw new ExperienceError(422, '请输入验证码。');
    const verified = await api('POST', '/verification/verification-code/verify', {
      identifier: { type: identifierType, value: identifierValue },
      verificationId,
      code: code.trim(),
    }, context);
    const payload = await verified.json();
    if (!payload?.verificationId || typeof payload.verificationId !== 'string') throw upstreamError();
    progress.verifiedId = payload.verificationId;
  }
  if (!progress.primaryStaged) {
    await api('POST', '/profile', {
      type: identifierType,
      verificationId: progress.verifiedId,
    }, context);
    progress.primaryStaged = true;
  }
  if (password && !progress.passwordStaged) {
    await api('POST', '/profile', { type: 'password', value: password }, context);
    progress.passwordStaged = true;
  }
  return { progress };
}

export async function sendSecondaryRegistrationCode({
  issuer,
  jar,
  identifierType,
  identifierValue,
}) {
  if (!['email', 'phone'].includes(identifierType)) {
    throw new ExperienceError(422, '补充绑定仅支持邮箱或手机号。');
  }
  return resendVerificationCode({
    issuer,
    jar,
    interactionEvent: 'Register',
    identifierType,
    identifierValue,
  });
}

export async function bindSecondaryRegistrationContact({
  issuer,
  jar,
  identifierType,
  identifierValue,
  verificationId,
  code,
}) {
  if (!['email', 'phone'].includes(identifierType)) {
    throw new ExperienceError(422, '补充绑定仅支持邮箱或手机号。');
  }
  if (typeof code !== 'string' || !code.trim()) {
    throw new ExperienceError(422, '请输入验证码。');
  }
  const context = { event: 'Register', identifierType };
  const { api } = createClient(issuer, jar);
  const verified = await api('POST', '/verification/verification-code/verify', {
    identifier: { type: identifierType, value: identifierValue },
    verificationId,
    code: code.trim(),
  }, context);
  const payload = await verified.json();
  if (!payload?.verificationId || typeof payload.verificationId !== 'string') throw upstreamError();
  await api('POST', '/profile', {
    type: identifierType,
    verificationId: payload.verificationId,
  }, context);
  return { verificationId: payload.verificationId };
}

export async function finalizeRegistrationFlow({
  issuer,
  authorization,
  callback,
  jar,
  identifierType,
  progress = {},
}) {
  const context = { event: 'Register', identifierType };
  const { send, api, endpoint } = createClient(issuer, jar);
  if (!progress.identified) {
    const payload = progress.verifiedId ? { verificationId: progress.verifiedId } : {};
    await api('POST', '/identification', payload, context);
    progress.identified = true;
  }
  const submitted = await send(new URL(endpoint.href + '/submit'), 'POST');
  await checkResult(submitted, context);
  return {
    target: await finishInteraction({
      issuer, authorization, callback, send, event: 'Register', identifierType,
    }, submitted),
  };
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
  const context = { event: 'SignIn', mfa: true };
  const { send, api } = createClient(issuer, jar);
  await api('POST', path, { code: code.trim() }, context);
  const submitted = await api('POST', '/submit', undefined, context);
  return { target: await finishInteraction({ issuer, authorization, callback, send, event: 'SignIn' }, submitted) };
}
