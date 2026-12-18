import React, { useState } from 'react';
import { Activity, AppWindow, CalendarDays, ChartNoAxesCombined, Clock3, Eye, Globe, LayoutList, MonitorSmartphone, Play, RefreshCw, Settings2, ShieldAlert, UserPlus, Users } from 'lucide-react';
import { useRead } from './AdminOperations.jsx';
import { AnalyticsTrend } from './AnalyticsTrend.jsx';
import { Funnel, Ranking, Retention, SiteStatus, Usage, time } from './AnalyticsBreakdown.jsx';
import { DeviceAnalytics } from './DeviceAnalytics.jsx';
import './app-monitoring.css';
import './application-analytics.css';

const views = [['web', Globe, '网站分析'], ['app', AppWindow, '应用分析'], ['devices', MonitorSmartphone, '设备分析']];
const num = n => n == null ? '—' : n.toLocaleString('zh-CN');
const isReport = value => value.runtime && (value.view === 'devices'
  ? value.runtime.status !== 'ready' || Array.isArray(value.runtime.devices)
  : value.accounts?.daily?.length === value.days && value.behavior);
const isRegistry = value => value.canManageMonitoring && Array.isArray(value.apps);
const errors = { app_forbidden: '仅绑定 PostHog 的平台管理员可查看数据分析。', app_not_found: '找不到此应用。',
  invalid_analytics_filter: '事件列表已更改，请恢复默认筛选。' };

function Tiles({ items }) {
  return <div className="an-tiles">{items.map(([Icon, title, value, note]) =>
    <section className="ap-panel" key={title}>
      <div><Icon size={16}/>{title}</div><strong>{num(value)}</strong><span>{note}</span>
    </section>)}</div>;
}

function duration(seconds) {
  if (seconds < 60) return seconds + ' 秒';
  if (seconds < 3600) return Math.floor(seconds / 60) + ' 分 ' + seconds % 60 + ' 秒';
  return num(Math.floor(seconds / 3600)) + ' 小时 ' + Math.floor(seconds / 60) % 60 + ' 分';
}

function Website({ data, apply }) {
  const { accounts, days, behavior: { result } } = data;
  const { totals, event, daily } = result;
  const pages = event.filter(row => row.name.endsWith('_viewed') && row.name !== 'page_viewed')
    .sort((a, b) => b.count - a.count);
  const visits = event.filter(row => row.name.startsWith('visit_')).reduce((n, r) => n + r.count, 0);
  const errors = event.find(row => row.name === 'page_error')?.count;
  return <>
    <Tiles items={[
      [Eye, '今日浏览量 · PV', daily.at(-1).pv, '北京时间今日累计'],
      [ChartNoAxesCombined, '期内浏览量 · PV', totals.pv, `近 ${days} 天`],
      [Clock3, '停留时长样本', visits, '已结束的页面访问'],
      [ShieldAlert, '页面异常', errors ?? 0, '发生脚本错误的访问次数'],
    ]}/>
    <div className="an-primary">
      <AnalyticsTrend accounts={accounts} result={result} web/>
      <Retention counts={event}/>
    </div>
    <div className={result.countsOnly ? 'ap-stack' : 'ap-grid'}>
    <section className="ap-panel ap-stack">
      <div className="ap-row"><h2><LayoutList size={18}/>页面访问</h2><span className="ap-muted">访问次数 · 占全部 PV</span></div>
      <Ranking rows={pages} title="按页面类别" total={totals.pv}/>
      <p className="ap-muted">仅列出已标记的页面类别，不保存网址。未分类访问仍计入 PV。</p>
    </section>
    {!result.countsOnly && <Funnel web behavior={data.behavior} apply={apply}/>}
    </div>
    <p className="ap-muted">期内含 {num(totals.anonymousPv)} 次匿名网页浏览。匿名访问只计次数。
      {!result.countsOnly && <>有标识的访问中，期内独立访客 {num(totals.uv)}，今日 {num(daily.at(-1).uv)}。</>}</p>
  </>;
}

