import React, { useEffect, useState } from 'react';
import { AlertCircle, Building2, CheckCircle2, Clock, ShieldCheck, UserCheck } from 'lucide-react';
import { apiRequest, formatDateTime, ROLE_LABELS } from '../lib/api.js';
import { BrandMark, NavLink } from '../components/Layout.jsx';

const ACCESS_TIER_LABELS = {
  paid: '付费成员',
  free: '免费成员',
};

const INVITE_STATUS_BY_CODE = {
  invalid_invite: 'invalid',
  invite_not_found: 'not_found',
  invite_region_mismatch: 'region_mismatch',
  invite_already_claimed: 'already_claimed',
  invite_expired: 'expired',
};

const INVITE_ERROR_MESSAGES = {
  invalid_invite: '邀请链接无效，请核对链接是否完整。',
  invite_not_found: '未找到对应的企业邀请记录，请联系邀请人确认。',
  invite_region_mismatch: '该邀请链接不属于当前服务区域，请在对应区域站点打开。',
  invite_already_claimed: '该邀请链接已被使用，请联系企业管理员重新生成。',
  invite_expired: '该邀请链接已过期，请联系企业管理员重新生成。',
  login_required: '登录状态已失效，请重新登录后再确认加入。',
};

const UNAVAILABLE_STATES = {
  already_claimed: {
    title: '该企业邀请链接已被使用',
    description: '此一次性邀请链接已认领完成。如您已加入该企业，可直接进入控制台查看；如尚未加入，请联系企业管理员重新生成链接。',
    showLogin: true,
  },
  expired: {
    title: '该企业邀请链接已过期',
    description: '该邀请链接已超过有效期，请联系邀请您的企业管理员重新生成新的邀请链接。',
    showLogin: false,
  },
  region_mismatch: {
    title: '该邀请链接不属于当前服务区域',
    description: '此邀请仅适用于对应区域的归一（UniHub）站点，请联系企业管理员确认正确的访问域名。',
    showLogin: false,
  },
  not_found: {
    title: '邀请链接无效',
    description: '未找到对应的企业邀请记录，请检查链接是否复制完整，或联系邀请人重新发送。',
    showLogin: false,
  },
  invalid: {
    title: '邀请链接无效',
    description: '该链接格式不正确，请检查是否复制完整，或联系邀请人重新发送。',
    showLogin: false,
  },
  error: {
    title: '暂时无法读取邀请信息',
    description: '请刷新页面重试，如持续异常请联系企业管理员。',
    showLogin: false,
  },
};

const HANDOFF_SIBLING_TABS = [
  { action: 'checkout', path: '/console/store', label: '购买套餐 / 积分包' },
  { action: 'issue_key', path: '/console/keys', label: 'API Key 管理' },
  { action: 'models', path: '/console/models', label: '同源模型目录' },
  { action: 'recharge', path: '/console/wallet', label: '钱包充值' },
];

function buildSiblingHandoffHref(handoff, targetAction, targetPath) {
  const params = new URLSearchParams({
    app_id: handoff.appId,
    redirect_uri: handoff.redirectUri,
    action: targetAction,
    state: handoff.state,
    ...(targetAction === 'checkout' && handoff.skuId ? { sku_id: handoff.skuId } : {}),
    ...(targetAction === 'checkout' && handoff.tierId ? { tier_id: handoff.tierId } : {}),
  });
  return `${targetPath}?${params.toString()}`;
}

export function HandoffActions({ handoff, onNavigate }) {
  if (!handoff) return null;
  const product = [handoff.skuId, handoff.tierId].filter(Boolean).join(' · ');
  return (
    <section aria-label="外部应用交接" className="rounded-2xl border border-[#087F8C] bg-white p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-sm text-[#142B35]">
          来源应用：<span className="font-semibold">{handoff.appName}</span>
          {product && <span className="ml-3 text-xs text-[#142B35]/65">商品上下文：<span className="font-mono">{product}</span></span>}
        </div>
        <nav aria-label="来源应用关联操作" className="flex flex-wrap items-center gap-1.5">
          {HANDOFF_SIBLING_TABS.map((tab) => {
            const active = handoff.action === tab.action;
            const href = buildSiblingHandoffHref(handoff, tab.action, tab.path);
            const cls = active
              ? 'rounded-lg bg-[#087F8C]/10 px-3 py-1.5 text-xs font-semibold text-[#087F8C]'
              : 'rounded-lg border border-[#DEE8EC] bg-[#F3F8FA] px-3 py-1.5 text-xs font-medium text-[#142B35]/80 hover:border-[#087F8C] hover:text-[#087F8C]';
            return onNavigate ? (
              <NavLink key={tab.action} href={href} onNavigate={onNavigate} active={active} className={cls}>
                {tab.label}
              </NavLink>
            ) : (
              <a key={tab.action} href={href} aria-current={active ? 'page' : undefined} className={cls}>
                {tab.label}
              </a>
            );
          })}
        </nav>
      </div>
      <div className="flex flex-wrap gap-3">
        <a href={handoff.returnUrl} className="rounded-xl bg-[#087F8C] px-4 py-2.5 text-sm font-semibold text-white">
          完成并返回来源应用
        </a>
        <a href={handoff.returnUrl} className="rounded-xl border border-[#DEE8EC] px-4 py-2.5 text-sm text-[#142B35]">
          取消并返回来源应用
        </a>
      </div>
    </section>
  );
}

