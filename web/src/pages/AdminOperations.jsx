import React, { useEffect, useRef, useState } from 'react';
import { apiRequest, formatDateTime, formatMoney } from '../lib/api.js';
import { appAdminPath } from '../lib/admin-navigation.js';
import { AdminRuntimeControls } from './AdminRuntimeControls.jsx';
import nginxAccessTemplate from '../../../integrations/admin-portals/common.conf?raw';
import './AdminOperations.css';

const overviewUrl = '/api/admin/overview';
const balanceUrl = '/api/admin/billing/reconciliation';
const affiliateSummaryUrl = '/api/admin/affiliates/summary';
const healthUrl = '/api/admin/integrations/health';
const integrationsUrl = '/api/admin/integrations/status';
const reconciliationPath = '/admin/reconciliation';
const subsystemsPath = '/admin/integrations/subsystems';
const paymentsPath = '/admin/integrations/payments';
const unavailable = '数据不可用';
const channelNames = { wechat: '微信支付 v3', alipay: '支付宝', stripe: 'Stripe' };

const monitoringUrl = '/api/admin/integrations/monitoring';
const readContracts = {
  [monitoringUrl]: data => Array.isArray(data.applications) && Array.isArray(data.instances) && Number.isInteger(data.pending),
  [overviewUrl]: data => Number.isInteger(data.appsCount) && Number.isInteger(data.reconcilingHoldsCount)
    && Number.isInteger(data.enabledAppsCount) && Number.isInteger(data.activeCommerceVersionsCount)
    && Number.isInteger(data.pendingLagoCount) && Number.isInteger(data.failedLagoSyncsCount),
  [healthUrl]: data => data.logto?.state && data.router?.state && data.lago?.state,
  [balanceUrl]: data => typeof data.ok === 'boolean' && Array.isArray(data.cashMismatches) && Array.isArray(data.batchMismatches),
  [affiliateSummaryUrl]: data => Number.isInteger(data.pendingWithdrawalCount) && typeof data.pendingWithdrawalMinor === 'string',
  [integrationsUrl]: data => data.logto && data.router && data.lago && Array.isArray(data.payments)
    && data.payments.length > 0 && data.payments.every(channel => Object.hasOwn(channelNames, channel.provider)),
  '/api/admin/reconciling-holds': data => Array.isArray(data.holds),
  '/api/admin/platform-differences': data => Array.isArray(data.differences),
  '/api/admin/lago/queue': data => Array.isArray(data.orders),
  '/api/admin/settings?view=operations': data => Array.isArray(data.settings),
};

export function useRead(url, validate = readContracts[url]) {
  const [result, setResult] = useState({ url, loading: true });
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let current = true;
    apiRequest(url).then(({ data }) => {
      if (current) setResult(data && validate(data) ? { url, data } : { url, error: true });
    }).catch(err => {
      if (current) setResult({ url, error: true, code: err.code });
    });
    return () => { current = false; };
  }, [url, revision, validate]);
  return { ...(result.url === url ? result : { loading: true }), reload() { setResult({ url, loading: true }); setRevision(n => n + 1); } };
}

function useAction(session) {
  const [state, setState] = useState({});
  const lock = useRef(false);
  async function run(request, describe, refresh, method = 'POST', body = {}) {
    if (lock.current) return;
    lock.current = true;
    setState({ busy: true });
    try {
      const { data } = await apiRequest(request, { method, body, csrf: session.csrf });
      if (!data || Object.hasOwn(data, 'raw')) throw new Error('invalid_response');
      setState({ message: describe(data) });
      refresh?.();
    } catch (err) {
      const reasons = {
        forbidden_setting_key: '参数键包含密钥名称或格式无效',
        use_payment_channel_policy: '请在支付渠道配置页调整收款开关',
        issuer_unavailable: '未提供 OIDC 签发方',
        discovery_unavailable: 'OIDC 发现端点不可达',
        invalid_discovery_metadata: 'OIDC 元数据或签发方不匹配',
        operator_required: '需要平台管理员权限',
        use_gateway_runtime_control: '请使用网关展示域名专用设置',
        use_lago_runtime_control: '请使用 Lago 专用开关调整异步出账',
        invalid_proxy_display_domain: '请输入有效的服务域名',
        route_not_recorded: '此差异没有已记录的路由，无法标记上限核查',
      };
      setState({ error: reasons[err.code] ?? '请求未完成，请刷新状态后重试。' });
    } finally {
      lock.current = false;
    }
  }
  return { ...state, run };
}

export function PlatformPage({ session, onNavigate, view: View, ...rest }) {
  if (!session?.isPlatformOperator) return <p className="admin-empty">此页面需要平台管理员权限。</p>;
  return <View key={JSON.stringify([session.user?.id, session.region, session.currency])} session={session} onNavigate={onNavigate} {...rest} />;
}

export function AdminOverviewPage({ session, onNavigate }) {
  return <PlatformPage session={session} onNavigate={onNavigate} view={Overview} />;
}
export function AdminReconciliationPage({ session, onNavigate }) {
  return <PlatformPage session={session} onNavigate={onNavigate} view={Reconciliation} />;
}
export function AdminSubsystemsPage({ session, onNavigate }) {
  return <PlatformPage session={session} onNavigate={onNavigate} view={Subsystems} />;
}
export function AdminPaymentsPage({ session, onNavigate }) {
  return <PlatformPage session={session} onNavigate={onNavigate} view={Payments} />;
}

export function Link({ href, onNavigate, children, className = 'admin-action' }) {
  return <a href={href} className={className} onClick={e => {
    if (onNavigate && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
      e.preventDefault();
      onNavigate(href);
    }
  }}>{children}</a>;
}

