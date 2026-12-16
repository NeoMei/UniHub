import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { buildApp } from '../src/app.js';
import {
  authenticateWithLogto,
  bindSecondaryRegistrationContact,
  clearSignInExperienceCache,
  companionSignUpIdentifier,
  completeVerificationCodeFlow,
  ExperienceError,
  fetchSignInExperience,
  finalizeRegistrationFlow,
  normalizeIdentifier,
  normalizeSignInExperience,
  resendVerificationCode,
  secondaryContactBindingCapabilities,
  sendSecondaryRegistrationCode,
  stageRegistrationVerificationFlow,
  startVerificationCodeFlow,
} from '../src/logto-experience.js';
import {
  renderCodeVerifyForm,
  renderForgotPasswordForm,
  renderLoginForm,
  renderPortalMain,
  renderSecondaryBindForm,
} from '../src/portal.js';

function createMockLogto(t, handlers = {}) {
  const calls = [];
  let state = {
    signInExp: {
      signInMode: 'SignInAndRegister',
      signUp: { identifiers: ['email', 'phone', 'username'], password: true, verify: true },
      signIn: {
        methods: [
          { identifier: 'email', password: true, verificationCode: true },
          { identifier: 'phone', password: false, verificationCode: true },
          { identifier: 'username', password: true, verificationCode: false },
        ],
      },
      forgotPassword: { email: true, phone: true },
      passwordPolicy: { length: { min: 10 }, characterTypes: { min: 2 } },
    },
    ...handlers,
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(body === undefined ? '' : JSON.stringify(body));
    };
    const readJson = async () => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      return chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
    };

    if (url.pathname === '/api/.well-known/sign-in-exp') {
      calls.push('GET /api/.well-known/sign-in-exp');
      if (state.signInExpStatus) return send(state.signInExpStatus, {});
      return send(200, state.signInExp);
    }
    if (url.pathname === '/oidc/auth') {
      calls.push('GET /oidc/auth');
      state.lastAuth = url;
      res.writeHead(303, { location: '/sign-in', 'set-cookie': 'interaction=u1; Path=/; HttpOnly' }).end();
      return;
    }
    if (url.pathname === '/oidc/auth/resume') {
      calls.push('GET /oidc/auth/resume');
      assert.equal(req.headers.cookie, 'interaction=u1');
      const target = new URL(state.lastAuth.searchParams.get('redirect_uri'));
      target.search = new URLSearchParams({ state: state.lastAuth.searchParams.get('state'), code: 'auth-code-1' });
      res.writeHead(303, { location: target.href }).end();
      return;
    }
    if (url.pathname.startsWith('/api/experience')) {
      const body = await readJson();
      calls.push({ method: req.method, path: url.pathname, body });
      assert.equal(req.headers.cookie, 'interaction=u1');

      if (state.failAt && state.failAt.path === url.pathname) {
        return send(state.failAt.status, state.failAt.body);
      }
      if (url.pathname === '/api/experience' && req.method === 'PUT') {
        state.event = body.interactionEvent;
        return send(204);
      }
      if (url.pathname === '/api/experience/verification/new-password-identity') {
        return send(200, { verificationId: 'vid-new-pw' });
      }
      if (url.pathname === '/api/experience/verification/password') {
        return send(200, { verificationId: 'vid-pw' });
      }
      if (url.pathname === '/api/experience/verification/verification-code') {
        state.codeCounter = (state.codeCounter ?? 0) + 1;
        return send(200, { verificationId: `vid-code-${state.codeCounter}` });
      }
      if (url.pathname === '/api/experience/verification/verification-code/verify') {
        if (body.code !== '123456') {
          return send(400, { code: 'verification_code.code_mismatch' });
        }
        return send(200, { verificationId: body.verificationId });
      }
      if (url.pathname === '/api/experience/identification') {
        return send(204);
      }
      if (url.pathname === '/api/experience/profile') {
        return send(204);
      }
      if (url.pathname === '/api/experience/profile/password' && req.method === 'PUT') {
        return send(204);
      }
      if (url.pathname === '/api/experience/submit') {
        if (state.event === 'ForgotPassword') {
          return send(204);
        }
        if (state.requireMfa) {
          return send(403, { code: 'session.mfa.require_mfa_verification', data: { availableFactors: ['Totp'] } });
        }
        return send(200, { redirectTo: new URL('/oidc/auth/resume', url).href });
      }
    }
    return send(404, { error: 'not_found' });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      t.after(() => new Promise((done) => server.close(done)));
      const issuer = new URL(`http://127.0.0.1:${server.address().port}/oidc`);
      const callback = new URL('http://127.0.0.1:14000/auth/callback');
      const makeAuth = () => new URL(
        `/oidc/auth?client_id=unihub&redirect_uri=${encodeURIComponent(callback.href)}&state=st-1`,
        issuer.origin,
      );
      resolve({
        issuer,
        callback,
        makeAuth,
        calls,
        setState(patch) { state = { ...state, ...patch }; },
      });
    });
  });
}

test('normalizeIdentifier 规范化邮箱、中/美区手机号与用户名', () => {
  assert.deepEqual(normalizeIdentifier('email', '  Alice@Example.COM  '), { ok: true, value: 'alice@example.com' });
  assert.equal(normalizeIdentifier('email', 'not-an-email').ok, false);

  assert.deepEqual(normalizeIdentifier('phone', '138 0013-8000', 'cn'), { ok: true, value: '8613800138000' });
  assert.deepEqual(normalizeIdentifier('phone', '+86 13800138000', 'cn'), { ok: true, value: '8613800138000' });
  assert.deepEqual(normalizeIdentifier('phone', '+1 415 555 0100', 'cn'), { ok: true, value: '14155550100' });
  assert.deepEqual(normalizeIdentifier('phone', '(415) 555-0100', 'us'), { ok: true, value: '14155550100' });
  assert.equal(normalizeIdentifier('phone', '123', 'cn').ok, false);

  assert.deepEqual(normalizeIdentifier('username', '  alice_01  '), { ok: true, value: 'alice_01' });
  assert.equal(normalizeIdentifier('username', '   ').ok, false);
});

test('fetchSignInExperience 动态读取 Logto 配置并在 404 时安全回退', async (t) => {
  clearSignInExperienceCache();
  const mock = await createMockLogto(t);

  const exp = await fetchSignInExperience(mock.issuer);
  assert.deepEqual(exp.signUp.identifiers, ['email', 'phone', 'username']);
  assert.equal(exp.signUp.verify, true);
  assert.equal(exp.forgotPassword.email, true);
  assert.equal(exp.forgotPassword.phone, true);
  assert.equal(exp.passwordPolicy.minLength, 10);
  assert.equal(exp.passwordPolicy.characterTypesMin, 2);

  // Cached hit should not call again
  await fetchSignInExperience(mock.issuer);
  assert.equal(mock.calls.filter((c) => c === 'GET /api/.well-known/sign-in-exp').length, 1);

  // Force refresh with 404 falls back cleanly
  mock.setState({ signInExpStatus: 404 });
  const fallback = await fetchSignInExperience(mock.issuer, { force: true });
  assert.deepEqual(fallback.signUp.identifiers, ['username']);
  assert.equal(fallback.forgotPassword.email, false);
});

