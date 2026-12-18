import React, { useEffect, useState } from 'react';
import { Activity, AlignLeft, Copy, RefreshCw, ShieldCheck, Terminal } from 'lucide-react';
import { apiRequest, formatDateTime } from '../lib/api.js';
import { validPolicy } from '../../../src/monitoring/policy.js';
import { SiteStatus } from './AnalyticsBreakdown.jsx';
import './app-monitoring.css';

const fields = [
  ['runtime', '应用运行监测', '通过认证后记录版本、平台与最近上报时间。'],
  ['faults', '异常监测', '记录应用主动提交的异常码和恢复时间。', 'runtime'],
  ['analytics', '用户行为分析', '只接收下方允许的事件名，不自动采集点击或网址。'],
  ['replay', '用户会话录制', '允许调用应用自备的录制器，仍须用户单独同意。', 'analytics'],
];
const errors = {
  app_forbidden: '仅绑定 PostHog 的平台管理员可查看。',
  app_not_found: '未找到该应用。',
  monitoring_conflict: '其他管理员已修改配置，请刷新后重新编辑。',
  app_disabled: '该应用已停用，请先在接入应用管理中启用。',
  invalid_monitoring_policy: '请检查开关和允许的事件名。',
};
const channels = { web: '网站', device: '桌面应用', server: '服务端', esp32: 'ESP32 网关', mobile: '手机应用' };

function example({ id, policy, writeKey }, channel) {
  const web = channel === 'web';
  const device = channel === 'device';
  const platform = device ? 'windows' : channel;
  const url = window.location.origin;
  if (channel === 'mobile') {
    const snippets = [];
    if (policy.runtime) snippets.push(`POST ${url}/api/device/monitoring/token
Authorization: Bearer <本应用的设备授权>

POST ${url}/api/device/monitoring/report
Authorization: Bearer <返回的 token>
Content-Type: application/json

{
  "installationId": "<本次安装持久化的 UUID v4>",
  "platform": "ios",
  "version": "1.0.0",
  "fault": null
}`);
    if (policy.analytics && policy.events.includes('app_started')) snippets.push(`POST ${url}/api/monitoring/events
Content-Type: application/json

{
  "appId": "${id}",
  "key": "${writeKey}",
  "anonymousId": "<本次安装持久化的 UUID v4>",
  "platform": "android",
  "version": "1.0.0",
  "events": [
    {"id": "<事件 UUID>", "name": "app_started", "at": <启动时间戳毫秒>}${policy.events.includes('app_foreground') ? ',\n    {"id": "<另一事件 UUID>", "name": "app_foreground", "at": <结束时间戳毫秒>, "seconds": 75}' : ''}
  ]
}`);
    return snippets.join('\n\n');
  }
  const active = policy.analytics;
  const status = policy.runtime && !web;
  const counts = web && !policy.replay && policy.events.includes('page_viewed');
  const event = web ? 'page_viewed' : 'app_started';
  const options = [
    `appId: '${id}'`, `platform: '${platform}'`, `origin: '${url}'`,
    ...(counts ? ["mode: 'counts'"] : ["version: '1.0.0'", 'consent: hasMonitoringConsent()']),
    ...(active ? [`writeKey: '${writeKey}'`] : []),
    ...(status ? ['installationId: loadOrCreateInstallationId()', device
      ? 'getDeviceToken: () => getActiveDeviceToken()' : 'getAppSecret: () => process.env.UNIHUB_CLIENT_SECRET'] : []),
    ...(web && policy.replay ? ['recordingConsent: hasRecordingConsent()', 'startRecording: ({ signal }) => startMaskedRecorder(signal)'] : []),
  ];
  const lines = [
    `import { UniHubMonitor } from '${web ? url + '/sdk/monitor-v1.js' : './monitor-v1.mjs'}'`,
    '', 'const monitor = UniHubMonitor.init({', ...options.map(x => '  ' + x + ','), '})', '',
  ];
  if (status) lines.push('monitor.status()');
  if (active && (web || device) && policy.events.includes(event)) lines.push(`monitor.track('${event}')`);
  if (device && active && policy.events.includes('app_foreground')) {
    lines.push('// 进入后台时，上报刚结束的前台可见时长（整秒）', 'monitor.foreground(elapsedSeconds)');
  }
  if (status && policy.faults) lines.push("// 发生故障时调用 monitor.status('NETWORK_TIMEOUT')，恢复时调用 monitor.status()");
  if (!counts) lines.push('// 用户撤回同意或退出账号时调用 monitor.stop()');
  return lines.join('\n');
}