export function Header({ title, description, children }) {
  return <header className="ops-header"><div><h1 className="admin-title">{title}</h1><p>{description}</p></div>
    {children && <div className="ops-actions">{children}</div>}
  </header>;
}

export function Panel({ title, note, action, children, id }) {
  return <section className="ops-panel" id={id}><header className="ops-panel-head">
    <div><h2>{title}</h2>{note && <p>{note}</p>}</div>{action}
  </header>{children}</section>;
}

function Metric({ label, value, detail, tone }) {
  return <div className="ops-metric"><span>{label}</span><strong data-tone={tone}>{value}</strong><small>{detail}</small></div>;
}

function waiting(resource) {
  return resource.loading ? '读取中…' : unavailable;
}

function balanceResult(resource) {
  const result = resource.data;
  if (typeof result?.ok !== 'boolean') return { value: waiting(resource), detail: '订单与现金流水、钱包与积分余额' };
  return {
    value: result.ok ? '守恒一致' : '异常待核', tone: result.ok ? 'good' : 'warn',
    detail: result.ok ? `已核对 ${result.walletCount} 个钱包 · ${formatDateTime(result.checkedAt)}`
      : `订单 ${result.orderMismatches?.length ?? 0} · 现金 ${result.cashMismatches.length} · 积分 ${result.batchMismatches.length} · 分佣 ${result.affiliateMismatches?.length ?? 0}`,
  };
}

function credits(units) {
  if (typeof units !== 'string' || !/^-?\d+$/.test(units)) return unavailable;
  const digits = units.replace(/^-/, '').padStart(7, '0');
  const fraction = digits.slice(-6).replace(/0+$/, '');
  return `${units.startsWith('-') ? '-' : ''}${BigInt(digits.slice(0, -6)).toLocaleString('zh-CN')}${fraction ? '.' + fraction : ''} 积分`;
}

function numberMetric(resource, key, suffix) {
  return resource.data?.[key] == null ? waiting(resource) : resource.data[key] + suffix;
}

export function ReadState({ resource, title, empty = false, children }) {
  if (resource.loading) return <p role="status" className="ops-state">正在读取{title}…</p>;
  if (!resource.data || resource.error) return <div className="ops-state" role="alert">{title}数据不可用
    <button type="button" className="ops-link" onClick={resource.reload}>重新读取</button></div>;
  if (empty) return <p className="ops-state">暂无{title}。</p>;
  return children;
}

function Feedback({ state }) {
  if (state.error) return <p role="alert" className="ops-feedback warn">{state.error}</p>;
  return state.message ? <p role="status" className="ops-feedback">{state.message}</p> : null;
}

const probeLabels = {
  reachable: '可达', unconfigured: '未配置端点', failed: '探活失败',
  unsupported: '端点未提供', invalid_configuration: '端点配置无效', invalid_response: '响应未通过校验',
};

function probeLabel(probe) {
  return probeLabels[probe?.state] ?? unavailable;
}