test('邮箱验证码注册（含设置密码）、重发验证码与手机验证码登录（含 MFA）', async (t) => {
  const mock = await createMockLogto(t);
  const auth = mock.makeAuth();

  const started = await startVerificationCodeFlow({
    issuer: mock.issuer,
    authorization: auth,
    interactionEvent: 'Register',
    identifierType: 'email',
    identifierValue: 'alice@example.com',
  });
  assert.equal(started.verificationId, 'vid-code-1');

  const resent = await resendVerificationCode({
    issuer: mock.issuer,
    jar: started.jar,
    interactionEvent: 'Register',
    identifierType: 'email',
    identifierValue: 'alice@example.com',
  });
  assert.equal(resent.verificationId, 'vid-code-2');

  await assert.rejects(
    () => completeVerificationCodeFlow({
      issuer: mock.issuer,
      authorization: auth,
      callback: mock.callback,
      jar: started.jar,
      interactionEvent: 'Register',
      identifierType: 'email',
      identifierValue: 'alice@example.com',
      verificationId: resent.verificationId,
      code: '000000',
      password: 'Password123!',
    }),
    (err) => err instanceof ExperienceError && err.status === 422 && /验证码不正确/.test(err.message),
  );

  const completed = await completeVerificationCodeFlow({
    issuer: mock.issuer,
    authorization: auth,
    callback: mock.callback,
    jar: started.jar,
    interactionEvent: 'Register',
    identifierType: 'email',
    identifierValue: 'alice@example.com',
    verificationId: resent.verificationId,
    code: '123456',
    password: 'Password123!',
  });
  assert.equal(completed.target, '/auth/callback?state=st-1&code=auth-code-1');
  assert.ok(mock.calls.some((c) => typeof c === 'object' && c.path === '/api/experience/profile' && c.body?.type === 'password'));

  // Phone verification code sign-in triggering MFA
  mock.setState({ requireMfa: true });
  const phoneStart = await startVerificationCodeFlow({
    issuer: mock.issuer,
    authorization: mock.makeAuth(),
    interactionEvent: 'SignIn',
    identifierType: 'phone',
    identifierValue: '8613800138000',
  });
  const mfaRes = await completeVerificationCodeFlow({
    issuer: mock.issuer,
    authorization: mock.makeAuth(),
    callback: mock.callback,
    jar: phoneStart.jar,
    interactionEvent: 'SignIn',
    identifierType: 'phone',
    identifierValue: '8613800138000',
    verificationId: phoneStart.verificationId,
    code: '123456',
  });
  assert.deepEqual(mfaRes.mfaRequired?.factors, ['Totp']);
});

test('忘记密码流程通过验证码重置密码并正确映射各类 Logto 校验错误', async (t) => {
  const mock = await createMockLogto(t);
  const auth = mock.makeAuth();

  const started = await startVerificationCodeFlow({
    issuer: mock.issuer,
    authorization: auth,
    interactionEvent: 'ForgotPassword',
    identifierType: 'email',
    identifierValue: 'alice@example.com',
  });
  const reset = await completeVerificationCodeFlow({
    issuer: mock.issuer,
    authorization: auth,
    callback: mock.callback,
    jar: started.jar,
    interactionEvent: 'ForgotPassword',
    identifierType: 'email',
    identifierValue: 'alice@example.com',
    verificationId: started.verificationId,
    code: '123456',
    password: 'NewPassword123!',
  });
  assert.deepEqual(reset, { resetComplete: true });
  assert.ok(mock.calls.some((c) => typeof c === 'object' && c.method === 'PUT' && c.path === '/api/experience/profile/password'));

  const errorCases = [
    [{ status: 422, body: { code: 'user.username_should_not_start_with_number' } }, /不能以数字开头/],
    [{ status: 422, body: { code: 'user.invalid_username' } }, /仅支持英文字母、数字和下划线/],
    [{ status: 422, body: { code: 'user.email_already_in_use' } }, /该邮箱已注册/],
    [{ status: 422, body: { code: 'user.phone_already_in_use' } }, /该手机号已注册/],
    [{ status: 422, body: { code: 'password.rejected', data: [
      { code: 'password_rejected.restricted.sequence' }, { code: 'password_rejected.pwned' },
    ] } }, /连续字符[\s\S]*泄露密码库/],
    [{ status: 422, body: { code: 'password.rejected', data: [
      { code: 'password_rejected.too_long', interpolation: { max: 32 } },
      { code: 'password_rejected.character_types', interpolation: { min: 3 } },
    ] } }, /最多可用 32 位[\s\S]*至少使用 3 类/],
    [{ status: 422, body: { code: 'password.rejected', data: [null, { code: 'unexpected' }] } }, /密码未通过安全检查/],
    [{ status: 422, body: { code: 'password_rejected.too_short', data: { min: 10 } } }, /至少需要 10 位/],
    [{ status: 422, body: { code: 'password_rejected.character_types' } }, /密码复杂度不足/],
    [{ status: 422, body: { code: 'password_rejected.pwned' } }, /泄露风险/],
    [{ status: 501, body: { code: 'session.connector_not_found' } }, /尚未配置对应的邮件或短信/],
    [{ status: 500, body: { code: 'connector.send_message_failed' } }, /验证码发送失败/],
  ];
  for (const [failure, pattern] of errorCases) {
    mock.setState({ failAt: { path: '/api/experience/verification/new-password-identity', ...failure } });
    await assert.rejects(
      () => authenticateWithLogto({
        issuer: mock.issuer,
        authorization: mock.makeAuth(),
        callback: mock.callback,
        registering: true,
        identifierType: 'username',
        identifier: 'alice',
        password: 'pw',
      }),
      (err) => err instanceof ExperienceError && pattern.test(err.message),
    );
  }

  mock.setState({ failAt: { path: '/api/experience/verification/verification-code', status: 404, body: { code: 'user.user_not_exist' } } });
  await assert.rejects(
    () => startVerificationCodeFlow({
      issuer: mock.issuer,
      authorization: mock.makeAuth(),
      interactionEvent: 'SignIn',
      identifierType: 'phone',
      identifierValue: '8613800138000',
    }),
    (err) => err instanceof ExperienceError && /未找到该手机号对应的账号/.test(err.message),
  );
  mock.setState({ failAt: null });
});

