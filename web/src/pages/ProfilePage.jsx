import React, { useEffect, useRef, useState } from 'react';
import { Camera, CheckCircle2, KeyRound, Link2, Mail, RefreshCw, ShieldCheck, Smartphone, Trash2, User, X } from 'lucide-react';
import { apiRequest } from '../lib/api.js';
import { NavLink } from '../components/Layout.jsx';

const MAX_AVATAR_BYTES = 512 * 1024;
const ACCEPTED_TYPES = new Set(['image/png', 'image/jpeg']);

const PROFILE_ERRORS = {
  invalid_request: '提交的资料格式无效，请检查后重试。',
  invalid_avatar: '头像图片无法解析，请重新选择有效的 PNG 或 JPEG 图片。',
  profile_not_found: '未找到当前用户资料，请刷新页面重试。',
  login_required: '登录状态已失效，请重新登录。',
  invalid_credentials: '当前登录密码不正确，请核对后重试。',
  invalid_verification_code: '验证码不正确，请核对后重试。',
  verification_code_expired: '验证码已过期或不存在，请重新获取验证码。',
  identifier_already_in_use: '该邮箱或手机号已被其他账号使用，无法绑定到当前账号。',
  identifier_unchanged: '输入的新号码与当前已绑定信息相同。',
  identity_verification_expired: '当前身份验证已超时，请重新完成第 1 步身份验证。',
  oidc_token_expired: '当前认证凭证已过期，请重新完成第 1 步身份验证。',
  flow_expired: '当前验证流程已过期，请重新开始绑定。',
  rate_limited: '验证码发送或尝试过于频繁，请稍后再试。',
  contact_binding_unavailable: '认证服务尚未开启账号绑定权限，请联系管理员。',
  session_relogin_required: '当前会话凭证已过期，请退出并重新登录后再绑定。',
};

function initialProfileFromSession(session) {
  return {
    id: session?.user?.id ?? '',
    name: session?.user?.name ?? '',
    displayName: session?.user?.name ?? '',
    email: session?.user?.email ?? '',
    phone: session?.user?.phone ?? '',
    avatarAvailable: Boolean(session?.profile?.avatarAvailable),
    version: String(session?.profile?.version ?? '1'),
  };
}

function formatMaskedPhone(phone) {
  if (!phone || typeof phone !== 'string') return '';
  const hasPlus = phone.trim().startsWith('+');
  const digits = phone.trim().replace(/[\s\-()+]+/g, '');
  if (!/^\d{7,15}$/.test(digits)) return '';
  const cn = /^86(1[3-9]\d{9})$/.exec(digits);
  if (cn) return `${cn[1].slice(0, 3)}****${cn[1].slice(-4)}`;
  if (!hasPlus && /^1[3-9]\d{9}$/.test(digits)) return `${digits.slice(0, 3)}****${digits.slice(-4)}`;
  if (digits.length >= 11) return `+${digits.slice(0, 4)}****${digits.slice(-4)}`;
  if (digits.length <= 7) return `${digits.slice(0, 2)}****${digits.slice(-2)}`;
  return `${digits.slice(0, 3)}****${digits.slice(-4)}`;
}

function defaultVerificationMethods(profile) {
  const methods = ['password'];
  if (profile.email) methods.push('email_code');
  if (profile.phone) methods.push('phone_code');
  return methods;
}

function resolveErrorMessage(err) {
  if (err?.data?.message && typeof err.data.message === 'string') return err.data.message;
  if (err?.code && PROFILE_ERRORS[err.code]) return PROFILE_ERRORS[err.code];
  return err?.message || '操作未完成，请稍后重试。';
}

function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('invalid_avatar'));
    reader.readAsDataURL(file);
  });
}

function loadImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('invalid_avatar'));
    img.src = dataUrl;
  });
}

function dataUrlPayload(dataUrl) {
  const comma = dataUrl.indexOf(',');
  if (comma === -1) return { base64: '', byteLength: 0 };
  const base64 = dataUrl.slice(comma + 1);
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return { base64, byteLength: Math.floor((base64.length * 3) / 4) - padding };
}

