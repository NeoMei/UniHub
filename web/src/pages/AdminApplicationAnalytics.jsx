import React, { useState } from 'react';
import { Activity, CalendarDays, ChartNoAxesCombined, Eye, RefreshCw, Settings2, UserPlus, Users } from 'lucide-react';
import { useRead } from './AdminOperations.jsx';
import { AnalyticsTrend } from './AnalyticsTrend.jsx';
import { Retention, Runtime, Usage, time } from './AnalyticsBreakdown.jsx';
import './app-monitoring.css';
import './application-analytics.css';

const num = n => n.toLocaleString('zh-CN');
const isReport = value => value.accounts?.daily?.length === value.days && value.behavior && value.runtime;
const isRegistry = value => value.canManageMonitoring && Array.isArray(value.apps);
const titles = {
  disabled: '行为分析未开启', unavailable: 'PostHog 暂不可用', empty: '暂未查到行为事件', ready: '已收到行为数据',
};
const errors = { app_forbidden: '仅绑定 PostHog 的平台管理员可查看数据分析。', app_not_found: '找不到此应用。',
  invalid_analytics_filter: '事件列表已更改，请恢复默认筛选。' };

function Highlights({ accounts, days, result }) {
  const recent = accounts.daily.reduce((sum, row) => sum + row.count, 0);
  const today = result?.daily.at(-1);
  const tiles = result ? [
    [Eye, '今日浏览量 · PV', today.pv, `期内 ${num(result.totals.pv)} 次`],
    [Users, '今日独立访客 · UV', today.uv, `期内 ${num(result.totals.uv)} 位`],
    [Activity, '今日活跃 · DAU', today.active, `期内 ${num(result.totals.active)} 位`],
    [CalendarDays, '月活跃 · MAU', result.totals.mau, '近 30 个自然日'],
  ] : [
    [Users, '当前授权账号', accounts.current, '授权仍有效'],
    [UserPlus, '今日首次授权', accounts.daily.at(-1).count, '截至当前'],
    [ChartNoAxesCombined, '期内首次授权', recent, `近 ${days} 天`],
    [CalendarDays, '累计授权账号', accounts.total, '含已撤销授权'],
  ];
  return <>
    <div className="an-tiles">{tiles.map(([Icon, title, value, note]) =>
      <section className="ap-panel" key={title}>
        <div><Icon size={16}/>{title}</div><strong>{num(value)}</strong><span>{note}</span>
      </section>)}</div>
    {result && <div className="ap-row an-strip"><div>
      <span>期内新增访客 <b>{num(result.daily.reduce((n, r) => n + r.fresh, 0))}</b></span>
      <span>首次授权账号 <b>{num(recent)}</b></span><span>当前授权账号 <b>{num(accounts.current)}</b></span></div>
      <details><summary>统计口径</summary>
        <p>浏览量和独立访客仅统计 page_viewed。活跃统计任意行为事件。访客按应用内匿名安装标识去重，跨设备分别计数。仅首次授权和当前授权按 UniHub 账号统计。</p>
      </details></div>}
  </>;
}

function Onboarding({ enabled, behavior, href }) {
  const { status, lastEventAt } = behavior;
  const reasons = {
    disabled: '开启用户行为分析，在应用里接入 SDK。取得用户同意后，上报页面浏览或应用启动等事件。',
    unavailable: '授权趋势和终端状态可独立查看。稍后刷新重试，或在 PostHog 控制台查看服务状态。',
    empty: lastEventAt ? `采集器最近于 ${time(lastEventAt)} 收到上报。请检查待发送队列或稍后刷新。` :
      '等待 SDK 首次上报。请确认已接入最新代码、用户已同意，且上报事件在允许列表中。',
  };
  return <section className="ap-panel ap-stack an-onboard">
    <h2><Activity size={18}/>{enabled ? titles[status] : '应用已停用'}</h2>
    <p>{enabled ? reasons[status] : '重新启用应用后，可继续查看行为与运行监测。'}</p>
    <p className="ap-muted">收到行为数据后，这里会展示浏览量、独立访客、活跃趋势、留存、功能排行和转化漏斗。</p>
    <a className="admin-action accent" href={enabled ? href : '/admin/apps'}>{enabled ? '查看设置与接入代码' : '接入应用管理'} →</a>
  </section>;
}