function Application({ data, apply }) {
  const { accounts, days, behavior } = data;
  const { result, durationEnabled, events } = behavior;
  const { totals, daily } = result;
  const starts = events.includes('app_started') || totals.starts > 0;
  return <>
    <Tiles items={[
      [Activity, '今日活跃 · DAU', daily.at(-1).active, `期内活跃 ${num(totals.active)}`],
      [CalendarDays, '月活跃 · MAU', totals.mau, '近 30 个自然日'],
      [UserPlus, '安装激活', starts ? totals.fresh : null, starts ? `近 ${days} 天首次启动` : '尚未接入启动事件'],
      [Play, '启动次数', starts ? totals.starts : null, starts ? `今日 ${num(daily.at(-1).starts)} 次` : '尚未接入启动事件'],
    ]}/>
    <section className="an-strip ap-row">
      <div><span>前台使用时长 <b>{totals.intervals ? duration(totals.seconds) : '—'}</b></span>
        <span>单次前台平均 <b>{totals.intervals ? duration(Math.round(totals.seconds / totals.intervals)) : '—'}</b></span>
        <span>{totals.intervals ? `已记录 ${num(totals.intervals)} 段` : durationEnabled ? '等待首个完整前台时段' : '尚未接入前台时长'}</span></div>
      <details><summary>统计口径</summary>
        <p>按应用安装标识去重，同一账号的不同设备分别计数。激活取首次收到启动事件的日期，回到前台不重复记启动。时长按前台时段结束日累计，强制退出可能漏计。日活、月活和留存只使用客户端行为，排除网站访问、巡检和设备心跳。</p>
      </details>
    </section>
    <div className="an-primary">
      <AnalyticsTrend accounts={accounts} result={result}/>
      <Retention retention={result.retention}/>
    </div>
    <Usage behavior={behavior} apply={apply}/>
    <div className="ap-row an-strip"><div>
      <span>期内首次授权 <b>{num(accounts.daily.reduce((n, r) => n + r.count, 0))}</b></span>
      <span>当前授权账号 <b>{num(accounts.current)}</b></span></div></div>
  </>;
}

function Empty({ data, href, web }) {
  const { enabled, accounts, days, behavior: { status } } = data;
  const reasons = {
    disabled: '开启用户行为分析后，在网站或客户端接入采集探针。',
    unavailable: '暂时无法读取行为数据。请稍后刷新，授权趋势和设备分析仍可单独查看。',
    empty: web ? '尚未收到该时段的网站访问。接入网页探针后可查看 PV、页面访问和停留时长。'
      : '尚未收到该时段的应用行为。客户端上报启动和前台时长后，可查看安装激活、DAU、MAU、启动次数、使用时长、留存率和版本分布。',
  };
  return <>
    <section className="ap-panel ap-stack an-onboard">
      <h2><Activity size={18}/>{!enabled ? '应用已停用' : status === 'unavailable' ? '行为分析暂不可用'
        : status === 'disabled' ? '行为分析未开启' : web ? '暂无网站数据' : '暂无应用数据'}</h2>
      <p>{enabled ? reasons[status] : '重新启用应用后，可继续查看行为与运行监测。'}</p>
      <a className="admin-action accent" href={enabled ? href : '/admin/apps'}>{enabled ? '查看设置与接入代码' : '接入应用管理'} →</a>
    </section>
    <h2 className="ap-actions"><Users size={18}/>UniHub 账号授权</h2>
    <Tiles items={[
      [Users, '当前授权账号', accounts.current, '授权仍有效'],
      [UserPlus, '今日首次授权', accounts.daily.at(-1).count, '截至当前'],
      [ChartNoAxesCombined, '期内首次授权', accounts.daily.reduce((n, r) => n + r.count, 0), `近 ${days} 天`],
      [CalendarDays, '累计授权账号', accounts.total, '含已撤销授权'],
    ]}/>
    <AnalyticsTrend accounts={accounts} result={null}/>
  </>;
}