test('服务端渲染注册/找回密码/验证码页面与前端构建产物严格符合 CSP 且包含注册入口', async () => {
  const fullCaps = normalizeSignInExperience({
    signInMode: 'SignInAndRegister',
    signUp: { identifiers: ['email', 'phone', 'username'], password: true, verify: true },
    signIn: {
      methods: [
        { identifier: 'email', password: true, verificationCode: true },
        { identifier: 'username', password: true, verificationCode: false },
      ],
    },
    forgotPassword: { email: true, phone: true },
    passwordPolicy: { length: { min: 10 }, characterTypes: { min: 2 } },
  });

  const pages = [
    renderLoginForm(
      { registering: true, csrf: 'c1', returnTo: '/', capabilities: fullCaps, identifierType: 'username', authMode: 'password' },
      '密码太短',
      { identifierValue: 'alice_01' },
    ),
    renderLoginForm(
      { registering: true, csrf: 'c2', returnTo: '/', capabilities: fullCaps, identifierType: 'email', authMode: 'code' },
    ),
    renderLoginForm(
      { registering: false, csrf: 'c3', returnTo: '/', capabilities: fullCaps, identifierType: 'email', authMode: 'password' },
      '',
      { notice: '密码已重置，请使用新密码登录。' },
    ),
    renderForgotPasswordForm({ csrf: 'c4', returnTo: '/', capabilities: fullCaps, identifierType: 'email' }),
    renderCodeVerifyForm({
      csrf: 'c5', intent: 'register', identifierType: 'email', identifierValue: 'alice@example.com',
      requirePassword: true, passwordPolicy: fullCaps.passwordPolicy, returnPath: '/register?method=email',
    }, '', '验证码已发送'),
  ];

  for (const html of pages) {
    const scripts = html.match(/<script\b[^>]*>[\s\S]*?<\/script>/gi) ?? [];
    for (const tag of scripts) {
      assert.equal(tag, '<script src="/portal-password.js" defer></script>');
    }
    assert.doesNotMatch(html, /\sstyle=/i);
    assert.doesNotMatch(html, /\son[a-z]+=/i);
    assert.doesNotMatch(html, /https?:\/\//i);
  }

  assert.match(pages[0], /name="confirmPassword"/);
  assert.match(pages[0], /value="alice_01"/);
  assert.match(pages[0], /至少 10 位/);
  assert.match(pages[0], /data-password-policy=/);
  assert.match(pages[0], /data-rule="charTypes"/);
  assert.match(pages[0], /data-rule="sequence"/);
  assert.match(pages[0], /data-rule="userInfo"/);
  assert.match(pages[0], /id="confirm-password-feedback"/);
  assert.match(pages[1], /action="\/auth\/code\/send"/);
  assert.match(pages[2], /href="\/forgot-password"/);
  assert.match(pages[2], /密码已重置/);
  assert.match(pages[3], /action="\/auth\/code\/send"/);
  assert.match(pages[4], /action="\/auth\/code\/verify"/);
  assert.match(pages[4], /action="\/auth\/code\/resend"/);
  assert.match(pages[4], /name="confirmPassword"/);
  assert.match(pages[4], /data-password-user-info="alice@example\.com"/);

  const portalFallback = renderPortalMain(null, false);
  assert.match(portalFallback, /href="\/login"/);
  assert.match(portalFallback, /href="\/register"/);

  const distHtml = await readFile(new URL('../web/dist/index.html', import.meta.url), 'utf8');
  const scriptSrc = distHtml.match(/src="(\/assets\/[^"]+)"/)?.[1];
  assert.ok(scriptSrc);
  const bundle = await readFile(new URL(`../web/dist${scriptSrc}`, import.meta.url), 'utf8');
  assert.match(bundle, /\/register/);
  assert.match(bundle, /注册归一（UniHub）账号/);
});

function createInMemoryPool() {
  const users = new Map();
  const identities = new Map();
  const accounts = new Map();
  const sessions = new Map();
  const applied = [
    '001_identity.sql', '002_commerce_catalog.sql', '003_billing_ledger.sql',
    '004_gateway_billing.sql', '005_refund_processing.sql', '006_refund_polling.sql',
    '007_refund_replay_context.sql',
  ];

  async function query(sql, params = []) {
    if (sql.includes('SELECT name FROM schema_migrations')) {
      return { rows: applied.map((name) => ({ name })) };
    }
    if (sql.includes('SELECT region, currency FROM deployment_region')) {
      return { rows: [{ region: 'cn', currency: 'CNY' }] };
    }
    if (sql.includes("to_regclass('wallet_accounts')")) {
      return { rows: [{ present: false }] };
    }
    if (sql.includes('SELECT user_id FROM oidc_identities')) {
      const userId = identities.get(`${params[0]}|${params[1]}`);
      return { rows: userId ? [{ user_id: userId }] : [] };
    }
    if (sql.includes('INSERT INTO users')) {
      users.set(params[0], { id: params[0], name: params[1], email: params[2] ?? '', phone: params[3] ?? '' });
      return { rows: [] };
    }
    if (sql.includes("SELECT 1 FROM users WHERE email <> '' AND lower(email) = lower($1)")) {
      const match = [...users.values()].some((u) => u.email && u.email.toLowerCase() === String(params[0]).toLowerCase());
      return { rows: match ? [{ '?column?': 1 }] : [] };
    }
    if (sql.includes("SELECT 1 FROM users WHERE phone <> '' AND phone = $1")) {
      const match = [...users.values()].some((u) => u.phone && u.phone === String(params[0]));
      return { rows: match ? [{ '?column?': 1 }] : [] };
    }
    if (sql.includes('INSERT INTO oidc_identities')) {
      identities.set(`${params[0]}|${params[1]}`, params[2]);
      return { rows: [] };
    }
    if (sql.includes('INSERT INTO accounts')) {
      accounts.set(params[1], { id: params[0], kind: 'personal', name: '个人账户', ownerId: params[1] });
      return { rows: [] };
    }
    if (sql.includes('INSERT INTO portal_sessions')) {
      const [id, issuer, subject, csrf, , userId] = params;
      const account = accounts.get(userId);
      sessions.set(id, { id, issuer, subject, csrf, activeAccountId: account.id, userId });
      return { rows: [] };
    }
    if (sql.includes('FROM portal_sessions s')) {
      const s = sessions.get(params[0]);
      if (!s) return { rows: [] };
      const u = users.get(s.userId);
      return {
        rows: [{
          id: s.id, issuer: s.issuer, subject: s.subject, csrf: s.csrf,
          activeAccountId: s.activeAccountId, userId: u.id, name: u.name, email: u.email, phone: u.phone ?? '',
        }],
      };
    }
    if (sql.includes('FROM accounts a')) {
      const acc = accounts.get(params[0]);
      return {
        rows: acc ? [{
          id: acc.id, kind: 'personal', name: acc.name, role: null,
          canRecharge: true, canPurchase: true, canIssueKey: true,
        }] : [],
      };
    }
    return { rows: [] };
  }

  return {
    query,
    async connect() {
      return { query, release() {} };
    },
  };
}

