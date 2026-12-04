import React, { useEffect, useRef, useState } from 'react';
import { Camera, CheckCircle2, KeyRound, RefreshCw, ShieldCheck, Trash2, User } from 'lucide-react';
import { apiRequest } from '../lib/api.js';
import { NavLink } from '../components/Layout.jsx';

const MAX_AVATAR_BYTES = 512 * 1024;
const ACCEPTED_TYPES = new Set(['image/png', 'image/jpeg']);

const PROFILE_ERRORS = {
  invalid_request: '提交的资料格式无效，请检查后重试。',
  invalid_avatar: '头像图片无法解析，请重新选择有效的 PNG 或 JPEG 图片。',
  profile_not_found: '未找到当前用户资料，请刷新页面重试。',
  login_required: '登录状态已失效，请重新登录。',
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
  // Automatically center-crop and downscale oversized PNG/JPEG images to 256x256
  // using a CSP-safe data: URL so photos work smoothly within the 512 KB upload limit.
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

export function ProfilePage({ session, onNavigate, onRefreshSession }) {
  const [profile, setProfile] = useState(() => initialProfileFromSession(session));
  const [displayName, setDisplayName] = useState(() => session?.user?.name ?? '');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const fileInputRef = useRef(null);

  async function refreshProfile() {
    setLoading(true);
    setError('');
    try {
      const res = await apiRequest('/api/me/profile');
      setProfile(res.data);
      setDisplayName(res.data.displayName ?? '');
    } catch (err) {
      setError(PROFILE_ERRORS[err.code] ?? err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refreshProfile().catch(() => {});
  }, [session?.user?.id]);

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
      setNotice('显示名称已保存，并同步至 UniHub 及已授权共享资料的应用。');
    } catch (err) {
      setError(PROFILE_ERRORS[err.code] ?? err.message);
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
      setNotice('头像已更新，并同步至 UniHub 及已授权共享资料的应用。');
    } catch (err) {
      setError(PROFILE_ERRORS[err.code] ?? err.message);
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
      setError(PROFILE_ERRORS[err.code] ?? err.message);
    } finally {
      setBusy(false);
    }
  }

  const avatarSrc = profile.avatarAvailable
    ? `/api/me/avatar?v=${encodeURIComponent(profile.version || '1')}`
    : null;
  const fallbackInitial = Array.from((profile.displayName || profile.email || 'U').trim())[0] || 'U';
  const nameUnchanged = displayName.trim() === (profile.displayName ?? '');

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#142B35]">个人资料</h1>
          <p className="mt-1 text-sm text-[#142B35]/65">
            管理您的头像与显示名称，修改后会同步展示在企业成员列表、企业邀请页及已授权共享资料的接入应用中。
          </p>
        </div>
        <button
          type="button"
          onClick={refreshProfile}
          disabled={loading || busy}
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

          <dl className="grid gap-4 rounded-xl border border-[#DEE8EC] bg-[#F3F8FA]/70 p-4 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-xs text-[#142B35]/60">绑定邮箱</dt>
              <dd className="mt-1 font-medium text-[#142B35] break-all">{profile.email || '未绑定'}</dd>
            </div>
            <div>
              <dt className="text-xs text-[#142B35]/60">绑定手机号</dt>
              <dd className="mt-1 font-medium text-[#142B35] break-all">{formatMaskedPhone(profile.phone) || '未绑定'}</dd>
            </div>
            <div>
              <dt className="text-xs text-[#142B35]/60">UniHub 用户 ID</dt>
              <dd className="mt-1 font-mono text-xs text-[#142B35]/80 break-all">{profile.id || '—'}</dd>
            </div>
          </dl>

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
                placeholder="输入您在 UniHub 与企业中的显示名称"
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
