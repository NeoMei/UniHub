import React, { useEffect, useState } from 'react';
import { apiRequest } from '../lib/api.js';
import './admin-apps-pricing.css';

const base = '/api/admin/apps';
const steps = ['基础信息与回调白名单', '一次性签发 Client Secret', '授权应用商品运营', '联调代码与上线清单'];
const blank = { name: '', description: '', enabled: true, redirectUris: [] };
const errors = {
  app_forbidden: '需要平台管理员权限。',
  app_not_found: '找不到该应用，可能已被删除。',
  app_or_user_not_found: '找不到该应用或用户，请核对 UniHub 用户 ID 或邮箱。',
  ambiguous_operator_email: '多个用户使用此邮箱，请输入要授权的 UniHub 用户 ID。',
  invalid_operator_email: '请输入有效邮箱。',
  invalid_app: '请核对应用设置或 UniHub 用户 ID。',
};
const deleteBlockLabels = {
  configured_device_app: '当前服务配置为原生/设备端接入应用',
  must_disable_first: '应用仍处于启用状态（请先设为“停用”并保存）',
  orders_or_subscriptions: '存在历史订单或订阅记录',
  billing_ledger: '存在积分账本或结算记录',
  enterprise_seats: '存在企业席位或用量记录',
  referenced_records: '存在关联账务记录',
};

function formatDeleteReasons(reasons) {
  const labels = (Array.isArray(reasons) ? reasons : [])
    .map(code => deleteBlockLabels[code] || code)
    .filter(Boolean);
  return labels.length ? labels.join('、') : '存在关联账务记录';
}

function deleteGuideText(app) {
  if (app.canDelete) {
    return app.enabled
      ? '该应用尚无配置与账务记录，可直接彻底删除。'
      : '该应用已停用且无历史订单、订阅与积分账本记录，彻底删除将一并清理其商品草稿、未关联订单的版本快照、API Key 与登录授权记录。';
  }
  const reasons = Array.isArray(app.deleteBlockReasons) ? app.deleteBlockReasons : [];
  if (reasons.length === 1 && reasons[0] === 'must_disable_first') {
    return '不可删除：应用仍处于启用状态。请先在上方将应用状态设为“停用”并保存基础配置后，即可彻底删除。';
  }
  return `不可删除：${formatDeleteReasons(reasons)}。含历史订单、账本或内置设备端绑定的应用仅支持设为“停用”。`;
}

function errorText(error) {
  if (error.code === 'app_in_use') {
    const reasons = error.data?.reasons;
    if (Array.isArray(reasons) && reasons.length === 1 && reasons[0] === 'must_disable_first') {
      return '请先将应用状态设为“停用”并保存后，再执行删除。';
    }
    return `该应用不可删除（${formatDeleteReasons(reasons)}），如需下线请将应用状态设为“停用”。`;
  }
  return errors[error.code] || `请求失败（${error.message}）。`;
}

function useRead(path) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState({});
  useEffect(() => {
    let current = true;
    setResult({});
    apiRequest(path).then(({ data }) => { if (current) setResult({ data }); })
      .catch(error => { if (current) setResult({ error: errorText(error) }); });
    return () => { current = false; };
  }, [path, attempt]);
  return { ...result, retry: () => setAttempt(n => n + 1) };
}

function ReadState({ query }) {
  return query.error
    ? <div className="ap-note error" role="alert">{query.error} <button className="admin-action" onClick={query.retry}>重试</button></div>
    : <p className="admin-empty" role="status">正在读取…</p>;
}