function Dashboard({ appId, onAppChange }) {
  const [days, changeDays] = useState(30);
  const [steps, changeSteps] = useState(null);
  const path = '/admin/apps/' + appId;
  const href = path + '/monitoring';
  const registry = useRead('/api/admin/apps', isRegistry);
  const report = useRead('/api' + path + '/analytics?days=' + days + (steps ? '&funnel=' + steps.join(',') : ''), isReport);
  const { data } = report;
  const { behavior, accounts, enabled } = data ?? {};
  const result = behavior?.status === 'ready' ? behavior.result : null;
  const apps = registry.data?.apps;
  return <div className="admin-page admin-ap ap-stack an-page">
    <header className="ap-row">
      <div className="ap-actions">
        <h1 className="admin-title">数据分析</h1>
        {apps?.length ? <select aria-label="选择应用" value={appId} onChange={e => onAppChange(e.target.value)}>
          {apps.map(app => <option key={app.id} value={app.id}>{app.name}</option>)}
        </select> : <b>{data?.name}</b>}
        {data && <span className="ap-tag" data-tone={result ? 'good' : behavior.status === 'unavailable' ? 'warn' : ''}>
          {enabled ? titles[behavior.status] : '应用已停用'}</span>}
      </div>
      <div className="ap-actions">
        <a className="admin-action" href="/admin/apps">接入应用管理</a>
        {data && <><a className="admin-action" href={href}><Settings2 size={15}/>监测设置</a>
          <a className="admin-action" href="/posthog" target="_blank" rel="noopener noreferrer">PostHog ↗</a></>}
      </div>
    </header>
    <div className="ap-row">
      <div className="ap-actions"><div className="an-range" role="group" aria-label="统计周期">
        {[7, 30, 90].map(n => <button key={n} aria-pressed={days === n} onClick={() => changeDays(n)}>近 {n} 天</button>)}
      </div>
        <button className="admin-action" disabled={report.loading} onClick={report.reload}><RefreshCw size={14}/>刷新</button>
      </div>
      {accounts && <span className="ap-muted">{accounts.daily[0].date} 至 {accounts.daily.at(-1).date}　北京时间，含今日未完数据</span>}
    </div>
    {report.loading ? <p role="status" className="ap-note">正在读取应用数据…</p> : report.error ?
      <p role="alert" className="ap-note error">{errors[report.code] ?? '读取失败，请稍后重试。'}　
        <button className="admin-action" onClick={() => { changeSteps(null); report.reload(); }}>重新加载</button></p> :
      <>
        <Highlights accounts={accounts} days={days} result={result}/>
        <div className="an-primary">
          <AnalyticsTrend accounts={accounts} result={result}/>
          {result ? <Retention retention={result.retention}/> : <Onboarding enabled={enabled} behavior={behavior} href={href}/>}
        </div>
        {result && <Usage behavior={behavior} apply={changeSteps}/>}
        <Runtime data={data.runtime} href={href}/>
        <div className="ap-row ap-muted"><span>{behavior.result && `行为统计更新于 ${time(behavior.result.asOf)} · 最多缓存 1 分钟`}</span>
          <span>{behavior.pending != null && `待发至 PostHog ${behavior.pending} 条　·　`}项目 UniHub　<code>app_id = {appId}</code></span>
        </div>
      </>}
  </div>;
}

export function AdminApplicationAnalytics(props) {
  return <Dashboard key={props.appId} {...props}/>;
}
