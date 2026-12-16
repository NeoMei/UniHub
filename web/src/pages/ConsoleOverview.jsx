import React, { useEffect, useState } from 'react';
import { ArrowRight, ChevronDown, Link2, Wallet } from 'lucide-react';
import { NavLink } from '../components/Layout.jsx';
import { apiRequest, formatCredits, formatMoney } from '../lib/api.js';

const statusLabels = { active: '订阅中', expired: '已到期', superseded: '已结束' };
const endDate = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' });
const actionClass = 'inline-flex items-center gap-1 text-sm font-medium text-[#087F8C] hover:underline';

function ProductPanel({ product, enterprise }) {
  const { subscription } = product;
  const active = subscription?.status === 'active';
  return (
    <details open className="group min-w-0 rounded-2xl border border-[#D5E2E6] bg-white">
      <summary className="flex cursor-pointer list-none items-center gap-3 rounded-2xl px-4 py-4 hover:bg-[#F8FBFB] focus-visible:outline-[#087F8C] sm:px-6 [&::-webkit-details-marker]:hidden">
        <div className="min-w-0 flex-1">
          <h3 className="break-words text-lg font-bold tracking-tight">{product.name}</h3>
          <span className={`mt-1 inline-flex items-center gap-1.5 text-xs font-medium ${active ? 'text-[#076A58]' : 'text-[#526773]'}`}>
            <span aria-hidden="true" className={`size-1.5 rounded-full ${active ? 'bg-[#14816C]' : 'bg-[#97A8AE]'}`} />
            {subscription ? statusLabels[subscription.status] : '未订阅'}
            {!product.enabled && ' · 产品已停用'}
          </span>
        </div>
        <div className="min-w-0 max-w-[48%] text-right">
          <div className="text-xs text-[#526773]">可用积分</div>
          <div className="break-words text-xl font-bold tabular-nums sm:text-2xl">{formatCredits(product.availableUnits)}</div>
        </div>
        <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-[#526773] group-open:rotate-180" />
      </summary>
      <div className="mx-4 grid gap-4 border-t border-[#E3EBEE] py-4 sm:mx-6 sm:grid-cols-2 sm:items-start">
        <div className="min-w-0">
          <div className="text-xs text-[#526773]">订阅套餐</div>
          <div className="mt-1 break-words text-sm font-semibold">{subscription?.planName ?? '暂无套餐'}</div>
          {subscription && (
            <p className="mt-1 text-xs leading-relaxed text-[#526773]">
              {enterprise && `${subscription.seatCount} 个席位 · `}
              {active ? '本期至 ' : '上期至 '}{endDate.format(new Date(subscription.periodEnd))}
            </p>
          )}
        </div>
        <dl className="grid min-w-0 grid-cols-2 gap-3 sm:border-l sm:border-[#E3EBEE] sm:pl-6">
          <div>
            <dt className="text-xs text-[#526773]">在途预扣</dt>
            <dd className="mt-1 break-words text-sm font-semibold tabular-nums">{formatCredits(product.heldUnits)}</dd>
          </div>
          <div>
            <dt className="text-xs text-[#526773]">已结算积分</dt>
            <dd className="mt-1 break-words text-sm font-semibold tabular-nums">{formatCredits(product.settledUnits)}</dd>
          </div>
        </dl>
      </div>
    </details>
  );
}

export function ConsoleOverview({ session, onNavigate }) {
  const [overview, setOverview] = useState(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const accountId = session.activeAccountId;
  const enterprise = session.activeAccount?.kind === 'enterprise';
  const accountKind = enterprise ? '企业账户' : '个人账户';
  const accountName = session.activeAccount?.name;
  useEffect(() => {
    let current = true;
    apiRequest('/api/billing/overview').then(({ data }) => {
      if (!current) return;
      if (data.accountId !== accountId) { setError(true); return; }
      setOverview(data);
    }).catch(() => { if (current) setError(true); });
    return () => { current = false; };
  }, [accountId, attempt]);

  const wallet = overview?.wallet;
  const products = overview?.products ?? [];
  const activeCount = products.filter(p => p.subscription?.status === 'active').length;
  const missingEmail = !session.user?.email;
  const missingPhone = !session.user?.phone;
  const missingContact = missingEmail || missingPhone;
  const missingContactHref = missingEmail ? '/console/profile?bind=email' : '/console/profile?bind=phone';
  const missingContactLabel = missingEmail && missingPhone
    ? '邮箱或手机号'
    : missingEmail ? '邮箱' : '手机号';
  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-xl font-bold">控制台概览</h1>
        <p className="mt-1 text-sm text-[#526773]">{accountName && accountName !== accountKind ? `${accountName} · ${accountKind}` : accountKind}</p>
      </header>
      {missingContact && (
        <section aria-label="账号联系方式提醒" className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#087F8C]/25 bg-white px-5 py-3.5 text-sm">
          <div className="flex items-center gap-2.5 text-[#142B35]/85">
            <Link2 aria-hidden="true" className="size-4 shrink-0 text-[#087F8C]" />
            <span>
              {`当前账号尚未绑定${missingContactLabel}，绑定后使用邮箱或手机号均可登录同一账号。`}
            </span>
          </div>
          <NavLink href={missingContactHref} onNavigate={onNavigate} className={actionClass}>
            {`去绑定${missingContactLabel}`} <ArrowRight aria-hidden="true" className="size-3.5" />
          </NavLink>
        </section>
      )}
      {error ? (
        <div role="alert" className="rounded-xl border border-[#DEE8EC] bg-white p-5 text-sm">
          暂时无法读取账户概览。
          <button type="button" className={actionClass} onClick={() => { setError(false); setAttempt(n => n + 1); }}>重新加载</button>
        </div>
      ) : !overview ? (
        <p role="status" className="text-sm text-[#526773]">正在读取订阅与积分…</p>
      ) : (
        <>
          <section aria-label="账户摘要" className="grid gap-4 rounded-2xl border border-[#D5E2E6] bg-white p-5 sm:grid-cols-2 sm:p-6">
            <div>
              <div className="flex items-center gap-2 text-sm text-[#526773]"><Wallet aria-hidden="true" className="size-4 text-[#087F8C]" />可用现金余额</div>
              <div className="my-1.5 text-3xl font-bold tabular-nums">{wallet ? formatMoney(wallet.availableMinor, session.currency) : '—'}</div>
              {wallet && BigInt(wallet.arrearsMinor) > 0n && <p className="mb-1 text-sm text-red-700">待补足欠款 {formatMoney(wallet.arrearsMinor, session.currency)}</p>}
              <NavLink href="/console/wallet" onNavigate={onNavigate} className={actionClass}>进入钱包 <ArrowRight aria-hidden="true" className="size-3.5" /></NavLink>
            </div>
            <div className="border-t border-[#E3EBEE] pt-4 sm:border-l sm:border-t-0 sm:pl-6 sm:pt-0">
              <div className="text-sm text-[#526773]">已订阅产品</div>
              <div className="my-1.5 text-3xl font-bold tabular-nums">{activeCount}<span className="ml-1.5 text-sm font-normal text-[#526773]">个</span></div>
              <NavLink href="/console/store" onNavigate={onNavigate} className={actionClass}>前往商店 <ArrowRight aria-hidden="true" className="size-3.5" /></NavLink>
            </div>
          </section>
          <section className="space-y-3" aria-labelledby="product-balances-heading">
            <div className="flex items-center justify-between gap-3">
              <h2 id="product-balances-heading" className="text-lg font-bold">产品订阅与积分</h2>
              <NavLink href="/console/orders" onNavigate={onNavigate} className={actionClass}>订单与订阅 <ArrowRight aria-hidden="true" className="size-3.5" /></NavLink>
            </div>
            {products.map(product => <ProductPanel key={product.id} product={product} enterprise={enterprise} />)}
            {products.length === 0 && <p className="rounded-2xl border border-[#DEE8EC] bg-white p-6 text-sm text-[#526773]">当前账户暂无有效订阅或剩余积分。</p>}
          </section>
        </>
      )}
    </div>
  );
}
