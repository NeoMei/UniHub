import { ConnectedAppSwitcher, usePreferredAppId } from '../components/ConnectedAppSwitcher.jsx';
import { EnterpriseGroups } from '../components/EnterpriseGroups.jsx';
import { GatewayEndpoint } from '../components/GatewayEndpoint.jsx';
import React, { useEffect, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { AlertTriangle, CheckCircle2, Copy, KeyRound, Link2, Mail, Plus, RefreshCw, Smartphone, Trash2 } from 'lucide-react';
import { apiRequest, formatCredits, formatDateTime, formatMoney, ROLE_LABELS } from '../lib/api.js';
import { NavLink } from '../components/Layout.jsx';
import { HandoffActions } from './FocusPages.jsx';

function StatusAlert({ message, tone = 'info', onClose }) {
  if (!message) return null;
  const styles = tone === 'error'
    ? 'border-red-200 bg-red-50 text-red-800'
    : 'border-[#35C4A3]/50 bg-[#35C4A3]/10 text-[#142B35]';
  return (
    <div className={`flex items-center justify-between rounded-xl border px-4 py-3 text-sm ${styles}`}>
      <span>{message}</span>
      {onClose && <button type="button" onClick={onClose} className="text-xs font-semibold underline">关闭</button>}
    </div>
  );
}

function PaymentQr({ value, provider }) {
  const label = provider === 'alipay' ? '支付宝' : '微信';
  return (
    <div className="space-y-2">
      <QRCodeSVG value={value} size={192} level="M" marginSize={4} role="img" aria-label={label + '扫码支付二维码'} className="rounded-lg bg-white" />
      <p className="text-xs text-[#142B35]/70">请使用{label}扫码完成支付</p>
    </div>
  );
}

function walletRecoveryPath(paymentOrderId, handoff) {
  const params = new URLSearchParams(handoff ? window.location.search : '');
  params.set('paymentOrderId', paymentOrderId);
  return `/console/wallet?${params.toString()}`;
}

function checkoutError(error) {
  const messages = {
    app_forbidden: '该应用当前不可购买，钱包余额未扣除。',
    pending_checkout_changed: '这笔待购订单已处理或已变更，请刷新钱包查看最新状态。',
    duplicate_checkout_cooldown: '刚刚已成功提交同款积分包订单，请勿重复点击；如需再次购买请稍后重试。',
    idempotency_conflict: '本次下单请求参数与原请求不一致，请刷新页面后重试。',
    membership_required: '该积分包仅供本应用的有效会员购买。',
    membership_tier_too_low: '当前会员档位未达到该积分包的购买门槛。',
    invalid_pack_eligibility: '该积分包的购买条件尚未配置完整，请联系应用运营。',
    payment_channel_disabled: '本区暂无可用的充值渠道，请联系平台运营。',
  };
  return messages[error.code] ?? error.message;
}

function createCheckoutUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

const PAYMENT_STATUS_LABELS = {
  pending: '待支付',
  succeeded: '已到账',
  failed: '失败',
  refunded: '已退款',
  chargeback: '已拒付',
};

function formatPaymentStatus(status) {
  return PAYMENT_STATUS_LABELS[String(status || '').toLowerCase()] ?? status;
}

export function WalletPage({ session, onNavigate, handoff, locationSearch }) {
  const [wallet, setWallet] = useState(null);
  const [orders, setOrders] = useState([]);
  const [ledger, setLedger] = useState([]);
  const [amountYuan, setAmountYuan] = useState('100');
  const [provider, setProvider] = useState('');
  const [enabledProviders, setEnabledProviders] = useState(null);
  const [statusMsg, setStatusMsg] = useState(null);
  const [checkoutSession, setCheckoutSession] = useState(null);
  const [pendingOrder, setPendingOrder] = useState(null);
  const [resumableOrder, setResumableOrder] = useState(null);
  const autoInitiatedOrderRef = useRef(null);
  const autoCompletedOrderRef = useRef(null);
  const requestedPaymentOrderId = new URLSearchParams(locationSearch).get('paymentOrderId');

  const canRecharge = session.activeAccount?.kind !== 'enterprise' || Boolean(session.activeAccount?.canRecharge);

  async function refresh(paidOrderId = null) {
    const [w, po, l] = await Promise.all([
      apiRequest('/api/wallet'),
      apiRequest('/api/wallet/payment-orders'),
      apiRequest('/api/wallet/ledger'),
    ]);
    setWallet(w.data.wallet);
    const enabled = w.data.enabledProviders;
    setEnabledProviders(enabled);
    setProvider(current => enabled.includes(current) ? current : enabled[0] ?? '');
    const paymentOrders = po.data.paymentOrders ?? [];
    setOrders(paymentOrders);
    setLedger(l.data.entries ?? []);
    const resumable = paymentOrders.find(o => o.id === requestedPaymentOrderId && o.status === 'pending'
      && (!o.pendingCheckout || o.initiatorUserId === session.user.id));
    setResumableOrder(resumable ?? null);
    if (resumable) {
      setAmountYuan((Number(resumable.amountMinor) / 100).toFixed(2));
      setProvider(resumable.provider);
    }
    const owned = paymentOrders.filter(o => o.pendingCheckout && o.status === 'succeeded'
      && o.initiatorUserId === session.user.id && o.accountId === session.activeAccountId);
    const paid = owned.find(o => o.id === paidOrderId);
    const withPending = paid ?? owned.find(o => o.id === requestedPaymentOrderId) ?? owned[0];
    const nextPending = withPending ? { id: withPending.id, pendingCheckout: withPending.pendingCheckout } : null;
    setPendingOrder(nextPending);
    return { resumable: resumable ?? null, pending: paid ?? null };
  }

  async function initiatePaymentSession(targetOrder) {
    setCheckoutSession(null);
    try {
      const res = await apiRequest('/api/wallet/recharges', {
        method: 'POST',
        csrf: session.csrf,
        body: { paymentOrderId: targetOrder.id },
      });
      setCheckoutSession(res.data.checkoutSession ? { ...res.data.checkoutSession, orderId: res.data.paymentOrder.id } : null);
      setStatusMsg({
        tone: 'info',
        text: targetOrder.pendingCheckout
          ? '请直接扫码支付差额，付款成功后将自动完成商品购买。'
          : '充值订单已生成，请使用下方渠道收银台完成支付并等待回调确认。',
      });
    } catch (err) {
      const paymentErrors = {
        payment_channel_disabled: '该支付渠道已停用，请刷新钱包选择其他渠道。',
        payment_provider_unconfigured: '该支付渠道暂不可用，请选择其他渠道。',
        payment_provider_checkout_failed: '支付渠道未返回收款码，请使用原订单重试。',
      };
      setStatusMsg({ tone: 'error', text: paymentErrors[err.data?.error] ?? err.message });
    }
  }

  useEffect(() => {
    refresh()
      .then(({ resumable }) => {
        if (resumable && canRecharge && autoInitiatedOrderRef.current !== resumable.id) {
          autoInitiatedOrderRef.current = resumable.id;
          void initiatePaymentSession(resumable);
        }
      })
      .catch((err) => setStatusMsg({ tone: 'error', text: err.message }));
  }, [session.activeAccountId, requestedPaymentOrderId]);

  useEffect(() => {
    if (!checkoutSession?.codeUrl) return;
    let stopped = false;
    let timer;
    async function checkPayment() {
      try {
        const { data } = await apiRequest(`/api/wallet/payment-orders/${checkoutSession.orderId}`);
        if (stopped) return;
        if (data.paymentOrder.status === 'succeeded') {
          const { pending } = await refresh(checkoutSession.orderId);
          if (stopped) return;
          setCheckoutSession(null);
          if (pending?.pendingCheckout && autoCompletedOrderRef.current !== pending.id) {
            autoCompletedOrderRef.current = pending.id;
            await resumePendingCheckout(pending);
          } else {
            setStatusMsg({ tone: 'info', text: '支付成功，钱包余额已更新。' });
          }
          return;
        }
      } catch {
        // A transient read error leaves the payment pending at the provider.
      }
      if (stopped) return;
      if (Date.now() >= Date.parse(checkoutSession.expiresAt)) {
        setCheckoutSession(null);
        setStatusMsg({ tone: 'info', text: '二维码已过期。若已付款，请刷新查看钱包到账记录。' });
        return;
      }
      timer = setTimeout(checkPayment, 3500);
    }
    timer = setTimeout(checkPayment, 3500);
    return () => { stopped = true; clearTimeout(timer); };
  }, [checkoutSession, session.activeAccountId]);

  async function createRecharge(e) {
    e.preventDefault();
    setCheckoutSession(null);
    const numericYuan = Number(amountYuan);
    if (!Number.isFinite(numericYuan) || numericYuan <= 0) {
      return setStatusMsg({ tone: 'error', text: '请输入大于 0 的有效充值金额。' });
    }
    try {
      const amountMinor = Math.round(numericYuan * 100);
      const res = await apiRequest('/api/wallet/recharges', {
        method: 'POST',
        csrf: session.csrf,
        body: resumableOrder
          ? { paymentOrderId: resumableOrder.id }
          : { provider, amountMinor },
      });
      setCheckoutSession(res.data.checkoutSession ? { ...res.data.checkoutSession, orderId: res.data.paymentOrder.id } : null);
      setStatusMsg({ tone: 'info', text: '充值订单已生成，请使用下方渠道收银台完成支付并等待回调确认。' });
      await refresh();
    } catch (err) {
      const paymentErrors = {
        payment_channel_disabled: '该支付渠道已停用，请刷新钱包选择其他渠道。',
        payment_provider_unconfigured: '该支付渠道暂不可用，请选择其他渠道。',
        payment_provider_checkout_failed: '支付渠道未返回收款码，请使用原订单重试。',
      };
      setStatusMsg({ tone: 'error', text: paymentErrors[err.data?.error] ?? err.message });
      if (err.data?.paymentOrder?.id) {
        const params = new URLSearchParams(window.location.search);
        params.set('paymentOrderId', err.data.paymentOrder.id);
        onNavigate(`/console/wallet?${params.toString()}`);
      }
    }
  }

  async function sandboxConfirm(paymentOrderId) {
    try {
      await apiRequest(`/api/wallet/payment-orders/${paymentOrderId}/sandbox-settle`, {
        method: 'POST',
        csrf: session.csrf,
        body: { providerTradeNo: `ui-sb-${Date.now()}` },
      });
      const { pending } = await refresh(paymentOrderId);
      if (pending?.pendingCheckout && autoCompletedOrderRef.current !== pending.id) {
        autoCompletedOrderRef.current = pending.id;
        await resumePendingCheckout(pending);
      } else {
        setStatusMsg({ tone: 'info', text: '测试渠道入账成功，余额与现金流水已原子更新。' });
      }
    } catch (err) {
      setStatusMsg({ tone: 'error', text: err.message });
    }
  }

  async function resumePendingCheckout(targetOrder = pendingOrder) {
    const pendingCheckout = targetOrder?.pendingCheckout;
    if (!pendingCheckout) return;
    try {
      const endpoint = pendingCheckout.orderType === 'upgrade' ? '/api/billing/upgrades' : '/api/billing/checkout';
      const body = pendingCheckout.orderType === 'upgrade'
        ? { appId: pendingCheckout.appId, targetTierId: pendingCheckout.tierId, targetVersionId: pendingCheckout.versionId, autoRenew: pendingCheckout.autoRenew === true }
        : pendingCheckout;
      await apiRequest(endpoint, { method: 'POST', csrf: session.csrf, body: { ...body, resumePaymentOrderId: targetOrder.id } });
      setStatusMsg({ tone: 'info', text: '支付成功，已自动完成购买并提交权益发放！' });
      setPendingOrder(null);
      await refresh();
    } catch (err) {
      setStatusMsg({ tone: 'error', text: checkoutError(err) });
    }
  }

  async function dismissPendingCheckout() {
    if (!pendingOrder?.id) return;
    try {
      await apiRequest(`/api/wallet/payment-orders/${pendingOrder.id}/pending-checkout`, {
        method: 'DELETE',
        csrf: session.csrf,
      });
      setPendingOrder(null);
      await refresh();
    } catch (err) {
      setStatusMsg({ tone: 'error', text: err.message });
    }
  }

  const regionalProviders = session.region === 'us'
    ? [{ value: 'stripe', label: 'Stripe (USD)' }]
    : [{ value: 'wechat', label: '微信支付 (CNY)' }, { value: 'alipay', label: '支付宝 (CNY)' }];

  const providers = regionalProviders.filter(p => enabledProviders?.includes(p.value) || p.value === resumableOrder?.provider);

  return (
    <div className="space-y-6">
      <HandoffActions handoff={handoff} onNavigate={onNavigate} />
      <h1 className="text-xl font-bold text-[#142B35]">现金钱包与充值</h1>
      {statusMsg && <StatusAlert message={statusMsg.text} tone={statusMsg.tone} onClose={() => setStatusMsg(null)} />}

      {checkoutSession && (
        <div className="rounded-2xl border border-[#087F8C] bg-white p-5 space-y-2">
          <div className="text-sm font-bold text-[#142B35]">
            {resumableOrder?.pendingCheckout ? '扫码支付差额完成购买' : '支付收银台会话已创建'}（{checkoutSession.provider === 'wechat' ? '微信支付' : checkoutSession.provider === 'alipay' ? '支付宝' : checkoutSession.provider}）
          </div>
          {checkoutSession.codeUrl && (
            <PaymentQr value={checkoutSession.codeUrl} provider={checkoutSession.provider} />
          )}
          {checkoutSession.redirectUrl && (
            <a href={checkoutSession.redirectUrl} target="_blank" rel="noreferrer" className="inline-block rounded-xl bg-[#087F8C] px-4 py-2 text-xs font-semibold text-white">
              前往官方收银台完成付款
            </a>
          )}
        </div>
      )}

      {pendingOrder?.pendingCheckout && (
        <div className="rounded-2xl border-2 border-[#087F8C] bg-[#35C4A3]/10 p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="text-sm font-bold text-[#142B35]">检测到余额不足跳充值前保留的待确认商品</div>
            <div className="text-xs text-[#142B35]/75">
              套餐：<span className="font-mono">{pendingOrder.pendingCheckout.tierId}</span> · 数量：{pendingOrder.pendingCheckout.quantity} {pendingOrder.pendingCheckout.autoRenew === true && ' · 已选择到期自动续费'} · 请确认从最新余额扣款完成购买
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => resumePendingCheckout(pendingOrder)}
              className="rounded-xl bg-[#087F8C] px-4 py-2 text-sm font-semibold text-white hover:bg-[#066973]"
            >
              确认支付完成下单
            </button>
            <NavLink href="/console/store" onNavigate={onNavigate} className="rounded-xl border border-[#DEE8EC] bg-white px-4 py-2 text-sm text-[#142B35]">
              回商店
            </NavLink>
            <button
              type="button"
              onClick={dismissPendingCheckout}
              className="rounded-xl border border-[#DEE8EC] bg-white px-4 py-2 text-sm text-[#142B35]/75 hover:border-red-200 hover:text-red-700"
            >
              忽略
            </button>
          </div>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[1fr_1fr]">
        <div className="rounded-2xl border border-[#DEE8EC] bg-white p-6 space-y-4">
          <div className="text-xs font-medium text-[#142B35]/65">当前可用余额（{session.activeAccount?.name}）</div>
          <div className="text-3xl font-bold tabular-nums text-[#142B35]">
            {wallet ? formatMoney(wallet.availableMinor, session.currency) : '--'}
          </div>
          {wallet && ['offlineMinor', 'giftMinor', 'compensationMinor'].some(key => BigInt(wallet[key] ?? 0) > 0n) && (
            <div className="space-y-1 text-xs text-[#4d646e]">
              <p>其中含线下实收 {formatMoney(wallet.offlineMinor, session.currency)} · 赠送 {formatMoney(wallet.giftMinor, session.currency)} · 补偿 {formatMoney(wallet.compensationMinor, session.currency)}</p>
              <p>消费时优先抵扣赠送和补偿，再使用线下实收。赠送和补偿不可提现或退款。</p>
            </div>
          )}
          {wallet?.frozenReason && (
            <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700">
              账户受限（{wallet.frozenReason}），需补齐欠款 {formatMoney(wallet.arrearsMinor, session.currency)} 后自动解冻。
            </div>
          )}
        </div>

        <form onSubmit={createRecharge} className="rounded-2xl border border-[#DEE8EC] bg-white p-6 space-y-4">
          <div className="text-sm font-bold text-[#142B35]">发起充值</div>
          {resumableOrder && (
            <div className="rounded-xl border border-[#087F8C]/30 bg-[#087F8C]/5 p-3 text-xs text-[#142B35]">
              {resumableOrder.pendingCheckout
                ? `已恢复原商品「${resumableOrder.pendingCheckout.tierId}」的支付单，支付到账后可继续确认购买。`
                : '支付单已保留，金额与支付渠道已锁定。渠道下单中断时可重试同一支付单。'}
            </div>
          )}
          {!canRecharge && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
              当前企业账户未向您授予现金充值权限，请联系企业所有者或管理员为您授权。
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs text-[#142B35]/70">充值金额 ({session.currency})</label>
              <input
                type="number"
                min="1"
                step="0.01"
                value={amountYuan}
                onChange={(e) => setAmountYuan(e.target.value)}
                disabled={!canRecharge || Boolean(resumableOrder)}
                className="w-full rounded-xl border border-[#DEE8EC] px-3 py-2 text-sm disabled:bg-[#F3F8FA]"
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-[#142B35]/70">本区支付通道</label>
              <select
                value={provider}
                onChange={(e) => setProvider(e.target.value)}
                disabled={!canRecharge || Boolean(resumableOrder)}
                className="w-full rounded-xl border border-[#DEE8EC] px-3 py-2 text-sm disabled:bg-[#F3F8FA]"
              >
                {!providers.length && <option value="">{enabledProviders ? '暂无启用渠道' : '正在读取渠道…'}</option>}
                {providers.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
              </select>
            </div>
          </div>
          <button
            type="submit"
            disabled={!canRecharge || !provider}
            className="rounded-xl bg-[#087F8C] px-4 py-2 text-sm font-semibold text-white hover:bg-[#066973] disabled:cursor-not-allowed disabled:bg-[#DEE8EC] disabled:text-[#142B35]/50"
          >
            {resumableOrder ? (resumableOrder.pendingCheckout ? '继续支付并返回商品' : '重试支付单') : '创建充值单'}
          </button>
        </form>
      </div>

      <div className="rounded-2xl border border-[#DEE8EC] bg-white p-6 space-y-3">
        <h2 className="text-sm font-bold text-[#142B35]">近期充值订单</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-[#DEE8EC] text-xs text-[#142B35]/60">
                <th className="py-2 pr-3">通道</th>
                <th className="py-2 pr-3">金额</th>
                <th className="py-2 pr-3">状态</th>
                <th className="py-2 pr-3">创建时间</th>
                <th className="py-2">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#DEE8EC]">
              {orders.map((o) => (
                <tr key={o.id}>
                  <td className="py-2 pr-3 uppercase text-xs font-semibold">{o.provider}</td>
                  <td className="py-2 pr-3 tabular-nums">{formatMoney(o.amountMinor, o.currency)}</td>
                  <td className="py-2 pr-3 text-xs">{formatPaymentStatus(o.status)}</td>
                  <td className="py-2 pr-3 text-xs text-[#142B35]/65">{formatDateTime(o.createdAt)}</td>
                  <td className="py-2">
                    {o.status === 'pending' && (session.allowSandboxSettle ? (
                      <button
                        type="button"
                        onClick={() => sandboxConfirm(o.id)}
                        className="rounded-lg border border-[#087F8C] px-2.5 py-1 text-xs font-medium text-[#087F8C] hover:bg-[#087F8C]/10"
                      >
                        沙箱确认入账
                      </button>
                    ) : (
                      <span className="rounded-lg bg-[#F3F8FA] px-2.5 py-1 text-xs text-[#142B35]/70">
                        等待回调确认
                      </span>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="rounded-2xl border border-[#DEE8EC] bg-white p-6 space-y-3">
        <h2 className="text-sm font-bold text-[#142B35]">钱包流水</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-[#DEE8EC] text-xs text-[#142B35]/60">
                <th className="py-2 pr-3">类型</th>
                <th className="py-2 pr-3">变动</th>
                <th className="py-2 pr-3">结余</th>
                <th className="py-2">时间</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#DEE8EC]">
              {ledger.map((e) => (
                <tr key={e.id}>
                  <td className="py-2 pr-3 font-mono text-xs">{({
                    manual_offline: '线下实收', manual_gift: '赠送', manual_compensation: '补偿', manual_reversal: '人工冲正',
                    recharge: '在线充值', purchase: '商品购买', upgrade_return: '升级返还', upgrade_return_adjust: '升级补退',
                    original_refund: '原路退款', chargeback_debit: '支付拒付', arrears_repay: '偿还欠款',
                  })[e.entryType] ?? e.entryType}</td>
                  <td className="py-2 pr-3 tabular-nums font-medium">{formatMoney(e.deltaMinor, e.currency)}</td>
                  <td className="py-2 pr-3 tabular-nums">{formatMoney(e.balanceAfterMinor, e.currency)}</td>
                  <td className="py-2 text-xs text-[#142B35]/65">{formatDateTime(e.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function StorePage({ session, publicApps, onNavigate, handoff }) {
  const [appId, setAppId] = usePreferredAppId(publicApps, handoff?.appId);
  const [storefront, setStorefront] = useState(null);
  const [subs, setSubs] = useState([]);
  const [quantity, setQuantity] = useState(2);
  const [renewCardId, setRenewCardId] = useState(null);
  const [upgradeQuote, setUpgradeQuote] = useState(null);
  const [expandQuote, setExpandQuote] = useState(null);
  const [lowBalanceInfo, setLowBalanceInfo] = useState(null);
  const [statusMsg, setStatusMsg] = useState(null);
  const [submittingTier, setSubmittingTier] = useState('');
  const [packCooldownUntil, setPackCooldownUntil] = useState({});
  const [nowMs, setNowMs] = useState(() => Date.now());
  const submittingCheckoutRef = useRef(false);
  const checkoutIntentRef = useRef(null);

  const hasActivePackCooldown = Object.values(packCooldownUntil).some((until) => until > nowMs);
  useEffect(() => {
    if (!hasActivePackCooldown) return undefined;
    const timer = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [hasActivePackCooldown]);

  async function loadStore() {
    if (!appId) return;
    const [sf, subRes] = await Promise.all([
      apiRequest(`/api/storefront/products?appId=${encodeURIComponent(appId)}`),
      apiRequest('/api/billing/subscriptions'),
    ]);
    setStorefront(sf.data.storefronts?.[0] ?? null);
    setSubs(subRes.data.subscriptions ?? []);
  }

  useEffect(() => {
    setLowBalanceInfo(null);
    checkoutIntentRef.current = null;
    loadStore().catch((err) => setStatusMsg({ tone: 'error', text: checkoutError(err) }));
  }, [appId, session.activeAccountId]);

  const currentSub = subs.find((s) => s.appId === appId && s.status === 'active') ?? null;

  async function handleBuy(card, autoRenew) {
    if (submittingCheckoutRef.current || !storefront?.versionId) return;
    const cooldownKey = `${appId}:${card.tierId}`;
    if (card.productType === 'credit_pack' && (packCooldownUntil[cooldownKey] ?? 0) > Date.now()) return;
    submittingCheckoutRef.current = true;
    setSubmittingTier(card.tierId);
    setLowBalanceInfo(null);
    const qty = session.activeAccount?.kind === 'enterprise' && card.productType === 'membership' ? Number(quantity) : 1;
    const orderType = card.productType === 'credit_pack' ? 'credit_pack' : 'subscribe';
    const fingerprint = `${session.activeAccountId}:${appId}:${storefront.versionId}:${card.tierId}:${qty}:${autoRenew}:${orderType}`;
    if (!checkoutIntentRef.current || checkoutIntentRef.current.fingerprint !== fingerprint) {
      checkoutIntentRef.current = { fingerprint, key: createCheckoutUuid() };
    }
    const idempotencyKey = checkoutIntentRef.current.key;
    try {
      await apiRequest('/api/billing/checkout', {
        method: 'POST',
        csrf: session.csrf,
        body: { appId, versionId: storefront.versionId, tierId: card.tierId, quantity: qty, autoRenew, orderType, idempotencyKey },
      });
      checkoutIntentRef.current = null;
      if (card.productType === 'credit_pack') {
        const now = Date.now();
        setNowMs(now);
        setPackCooldownUntil((prev) => ({ ...prev, [cooldownKey]: now + 15_000 }));
      }
      setStatusMsg({ tone: 'info', text: `已提交购买「${card.display.name}」，积分权益正在发放。` });
      await loadStore();
    } catch (err) {
      const status = Number(err?.status ?? 0);
      if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
        checkoutIntentRef.current = null;
      }
      if (err.code === 'duplicate_checkout_cooldown') {
        const retrySec = Math.max(1, Number(err.data?.retryAfterSeconds) || 15);
        const now = Date.now();
        setNowMs(now);
        setPackCooldownUntil((prev) => ({ ...prev, [cooldownKey]: now + retrySec * 1000 }));
      }
      if (err.status === 402) {
        if (err.data?.canRecharge !== false && err.data?.paymentOrder?.id) {
          onNavigate(walletRecoveryPath(err.data.paymentOrder.id, handoff));
          return;
        }
        setLowBalanceInfo(err.data);
      } else {
        setStatusMsg({ tone: 'error', text: checkoutError(err) });
      }
    } finally {
      submittingCheckoutRef.current = false;
      setSubmittingTier('');
    }
  }

  async function previewUpgrade(card, autoRenew) {
    try {
      const res = await apiRequest('/api/billing/upgrades/quote', {
        method: 'POST',
        csrf: session.csrf,
        body: { appId, targetTierId: card.tierId, targetVersionId: storefront.versionId, autoRenew },
      });
      setUpgradeQuote({ card, quote: res.data, autoRenew });
    } catch (err) {
      setStatusMsg({ tone: 'error', text: checkoutError(err) });
    }
  }

  async function confirmUpgrade() {
    if (!upgradeQuote) return;
    try {
      const res = await apiRequest('/api/billing/upgrades', {
        method: 'POST',
        csrf: session.csrf,
        body: { appId, targetTierId: upgradeQuote.card.tierId, targetVersionId: upgradeQuote.quote.targetVersionId, autoRenew: upgradeQuote.autoRenew },
      });
      setStatusMsg({
        tone: 'info',
        text: `升级完成！已折算返还 ${formatMoney(res.data.returnedMinor, session.currency)} 至原钱包。`,
      });
      setUpgradeQuote(null);
      await loadStore();
    } catch (err) {
      if (err.status === 402) {
        setUpgradeQuote(null);
        if (err.data?.canRecharge !== false && err.data?.paymentOrder?.id) {
          onNavigate(walletRecoveryPath(err.data.paymentOrder.id, handoff));
          return;
        }
        setLowBalanceInfo(err.data);
      } else {
        setStatusMsg({ tone: 'error', text: checkoutError(err) });
      }
    }
  }

  async function previewExpand() {
    if (!currentSub) return;
    try {
      const res = await apiRequest(`/api/billing/subscriptions/${currentSub.id}/seats/expand-quote`, {
        method: 'POST',
        csrf: session.csrf,
        body: { deltaSeats: Number(quantity) },
      });
      setExpandQuote(res.data);
    } catch (err) {
      setStatusMsg({ tone: 'error', text: checkoutError(err) });
    }
  }

  async function confirmExpand() {
    if (!currentSub || !expandQuote) return;
    try {
      await apiRequest(`/api/billing/subscriptions/${currentSub.id}/seats/expand`, {
        method: 'POST',
        csrf: session.csrf,
        body: { deltaSeats: expandQuote.deltaSeats },
      });
      setStatusMsg({ tone: 'info', text: `企业已增购 ${expandQuote.deltaSeats} 席并按剩余周期补发共享积分！` });
      setExpandQuote(null);
      await loadStore();
    } catch (err) {
      setStatusMsg({ tone: 'error', text: checkoutError(err) });
    }
  }

  return (
    <div className="space-y-6">
      <HandoffActions handoff={handoff} onNavigate={onNavigate} />
      <div>
        <h1 className="text-xl font-bold text-[#142B35]">应用商店与订阅升级</h1>
        <p className="mt-1 text-sm text-[#142B35]/70">展示当前生效商品版本快照，绝不混入未上架草稿</p>
      </div>
      <ConnectedAppSwitcher
        apps={publicApps}
        value={appId}
        onChange={setAppId}
        disabled={Boolean(handoff)}
        label="选择接入应用"
        hint="归一钱包余额全生态通用，点击任意应用查看并购买对应会员或积分包"
        renderBadge={(app) =>
          subs.some((s) => s.appId === app.id && s.status === 'active') ? (
            <span className="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
              订阅中
            </span>
          ) : null
        }
      />

      {statusMsg && <StatusAlert message={statusMsg.text} tone={statusMsg.tone} onClose={() => setStatusMsg(null)} />}

      {lowBalanceInfo && (
        <div className="rounded-2xl border border-amber-300 bg-amber-50 p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1 text-sm text-amber-900">
            <div className="font-bold flex items-center gap-2"><AlertTriangle className="h-4 w-4" /> {lowBalanceInfo.canRecharge === false ? '企业账户余额不足' : '余额不足，已保留待购上下文'}</div>
            <div>需支付 {formatMoney(lowBalanceInfo.amountMinor, session.currency)}，当前可用 {formatMoney(lowBalanceInfo.availableMinor, session.currency)}。{lowBalanceInfo.canRecharge === false ? '您当前无企业充值权限，请联系管理员充值后再试。' : ''}</div>
          </div>
          {lowBalanceInfo.canRecharge !== false && (
            <NavLink href={walletRecoveryPath(lowBalanceInfo.paymentOrder.id, handoff)} onNavigate={onNavigate} className="rounded-xl bg-[#087F8C] px-4 py-2 text-sm font-semibold text-white">
              前往充值后继续购买
            </NavLink>
          )}
        </div>
      )}

      {session.activeAccount?.kind === 'enterprise' && (
        <div className="rounded-2xl border border-[#DEE8EC] bg-white p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <label className="text-xs font-medium text-[#142B35]/75">席位数量</label>
            <input
              type="number"
              min="1"
              value={quantity}
              onChange={(e) => setQuantity(Math.max(1, Number(e.target.value) || 1))}
              className="w-24 rounded-lg border border-[#DEE8EC] px-2.5 py-1 text-sm"
            />
          </div>
          {currentSub && (
            <button
              type="button"
              onClick={previewExpand}
              className="rounded-xl bg-[#087F8C] px-4 py-2 text-xs font-semibold text-white hover:bg-[#066973]"
            >
              现有 {currentSub.seatCount} 席 → 计算追加 {quantity} 席补差
            </button>
          )}
        </div>
      )}

      {upgradeQuote && (
        <div className="rounded-2xl border-2 border-[#087F8C] bg-white p-5 space-y-3">
          <div className="text-sm font-bold text-[#142B35]">个人套餐立即升级折算报价：{upgradeQuote.card.display.name}</div>
          <div className="grid gap-2 text-xs text-[#142B35]/80 sm:grid-cols-3">
            <div>新套餐全价：{formatMoney(upgradeQuote.quote.newPriceMinor, session.currency)}</div>
            <div>预计立即折算返现：{formatMoney(upgradeQuote.quote.estimatedReturnNowMinor, session.currency)}</div>
            <div>{upgradeQuote.quote.hasInFlightHolds ? '含在途调用，终结后将按实耗自动补返差额' : '无在途调用，升级即时完成封账'}</div>
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={confirmUpgrade} className="rounded-xl bg-[#087F8C] px-4 py-2 text-sm font-semibold text-white">确认升级</button>
            <button type="button" onClick={() => setUpgradeQuote(null)} className="rounded-xl border border-[#DEE8EC] px-4 py-2 text-sm">取消</button>
          </div>
        </div>
      )}

      {expandQuote && (
        <div className="rounded-2xl border-2 border-[#087F8C] bg-white p-5 space-y-3">
          <div className="text-sm font-bold text-[#142B35]">企业增席按剩余周期补差确认</div>
          <div className="grid gap-2 text-xs text-[#142B35]/80 sm:grid-cols-3">
            <div>增席数：{expandQuote.currentSeatCount} → {expandQuote.newSeatCount} 席</div>
            <div>本次补差：{formatMoney(expandQuote.deltaMinor, session.currency)}</div>
            <div>立即补发基础积分：{formatCredits(expandQuote.baseGrantUnits)}</div>
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={confirmExpand} className="rounded-xl bg-[#087F8C] px-4 py-2 text-sm font-semibold text-white">确认增席</button>
            <button type="button" onClick={() => setExpandQuote(null)} className="rounded-xl border border-[#DEE8EC] px-4 py-2 text-sm">取消</button>
          </div>
        </div>
      )}

      <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
        {(storefront?.cards ?? []).map((card) => {
          const isCurrent = currentSub?.tierId === card.tierId;
          const canRenewAtDiscount = card.productType === 'membership' && card.rule.recurringPriceMinor != null;
          const autoRenew = canRenewAtDiscount && renewCardId === card.cardId;
          const hasMemberPackDiscount = card.productType === 'credit_pack'
            && card.rule.memberPriceMinor != null
            && card.rule.memberPriceMinor < card.rule.priceMinor;
          const memberDiscountText = hasMemberPackDiscount && card.rule.priceMinor > 0
            ? `${Number(((card.rule.memberPriceMinor * 10) / card.rule.priceMinor).toFixed(1))} 折`
            : null;
          const displayPriceMinor = card.productType === 'credit_pack'
            ? (currentSub && hasMemberPackDiscount ? card.rule.memberPriceMinor : card.rule.priceMinor)
            : (autoRenew ? card.rule.recurringPriceMinor : card.rule.priceMinor);
          const isHandoffProduct = handoff?.action === 'checkout'
            && (card.tierId === handoff.tierId || card.cardId === handoff.skuId);
          const canUpgrade = Boolean(
            session.activeAccount?.kind === 'personal'
            && currentSub
            && card.productType === 'membership'
            && ((card.tierRank > currentSub.tierRank)
              || (card.tierRank === currentSub.tierRank && currentSub.billingCycle === 'monthly' && card.rule.billingCycle === 'yearly' && card.tierId !== currentSub.tierId)),
          );
          return (
            <div key={card.cardId} className={`flex flex-col justify-between rounded-2xl border bg-white p-6 space-y-4 ${isHandoffProduct ? 'border-[#087F8C] ring-2 ring-[#087F8C]/15' : 'border-[#DEE8EC]'}`}>
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-base font-bold text-[#142B35]">{card.display.name}</span>
                  {isCurrent && <span className="rounded-full bg-[#35C4A3]/20 px-2.5 py-0.5 text-xs font-semibold text-[#087F8C]">当前套餐</span>}
                  {hasMemberPackDiscount && currentSub && memberDiscountText && (
                    <span className="rounded-full bg-[#35C4A3]/20 px-2.5 py-0.5 text-xs font-semibold text-[#087F8C]">
                      会员 {memberDiscountText}
                    </span>
                  )}
                  {isHandoffProduct && <span className="rounded-full bg-[#087F8C]/10 px-2.5 py-0.5 text-xs font-semibold text-[#087F8C]">本次交接商品</span>}
                </div>
                <p className="text-xs text-[#142B35]/70">{card.display.description}</p>
                <div className="pt-1 text-2xl font-bold tabular-nums text-[#087F8C]">
                  {formatMoney(displayPriceMinor, session.currency)}
                  {hasMemberPackDiscount && currentSub && (
                    <span className="ml-2 text-sm font-normal text-[#142B35]/45 line-through">
                      {formatMoney(card.rule.priceMinor, session.currency)}
                    </span>
                  )}
                  <span className="text-xs font-normal text-[#142B35]/60">
                    {card.productType === 'credit_pack' ? (card.rule.validMonths ? ' / ' + card.rule.validMonths + ' 个月' : ' / ' + card.rule.validDays + ' 天') : ` / ${card.rule.billingCycle === 'yearly' ? '年' : '月'}`}
                  </span>
                </div>
                {hasMemberPackDiscount && !currentSub && (
                  <p className="text-xs font-medium text-[#087F8C]">
                    升级会员仅需 {formatMoney(card.rule.memberPriceMinor, session.currency)}{memberDiscountText ? `（${memberDiscountText}）` : ''}
                  </p>
                )}
                {canRenewAtDiscount && (!currentSub || canUpgrade) && (
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={autoRenew}
                      onChange={event => setRenewCardId(event.target.checked ? card.cardId : null)} />
                    连续包{card.rule.billingCycle === 'yearly' ? '年' : '月'} {formatMoney(card.rule.recurringPriceMinor, session.currency)}，到期自动续费，可取消
                  </label>
                )}
                <ul className="space-y-1.5 pt-2 text-xs text-[#142B35]/80">
                  {(card.display.benefits ?? []).map((b) => (
                    <li key={b} className="flex items-start gap-1.5">
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#35C4A3]" />
                      <span>{b}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <div className="pt-2">
                {canUpgrade ? (
                  <button
                    type="button"
                    onClick={() => previewUpgrade(card, autoRenew)}
                    className="w-full rounded-xl bg-[#087F8C] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#066973]"
                  >
                    升级至此档位（计算折算）
                  </button>
                ) : (() => {
                  const cooldownKey = `${appId}:${card.tierId}`;
                  const cooldownSec = card.productType === 'credit_pack'
                    ? Math.max(0, Math.ceil(((packCooldownUntil[cooldownKey] ?? 0) - nowMs) / 1000))
                    : 0;
                  const isBusy = Boolean(submittingTier);
                  return (
                    <button
                      type="button"
                      disabled={(card.productType === 'membership' && Boolean(currentSub)) || isBusy || cooldownSec > 0}
                      onClick={() => handleBuy(card, autoRenew)}
                      className="w-full rounded-xl bg-[#087F8C] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#066973] disabled:cursor-not-allowed disabled:bg-[#DEE8EC] disabled:text-[#142B35]/50"
                    >
                      {submittingTier === card.tierId
                        ? '提交中…'
                        : cooldownSec > 0
                          ? `已购买（${cooldownSec}s 后可再购）`
                          : card.productType === 'credit_pack'
                            ? '购买积分包'
                            : currentSub ? (isCurrent ? '使用中' : '已有订阅') : '立即开通'}
                    </button>
                  );
                })()}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function ModelsPage({ session, publicApps, handoff, onNavigate }) {
  const [appId, setAppId] = usePreferredAppId(publicApps, handoff?.appId);
  const [request, setRequest] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const accountId = session.activeAccountId;
  const current = request?.appId === appId && request.accountId === accountId ? request : null;
  const catalog = current?.catalog;

  useEffect(() => {
    if (!appId) return;
    let active = true;
    setRequest(null);
    apiRequest(`/api/catalog/models?appId=${encodeURIComponent(appId)}`)
      .then(({ data }) => { if (active) setRequest({ appId, accountId, catalog: data }); })
      .catch(() => { if (active) setRequest({ appId, accountId, error: true }); });
    return () => { active = false; };
  }, [appId, accountId, attempt]);

  return (
    <div className="space-y-6">
      <HandoffActions handoff={handoff} onNavigate={onNavigate} />
      <div>
        <h1 className="text-xl font-bold text-[#142B35]">同源模型目录</h1>
        <p className="mt-1 text-sm text-[#142B35]/70">按当前付款账户、地区、企业应用席位与生效售价版本实时解析，与网关校验保持完全一致</p>
      </div>
      <ConnectedAppSwitcher
        apps={publicApps}
        value={appId}
        onChange={setAppId}
        disabled={Boolean(handoff)}
        label="选择接入应用"
        hint="点击任意接入应用查看该应用下可用的模型路由与积分费率"
      />

      {appId && !current && <p role="status">正在读取模型目录…</p>}
      {current?.error && <p role="alert">读取模型目录失败。 <button onClick={() => setAttempt(n => n + 1)}>重试</button></p>}
      {catalog?.hasAppSeat && !catalog.models.length && <p>当前应用没有可用的已定价模型。</p>}
      {catalog && !catalog.hasAppSeat && (
        <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          当前企业在所选应用下尚未为您分配有效席位，请联系企业管理员授权后再调用模型目录。
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        {(catalog?.models ?? []).map((model) => (
          <div key={model.modelId} className="rounded-2xl border border-[#DEE8EC] bg-white p-5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-sm font-bold text-[#142B35]">{model.modelId}</span>
              <span className="rounded bg-[#F3F8FA] px-2 py-0.5 text-xs text-[#087F8C]">{(model.operations ?? []).join(', ')}</span>
            </div>
            {model.displayName && (
              <div className="text-sm font-semibold text-[#142B35]">{model.displayName}</div>
            )}
            {(model.publicPath || model.mcpToolName) && (
              <div className="flex flex-wrap gap-1.5 text-xs text-[#536D77]">
                {model.publicPath && <span className="rounded bg-[#F3F8FA] px-2 py-0.5 font-mono">REST {model.publicPath}</span>}
                {model.mcpToolName && <span className="rounded bg-[#F3F8FA] px-2 py-0.5 font-mono">MCP {model.mcpToolName}</span>}
              </div>
            )}
            {(model.pricing ?? []).map((p, idx) => (
              <div key={idx} className="text-sm font-medium text-[#142B35]/80 tabular-nums">{p.display}</div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

export function KeysPage({ session, publicApps, handoff, onNavigate }) {
  const freeEnterprise = session.activeAccount?.kind === 'enterprise' && session.activeAccount?.accessTier === 'free';
  const [appId, setAppId] = usePreferredAppId(publicApps, handoff?.appId);
  const selectedApp = publicApps.find((a) => a.id === appId);
  const isApiRouterApp = (selectedApp?.name ?? (handoff?.appId === appId ? handoff?.appName : '')) === 'APIRouter';
  const [keys, setKeys] = useState([]);
  const [keyName, setKeyName] = useState('工作流统一密钥');
  const [createdPlain, setCreatedPlain] = useState('');
  const [copied, setCopied] = useState(false);
  const [statusMsg, setStatusMsg] = useState(null);

  async function loadKeys() {
    if (!appId) return;
    const res = await apiRequest(`/api/keys?appId=${encodeURIComponent(appId)}`);
    setKeys(res.data.keys ?? []);
  }

  useEffect(() => {
    setCreatedPlain('');
    setCopied(false);
    setStatusMsg(null);
    loadKeys().catch((err) => setStatusMsg({ tone: 'error', text: err.message }));
  }, [appId, session.activeAccountId]);

  async function createKey(e) {
    e.preventDefault();
    if (freeEnterprise) return;
    try {
      const res = await apiRequest('/api/keys', { method: 'POST', csrf: session.csrf, body: { appId, name: keyName } });
      setCreatedPlain(res.data.plaintextKey);
      setCopied(false);
      setStatusMsg({ tone: 'info', text: 'API Key 已签发，请立即复制保存完整明文（系统仅展示一次）。' });
      await loadKeys();
    } catch (err) {
      setStatusMsg({ tone: 'error', text: err.code === 'app_seat_required' ? '企业账户下必须先拥有本应用席位才可签发 API Key。' : err.code === 'free_member_token_not_allowed' ? '免费企业成员不签发 API Key，请使用犇马内置免费额度。' : err.message });
    }
  }

  async function rotateKey(keyId) {
    try {
      const res = await apiRequest(`/api/keys/${keyId}/rotate`, { method: 'POST', csrf: session.csrf, body: {} });
      setCreatedPlain(res.data.plaintextKey);
      setCopied(false);
      setStatusMsg({ tone: 'info', text: '旧密钥已吊销，新密钥即时生效。' });
      await loadKeys();
    } catch (err) {
      setStatusMsg({ tone: 'error', text: err.message });
    }
  }

  async function copyPlaintext() {
    if (!createdPlain) return;
    try {
      await navigator.clipboard?.writeText(createdPlain);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  async function revokeKey(keyId) {
    try {
      await apiRequest(`/api/keys/${keyId}`, { method: 'DELETE', csrf: session.csrf });
      await loadKeys();
    } catch (err) {
      setStatusMsg({ tone: 'error', text: err.message });
    }
  }

  return (
    <div className="space-y-6">
      <HandoffActions handoff={handoff} onNavigate={onNavigate} />
      <div>
        <h1 className="text-xl font-bold text-[#142B35]">统一 API Key 管理</h1>
        <p className="mt-1 text-sm text-[#142B35]/70">按所选接入应用的模型目录与席位权限边界独立签发、轮换与吊销密钥</p>
      </div>
      <ConnectedAppSwitcher
        apps={publicApps}
        value={appId}
        onChange={setAppId}
        disabled={Boolean(handoff)}
        label="选择接入应用"
        hint="点击任意接入应用即可查看并签发该应用专属 API Key"
      />

      <section className="rounded-2xl border border-[#DEE8EC] bg-white p-5 space-y-2">
        <h2 className="font-semibold">{isApiRouterApp ? '商业数据 API 与 MCP 网关接入地址' : '模型网关接入地址'}</h2>
        <GatewayEndpoint gateway={isApiRouterApp ? 'apirouter' : 'llmrouter'} />
      </section>

      {freeEnterprise && <div role="status" className="rounded-xl border border-[#DEE8EC] bg-[#F3F8FA] p-4 text-sm">当前是免费企业成员，不签发 Token Key。犇马模型调用使用内置免费额度，不从企业钱包扣费。</div>}

      {statusMsg && <StatusAlert message={statusMsg.text} tone={statusMsg.tone} onClose={() => setStatusMsg(null)} />}

      {createdPlain && (
        <div className="rounded-2xl border-2 border-[#35C4A3] bg-white p-5 space-y-2">
          <div className="text-xs font-semibold text-[#087F8C]">一次性明文 API Key（关闭或切换应用后无法再次查看）</div>
          <div className="flex items-center justify-between gap-3 rounded-xl bg-[#F3F8FA] p-3 font-mono text-xs break-all">
            <span>{createdPlain}</span>
            <button
              type="button"
              onClick={copyPlaintext}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#087F8C] px-2.5 py-1 text-white"
            >
              <Copy className="h-3.5 w-3.5" /> {copied ? '已复制' : '复制'}
            </button>
          </div>
        </div>
      )}

      <form onSubmit={createKey} className="rounded-2xl border border-[#DEE8EC] bg-white p-5 flex flex-wrap items-end gap-3">
        <div className="flex-1 min-w-[200px]">
          <label className="mb-1 block text-xs text-[#142B35]/70">新 API Key 名称</label>
          <input disabled={freeEnterprise} value={keyName} onChange={(e) => setKeyName(e.target.value)} className="w-full rounded-xl border border-[#DEE8EC] px-3 py-2 text-sm" required />
        </div>
        <button type="submit" disabled={freeEnterprise} className="inline-flex items-center gap-1.5 rounded-xl bg-[#087F8C] disabled:opacity-50 px-4 py-2 text-sm font-semibold text-white">
          <KeyRound className="h-4 w-4" /> 创建 API Key
        </button>
      </form>

      <div className="rounded-2xl border border-[#DEE8EC] bg-white p-5 overflow-x-auto">
        {keys.length === 0 ? (
          <div className="py-4 text-sm text-[#142B35]/65">当前应用尚未签发 API Key，请在上方创建首个密钥。</div>
        ) : (
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-[#DEE8EC] text-xs text-[#142B35]/60">
                <th className="py-2 pr-3">名称</th>
                <th className="py-2 pr-3">前缀</th>
                <th className="py-2 pr-3">状态</th>
                <th className="py-2">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#DEE8EC]">
              {keys.map((k) => (
                <tr key={k.id}>
                  <td className="py-2.5 pr-3 font-medium">{k.name}</td>
                  <td className="py-2.5 pr-3 font-mono text-xs">{k.keyPrefix}...</td>
                  <td className="py-2.5 pr-3 text-xs">{k.status === 'active' ? '生效中' : '已吊销'}</td>
                  <td className="py-2.5 space-x-2">
                    {k.status === 'active' && (
                      <>
                        <button type="button" disabled={freeEnterprise} onClick={() => rotateKey(k.id)} className="inline-flex items-center gap-1 rounded-lg border border-[#DEE8EC] px-2.5 py-1 text-xs hover:border-[#087F8C]">
                          <RefreshCw className="h-3 w-3" /> 轮换
                        </button>
                        <button type="button" onClick={() => revokeKey(k.id)} className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-2.5 py-1 text-xs text-red-700 hover:bg-red-50">
                          <Trash2 className="h-3 w-3" /> 吊销
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

export function OrdersPage({ session, publicApps = [] }) {
  const [orders, setOrders] = useState([]);
  const [subs, setSubs] = useState([]);
  const [inspectOrder, setInspectOrder] = useState(null);
  const [scheduleSub, setScheduleSub] = useState(null);
  const [scheduleCards, setScheduleCards] = useState([]);
  const [targetTierId, setTargetTierId] = useState('');
  const [targetSeatCount, setTargetSeatCount] = useState(1);
  const [statusMsg, setStatusMsg] = useState(null);

  async function refresh() {
    const [o, s] = await Promise.all([apiRequest('/api/billing/orders'), apiRequest('/api/billing/subscriptions')]);
    setOrders(o.data.orders ?? []);
    setSubs(s.data.subscriptions ?? []);
  }

  useEffect(() => {
    refresh().catch((err) => setStatusMsg({ tone: 'error', text: err.message }));
  }, [session.activeAccountId]);

  async function openScheduleForm(sub) {
    try {
      const res = await apiRequest(`/api/storefront/products?appId=${encodeURIComponent(sub.appId)}`);
      const cards = res.data.storefronts?.[0]?.cards ?? res.data.cards ?? [];
      const memberships = cards.filter((c) => c.productType === 'membership');
      if (!memberships.length) throw new Error('当前没有可预约的套餐。');
      setScheduleSub(sub);
      setScheduleCards(memberships);
      setTargetTierId(memberships.find(c => c.tierId === sub.tierId)?.tierId ?? memberships[0].tierId);
      setTargetSeatCount(sub.seatCount ?? 1);
    } catch (err) {
      setStatusMsg({ tone: 'error', text: err.message });
    }
  }

  const selectedRule = scheduleCards.find(c => c.tierId === targetTierId)?.rule;
  const scheduledUnitPrice = scheduleSub?.autoRenew
    ? selectedRule?.recurringPriceMinor ?? selectedRule?.priceMinor
    : selectedRule?.priceMinor;
  const validSeatCount = Number.isSafeInteger(targetSeatCount) && targetSeatCount > 0 && targetSeatCount <= 2147483647;
  const scheduledTotal = validSeatCount && scheduledUnitPrice != null
    ? BigInt(scheduledUnitPrice) * BigInt(targetSeatCount) : null;

  async function submitScheduledChange(e) {
    e.preventDefault();
    if (!scheduleSub || scheduledTotal === null) return;
    try {
      await apiRequest(`/api/billing/subscriptions/${scheduleSub.id}/scheduled-change`, {
        method: 'PUT',
        csrf: session.csrf,
        body: {
          targetTierId,
          expectedUnitPriceMinor: String(scheduledUnitPrice),
          ...(session.activeAccount?.kind === 'enterprise' ? { targetSeatCount: Number(targetSeatCount) } : {}),
        },
      });
      setStatusMsg({ tone: 'info', text: '下周期套餐/席位变更已预约。' });
      setScheduleSub(null);
      await refresh();
    } catch (err) {
      if (err.code === 'quote_changed') setScheduleSub(null);
      setStatusMsg({ tone: 'error', text: err.code === 'quote_changed' ? '套餐价格已更新，请重新打开预约并确认金额。' : err.message });
    }
  }

  async function toggleAutoRenew(sub) {
    try {
      await apiRequest(`/api/billing/subscriptions/${sub.id}/auto-renew`, {
        method: 'PUT',
        csrf: session.csrf,
        body: { autoRenew: !sub.autoRenew },
      });
      await refresh();
    } catch (err) {
      setStatusMsg({ tone: 'error', text: checkoutError(err) });
    }
  }

  async function cancelScheduled(subId) {
    try {
      await apiRequest(`/api/billing/subscriptions/${subId}/scheduled-change`, { method: 'DELETE', csrf: session.csrf });
      await refresh();
    } catch (err) {
      setStatusMsg({ tone: 'error', text: err.message });
    }
  }

  const appNameById = new Map((publicApps ?? []).map((a) => [a.id, a.name]));

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold text-[#142B35]">订单与订阅周期</h1>
      {statusMsg && <StatusAlert message={statusMsg.text} tone={statusMsg.tone} onClose={() => setStatusMsg(null)} />}

      <div className="rounded-2xl border border-[#DEE8EC] bg-white p-6 space-y-3">
        <h2 className="text-sm font-bold text-[#142B35]">应用订阅列表</h2>
        <div className="space-y-3">
          {subs.map((sub) => (
            <div key={sub.id} className="rounded-xl border border-[#DEE8EC] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="text-sm font-bold">{appNameById.get(sub.appId) ?? '应用'} · {sub.tierId} · {sub.status}</div>
                  <div className="text-xs text-[#142B35]/70">
                    周期：{sub.billingCycle} · 席位：{sub.seatCount} · 到期：{formatDateTime(sub.periodEnd)}
                  </div>
                  {sub.renewalNotice === 'upcoming_auto_renew_3d' && (
                    <p className="text-sm font-medium text-[#087F8C]">将在 3 天内自动续费，请确认钱包余额。如需取消，请在到期前关闭自动续费。</p>
                  )}
                  {sub.renewalNotice === 'price_increased_reauth_required' && (
                    <p className="text-sm font-medium text-amber-800">续费价格已超过授权金额，本期未扣款。如需继续使用，请到商店确认新价格并重新订阅。</p>
                  )}
                  {sub.renewalNotice === 'terms_changed_reauth_required' && (
                    <p className="text-sm font-medium text-amber-800">预约套餐的价格或周期需要重新确认，本期未扣款。请到商店重新订阅。</p>
                  )}
                  {sub.status === 'active' && sub.scheduledChange && (
                    <div className="text-xs font-medium text-[#087F8C]">
                      已预约下周期变更为 {sub.scheduledChange.targetTierId}（{sub.scheduledChange.targetSeatCount} 席）
                      {sub.scheduledChange.authorizedUnitPriceMinor != null && (
                        <span>，到期扣款上限 {formatMoney(BigInt(sub.scheduledChange.authorizedUnitPriceMinor) * BigInt(sub.scheduledChange.targetSeatCount), session.currency)}</span>
                      )}
                    </div>
                  )}
                </div>
                {sub.status === 'active' && (
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={() => toggleAutoRenew(sub)} className="rounded-lg border border-[#DEE8EC] px-3 py-1.5 text-xs font-medium hover:border-[#087F8C]">
                      {sub.autoRenew ? (sub.scheduledChange ? '关闭自动续费并取消预约' : '关闭自动续费') : '开启自动续费'}
                    </button>
                    <button type="button" onClick={() => openScheduleForm(sub)} className="rounded-lg border border-[#087F8C] px-3 py-1.5 text-xs font-medium text-[#087F8C] hover:bg-[#087F8C]/10">
                      预约下周期变更
                    </button>
                    {sub.scheduledChange && (
                      <button type="button" onClick={() => cancelScheduled(sub.id)} className="rounded-lg border border-amber-300 px-3 py-1.5 text-xs text-amber-800">
                        取消预约变更
                      </button>
                    )}
                  </div>
                )}
              </div>
              {scheduleSub?.id === sub.id && (
                <form onSubmit={submitScheduledChange} className="flex flex-wrap items-end gap-3 rounded-xl bg-[#F3F8FA] p-3">
                  <div>
                    <label className="mb-1 block text-xs text-[#142B35]/70">下周期目标档位</label>
                    <select value={targetTierId} onChange={(e) => setTargetTierId(e.target.value)} className="rounded-lg border border-[#DEE8EC] bg-white px-2.5 py-1.5 text-xs">
                      {scheduleCards.map((c) => <option key={c.tierId} value={c.tierId}>{c.display?.name ?? c.tierId} ({c.tierId})</option>)}
                    </select>
                  </div>
                  {session.activeAccount?.kind === 'enterprise' && (
                    <div>
                      <label className="mb-1 block text-xs text-[#142B35]/70">目标席位数</label>
                      <input type="number" min="1" value={targetSeatCount} onChange={(e) => setTargetSeatCount(Math.max(1, Number(e.target.value) || 1))} className="w-24 rounded-lg border border-[#DEE8EC] bg-white px-2.5 py-1.5 text-xs" />
                      {targetSeatCount < sub.seatCount && (
                        <p className="mt-2 max-w-xs text-xs text-[#142B35]/80">
                          下周期优先保留最早分配的席位。如需调整保留名单，请在续费前到企业管理中释放其他席位。
                        </p>
                      )}
                    </div>
                  )}
                  <p className="w-full text-sm text-[#142B35]">
                    {scheduledTotal === null ? '请检查套餐和席位数。' : (
                      <>到期从钱包扣款 {formatMoney(scheduledTotal, session.currency)}，购买 {selectedRule.billingCycle === 'yearly' ? '一年' : '一个月'}。
                        {sub.autoRenew ? '此后自动续费。' : '仅扣款一次。'}涨价将停止扣款，生效前可取消预约。</>
                    )}
                  </p>
                  <button type="submit" disabled={scheduledTotal === null} className="rounded-lg bg-[#087F8C] px-3 py-1.5 text-xs font-semibold text-white">确认预约</button>
                  <button type="button" onClick={() => setScheduleSub(null)} className="rounded-lg border border-[#DEE8EC] bg-white px-3 py-1.5 text-xs">取消</button>
                </form>
              )}
            </div>
          ))}
        </div>
      </div>

      {inspectOrder && (
        <div className="rounded-2xl border-2 border-[#087F8C] bg-white p-6 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold">不可变成交快照：{inspectOrder.orderNo}</h3>
            <button type="button" onClick={() => setInspectOrder(null)} className="text-xs underline">关闭</button>
          </div>
          <pre className="max-h-72 overflow-auto rounded-xl bg-[#F3F8FA] p-4 text-xs">
            {JSON.stringify(inspectOrder.snapshot, null, 2)}
          </pre>
        </div>
      )}

      <div className="rounded-2xl border border-[#DEE8EC] bg-white p-6 space-y-3 overflow-x-auto">
        <h2 className="text-sm font-bold text-[#142B35]">历史订单</h2>
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-[#DEE8EC] text-xs text-[#142B35]/60">
              <th className="py-2 pr-3">订单号</th>
              <th className="py-2 pr-3">类型</th>
              <th className="py-2 pr-3">实付</th>
              <th className="py-2 pr-3">已退/折算</th>
              <th className="py-2 pr-3">状态</th>
              <th className="py-2 pr-3">发票同步</th>
              <th className="py-2">快照</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#DEE8EC]">
            {orders.map((o) => (
              <tr key={o.id}>
                <td className="py-2 pr-3 font-mono text-xs">{o.orderNo}</td>
                <td className="py-2 pr-3 text-xs">{o.orderType}</td>
                <td className="py-2 pr-3 tabular-nums">{formatMoney(o.paidMinor, o.currency)}
                  {BigInt(o.promotionalMinor ?? 0) > 0n && <div className="text-xs text-[#4d646e]">含赠送及补偿抵扣 {formatMoney(o.promotionalMinor, o.currency)}</div>}</td>
                <td className="py-2 pr-3 tabular-nums">{formatMoney(o.refundedMinor, o.currency)}</td>
                <td className="py-2 pr-3 text-xs">{o.status}</td>
                <td className="py-2 pr-3 text-xs">{o.lagoSyncStatus}</td>
                <td className="py-2">
                  <button type="button" onClick={() => setInspectOrder(o)} className="text-xs font-medium text-[#087F8C] hover:underline">查看快照</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function EnterprisePage({ session, publicApps, onRefreshSession }) {
  const [newName, setNewName] = useState('');
  const [members, setMembers] = useState([]);
  const [appId, setAppId] = usePreferredAppId(publicApps);
  const [seats, setSeats] = useState([]);
  const [subs, setSubs] = useState([]);
  const [inviteUrl, setInviteUrl] = useState('');
  const [inviteTier, setInviteTier] = useState('paid');
  const [inviteCopied, setInviteCopied] = useState(false);
  const [limitInputs, setLimitInputs] = useState({});
  const [statusMsg, setStatusMsg] = useState(null);

  const isEnt = session.activeAccount?.kind === 'enterprise';
  const isOwner = isEnt && session.activeAccount?.role === 'owner';
  const canManageEnt = isEnt && ['owner', 'admin'].includes(session.activeAccount?.role);
  const entId = session.activeAccountId;

  async function loadEnterprise() {
    if (!canManageEnt) {
      setMembers([]);
      setSeats([]);
      return;
    }
    const [mRes, subRes] = await Promise.all([
      apiRequest(`/api/accounts/${entId}/members`),
      apiRequest('/api/billing/subscriptions'),
    ]);
    setMembers(mRes.data.members ?? []);
    setSubs(subRes.data.subscriptions ?? []);
    if (appId) {
      const sRes = await apiRequest(`/api/accounts/${entId}/apps/${appId}/seats`);
      setSeats(sRes.data.seats ?? []);
    }
  }

  useEffect(() => {
    loadEnterprise().catch((err) => setStatusMsg({ tone: 'error', text: err.message }));
  }, [entId, canManageEnt, appId]);

  async function createEnt(e) {
    e.preventDefault();
    try {
      const res = await apiRequest('/api/accounts/enterprises', { method: 'POST', csrf: session.csrf, body: { name: newName } });
      await apiRequest('/api/session/account', { method: 'POST', csrf: session.csrf, body: { accountId: res.data.accountId } });
      setNewName('');
      await onRefreshSession();
    } catch (err) {
      setStatusMsg({ tone: 'error', text: err.message });
    }
  }

  async function generateInvite() {
    try {
      const expiresAt = new Date(Date.now() + 7 * 86_400_000).toISOString();
      const res = await apiRequest(`/api/accounts/${entId}/invites`, {
        method: 'POST', csrf: session.csrf, body: { role: 'member', accessTier: inviteTier, expiresAt },
      });
      setInviteUrl(`${window.location.origin}/invite/${res.data.token}`);
      setInviteCopied(false);
    } catch (err) {
      setStatusMsg({ tone: 'error', text: err.message });
    }
  }

  async function copyInvite() {
    if (!inviteUrl) return;
    try {
      await navigator.clipboard?.writeText(inviteUrl);
      setInviteCopied(true);
    } catch {
      setInviteCopied(false);
    }
  }

  const activeAppSub = subs.find((s) => s.appId === appId && s.status === 'active');

  async function assignSeat(userId) {
    if (!activeAppSub) return setStatusMsg({ tone: 'error', text: '该应用尚无生效企业订阅。' });
    try {
      await apiRequest(`/api/accounts/${entId}/apps/${appId}/seats`, {
        method: 'POST', csrf: session.csrf, body: { subscriptionId: activeAppSub.id, userId },
      });
      await loadEnterprise();
    } catch (err) {
      setStatusMsg({ tone: 'error', text: err.message });
    }
  }

  async function revokeSeat(seat) {
    try {
      await apiRequest(`/api/accounts/${entId}/apps/${appId}/seats/${seat.userId}?subscriptionId=${seat.subscriptionId}`, {
        method: 'DELETE', csrf: session.csrf,
      });
      await loadEnterprise();
    } catch (err) {
      setStatusMsg({ tone: 'error', text: err.message });
    }
  }

  async function updateMember(member, changes) {
    try {
      await apiRequest(`/api/accounts/${entId}/members/${member.id}`, {
        method: 'PUT',
        csrf: session.csrf,
        body: {
          role: member.role,
          canRecharge: Boolean(member.canRecharge),
          canPurchase: Boolean(member.canPurchase),
          hasSeat: Boolean(member.hasSeat),
          accessTier: member.accessTier ?? 'paid',
          ...changes,
        },
      });
      await loadEnterprise();
      if (member.id === session.user.id) await onRefreshSession();
    } catch (err) {
      setStatusMsg({ tone: 'error', text: err.message });
    }
  }

  async function removeMember(userId) {
    try {
      await apiRequest(`/api/accounts/${entId}/members/${userId}`, { method: 'DELETE', csrf: session.csrf });
      setStatusMsg({ tone: 'info', text: '成员已移出企业并即时回收全部应用席位。' });
      await loadEnterprise();
    } catch (err) {
      setStatusMsg({ tone: 'error', text: err.message });
    }
  }

  async function saveMemberLimit(userId) {
    const raw = (limitInputs[userId] ?? '').trim();
    const cycleLimitUnits = raw === '' ? null : (BigInt(Math.round(Number(raw) * 1_000_000))).toString();
    try {
      await apiRequest(`/api/accounts/${entId}/apps/${appId}/members/${userId}/limit`, {
        method: 'PUT',
        csrf: session.csrf,
        body: { cycleLimitUnits },
      });
      setStatusMsg({ tone: 'info', text: raw === '' ? '已清除成员周期消费上限。' : `已设置成员周期上限：${raw} 积分。` });
    } catch (err) {
      setStatusMsg({ tone: 'error', text: err.message });
    }
  }

  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold text-[#142B35]">企业成员与按应用席位管理</h1>
      {statusMsg && <StatusAlert message={statusMsg.text} tone={statusMsg.tone} onClose={() => setStatusMsg(null)} />}

      <form onSubmit={createEnt} className="rounded-2xl border border-[#DEE8EC] bg-white p-5 flex flex-wrap items-end gap-3">
        <div className="flex-1 min-w-[220px]">
          <label className="mb-1 block text-xs text-[#142B35]/70">创建新企业账户</label>
          <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="例如：星云智算科技有限公司" className="w-full rounded-xl border border-[#DEE8EC] px-3 py-2 text-sm" required />
        </div>
        <button type="submit" className="inline-flex items-center gap-1 rounded-xl bg-[#087F8C] px-4 py-2 text-sm font-semibold text-white">
          <Plus className="h-4 w-4" /> 创建并切换
        </button>
      </form>

      {isEnt && <EnterpriseGroups key={entId + session.activeAccount.role} accountId={entId} csrf={session.csrf} />}

      {isEnt && !canManageEnt && (
        <div className="rounded-2xl border border-[#DEE8EC] bg-white p-5 space-y-2 text-sm text-[#142B35]/80">
          <div className="font-bold text-[#142B35]">当前身份：{ROLE_LABELS[session.activeAccount?.role] ?? '企业成员'}</div>
          <p className="text-xs text-[#142B35]/70">企业成员仅可使用已获分配的应用席位及授权 API Key；成员邀请、权限及席位分配需由企业所有者或管理员操作。</p>
        </div>
      )}

      {canManageEnt && (
        <>
          <div className="rounded-2xl border border-[#DEE8EC] bg-white p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-sm font-bold">一次性企业成员邀请链接</div>
                <div className="text-xs text-[#142B35]/65">受邀人打开链接即可查看企业与邀请人信息，登录或注册后确认加入（单次有效，限本区）</div>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <label className="grid gap-1 text-xs">成员类型<select aria-label="邀请成员类型" value={inviteTier} onChange={e => setInviteTier(e.target.value)} className="rounded-lg border border-[#DEE8EC] px-2 py-1.5"><option value="paid">付费成员</option><option value="free">免费成员</option></select></label>
                <button type="button" onClick={generateInvite} className="rounded-xl bg-[#087F8C] px-4 py-2 text-xs font-semibold text-white">生成 7 天邀请链接</button>
              </div>
            </div>
            {inviteUrl && (
              <div className="flex items-center justify-between gap-3 rounded-xl bg-[#F3F8FA] p-3 font-mono text-xs break-all">
                <span>{inviteUrl}</span>
                <button type="button" onClick={copyInvite} className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#087F8C] px-2.5 py-1 text-white">
                  <Copy className="h-3.5 w-3.5" /> {inviteCopied ? '已复制' : '复制'}
                </button>
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-[#DEE8EC] bg-white p-5 space-y-4">
            <div className="space-y-3">
              <div className="text-sm font-bold">应用席位分配（{activeAppSub ? `已订 ${activeAppSub.seatCount} 席 / 已分 ${seats.length} 席` : '当前应用无订阅'}）</div>
              <p className="text-xs text-[#142B35]/65">开启「购买」权限的付费成员或企业管理员可直接使用企业余额购买应用席位（在应用内首次开通时会自动为购买人分配 1 席）。</p>
              <ConnectedAppSwitcher
                variant="pills"
                apps={publicApps}
                value={appId}
                onChange={setAppId}
                label="切换分配席位的接入应用"
                renderBadge={(app, active) => {
                  const sub = subs.find((s) => s.appId === app.id && s.status === 'active');
                  return sub ? (
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold leading-none ${
                        active ? 'bg-white/20 text-white' : 'bg-[#087F8C]/10 text-[#087F8C]'
                      }`}
                    >
                      {sub.seatCount}席
                    </span>
                  ) : null;
                }}
              />
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-[#DEE8EC] text-xs text-[#142B35]/60">
                    <th className="py-2 pr-3">成员</th>
                    <th className="py-2 pr-3">角色</th>
                    <th className="py-2 pr-3">成员类型</th>
                    <th className="py-2 pr-3">财务权限</th>
                    <th className="py-2 pr-3">应用席位</th>
                    <th className="py-2 pr-3">周期积分上限</th>
                    <th className="py-2">管理操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#DEE8EC]">
                  {members.map((m) => {
                    const seat = seats.find((s) => s.userId === m.id);
                    const canEditRole = isOwner && m.role !== 'owner';
                    const canEditMember = isOwner || m.role === 'member';
                    return (
                      <tr key={m.id}>
                        <td className="py-2.5 pr-3 font-medium">{m.name || m.id.slice(0, 8)}</td>
                        <td className="py-2.5 pr-3 text-xs">
                          {canEditRole ? (
                            <select
                              aria-label={'角色 ' + (m.name || m.id)}
                              value={m.role}
                              onChange={e => updateMember(m, { role: e.target.value })}
                              className="rounded-lg border border-[#DEE8EC] px-2 py-1 text-xs"
                            >
                              <option value="member">{ROLE_LABELS.member}</option>
                              <option value="admin">{ROLE_LABELS.admin}</option>
                            </select>
                          ) : (
                            ROLE_LABELS[m.role] ?? m.role
                          )}
                        </td>
                        <td className="py-2.5 pr-3">
                          {canEditMember ? (
                            <select aria-label={'成员类型 ' + (m.name || m.id)} value={m.accessTier ?? 'paid'} onChange={e => updateMember(m, { accessTier: e.target.value })} className="rounded-lg border border-[#DEE8EC] px-2 py-1 text-xs"><option value="paid">付费成员</option><option value="free">免费成员</option></select>
                          ) : (
                            <span className="text-xs text-[#142B35]/70">{(m.accessTier ?? 'paid') === 'free' ? '免费成员' : '付费成员'}</span>
                          )}
                        </td>
                        <td className="py-2.5 pr-3 space-x-1.5 text-xs">
                          {m.role === 'owner' ? (
                            <span className="text-[#142B35]/65">全权限</span>
                          ) : canEditMember ? (
                            <>
                              <button type="button" onClick={() => updateMember(m, { canRecharge: !m.canRecharge })} className={`rounded px-2 py-0.5 border ${m.canRecharge ? 'border-[#087F8C] text-[#087F8C]' : 'border-[#DEE8EC] text-[#142B35]/50'}`}>
                                充值:{m.canRecharge ? '开' : '关'}
                              </button>
                              <button type="button" onClick={() => updateMember(m, { canPurchase: !m.canPurchase })} className={`rounded px-2 py-0.5 border ${m.canPurchase ? 'border-[#087F8C] text-[#087F8C]' : 'border-[#DEE8EC] text-[#142B35]/50'}`}>
                                购买:{m.canPurchase ? '开' : '关'}
                              </button>
                            </>
                          ) : (
                            <span className="text-[#142B35]/65">
                              充值:{m.canRecharge ? '开' : '关'} / 购买:{m.canPurchase ? '开' : '关'}
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 pr-3">
                          {(m.accessTier ?? 'paid') === 'free' ? <span className="text-xs text-[#142B35]/65">免费成员不占付费席位</span> : seat ? (
                            <button type="button" onClick={() => revokeSeat(seat)} className="rounded-lg border border-red-200 px-2.5 py-1 text-xs text-red-700 hover:bg-red-50">
                              收回席位
                            </button>
                          ) : (
                            <button type="button" onClick={() => assignSeat(m.id)} className="rounded-lg border border-[#087F8C] px-2.5 py-1 text-xs text-[#087F8C] hover:bg-[#087F8C]/10">
                              分配席位
                            </button>
                          )}
                        </td>
                        <td className="py-2.5 pr-3">
                          <div className="flex items-center gap-1">
                            <input
                              type="number"
                              min="0"
                              placeholder="不限"
                              value={limitInputs[m.id] ?? ''}
                              onChange={(e) => setLimitInputs((prev) => ({ ...prev, [m.id]: e.target.value }))}
                              className="w-20 rounded-lg border border-[#DEE8EC] px-2 py-1 text-xs"
                            />
                            <button type="button" onClick={() => saveMemberLimit(m.id)} className="rounded-lg border border-[#DEE8EC] px-2 py-1 text-xs hover:border-[#087F8C]">
                              设定
                            </button>
                          </div>
                        </td>
                        <td className="py-2.5">
                          {m.role !== 'owner' && canEditMember && (
                            <button type="button" onClick={() => removeMember(m.id)} className="rounded-lg border border-red-200 px-2.5 py-1 text-xs text-red-700 hover:bg-red-50">
                              移除
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function formatMaskedPhoneInline(phone) {
  if (!phone || typeof phone !== 'string') return '';
  const hasPlus = phone.trim().startsWith('+');
  const digits = phone.trim().replace(/[\s\-()+]+/g, '');
  if (!/^\d{7,15}$/.test(digits)) return '';
  const cn = /^86(1[3-9]\d{9})$/.exec(digits);
  if (cn) return `${cn[1].slice(0, 3)}****${cn[1].slice(-4)}`;
  if (!hasPlus && /^1[3-9]\d{9}$/.test(digits)) return `${digits.slice(0, 3)}****${digits.slice(-4)}`;
  if (digits.length >= 11) return `+${digits.slice(0, 4)}****${digits.slice(-4)}`;
  return `${digits.slice(0, 3)}****${digits.slice(-4)}`;
}

export function SecurityPage({ session, onNavigate }) {
  const [apps, setApps] = useState([]);
  async function load() {
    const res = await apiRequest('/api/me/authorized-apps');
    setApps(res.data.authorizedApps ?? []);
  }
  useEffect(() => { load().catch(() => {}); }, []);
  async function revoke(appId) {
    await apiRequest(`/api/me/authorized-apps/${appId}`, { method: 'DELETE', csrf: session.csrf });
    await load();
  }
  const boundEmail = session?.user?.email || '';
  const boundPhone = formatMaskedPhoneInline(session?.user?.phone || '');
  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold text-[#142B35]">授权安全中心</h1>

      <section aria-label="登录方式与联系信息" className="rounded-2xl border border-[#DEE8EC] bg-white p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-[#142B35]">邮箱与手机号绑定</h2>
            <p className="mt-0.5 text-xs text-[#142B35]/65">绑定后可使用邮箱或手机号登录同一账号，并用于安全验证与找回密码。</p>
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex items-center justify-between gap-3 rounded-xl border border-[#DEE8EC] bg-[#F3F8FA]/60 px-4 py-3 text-sm">
            <div className="min-w-0">
              <div className="inline-flex items-center gap-1.5 text-xs text-[#142B35]/60">
                <Mail className="h-3.5 w-3.5 text-[#087F8C]" />
                邮箱
              </div>
              <div className="mt-0.5 truncate font-medium text-[#142B35]">{boundEmail || '未绑定'}</div>
            </div>
            {onNavigate ? (
              <NavLink
                href="/console/profile?bind=email"
                onNavigate={onNavigate}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#DEE8EC] bg-white px-3 py-1.5 text-xs font-medium text-[#087F8C] hover:border-[#087F8C]"
              >
                <Link2 className="h-3.5 w-3.5" />
                {boundEmail ? '更换邮箱' : '绑定邮箱'}
              </NavLink>
            ) : (
              <a
                href="/console/profile?bind=email"
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#DEE8EC] bg-white px-3 py-1.5 text-xs font-medium text-[#087F8C] hover:border-[#087F8C]"
              >
                <Link2 className="h-3.5 w-3.5" />
                {boundEmail ? '更换邮箱' : '绑定邮箱'}
              </a>
            )}
          </div>
          <div className="flex items-center justify-between gap-3 rounded-xl border border-[#DEE8EC] bg-[#F3F8FA]/60 px-4 py-3 text-sm">
            <div className="min-w-0">
              <div className="inline-flex items-center gap-1.5 text-xs text-[#142B35]/60">
                <Smartphone className="h-3.5 w-3.5 text-[#087F8C]" />
                手机号
              </div>
              <div className="mt-0.5 truncate font-medium text-[#142B35]">{boundPhone || '未绑定'}</div>
            </div>
            {onNavigate ? (
              <NavLink
                href="/console/profile?bind=phone"
                onNavigate={onNavigate}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#DEE8EC] bg-white px-3 py-1.5 text-xs font-medium text-[#087F8C] hover:border-[#087F8C]"
              >
                <Link2 className="h-3.5 w-3.5" />
                {boundPhone ? '更换手机号' : '绑定手机号'}
              </NavLink>
            ) : (
              <a
                href="/console/profile?bind=phone"
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#DEE8EC] bg-white px-3 py-1.5 text-xs font-medium text-[#087F8C] hover:border-[#087F8C]"
              >
                <Link2 className="h-3.5 w-3.5" />
                {boundPhone ? '更换手机号' : '绑定手机号'}
              </a>
            )}
          </div>
        </div>
      </section>

      <div className="space-y-3">
        <h2 className="text-sm font-bold text-[#142B35]">我授权过的应用</h2>
        {apps.map((a) => (
          <div key={a.appId} className="rounded-2xl border border-[#DEE8EC] bg-white p-5 flex items-center justify-between gap-4">
            <div>
              <div className="font-bold text-[#142B35]">{a.name}</div>
              <div className="text-xs text-[#142B35]/65">最近授权：{formatDateTime(a.lastAuthorizedAt)}</div>
            </div>
            <button type="button" onClick={() => revoke(a.appId)} className="rounded-xl border border-red-200 px-3.5 py-2 text-xs font-medium text-red-700 hover:bg-red-50">
              撤销授权
            </button>
          </div>
        ))}
        {apps.length === 0 && (
          <div className="rounded-2xl border border-[#DEE8EC] bg-white p-6 text-sm text-[#142B35]/65">当前暂无外部已授权应用记录。</div>
        )}
      </div>
    </div>
  );
}