function Overview({ session, onNavigate }) {
  const overview = useRead(overviewUrl);
  const balance = useRead(balanceUrl);
  const affiliate = useRead(affiliateSummaryUrl);
  const status = useRead(integrationsUrl);
  const stats = overview.data;
  const health = useRead(healthUrl);
  const channels = status.data?.payments;
  const paymentCount = channels?.every(p => p.available)
    ? channels.filter(p => p.checkoutConfigured && p.callbackConfigured).length : null;
  const shortcuts = [
    ['/admin/apps', '接入应用管理', '回调与运营授权'],
    ['/admin/pricing', '模型路由与售价', 'LLMRouter 模型与 APIRouter API 定价'],
    ['/admin/suppliers', '供货商额度与充值', 'LLM 模型与 API/MCP 供货商水位'],
    ['/admin/affiliates', '分销与提现', '合伙人管理与人工打款审核'],
    [subsystemsPath, '子系统对接', 'Logto、LLMRouter、APIRouter 与 Lago'],
    [paymentsPath, '支付渠道配置', session.region === 'us' ? 'Stripe 收款配置' : '微信支付与支付宝'],
  ];
  const tasks = [
    [stats?.suppliersAlertCount, '上游供货商额度待充值预警', '/admin/suppliers'],
    [affiliate.data?.pendingWithdrawalCount, '分销合伙人提现待打款', '/admin/affiliates'],
    [stats?.reconcilingHoldsCount, '预扣等待网关证据', reconciliationPath],
    [stats?.failedLagoSyncsCount, 'Lago 出账失败', reconciliationPath],
    [balance.data && balance.data.cashMismatches.length + balance.data.batchMismatches.length + (balance.data.orderMismatches?.length ?? 0) + (balance.data.affiliateMismatches?.length ?? 0), '账本差异待核对', reconciliationPath],
  ];
  return <div className="admin-page ops-page">
    <Header title="运营总览" description={`当前部署区 ${session.region} / ${session.currency} · 应用接入、账务巡检与服务状态`}>
      <Link href="/admin/apps" onNavigate={onNavigate}>接入应用管理</Link>
      <Link href="/admin/commerce" onNavigate={onNavigate} className="admin-action primary">配置商品与发版</Link>
    </Header>
    <div className="ops-metrics">
      <Metric label="已接入应用" value={numberMetric(overview, 'appsCount', ' 个')}
        detail={stats && `${stats.enabledAppsCount} 个已启用 · ${stats.activeCommerceVersionsCount} 个生效商品版本`} />
      <Metric label="现金与积分守恒" {...balanceResult(balance)} />
      <Metric label="TTL 巡检挂起" value={numberMetric(overview, 'reconcilingHoldsCount', ' 笔')}
        tone={stats?.reconcilingHoldsCount > 0 ? 'warn' : undefined} detail={stats && `累计超额 ${credits(stats.overageUnits)}`} />
      <Metric label="子系统与本区支付" value={channels ? `${channels.filter(c => c.enabled !== false).length} / ${channels.length} 渠道启用` : waiting(status)}
        detail={<>{paymentCount === null ? '收款配置不可用' : paymentCount + ' 个渠道配置齐备'}{status.data && ` · Lago 出账${status.data.lago.enabled ? '已启用' : '已停用'}`}<br />
          {health.data ? `OIDC ${probeLabel(health.data.logto)} · LLMRouter ${probeLabel(health.data.router)}${health.data.apirouter ? ` · APIRouter ${probeLabel(health.data.apirouter)}` : ''} · Lago ${probeLabel(health.data.lago)}` : `只读探活：${waiting(health)}`}</>} />
    </div>
    <div className="ops-grid overview">
      <Panel title="待处理运维事项" action={<Link href={reconciliationPath} onNavigate={onNavigate} className="ops-link">进入账务核对与巡检 →</Link>}>
        {tasks.filter(([count]) => count > 0).map(([count, label, targetHref]) => <div className="ops-row" key={label}>
          <strong>{label}</strong>
          <Link href={targetHref || reconciliationPath} onNavigate={onNavigate} className="ops-badge warn">{count} 条 →</Link>
        </div>)}
        {!stats && <ReadState resource={overview} title="预扣与出账" />}
        {!balance.data && <ReadState resource={balance} title="守恒复核" />}
        {tasks.every(([count]) => count === 0) && <p className="ops-state">暂无挂起预扣、失败出账或账本差异。</p>}
        {stats?.latestCommerceVersion && <div className="ops-row"><div><strong>最新生效商品版本</strong>
          <p>{stats.latestCommerceVersion.appName} · <code>{stats.latestCommerceVersion.code}</code> · {formatDateTime(stats.latestCommerceVersion.effectiveAt)}</p></div>
          <Link href={appAdminPath('products', stats.latestCommerceVersion.appId, stats.latestCommerceVersion.kind)} onNavigate={onNavigate}
            className="ops-link">查看商品版本 →</Link></div>}
      </Panel>
      <Panel title="常用后台入口"><div className="ops-shortcuts">{shortcuts.map(([href, label, hint]) =>
        <Link href={href} onNavigate={onNavigate} key={href} className="ops-shortcut"><strong>{label}</strong><small>{hint}</small></Link>)}</div></Panel>
    </div>
  </div>;
}

function hasEvidence(data) {
  return data.record?.id && data.record.allocation && data.usage && typeof data.usageRecorded === 'boolean';
}

const usageFields = {
  nativeRequestId: '原生请求号', dispatchRef: '派发引用', dispatchAt: '派发时间', completedAt: '完成时间',
  qty: '计量数量', unit: '计量单位', generatedImages: '生成图片数', promptTokens: '输入 tokens',
  completionTokens: '输出 tokens', cacheHitTokens: '缓存命中 tokens', cacheMissTokens: '缓存未命中 tokens',
  meterVersion: '回传计量版本', routerRateVersion: '回传费率版本',
};

function StoredEvidence({ holdId }) {
  const resource = useRead('/api/admin/holds/' + encodeURIComponent(holdId) + '/evidence', hasEvidence);
  const { record, usage, usageRecorded } = resource.data ?? {};
  if (resource.code === 'hold_evidence_not_found') return <p className="ops-state">本账区没有此预扣的本地记录。</p>;
  return <ReadState resource={resource} title="UniHub 留存证据">
    {record && <div className="ops-inset">
      <strong>UniHub 请求与派发记录 · <code>credit_holds</code></strong>
      <Fields entries={[
        ['请求号', record.requestId], ['预扣状态 / 创建时间', record.status + ' · ' + formatDateTime(record.createdAt)],
        ['路由 / 模型', [record.routeId, record.modelId].filter(Boolean).join(' / ') || '无记录'],
        ['网关 / 计量 / 费率版本', [record.gatewayVersion, record.meterVersion, record.routerRateVersion].map(v => v || '无记录').join(' / ')],
        ['提交尝试 / 执行方', record.commitAttempt + ' 次 · ' + (record.committedBy || '无记录')],
        ['提交时间', record.committedAt ? formatDateTime(record.committedAt) : '无记录'],
        ['上游引用', record.upstreamRef || '无记录'], ['预扣关闭时间', record.settledAt ? formatDateTime(record.settledAt) : '无记录'],
        ['已授权 / 结算 / 释放', [record.authorizedUnits, record.settledUnits, record.releasedUnits].map(credits).join(' / ')],
      ]} />
      <strong>最近写入的计价金额 · <code>base_amount_json / official_amount_json</code></strong>
      <p>预扣和结算都会写入计价字段。实际用量以网关回传记录为准。</p>
      <Fields entries={[['基础金额', record.baseAmount], ['官方金额', record.officialAmount]].map(([label, v]) =>
        [label, v ? v.amount + ' ' + v.currency : '无金额记录'])} />
      <strong>网关回传用量 · <code>credit_holds.actual_usage_json</code></strong>
      {Object.keys(usage).length ? <Fields entries={Object.entries(usage).map(([key, value]) => [usageFields[key], value])} />
        : <p>{usageRecorded ? '本地已有回传，未包含可展示的计量字段。' : '尚无网关实际用量回传记录。'}</p>}
      <strong>积分批次分摊 · <code>credit_hold_batches</code></strong>
      <p>{record.allocation.count ? `${record.allocation.count} 个批次 · 预扣 ${credits(record.allocation.held)} · 结算 ${credits(record.allocation.settled)} · 释放 ${credits(record.allocation.released)}` : '无批次分摊记录。'}</p>
    </div>}
  </ReadState>;
}