test('Fastify 全路由端到端：确认密码、邮箱验证码注册、找回密码重置、重发冷却与 username 回退', async (t) => {
  clearSignInExperienceCache();
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
  const clientId = 'unihub-e2e';
  const origin = new URL('http://127.0.0.1:14000');
  let issuer;
  let lastAuth;
  let lastEvent = '';
  let passwordStaged = false;
  let failNextSubmit = false;
  let consumed = false;
  let identified = false;
  let idTokenClaims = { username: 'alice_cn' };

  const provider = createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(body === undefined ? '' : JSON.stringify(body));
    };
    const readJson = async () => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      return chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
    };

    if (url.pathname === '/oidc/.well-known/openid-configuration') {
      return send(200, {
        issuer,
        authorization_endpoint: `${issuer}/auth`,
        token_endpoint: `${issuer}/token`,
        end_session_endpoint: `${issuer}/session/end`,
        jwks_uri: `${issuer}/jwks`,
        id_token_signing_alg_values_supported: ['ES384'],
        code_challenge_methods_supported: ['S256'],
      });
    }
    if (url.pathname === '/oidc/jwks') {
      return send(200, { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'ES384' }] });
    }
    if (url.pathname === '/api/.well-known/sign-in-exp') {
      return send(200, {
        signInMode: 'SignInAndRegister',
        signUp: { identifiers: ['email', 'phone', 'username'], password: true, verify: true },
        signIn: {
          methods: [
            { identifier: 'email', password: true, verificationCode: true },
            { identifier: 'phone', password: false, verificationCode: true },
            { identifier: 'username', password: true, verificationCode: false },
          ],
        },
        forgotPassword: { email: true, phone: true },
        passwordPolicy: { length: { min: 8 } },
      });
    }
    if (url.pathname === '/oidc/auth') {
      lastAuth = url;
      res.writeHead(303, { location: '/sign-in', 'set-cookie': 'interaction=fx1; Path=/; HttpOnly' }).end();
      return;
    }
    if (url.pathname === '/oidc/auth/resume') {
      const target = new URL(lastAuth.searchParams.get('redirect_uri'));
      target.search = new URLSearchParams({ state: lastAuth.searchParams.get('state'), code: 'ok-code' });
      res.writeHead(303, { location: target.href }).end();
      return;
    }
    if (url.pathname.startsWith('/api/experience')) {
      const body = await readJson();
      if (url.pathname === '/api/experience') {
        lastEvent = body.interactionEvent;
        passwordStaged = false;
        consumed = false;
        identified = false;
        return send(204);
      }
      if (url.pathname === '/api/experience/verification/password') {
        return send(422, { code: 'session.invalid_credentials' });
      }
      if (url.pathname === '/api/experience/verification/new-password-identity') {
        return send(200, { verificationId: 'v-new' });
      }
      if (url.pathname === '/api/experience/verification/verification-code') {
        return send(200, { verificationId: 'v-code' });
      }
      if (url.pathname === '/api/experience/verification/verification-code/verify') {
        if (body.code !== '123456') return send(400, { code: 'verification_code.code_mismatch' });
        if (consumed) return send(400, { code: 'verification_code.not_found' });
        consumed = true;
        return send(200, { verificationId: 'v-code-ok' });
      }
      if (url.pathname === '/api/experience/identification') {
        if (lastEvent === 'Register' && body.verificationId === 'v-code-ok' && !passwordStaged) {
          return send(422, { code: 'user.missing_profile' });
        }
        assert.equal(identified, false);
        identified = true;
        return send(204);
      }
      if (url.pathname === '/api/experience/profile') {
        if (body.value === '12345678') return send(422, { code: 'password.rejected', data: [
          { code: 'password_rejected.restricted.sequence' }, { code: 'password_rejected.pwned' },
        ] });
        if (body.type === 'password' && Boolean(body.value)) passwordStaged = true;
        return send(204);
      }
      if (url.pathname === '/api/experience/profile/password') {
        assert.ok(identified);
        if (body.password === 'weak-password') return send(422, { code: 'password_rejected.pwned' });
        return send(204);
      }
      if (url.pathname === '/api/experience/submit') {
        if (failNextSubmit) {
          failNextSubmit = false;
          return send(503, {});
        }
        if (lastEvent === 'ForgotPassword') return send(204);
        return send(200, { redirectTo: new URL('/oidc/auth/resume', url).href });
      }
    }
    if (url.pathname === '/oidc/token' && req.method === 'POST') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = new URLSearchParams(Buffer.concat(chunks).toString());
      const challenge = createHash('sha256').update(body.get('code_verifier') ?? '').digest('base64url');
      assert.equal(body.get('code'), 'ok-code');
      assert.equal(challenge, lastAuth.searchParams.get('code_challenge'));
      const now = Math.floor(Date.now() / 1000);
      const header = { alg: 'ES384', kid: 'k1' };
      const payload = {
        iss: issuer, aud: clientId, sub: 'user-1', iat: now, exp: now + 600,
        nonce: lastAuth.searchParams.get('nonce'), ...idTokenClaims,
      };
      const unsigned = [header, payload].map((item) => Buffer.from(JSON.stringify(item)).toString('base64url')).join('.');
      const sig = sign('sha384', Buffer.from(unsigned), { key: privateKey, dsaEncoding: 'ieee-p1363' });
      return send(200, { token_type: 'Bearer', access_token: 'tok', id_token: `${unsigned}.${sig.toString('base64url')}` });
    }
    return send(404, { error: 'not_found' });
  });

  await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((done) => provider.close(done)));
  issuer = `http://127.0.0.1:${provider.address().port}/oidc`;

  const app = await buildApp({
    origin,
    issuer: new URL(issuer),
    clientId,
    clientSecret: 'secret',
    sessionKey: randomBytes(32),
    pool: createInMemoryPool(),
    region: 'cn',
    currency: 'CNY',
    codeResendCooldownMs: 60_000,
  });
  t.after(() => app.close());

  const cookieOf = (res) => ({ [res.cookies[0].name]: res.cookies[0].value });
  const csrfOf = (res) => res.body.match(/name="csrf" value="([^"]+)"/)[1];

  // 1. Username registration: confirmPassword mismatch preserves username; matching succeeds & falls back to username claim
  const regUser = await app.inject('/register?method=username');
  assert.equal(regUser.statusCode, 200);
  const mismatch = await app.inject({
    method: 'POST', url: '/register', cookies: cookieOf(regUser),
    headers: { origin: origin.origin },
    payload: { csrf: csrfOf(regUser), identifierType: 'username', username: 'alice_cn', password: 'Password123!', confirmPassword: 'wrong' },
  });
  assert.equal(mismatch.statusCode, 422);
  assert.match(mismatch.body, /两次输入的密码不一致/);
  assert.match(mismatch.body, /value="alice_cn"/);

  const okReg = await app.inject({
    method: 'POST', url: '/register', cookies: cookieOf(regUser),
    headers: { origin: origin.origin },
    payload: { csrf: csrfOf(regUser), identifierType: 'username', username: 'alice_cn', password: 'Password123!', confirmPassword: 'Password123!' },
  });
  assert.equal(okReg.statusCode, 303);
  const cb = await app.inject({ url: okReg.headers.location, cookies: cookieOf(okReg) });
  assert.equal(cb.statusCode, 303);
  const me = await app.inject({ url: '/api/session', cookies: cookieOf(cb) });
  assert.equal(me.statusCode, 200);
  assert.equal(me.json().user.name, 'alice_cn');

  // 2. Email verification code registration + cooldown + verify
  const regEmail = await app.inject('/register?method=email');
  assert.equal(regEmail.statusCode, 200);
  assert.match(regEmail.body, /action="\/auth\/code\/send"/);

  const sendRes = await app.inject({
    method: 'POST', url: '/auth/code/send', cookies: cookieOf(regEmail),
    headers: { origin: origin.origin },
    payload: { csrf: csrfOf(regEmail), intent: 'register', identifierType: 'email', identifier: 'alice@example.com' },
  });
  assert.equal(sendRes.statusCode, 200);
  assert.match(sendRes.body, /验证码已发送/);
  assert.match(sendRes.body, /name="username"[^>]*value="alice@example.com" autocomplete="username" readonly/);

  const resendEarly = await app.inject({
    method: 'POST', url: '/auth/code/resend', cookies: cookieOf(sendRes),
    headers: { origin: origin.origin },
    payload: { csrf: csrfOf(sendRes) },
  });
  assert.equal(resendEarly.statusCode, 429);

  const badCode = await app.inject({
    method: 'POST', url: '/auth/code/verify', cookies: cookieOf(sendRes),
    headers: { origin: origin.origin },
    payload: { csrf: csrfOf(sendRes), code: '000000', password: 'Password123!', confirmPassword: 'Password123!' },
  });
  assert.equal(badCode.statusCode, 422);
  assert.match(badCode.body, /验证码不正确/);

  const rejected = await app.inject({
    method: 'POST', url: '/auth/code/verify', cookies: cookieOf(sendRes),
    headers: { origin: origin.origin },
    payload: { csrf: csrfOf(sendRes), code: '123456', password: '12345678', confirmPassword: '12345678' },
  });
  assert.equal(rejected.statusCode, 422);
  assert.match(rejected.body, /id="password-error" role="alert"[\s\S]*<li>连续字符[\s\S]*<li>这个密码出现在已知泄露密码库/);
  assert.match(rejected.body, /aria-describedby="password-hint password-error" aria-invalid="true" autofocus/);
  assert.match(rejected.body, /无需重新获取验证码/);
  assert.doesNotMatch(rejected.body, /name="code"|12345678/);

  // Step 2 succeeds and transitions to optional Step 3 (secondary phone binding) without creating the user yet.
  const toSecondaryBind = await app.inject({
    method: 'POST', url: '/auth/code/verify', cookies: cookieOf(sendRes),
    headers: { origin: origin.origin },
    payload: { csrf: csrfOf(rejected), password: 'Password123!', confirmPassword: 'Password123!' },
  });
  assert.equal(toSecondaryBind.statusCode, 200);
  assert.match(toSecondaryBind.body, /绑定手机号（可选）/);
  assert.match(toSecondaryBind.body, /action="\/register\/bind\/send"/);
  assert.match(toSecondaryBind.body, /action="\/register\/bind\/skip"/);
  assert.equal(identified, false);

  failNextSubmit = true;
  const interrupted = await app.inject({
    method: 'POST', url: '/register/bind/skip', cookies: cookieOf(sendRes),
    headers: { origin: origin.origin },
    payload: { csrf: csrfOf(toSecondaryBind) },
  });
  assert.equal(interrupted.statusCode, 502);
  assert.match(interrupted.body, /账号已创建/);
  assert.match(interrupted.body, /注册密码已保存/);
  assert.doesNotMatch(interrupted.body, /name="password"|name="confirmPassword"/);
  const goodEmailReg = await app.inject({
    method: 'POST', url: '/register/bind/skip', cookies: cookieOf(sendRes),
    headers: { origin: origin.origin }, payload: { csrf: csrfOf(interrupted) },
  });
  assert.equal(goodEmailReg.statusCode, 303);
  assert.match(goodEmailReg.headers.location, /^\/auth\/callback\?/);

  // An old form after completion no longer has a pending verification entry.
  const stale = await app.inject({
    method: 'POST', url: '/auth/code/verify', cookies: cookieOf(sendRes),
    headers: { origin: origin.origin }, payload: { csrf: csrfOf(sendRes) },
  });
  assert.equal(stale.statusCode, 410);
  assert.match(stale.body, /验证已过期/);
  assert.match(stale.body, /href="\/register">重新开始注册/);

  const emailLogin = await app.inject('/login?method=email');
  assert.match(emailLogin.body, /name="identifier"[^>]*autocomplete="username"/);
  const invalid = await app.inject({
    method: 'POST', url: '/login', cookies: cookieOf(emailLogin), headers: { origin: origin.origin },
    payload: { csrf: csrfOf(emailLogin), identifierType: 'email', identifier: 'alice@example.com', password: 'incorrect' },
  });
  assert.equal(invalid.statusCode, 422);
  assert.match(invalid.body, /邮箱或密码不匹配/);
  assert.match(invalid.body, /向此邮箱发送登录验证码/);
  assert.match(invalid.body, /type="hidden" name="identifier" value="alice@example.com"/);
  assert.doesNotMatch(invalid.body, /incorrect/);
  const recovery = await app.inject({
    method: 'POST', url: '/auth/code/send', cookies: cookieOf(emailLogin), headers: { origin: origin.origin },
    payload: { csrf: csrfOf(invalid), intent: 'login', identifierType: 'email', identifier: 'alice@example.com' },
  });
  assert.equal(recovery.statusCode, 200);
  assert.match(recovery.body, /输入验证码登录/);

  // 3. Forgot password flow preserves context & redirects to /login?reset=1
  const forgot = await app.inject('/forgot-password?portal=llmrouter');
  assert.equal(forgot.statusCode, 200);
  const forgotSend = await app.inject({
    method: 'POST', url: '/auth/code/send', cookies: cookieOf(forgot),
    headers: { origin: origin.origin },
    payload: { csrf: csrfOf(forgot), intent: 'forgot_password', identifierType: 'email', identifier: 'alice@example.com' },
  });
  assert.equal(forgotSend.statusCode, 200);
  const weak = await app.inject({
    method: 'POST', url: '/auth/code/verify', cookies: cookieOf(forgotSend),
    headers: { origin: origin.origin },
    payload: { csrf: csrfOf(forgotSend), code: '123456', password: 'weak-password', confirmPassword: 'weak-password' },
  });
  assert.equal(weak.statusCode, 422);
  assert.match(weak.body, /已验证邮箱/);
  assert.doesNotMatch(weak.body, /name="code"|action="\/auth\/code\/resend"/);
  const forgotDone = await app.inject({
    method: 'POST', url: '/auth/code/verify', cookies: cookieOf(forgotSend),
    headers: { origin: origin.origin },
    payload: { csrf: csrfOf(weak), password: 'NewPassword123!', confirmPassword: 'NewPassword123!' },
  });
  assert.equal(forgotDone.statusCode, 303);
  assert.equal(forgotDone.headers.location, '/login?portal=llmrouter&reset=1');

  const loginAfterReset = await app.inject(forgotDone.headers.location);
  assert.equal(loginAfterReset.statusCode, 200);
  assert.match(loginAfterReset.body, /密码已重置/);
});

