import React, { useState } from 'react';
import { Activity, ArrowDownWideNarrow, ListFilter, MonitorSmartphone, Repeat2 } from 'lucide-react';

const names = { page_viewed: '浏览页面', login_succeeded: '登录成功', workspace_opened: '打开工作区',
  message_sent: '发送消息', session_created: '创建会话', app_updated: '更新应用', model_switched: '切换模型',
  task_started: '启动任务', task_succeeded: '任务执行成功', mobile_observed: '读取设备屏幕',
  mobile_action_succeeded: '单步操作成功', mobile_batch_succeeded: '批量操作成功',
  webapp: '网页应用', app_foreground: '前台使用', app_started: '启动应用', web: 'Web', macos: 'macOS', windows: 'Windows', linux: 'Linux', server: '服务端',
  android: 'Android', ios: 'iOS', esp32: 'ESP32', home_viewed: '浏览首页', docs_viewed: '浏览文档',
  pricing_viewed: '查看价格', download_viewed: '查看下载页', console_viewed: '浏览控制台',
  workspace_viewed: '浏览工作区', visit_under_10s: '停留不足 10 秒', visit_10_to_60s: '停留 10 至 60 秒',
  visit_over_60s: '停留至少 60 秒', page_error: '网页异常', app_error: '应用异常', app_resumed: '回到前台',
  CLIENT_ERROR: '客户端异常', BATTERY_LOW: '电量低', '1.0.0-web': '网页探针 1.0.0' };
export const label = key => Object.hasOwn(names, key) ? names[key] : key;
const num = n => n == null ? '—' : n.toLocaleString('zh-CN');
const percent = (n, total) => total ? (n * 100 / total).toFixed(1) + '%' : '—';
export const time = date => date ? new Date(date).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '—';

export function Retention({ retention, counts }) {
  if (counts) {
    const rows = ['visit_under_10s', 'visit_10_to_60s', 'visit_over_60s'].map(name =>
      ({ name, count: counts.find(e => e.name === name)?.count ?? 0 }));
    return <section className="ap-panel ap-stack">
      <h2><Activity size={18}/>页面停留时长</h2>
      <Ranking rows={rows} total={rows.reduce((sum, row) => sum + row.count, 0)} title="按页面可见时间统计"/>
      <p className="ap-muted">离开页面时记录一次。直接关闭浏览器可能漏报。</p>
    </section>;
  }
  return <section className="ap-panel ap-stack an-retention">
    <h2><Repeat2 size={18}/>激活留存率</h2>
    {retention.map(({ offset, eligible, retained }) => <div key={offset} className="ap-stack-small">
      <div className="ap-row"><span>{offset === 1 ? '次日' : `第 ${offset} 天`}</span>
        <span className="ap-muted">{eligible ? `${num(retained)} / ${num(eligible)}` : '暂无符合条件的安装'}</span>
        <b>{percent(retained, eligible)}</b></div>
      {eligible > 0 && <progress aria-label={`第 ${offset} 天留存`} max={eligible} value={retained}/>}
    </div>)}
    <p className="ap-muted">首次启动后第 N 天再次活跃的安装占比。仅统计已完整结束的第 N 天，查看 30 天留存请选择近 90 天。</p>
  </section>;
}

export function Funnel({ behavior, apply, web = false }) {
  const { events, steps, result } = behavior;
  const [draft, set] = useState(steps);
  const changed = draft.join() !== steps.join();
  const first = result.funnel?.[0].count;
  return <section className="ap-panel ap-stack">
    <div className="ap-row"><h2><ListFilter size={18}/>转化漏斗</h2>
      {result.funnel && <span className="ap-tag">总转化率 {percent(result.funnel.at(-1).count, first)}</span>}</div>
    {!result.funnel ? <p className="ap-muted">请在监测设置中允许至少两个事件。</p> : <>
      {result.funnel.map(({ name, count }, i) => <div key={name} className="ap-stack-small">
        <div className="ap-row"><span>{i + 1}　{label(name)}</span><b>{num(count)}　{percent(count, first)}</b></div>
        <progress aria-label={name} value={count} max={first || 1}/>
        {i > 0 && <small>上一步转化率 {percent(count, result.funnel[i - 1].count)}</small>}
      </div>)}
      <details><summary>调整漏斗步骤</summary><div className="ap-stack-small">
        {[0, 1, 2].slice(0, Math.min(events.length, 3)).map(i => <label className="ap-row" key={i}>
          第 {i + 1} 步<select value={draft[i] ?? ''} onChange={e => {
            const next = draft.slice();
            const j = next.indexOf(e.target.value);
            if (j >= 0) next[j] = next[i];
            next[i] = e.target.value;
            set(next.filter(Boolean));
          }}>
            {i === 2 && <option value="">结束于第 2 步</option>}
            {events.map(event => <option key={event} value={event} disabled={!draft[i] && draft.includes(event)}>
              {label(event)}{event !== label(event) && ' · ' + event}</option>)}
          </select></label>)}
        <button className="admin-action" disabled={!changed} onClick={() => apply(draft)}>应用步骤</button>
      </div></details>
      <p className="ap-muted">{web ? '只统计有标识的访客，匿名访问不参与转化计算。' : '按同一安装标识统计。'}按毫秒排序，同一时刻的事件不推断先后。</p>
    </>}
  </section>;
}