function EvidenceLookup({ holdId }) {
  const [open, setOpen] = useState(false);
  return <div className="ops-evidence"><button type="button" className="admin-action" aria-expanded={open}
    onClick={() => setOpen(!open)}>{open ? '收起证据' : '查网关证据'}</button>
    {open && <><p>来源为 UniHub 本地留存。LLMRouter 远程日志尚未对接。</p><StoredEvidence holdId={holdId} /></>}
  </div>;
}

function Reconciliation({ session }) {
  const overview = useRead(overviewUrl);
  const balance = useRead(balanceUrl);
  const holds = useRead('/api/admin/reconciling-holds');
  const [markedOnly, setMarkedOnly] = useState(false);
  const differencesPath = '/api/admin/platform-differences';
  const differences = useRead(differencesPath + (markedOnly ? '?review=marked' : ''), readContracts[differencesPath]);
  const lago = useRead('/api/admin/lago/queue');
  const action = useAction(session);
  const refresh = () => [overview, balance, holds, differences, lago].forEach(r => r.reload());
  const stats = overview.data;
  const reasons = { overage: '超出授权上限', reconcile_timeout: '证据超时', late_evidence: '迟到证据', failed_attempt: '调用失败' };
  return <div className="admin-page ops-page">
    <Header title="账务核对与巡检" description={`${session.region} / ${session.currency} · 现金与积分守恒、超期预扣及 Lago 异步出账`}>
      <button type="button" className="admin-action" disabled={balance.loading} onClick={refresh}>立即执行守恒复核</button>
    </Header>
    <div className="ops-metrics">
      <Metric label="现金与积分守恒" {...balanceResult(balance)} />
      <Metric label="TTL 巡检挂起" value={numberMetric(overview, 'reconcilingHoldsCount', ' 笔待证')} detail="仅计入 reconciling 状态" />
      <Metric label="平台超额成本差异" value={stats ? credits(stats.overageUnits) : waiting(overview)} detail="累计超额按积分账本计量" />
      <Metric label="Lago OSS 同步状态" value={numberMetric(overview, 'syncedLagoCount', ' 笔已同步')}
        detail={stats && `${stats.pendingLagoCount} 笔待推 · ${stats.failedLagoSyncsCount} 笔失败`} />
    </div>
    {balance.data?.ok === false && <Panel title="守恒异常明细">
      {balance.data.orderMismatches?.map((row, index) => <div key={`order-${row.orderId}-${index}`} className="ops-row">
        <div><strong>{row.entryType === 'purchase' ? '商品订单' : row.entryType === 'recharge' ? '充值单' : '人工入账'}</strong> <code>{row.orderId}</code>
          <p>付款账户 <code>{row.accountId}</code></p></div>
        <span>{row.expectedMinor == null ? '未匹配到订单' : '应记 ' + formatMoney(row.expectedMinor, row.currency)}
          {' · '}实际 {formatMoney(row.ledgerMinor, row.currency)}（{row.ledgerCount} 笔流水）</span></div>)}
      {balance.data.affiliateMismatches?.map(row => <div key={row.partnerId} className="ops-row"><code>{row.partnerId}</code>
        <span>分佣净额 {formatMoney(row.netPartnerEquityMinor, session.currency)} · 流水净额 {formatMoney(row.ledgerNetMinor, session.currency)}
          {' · '}待结算 {formatMoney(row.pendingMinor, session.currency)} · 佣金合计 {formatMoney(row.commissionPendingSum, session.currency)}</span></div>)}
      {balance.data.cashMismatches.map(row => <div key={row.accountId} className="ops-row"><code>{row.accountId}</code>
        <span>钱包净额 {formatMoney(row.netWalletMinor, row.currency)} · 流水净额 {formatMoney(row.ledgerNetMinor, row.currency)}</span></div>)}
      {balance.data.batchMismatches.map(row => <div key={row.batchId} className="ops-row"><code>{row.batchId}</code>
        <span>积分批次异常 · 授予 {credits(row.grantedUnits)} · 可用 {credits(row.availableUnits)}</span></div>)}
    </Panel>}
    <Feedback state={action} />
    <Panel title="TTL 巡检挂起队列与平台超额差异台账" note="保留已授权预扣上限，超额单列平台差异。"
      action={<button type="button" className="admin-action" disabled={action.busy} onClick={() => action.run('/api/internal/billing/holds/reconcile',
        r => `巡检完成，释放 ${r.autoReleased.length} 笔、挂起 ${r.extendedToReconciling.length} 笔、证据结算 ${r.settledFromEvidence.length} 笔、超时差异 ${r.timedOutDifferences.length} 笔。`, refresh)}>巡检超期预扣</button>}>
      <h3 className="ops-subhead">挂起预扣 · 按证据截止时间显示前 100 笔</h3>
      <ReadState resource={holds} title="挂起预扣" empty={holds.data?.holds.length === 0}>
        {holds.data?.holds.map(h => <div className="ops-row" key={h.id}><div><strong>{h.appName} · {h.routeId || '未记录路由'}</strong>
          <p>预扣 <code>{h.id}</code> · 请求 <code>{h.requestId}</code></p><p>已授权 {credits(h.authorizedUnits)} · 证据截止 {formatDateTime(h.reconcileDeadline)}</p>
        </div><span className="ops-badge warn">reconciling · 待证</span><EvidenceLookup holdId={h.id} /></div>)}
      </ReadState>
      <div className="ops-subhead ops-row"><h3>平台差异 · 最近 200 笔</h3>
        <label><input type="checkbox" checked={markedOnly} onChange={e => setMarkedOnly(e.target.checked)} /> 仅看已标记核查</label></div>
      <ReadState resource={differences} title={markedOnly ? '已标记的路由差异' : '平台差异'} empty={differences.data?.differences.length === 0}>
        {differences.data?.differences.map(d => <div className="ops-row" key={d.id}><div><strong>{reasons[d.reason] || d.reason} · {credits(d.diffUnits)}</strong>
          <p>预扣 <code>{d.holdId}</code> · {formatDateTime(d.createdAt)}</p>
          <p>预期 {credits(d.expectedUnits)} · 结算 {credits(d.settledUnits)} · 路由 <code>{d.routeId || '无记录'}</code></p>
          {d.review && <p>已标记上限核查 · {d.review.name || d.review.userId} · {formatDateTime(d.review.markedAt)}</p>}</div>
          {!d.review && <button type="button" className="admin-action" disabled={action.busy || !d.routeId}
            onClick={() => action.run(differencesPath + '/' + d.id + '/route-limit-review',
              r => `路由 ${r.review.routeId} 已标记核查。`, differences.reload)}>标记路由上限核查</button>}
          <EvidenceLookup holdId={d.holdId} /></div>)}
      </ReadState>
    </Panel>
    <Panel title="Lago OSS 异步出账同步队列" note="优先显示失败和待推订单，最多 100 笔。">
      <ReadState resource={lago} title="出账同步记录" empty={lago.data?.orders.length === 0}>
        {lago.data?.orders.map(o => <div className="ops-row" key={o.id}><div><strong>{o.orderNo}</strong>
          <span className={'ops-badge ' + (o.status === 'failed' ? 'warn' : '')}>{{ pending: '待推送', synced: '已同步', failed: '同步失败' }[o.status]}</span>
          <p>{o.appName} · {o.cardName || o.tierId} × {o.quantity} · {formatMoney(o.paidMinor, o.currency)}</p>
          <details><summary>核对账单快照</summary><p>UniHub 订单实付 {formatMoney(o.paidMinor, o.currency)} · 发票号 {o.invoiceId || '尚无回执'}</p>
            <p>Lago 回执金额 {['CNY', 'USD'].includes(o.invoiceCurrency) && /^\d+$/.test(o.invoiceMinor) ? formatMoney(o.invoiceMinor, o.invoiceCurrency) : unavailable}
              {o.lastAttemptAt && ` · 最近推送 ${formatDateTime(o.lastAttemptAt)}`}</p></details></div>
          {o.status === 'failed' && <button type="button" className="admin-action" disabled={action.busy} onClick={() =>
            action.run('/api/admin/lago/retry/' + encodeURIComponent(o.id), r => r.status === 'synced'
              ? `${o.orderNo} 已同步，发票号 ${r.lagoInvoiceId}。` : `${o.orderNo} 本次未推送，请检查 Lago 启用状态及端点。`, refresh)}>重试开票</button>}
        </div>)}
      </ReadState>
    </Panel>
    <Panel title="运维调度"><div className="ops-actions ops-pad">
      <button type="button" className="admin-action" disabled={action.busy} onClick={() => action.run('/api/internal/billing/outbox/process',
        r => `Outbox 处理 ${r.processed} 条，失败 ${r.failed.length} 条。`, refresh)}>执行 Outbox 队列</button>
      <button type="button" className="admin-action" disabled={action.busy} onClick={() => action.run('/api/internal/billing/renewals/process',
        r => `续费 ${r.renewed.length} 笔，按月发放 ${r.monthlyGrants.length} 笔，涨价暂停 ${r.haltedPriceIncrease.length} 笔，已到期 ${r.expiredGracefully.length} 笔。`, refresh)}>执行续费检查</button>
    </div></Panel>
  </div>;
}