test('注册互绑辅助能力：companionSignUpIdentifier、secondaryContactBindingCapabilities 与 Logto Experience 互绑流程', async (t) => {
  const bothCaps = normalizeSignInExperience({
    signInMode: 'SignInAndRegister',
    signUp: { identifiers: ['phone', 'email'], password: true, verify: true },
  });
  assert.equal(companionSignUpIdentifier('phone', bothCaps), 'email');
  assert.equal(companionSignUpIdentifier('email', bothCaps), 'phone');
  assert.equal(companionSignUpIdentifier('username', bothCaps), null);
  assert.deepEqual(secondaryContactBindingCapabilities(bothCaps), {
    enabled: true,
    optional: true,
    byPrimary: { phone: 'email', email: 'phone' },
  });

  const emailOnlyCaps = normalizeSignInExperience({
    signInMode: 'SignInAndRegister',
    signUp: { identifiers: ['email'], password: true, verify: true },
  });
  assert.equal(companionSignUpIdentifier('email', emailOnlyCaps), null);
  assert.deepEqual(secondaryContactBindingCapabilities(emailOnlyCaps), {
    enabled: false,
    optional: true,
    byPrimary: {},
  });

  const mock = await createMockLogto(t);
  const auth = mock.makeAuth();
  const started = await startVerificationCodeFlow({
    issuer: mock.issuer,
    authorization: auth,
    interactionEvent: 'Register',
    identifierType: 'phone',
    identifierValue: '8613800138000',
  });
  const progress = {};
  await stageRegistrationVerificationFlow({
    issuer: mock.issuer,
    jar: started.jar,
    identifierType: 'phone',
    identifierValue: '8613800138000',
    verificationId: started.verificationId,
    code: '123456',
    password: 'Password123!',
    progress,
  });
  assert.equal(progress.primaryStaged, true);
  assert.equal(progress.passwordStaged, true);
  assert.equal(progress.identified, undefined);

  const secSent = await sendSecondaryRegistrationCode({
    issuer: mock.issuer,
    jar: started.jar,
    identifierType: 'email',
    identifierValue: 'alice@example.com',
  });
  assert.ok(secSent.verificationId);

  const secBound = await bindSecondaryRegistrationContact({
    issuer: mock.issuer,
    jar: started.jar,
    identifierType: 'email',
    identifierValue: 'alice@example.com',
    verificationId: secSent.verificationId,
    code: '123456',
  });
  assert.equal(secBound.verificationId, secSent.verificationId);

  const finished = await finalizeRegistrationFlow({
    issuer: mock.issuer,
    authorization: auth,
    callback: mock.callback,
    jar: started.jar,
    identifierType: 'phone',
    progress,
  });
  assert.equal(finished.target, '/auth/callback?state=st-1&code=auth-code-1');
  assert.equal(progress.identified, true);
  assert.ok(mock.calls.some((c) => typeof c === 'object' && c.path === '/api/experience/profile' && c.body?.type === 'phone' && c.body?.verificationId === started.verificationId));
  assert.ok(mock.calls.some((c) => typeof c === 'object' && c.path === '/api/experience/profile' && c.body?.type === 'email' && c.body?.verificationId === secSent.verificationId));

  // Rendered HTML for optional secondary binding stays CSP-safe
  const stepHtml = renderSecondaryBindForm({
    csrf: 'tok',
    primaryIdentifierType: 'phone',
    primaryIdentifierValue: '13800138000',
    secondaryIdentifierType: 'email',
  });
  assert.match(stepHtml, /绑定邮箱（可选）/);
  assert.match(stepHtml, /暂不绑定，直接完成注册/);
  assert.doesNotMatch(stepHtml, /<script(?![^>]*src="\/portal-password\.js")/i);
});