function Instructions({ data }) {
  const [channel, choose] = useState(data.policy.analytics ? 'web' : data.native ? 'device' : 'server');
  const [copy, copied] = useState('');
  const web = channel === 'web';
  const mobile = channel === 'mobile';
  const disabled = !data.enabled || (!data.policy.analytics && !data.policy.runtime);
  const needsNative = (mobile || channel === 'device') && data.policy.runtime && !data.native;
  const message = disabled ? '先开启需要的监测项并保存，再获取接入代码。'
    : web && !data.policy.analytics ? '网站示例需要开启用户行为分析。网站后台可使用服务端示例。'
    : needsNative ? '此应用还未配置 UniHub 原生设备授权。请先配置原生应用 ID。'
    : mobile && !data.policy.runtime && !data.policy.events.includes('app_started') ? '请先允许 app_started 事件。' : '';
  const code = message ? '' : example(data, channel);
  async function copyExample() {
    try { await navigator.clipboard.writeText(code); copied('已复制'); }
    catch { copied('请手动复制'); }
  }
  return <section className="ap-panel ap-stack">
    <div className="ap-row"><h2><Terminal size={17} />接入代码</h2>
      <label className="admin-field"><select aria-label="接入平台" value={channel} onChange={e => { choose(e.target.value); copied(''); }}>
        {Object.entries(channels).map(([k, text]) => <option key={k} value={k}>{text}</option>)}
      </select></label></div>
    {message ? <p className="ap-inset">{message}</p> : <>
      <p className="ap-muted">{web ? (!data.policy.replay && data.policy.events.includes('page_viewed')
        ? '匿名计数模式无需弹窗，不保存访客标识。已部署网站探针时无需重复接入。'
        : '自定义行为和录制示例使用应用自己的同意判断。公开写入码只用于行为事件。')
        : mobile ? '按实际平台填写 ios 或 android。设备令牌只用于状态上报。行为事件单独合批，启动时记录一次，转入后台时记录可见秒数。'
        : '下载 SDK 到可信的 Node.js 进程，接入同意判断、实际版本和持久化安装标识。'}
        {channel === 'device' && ' 使用当前应用的设备授权，切换账号前须停止旧实例。'}
        {channel === 'esp32' && ' 每台设备单独认证、分配随机标识，固件不保存应用密钥。'}</p>
      <pre><code>{code}</code></pre>
      <div className="ap-row"><button type="button" className="admin-action" onClick={copyExample}><Copy size={14} />{copy || '复制代码'}</button>
        <a className="admin-action" href="/sdk/monitor-v1.js" download="monitor-v1.mjs">下载 SDK</a></div>
    </>}
  </section>;
}

function AppId({ id }) {
  const [message, setMessage] = useState('');
  async function copy() {
    try { await navigator.clipboard.writeText(id); setMessage('已复制'); }
    catch { setMessage('请手动复制'); }
  }
  return <div className="ap-actions mon-app-id"><span>应用 ID</span><code>{id}</code>
    <button type="button" className="admin-action" onClick={copy}><Copy size={13}/>复制应用 ID</button>
    {message && <small role="status">{message}</small>}
  </div>;
}