function Fields({ entries }) {
  return <dl className="ops-fields">{entries.map(([label, value]) => <div key={label}>
    <dt>{label}</dt><dd>{value ?? unavailable}</dd></div>)}</dl>;
}

function mount(flag) {
  if (typeof flag !== 'boolean') return unavailable;
  return flag ? '已挂载' : '未挂载';
}

function Settings({ session }) {
  const settings = useRead('/api/admin/settings?view=operations');
  const action = useAction(session);
  const [key, setKey] = useState('');
  const [value, setValue] = useState('');
  return <Panel title="非密钥运行配置" note="参数保存至 UniHub 运行配置表。服务端点、环境变量及密钥挂载由部署配置管理。">
    <form className="ops-setting-form" onSubmit={e => {
      e.preventDefault();
      action.run('/api/admin/settings', () => '运行参数已保存。', () => {
        setValue(''); settings.reload();
      }, 'PUT', { key: key.trim(), value: value.trim() });
    }}>
      <label className="admin-field"><span>参数键</span><input value={key} onChange={e => setKey(e.target.value)} required maxLength={64} /></label>
      <label className="admin-field"><span>非密钥参数值</span><input value={value} onChange={e => setValue(e.target.value)} required /></label>
      <button type="submit" className="admin-action primary" disabled={action.busy || !value.trim()}>保存运行配置</button>
    </form>
    <Feedback state={action} />
    <ReadState resource={settings} title="已保存的运行参数" empty={settings.data?.settings.length === 0}>
      {settings.data?.settings.map(s => <div className="ops-row" key={s.key}><code>{s.key}</code><small>更新于 {formatDateTime(s.updatedAt)}</small></div>)}
    </ReadState>
  </Panel>;
}