test('门户 Web 注册全流程：手机注册可选绑邮箱、邮箱注册可选绑手机、防重复建号冲突拦截与跳过', async (t) => {
  clearSignInExperienceCache();
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
  const clientId = 'unihub-bind-e2e';
  const origin = new URL('http://127.0.0.1:14000');
  let issuer;
  let lastAuth;
  let codeSeq = 0;
  let currentProfile = {};
  let createdUsers = [];
  const logtoTakenEmails = new Set(['logto-taken@example.com']);
  const logtoTakenPhones = new Set(['8613700137000']);
  const verifications = new Map();

  const provider = createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(body === undefined ? '' : JSON.stringify(body));
    };
    const readJson = async () => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      return chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
    };

    if (url.pathname === '/oidc/.well-known/openid-configuration') {
      return send(200, {
        issuer,
        authorization_endpoint: `${issuer}/auth`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/jwks`,
        id_token_signing_alg_values_supported: ['ES384'],
      });
    }
    if (url.pathname === '/oidc/jwks') {
      return send(200, { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'ES384' }] });
    }
    if (url.pathname === '/api/.well-known/sign-in-exp') {
      return send(200, {
        signInMode: 'SignInAndRegister',
        signUp: { identifiers: ['phone', 'email'], password: true, verify: true },
        signIn: {
          methods: [
            { identifier: 'phone', password: true, verificationCode: true },
            { identifier: 'email', password: true, verificationCode: true },
          ],
        },
        forgotPassword: { email: true, phone: true },
        passwordPolicy: { length: { min: 8 } },
      });
    }
    if (url.pathname === '/oidc/auth') {
      lastAuth = url;
      currentProfile = {};
      res.writeHead(303, { location: '/sign-in', 'set-cookie': 'interaction=bindfx; Path=/; HttpOnly' }).end();
      return;
    }
    if (url.pathname === '/oidc/auth/resume') {
      const target = new URL(lastAuth.searchParams.get('redirect_uri'));
      target.search = new URLSearchParams({ state: lastAuth.searchParams.get('state'), code: 'bind-ok-code' });
      res.writeHead(303, { location: target.href }).end();
      return;
    }
    if (url.pathname.startsWith('/api/experience')) {
      const body = await readJson();
      if (url.pathname === '/api/experience' && req.method === 'PUT') return send(204);
      if (url.pathname === '/api/experience/verification/verification-code') {
        codeSeq += 1;
        const vid = `v-${codeSeq}`;
        verifications.set(vid, { identifier: body.identifier, verified: false });
        return send(200, { verificationId: vid });
      }
      if (url.pathname === '/api/experience/verification/verification-code/verify') {
        if (body.code !== '123456') return send(400, { code: 'verification_code.code_mismatch' });
        const rec = verifications.get(body.verificationId);
        if (!rec || rec.identifier.type !== body.identifier.type || rec.identifier.value !== body.identifier.value) {
          return send(400, { code: 'verification_code.not_found' });
        }
        rec.verified = true;
        return send(200, { verificationId: body.verificationId });
      }
      if (url.pathname === '/api/experience/profile') {
        if (body.type === 'password') {
          currentProfile.password = body.value;
          return send(204);
        }
        if (body.type === 'email' || body.type === 'phone') {
          const rec = verifications.get(body.verificationId);
          if (!rec?.verified) return send(404, { code: 'session.verification_session_not_found' });
          if (body.type === 'email') {
            if (logtoTakenEmails.has(rec.identifier.value)) return send(422, { code: 'user.email_already_in_use' });
            currentProfile.email = rec.identifier.value;
          } else {
            if (logtoTakenPhones.has(rec.identifier.value)) return send(422, { code: 'user.phone_already_in_use' });
            currentProfile.phone = rec.identifier.value;
          }
          return send(204);
        }
        return send(400, { code: 'guard.invalid_input' });
      }
      if (url.pathname === '/api/experience/identification') {
        createdUsers.push({ sub: `sub-${createdUsers.length + 1}`, ...currentProfile });
        return send(201);
      }
      if (url.pathname === '/api/experience/submit') {
        return send(200, { redirectTo: new URL('/oidc/auth/resume', url).href });
      }
    }
    if (url.pathname === '/oidc/token' && req.method === 'POST') {
      const latest = createdUsers.at(-1);
      const now = Math.floor(Date.now() / 1000);
      const header = { alg: 'ES384', kid: 'k1' };
      const payload = {
        iss: issuer, aud: clientId, sub: latest.sub, iat: now, exp: now + 600,
        nonce: lastAuth.searchParams.get('nonce'),
        ...(latest.email ? { email: latest.email } : {}),
        ...(latest.phone ? { phone_number: `+${latest.phone}` } : {}),
      };
      const unsigned = [header, payload].map((item) => Buffer.from(JSON.stringify(item)).toString('base64url')).join('.');
      const sig = sign('sha384', Buffer.from(unsigned), { key: privateKey, dsaEncoding: 'ieee-p1363' });
      return send(200, { token_type: 'Bearer', access_token: 'tok', id_token: `${unsigned}.${sig.toString('base64url')}` });
    }
    return send(404, { error: 'not_found' });
  });

  await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((done) => provider.close(done)));
  issuer = `http://127.0.0.1:${provider.address().port}/oidc`;

  const pool = createInMemoryPool();
  // Seed an existing local user whose email is already taken
  await pool.query('INSERT INTO users (id, name, email, phone) VALUES ($1, $2, $3, $4)', [
    '99999999-9999-4999-8999-999999999999', 'Existing', 'local-taken@example.com', '8613500135000',
  ]);

  const app = await buildApp({
    origin, issuer: new URL(issuer), clientId, clientSecret: 'secret',
    sessionKey: randomBytes(32), pool, region: 'cn', currency: 'CNY',
    codeResendCooldownMs: 60_000,
  });
  t.after(() => app.close());

  const cookieOf = (res) => ({ [res.cookies[0].name]: res.cookies[0].value });
  const csrfOf = (res) => res.body.match(/name="csrf" value="([^"]+)"/)[1];

  // Flow 1: Phone registration -> optional bind Email (tests local conflict, Logto conflict without orphan creation, wrong code, then success)
  const regPhone = await app.inject('/register?method=phone');
  assert.equal(regPhone.statusCode, 200);
  assert.match(regPhone.body, /绑定邮箱（可选）/);
  const sendPhone = await app.inject({
    method: 'POST', url: '/auth/code/send', cookies: cookieOf(regPhone),
    headers: { origin: origin.origin },
    payload: { csrf: csrfOf(regPhone), intent: 'register', identifierType: 'phone', identifier: '13800138001' },
  });
  assert.equal(sendPhone.statusCode, 200);
  assert.match(sendPhone.body, />下一步</);
  const step3 = await app.inject({
    method: 'POST', url: '/auth/code/verify', cookies: cookieOf(sendPhone),
    headers: { origin: origin.origin },
    payload: { csrf: csrfOf(sendPhone), code: '123456', password: 'StrongPassword9!', confirmPassword: 'StrongPassword9!' },
  });
  assert.equal(step3.statusCode, 200);
  assert.match(step3.body, /绑定邮箱（可选）/);
  assert.match(step3.body, /action="\/register\/bind\/send"/);
  assert.match(step3.body, /action="\/register\/bind\/skip"/);
  assert.equal(createdUsers.length, 0, 'account must NOT be created before optional bind or skip');

  // Local DB conflict blocks before sending any code (canonical /register/bind/* route)
  const seqBeforeLocalConflict = codeSeq;
  const localConflict = await app.inject({
    method: 'POST', url: '/register/bind/send', cookies: cookieOf(sendPhone),
    headers: { origin: origin.origin },
    payload: { csrf: csrfOf(step3), identifier: 'local-taken@example.com' },
  });
  assert.equal(localConflict.statusCode, 409);
  assert.match(localConflict.body, /该邮箱已注册过账号/);
  assert.match(localConflict.body, /已有账号？直接登录原账号/);
  assert.equal(codeSeq, seqBeforeLocalConflict);
  assert.equal(createdUsers.length, 0);

  // Logto-side conflict on confirm does NOT create an orphan phone-only account!
  const sendLogtoTaken = await app.inject({
    method: 'POST', url: '/register/bind/send', cookies: cookieOf(sendPhone),
    headers: { origin: origin.origin },
    payload: { csrf: csrfOf(step3), identifier: 'logto-taken@example.com' },
  });
  assert.equal(sendLogtoTaken.statusCode, 200);
  const confirmLogtoTaken = await app.inject({
    method: 'POST', url: '/register/bind/confirm', cookies: cookieOf(sendPhone),
    headers: { origin: origin.origin },
    payload: { csrf: csrfOf(sendLogtoTaken), code: '123456' },
  });
  assert.equal(confirmLogtoTaken.statusCode, 409);
  assert.match(confirmLogtoTaken.body, /该邮箱已注册过账号/);
  assert.equal(createdUsers.length, 0, 'Logto conflict on secondary email must NOT leave behind an orphan phone account');

  // Enter a fresh email -> send -> cooldown -> wrong code -> correct code -> both phone & email saved on one user!
  const sendFreshEmail = await app.inject({
    method: 'POST', url: '/register/bind/send', cookies: cookieOf(sendPhone),
    headers: { origin: origin.origin },
    payload: { csrf: csrfOf(confirmLogtoTaken), identifier: 'fresh@example.com' },
  });
  assert.equal(sendFreshEmail.statusCode, 200);
  assert.match(sendFreshEmail.body, /验证并绑定邮箱/);

  const resendEarly = await app.inject({
    method: 'POST', url: '/register/bind/resend', cookies: cookieOf(sendPhone),
    headers: { origin: origin.origin },
    payload: { csrf: csrfOf(sendFreshEmail) },
  });
  assert.equal(resendEarly.statusCode, 429);

  const wrongSecCode = await app.inject({
    method: 'POST', url: '/register/bind/confirm', cookies: cookieOf(sendPhone),
    headers: { origin: origin.origin },
    payload: { csrf: csrfOf(sendFreshEmail), code: '000000' },
  });
  assert.equal(wrongSecCode.statusCode, 422);
  assert.match(wrongSecCode.body, /验证码不正确/);

  const confirmed = await app.inject({
    method: 'POST', url: '/register/bind/confirm', cookies: cookieOf(sendPhone),
    headers: { origin: origin.origin },
    payload: { csrf: csrfOf(sendFreshEmail), code: '123456' },
  });
  assert.equal(confirmed.statusCode, 303);
  assert.match(confirmed.headers.location, /^\/auth\/callback\?/);
  assert.equal(createdUsers.length, 1);
  assert.equal(createdUsers[0].phone, '8613800138001');
  assert.equal(createdUsers[0].email, 'fresh@example.com');

  const cb1 = await app.inject({ url: confirmed.headers.location, cookies: cookieOf(confirmed) });
  assert.equal(cb1.statusCode, 303);
  const me1 = await app.inject({ url: '/api/session', cookies: cookieOf(cb1) });
  assert.equal(me1.statusCode, 200);
  assert.equal(me1.json().user.phone, '8613800138001');
  assert.equal(me1.json().user.email, 'fresh@example.com');

  // Flow 2: Email registration -> optional bind Phone (using legacy /auth/register/bind/* alias to verify compatibility)
  const regEmail = await app.inject('/register?method=email');
  const sendEmail = await app.inject({
    method: 'POST', url: '/auth/code/send', cookies: cookieOf(regEmail),
    headers: { origin: origin.origin },
    payload: { csrf: csrfOf(regEmail), intent: 'register', identifierType: 'email', identifier: 'bob@example.com' },
  });
  const step3Phone = await app.inject({
    method: 'POST', url: '/auth/code/verify', cookies: cookieOf(sendEmail),
    headers: { origin: origin.origin },
    payload: { csrf: csrfOf(sendEmail), code: '123456', password: 'StrongPassword9!', confirmPassword: 'StrongPassword9!' },
  });
  assert.equal(step3Phone.statusCode, 200);
  assert.match(step3Phone.body, /绑定手机号（可选）/);

  const sendSecPhone = await app.inject({
    method: 'POST', url: '/auth/register/bind/send', cookies: cookieOf(sendEmail),
    headers: { origin: origin.origin },
    payload: { csrf: csrfOf(step3Phone), identifier: '139 0013-9002' },
  });
  assert.equal(sendSecPhone.statusCode, 200);
  const confirmSecPhone = await app.inject({
    method: 'POST', url: '/auth/register/bind/confirm', cookies: cookieOf(sendEmail),
    headers: { origin: origin.origin },
    payload: { csrf: csrfOf(sendSecPhone), code: '123456' },
  });
  assert.equal(confirmSecPhone.statusCode, 303);
  const cb2 = await app.inject({ url: confirmSecPhone.headers.location, cookies: cookieOf(confirmSecPhone) });
  const me2 = await app.inject({ url: '/api/session', cookies: cookieOf(cb2) });
  assert.equal(me2.json().user.email, 'bob@example.com');
  assert.equal(me2.json().user.phone, '8613900139002');

  // Flow 3: Phone registration -> skip optional email binding via canonical /register/bind/skip -> phone-only account created!
  const regPhoneSkip = await app.inject('/register?method=phone');
  const sendPhoneSkip = await app.inject({
    method: 'POST', url: '/auth/code/send', cookies: cookieOf(regPhoneSkip),
    headers: { origin: origin.origin },
    payload: { csrf: csrfOf(regPhoneSkip), intent: 'register', identifierType: 'phone', identifier: '13700137003' },
  });
  const step3Skip = await app.inject({
    method: 'POST', url: '/auth/code/verify', cookies: cookieOf(sendPhoneSkip),
    headers: { origin: origin.origin },
    payload: { csrf: csrfOf(sendPhoneSkip), code: '123456', password: 'StrongPassword9!', confirmPassword: 'StrongPassword9!' },
  });
  assert.equal(step3Skip.statusCode, 200);
  assert.match(step3Skip.body, /暂不绑定，直接完成注册/);

  const skipped = await app.inject({
    method: 'POST', url: '/register/bind/skip', cookies: cookieOf(sendPhoneSkip),
    headers: { origin: origin.origin },
    payload: { csrf: csrfOf(step3Skip) },
  });
  assert.equal(skipped.statusCode, 303);
  assert.match(skipped.headers.location, /^\/auth\/callback\?/);
  assert.equal(createdUsers.length, 3);
  assert.equal(createdUsers[2].phone, '8613700137003');
  assert.equal(createdUsers[2].email, undefined);

  const cb3 = await app.inject({ url: skipped.headers.location, cookies: cookieOf(skipped) });
  assert.equal(cb3.statusCode, 303);
  const me3 = await app.inject({ url: '/api/session', cookies: cookieOf(cb3) });
  assert.equal(me3.statusCode, 200);
  assert.equal(me3.json().user.phone, '8613700137003');
  assert.equal(me3.json().user.email, '');
});