function Dashboard({ appId, onNavigate, view, days }) {
  const [steps, changeSteps] = useState(null);
  const path = '/admin/apps/' + appId;
  const href = path + '/monitoring';
  const registry = useRead('/api/admin/apps', isRegistry);
  const devices = view === 'devices';
  const web = view === 'web';
  const query = '?view=' + view + (devices ? '' : '&days=' + days) + (steps ? '&funnel=' + steps.join(',') : '');
  const report = useRead('/api' + path + '/analytics' + query, isReport);
  const { data } = report;
  const { accounts, behavior } = data ?? {};
  const apps = registry.data?.apps;
  function go(id, next, range) {
    const params = new URLSearchParams();
    if (next !== 'web') params.set('view', next);
    if (range !== 30) params.set('days', range);
    onNavigate('/admin/apps/' + id + '/analytics' + (params.size ? '?' + params : ''), { preserveScroll: true });
  }
  return <div className="admin-page admin-ap ap-stack an-page">
    <header className="ap-row">
      <div className="ap-actions">
        <h1 className="admin-title">数据分析</h1>
        {apps?.length ? <select aria-label="选择应用" value={appId} onChange={e => go(e.target.value, view, days)}>
          {apps.map(app => <option key={app.id} value={app.id}>{app.name}</option>)}
        </select> : <b>{data?.name}</b>}
      </div>
      <div className="ap-actions">
        <a className="admin-action" href="/admin/apps">接入应用管理</a>
        <a className="admin-action" href={href}><Settings2 size={15}/>监测设置</a>
      </div>
    </header>
    <div className="an-toolbar ap-row">
      <nav aria-label="分析视图">{views.map(([key, Icon, title]) =>
        <button key={key} aria-pressed={view === key} onClick={() => go(appId, key, days)}><Icon size={17}/>{title}</button>)}</nav>
      <div className="ap-actions">
        {!devices && <div className="an-range" role="group" aria-label="统计周期">
          {[7, 30, 90].map(n => <button key={n} aria-pressed={days === n} onClick={() => go(appId, view, n)}>近 {n} 天</button>)}
        </div>}
        <button className="admin-action" disabled={report.loading} onClick={report.reload}><RefreshCw size={14}/>刷新</button>
      </div>
    </div>
    {accounts && <div className="ap-row ap-muted"><span>{accounts.daily[0].date} 至 {accounts.daily.at(-1).date}　北京时间，含今日未完数据</span>
      {behavior?.result && <span>更新于 {time(behavior.result.asOf)} · 最多缓存 1 分钟</span>}</div>}
    {report.loading ? <p role="status" className="ap-note">正在读取应用数据…</p> : report.error ?
      <p role="alert" className="ap-note error">{errors[report.code] ?? '读取失败，请刷新后重试。'}　
        <button className="admin-action" onClick={() => { changeSteps(null); report.reload(); }}>重新加载</button></p> :
      devices ? <DeviceAnalytics data={data.runtime} href={href} enabled={data.enabled}/> : <>
        {behavior.status === 'empty' && <div className="ap-row ap-note">
          <span>{web ? '尚未收到此期间的网站访问。' : '尚未收到此期间的应用行为。启动和时长需要支持相应事件的客户端。'}</span>
          <a href={href}>查看接入代码 →</a></div>}
        {!behavior.result ? <Empty data={data} href={href} web={web}/> :
          web ? <Website data={data} apply={changeSteps}/> : <Application data={data} apply={changeSteps}/>}
        {web && <SiteStatus site={data.runtime.site}/>}
        {behavior.pending != null && <p className="ap-muted">{data.name} · 全应用待同步记录 {behavior.pending} 条</p>}
      </>}
  </div>;
}

export function AdminApplicationAnalytics(props) {
  const params = new URLSearchParams(props.locationSearch);
  const view = views.find(([key]) => key === params.get('view'))?.[0] ?? 'web';
  const days = [7, 30, 90].find(n => String(n) === params.get('days')) ?? 30;
  return <Dashboard key={props.appId + view} {...props} view={view} days={days}/>;
}