function PortalLink({ href, children }) {
  return <a className="admin-action" href={href} target="_blank" rel="noopener noreferrer">{children} ↗</a>;
}

function Monitoring() {
  const resource = useRead(monitoringUrl);
  const { data } = resource;
  const [filter, setFilter] = useState('');
  const [limit, setLimit] = useState(30);
  const rows = data?.instances.filter(row => !filter || row.appId === filter) ?? [];
  return <ReadState resource={resource} title="终端状态">{data && <>
    <div className="ops-row"><div><strong>应用上报</strong>
      <small>最近 15 分钟内有上报计为活跃。状态保留 90 天，异常取最后一次上报值。</small></div>
      <button className="admin-action" type="button" onClick={resource.reload}>刷新</button></div>
    <div className="ops-actions ops-pad">
      <select aria-label="按应用筛选终端" value={filter} onChange={e => { setFilter(e.target.value); setLimit(30); }}>
        <option value="">全部应用</option>
        {data.applications.map(a => <option key={a.id} value={a.id}>{a.name} · {a.recent}/{a.total} 活跃 · {a.faults} 异常</option>)}
      </select>
      <span>待发送至 PostHog {data.pending} 条</span>
      {filter && <a href={`/admin/apps/${filter}/analytics`} className="admin-action primary">数据分析</a>}
      {filter && <a href={`/admin/apps/${filter}/monitoring`} className="admin-action">配置与接入代码</a>}
    </div>
    {rows.length === 0 && <p className="ops-state">暂无终端上报。接入应用需主动发送版本和运行状态。</p>}
    {rows.slice(0, limit).map(row => <div key={row.appId + row.instance} className="ops-row">
      <div><strong>{row.name} · {row.platform} · {row.version}</strong>
        <small>{row.instance} · {row.source === 'backend' ? '服务端' : '客户端'} · 最近上报 {formatDateTime(row.lastSeen)}</small></div>
      <span className={row.fault ? 'ops-badge warn' : 'ops-badge'}>{row.fault || '未报异常'}</span>
    </div>)}
    {rows.length > limit && <button type="button" className="ops-link" onClick={() => setLimit(limit + 30)}>显示更多终端</button>}
    {data.instances.length === 5000 && <p className="ops-state">仅列出最近上报的 5,000 个终端。</p>}
  </>}</ReadState>;
}