test('Nginx admin-portals config proxies all UniHub /auth/* routes ahead of operator gate', async () => {
  const commonConf = await readFile(new URL('../integrations/admin-portals/common.conf', import.meta.url), 'utf8');
  const logtoLocations = await readFile(new URL('../integrations/admin-portals/logto/locations.conf', import.meta.url), 'utf8');
  const operatorGateIndex = logtoLocations.indexOf('location ^~ /auth/');
  assert.ok(operatorGateIndex > 0, 'locations.conf must contain operator gate location ^~ /auth/');

  const publicAuthRoutes = [
    '/auth/callback',
    '/auth/code/send',
    '/auth/code/resend',
    '/auth/code/verify',
    '/auth/register/bind/send',
    '/auth/register/bind/resend',
    '/auth/register/bind/change',
    '/auth/register/bind/confirm',
    '/auth/register/bind/skip',
  ];
  for (const route of publicAuthRoutes) {
    const exactRule = `location = ${route} {`;
    const inCommon = commonConf.includes(exactRule);
    const idxInLogto = logtoLocations.indexOf(exactRule);
    assert.ok(
      inCommon || (idxInLogto >= 0 && idxInLogto < operatorGateIndex),
      `${route} must have an explicit Nginx location rule before location ^~ /auth/`,
    );
  }
});