async function prepareAvatarPayload(file) {
  if (!ACCEPTED_TYPES.has(file.type)) {
    throw new Error('仅支持 PNG 或 JPEG 格式图片。');
  }
  if (file.size <= MAX_AVATAR_BYTES) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    return { contentType: file.type, dataBase64: bytesToBase64(bytes) };
  }
  const dataUrl = await readAsDataUrl(file);
  const img = await loadImage(dataUrl);
  const size = 256;
  const side = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
  if (!side) throw new Error('头像图片尺寸无效，请重新选择。');
  const sx = Math.floor(((img.naturalWidth || img.width) - side) / 2);
  const sy = Math.floor(((img.naturalHeight || img.height) - side) / 2);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('当前浏览器不支持自动压缩大图，请上传不超过 512 KB 的 PNG 或 JPEG 图片。');
  ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);

  const png = dataUrlPayload(canvas.toDataURL('image/png'));
  if (png.byteLength > 0 && png.byteLength <= MAX_AVATAR_BYTES) {
    return { contentType: 'image/png', dataBase64: png.base64 };
  }
  const jpeg = dataUrlPayload(canvas.toDataURL('image/jpeg', 0.88));
  if (jpeg.byteLength > 0 && jpeg.byteLength <= MAX_AVATAR_BYTES) {
    return { contentType: 'image/jpeg', dataBase64: jpeg.base64 };
  }
  throw new Error('头像文件超过 512 KB，请裁剪或压缩后重试。');
}

const METHOD_LABELS = {
  password: '登录密码',
  email_code: '原邮箱验证码',
  phone_code: '原手机验证码',
};

const WEBMAIL_DOMAINS = {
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
  return WEBMAIL_DOMAINS[email.slice(at + 1).trim().toLowerCase()] ?? null;
}