// Keep the accepted URI literal intact for the server's exact whitelist comparison.
function redirectError(value) {
  if (new TextEncoder().encode(value).length > 1024) return '超过 1024 字节';
  if (/[\s\u0000-\u001f\u007f\\#]/u.test(value)) return '包含空白、控制符、反斜线或片段';
  if (!/^https?:\/\//i.test(value)) return '必须使用 HTTPS 或本机回环 HTTP';
  try {
    const url = new URL(value);
    if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return 'HTTP 仅限回环地址';
    if (url.username || url.password) return '不能包含用户名或密码';
    if (url.searchParams.has('code') || url.searchParams.has('state')) return '不能预设 code 或 state';
    return '';
  } catch { return '地址格式有误'; }
}

function SettingsForm({ initial, creating, busy, onSave, onCancel }) {
  const [name, setName] = useState(initial.name);
  const [description, setDescription] = useState(initial.description || '');
  const [enabled, setEnabled] = useState(initial.enabled);
  const [lines, setLines] = useState(initial.redirectUris.join('\n'));
  const uris = lines.split('\n').filter(line => line !== '');
  const reasons = uris.map(redirectError);
  const valid = name.trim() && !name.includes('\0') && !description.includes('\0') &&
    uris.length > 0 && uris.length <= 20 && reasons.every(reason => !reason);
  const invalidates = !creating && ((initial.enabled && !enabled) || initial.redirectUris.some(uri => !uris.includes(uri)));
  function submit(event) {
    event.preventDefault();
    if (!valid || busy || (invalidates && !window.confirm('保存后，关联未使用的登录码将立即失效。确认保存？'))) return;
    onSave({ name: name.trim(), description: description.trim(), enabled, redirectUris: uris });
  }
  return <form onSubmit={submit} className="ap-stack">
    <fieldset disabled={busy} className="ap-stack">
      <div className="ap-grid">
        <label className="admin-field"><span>应用名称 *</span><input required maxLength={160} value={name} onChange={e => setName(e.target.value)} /></label>
        <label className="admin-field"><span>{creating ? '初始状态' : '应用状态'}</span>
          <select value={String(enabled)} onChange={e => setEnabled(e.target.value === 'true')}>
            <option value="true">启用 · 允许登录交接</option><option value="false">停用 · 暂停登录交接</option>
          </select>
        </label>
      </div>
      <label className="admin-field"><span>应用简介（运营备注）</span><input maxLength={500} value={description} onChange={e => setDescription(e.target.value)} /></label>
      <label className="admin-field"><span>回调白名单（每行一条，1–20 条，逐字匹配）*</span>
        <textarea required rows={3} className="ap-mono" value={lines} onChange={e => setLines(e.target.value)} spellCheck={false} />
      </label>
      <ul className="ap-checks" aria-live="polite">
        {uris.map((uri, i) => <li key={i} className={reasons[i] ? 'ap-error' : 'ap-success'}>{reasons[i] ? '✗' : '✓'} <code>{uri}</code> {reasons[i]}</li>)}
        {(!uris.length || uris.length > 20) && <li>请填写 1–20 条回调地址。</li>}
      </ul>
      <p className="ap-note">仅允许 HTTPS 或回环 HTTP。回调中禁止用户名、密码、片段及预设 code、state 参数。</p>
      {invalidates && <p className="ap-note warning" role="status">停用应用或移除回调地址，关联未使用的登录码将立即失效。</p>}
      <div className="ap-actions end">
        {onCancel && <button type="button" className="admin-action" onClick={onCancel}>取消</button>}
        <button className="admin-action primary" disabled={!valid || busy}>{busy ? '保存中…' : creating ? '创建应用并签发凭证 →' : '保存基础配置'}</button>
      </div>
    </fieldset>
  </form>;
}

function Secret({ app, secret, next, onDone }) {
  const [confirmed, setConfirmed] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (confirmed) return;
    const warn = event => { event.preventDefault(); event.returnValue = ''; };
    // Internal links use pushState, so they do not raise beforeunload.
    const guardLink = event => {
      if (!event.target.closest?.('a[href]') || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      event.stopPropagation();
      setMessage('请先安全交付凭证并勾选确认。');
    };
    document.addEventListener('click', guardLink, true);
    window.addEventListener('beforeunload', warn);
    return () => {
      document.removeEventListener('click', guardLink, true);
      window.removeEventListener('beforeunload', warn);
    };
  }, [confirmed]);
  async function copy(value, label) {
    try { await navigator.clipboard.writeText(value); setMessage(`已复制${label}。`); }
    catch { setMessage('复制失败，请选中下方文本手动复制。'); }
  }
  return <section className="ap-panel ap-stack" aria-label="一次性凭证">
    <div className="ap-note warning"><strong>Client Secret 仅在此处展示一次</strong><p>供应用后端使用 HTTP Basic 调用 /api/apps/login/exchange 换取用户 ID。请将凭证交给接入应用后端团队。</p></div>
    <div className="ap-inset ap-stack"><strong>{app.name}</strong>
      {[[ 'app_id', app.id, '应用 ID' ], [ 'clientSecret', secret, '密钥' ]].map(([key, value, label]) => <div key={key} className="ap-row">
        <div>{key} <code>{value}</code></div><button className="admin-action" onClick={() => copy(value, label)}>复制{label}</button>
      </div>)}
    </div>
    {message && <p role="status">{message}</p>}
    <label className="ap-check"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />我已安全交付应用凭证，知悉离开本步后无法再查看明文。</label>
    <div className="ap-actions end"><button className="admin-action primary" disabled={!confirmed} onClick={onDone}>{next}</button></div>
  </section>;
}

function Operators({ appId, csrf, onCount }) {
  const path = `${base}/${appId}/operators`;
  const query = useRead(path);
  const [identifier, setIdentifier] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const operators = query.data?.operators;
  useEffect(() => { onCount?.(busy ? undefined : operators?.length); }, [busy, operators, onCount]);
  async function edit(removeId) {
    setBusy(true);
    setError('');
    try {
      const value = identifier.trim();
      if (removeId) await apiRequest(`${path}/${removeId}`, { method: 'DELETE', csrf });
      else if (value.includes('@')) await apiRequest(path, { method: 'POST', body: { email: value }, csrf });
      else await apiRequest(`${path}/${encodeURIComponent(value)}`, { method: 'PUT', csrf });
      setIdentifier('');
      query.retry();
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }
  return <section className="ap-panel ap-stack">
    <h2>单应用商品运营授权</h2>
    <p className="ap-muted">获授权人员可维护该应用的个人版、企业版商品卡与模型售价。</p>
    <form className="ap-actions" onSubmit={e => { e.preventDefault(); if (identifier.trim() && !busy) edit(); }}>
      <label className="admin-field ap-grow"><span>UniHub 用户 ID 或邮箱</span><input value={identifier} onChange={e => setIdentifier(e.target.value)} maxLength={320} required /></label>
      <button className="admin-action" disabled={!identifier.trim() || busy || !operators}>+ 添加运营人员</button>
    </form>
    {error && <p className="ap-error" role="alert">{error}</p>}
    {operators ? (operators.length ? <ul className="ap-operators">{operators.map(op => <li key={op.id} className="ap-row">
      <span><strong>{op.name}</strong> {op.email} <code>{op.id}</code></span>
      <button className="admin-action danger" disabled={busy} onClick={() => edit(op.id)}>移除<span className="sr-only"> {op.name || op.id}</span></button>
    </li>)}</ul> : <p className="ap-inset">暂未指派运营人员，平台管理员可以维护此应用。</p>) : <ReadState query={query} />}
  </section>;
}

function ProductLink({ appId, onNavigate }) {
  const href = `/admin/apps/${encodeURIComponent(appId)}/products`;
  return <a className="admin-action primary" href={href} onClick={e => {
    if (onNavigate && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) { e.preventDefault(); onNavigate(href); }
  }}>商品与定价发布 →</a>;
}

function Integration({ app, count, onNavigate, onBack }) {
  const uri = app.redirectUris[0];
  const origin = window.location.origin;
  const params = new URLSearchParams({ app_id: app.id, redirect_uri: uri, state: '<random_csrf_state>' });
  const login = `${origin}/login?${params}`;
  const json = JSON.stringify({ code: '<callback_code>', redirectUri: uri }).replaceAll("'", "'\\''");
  const exchange = [
    `curl -X POST '${origin}/api/apps/login/exchange'`,
    `  -u '${app.id}:<CLIENT_SECRET>'`,
    "  -H 'Content-Type: application/json'",
    `  -d '${json}'`,
  ].join(' \\\n');
  return <section className="ap-panel ap-stack">
    <h2>{app.name} · 联调代码</h2>
    <div className="ap-grid">{[['发起登录交接（每次生成随机 state）', login], ['后端 HTTP Basic 换码（2 分钟内一次有效）', exchange]].map(([title, code]) => <div key={title} className="ap-stack"><h3>{title}</h3><pre>{code}</pre></div>)}</div>
    <div className="ap-inset ap-stack"><h3>应用上线就绪清单</h3><ul className="ap-checks">
      <li>✓ 已登记 {app.redirectUris.length} 条回调地址</li><li>✓ 已确认交付 Client Secret</li>
      <li>{count ? `✓ 已指派 ${count} 名应用运营` : '○ 尚未单独指派运营'}</li>
      <li>○ 请核对个人版、企业版的商品和模型定价版本</li></ul></div>
    <div className="ap-actions end"><button className="admin-action" onClick={onBack}>返回应用列表</button><ProductLink appId={app.id} onNavigate={onNavigate} /></div>
  </section>;
}

function Wizard({ session, onNavigate, onBack }) {
  const [step, setStep] = useState(0);
  const [app, setApp] = useState(null);
  const [secret, setSecret] = useState('');
  const [count, setCount] = useState(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function create(body) {
    setBusy(true); setError('');
    try {
      const { data } = await apiRequest(base, { method: 'POST', csrf: session.csrf, body });
      setApp(data.app); setSecret(data.clientSecret); setStep(1);
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  return <div className="ap-stack">
    <header className="ap-row"><h1 className="admin-title">登记新接入应用</h1>
      {step !== 1 && <button disabled={busy} className="admin-action" onClick={onBack}>← 返回应用列表</button>}
    </header>
    <ol className="ap-steps">{steps.map((name, i) => <li key={name} aria-current={i === step ? 'step' : undefined} data-done={i < step}>{['①', '②', '③', '④'][i]} {name}</li>)}</ol>
    {error && <p className="ap-note error" role="alert">{error}</p>}
    {step === 0 && <div className="ap-panel"><SettingsForm creating initial={blank} busy={busy} onCancel={onBack} onSave={create} /></div>}
    {step === 1 && <Secret app={app} secret={secret} next="下一步 · 指派应用运营 →" onDone={() => { setSecret(''); setStep(2); }} />}
    {step === 2 && <><Operators appId={app.id} csrf={session.csrf} onCount={setCount} />
      <div className="ap-actions end"><button className="admin-action primary" disabled={count === undefined} onClick={() => setStep(3)}>下一步 · 生成联调代码与上线清单 →</button></div></>}
    {step === 3 && <Integration app={app} count={count} onNavigate={onNavigate} onBack={onBack} />}
  </div>;
}

function CallbackTester({ app }) {
  const [value, setValue] = useState(app.redirectUris[0] || '');
  const [tested, setTested] = useState(false);
  const reason = redirectError(value);
  const allowed = app.redirectUris.includes(value);
  return <section className="ap-panel ap-stack"><h2>回调白名单模拟检测</h2>
    <form className="ap-actions" onSubmit={e => { e.preventDefault(); setTested(true); }}>
      <label className="admin-field ap-grow"><span>待测回调 URL</span><input value={value} onChange={e => { setValue(e.target.value); setTested(false); }} /></label>
      <button className="admin-action">检测</button>
    </form>
    {tested && <p role="status" className={reason || !allowed || !app.enabled ? 'ap-error' : 'ap-success'}>{reason || (!allowed ? '格式合规，但未匹配已保存的白名单。' : app.enabled ? '格式合规，与已保存的白名单逐字匹配。' : '白名单已匹配，应用处于停用状态。')}</p>}
  </section>;
}

function Detail({ entry, session, onBack, onDeleted, onNavigate }) {
  const path = `${base}/${entry.id}`;
  const query = useRead(path);
  const [updated, setUpdated] = useState(null);
  const app = updated || query.data?.app;
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  async function change(body) {
    if (!body && !window.confirm('轮换后旧 Client Secret 将立即失效。确认轮换？')) return;
    setBusy(true); setMessage(''); setError('');
    try {
      if (body) {
        const { data } = await apiRequest(path, { method: 'PUT', csrf: session.csrf, body });
        setUpdated(data.app); setMessage('已保存应用配置。');
      } else {
        const { data } = await apiRequest(`${path}/rotate-secret`, { method: 'POST', csrf: session.csrf, body: {} });
        setSecret(data.clientSecret);
      }
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  }
  async function remove() {
    if (!app?.canDelete || busy) return;
    if (!window.confirm(`确认彻底删除应用“${app.name}”（${app.id}）？将一并清理该应用的商品草稿、未关联订单的版本快照、API Key 与授权记录，此操作不可恢复。`)) return;
    setBusy(true); setMessage(''); setError('');
    try {
      await apiRequest(path, { method: 'DELETE', csrf: session.csrf });
      if (onDeleted) onDeleted(app.name);
      else onBack();
    } catch (e) {
      setError(errorText(e));
      if (e.code === 'app_in_use') { setUpdated(null); query.retry(); }
    } finally { setBusy(false); }
  }
  if (!app) return <><button className="admin-action" onClick={onBack}>← 返回列表</button><ReadState query={query} /></>;
  return <div className="ap-stack">
    <header className="ap-row"><div><h1 className="admin-title">{app.name} · 应用接入配置</h1>
      <p className="ap-muted"><code>{app.id}</code> · {app.enabled ? '启用中' : '已停用'} · 已发布 {entry.publishedVersionCount} 个商品版本</p></div>
      {!secret && !busy && <div className="ap-actions"><button className="admin-action" onClick={onBack}>← 返回列表</button><ProductLink appId={app.id} onNavigate={onNavigate} /></div>}
    </header>
    {error && <p className="ap-note error" role="alert">{error}</p>}
    {message && <p className="ap-success" role="status">{message}</p>}
    {secret ? <Secret app={app} secret={secret} next="完成交付" onDone={() => setSecret('')} /> :
      <div className="ap-grid">
        <section className="ap-panel ap-stack"><h2>基础配置与回调白名单</h2>
          <SettingsForm key={JSON.stringify(app)} initial={app} busy={busy} onSave={change} />
          <div className="ap-divider ap-stack-small">
            <div className="ap-actions">
              <button className="admin-action" disabled={busy} onClick={() => change(null)}>轮换 Client Secret</button>
              <button className="admin-action danger" disabled={busy || !app.canDelete} onClick={remove}>删除应用</button>
            </div>
            <p className="ap-muted">{deleteGuideText(app)}</p>
          </div>
        </section>
        <div className="ap-stack"><Operators appId={app.id} csrf={session.csrf} /><CallbackTester app={app} /></div>
      </div>}
  </div>;
}

function Registry({ onCreate, onDetail, onNavigate }) {
  const query = useRead(base);
  return <div className="ap-stack">
    <header className="ap-row"><div><h1 className="admin-title">接入应用管理</h1><p className="ap-muted">登记应用与回调白名单，签发凭证，指派单应用商品运营。</p></div>
      <button className="admin-action primary" onClick={onCreate}>+ 登记新接入应用</button>
    </header>
    {!query.data ? <ReadState query={query} /> : query.data.apps.length === 0 ? <p className="admin-empty">尚未登记接入应用。</p> :
      <div className="ap-grid">{query.data.apps.map(app => <article className="ap-panel ap-stack" key={app.id}>
        <div className="ap-row"><h2>{app.name}</h2><span className="ap-tag" data-tone={app.enabled ? 'good' : 'warn'}>{app.enabled ? '已启用' : '已停用'}</span></div>
        {app.description && <p className="ap-muted">{app.description}</p>}
        <dl className="ap-inset ap-facts"><dt>app_id</dt><dd><code>{app.id}</code></dd>
          <dt>回调地址 ({app.redirectUris.length})</dt><dd><code>{app.redirectUris[0] || '—'}</code></dd>
          <dt>应用运营</dt><dd>{app.operatorCount ? `${app.operatorCount} 人` : '仅平台管理员'}</dd></dl>
        <div className="ap-actions"><span className="ap-tag" data-tone="good">✓ 凭证已签发</span><span className="ap-tag" data-tone={app.publishedVersionCount ? 'good' : 'warn'}>{app.publishedVersionCount ? `已发布 ${app.publishedVersionCount} 个商品版本` : '待发布商品版本'}</span></div>
        <div className="ap-actions"><button className="admin-action" onClick={() => onDetail(app)}>配置 / 运营 / 联调</button>
          {query.data.canManageMonitoring && <>
            <a className="admin-action primary" href={`/admin/apps/${app.id}/analytics`}>数据分析</a>
            <a className="admin-action" href={`/admin/apps/${app.id}/monitoring`}>访问与运行监测</a>
          </>}
          <ProductLink appId={app.id} onNavigate={onNavigate} /></div>
      </article>)}</div>}
  </div>;
}

export function AdminApplicationsPage({ session, onNavigate }) {
  const [view, setView] = useState('list');
  const [entry, setEntry] = useState(null);
  const [notice, setNotice] = useState('');
  if (!session?.isPlatformOperator) return <p className="admin-empty" role="alert">接入应用管理仅向平台管理员开放。</p>;
  const back = () => { setEntry(null); setView('list'); };
  return <div className={'admin-page admin-ap ap-stack' + (view === 'list' ? ' mon-registry' : '')}>
    {notice && view === 'list' && <p className="ap-note good" role="status">{notice}</p>}
    {view === 'list' && <Registry onCreate={() => { setNotice(''); setView('wizard'); }} onDetail={app => { setNotice(''); setEntry(app); setView('detail'); }} onNavigate={onNavigate} />}
    {view === 'wizard' && <Wizard session={session} onNavigate={onNavigate} onBack={back} />}
    {view === 'detail' && <Detail entry={entry} session={session} onNavigate={onNavigate} onBack={back} onDeleted={name => { setNotice(`已彻底删除应用“${name}”。`); back(); }} />}
  </div>;
}