function Subsystems({ session, onNavigate }) {
  const status = useRead(integrationsUrl);
  const probe = useAction(session);
  const health = useRead(healthUrl);
  const data = status.data;
  return <div className="admin-page ops-page">
    <Header title="子系统对接" description="使用 UniHub 平台管理员账号管理用户、LLMRouter 模型路由、APIRouter 接口路由与组织账单。">
      <a className="admin-action" href="#open-source-notice">开源合规声明与 NOTICE</a>
    </Header>
    <Panel title="部署区运行基线" note="启动配置只读">
      <Fields entries={[
        ['部署区 / 币种', `${session.region} / ${session.currency}`], ['UniHub 门户地址', data?.origin],
        ['平台运营主体', data?.operatorCount == null ? null : `${data.operatorCount} 人`], ['账期时区', '部署配置未提供'],
      ]} />
      <details className="ops-inset"><summary>Nginx 品牌反代模板</summary>
        <p>仓库中的后台鉴权与 OIDC 回调片段 · integrations/admin-portals/common.conf</p><pre>{nginxAccessTemplate}</pre>
      </details>
    </Panel>
    {(status.loading || status.error) && <ReadState resource={status} title="子系统配置" />}
    <Panel title="子系统只读探活" note="检查当前部署的服务端点，记录本次 HTTP 响应。"
      action={<button type="button" className="admin-action" disabled={health.loading} onClick={health.reload}>重新探活</button>}>
      <ReadState resource={health} title="只读探活">{health.data && <Fields entries={[
        ['Logto · OIDC 发现', health.data.logto], ['LLMRouter 原生网关 · /api/status', health.data.router],
        ...(health.data.apirouter ? [['APIRouter 三方接口网关 · /api/status', health.data.apirouter]] : []),
        ['Lago · /health', health.data.lago],
      ].map(([label, result]) => [label, [probeLabel(result), result.httpStatus && 'HTTP ' + result.httpStatus, result.version,
        result.checkedAt && formatDateTime(result.checkedAt)].filter(Boolean).join(' · ')])} />}</ReadState>
    </Panel>
    <div className="ops-grid">
      <Panel title="Logto OSS" note="身份认证与 OIDC 发现" action={<Link href="/admin/users" onNavigate={onNavigate}>统一用户目录</Link>}>
        <Fields entries={[
          ['LOGTO_ISSUER', data?.logto.issuer], ['LOGTO_CLIENT_ID', data?.logto.clientId],
          ['客户端密钥', mount(data?.logto.secretMounted)], ['登录回调', data?.origin && new URL('/auth/callback', data.origin).href],
        ]} />
        <div className="ops-actions ops-pad"><button type="button" className="admin-action" disabled={!data?.logto.issuer || probe.busy}
          onClick={() => probe.run('/api/admin/integrations/logto/discovery', r => `OIDC 发现成功，签发方匹配 · ${formatDateTime(r.checkedAt)}`)}>
          {probe.busy ? '正在探测…' : '测试 OIDC 发现'}</button></div>
        <Feedback state={probe} />
      </Panel>
      <Panel title="LLMRouter" note="模型网关与计量版本" action={<div className="ops-actions"><Link href="/admin/suppliers" onNavigate={onNavigate}>查看供货商额度</Link><Link href="/admin/pricing?gateway=llmrouter" onNavigate={onNavigate}>管理模型路由与售价</Link></div>}>
        <Fields entries={[
          ['内网管理端点', data?.router.adminEndpoint], ['兼容 gateway_version', data?.router.versions?.join('、') || null],
          ['管理凭据 / 计费凭据', `${mount(data?.router.tokenMounted)} / ${mount(data?.router.billingTokenMounted)}`],
          ['换算来源币种', data?.router.fxCurrencies?.join('、') || (data?.router.fxCurrencies ? '仅本币' : null)],
          ['默认预扣 / 证据时限', '300 秒 / 3,600 秒（可按请求指定）'], ['计量目录', '可在路由与售价页的 LLMRouter 分区按模型品牌管理'],
        ]} />
      </Panel>
    </div>
    {data?.apirouter && <Panel title="APIRouter" note="三方 API 接口网关与动态倍率计量" action={<div className="ops-actions"><Link href="/admin/suppliers" onNavigate={onNavigate}>查看供货商额度</Link><Link href="/admin/pricing?gateway=apirouter" onNavigate={onNavigate}>管理 API 路由与售价</Link></div>}>
      <Fields entries={[
        ['内网管理端点', data.apirouter.adminEndpoint],
        ['状态探测端点', data.apirouter.statusEndpoint],
        ['管理凭据', mount(data.apirouter.tokenMounted)],
        ['计量目录', '可在路由与售价页的 APIRouter 分区按 API 品牌管理'],
      ]} />
    </Panel>}
    {data?.postHog && <Panel title="PostHog" note={data.monitoring ? '采集网站、应用和设备事件。选择应用，在 UniHub 查看分析结果。' : '事件采集与分析服务'}
      action={data.monitoring ? <Link href="/admin/apps" onNavigate={onNavigate} className="admin-action primary">按应用查看数据</Link> : null}>
      {data.monitoring ? <Monitoring /> : <p>可从下方「原生后台」进入管理控制台。</p>}
    </Panel>}
    <Panel title="Lago OSS" note="企业账单异步出账" action={<Link href="/admin/integrations/subsystems/billing" onNavigate={onNavigate} className="admin-action primary">管理组织账单</Link>}>
      <Fields entries={[
        ['管理范围', '全部已接入的 Lago 组织'],
        ['出账 API Key', mount(data?.lago.keyMounted)],
      ]} />
      <details className="ops-inset"><summary>服务端出账连接</summary>
        <p>UniHub 服务器通过此地址向 Lago 推送账单。</p>
        <code>{data?.lago.apiEndpoint ?? unavailable}</code>
      </details>
    </Panel>
    <details className="ops-inset"><summary>原生后台</summary>
      <div className="ops-actions ops-pad"><PortalLink href="/auth">打开 Logto 原后台</PortalLink>
        {data?.postHog && <PortalLink href="/posthog">PostHog 高级管理</PortalLink>}
        <PortalLink href="/llmrouter">打开 LLMRouter 原后台</PortalLink>
        <PortalLink href="/apirouter">打开 APIRouter 原后台</PortalLink>
        <PortalLink href="/paylab/auth/unihub">打开 Lago 原后台</PortalLink></div>
    </details>
    <AdminRuntimeControls session={session} onSaved={status.reload} />
    <details className="ops-inset"><summary>其他非密钥运行参数</summary><Settings session={session} /></details>
    <Panel id="open-source-notice" title="开源合规声明与 NOTICE">
      <div className="ops-pad"><p>Logto OSS 使用 MPL-2.0，LLMRouter 与 Lago OSS 使用 AGPL-3.0。定制网关需保留 New API 的 NOTICE 与署名，并向网络用户提供匹配运行版本的对应源码。</p>
        <p>万流基础项目公开了源码、许可证与上游署名。UniHub 的桥接实现另有版本记录。</p>
        <div className="ops-actions"><PortalLink href="https://github.com/NeoMei/llmrouter">万流基础项目源码</PortalLink>
          <PortalLink href="https://llmrouter.quukk.com/api/status">公网万流版本</PortalLink>
          <PortalLink href="https://github.com/NeoMei/llmrouter/blob/main/LICENSE">LICENSE</PortalLink>
          <PortalLink href="https://github.com/NeoMei/llmrouter/blob/main/NOTICE">NOTICE</PortalLink>
          <PortalLink href="https://github.com/NeoMei/UniHub/tree/c974a0d92891d81f17110e04880eee74ae238107/integrations/wanliu">UniHub 桥接源码 · c974a0d</PortalLink></div>
        <p>{health.data?.router.version ? `本部署状态接口报告 ${health.data.router.version}。` : '本部署运行版本暂不可用。'}
          {health.data?.router.version && (/\+wanliu\.c974a0d$/.test(health.data.router.version)
            ? '版本串的桥接修订号与上述 UniHub 提交匹配。' : '版本串未匹配上述桥接提交。')}完整运行构建与基础项目提交的对应关系尚待核验。</p></div>
    </Panel>
  </div>;
}

