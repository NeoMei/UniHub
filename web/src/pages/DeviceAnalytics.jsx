import React, { useState } from 'react';
import { CircleAlert, Cpu, MonitorSmartphone, Wifi, WifiOff } from 'lucide-react';
import { label, Ranking, time } from './AnalyticsBreakdown.jsx';

const size = 20;
const states = {
  disabled: '运行监测未开启。开启后可以查看已登记设备和最后在线时间。',
  syncing: '采集器正在同步设置，请稍后刷新。',
  unavailable: '采集器暂不可用，当前无法判断设备是否在线。',
};

export function DeviceAnalytics({ data, enabled, href }) {
  const [filter, select] = useState('all');
  const [text, search] = useState('');
  const [page, jump] = useState(0);
  if (!enabled || data.status !== 'ready') return <section className="ap-panel ap-stack">
    <h2><MonitorSmartphone size={18}/>设备状态</h2>
    <p>{enabled ? states[data.status] : '应用已停用'}</p>
    <a href={href}>查看监测设置 →</a>
  </section>;
  const { total, recent, offline, faults, devices, covered, firmware, platforms, issues } = data;
  const cards = [
    ['all', MonitorSmartphone, '全部设备', total, '近 90 天上报过'],
    ['online', Wifi, '在线设备', recent, '近 15 分钟有上报'],
    ['offline', WifiOff, '离线设备', offline, '超过 15 分钟未上报'],
    ['fault', CircleAlert, '异常设备', faults, faults === null ? '异常监测未开启' : '最近状态有异常'],
  ];
  const query = text.trim().toLowerCase();
  const matches = devices.filter(d => (filter === 'all' || (filter === 'fault' ? d.fault : filter === 'online' ? d.online : !d.online))
    && (!query || [d.instance, d.platform, label(d.platform), d.version, d.fault, label(d.fault)]
      .some(value => value?.toLowerCase().includes(query))));
  const pages = Math.max(1, Math.ceil(matches.length / size));
  const index = Math.min(page, pages - 1);
  const chips = [{ value: 'all', name: '全部设备' }, ...cards.slice(1).map(([value,,name]) => ({ value, name }))];
  return <>
    <div className="an-tiles an-devices">{cards.map(([key, Icon, name, count, hint]) =>
      <button className="ap-panel" key={key} aria-pressed={filter === key} disabled={count === null}
        onClick={() => { select(key); jump(0); }}>
        <div><Icon size={16}/>{name}</div><strong>{count?.toLocaleString('zh-CN') ?? '—'}</strong><span>{hint}</span>
      </button>)}</div>
    <div className="ap-row ap-muted"><span>在线状态按最近上报时间估算，休眠或后台运行可能显示为离线。异常设备可同时在线或离线。</span>
      <span>最后在线 {time(data.lastSeen)}</span></div>
    {covered < total && <p className="ap-note warning">明细和分布覆盖最近 {covered} 台，上方总数包含全部 {total} 台。</p>}
    <section className="ap-panel ap-stack">
      <div className="ap-row">
        <h2><MonitorSmartphone size={18}/>设备明细 <span className="ap-tag">{chips.find(c => c.value === filter).name} · {matches.length}</span></h2>
        <input type="search" value={text} aria-label="搜索设备" placeholder="搜索标识、平台、版本或异常码"
          onChange={e => { search(e.target.value); jump(0); }}/>
      </div>
      {matches.length ? <div className="an-equipment">
        <div className="an-device-row ap-muted" aria-hidden="true">
          <span>平台 / 设备标识</span><span>状态</span><span>固件 / 应用版本</span><span>最近异常</span><span>最后在线时间</span>
        </div>
        {matches.slice(index * size, index * size + size).map(row => <div className="an-device-row" key={row.instance}>
          <div><b>{label(row.platform)}</b><small>{row.instance}</small></div>
          <span className="ap-tag" data-tone={row.online ? 'good' : ''}>{row.online ? '在线' : '离线'}</span>
          <span>{row.platform === 'esp32' ? '固件 ' : '版本 '}{row.version}</span>
          <span className={row.fault ? 'an-fault' : 'ap-muted'}>{faults == null ? '未监测' : row.fault ? label(row.fault) : '无异常'}</span>
          <span>{time(row.lastSeen)}</span>
        </div>)}
      </div> : <p className="ap-muted">{total ? '没有匹配的设备。' : '等待第一台设备完成认证并上报状态。'}</p>}
      {pages > 1 && <div className="ap-actions"><button className="admin-action" disabled={!index} onClick={() => jump(index - 1)}>上一页</button>
        <span>{index + 1} / {pages}</span><button className="admin-action" disabled={index >= pages - 1} onClick={() => jump(index + 1)}>下一页</button></div>}
    </section>
    <section className="ap-panel ap-stack">
      <h2><Cpu size={18}/>设备与固件分布</h2>
      <div className="ap-grid">
        <Ranking rows={platforms} total={covered} title="设备平台"/>
        <Ranking rows={firmware} total={devices.filter(d => d.platform === 'esp32').length} title="固件版本 · ESP32 前 10 项"/>
      </div>
      {issues.length > 0 && <Ranking rows={issues} total={faults} title="异常类型 · 前 10 项"/>}
    </section>
  </>;
}