function MonitoringForm({ data, session, refresh, busy, notice }) {
  const [draft, set] = useState(data.policy);
  const [names, edit] = useState(data.policy.events.join(', '));
  const [saving, saveBusy] = useState(false);
  const [error, showError] = useState('');
  const policy = { ...draft, events: names.split(/[\s,，]+/).filter(Boolean) };
  const changed = fields.some(([k]) => policy[k] !== data.policy[k]) || policy.events.join() !== data.policy.events.join();
  const valid = validPolicy(policy);
  const { stats: s, status } = data;
  const off = !data.policy.runtime && !data.policy.analytics;
  const sync = { disabled: '应用已停用', pending: '等待同步', unavailable: '采集器暂不可用' };
  const received = (data.policy.runtime && s?.lastSeen) || (data.policy.analytics && s?.lastEventAt);
  const site = status === 'synced' && data.policy.runtime && data.policy.faults ? s?.site : null;
  const badge = sync[status] ?? (off ? '未开启' : received ? '已收到上报' : site ? '等待访客或终端上报' : '等待首次上报');
  function toggle(k) {
    set(prev => ({ ...prev, [k]: !prev[k], ...(k === 'runtime' && { faults: false }), ...(k === 'analytics' && { replay: false }) }));
    showError('');
  }
  async function save() {
    saveBusy(true);
    showError('');
    try {
      await apiRequest('/api/admin/apps/' + data.id + '/monitoring', {
        method: 'PUT', csrf: session.csrf, body: { policy, revision: data.revision },
      });
      refresh('已保存。设置通常在 30 秒内生效。');
    } catch (err) { showError(errors[err.code] ?? '保存失败，请稍后重试。'); }
    finally { saveBusy(false); }
  }
  return <>
    <header className="ap-row">
      <div className="ap-stack-small"><div className="ap-row"><h1 className="admin-title">{data.name} · 访问与运行监测</h1>
        <span className="ap-tag" data-tone={status === 'synced' && received ? 'good' : sync[status] ? 'warn' : ''}>{badge}</span></div>
        <AppId key={data.id} id={data.id}/></div>
      <div className="ap-actions"><button className="admin-action" disabled={busy || saving}
        onClick={() => { if (!changed || window.confirm('刷新会放弃未保存的设置，继续吗？')) refresh(''); }}><RefreshCw size={14} />刷新</button>
        <a className="admin-action primary" href={`/admin/apps/${data.id}/analytics`}>数据分析</a></div>
    </header>
    {notice && !changed && <p role="status" className="ap-note good">{notice}</p>}
    {status === 'unavailable' && <p className="ap-note warning">暂时无法读取上报数据，仍可保存设置。请在采集器恢复后刷新。</p>}
    <SiteStatus site={site}/>
    <section className="ap-panel mon-metrics" aria-label="当前上报情况">
      {[[ '近 15 分钟活跃', s ? s.recent + ' / ' + s.total : '—' ], ['异常终端', s?.faults ?? '—'],
        ['待同步记录', s?.pending ?? '—'], ['最近状态上报', s?.lastSeen ? formatDateTime(s.lastSeen) : '—'],
        ['最近行为事件', s?.lastEvent || '—']].map(([title, value]) => <div key={title}><small>{title}</small><strong>{value}</strong>
          {title === '最近行为事件' && s?.lastEventAt && <small>{formatDateTime(s.lastEventAt)}</small>}</div>)}
    </section>
    <div className="ap-grid">
      <section className="ap-panel ap-stack">
        <h2><Activity size={17}/>采集设置</h2>
        <fieldset disabled={saving || busy} className="ap-stack">
          {fields.map(([key, label, text, dependency]) => <label className="mon-control" key={key}>
            <span><b>{label}</b><small>{text}</small></span>
            <input type="checkbox" role="switch" aria-label={label} checked={draft[key]}
              disabled={(!data.enabled && !draft[key]) || (dependency && !draft[dependency])}
              onChange={() => toggle(key)} /></label>)}
          {draft.analytics && <label className="admin-field"><span>允许的行为事件</span>
            <textarea rows={3} value={names} onChange={e => { edit(e.target.value); showError(''); }} />
            <small>最多 40 个，逗号分隔。每个名称用 2 至 48 个小写字母、数字或下划线，以字母开头。不能使用 instance_status。</small>
            <small>应用分析使用 app_started 统计启动和激活，使用 app_foreground 统计前台时长（1 至 86,400 秒）。</small>
          </label>}
          {draft.replay && <p className="ap-note warning">仅对接实现了脱敏和停止接口的录制器。不得录制聊天、文档内容或密码。</p>}
          <div className="ap-note"><ShieldCheck size={15}/> 网站默认匿名计数。会话录制和跨次访问分析仍需单独授权。</div>
          {!valid && <p className="ap-error" role="alert">请检查事件名，去掉重复项和保留名称。</p>}
          {error && <p className="ap-error" role="alert">{error}</p>}
          <div className="ap-actions end"><button className="admin-action primary" disabled={!changed || !valid}
            onClick={save}>{saving ? '正在保存…' : '保存设置'}</button></div>
        </fieldset>
      </section>
      <div className="ap-stack">
        {changed ? <p className="ap-inset">保存设置后会更新接入代码。</p> : <Instructions data={data} />}
        <section className="ap-panel ap-stack">
          <h2><AlignLeft size={16}/>终端明细</h2>
          {data.instances.length === 0 && <p className="ap-muted">{!s ? '暂无可用数据。' : '暂无终端上报。公开行为事件不计入活跃终端。'}</p>}
          {data.instances.map(i => <div key={i.instance} className="ap-row ap-divider"><div>
            <b>{i.platform} · {i.version}</b><small>{i.instance} · {formatDateTime(i.lastSeen)}</small></div>
            <span className="ap-tag" data-tone={i.fault ? 'warn' : 'good'}>{i.fault || '未报异常'}</span></div>)}
          {s?.total > data.instances.length && <a href="/admin/integrations/subsystems">在子系统对接中查看其余上报 →</a>}
        </section>
      </div>
    </div>
  </>;
}

export function AdminAppMonitoring({ appId, session }) {
  const [request, load] = useState({ notice: '' });
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    let current = true;
    setBusy(true);
    apiRequest('/api/admin/apps/' + appId + '/monitoring')
      .then(({ data }) => { if (current) setResult({ data, appId, request }); })
      .catch(e => { if (current) setResult({ appId, error: errors[e.code] ?? '无法读取监测配置。' }); })
      .finally(() => { if (current) setBusy(false); });
    return () => { current = false; };
  }, [appId, request]);
  return <div className="admin-page admin-ap ap-stack mon-page">
    <a className="ap-muted" href="/admin/apps">← 接入应用管理</a>
    {result?.appId !== appId ? <p>正在读取监测配置…</p> : result.error ?
      <div role="alert">{result.error} <button className="admin-action" onClick={() => load({ notice: '' })}>重试</button></div>
      : <MonitoringForm key={appId + ':' + result.data.revision + ':' + (result.request.key ?? '')}
        data={result.data} session={session} refresh={notice => load({ notice, key: Date.now() })} busy={busy} notice={result.request.notice}/>}
  </div>;
}