export function ProfilePage({ session, locationSearch = '', onNavigate, onRefreshSession }) {
  const [profile, setProfile] = useState(() => initialProfileFromSession(session));
  const [displayName, setDisplayName] = useState(() => session?.user?.name ?? '');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const fileInputRef = useRef(null);

  const [bindingType, setBindingType] = useState(null);
  const [bindingStep, setBindingStep] = useState('verify_identity');
  const [availableMethods, setAvailableMethods] = useState(() => defaultVerificationMethods(initialProfileFromSession(session)));
  const [identityMethod, setIdentityMethod] = useState('password');
  const [currentPassword, setCurrentPassword] = useState('');
  const [identityCode, setIdentityCode] = useState('');
  const [identityCodeSent, setIdentityCodeSent] = useState(false);
  const [identityCooldown, setIdentityCooldown] = useState(0);
  const [mfaFactors, setMfaFactors] = useState([]);
  const [mfaFactor, setMfaFactor] = useState('Totp');
  const [mfaCode, setMfaCode] = useState('');
  const [flowId, setFlowId] = useState('');
  const [targetInput, setTargetInput] = useState('');
  const [targetCode, setTargetCode] = useState('');
  const [targetCodeSent, setTargetCodeSent] = useState(false);
  const [targetCooldown, setTargetCooldown] = useState(0);
  const [bindingBusy, setBindingBusy] = useState(false);
  const [bindingNotice, setBindingNotice] = useState('');
  const [bindingError, setBindingError] = useState('');

  async function refreshProfile() {
    setLoading(true);
    setError('');
    try {
      const res = await apiRequest('/api/me/profile');
      setProfile(res.data);
      setDisplayName(res.data.displayName ?? '');
    } catch (err) {
      setError(resolveErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }

  const autoOpenedBindRef = useRef('');

  useEffect(() => {
    refreshProfile().catch(() => {});
  }, [session?.user?.id]);

  useEffect(() => {
    const requestedBind = new URLSearchParams(locationSearch || '').get('bind');
    if (requestedBind !== 'email' && requestedBind !== 'phone') {
      autoOpenedBindRef.current = '';
      return;
    }
    const key = `${session?.user?.id ?? ''}:${requestedBind}`;
    if (autoOpenedBindRef.current === key) return;
    autoOpenedBindRef.current = key;
    openBindingPanel(requestedBind).catch(() => {});
  }, [locationSearch, session?.user?.id]);

  useEffect(() => {
    if (identityCooldown <= 0 && targetCooldown <= 0) return undefined;
    const timer = setInterval(() => {
      setIdentityCooldown((prev) => (prev > 0 ? prev - 1 : 0));
      setTargetCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [identityCooldown > 0, targetCooldown > 0]);

  function closeBindingPanel() {
    setBindingType(null);
    setBindingStep('verify_identity');
    setCurrentPassword('');
    setIdentityCode('');
    setIdentityCodeSent(false);
    setIdentityCooldown(0);
    setMfaFactors([]);
    setMfaCode('');
    setFlowId('');
    setTargetInput('');
    setTargetCode('');
    setTargetCodeSent(false);
    setTargetCooldown(0);
    setBindingNotice('');
    setBindingError('');
  }

  async function openBindingPanel(targetType) {
    const fallbackMethods = defaultVerificationMethods(profile);
    setBindingType(targetType);
    setBindingStep('verify_identity');
    setAvailableMethods(fallbackMethods);
    setIdentityMethod(fallbackMethods[0] || 'password');
    setCurrentPassword('');
    setIdentityCode('');
    setIdentityCodeSent(false);
    setIdentityCooldown(0);
    setMfaFactors([]);
    setMfaCode('');
    setFlowId('');
    setTargetInput('');
    setTargetCode('');
    setTargetCodeSent(false);
    setTargetCooldown(0);
    setBindingNotice('');
    setBindingError('');

    try {
      const res = await apiRequest('/api/me/contact/options');
      const methods = Array.isArray(res.data?.verificationMethods) && res.data.verificationMethods.length
        ? res.data.verificationMethods
        : fallbackMethods;
      setAvailableMethods(methods);
      setIdentityMethod((current) => (methods.includes(current) ? current : methods[0]));
    } catch {
      // Keep locally inferred methods when options request fails transiently.
    }
  }

  function switchIdentityMethod(nextMethod) {
    setIdentityMethod(nextMethod);
    setCurrentPassword('');
    setIdentityCode('');
    setIdentityCodeSent(false);
    setFlowId('');
    setBindingError('');
    setBindingNotice('');
  }

  async function handleSendIdentityCode() {
    if (bindingBusy || identityCooldown > 0) return;
    const channel = identityMethod === 'phone_code' ? 'phone' : 'email';
    setBindingBusy(true);
    setBindingError('');
    setBindingNotice('');
    try {
      const res = await apiRequest('/api/me/contact/verify-identity/send-code', {
        method: 'POST',
        csrf: session.csrf,
        body: { channel, ...(identityCodeSent && flowId ? { flowId } : {}) },
      });
      setFlowId(res.data.flowId);
      setIdentityCodeSent(true);
      setIdentityCooldown(Number(res.data.resendAfter) || 60);
      setBindingNotice(`验证码已发送至 ${res.data.targetHint}，请查收并输入。`);
    } catch (err) {
      if (err?.data?.retry_after) setIdentityCooldown(Number(err.data.retry_after) || 60);
      setBindingError(resolveErrorMessage(err));
    } finally {
      setBindingBusy(false);
    }
  }

  async function handleVerifyIdentity(e) {
    e.preventDefault();
    if (bindingBusy) return;
    setBindingBusy(true);
    setBindingError('');
    setBindingNotice('');
    try {
      const body = identityMethod === 'password'
        ? { method: 'password', password: currentPassword }
        : { method: 'code', flowId, code: identityCode.trim() };
      const res = await apiRequest('/api/me/contact/verify-identity', {
        method: 'POST',
        csrf: session.csrf,
        body,
      });
      setCurrentPassword('');
      if (res.data.status === 'mfa_required') {
        const factors = res.data.factors ?? ['Totp'];
        setFlowId(res.data.flowId);
        setMfaFactors(factors);
        setMfaFactor(factors[0] ?? 'Totp');
        setMfaCode('');
        setBindingStep('verify_mfa');
        setBindingNotice('当前账号已启用两步验证，请输入动态码完成身份核验。');
        return;
      }
      setFlowId(res.data.flowId);
      setBindingStep('bind_target');
      setBindingNotice('当前账号身份核验通过，请填写并验证要绑定的新号码。');
    } catch (err) {
      setBindingError(resolveErrorMessage(err));
    } finally {
      setBindingBusy(false);
    }
  }

  async function handleVerifyMfa(e) {
    e.preventDefault();
    if (bindingBusy) return;
    setBindingBusy(true);
    setBindingError('');
    setBindingNotice('');
    try {
      const res = await apiRequest('/api/me/contact/verify-identity', {
        method: 'POST',
        csrf: session.csrf,
        body: { method: 'mfa', flowId, factor: mfaFactor, code: mfaCode.trim() },
      });
      setFlowId(res.data.flowId);
      setMfaCode('');
      setBindingStep('bind_target');
      setBindingNotice('身份核验通过，请填写并验证要绑定的新号码。');
    } catch (err) {
      setBindingError(resolveErrorMessage(err));
    } finally {
      setBindingBusy(false);
    }
  }

  async function handleSendTargetCode() {
    if (bindingBusy || targetCooldown > 0 || !bindingType) return;
    if (!targetInput.trim()) {
      setBindingError(bindingType === 'phone' ? '请输入要绑定的手机号。' : '请输入要绑定的邮箱地址。');
      return;
    }
    setBindingBusy(true);
    setBindingError('');
    setBindingNotice('');
    try {
      const res = await apiRequest('/api/me/contact/bind/send-code', {
        method: 'POST',
        csrf: session.csrf,
        body: {
          flowId,
          identifierType: bindingType,
          identifier: targetInput.trim(),
        },
      });
      setTargetCodeSent(true);
      setTargetCooldown(Number(res.data.resendAfter) || 60);
      setBindingNotice(`验证码已发送至 ${res.data.identifier}，输入验证码后即可完成绑定。`);
    } catch (err) {
      if (err?.code === 'identity_verification_expired' || err?.code === 'oidc_token_expired' || err?.code === 'flow_expired') {
        setBindingStep('verify_identity');
        setFlowId('');
        setTargetCodeSent(false);
      }
      if (err?.data?.retry_after) setTargetCooldown(Number(err.data.retry_after) || 60);
      setBindingError(resolveErrorMessage(err));
    } finally {
      setBindingBusy(false);
    }
  }

  async function handleConfirmBind(e) {
    e.preventDefault();
    if (bindingBusy || !bindingType) return;
    setBindingBusy(true);
    setBindingError('');
    setBindingNotice('');
    try {
      const res = await apiRequest('/api/me/contact/bind/confirm', {
        method: 'POST',
        csrf: session.csrf,
        body: { flowId, code: targetCode.trim() },
      });
      setProfile(res.data);
      setDisplayName(res.data.displayName ?? '');
      if (onRefreshSession) await onRefreshSession();
      const label = bindingType === 'phone' ? '手机号' : '邮箱';
      closeBindingPanel();
      setError('');
      setNotice(`${label}已成功绑定至当前账号，现在您可以使用已绑定的邮箱或手机号登录同一账号。`);
    } catch (err) {
      if (err?.code === 'identity_verification_expired' || err?.code === 'oidc_token_expired' || err?.code === 'flow_expired') {
        setBindingStep('verify_identity');
        setFlowId('');
        setTargetCodeSent(false);
      } else if (err?.code === 'identifier_already_in_use') {
        setTargetCode('');
        setTargetCodeSent(false);
        setTargetCooldown(0);
      }
      setBindingError(resolveErrorMessage(err));
    } finally {
      setBindingBusy(false);
    }
  }

  async function saveDisplayName(e) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await apiRequest('/api/me/profile', {
        method: 'PATCH',
        csrf: session.csrf,
        body: { displayName: displayName.trim() },
      });
      setProfile(res.data);
      setDisplayName(res.data.displayName ?? '');
      if (onRefreshSession) await onRefreshSession();
      setNotice('显示名称已保存，并同步至归一（UniHub）及已授权共享资料的应用。');
    } catch (err) {
      setError(resolveErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleAvatarChange(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const payload = await prepareAvatarPayload(file);
      const res = await apiRequest('/api/me/avatar', {
        method: 'PUT',
        csrf: session.csrf,
        body: payload,
      });
      setProfile(res.data);
      if (onRefreshSession) await onRefreshSession();
      setNotice('头像已更新，并同步至归一（UniHub）及已授权共享资料的应用。');
    } catch (err) {
      setError(resolveErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function removeAvatar() {
    if (busy || !profile.avatarAvailable) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await apiRequest('/api/me/avatar', {
        method: 'DELETE',
        csrf: session.csrf,
      });
      setProfile(res.data);
      if (onRefreshSession) await onRefreshSession();
      setNotice('已恢复默认头像。');
    } catch (err) {
      setError(resolveErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const avatarSrc = profile.avatarAvailable
    ? `/api/me/avatar?v=${encodeURIComponent(profile.version || '1')}`
    : null;
  const maskedPhone = formatMaskedPhone(profile.phone);
  const fallbackInitial = Array.from((profile.displayName || profile.email || maskedPhone || 'U').trim())[0] || 'U';
  const nameUnchanged = displayName.trim() === (profile.displayName ?? '');
  const isReplacingTarget = bindingType === 'email' ? Boolean(profile.email) : bindingType === 'phone' ? Boolean(profile.phone) : false;
  const bindingTitle = bindingType === 'phone'
    ? (isReplacingTarget ? '更换绑定手机号' : '绑定手机号')
    : (isReplacingTarget ? '更换绑定邮箱' : '绑定邮箱');

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#142B35]">个人资料</h1>
          <p className="mt-1 text-sm text-[#142B35]/65">
            管理您的头像、显示名称及绑定的邮箱与手机号，修改后会同步展示在企业成员列表、企业邀请页及已授权共享资料的接入应用中。
          </p>
        </div>
        <button
          type="button"
          onClick={refreshProfile}
          disabled={loading || busy || bindingBusy}
          className="inline-flex items-center gap-1.5 rounded-xl border border-[#DEE8EC] bg-white px-3.5 py-2 text-xs font-medium text-[#142B35]/80 hover:border-[#087F8C] disabled:opacity-50"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          刷新资料
        </button>
      </div>

      {notice && (
        <div role="status" className="flex items-center gap-2 rounded-xl border border-[#35C4A3]/40 bg-[#35C4A3]/15 px-4 py-3 text-sm text-[#142B35]">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-[#087F8C]" />
          <span>{notice}</span>
        </div>
      )}
      {error && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[300px_1fr]">
        <section aria-label="头像设置" className="rounded-2xl border border-[#DEE8EC] bg-white p-6 space-y-5">
          <div className="text-sm font-bold text-[#142B35]">个人头像</div>
          <div className="flex flex-col items-center gap-4 text-center">
            {avatarSrc ? (
              <img
                src={avatarSrc}
                alt="当前个人头像"
                className="h-24 w-24 rounded-full border border-[#DEE8EC] object-cover shadow-xs"
              />
            ) : (
              <div
                aria-hidden="true"
                className="flex h-24 w-24 items-center justify-center rounded-full border border-[#DEE8EC] bg-[#087F8C]/10 text-2xl font-bold text-[#087F8C]"
              >
                {fallbackInitial}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#087F8C] px-4 py-2 text-xs font-semibold text-white hover:bg-[#066973] disabled:opacity-50"
              >
                <Camera className="h-3.5 w-3.5" />
                {profile.avatarAvailable ? '更换头像' : '上传头像'}
              </button>
              {profile.avatarAvailable && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={removeAvatar}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#DEE8EC] bg-white px-3.5 py-2 text-xs font-medium text-[#142B35]/80 hover:border-red-200 hover:bg-red-50 hover:text-red-700 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  移除头像
                </button>
              )}
            </div>

            <input
              ref={fileInputRef}
              id="unihub-avatar-upload"
              type="file"
              accept="image/png,image/jpeg"
              aria-label="上传个人头像"
              onChange={handleAvatarChange}
              disabled={busy}
              className="hidden"
            />
            <p className="text-xs leading-relaxed text-[#142B35]/60">
              支持 PNG、JPEG 格式（单次上传不超过 512 KB，超过时自动裁剪压缩为 256×256）。
            </p>
          </div>
        </section>

        <section aria-label="基本资料" className="rounded-2xl border border-[#DEE8EC] bg-white p-6 space-y-5">
          <div className="flex items-center gap-2 text-sm font-bold text-[#142B35]">
            <User className="h-4 w-4 text-[#087F8C]" />
            基本资料
          </div>

          <div className="space-y-2">
            <dl className="divide-y divide-[#DEE8EC] rounded-xl border border-[#DEE8EC] bg-[#F3F8FA]/70 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                <div className="min-w-0 space-y-1">
                  <dt className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs text-[#142B35]/60">
                    <Mail className="h-3.5 w-3.5 shrink-0 text-[#087F8C]" />
                    绑定邮箱
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${profile.email ? 'bg-[#35C4A3]/15 text-[#066973]' : 'bg-amber-50 text-amber-700'}`}>
                      {profile.email ? '已绑定' : '未绑定'}
                    </span>
                  </dt>
                  <dd className="font-medium text-[#142B35] break-all">{profile.email || '未绑定（绑定后支持邮箱登录与找回密码）'}</dd>
                </div>
                <button
                  type="button"
                  disabled={busy || bindingBusy}
                  onClick={() => (bindingType === 'email' ? closeBindingPanel() : openBindingPanel('email'))}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#DEE8EC] bg-white px-3 py-1.5 text-xs font-medium text-[#087F8C] hover:border-[#087F8C] disabled:opacity-50"
                >
                  <Link2 className="h-3.5 w-3.5 shrink-0" />
                  {profile.email ? '更换邮箱' : '绑定邮箱'}
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
                <div className="min-w-0 space-y-1">
                  <dt className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs text-[#142B35]/60">
                    <Smartphone className="h-3.5 w-3.5 shrink-0 text-[#087F8C]" />
                    绑定手机号
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${maskedPhone ? 'bg-[#35C4A3]/15 text-[#066973]' : 'bg-amber-50 text-amber-700'}`}>
                      {maskedPhone ? '已绑定' : '未绑定'}
                    </span>
                  </dt>
                  <dd className="font-medium text-[#142B35] break-all">{maskedPhone || '未绑定（绑定后支持短信验证码登录与找回密码）'}</dd>
                </div>
                <button
                  type="button"
                  disabled={busy || bindingBusy}
                  onClick={() => (bindingType === 'phone' ? closeBindingPanel() : openBindingPanel('phone'))}
                  className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-[#DEE8EC] bg-white px-3 py-1.5 text-xs font-medium text-[#087F8C] hover:border-[#087F8C] disabled:opacity-50"
                >
                  <Link2 className="h-3.5 w-3.5 shrink-0" />
                  {maskedPhone ? '更换手机号' : '绑定手机号'}
                </button>
              </div>

              <div className="px-4 py-3.5 space-y-1">
                <dt className="whitespace-nowrap text-xs text-[#142B35]/60">归一（UniHub）用户 ID</dt>
                <dd className="font-mono text-xs text-[#142B35]/80 break-all">{profile.id || '—'}</dd>
              </div>
            </dl>
            <p className="text-xs text-[#142B35]/60">
              邮箱与手机号可绑定在同一账号下，绑定后使用邮箱或手机号均可登录同一账号，共享个人账户、钱包余额与企业成员席位。
            </p>
          </div>

          {bindingType && (
            <div
              role="region"
              aria-label={bindingTitle}
              className="rounded-2xl border border-[#087F8C]/30 bg-[#F3F8FA]/60 p-5 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-sm font-bold text-[#142B35]">{bindingTitle}</h2>
                  <span className="rounded-full bg-[#087F8C]/10 px-2.5 py-0.5 text-xs font-medium text-[#087F8C]">
                    {bindingStep === 'bind_target'
                      ? `第 2/2 步 · 验证新${bindingType === 'phone' ? '手机号' : '邮箱'}`
                      : '第 1/2 步 · 验证当前账号身份'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={closeBindingPanel}
                  disabled={bindingBusy}
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-[#142B35]/65 hover:bg-white hover:text-[#142B35] disabled:opacity-50"
                >
                  <X className="h-3.5 w-3.5" />
                  取消
                </button>
              </div>

              {bindingNotice && (
                <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#35C4A3]/40 bg-[#35C4A3]/15 px-3.5 py-2.5 text-xs text-[#142B35]">
                  <span>{bindingNotice}</span>
                  {(() => {
                    const mailTarget = bindingStep === 'bind_target' && bindingType === 'email' && targetCodeSent
                      ? targetInput
                      : (bindingStep === 'verify_identity' && identityMethod === 'email_code' && identityCodeSent ? profile.email : '');
                    const webmail = resolveWebmailShortcut(mailTarget);
                    return webmail ? (
                      <a
                        href={webmail.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="shrink-0 font-semibold text-[#087F8C] underline hover:text-[#066973]"
                      >
                        去 {webmail.name} 查收 ↗
                      </a>
                    ) : null;
                  })()}
                </div>
              )}
              {bindingError && (
                <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700">
                  {bindingError}
                </div>
              )}

              {bindingStep === 'verify_identity' && (
                <form onSubmit={handleVerifyIdentity} className="space-y-4">
                  {availableMethods.length > 1 && (
                    <div className="flex flex-wrap items-center gap-2">
                      {availableMethods.map((methodKey) => (
                        <button
                          key={methodKey}
                          type="button"
                          disabled={bindingBusy}
                          onClick={() => switchIdentityMethod(methodKey)}
                          className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                            identityMethod === methodKey
                              ? 'bg-[#087F8C] text-white'
                              : 'border border-[#DEE8EC] bg-white text-[#142B35]/80 hover:border-[#087F8C]'
                          }`}
                        >
                          {METHOD_LABELS[methodKey] ?? methodKey}
                        </button>
                      ))}
                    </div>
                  )}

                  {identityMethod === 'password' ? (
                    <div className="space-y-1.5">
                      <label htmlFor="unihub-contact-current-password" className="block text-xs font-medium text-[#142B35]">
                        当前账号登录密码
                      </label>
                      <input
                        id="unihub-contact-current-password"
                        type="password"
                        autoComplete="current-password"
                        value={currentPassword}
                        onChange={(e) => setCurrentPassword(e.target.value)}
                        placeholder="输入当前账号的登录密码以确认本人操作"
                        disabled={bindingBusy}
                        className="w-full max-w-md rounded-xl border border-[#DEE8EC] bg-white px-3.5 py-2 text-sm text-[#142B35] focus:border-[#087F8C] focus:outline-none"
                      />
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <div className="text-xs text-[#142B35]/75">
                        将向当前已绑定的{identityMethod === 'phone_code' ? `手机号（${maskedPhone}）` : `邮箱（${profile.email}）`}发送一次性安全验证码。
                      </div>
                      <div className="flex flex-wrap items-center gap-2.5 max-w-md">
                        <input
                          id="unihub-contact-identity-code"
                          type="text"
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          maxLength={6}
                          value={identityCode}
                          onChange={(e) => setIdentityCode(e.target.value.replace(/\s+/g, '').slice(0, 6))}
                          placeholder="输入 6 位验证码"
                          disabled={bindingBusy}
                          className="min-w-0 flex-1 rounded-xl border border-[#DEE8EC] bg-white px-3.5 py-2 text-sm text-[#142B35] focus:border-[#087F8C] focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={bindingBusy || identityCooldown > 0}
                          onClick={handleSendIdentityCode}
                          className="shrink-0 rounded-xl border border-[#087F8C] bg-white px-3.5 py-2 text-xs font-semibold text-[#087F8C] hover:bg-[#087F8C]/5 disabled:opacity-50"
                        >
                          {identityCooldown > 0
                            ? `${identityCooldown} 秒后重发`
                            : identityCodeSent ? '重新发送' : '获取验证码'}
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="submit"
                      disabled={
                        bindingBusy
                        || (identityMethod === 'password' ? !currentPassword : (!identityCodeSent || !identityCode.trim()))
                      }
                      className="rounded-xl bg-[#087F8C] px-4 py-2 text-xs font-semibold text-white hover:bg-[#066973] disabled:opacity-50"
                    >
                      {bindingBusy ? '正在验证...' : '验证身份并继续'}
                    </button>
                  </div>
                </form>
              )}

              {bindingStep === 'verify_mfa' && (
                <form onSubmit={handleVerifyMfa} className="space-y-3">
                  {mfaFactors.length > 1 && (
                    <div className="flex flex-wrap items-center gap-2">
                      {mfaFactors.map((factor) => (
                        <button
                          key={factor}
                          type="button"
                          onClick={() => setMfaFactor(factor)}
                          disabled={bindingBusy}
                          className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
                            mfaFactor === factor
                              ? 'bg-[#087F8C] text-white'
                              : 'border border-[#DEE8EC] bg-white text-[#142B35]/80'
                          }`}
                        >
                          {factor === 'BackupCode' ? '备用恢复码' : '验证器动态码'}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="space-y-1.5">
                    <label htmlFor="unihub-contact-mfa-code" className="block text-xs font-medium text-[#142B35]">
                      {mfaFactor === 'BackupCode' ? '两步验证备用码' : '6 位动态验证码'}
                    </label>
                    <input
                      id="unihub-contact-mfa-code"
                      type="text"
                      value={mfaCode}
                      onChange={(e) => setMfaCode(e.target.value.trim())}
                      placeholder={mfaFactor === 'BackupCode' ? '输入备用恢复码' : '输入验证器中的 6 位数字'}
                      disabled={bindingBusy}
                      className="w-full max-w-md rounded-xl border border-[#DEE8EC] bg-white px-3.5 py-2 text-sm text-[#142B35] focus:border-[#087F8C] focus:outline-none"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={bindingBusy || !mfaCode.trim()}
                    className="rounded-xl bg-[#087F8C] px-4 py-2 text-xs font-semibold text-white hover:bg-[#066973] disabled:opacity-50"
                  >
                    {bindingBusy ? '正在校验...' : '完成两步验证'}
                  </button>
                </form>
              )}

              {bindingStep === 'bind_target' && (
                <form onSubmit={handleConfirmBind} className="space-y-4">
                  <div className="space-y-1.5">
                    <label htmlFor="unihub-contact-target-input" className="block text-xs font-medium text-[#142B35]">
                      {bindingType === 'phone' ? '要绑定的手机号' : '要绑定的邮箱地址'}
                    </label>
                    <div className="flex flex-wrap items-center gap-2.5 max-w-md">
                      <input
                        id="unihub-contact-target-input"
                        type={bindingType === 'email' ? 'email' : 'tel'}
                        autoComplete={bindingType === 'email' ? 'email' : 'tel'}
                        value={targetInput}
                        onChange={(e) => {
                          setTargetInput(e.target.value);
                          if (targetCodeSent) setTargetCodeSent(false);
                        }}
                        placeholder={bindingType === 'phone' ? '输入 11 位中国大陆手机号或 +国际区号号码' : 'name@example.com'}
                        disabled={bindingBusy}
                        className="min-w-0 flex-1 rounded-xl border border-[#DEE8EC] bg-white px-3.5 py-2 text-sm text-[#142B35] focus:border-[#087F8C] focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={bindingBusy || targetCooldown > 0 || !targetInput.trim()}
                        onClick={handleSendTargetCode}
                        className="shrink-0 rounded-xl border border-[#087F8C] bg-white px-3.5 py-2 text-xs font-semibold text-[#087F8C] hover:bg-[#087F8C]/5 disabled:opacity-50"
                      >
                        {targetCooldown > 0
                          ? `${targetCooldown} 秒后重发`
                          : targetCodeSent ? '重新发送' : '发送验证码'}
                      </button>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="unihub-contact-target-code" className="block text-xs font-medium text-[#142B35]">
                      {bindingType === 'phone' ? '短信验证码' : '邮箱验证码'}
                    </label>
                    <input
                      id="unihub-contact-target-code"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      value={targetCode}
                      onChange={(e) => setTargetCode(e.target.value.replace(/\s+/g, '').slice(0, 6))}
                      placeholder="输入收到的 6 位验证码"
                      disabled={bindingBusy}
                      className="w-full max-w-md rounded-xl border border-[#DEE8EC] bg-white px-3.5 py-2 text-sm text-[#142B35] focus:border-[#087F8C] focus:outline-none"
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="submit"
                      disabled={bindingBusy || !targetCodeSent || !targetCode.trim()}
                      className="rounded-xl bg-[#087F8C] px-4 py-2 text-xs font-semibold text-white hover:bg-[#066973] disabled:opacity-50"
                    >
                      {bindingBusy ? '正在绑定...' : '确认绑定'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}

          <form onSubmit={saveDisplayName} className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="unihub-display-name" className="block text-sm font-medium text-[#142B35]">
                显示名称
              </label>
              <input
                id="unihub-display-name"
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(Array.from(e.target.value).slice(0, 80).join(''))}
                placeholder="输入您在归一（UniHub）与企业中的显示名称"
                disabled={busy}
                className="w-full max-w-md rounded-xl border border-[#DEE8EC] bg-white px-3.5 py-2.5 text-sm text-[#142B35] focus:border-[#087F8C] focus:outline-none"
              />
              <p className="text-xs text-[#142B35]/60">
                最多 80 个字符；设置后将在下次登录时保留，不会被身份源默认名称覆盖。
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="submit"
                disabled={busy || loading || nameUnchanged}
                className="rounded-xl bg-[#087F8C] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#066973] disabled:opacity-50"
              >
                {busy ? '正在保存...' : '保存资料'}
              </button>
            </div>
          </form>

          <div className="flex flex-wrap items-center gap-3 border-t border-[#DEE8EC] pt-4 text-xs">
            <NavLink
              href="/console/security"
              onNavigate={onNavigate}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#DEE8EC] px-3 py-1.5 font-medium text-[#142B35]/80 hover:border-[#087F8C] hover:text-[#087F8C]"
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              管理已授权应用
            </NavLink>
            <a
              href="/forgot-password"
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#DEE8EC] px-3 py-1.5 font-medium text-[#142B35]/80 hover:border-[#087F8C] hover:text-[#087F8C]"
            >
              <KeyRound className="h-3.5 w-3.5" />
              重置登录密码
            </a>
          </div>
        </section>
      </div>
    </div>
  );
}