export function InviteClaimPage({
  token,
  initialPreview = null,
  session,
  onNavigate,
  onRefreshSession,
  onSwitchAccount,
}) {
  const matchedInitial = initialPreview?.token === token ? initialPreview : null;
  const [preview, setPreview] = useState(matchedInitial);
  const [loading, setLoading] = useState(!matchedInitial);
  const [submitting, setSubmitting] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [claimed, setClaimed] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    setClaimed(null);
    setError('');
    if (initialPreview?.token === token) {
      setPreview(initialPreview);
      setLoading(false);
      return undefined;
    }
    let cancelled = false;
    setLoading(true);
    setPreview(null);
    apiRequest(`/api/invites/${encodeURIComponent(token)}`)
      .then((res) => {
        if (cancelled) return;
        setPreview({ token, ...res.data.invite });
      })
      .catch((err) => {
        if (cancelled) return;
        setPreview({ token, status: INVITE_STATUS_BY_CODE[err.code] ?? 'error' });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [token, initialPreview]);

  async function claim() {
    if (submitting) return;
    setSubmitting(true);
    setError('');
    try {
      const res = await apiRequest(`/api/invites/${encodeURIComponent(token)}/claim`, {
        method: 'POST', csrf: session.csrf, body: {},
      });
      await onRefreshSession();
      setClaimed(res.data);
    } catch (err) {
      const unavailableStatus = INVITE_STATUS_BY_CODE[err.code];
      if (unavailableStatus) {
        setPreview({ token, status: unavailableStatus });
      }
      setError(INVITE_ERROR_MESSAGES[err.code] ?? err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function enterEnterprise() {
    if (!claimed?.accountId || switching) return;
    setSwitching(true);
    try {
      if (onSwitchAccount) await onSwitchAccount(claimed.accountId);
      onNavigate('/console/enterprise');
    } catch (err) {
      setError(err.message);
    } finally {
      setSwitching(false);
    }
  }

  const isValidToken = /^[A-Za-z0-9_-]{32,128}$/.test(token);
  const authReturnQuery = isValidToken ? `?return_to=${encodeURIComponent(`/invite/${token}`)}` : '';
  const loginHref = `/login${authReturnQuery}`;
  const registerHref = `/register${authReturnQuery}`;

  const inviter = preview?.inviter ?? null;
  const inviterRoleLabel = inviter?.role ? (ROLE_LABELS[inviter.role] ?? null) : null;
  const targetRoleLabel = preview?.role ? (ROLE_LABELS[preview.role] ?? preview.role) : '企业成员';
  const accessTierLabel = ACCESS_TIER_LABELS[preview?.accessTier] ?? '付费成员';
  const currentUserLabel = session?.user
    ? (session.user.name || session.user.email || session.user.id)
    : '';
  const currentUserEmail = session?.user?.email && session.user.email !== currentUserLabel
    ? session.user.email
    : '';

  const unavailable = preview && preview.status !== 'valid'
    ? (UNAVAILABLE_STATES[preview.status] ?? UNAVAILABLE_STATES.error)
    : null;

  return (
    <div className="min-h-screen bg-[#F3F8FA] px-4 py-12">
      <div className="mx-auto max-w-lg">
        <div className="rounded-3xl border border-[#DEE8EC] bg-white p-8 space-y-6 shadow-xs">
          <div className="flex items-center justify-between gap-3">
            <NavLink href="/" onNavigate={onNavigate} aria-label="归一（UniHub）首页" className="flex items-center">
              <BrandMark size="sm" />
            </NavLink>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#DEE8EC] bg-[#F3F8FA] px-3 py-1 text-xs font-medium text-[#087F8C]">
              <ShieldCheck className="h-3.5 w-3.5" />
              企业成员邀请
            </span>
          </div>

          {loading ? (
            <div className="space-y-3 py-4">
              <h1 className="text-xl font-bold text-[#142B35]">正在核验企业邀请</h1>
              <p className="text-sm text-[#142B35]/70">正在读取发起邀请的企业与邀请人信息，请稍候...</p>
            </div>
          ) : unavailable && !claimed ? (
            <div className="space-y-5">
              <div className="flex items-start gap-3.5 rounded-2xl border border-amber-200 bg-amber-50/70 p-4">
                <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
                <div className="space-y-1">
                  <h1 className="text-base font-bold text-[#142B35]">{unavailable.title}</h1>
                  <p className="text-sm leading-relaxed text-[#142B35]/75">{unavailable.description}</p>
                </div>
              </div>
              <div className="flex flex-wrap gap-3">
                {session?.user ? (
                  <NavLink href="/console/enterprise" onNavigate={onNavigate} className="rounded-xl bg-[#087F8C] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#066973]">
                    进入控制台
                  </NavLink>
                ) : unavailable.showLogin ? (
                  <a href="/login" className="inline-block rounded-xl bg-[#087F8C] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#066973]">
                    登录归一（UniHub）
                  </a>
                ) : null}
                <NavLink href="/" onNavigate={onNavigate} className="rounded-xl border border-[#DEE8EC] px-5 py-2.5 text-sm font-medium text-[#142B35] hover:bg-[#F3F8FA]">
                  返回首页
                </NavLink>
              </div>
            </div>
          ) : (
            <div className="space-y-5">
              <div className="space-y-2">
                <h1 className="text-xl font-bold leading-snug text-[#142B35]">
                  {`邀请你加入「${preview?.enterpriseName ?? ''}」`}
                </h1>
                {inviter && (
                  <p className="text-sm leading-relaxed text-[#142B35]/75">
                    由 <span className="font-semibold text-[#142B35]">{inviter.name}</span>
                    {inviterRoleLabel ? `（${inviterRoleLabel}）` : ' '}发起邀请，加入后可使用企业分配的应用与资源。
                  </p>
                )}
              </div>

              <dl aria-label="企业邀请详情" className="rounded-2xl border border-[#DEE8EC] bg-[#F3F8FA]/80 p-4 space-y-3 text-sm">
                <div className="flex items-start justify-between gap-4">
                  <dt className="inline-flex shrink-0 items-center gap-1.5 text-[#142B35]/65">
                    <Building2 className="h-4 w-4 text-[#087F8C]" />
                    目标企业
                  </dt>
                  <dd className="text-right font-semibold text-[#142B35] break-all">
                    {preview?.enterpriseName}
                  </dd>
                </div>

                {inviter && (
                  <div className="flex items-start justify-between gap-4 border-t border-[#DEE8EC]/70 pt-3">
                    <dt className="inline-flex shrink-0 items-center gap-1.5 text-[#142B35]/65">
                      <UserCheck className="h-4 w-4 text-[#087F8C]" />
                      邀请人
                    </dt>
                    <dd className="flex items-center justify-end gap-2.5 text-right">
                      <div>
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          <span className="font-semibold text-[#142B35]">{inviter.name}</span>
                          {inviterRoleLabel && (
                            <span className="rounded-md bg-white px-2 py-0.5 text-xs font-medium text-[#087F8C] border border-[#DEE8EC]">
                              {inviterRoleLabel}
                            </span>
                          )}
                        </div>
                        {inviter.emailHint && (
                          <div className="mt-0.5 font-mono text-xs text-[#142B35]/60">{inviter.emailHint}</div>
                        )}
                      </div>
                      {inviter.avatarUrl ? (
                        <img
                          src={inviter.avatarUrl}
                          alt={`${inviter.name} 的头像`}
                          className="h-9 w-9 shrink-0 rounded-full border border-[#DEE8EC] object-cover"
                        />
                      ) : (
                        <span
                          aria-hidden="true"
                          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#DEE8EC] bg-white text-sm font-bold text-[#087F8C]"
                        >
                          {Array.from((inviter.name || 'U').trim())[0] || 'U'}
                        </span>
                      )}
                    </dd>
                  </div>
                )}

                <div className="flex items-start justify-between gap-4 border-t border-[#DEE8EC]/70 pt-3">
                  <dt className="inline-flex shrink-0 items-center gap-1.5 text-[#142B35]/65">
                    <ShieldCheck className="h-4 w-4 text-[#087F8C]" />
                    加入身份
                  </dt>
                  <dd className="text-right font-medium text-[#142B35]">
                    {`${targetRoleLabel} · ${accessTierLabel}`}
                  </dd>
                </div>

                {preview?.expiresAt && (
                  <div className="flex items-start justify-between gap-4 border-t border-[#DEE8EC]/70 pt-3">
                    <dt className="inline-flex shrink-0 items-center gap-1.5 text-[#142B35]/65">
                      <Clock className="h-4 w-4 text-[#087F8C]" />
                      链接有效期
                    </dt>
                    <dd className="text-right text-xs text-[#142B35]/75">
                      <span suppressHydrationWarning>{formatDateTime(preview.expiresAt)}</span> 前有效（单次有效）
                    </dd>
                  </div>
                )}
              </dl>

              {claimed ? (
                <div className="space-y-4">
                  <div className="flex items-start gap-2.5 rounded-xl border border-[#35C4A3]/40 bg-[#35C4A3]/15 p-3.5 text-sm text-[#142B35]">
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#087F8C]" />
                    <span>
                      {`已成功加入「${claimed.enterpriseName || preview?.enterpriseName || ''}」（身份：${ROLE_LABELS[claimed.role] ?? claimed.role}）。切换到该企业账户即可查看成员状态，如需付费应用席位请联系管理员分配。`}
                    </span>
                  </div>
                  {error && <div className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</div>}
                  <div className="flex flex-wrap gap-3">
                    <button
                      type="button"
                      onClick={enterEnterprise}
                      disabled={switching}
                      className="rounded-xl bg-[#087F8C] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#066973] disabled:opacity-60"
                    >
                      {switching ? '正在切换企业...' : '切换到该企业并进入控制台'}
                    </button>
                    <NavLink href="/console/enterprise" onNavigate={onNavigate} className="rounded-xl border border-[#DEE8EC] px-4 py-2.5 text-sm text-[#142B35] hover:bg-[#F3F8FA]">
                      进入控制台
                    </NavLink>
                  </div>
                </div>
              ) : !session?.user ? (
                <div className="space-y-4">
                  <p className="text-sm text-[#142B35]/75">
                    请先核对以上企业与邀请人信息，登录或注册您的归一（UniHub）个人账号后即可确认加入。
                  </p>
                  <div className="flex flex-wrap gap-3">
                    <a href={loginHref} className="inline-block rounded-xl bg-[#087F8C] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#066973]">
                      登录并接受邀请
                    </a>
                    <a href={registerHref} className="inline-block rounded-xl border border-[#087F8C] bg-white px-5 py-2.5 text-sm font-semibold text-[#087F8C] hover:bg-[#F3F8FA]">
                      注册新账号
                    </a>
                  </div>
                  <p className="text-xs text-[#142B35]/55">
                    如不认识该企业或邀请人，可直接关闭此页面，本次访问不会产生任何变更。
                  </p>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="rounded-xl border border-[#DEE8EC] bg-white px-3.5 py-2.5 text-xs text-[#142B35]/75">
                    当前登录账号：<span className="font-semibold text-[#142B35]">{currentUserLabel}</span>
                    {currentUserEmail && <span className="ml-1.5 font-mono text-[#142B35]/60">({currentUserEmail})</span>}
                  </div>
                  {error && <div className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</div>}
                  <div className="flex flex-wrap gap-3">
                    <button
                      type="button"
                      onClick={claim}
                      disabled={submitting}
                      className="rounded-xl bg-[#087F8C] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#066973] disabled:opacity-60"
                    >
                      {submitting ? '正在加入企业...' : `确认加入「${preview?.enterpriseName}」`}
                    </button>
                    <NavLink href="/console/enterprise" onNavigate={onNavigate} className="rounded-xl border border-[#DEE8EC] px-4 py-2.5 text-sm text-[#142B35] hover:bg-[#F3F8FA]">
                      进入控制台
                    </NavLink>
                  </div>
                  <p className="text-xs text-[#142B35]/55">
                    确认加入后，您将成为该企业成员；如非预期加入的企业，请忽略此邀请。
                  </p>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
