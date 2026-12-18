import React, { useState } from 'react';
import { ChartNoAxesCombined } from 'lucide-react';

const labels = { authorized: '首次授权', active: '日活跃安装', fresh: '安装激活', starts: '启动次数', seconds: '使用时长（秒）', pv: '浏览量', uv: '独立访客' };
const short = date => date.slice(5).replace('-', '/');
const format = n => n.toLocaleString('zh-CN');

function Timeline({ rows, series }) {
  const [selected, setSelected] = useState(rows.length - 1);
  const index = Math.min(selected, rows.length - 1);
  const values = rows.map(row => row[series]);
  const interval = Math.max(1, Math.ceil(Math.max(...values) / 4));
  const x = i => i / (rows.length - 1) * 720;
  const y = i => 176 - values[i] * 42 / interval;
  const line = values.map((_, i) => `${x(i)},${y(i)}`).join(' ');
  const inspect = event => {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    setSelected(Math.round(Math.min(1, Math.max(0, (event.clientX - left) / width)) * (rows.length - 1)));
  };
  return <>
    <div className="ap-row an-cursor"><span>{rows[index].date}　{labels[series]} <b>{format(values[index])}</b></span>
      <span className="ap-muted">峰值 {format(Math.max(...values))}</span></div>
    <div className="an-graph">
      <div className="an-ticks">{[4, 3, 2, 1, 0].map(t => <span key={t}>{format(t * interval)}</span>)}</div>
      <svg viewBox="0 0 720 184" preserveAspectRatio="none" role="slider" tabIndex={0}
        onPointerMove={inspect} onPointerDown={inspect} aria-label={labels[series] + '逐日趋势'}
        aria-valuemin={1} aria-valuemax={rows.length} aria-valuenow={index + 1}
        aria-valuetext={rows[index].date + ' ' + values[index]}
        onKeyDown={event => {
          const next = { ArrowLeft: index - 1, ArrowRight: index + 1, ArrowUp: index + 1,
            ArrowDown: index - 1, Home: 0, End: rows.length - 1 }[event.key];
          if (Number.isInteger(next)) {
            event.preventDefault();
            setSelected(Math.max(0, Math.min(rows.length - 1, next)));
          }
        }}>
        <defs><linearGradient id="trend-fill" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#068785" stopOpacity=".23"/><stop offset="1" stopColor="#068785" stopOpacity=".015"/>
        </linearGradient></defs>
        {[8, 50, 92, 134, 176].map(t => <line key={t} x1="0" x2="720" y1={t} y2={t} stroke="#d7e6e7" strokeDasharray="4 4"/>)}
        <polygon points={`0,176 ${line} 720,176`} fill="url(#trend-fill)"/>
        <polyline points={line} fill="none" stroke="#087b79" strokeWidth="2.4" strokeLinejoin="round" vectorEffect="non-scaling-stroke"/>
        <line x1={x(index)} x2={x(index)} y1="8" y2="176" stroke="#087b79" strokeDasharray="4 4"/>
        <circle cx={x(index)} cy={y(index)} r="5" fill="#087b79" stroke="white" strokeWidth="2"/>
      </svg>
      <div className="an-dates">{[0, 1, 2, 3, 4].map(i =>
        <span key={i}>{short(rows[Math.round((rows.length - 1) * i / 4)].date)}</span>)}</div>
    </div>
  </>;
}

export function AnalyticsTrend({ accounts, result, web }) {
  const [selected, choose] = useState(null);
  const columns = !result ? ['authorized'] : web ? (result.countsOnly ? ['pv'] : ['pv','uv'])
    : ['active','fresh','starts', ...(result.totals.intervals ? ['seconds'] : []), 'authorized'];
  const fallback = !result ? 'authorized' : web ? 'pv' : 'active';
  const key = columns.includes(selected) ? selected : fallback;
  const rows = accounts.daily.map(({ date, count }, i) => ({ date, authorized: count, ...result?.daily[i] }));
  return <section className="ap-panel ap-stack an-trend">
    <div className="ap-row"><h2><ChartNoAxesCombined size={18}/>每日趋势</h2>
      {result ? <select aria-label="趋势指标" value={key} onChange={e => choose(e.target.value)}>
        {columns.map(k => <option key={k} value={k}>{labels[k]}</option>)}
      </select> : <span className="ap-tag">首次授权账号</span>}
    </div>
    <Timeline key={rows.length + key} rows={rows} series={key}/>
    <details><summary>逐日明细</summary><div className="ap-table-scroll">
      <table><thead><tr><th>日期</th>{columns.map(k => <th key={k}>{labels[k]}</th>)}</tr></thead>
        <tbody>{rows.slice().reverse().map(row => <tr key={row.date}><td>{row.date}</td>
          {columns.map(k => <td key={k}>{format(row[k])}</td>)}</tr>)}</tbody></table>
    </div></details>
  </section>;
}
