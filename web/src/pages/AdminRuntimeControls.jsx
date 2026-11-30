import React, { useEffect, useState } from 'react';
import { apiRequest, formatDateTime } from '../lib/api.js';

const runtimePath = '/api/admin/integrations/runtime';
const checkNames = {
  identity: '订单与两次回执的发票标识', customer: '请求绑定的订单账户', oneOff: '一次性账单',
  skipPsp: '请求跳过支付服务商扣款', amount: '回执与订单实付金额', currency: '账单币种', payment: '已付款回写',
};
const sampleLabels = {
  no_sample: '本区暂无已同步样张。', verified: '样张核对通过', incomplete: '样张证据不完整', mismatch: '样张核对发现差异',
};
const errorMessages = {
  invalid_proxy_display_domain: '请输入实际运营域名或 HTTPS 根地址。保留的示例域名无法用于对客展示。',
  lago_configuration_missing: '请先在部署环境配置 Lago API 端点和密钥。',
  lago_configuration_unverified: 'Lago 鉴权探测未通过，请核对部署端点、密钥和网络。',
  operator_required: '需要平台管理员权限。',
};

function SampleResult({ sample }) {
  if (!sample) return null;
  return <div className="ops-inset" role="status">
    <strong>{sampleLabels[sample.status]}</strong>
    {sample.checks && <>
      <p>订单 {sample.orderId} · 同步于 {formatDateTime(sample.syncedAt)}</p>
      <ul>{Object.entries(checkNames).map(([key, name]) =>
        <li key={key}>{name} · {sample.checks[key] === true ? '通过' : sample.checks[key] === false ? '不符' : '缺少记录'}</li>
      )}</ul>
    </>}
  </div>;
}

export function AdminRuntimeControls({ session, onSaved }) {
  const [controls, setControls] = useState(null);
  const [domain, setDomain] = useState('');
  const [busy, setBusy] = useState('');
  const [feedback, setFeedback] = useState(null);
  const [sample, setSample] = useState(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let active = true;
    setFeedback(null);
    apiRequest(runtimePath).then(({ data }) => {
      if (!active) return;
      setControls(data);
      setDomain(data.proxy.origin ?? '');
    }).catch(() => {
      if (active) setFeedback({ error: true, text: '读取运行配置失败。' });
    });
    return () => { active = false; };
  }, [reload]);

  async function perform(action) {
    if (busy) return;
    setBusy(action);
    setFeedback(null);
    try {
      if (action === 'sample') {
        setSample(null);
        const { data } = await apiRequest(runtimePath + '/lago/sample');
        setSample(data);
      } else {
        const changeLago = action === 'lago';
        const { data } = await apiRequest(runtimePath + '/' + action, {
          method: 'PUT', csrf: session.csrf,
          body: changeLago ? { enabled: !controls.lago.enabled } : { domain: domain.trim() },
        });
        setControls(data);
        if (!changeLago) setDomain(data.proxy.origin);
        setFeedback({ text: changeLago
          ? (data.lago.enabled ? 'Lago 鉴权通过，已启用异步出账。' : '已停用 Lago 异步出账。')
          : '展示地址已保存，可在 API Key 页面和接入文档查看。' });
        onSaved?.();
      }
    } catch (error) {
      setFeedback({ error: true, text: errorMessages[error.code] ?? '请求失败，请刷新后重试。' });
    } finally { setBusy(''); }
  }

  return <section className="ops-panel">
    <div className="ops-panel-head"><h2>非密钥运行配置</h2></div>
    {feedback && <p className={'ops-feedback' + (feedback.error ? ' warn' : '')} role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
    {!controls ? <div className="ops-pad">{feedback
      ? <button type="button" className="admin-action" onClick={() => setReload(r => r + 1)}>重新读取</button>
      : '正在读取配置…'}</div> : <>
      <form className="ops-pad" onSubmit={event => { event.preventDefault(); perform('proxy'); }}>
        <label className="admin-field"><span>对客反代展示域名</span>
          <input value={domain} onChange={event => setDomain(event.target.value)} required maxLength={300} placeholder="HTTPS 根地址" />
        </label>
        <p>当前展示地址 · {controls.proxy.origin ?? '未配置'}（{controls.proxy.overridden ? '运行配置' : '部署默认'}）</p>
        <button type="submit" className="admin-action" disabled={Boolean(busy) || !domain.trim() || domain.trim() === controls.proxy.origin}>
          {busy === 'proxy' ? '正在保存…' : '保存展示域名'}
        </button>
      </form>
      <div className="ops-subhead">Lago 异步出账</div>
      <div className="ops-row"><div>
        <strong>{controls.lago.enabled ? '已启用' : '已停用'}</strong>
        <p>{controls.lago.overridden ? '使用运行配置' : '使用部署默认'} · 部署开关{controls.lago.deploymentEnabled ? '开启' : '关闭'}</p>
        {!controls.lago.configured && <p>Lago API 端点或密钥尚未配置完整。</p>}
      </div><button type="button" className="admin-action" disabled={Boolean(busy) || !controls.lago.configured}
        onClick={() => perform('lago')}>{busy === 'lago' ? '正在更新…' : controls.lago.enabled ? '停用 Lago' : '验证并启用 Lago'}</button></div>
      <div className="ops-row"><div><strong>开源版账单样张</strong>
        <p>只读核对本区最近一次成功同步的订单、一次性出账请求和付款回执。</p>
      </div><button type="button" className="admin-action" disabled={Boolean(busy)} onClick={() => perform('sample')}>
        {busy === 'sample' ? '正在核对…' : '检查最近已同步样张'}</button></div>
      <SampleResult sample={sample} />
    </>}
  </section>;
}
