import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
  defaultBrand,
  deviceBrand,
  renderCodeVerifyForm,
  renderDeviceResult,
  renderDeviceVerification,
  renderExpiredVerification,
  renderForgotPasswordForm,
  renderLoginForm,
  renderMfaForm,
  renderPortal,
  renderPortalMain,
} from '../src/portal.js';

const { renderPage } = await import('../web/dist/server/entry-server.cjs');

test('web/dist/index.html and SSR pages display 归一（UniHub） branding', async () => {
  const indexHtml = await readFile(new URL('../web/dist/index.html', import.meta.url), 'utf8');
  assert.match(indexHtml, /<title>归一（UniHub）— 统一身份、账户、订阅与模型网关平台<\/title>/);

  const basePage = {
    session: null,
    publicApps: [{ id: 'app-1', name: 'SuperWagie', description: '' }],
    regionInfo: { region: 'cn', currency: 'CNY' },
  };

  const homeHtml = renderPage(basePage, new URL('https://unihub.quukk.com/'));
  assert.match(homeHtml, /src="\/assets\/unihub-logo-cn-v1\.png"/);
  assert.match(homeHtml, /alt="UniHub · 归一"/);
  assert.match(homeHtml, /一个归一（UniHub）账户/);
  assert.match(homeHtml, /注册归一（UniHub）账号/);
  assert.match(homeHtml, /已接入归一（UniHub）生态应用/);
  assert.match(homeHtml, /归一（UniHub）· 统一身份与账户中心/);

  const brandHtml = renderPage(basePage, new URL('https://unihub.quukk.com/brand'));
  assert.match(brandHtml, /归一（UniHub）品牌与视觉规范/);
  assert.match(brandHtml, /src="\/assets\/unihub-logo-cn-v1\.png"/);
  assert.match(brandHtml, /产品中文名称为.*归一.*英文名称为.*UniHub/);
  assert.doesNotMatch(brandHtml, /\sstyle="/);

  const aboutHtml = renderPage(basePage, new URL('https://unihub.quukk.com/about'));
  assert.match(aboutHtml, /关于归一（UniHub）与开源组件声明/);

  const docsHtml = renderPage(basePage, new URL('https://unihub.quukk.com/docs'));
  assert.match(docsHtml, /归一（UniHub）开发者文档/);

  const consoleAnonHtml = renderPage(basePage, new URL('https://unihub.quukk.com/console'));
  assert.match(consoleAnonHtml, /需要登录归一（UniHub）/);
  assert.match(consoleAnonHtml, /前往登录归一（UniHub）/);

  const consoleAuthHtml = renderPage({
    ...basePage,
    session: {
      csrf: 'csrf-token',
      region: 'cn',
      currency: 'CNY',
      user: { id: 'u1', name: 'Alice', email: 'alice@example.com' },
      activeAccountId: 'acc-1',
      activeAccount: { id: 'acc-1', kind: 'personal', name: '个人账户', role: 'owner' },
      accounts: [{ id: 'acc-1', kind: 'personal', name: '个人账户', role: 'owner' }],
      isPlatformOperator: false,
      operatorApps: [],
    },
  }, new URL('https://unihub.quukk.com/console'));
  assert.match(consoleAuthHtml, /src="\/assets\/unihub-logo-cn-v1\.png"/);
  assert.match(consoleAuthHtml, /alt="UniHub · 归一"/);

  const inviteHtml = renderPage({
    ...basePage,
    invitePreview: {
      token: 'A'.repeat(40),
      status: 'valid',
      enterpriseName: '示例企业',
      role: 'member',
      accessTier: 'paid',
    },
  }, new URL(`https://unihub.quukk.com/invite/${'A'.repeat(40)}`));
  assert.match(inviteHtml, /src="\/assets\/unihub-logo-cn-v1\.png"/);
  assert.match(inviteHtml, /alt="UniHub · 归一"/);
  assert.match(inviteHtml, /登录或注册您的归一（UniHub）个人账号/);
});

test('identity pages render 归一（UniHub） by default and keep deviceBrand isolated', () => {
  const capabilities = {
    registrationEnabled: true,
    signUp: { identifiers: ['email', 'phone'], password: true, verify: true },
    signIn: { methods: [{ identifier: 'email', password: true, verificationCode: true }] },
    forgotPassword: { email: true, phone: true },
  };

  const loginHtml = renderLoginForm({ registering: false, csrf: 'c', capabilities, identifierType: 'email' });
  assert.match(loginHtml, /<title>登录归一（UniHub）<\/title>/);
  assert.match(loginHtml, /src="\/assets\/unihub-logo-cn-v1\.png"/);
  assert.match(loginHtml, /<h1>登录归一（UniHub）<\/h1>/);
  assert.match(loginHtml, /继续即表示同意归一（UniHub）使用你的基本资料和邮箱识别账号。/);
  assert.match(loginHtml, /由归一（UniHub）统一账号提供安全认证/);

  const registerHtml = renderLoginForm({ registering: true, csrf: 'c', capabilities, identifierType: 'email' });
  assert.match(registerHtml, /<title>创建归一（UniHub）账号<\/title>/);
  assert.match(registerHtml, /一个归一（UniHub）账号通行全系应用/);

  const forgotHtml = renderForgotPasswordForm({ csrf: 'c', capabilities, identifierType: 'email' });
  assert.match(forgotHtml, new RegExp(`找回密码 · ${defaultBrand.replace(/[()]/g, '\\$&')}`));

  const verifyHtml = renderCodeVerifyForm({
    csrf: 'c', intent: 'register', identifierType: 'email', identifierValue: 'a@example.com', registered: true,
  });
  assert.match(verifyHtml, /继续登录归一（UniHub）/);

  const mfaHtml = renderMfaForm({ csrf: 'c', factors: ['Totp'] });
  assert.match(mfaHtml, /两步验证 · 归一（UniHub）/);

  const expiredHtml = renderExpiredVerification('login', '/login');
  assert.match(expiredHtml, /验证已过期 · 归一（UniHub）/);

  const portalHtml = renderPortal(null, false);
  assert.match(portalHtml, /<title>归一（UniHub）<\/title>/);
  assert.match(portalHtml, /<h1>归一（UniHub）<\/h1>/);
  assert.match(renderPortalMain(null, false), /登录归一（UniHub）/);

  const devicePages = [
    renderLoginForm({ registering: false, brand: deviceBrand, csrf: 'c', capabilities, identifierType: 'email' }),
    renderLoginForm({ registering: true, brand: deviceBrand, csrf: 'c', capabilities, identifierType: 'email' }),
    renderForgotPasswordForm({ brand: deviceBrand, csrf: 'c', capabilities, identifierType: 'email' }),
    renderCodeVerifyForm({ brand: deviceBrand, csrf: 'c', intent: 'login', identifierType: 'email', identifierValue: 'a@example.com' }),
    renderMfaForm({ brand: deviceBrand, csrf: 'c', factors: ['Totp'] }),
    renderExpiredVerification('login', '/login', deviceBrand),
    renderDeviceResult('已授权', deviceBrand),
    renderDeviceVerification({
      challenge: { id: 'ch-1', appName: 'SuperWagie' },
      csrf: 'c',
      user: { id: 'u1', name: 'Alice', email: 'a@example.com' },
      accounts: [{ id: 'acc-1', kind: 'personal', name: '个人账户' }],
      activeAccount: { id: 'acc-1', kind: 'personal', name: '个人账户' },
    }),
  ];
  for (const html of devicePages) {
    assert.match(html, /犇马/);
    assert.doesNotMatch(html, /UniHub|归一/i);
  }
});
