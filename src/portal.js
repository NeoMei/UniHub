import { companionSignUpIdentifier, defaultSignInExperience } from './logto-experience.js';

const htmlEntities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function escape(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => htmlEntities[character]);
}

function contextParams({ handoff, returnTo = '/' }) {
  if (handoff) {
    return new URLSearchParams({
      app_id: handoff.appId,
      redirect_uri: handoff.redirectUri,
      state: handoff.state,
    });
  }
  if (returnTo.startsWith('/handoff?') || returnTo.startsWith('/device/verify/') || returnTo.startsWith('/invite/')
    || returnTo === '/console/partner' || returnTo === '/partner') {
    return new URLSearchParams({ return_to: returnTo });
  }
  return new URLSearchParams(returnTo === '/' ? {} : { portal: returnTo.slice(1) });
}

export function buildPageUrl(basePath, form, extra = {}) {
  const params = contextParams(form);
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined && value !== null && value !== '') {
      params.set(key, String(value));
    }
  }
  return basePath + (params.size ? `?${params}` : '');
}

export function authFormAction(path, form) {
  return form.handoff ? buildPageUrl(path, form) : path;
}

const identifierMeta = {
  username: {
    tabLabel: '用户名',
    label: '用户名',
    inputType: 'text',
    autocomplete: 'username',
    placeholder: '如 alice_01',
    hint: '以字母或下划线开头，仅支持英文字母、数字和下划线。',
  },
  email: {
    tabLabel: '邮箱',
    label: '邮箱地址',
    inputType: 'email',
    autocomplete: 'email',
    placeholder: 'you@example.com',
    hint: '请输入常用邮箱，用于接收验证码和账号通知。',
  },
  phone: {
    tabLabel: '手机号',
    label: '手机号',
    inputType: 'tel',
    autocomplete: 'tel',
    placeholder: '13800138000 或 +8613800138000',
    hint: '支持中国大陆 11 位手机号，或带国际区号的手机号。',
  },
};

export const defaultBrand = '归一（UniHub）';
export const deviceBrand = '犇马';

const webmailDomains = {
  'gmail.com': { name: 'Gmail', url: 'https://mail.google.com' },
  'googlemail.com': { name: 'Gmail', url: 'https://mail.google.com' },
  'qq.com': { name: 'QQ 邮箱', url: 'https://mail.qq.com' },
  'foxmail.com': { name: 'QQ 邮箱', url: 'https://mail.qq.com' },
  '163.com': { name: '163 邮箱', url: 'https://mail.163.com' },
  '126.com': { name: '126 邮箱', url: 'https://mail.126.com' },
  'yeah.net': { name: 'Yeah 邮箱', url: 'https://mail.yeah.net' },
  'outlook.com': { name: 'Outlook', url: 'https://outlook.live.com' },
  'hotmail.com': { name: 'Outlook', url: 'https://outlook.live.com' },
  'live.com': { name: 'Outlook', url: 'https://outlook.live.com' },
  'icloud.com': { name: 'iCloud', url: 'https://www.icloud.com/mail' },
  'me.com': { name: 'iCloud', url: 'https://www.icloud.com/mail' },
  'feishu.cn': { name: '飞书邮箱', url: 'https://mail.feishu.cn' },
  'aliyun.com': { name: '阿里邮箱', url: 'https://mail.aliyun.com' },
};

function resolveWebmailShortcut(email) {
  if (typeof email !== 'string') return null;
  const at = email.lastIndexOf('@');
  if (at < 0) return null;
  return webmailDomains[email.slice(at + 1).trim().toLowerCase()] ?? null;
}

function renderRegisterSteps(step, { identifierType = 'email', secondaryIdentifierType = null, requirePassword = true } = {}) {
  const step1Label = identifierType === 'phone' ? '验证手机号' : '验证邮箱';
  const step2Label = requirePassword ? '设置密码' : '验证身份';
  const step3Label = secondaryIdentifierType === 'phone'
    ? '绑定手机（可选）'
    : secondaryIdentifierType === 'email'
      ? '绑定邮箱（可选）'
      : '';
  const step1State = step === 1 ? ' is-active' : ' is-done';
  const step2State = step === 2 ? ' is-active' : step > 2 ? ' is-done' : '';
  const step3State = step === 3 ? ' is-active' : '';
  return `<div class="register-steps${step3Label ? ' register-steps-three' : ''}" aria-label="注册进度">
<span class="register-step${step1State}"><span class="register-step-dot">${step > 1 ? '✓' : '1'}</span>${step1Label}</span>
<span class="register-step-line" aria-hidden="true"></span>
<span class="register-step${step2State}"><span class="register-step-dot">${step > 2 ? '✓' : '2'}</span>${step2Label}</span>${step3Label ? `
<span class="register-step-line" aria-hidden="true"></span>
<span class="register-step${step3State}"><span class="register-step-dot">3</span>${step3Label}</span>` : ''}
</div>`;
}

