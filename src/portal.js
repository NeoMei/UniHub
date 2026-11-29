const htmlEntities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function escape(value) {
  return value.replace(/[&<>"']/g, (character) => htmlEntities[character]);
}

function accountSelector({ accounts, activeAccount, csrf }) {
  const options = accounts.map(({ id, name, kind }) => {
    const label = kind === 'enterprise' ? `企业 · ${name}` : name;
    return `<option value="${escape(id)}"${activeAccount?.id === id ? ' selected' : ''}>${escape(label)}</option>`;
  }).join('');
  return `
    <form class="account-selector" method="post" action="/api/session/account">
      <label for="payer">付款账户</label>
      ${activeAccount ? '' : '<p role="alert">当前付款账户已不可用，请重新选择。</p>'}
      <input type="hidden" name="csrf" value="${escape(csrf)}">
      <div class="account-controls">
        <select id="payer" name="accountId" required>
          ${activeAccount ? '' : '<option value="" selected disabled>选择付款账户</option>'}
          ${options}
        </select>
        <button type="submit">切换</button>
      </div>
    </form>`;
}

export function renderPortalMain(context, failed) {
  const user = context?.user;
  const name = user ? escape(user.name || user.email || '用户') : '';
  return `<main class="portal">
      <header>
        <h1>UniHub</h1>
        ${context ? accountSelector(context) : ''}
      </header>
      ${user ? `
        ${failed ? '<p role="alert">应用登录未完成，请从应用重试。</p>' : ''}
        <p class="identity">${name}</p>
        <details class="enterprise-create">
          <summary>创建企业账户</summary>
          <form method="post" action="/api/accounts/enterprises">
            <input type="hidden" name="csrf" value="${escape(context.csrf)}">
            <label for="company-name">企业名称</label>
            <div class="account-controls">
              <input id="company-name" name="name" required maxlength="160">
              <button type="submit">创建</button>
            </div>
          </form>
        </details>
        <form method="post" action="/logout">
          <input type="hidden" name="csrf" value="${escape(context.csrf)}">
          <button type="submit">退出登录</button>
        </form>` : `
        ${failed ? '<p role="alert">登录未完成，请重试。</p>' : ''}
        <a class="action" href="/login">登录 UniHub</a>`}
    </main>`;
}

export function renderPortal(context, failed) {
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>UniHub</title>
    <link rel="stylesheet" href="/portal.css">
  </head>
  <body>
    ${renderPortalMain(context, failed)}
  </body>
</html>`;
}

export function renderLoginForm({ registering, csrf, returnTo, handoff }, message = '') {
  const title = registering ? '创建 UniHub 账号' : '登录 UniHub';
  const other = registering ? '/login' : '/register';
  const context = handoff ? new URLSearchParams({
    app_id: handoff.appId, redirect_uri: handoff.redirectUri, state: handoff.state,
  }) : returnTo.startsWith('/handoff?')
    ? new URLSearchParams({ return_to: returnTo })
    : new URLSearchParams(returnTo === '/' ? {} : { portal: returnTo.slice(1) });
  const switchUrl = other + (context.size ? '?' + context : '');
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><link rel="stylesheet" href="/portal.css"></head>
<body class="identity-page"><main class="portal identity-card">
<a class="identity-brand" aria-label="UniHub 首页" href="/"><img alt="UniHub" width="116" src="/assets/unihub-logo-v1.png"></a>
<h1>${title}</h1>
${message ? '<p role="alert">' + escape(message) + '</p>' : ''}
<form method="post" action="${registering ? '/register' : '/login'}">
<input type="hidden" name="csrf" value="${escape(csrf)}">
<label for="username">用户名</label>
<input id="username" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required>
<label for="password">密码</label>
<input id="password" name="password" type="password" autocomplete="${registering ? 'new-password' : 'current-password'}" required>
<small>继续即表示同意 UniHub 使用你的基本资料和邮箱识别账号。</small>
<button type="submit">${registering ? '注册' : '登录'}</button></form>
<p>${registering ? '已有账号？' : '还没有账号？'} <a href="${escape(switchUrl)}">${registering ? '登录' : '注册'}</a></p></main></body></html>`;
}

const mfaFactorLabels = new Map([
  ['Totp', '身份验证器动态码'],
  ['BackupCode', '备用恢复码'],
]);

export function renderMfaForm({ csrf, factors }, message = '') {
  const options = factors.map((factor) => `<option value="${escape(factor)}">${escape(mfaFactorLabels.get(factor) ?? factor)}</option>`).join('');
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>两步验证 · UniHub</title><link rel="stylesheet" href="/portal.css"></head>
<body class="identity-page"><main class="portal identity-card">
<a class="identity-brand" aria-label="UniHub 首页" href="/"><img alt="UniHub" width="116" src="/assets/unihub-logo-v1.png"></a>
<h1>两步验证</h1>
${message ? '<p role="alert">' + escape(message) + '</p>' : ''}
<form method="post" action="/login/mfa">
<input type="hidden" name="csrf" value="${escape(csrf)}">
${factors.length > 1
    ? `<label for="mfa-factor">验证方式</label><select id="mfa-factor" name="factor">${options}</select>`
    : `<input type="hidden" name="factor" value="${escape(factors[0])}">`}
<label for="mfa-code">${escape(factors.length === 1 ? (mfaFactorLabels.get(factors[0]) ?? '验证码') : '验证码')}</label>
<input id="mfa-code" name="code" autocomplete="one-time-code" autocapitalize="none" spellcheck="false" required>
<button type="submit">验证并登录</button></form>
<p><a href="/login">返回重新登录</a></p></main></body></html>`;
}