export function Ranking({ rows, total, title }) {
  return <div className="ap-stack-small">
    <h3>{title}</h3>
    {rows.length === 0 && <p className="ap-muted">暂无记录</p>}
    {rows.map(({ name, count }) => <div key={name} className="an-rank">
      <span>{label(name)}</span><progress aria-label={name} value={count} max={total || 1}/>
      <span>{num(count)}　{percent(count, total)}</span>
    </div>)}
  </div>;
}

export function Usage({ behavior, apply }) {
  const { result } = behavior;
  const events = result.event.filter(e => e.name !== 'app_foreground').sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const [more, expand] = useState(false);
  return <>
    {result.gateway.length > 0 && <section className="ap-panel">
      <Ranking title="网关与固件操作 · 单独统计，不计入应用活跃" rows={result.gateway}
        total={result.gateway.reduce((n, row) => n + row.count, 0)}/>
    </section>}
    <div className={result.countsOnly ? 'ap-stack' : 'ap-grid'}>
      <section className="ap-panel ap-stack"><h2><ArrowDownWideNarrow size={18}/>功能使用排行</h2>
        <div className="an-rank ap-muted"><span>当前允许的事件</span><span>触发次数</span>
          <span>{result.countsOnly ? '占比' : '安装数'}</span></div>
        {events.slice(0, more ? events.length : 6).map(({ name, count, visitors }) => <div key={name} className="an-rank">
          <span>{label(name)}{label(name) !== name && <small>{name}</small>}</span>
          <div>{num(count)}<progress max={events[0].count} value={count} aria-label={name}/></div>
          <b>{result.countsOnly ? percent(count, result.totals.anonymousEvents) : num(visitors)}</b>
        </div>)}
        {!events.length && <p className="ap-muted">此期间没有匹配当前事件列表的记录。</p>}
        {events.length > 6 && <button className="admin-action" onClick={() => expand(!more)}>{more ? '收起' : `展开全部 ${events.length} 项`}</button>}
      </section>
      {!result.countsOnly && <Funnel key={behavior.steps.join()} behavior={behavior} apply={apply}/>}
    </div>
    {!result.countsOnly && <section className="ap-panel ap-stack">
      <div className="ap-row"><h2><MonitorSmartphone size={18}/>版本分布</h2>
        <span className="ap-muted">按活跃安装期内最后一次上报统计，显示前 10 项</span></div>
      <div className="ap-grid">
        <Ranking rows={result.platform} title="平台与系统" total={result.totals.active}/>
        <Ranking rows={result.app_version} title="应用版本" total={result.totals.active}/>
      </div>
    </section>}
  </>;
}

export function SiteStatus({ site }) {
  if (!site) return null;
  const errors = { SITE_HTTP_ERROR: '响应状态异常', SITE_UNREACHABLE: '连接失败或超时', SITE_NOT_HTML: '页面格式异常' };
  const label = !site.recent ? '检查已超时' : site.fault ? (errors[site.fault] ?? '检查异常') : '正常';
  return <section className="ap-panel ap-stack-small" aria-label="网站可用性">
    <div className="ap-row">
      <div className="ap-actions"><b>网站可用性</b>
        <span className="ap-tag" data-tone={site.recent && !site.fault ? 'good' : 'warn'}>{label}</span></div>
      <span className="ap-muted">最近检查于 {time(site.lastSeen)}</span>
    </div>
    <p className="ap-muted">每 5 分钟检查一次首页。检查不计入访客、浏览量或终端数。网站探针默认匿名计数，不保存访客标识。</p>
  </section>;
}