function paymentFields(channel, origin) {
  const field = (value) => channel.available ? (value || '未提供') : unavailable;
  const ingress = origin && new URL('/api/webhooks/payments/' + channel.provider, origin).href;
  if (channel.provider === 'wechat') return [
    ['微信 AppID', field(channel.appId)], ['商户号（MchID）', field(channel.merchantId)],
    ['商户 API 证书序列号', field(channel.certificateSerial)], ['APIv3 密钥', mount(channel.apiV3KeyMounted)],
    ['商户私钥', mount(channel.privateKeyMounted)], ['平台公钥', mount(channel.platformKeyMounted)],
    ['Notify URL', field(channel.notifyUrl)],
  ];
  if (channel.provider === 'alipay') return [
    ['支付宝 AppID', field(channel.appId)], ['卖家 ID', field(channel.sellerId)], ['签名模式', 'RSA2 · 公钥验签'],
    ['应用私钥', mount(channel.privateKeyMounted)], ['支付宝公钥', mount(channel.callbackConfigured)],
    ['Notify URL', field(channel.notifyUrl)], ['Return URL', field(channel.returnUrl)],
  ];
  return [
    ['Publishable Key / Account ID', '收款模块未提供'], ['Secret Key', mount(channel.secretKeyMounted)],
    ['Webhook Signing Secret', mount(channel.callbackConfigured)], ['Webhook 接收地址', ingress],
    ['默认成功回跳', field(channel.successUrl)], ['默认取消回跳', field(channel.cancelUrl)],
  ];
}

function Channel({ channel, region, currency, origin, checkedAt, checked, onCheck, confirming, onConfirm, onToggle, busy }) {
  const name = channelNames[channel.provider];
  const enabled = channel.enabled !== false;
  const verb = enabled ? '停用' : '启用';
  const scene = { wechat: 'Native 扫码', alipay: channel.available ? (channel.sellerId ? '当面付扫码' : '电脑网站支付') : unavailable, stripe: 'Checkout' };
  return <Panel title={name} note={`收款场景 · ${scene[channel.provider]}`}
    action={<span className={'ops-badge ' + (enabled ? 'good' : '')}>{enabled ? '已启用' : '已停用'}</span>}>
    <Fields entries={paymentFields(channel, origin)} />
    <div className="ops-channel-status">
      <strong>默认下单配置</strong><span>{channel.available ? (channel.checkoutConfigured ? '齐备' : '不完整') : unavailable}</span>
      <strong>回调凭据</strong><span>{channel.available ? (channel.callbackConfigured ? '齐备' : '不完整') : unavailable}</span>
    </div>
    <div className="ops-actions ops-pad">
      <button type="button" className="admin-action" disabled={busy} onClick={onCheck}>配置自检</button>
      <button type="button" className="admin-action" disabled={busy} aria-expanded={confirming} onClick={() => onConfirm(!confirming)}>{verb}渠道</button>
    </div>
    {confirming && <div className="ops-confirm" role="group" aria-label={verb + name}>
      <strong>确认{verb} {region} / {currency} 的{name}？</strong>
      <p>{enabled ? '停用后将停止本区该渠道的新收款。' : '启用后可按当前收款配置创建新订单。'}</p>
      <div className="ops-actions"><button type="button" className="admin-action" disabled={busy} onClick={() => onConfirm(false)}>取消</button>
        <button type="button" className="admin-action primary" disabled={busy} onClick={() => onToggle(!enabled)}>{busy ? '正在保存…' : '确认' + verb}</button></div>
    </div>}
    {checked && <p className="ops-feedback" role="status">{channel.available
      ? `本次自检：下单配置${channel.checkoutConfigured ? '齐备' : '不完整'}，回调凭据${channel.callbackConfigured ? '齐备' : '不完整'}。`
      : '当前渠道配置数据不可用。'}</p>}
    {checkedAt && <p className="ops-footnote">配置读取时间 {formatDateTime(checkedAt)}</p>}
  </Panel>;
}

function Payments({ session }) {
  const status = useRead(integrationsUrl);
  const action = useAction(session);
  const [confirmProvider, setConfirmProvider] = useState(null);
  const [checkedProvider, setCheckedProvider] = useState(null);
  function toggle(provider, enabled) {
    action.run('/api/admin/payment-channels/' + provider,
      () => channelNames[provider] + (enabled ? '已启用。' : '已停用。'),
      () => { setConfirmProvider(null); setCheckedProvider(null); status.reload(); }, 'POST', { enabled });
  }
  const matchesRegion = !status.data || (status.data.region === session.region && status.data.currency === session.currency);
  return <div className="admin-page ops-page">
    <Header title="支付渠道配置" description={`管理 ${session.region} / ${session.currency} 的收款通道与回调配置。`} />
    <p className="ops-info">商户凭据由部署环境只读挂载。配置自检核对下单配置和回调凭据，实际收款与验签结果以交易回执为准。</p>
    <Feedback state={action} />
    <ReadState resource={status} title="支付渠道配置">
      {!matchesRegion ? <p role="alert" className="ops-state">收款配置账区与当前会话不匹配，请刷新页面。</p> : <div className={session.region === 'cn' ? 'ops-grid' : 'ops-stack'}>{status.data?.payments.map(channel =>
        <Channel key={channel.provider} channel={channel} region={status.data.region} currency={status.data.currency}
          origin={status.data.origin} checkedAt={status.data.checkedAt} checked={checkedProvider === channel.provider}
          onCheck={() => { setCheckedProvider(channel.provider); setConfirmProvider(null); status.reload(); }}
          confirming={confirmProvider === channel.provider} onConfirm={open => setConfirmProvider(open ? channel.provider : null)}
          onToggle={enabled => toggle(channel.provider, enabled)} busy={action.busy} />)}</div>}
    </ReadState>
  </div>;
}