function brandPhrase(prefix, brand, suffix = '') {
  if (brand === defaultBrand) return `${prefix}${brand}${suffix}`;
  return `${prefix} ${brand}${suffix ? ` ${suffix}` : ''}`;
}

function renderIdentityShell({ title, heading, subtitle = '', bodyHtml, brand = defaultBrand }) {
  const includePasswordScript = bodyHtml.includes('data-password-policy')
    || bodyHtml.includes('data-password-toggle')
    || bodyHtml.includes('data-otp-input');
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)}</title><link rel="stylesheet" href="/portal.css"><link rel="stylesheet" href="/assets/account-controls.css">${includePasswordScript ? '<script src="/portal-password.js" defer></script>' : ''}</head>
<body class="identity-page"><main class="portal identity-card">
${brand === deviceBrand ? '<p class="device-brand">犇马 SuperWagie</p>' : brand ? '<a class="identity-brand" aria-label="归一（UniHub）首页" href="/"><img alt="UniHub · 归一" width="168" height="28" src="/assets/unihub-logo-cn-v1.png"></a>' : ''}
<h1>${escape(heading)}</h1>
${subtitle ? `<p class="identity-subtitle">${escape(subtitle)}</p>` : ''}
${bodyHtml}
${brand === deviceBrand ? '' : '<p class="identity-trust">由归一（UniHub）统一账号提供安全认证</p>'}
</main></body></html>`;
}

export function renderDeviceResult(message, brand = deviceBrand) {
  return renderIdentityShell({ brand, title: brand ? `设备授权 · ${brand}` : '设备授权', heading: '设备授权', bodyHtml: `<p role="status">${escape(message)}</p>` });
}

function payerLabel({ kind, name }) {
  return kind === 'enterprise' ? `企业 · ${name}` : name;
}

function payerSelect(accounts, selectedId) {
  const options = accounts.map(account =>
    `<option value="${escape(account.id)}"${selectedId === account.id ? ' selected' : ''}>${escape(payerLabel(account))}</option>`
  ).join('');
  return `<select id="payer" name="accountId" required>
    ${selectedId ? '' : '<option value="" selected disabled>选择付款账户</option>'}
    ${options}
  </select>`;
}

export function renderDeviceVerification({ challenge, csrf, message = '', userCode, account, user,
  accounts, activeAccount, selectedAccountId = activeAccount?.id, payerConfirmation, shareProfile = true }) {
  const form = `<form method="post" action="/device/verify/${escape(challenge.id)}">
<input type="hidden" name="csrf" value="${escape(csrf)}">`;
  const registerUrl = buildPageUrl('/register', { returnTo: '/device/verify/' + challenge.id });
  const signupLink = `<p><a href="${escape(registerUrl)}">创建并使用其他犇马账号</a></p>`;
  if (!userCode) {
    return renderIdentityShell({
      brand: deviceBrand, title: '核对设备码 · 犇马', heading: '核对设备码', subtitle: `请输入你正在使用的 ${challenge.appName} 显示的设备码。`,
      bodyHtml: `${message ? `<p role="alert">${escape(message)}</p>` : ''}<p>当前用户 ${escape(user.name || user.email || user.id)}</p>${form}
<label for="user-code">设备码</label>
<input id="user-code" name="userCode" placeholder="XXXX-XXXX" autocomplete="off" spellcheck="false" maxlength="9" required>
${accounts.length > 1 ? `<label for="payer">设备付款账户</label>${payerSelect(accounts, selectedAccountId)}` : ''}
<button name="decision" value="review">核对设备码</button></form>${signupLink}`,
    });
  }
  return renderIdentityShell({
    brand: deviceBrand, title: '确认设备授权 · 犇马', heading: '确认设备授权',
    bodyHtml: `<dl>
<dt>应用</dt><dd>${escape(challenge.appName)}</dd><dt>设备码</dt><dd><strong>${escape(userCode)}</strong></dd>
<dt>登录用户</dt><dd>${escape(user.name || user.id)}${user.email ? ` ${escape(user.email)}` : ''}</dd>
<dt>付款账户</dt><dd>${escape(payerLabel(account))}<br><small>${escape(account.id)}</small></dd>
</dl><p>授权后，应用可以读取你的姓名、邮箱或手机号、钱包余额、积分、会员和订单，并按你在该账户的权限发起充值和购买。</p>
<p>请确认此设备码与犇马中显示的一致。</p>
${form}<input type="hidden" name="userCode" value="${escape(userCode)}">
<input type="hidden" name="accountId" value="${escape(account.id)}">
<input type="hidden" name="payerConfirmation" value="${escape(payerConfirmation)}">
<label><input type="checkbox" name="shareProfile" value="true" ${shareProfile ? 'checked' : ''}> 允许犇马读取并修改所有接入应用共享的头像和显示名称。拒绝后仍可登录和购买。</label>
<button name="decision" value="approve">确认授权</button>
<button class="action-secondary" name="decision" value="deny">拒绝</button></form>${signupLink}`,
  });
}

function accountSelector({ accounts, activeAccount, csrf }) {
  return `
    <form class="account-selector" method="post" action="/api/session/account">
      <label for="payer">付款账户</label>
      ${activeAccount ? '' : '<p role="alert">当前付款账户已不可用，请重新选择。</p>'}
      <input type="hidden" name="csrf" value="${escape(csrf)}">
      <div class="account-controls">
        ${payerSelect(accounts, activeAccount?.id)}
        <button type="submit">切换</button>
      </div>
    </form>`;
}

export function renderPortalMain(context, failed) {
  const user = context?.user;
  const name = user ? escape(user.name || user.email || '用户') : '';
  return `<main class="portal">
      <header>
        <h1>归一（UniHub）</h1>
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
        <div class="portal-actions">
          <a class="action" href="/login">登录归一（UniHub）</a>
          <a class="action action-secondary" href="/register">注册账号</a>
        </div>`}
    </main>`;
}

