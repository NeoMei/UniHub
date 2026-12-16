import React from 'react';
import {
  Building2,
  CreditCard,
  Gift,
  KeyRound,
  LayoutDashboard,
  LogOut,
  ShieldCheck,
  Sparkles,
  Store,
  UserCircle2,
  Wallet,
} from 'lucide-react';
import { ROLE_LABELS } from '../lib/api.js';

export function NavLink({ href, onNavigate, active, className = '', children, ...rest }) {
  return (
    <a
      href={href}
      onClick={(e) => {
        if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
          e.preventDefault();
          onNavigate(href);
        }
      }}
      className={className}
      aria-current={active ? 'page' : undefined}
      {...rest}
    >
      {children}
    </a>
  );
}

export function BrandMark({ size = 'md' }) {
  const logoClass = size === 'sm' ? 'h-[22px] w-auto shrink-0' : 'h-[24px] w-auto shrink-0 sm:h-[26px]';
  return (
    <img src="/assets/unihub-logo-cn-v1.png" alt="UniHub · 归一" className={logoClass} />
  );
}

export function PublicHeader({ route, session, regionInfo, onNavigate, loginQuery = '' }) {
  const regionLabel = regionInfo?.region === 'us' ? 'US · USD ($)' : 'CN · CNY (¥)';
  return (
    <header className="sticky top-0 z-30 border-b border-[#DEE8EC] bg-white/95 backdrop-blur">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
        <div className="flex min-w-0 items-center gap-4 lg:gap-6">
          <NavLink href="/" onNavigate={onNavigate} aria-label="归一（UniHub）首页" className="flex shrink-0 items-center">
            <BrandMark />
          </NavLink>
          <nav className="hidden items-center gap-4 whitespace-nowrap text-sm font-medium text-[#142B35]/80 md:flex lg:gap-5">
            <NavLink href="/" onNavigate={onNavigate} active={route === '/'} className={route === '/' ? 'text-[#087F8C]' : 'hover:text-[#087F8C]'}>
              产品概览
            </NavLink>
            <NavLink href="/docs" onNavigate={onNavigate} active={route === '/docs'} className={route === '/docs' ? 'text-[#087F8C]' : 'hover:text-[#087F8C]'}>
              开发文档
            </NavLink>
            <NavLink href="/about" onNavigate={onNavigate} active={route === '/about'} className={route === '/about' ? 'text-[#087F8C]' : 'hover:text-[#087F8C]'}>
              关于与开源
            </NavLink>
            <NavLink href="/brand" onNavigate={onNavigate} active={route === '/brand'} className={route === '/brand' ? 'text-[#087F8C]' : 'hover:text-[#087F8C]'}>
              品牌规范
            </NavLink>
            <NavLink href="/partner" onNavigate={onNavigate} active={route === '/partner'} className={route === '/partner' ? 'text-[#087F8C]' : 'hover:text-[#087F8C]'}>
              分销合伙人
            </NavLink>
          </nav>
        </div>
        <div className="flex shrink-0 items-center gap-2.5 lg:gap-3">
          <span className="hidden whitespace-nowrap rounded-full border border-[#DEE8EC] bg-[#F3F8FA] px-3 py-1 text-xs font-medium text-[#142B35]/80 lg:inline-block">
            {regionLabel}
          </span>
          {session?.user ? (
            <NavLink
              href="/console"
              onNavigate={onNavigate}
              className="whitespace-nowrap rounded-lg bg-[#087F8C] px-4 py-2 text-sm font-medium text-white shadow-xs transition hover:bg-[#066973]"
            >
              进入控制台
            </NavLink>
          ) : (
            <div className="flex items-center gap-2">
              <a
                href={'/login' + loginQuery}
                className="whitespace-nowrap rounded-lg border border-[#DEE8EC] bg-white px-3.5 py-2 text-sm font-medium text-[#142B35] transition hover:border-[#087F8C] hover:text-[#087F8C]"
              >
                登录
              </a>
              <a
                href={'/register' + loginQuery}
                className="whitespace-nowrap rounded-lg bg-[#087F8C] px-4 py-2 text-sm font-medium text-white shadow-xs transition hover:bg-[#066973]"
              >
                注册账号
              </a>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}

const FAMILY_HOME_LINKS = [
  { label: 'quukk 官网', href: 'https://www.quukk.com/' },
  { label: '犇马 SuperWagie', href: 'https://www.superwagie.com/' },
  { label: '天枢 AgentWiki', href: 'https://agentwiki.quukk.com/' },
  { label: '璇玑 XuanGene', href: 'https://www.xuangene.com/' },
  { label: '灵犀 Knowisp', href: 'https://knowisp.quukk.com/' },
  { label: '虾说 AgentsBB', href: 'https://agentsbb.quukk.com/' },
  { label: '估界 Tender Radar', href: 'https://tender.quukk.com/' },
  { label: '标讯雷达 BiddingInfo', href: 'https://biddinginfo.quukk.com/' },
  { label: '万流 LLMRouter', href: 'https://llmrouter.quukk.com/' },
  { label: '百源 APIRouter', href: 'https://apirouter.quukk.com/' },
];

export function PublicFooter({ route, onNavigate }) {
  return (
    <footer className="mt-auto border-t border-[#DEE8EC] bg-white/90 text-xs text-[#142B35]/65">
      <div className="mx-auto max-w-6xl space-y-3 px-4 py-6 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <img src="/assets/unihub-icon-v1.png" alt="归一" className="h-5 w-5 rounded object-contain" />
            <span>归一（UniHub）· 统一身份与账户中心</span>
          </div>
          <nav aria-label="页脚导航" className="flex flex-wrap items-center gap-4">
            <NavLink href="/" onNavigate={onNavigate} active={route === '/'} className={route === '/' ? 'font-semibold text-[#087F8C]' : 'hover:text-[#087F8C]'}>
              产品概览
            </NavLink>
            <NavLink href="/docs" onNavigate={onNavigate} active={route === '/docs'} className={route === '/docs' ? 'font-semibold text-[#087F8C]' : 'hover:text-[#087F8C]'}>
              开发文档
            </NavLink>
            <NavLink href="/brand" onNavigate={onNavigate} active={route === '/brand'} className={route === '/brand' ? 'font-semibold text-[#087F8C]' : 'hover:text-[#087F8C]'}>
              品牌规范
            </NavLink>
            <NavLink href="/about" onNavigate={onNavigate} active={route === '/about'} className={route === '/about' ? 'font-semibold text-[#087F8C]' : 'hover:text-[#087F8C]'}>
              关于与开源
            </NavLink>
            <NavLink href="/partner" onNavigate={onNavigate} active={route === '/partner'} className={route === '/partner' ? 'font-semibold text-[#087F8C]' : 'hover:text-[#087F8C]'}>
              分销合伙人
            </NavLink>
          </nav>
        </div>
        <div data-quukk-family-homes="1" className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 border-t border-[#DEE8EC]/70 pt-3 text-[11.5px] text-[#142B35]/55">
          <span className="font-medium text-[#142B35]/70">quukk 旗下产品与平台：</span>
          {FAMILY_HOME_LINKS.map((item) => (
            <a key={item.href} href={item.href} target="_blank" rel="noopener noreferrer" className="hover:text-[#087F8C]">
              {item.label}
            </a>
          ))}
        </div>
      </div>
    </footer>
  );
}

export function PortalShell({ route, session, onNavigate, onSwitchAccount, children }) {
  const canAccessAdmin = Boolean(session?.isPlatformOperator || (session?.operatorApps?.length ?? 0) > 0);
  const portalItems = [
    { href: '/console', label: '概览', icon: LayoutDashboard },
    { href: '/console/store', label: '商店', icon: Store },
    { href: '/console/wallet', label: '钱包', icon: Wallet },
    { href: '/console/models', label: '模型目录', icon: Sparkles },
    { href: '/console/keys', label: 'API Key', icon: KeyRound },
    { href: '/console/orders', label: '订单与订阅', icon: CreditCard },
    { href: '/console/partner', label: '分销合伙人', icon: Gift },
    { href: '/console/enterprise', label: '企业席位', icon: Building2 },
    { href: '/console/profile', label: '个人资料', icon: UserCircle2 },
    { href: '/console/security', label: '授权安全', icon: ShieldCheck },
  ];
  const activeAccount = session?.activeAccount;
  const isEnterprise = activeAccount?.kind === 'enterprise';
  const roleLabel = isEnterprise
    ? ROLE_LABELS[activeAccount.role] ?? '企业成员'
    : '所有者';
  const formatAccountOption = (acc) => {
    if (acc.kind === 'enterprise') return `企业 · ${acc.name}`;
    const name = acc.name?.trim();
    if (!name || name.startsWith('个人')) return name || '个人账户';
    return `个人 · ${name}`;
  };
  const maskedUserPhone = (() => {
    const digits = String(session.user?.phone ?? '').trim().replace(/[\s\-()+]+/g, '');
    const cn = /^86(1[3-9]\d{9})$/.exec(digits);
    if (cn) return `${cn[1].slice(0, 3)}****${cn[1].slice(-4)}`;
    if (/^\d{7,15}$/.test(digits)) return `${digits.slice(0, 3)}****${digits.slice(-4)}`;
    return '';
  })();
  const userLabel = session.user?.name || session.user?.email || maskedUserPhone || '归一用户';
  const userInitial = Array.from(userLabel.trim())[0] || 'U';
  const userAvatarSrc = session.profile?.avatarAvailable
    ? `/api/me/avatar?v=${encodeURIComponent(session.profile.version || '1')}`
    : null;

  return (
    <div className="min-h-screen bg-[#F3F8FA] text-[#142B35]">
      <header className="sticky top-0 z-30 border-b border-[#DEE8EC] bg-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-4">
            <NavLink href="/" onNavigate={onNavigate} aria-label="归一（UniHub）首页" className="flex items-center">
              <BrandMark size="sm" />
            </NavLink>
            <span className="rounded-md bg-[#F3F8FA] px-2.5 py-1 text-xs font-semibold text-[#087F8C]">
              {session.region?.toUpperCase()} · {session.currency}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="inline-flex h-9 max-w-full items-center gap-1.5 rounded-lg border border-[#DEE8EC] bg-[#F6FAFB] pl-2.5 pr-1.5 transition-colors hover:border-[#B6CBD2] focus-within:border-[#087F8C] focus-within:bg-white focus-within:ring-2 focus-within:ring-[#087F8C]/15">
              <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-[#536D77]">
                {isEnterprise ? (
                  <Building2 aria-hidden="true" className="h-3.5 w-3.5 text-[#087F8C]" />
                ) : (
                  <Wallet aria-hidden="true" className="h-3.5 w-3.5 text-[#087F8C]" />
                )}
                <span className="hidden sm:inline">付款账户</span>
              </span>
              <span aria-hidden="true" className="hidden h-3.5 w-px shrink-0 bg-[#D7E4E8] sm:block" />
              <select
                aria-label="切换付款账户"
                data-select-variant="inline"
                value={session.activeAccountId ?? ''}
                onChange={(e) => onSwitchAccount(e.target.value)}
                className="h-full max-w-[180px] min-w-0 truncate bg-transparent pl-1 text-[13px] font-semibold text-[#142B35] focus:outline-none"
              >
                {(session.accounts ?? []).map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {formatAccountOption(acc)}
                  </option>
                ))}
              </select>
              <span className="shrink-0 rounded-md bg-[#087F8C]/10 px-2 py-0.5 text-[11px] font-medium leading-4 text-[#087F8C]">
                {roleLabel}
              </span>
            </div>

            {canAccessAdmin && (
              <NavLink
                href="/admin"
                onNavigate={onNavigate}
                className="inline-flex h-9 items-center rounded-lg border border-[#DEE8EC] bg-white px-3 text-xs font-medium text-[#142B35] transition hover:border-[#087F8C] hover:text-[#087F8C]"
              >
                运营管理后台
              </NavLink>
            )}

            <NavLink
              href="/console/profile"
              onNavigate={onNavigate}
              className="inline-flex h-9 items-center gap-2 rounded-lg border border-transparent px-2 text-[13px] font-medium text-[#142B35] transition hover:border-[#DEE8EC] hover:bg-[#F6FAFB]"
              aria-label="编辑个人资料"
            >
              {userAvatarSrc ? (
                <img src={userAvatarSrc} alt="" className="h-6 w-6 rounded-full border border-[#DEE8EC] object-cover" />
              ) : (
                <span aria-hidden="true" className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-[#087F8C]/12 text-[11px] font-bold text-[#087F8C]">
                  {userInitial}
                </span>
              )}
              <span>{userLabel}</span>
            </NavLink>
            <form method="post" action="/logout" className="inline">
              <input type="hidden" name="csrf" value={session.csrf ?? ''} />
              <button
                type="submit"
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#DEE8EC] bg-white px-3 text-xs font-medium text-[#142B35]/80 transition hover:border-[#C5D6DC] hover:bg-[#F6FAFB] hover:text-[#142B35]"
              >
                <LogOut className="h-3.5 w-3.5" />
                退出
              </button>
            </form>
          </div>
        </div>
      </header>

      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-6 px-4 py-6 sm:px-6 lg:grid-cols-[220px_1fr]">
        <aside className="space-y-1">
          {portalItems.map((item) => {
            const Icon = item.icon;
            const active = route === item.href;
            return (
              <NavLink
                key={item.href}
                href={item.href}
                onNavigate={onNavigate}
                active={active}
                className={`flex items-center gap-2.5 rounded-xl px-3.5 py-2.5 text-sm font-medium transition ${
                  active
                    ? 'bg-[#087F8C] text-white shadow-xs'
                    : 'text-[#142B35]/80 hover:bg-white hover:text-[#087F8C]'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{item.label}</span>
              </NavLink>
            );
          })}
        </aside>

        <main className="min-w-0 space-y-6">{children}</main>
      </div>
    </div>
  );
}