export function renderPortal(context, failed) {
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>归一（UniHub）</title>
    <link rel="stylesheet" href="/portal.css"><link rel="stylesheet" href="/assets/account-controls.css">
  </head>
  <body>
    ${renderPortalMain(context, failed)}
  </body>
</html>`;
}

function passwordPolicySummary(policy) {
  return {
    minLength: Number.isInteger(policy?.minLength) && policy.minLength > 0 ? policy.minLength : 8,
    maxLength: Number.isInteger(policy?.maxLength) && policy.maxLength > 0 ? policy.maxLength : 256,
    characterTypesMin: Number.isInteger(policy?.characterTypesMin) && policy.characterTypesMin > 0 ? policy.characterTypesMin : 1,
    rejectSequences: policy?.rejectSequences !== false,
    rejectPwned: policy?.rejectPwned !== false,
    rejectUserInfo: policy?.rejectUserInfo !== false,
  };
}

function passwordRuleItems(policy) {
  const normalized = passwordPolicySummary(policy);
  const items = [
    { rule: 'length', state: 'idle', text: `至少 ${normalized.minLength} 位字符（最多 ${normalized.maxLength} 位）` },
    { rule: 'ascii', state: 'idle', text: '仅使用半角英文字母、数字、空格或标点' },
  ];
  if (normalized.characterTypesMin > 1) {
    items.push({
      rule: 'charTypes',
      state: 'idle',
      text: `大写字母、小写字母、数字和符号中至少使用 ${normalized.characterTypesMin} 类`,
    });
  }
  if (normalized.rejectSequences) {
    items.push({ rule: 'sequence', state: 'idle', text: '不包含连续或重复的字符组合（如 123、abc、aaa、qwerty）' });
  }
  if (normalized.rejectUserInfo) {
    items.push({ rule: 'userInfo', state: 'idle', text: '不包含账号、邮箱前缀或手机号信息' });
  }
  if (normalized.rejectPwned) {
    items.push({ rule: 'pwned', state: 'info', text: '不能使用常见已泄露密码（提交时自动校验）' });
  }
  return items;
}

function newPasswordFields(label, confirmLabel, policy, error, { identifierValue = '' } = {}) {
  const normalized = passwordPolicySummary(policy);
  const items = passwordRuleItems(normalized);
  const feedback = error ? `<div id="password-error" role="alert">
<strong>请修改密码</strong>
<ul>${error.split('\n').map((reason) => `<li>${escape(reason)}</li>`).join('')}</ul></div>` : '';
  return `<label for="password">${label}</label>
${feedback}
<div class="password-input-wrap">
<input id="password" name="password" type="password" minlength="${normalized.minLength}" maxlength="${normalized.maxLength}" autocomplete="new-password" required aria-describedby="password-hint${error ? ' password-error' : ''}"${error ? ' aria-invalid="true" autofocus' : ''}>
<button type="button" class="password-toggle" data-password-toggle="password" aria-pressed="false">显示</button>
</div>
<div id="password-hint" class="password-rules" data-password-policy="${escape(JSON.stringify(normalized))}" data-password-user-info="${escape(identifierValue)}">
<div class="password-strength" data-password-strength hidden><div class="password-strength-bars"><span></span><span></span><span></span></div><span class="password-strength-label"></span></div>
<div class="password-rules-passed" data-password-passed hidden><span>✓ 密码符合安全要求</span><button type="button" class="password-rules-expand" data-password-expand>查看规则</button></div>
<div class="password-rules-body" data-password-rules-body>
<p class="password-rules-title">密码要求</p>
<ul>${items.map((item) => `<li data-rule="${item.rule}" data-state="${item.state}">${escape(item.text)}</li>`).join('')}</ul>
</div>
</div>
<label for="confirm-password">${confirmLabel}</label>
<div class="password-input-wrap">
<input id="confirm-password" name="confirmPassword" type="password" minlength="${normalized.minLength}" maxlength="${normalized.maxLength}" autocomplete="new-password" required aria-describedby="confirm-password-feedback">
<button type="button" class="password-toggle" data-password-toggle="confirm-password" aria-pressed="false">显示</button>
</div>
<p id="confirm-password-feedback" class="field-hint password-match" aria-live="polite"></p>`;
}

export function renderLoginForm(form, message = '', {
  notice = '', identifierValue = '', referralCodeValue = form.referralCode ?? '', field = '', invalidCredentials = false,
} = {}) {
  const {
    registering,
    csrf,
    capabilities = defaultSignInExperience(),
    identifierType = 'username',
    authMode = 'password',
    region = 'cn',
  } = form;
  const brand = form.brand ?? defaultBrand;
  const title = registering ? brandPhrase('创建', brand, '账号') : brandPhrase('登录', brand);
  const currentPath = registering ? '/register' : '/login';
  const otherPath = registering ? '/login' : '/register';
  const switchUrl = buildPageUrl(otherPath, form, {
    ...(!registering && referralCodeValue ? { ref: referralCodeValue } : {}),
    ...(form.productAppId ? { product: form.productAppId } : {}),
  });
  const meta = identifierMeta[identifierType] ?? identifierMeta.username;
  const phonePlaceholder = region === 'us' ? '+1 415 555 0100' : meta.placeholder;

  if (registering && !capabilities.registrationEnabled) {
    return renderIdentityShell({
      brand, title,
      heading: title,
      bodyHtml: `<p role="alert">当前站点暂未开放自助注册，请直接登录或联系管理员。</p>
<p>已有账号？ <a href="${escape(switchUrl)}">返回登录</a></p>`,
    });
  }

  const availableIdentifiers = registering
    ? capabilities.signUp.identifiers
    : capabilities.signIn.methods.map((m) => m.identifier);
  const uniqueIdentifiers = [...new Set(availableIdentifiers)];
  const tabsHtml = uniqueIdentifiers.length > 1
    ? `<nav class="identity-tabs" aria-label="账号方式">${uniqueIdentifiers.map((id) => {
      const tab = identifierMeta[id] ?? identifierMeta.username;
      const href = buildPageUrl(currentPath, form, {
        method: id,
        ...(referralCodeValue ? { ref: referralCodeValue } : {}),
        ...(form.productAppId ? { product: form.productAppId } : {}),
      });
      const active = id === identifierType ? ' aria-current="page"' : '';
      return `<a href="${escape(href)}"${active}>${escape(tab.tabLabel)}</a>`;
    }).join('')}</nav>`
    : '';

  const currentSignInMethod = !registering
    ? capabilities.signIn.methods.find((m) => m.identifier === identifierType)
    : null;
  const useCodeFlow = registering
    ? (identifierType === 'email' || identifierType === 'phone') && capabilities.signUp.verify
    : authMode === 'code' && Boolean(currentSignInMethod?.verificationCode);

  const canSwitchAuthMode = !registering && currentSignInMethod?.password && currentSignInMethod?.verificationCode;
  const passwordModeUrl = canSwitchAuthMode
    ? buildPageUrl('/login', form, {
      method: identifierType,
      mode: 'password',
      ...(referralCodeValue ? { ref: referralCodeValue } : {}),
      ...(form.productAppId ? { product: form.productAppId } : {}),
    })
    : '';
  const codeModeUrl = canSwitchAuthMode
    ? buildPageUrl('/login', form, {
      method: identifierType,
      mode: 'code',
      ...(referralCodeValue ? { ref: referralCodeValue } : {}),
      ...(form.productAppId ? { product: form.productAppId } : {}),
    })
    : '';
  const authModeTabsHtml = canSwitchAuthMode
    ? `<nav class="auth-mode-tabs" aria-label="登录方式"><a href="${escape(passwordModeUrl)}"${!useCodeFlow ? ' aria-current="page"' : ''}>密码登录</a><a href="${escape(codeModeUrl)}"${useCodeFlow ? ' aria-current="page"' : ''}>验证码登录</a></nav>`
    : '';
  const secondaryIdentifierType = registering ? companionSignUpIdentifier(identifierType, capabilities) : null;
  const registerStepsHtml = registering && useCodeFlow
    ? renderRegisterSteps(1, {
      identifierType,
      secondaryIdentifierType,
      requirePassword: Boolean(capabilities.signUp.password),
    })
    : '';

  const forgotEnabled = Boolean(capabilities.forgotPassword?.email || capabilities.forgotPassword?.phone);
  const forgotUrl = !registering && forgotEnabled ? buildPageUrl('/forgot-password', form) : '';

  const alertsHtml = `${notice ? `<p role="status">${escape(notice)}</p>` : ''}${message && field !== 'password' ? `<p role="alert">${escape(message)}</p>` : ''}`;
  const inputName = identifierType === 'username' ? 'username' : 'identifier';
  const inputPlaceholder = identifierType === 'phone' ? phonePlaceholder : meta.placeholder;
  const consentAccountLabel = identifierType === 'phone' ? '手机号' : identifierType === 'email' ? '邮箱' : '账号信息';

  const consentBrand = brand === defaultBrand ? defaultBrand : ` ${escape(brand)} `;
  const referralFieldHtml = registering
    ? `<label for="referral-code">邀请码（选填）</label>
<input id="referral-code" name="referralCode" type="text" maxlength="16" value="${escape(referralCodeValue)}" placeholder="如有邀请码请填写" autocapitalize="characters" autocomplete="off" spellcheck="false">`
    : '';
  let formHtml;
  if (useCodeFlow) {
    formHtml = `<form method="post" action="${escape(authFormAction('/auth/code/send', form))}">
<input type="hidden" name="csrf" value="${escape(csrf)}">
<input type="hidden" name="intent" value="${registering ? 'register' : 'login'}">
<input type="hidden" name="identifierType" value="${escape(identifierType)}">
<label for="identifier">${escape(meta.label)}</label>
<input id="identifier" name="identifier" type="${meta.inputType}" value="${escape(identifierValue)}" placeholder="${escape(inputPlaceholder)}" autocomplete="${meta.autocomplete}" autocapitalize="none" spellcheck="false" required>
<p class="field-hint">${escape(meta.hint)}</p>
${referralFieldHtml}
<small>继续即表示同意${consentBrand}使用你的基本资料和${consentAccountLabel}识别账号。</small>
<button type="submit">获取验证码</button></form>`;
  } else {
    formHtml = `<form method="post" action="${escape(authFormAction(currentPath, form))}">
<input type="hidden" name="csrf" value="${escape(csrf)}">
<input type="hidden" name="identifierType" value="${escape(identifierType)}">
<label for="${escape(inputName)}">${escape(meta.label)}</label>
<input id="${escape(inputName)}" name="${escape(inputName)}" type="${meta.inputType}" value="${escape(identifierValue)}" placeholder="${escape(inputPlaceholder)}" autocomplete="username" autocapitalize="none" spellcheck="false" required>
${registering ? `<p class="field-hint">${escape(meta.hint)}</p>` : ''}
${registering ? newPasswordFields('设置密码', '确认密码', capabilities.passwordPolicy, field === 'password' ? message : '', { identifierValue }) : `<div class="field-label-row"><label for="password">密码</label>${forgotUrl ? `<a class="field-label-link" href="${escape(forgotUrl)}">忘记密码？</a>` : ''}</div>
<div class="password-input-wrap">
<input id="password" name="password" type="password" placeholder="请输入密码" autocomplete="current-password" required>
<button type="button" class="password-toggle" data-password-toggle="password" aria-pressed="false">显示</button>
</div>`}
${referralFieldHtml}
<small>继续即表示同意${consentBrand}使用你的基本资料和${consentAccountLabel}识别账号。</small>
<button type="submit">${registering ? '注册' : '登录'}</button></form>`;
  }

  const recoveryForm = invalidCredentials && canSwitchAuthMode && !useCodeFlow && identifierValue
    ? `<form method="post" action="${escape(authFormAction('/auth/code/send', form))}">
<input type="hidden" name="csrf" value="${escape(csrf)}">
<input type="hidden" name="intent" value="login">
<input type="hidden" name="identifierType" value="${escape(identifierType)}">
<input type="hidden" name="identifier" value="${escape(identifierValue)}">
<button type="submit" class="button-secondary">向此${identifierType === 'phone' ? '手机号' : '邮箱'}发送登录验证码</button></form>` : '';
  const auxLinks = [];
  if (forgotUrl && useCodeFlow) {
    auxLinks.push(`<a href="${escape(forgotUrl)}">忘记密码？</a>`);
  }
  const auxHtml = auxLinks.length ? `<div class="identity-links">${auxLinks.join('')}</div>` : '';
  const footerHtml = registering || capabilities.registrationEnabled
    ? `<p class="identity-switch">${registering ? '已有账号？' : '还没有账号？'} <a href="${escape(switchUrl)}">${registering ? '登录' : '注册'}</a></p>`
    : '';

  const registerSubtitle = registering && brand !== deviceBrand
    ? (form.productAppName
        ? `完成注册即可通行「${form.productAppName}」及归一（UniHub）全系生态应用。`
        : '一个归一（UniHub）账号通行全系应用、钱包与模型 API Key。')
    : '';

  return renderIdentityShell({
    brand, title,
    heading: title,
    subtitle: registerSubtitle,
    bodyHtml: `${registerStepsHtml}${tabsHtml}${authModeTabsHtml}${alertsHtml}${formHtml}${recoveryForm}${auxHtml}${footerHtml}`,
  });
}

export function renderForgotPasswordForm(form, message = '', { notice = '', identifierValue = '' } = {}) {
  const {
    csrf,
    capabilities = defaultSignInExperience(),
    identifierType = 'email',
    region = 'cn',
  } = form;
  const loginUrl = buildPageUrl('/login', form);
  const enabledTypes = [];
  if (capabilities.forgotPassword?.email) enabledTypes.push('email');
  if (capabilities.forgotPassword?.phone) enabledTypes.push('phone');

  if (!enabledTypes.length) {
    return renderIdentityShell({
      brand: form.brand, title: `找回密码 · ${form.brand ?? defaultBrand}`,
      heading: '找回密码',
      subtitle: '通过已绑定的邮箱或手机号验证码重置登录密码。',
      bodyHtml: `<p role="alert">当前认证服务尚未开启邮箱或短信找回密码通道，请联系管理员协助重置密码。</p>
<p><a href="${escape(loginUrl)}">返回登录</a></p>`,
    });
  }

  const activeType = enabledTypes.includes(identifierType) ? identifierType : enabledTypes[0];
  const meta = identifierMeta[activeType];
  const placeholder = activeType === 'phone' && region === 'us' ? '+1 415 555 0100' : meta.placeholder;
  const tabsHtml = enabledTypes.length > 1
    ? `<nav class="identity-tabs" aria-label="找回方式">${enabledTypes.map((id) => {
      const tab = identifierMeta[id];
      const href = buildPageUrl('/forgot-password', form, { method: id });
      const active = id === activeType ? ' aria-current="page"' : '';
      return `<a href="${escape(href)}"${active}>${escape(tab.tabLabel)}</a>`;
    }).join('')}</nav>`
    : '';

  return renderIdentityShell({
    brand: form.brand, title: `找回密码 · ${form.brand ?? defaultBrand}`,
    heading: '找回密码',
    subtitle: '输入已注册的邮箱或手机号获取验证码，验证通过后即可设置新密码。',
    bodyHtml: `${tabsHtml}${notice ? `<p role="status">${escape(notice)}</p>` : ''}${message ? `<p role="alert">${escape(message)}</p>` : ''}
<form method="post" action="${escape(authFormAction('/auth/code/send', form))}">
<input type="hidden" name="csrf" value="${escape(csrf)}">
<input type="hidden" name="intent" value="forgot_password">
<input type="hidden" name="identifierType" value="${escape(activeType)}">
<label for="identifier">${escape(meta.label)}</label>
<input id="identifier" name="identifier" type="${meta.inputType}" value="${escape(identifierValue)}" placeholder="${escape(placeholder)}" autocomplete="${meta.autocomplete}" autocapitalize="none" spellcheck="false" required>
<p class="field-hint">${escape(meta.hint)}</p>
<button type="submit">发送重置验证码</button></form>
<p><a href="${escape(loginUrl)}">返回登录</a></p>`,
  });
}

export function renderExpiredVerification(intent, returnPath, brand = defaultBrand, returnTo = '/') {
  const restarts = new Map([
    ['register', ['/register', '重新开始注册']],
    ['forgot_password', ['/forgot-password', '重新找回密码']],
    ['login', ['/login', '重新登录']],
  ]);
  const links = restarts.has(intent) ? [restarts.get(intent)] : [...restarts.values()];
  return renderIdentityShell({
    brand, title: `验证已过期 · ${brand}`,
    heading: '验证已过期',
    bodyHtml: `<p role="alert">当前页面的验证会话已失效，请重新获取验证码后继续。</p>
<div class="identity-links">${links.map(([path, label]) => `<a href="${escape(returnPath ?? buildPageUrl(path, { returnTo }))}">${label}</a>`).join('')}</div>`,
  });
}

export function renderCodeVerifyForm({
  brand = defaultBrand,
  csrf,
  intent,
  identifierType,
  identifierValue,
  secondaryIdentifierType = null,
  verified = false,
  registered = false,
  field = '',
  requirePassword = false,
  passwordPolicy,
  returnPath = '/login',
  verifyAction = '/auth/code/verify',
  resendAction = '/auth/code/resend',
}, message = '', notice = '') {
  const isRegister = intent === 'register';
  const isForgot = intent === 'forgot_password';
  const hasSecondaryStep = isRegister && !registered && Boolean(secondaryIdentifierType);
  const heading = registered ? brandPhrase('继续登录', brand) : isForgot ? '验证并重置密码' : isRegister ? '验证并完成注册' : '输入验证码登录';
  const title = `${heading} · ${brand}`;
  const targetLabel = identifierType === 'phone' ? '手机号' : '邮箱';
  const submitLabel = registered ? '继续登录' : isForgot ? '重置密码' : hasSecondaryStep ? '下一步' : isRegister ? '完成注册' : '验证并登录';

  const passwordFields = requirePassword && !registered
    ? newPasswordFields(isForgot ? '新密码' : '设置密码', isForgot ? '确认新密码' : '确认密码', passwordPolicy, field === 'password' ? message : '', { identifierValue })
    : '';

  const targetText = verified ? `已验证${targetLabel}` : `验证码已发送至${targetLabel}`;
  const webmail = !verified && identifierType === 'email' ? resolveWebmailShortcut(identifierValue) : null;
  const webmailLink = webmail
    ? `<a class="verify-webmail" href="${escape(webmail.url)}" target="_blank" rel="noopener noreferrer">去 ${escape(webmail.name)} 查收 ↗</a>`
    : '';
  const account = passwordFields
    ? `<div class="verify-target verify-target-row"><span>${targetText}：<strong>${escape(identifierValue)}</strong></span>${webmailLink}</div>
<input id="verified-account" class="sr-only" name="username" type="${identifierType === 'phone' ? 'tel' : 'email'}" value="${escape(identifierValue)}" autocomplete="username" readonly tabindex="-1">`
    : `<div class="verify-target verify-target-row"><span>${targetText}：<strong>${escape(identifierValue)}</strong></span>${webmailLink}</div>`;
  const registerStepsHtml = isRegister && !registered
    ? renderRegisterSteps(2, { identifierType, secondaryIdentifierType, requirePassword })
    : '';

  return renderIdentityShell({
    brand, title,
    heading,
    bodyHtml: `${registerStepsHtml}${registered ? `<p role="status">账号已创建。${requirePassword ? '注册密码已保存。' : ''}</p>` : ''}
${verified && field === 'password' ? '<p class="field-hint">可以直接修改密码，无需重新获取验证码。</p>' : ''}
${notice ? `<p role="status">${escape(notice)}</p>` : ''}${message && field !== 'password' ? `<p role="alert">${escape(message)}</p>` : ''}
<form method="post" action="${escape(verifyAction)}">
<input type="hidden" name="csrf" value="${escape(csrf)}">
${account}
${verified ? '' : `<label for="verify-code">验证码</label>
<input id="verify-code" name="code" inputmode="numeric" autocomplete="one-time-code" autocapitalize="none" spellcheck="false" maxlength="6" data-otp-input="6"${intent === 'login' ? ' data-auto-submit="true"' : ''} required>`}
${passwordFields}
<button type="submit">${submitLabel}</button></form>
${verified ? '' : `<form method="post" action="${escape(resendAction)}">
<input type="hidden" name="csrf" value="${escape(csrf)}">
<button type="submit" class="button-secondary">重新发送验证码</button></form>`}
<p class="identity-switch"><a href="${escape(returnPath)}">${registered ? '前往登录页' : '返回修改账号'}</a></p>`,
  });
}

export function renderSecondaryBindForm({
  brand = defaultBrand,
  csrf,
  primaryIdentifierType,
  primaryIdentifierValue,
  secondaryIdentifierType,
  secondaryIdentifierValue = '',
  secondaryCodeSent = false,
  requirePassword = false,
  registered = false,
  conflictLoginUrl = '',
  region = 'cn',
  sendAction = '/auth/register/bind/send',
  resendAction = '/auth/register/bind/resend',
  confirmAction = '/auth/register/bind/confirm',
  changeAction = '/auth/register/bind/change',
  skipAction = '/auth/register/bind/skip',
  loginUrl = '/login',
}, message = '', notice = '') {
  const primaryLabel = primaryIdentifierType === 'phone' ? '手机号' : '邮箱';
  const secondaryLabel = secondaryIdentifierType === 'phone' ? '手机号' : '邮箱';
  const meta = identifierMeta[secondaryIdentifierType] ?? identifierMeta.email;
  const placeholder = secondaryIdentifierType === 'phone' && region === 'us' ? '+1 415 555 0100' : meta.placeholder;

  if (registered) {
    const heading = brandPhrase('继续登录', brand);
    return renderIdentityShell({
      brand,
      title: `${heading} · ${brand}`,
      heading,
      bodyHtml: `<p role="status">账号已创建。${requirePassword ? '注册密码已保存。' : ''}</p>
${notice ? `<p role="status">${escape(notice)}</p>` : ''}${message ? `<p role="alert">${escape(message)}</p>` : ''}
<form method="post" action="${escape(skipAction)}">
<input type="hidden" name="csrf" value="${escape(csrf)}">
<button type="submit">继续登录</button></form>
<p class="identity-switch"><a href="${escape(loginUrl)}">前往登录页</a></p>`,
    });
  }

  const heading = secondaryCodeSent ? `验证并绑定${secondaryLabel}` : `绑定${secondaryLabel}（可选）`;
  const subtitle = secondaryCodeSent
    ? `验证通过后将同时绑定该${secondaryLabel}并完成账号注册。`
    : `同时绑定常用${secondaryLabel}后，日后使用邮箱或手机号均可登录同一账号，避免重复注册两个账号。`;
  const stepsHtml = renderRegisterSteps(3, {
    identifierType: primaryIdentifierType,
    secondaryIdentifierType,
    requirePassword,
  });
  const primaryBadge = `<div class="verify-target verify-target-row"><span>已验证${primaryLabel}：<strong>${escape(primaryIdentifierValue)}</strong></span></div>`;
  const conflictHtml = conflictLoginUrl
    ? `<p class="identity-switch"><a href="${escape(conflictLoginUrl)}">已有账号？直接登录原账号</a></p>`
    : '';
  const alertsHtml = `${notice ? `<p role="status">${escape(notice)}</p>` : ''}${message ? `<p role="alert">${escape(message)}</p>` : ''}${conflictHtml}`;

  if (secondaryCodeSent) {
    const webmail = secondaryIdentifierType === 'email' ? resolveWebmailShortcut(secondaryIdentifierValue) : null;
    const webmailLink = webmail
      ? `<a class="verify-webmail" href="${escape(webmail.url)}" target="_blank" rel="noopener noreferrer">去 ${escape(webmail.name)} 查收 ↗</a>`
      : '';
    const secondaryBadge = `<div class="verify-target verify-target-row"><span>验证码已发送至${secondaryLabel}：<strong>${escape(secondaryIdentifierValue)}</strong></span>${webmailLink}</div>`;
    return renderIdentityShell({
      brand,
      title: `${heading} · ${brand}`,
      heading,
      subtitle,
      bodyHtml: `${stepsHtml}${primaryBadge}${secondaryBadge}${alertsHtml}
<form method="post" action="${escape(confirmAction)}">
<input type="hidden" name="csrf" value="${escape(csrf)}">
<label for="secondary-code">${escape(secondaryLabel)}验证码</label>
<input id="secondary-code" name="code" inputmode="numeric" autocomplete="one-time-code" autocapitalize="none" spellcheck="false" maxlength="6" data-otp-input="6" required>
<button type="submit">绑定并完成注册</button></form>
<form method="post" action="${escape(resendAction)}">
<input type="hidden" name="csrf" value="${escape(csrf)}">
<button type="submit" class="button-secondary">重新发送验证码</button></form>
<form method="post" action="${escape(changeAction)}">
<input type="hidden" name="csrf" value="${escape(csrf)}">
<button type="submit" class="button-secondary">更换${escape(secondaryLabel)}</button></form>
<form method="post" action="${escape(skipAction)}">
<input type="hidden" name="csrf" value="${escape(csrf)}">
<button type="submit" class="button-secondary">暂不绑定，直接完成注册</button></form>`,
    });
  }

  return renderIdentityShell({
    brand,
    title: `${heading} · ${brand}`,
    heading,
    subtitle,
    bodyHtml: `${stepsHtml}${primaryBadge}${alertsHtml}
<form method="post" action="${escape(sendAction)}">
<input type="hidden" name="csrf" value="${escape(csrf)}">
<label for="secondary-identifier">${escape(meta.label)}（选填）</label>
<input id="secondary-identifier" name="identifier" type="${meta.inputType}" value="${escape(secondaryIdentifierValue)}" placeholder="${escape(placeholder)}" autocomplete="${meta.autocomplete}" autocapitalize="none" spellcheck="false" required>
<p class="field-hint">${escape(meta.hint)}</p>
<button type="submit">获取${escape(secondaryLabel)}验证码</button></form>
<form method="post" action="${escape(skipAction)}">
<input type="hidden" name="csrf" value="${escape(csrf)}">
<button type="submit" class="button-secondary">暂不绑定，直接完成注册</button></form>`,
  });
}

const mfaFactorLabels = new Map([
  ['Totp', '身份验证器动态码'],
  ['BackupCode', '备用恢复码'],
]);

export function renderMfaForm({ csrf, factors, loginUrl = '/login', action = '/login/mfa', brand = defaultBrand }, message = '') {
  const options = factors.map((factor) => `<option value="${escape(factor)}">${escape(mfaFactorLabels.get(factor) ?? factor)}</option>`).join('');
  return renderIdentityShell({
    brand, title: `两步验证 · ${brand}`,
    heading: '两步验证',
    bodyHtml: `${message ? `<p role="alert">${escape(message)}</p>` : ''}
<form method="post" action="${escape(action)}">
<input type="hidden" name="csrf" value="${escape(csrf)}">
${factors.length > 1
      ? `<label for="mfa-factor">验证方式</label><select id="mfa-factor" name="factor">${options}</select>`
      : `<input type="hidden" name="factor" value="${escape(factors[0])}">`}
<label for="mfa-code">${escape(factors.length === 1 ? (mfaFactorLabels.get(factors[0]) ?? '验证码') : '验证码')}</label>
<input id="mfa-code" name="code" autocomplete="one-time-code" autocapitalize="none" spellcheck="false" required>
<button type="submit">验证并登录</button></form>
<p><a href="${escape(loginUrl)}">返回重新登录</a></p>`,
  });
}
