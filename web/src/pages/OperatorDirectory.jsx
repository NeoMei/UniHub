import React, { useState } from 'react';
import { apiRequest, ROLE_LABELS } from '../lib/api.js';
import { AdminField, AdminSelect } from '../components/AdminControls.jsx';
import { Header, Link, Panel, PlatformPage, ReadState, useRead } from './AdminOperations.jsx';
import './admin-apps-pricing.css';

const base = '/api/admin/operations';
const parent = '/admin/integrations/subsystems';
const hasUsers = data => typeof data.hasNext === 'boolean' && Array.isArray(data.users)
  && data.users.every(user => Array.isArray(user?.memberships) && Array.isArray(user.operatorAppIds));
const hasApps = data => Array.isArray(data.apps);
const hasOrgs = data => Array.isArray(data.organizations) && Number.isInteger(data.unavailableCount);
const hasInvoices = data => Array.isArray(data.invoices) && Number.isInteger(data.total) && typeof data.hasNext === 'boolean';
const statusLabels = { draft: '草稿', finalized: '已定稿', generating: '生成中', voided: '已作废',
  pending: '待付款', succeeded: '已付款', failed: '付款失败' };

function Pager({ page, setPage, hasNext }) {
  return <div className="ops-actions ops-pad">
    <button className="admin-action" disabled={page === 1} onClick={() => setPage(page - 1)}>上一页</button>
    <span>第 {page} 页</span>
    <button className="admin-action" disabled={!hasNext} onClick={() => setPage(page + 1)}>下一页</button>
  </div>;
}

function GrantEditor({ user, csrf, onSaved }) {
  const apps = useRead('/api/admin/apps', hasApps);
  const [appId, setAppId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const granted = new Set(user.operatorAppIds);
  const available = apps.data?.apps.filter(app => !granted.has(app.id)) ?? [];
  async function change(app, method) {
    setBusy(true);
    setError('');
    try {
      await apiRequest(`/api/admin/apps/${app.id}/operators/${user.id}`, { method, csrf });
      onSaved(method === 'PUT' ? `已授予「${app.name}」运营权限。` : `已撤销「${app.name}」运营权限。`);
    } catch {
      setError('授权更新失败，请刷新页面后重试。');
    } finally {
      setBusy(false);
    }
  }
  return <div className="ap-inset ap-stack-small">
    <h3>{user.name || user.email || user.id}的应用运营授权</h3>
    <ReadState resource={apps} title="应用">
      {apps.data && <>
        {granted.size ? <ul className="ap-operators">
          {apps.data.apps.filter(app => granted.has(app.id)).map(app => <li key={app.id} className="ap-row">
            <span>{app.name} <code>{app.id}</code></span>
            <button className="admin-action danger" disabled={busy} onClick={() => change(app, 'DELETE')}>撤销授权<span className="sr-only"> {app.name}</span></button>
          </li>)}
        </ul> : <p>尚无应用运营授权。</p>}
        {available.length > 0 && <form className="ap-actions" onSubmit={e => {
          e.preventDefault();
          const app = available.find(item => item.id === appId);
          if (app && !busy) change(app, 'PUT');
        }}>
          <AdminField label="待授权应用"><AdminSelect value={appId} onChange={e => setAppId(e.target.value)} disabled={busy}>
            <option value="">选择应用</option>
            {available.map(app => <option key={app.id} value={app.id}>{app.name} · {app.id}</option>)}
          </AdminSelect></AdminField>
          <button className="admin-action primary" disabled={busy || !appId}>授予运营权限</button>
        </form>}
      </>}
    </ReadState>
    {error && <p className="ap-error" role="alert">{error}</p>}
  </div>;
}

function UserResults({ users, query, page, setPage, csrf }) {
  const [expanded, setExpanded] = useState(null);
  const [notice, setNotice] = useState('');
  return <>
    {notice && <p className="ops-feedback" role="status">{notice}</p>}
    <ReadState resource={users} title={query ? '匹配的用户' : '平台用户'} empty={users.data?.users.length === 0}>
      {users.data && <div className="ap-table-scroll"><table><thead><tr>
        {['用户', '邮箱', 'UniHub 用户 ID', '所属企业与角色', '运营权限', '操作'].map(h => <th key={h}>{h}</th>)}
      </tr></thead><tbody>{users.data.users.map(user => <React.Fragment key={user.id}>
        <tr>
          <td>{user.name || '—'}</td><td>{user.email || '—'}</td><td><code>{user.id}</code></td>
          <td>{user.memberships.length ? <ul>{user.memberships.map(m => <li key={m.id}>{m.name} · {ROLE_LABELS[m.role]}</li>)}</ul> : '未加入企业'}</td>
          <td>{user.platformOperator && <div>全平台管理员</div>}
            {user.operatorApps > 0 ? user.operatorApps + ' 个应用运营授权' : !user.platformOperator && '普通用户'}</td>
          <td><button className="admin-action" aria-expanded={expanded === user.id} onClick={() => {
            setExpanded(expanded === user.id ? null : user.id);
            setNotice('');
          }}>{expanded === user.id ? '收起授权' : '管理授权'}</button></td>
        </tr>
        {expanded === user.id && <tr><td colSpan={6}><GrantEditor user={user} csrf={csrf} onSaved={message => {
          setNotice((user.name || user.email || user.id) + '：' + message);
          users.reload();
        }} /></td></tr>}
      </React.Fragment>)}</tbody></table></div>}
    </ReadState>
    {(users.data?.hasNext || page > 1) && <Pager page={page} setPage={setPage} hasNext={users.data?.hasNext} />}
  </>;
}

function Users({ session, onNavigate }) {
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({ page, q: query });
  const users = useRead(base + '/users?' + params, hasUsers);
  function search(value) {
    setQuery(value.trim());
    setPage(1);
  }
  return <div className="admin-page ops-page admin-ap">
    <Header title="用户管理" description="查看用户的企业身份，并授予或撤销应用运营权限。">
      <Link href={parent} onNavigate={onNavigate}>返回子系统对接</Link>
      <Link href="/admin/apps" onNavigate={onNavigate}>管理应用授权</Link>
    </Header>
    <Panel title="平台用户">
      <form role="search" className="ops-pad ap-actions" onSubmit={e => { e.preventDefault(); search(input); }}>
        <label className="admin-field ap-grow"><span>搜索用户</span>
          <input type="search" placeholder="姓名、邮箱或完整 UniHub 用户 ID" maxLength={320} value={input} onChange={e => setInput(e.target.value)} />
        </label>
        <button className="admin-action primary">搜索</button>
        {(input || query) && <button type="button" className="admin-action" onClick={() => { setInput(''); search(''); }}>清除</button>}
      </form>
      <UserResults key={params.toString()} users={users} query={query} page={page} setPage={setPage} csrf={session.csrf} />
    </Panel>
  </div>;
}

function invoiceAmount(invoice) {
  const format = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: invoice.currency, currencyDisplay: 'code' });
  const digits = format.resolvedOptions().maximumFractionDigits;
  const raw = String(Math.abs(invoice.totalMinor)).padStart(digits + 1, '0');
  const decimal = digits ? raw.slice(0, -digits) + '.' + raw.slice(-digits) : raw;
  return format.format((invoice.totalMinor < 0 ? '-' : '') + decimal);
}

function Invoices({ org }) {
  const [page, setPage] = useState(1);
  const resource = useRead(base + '/lago/organizations/' + encodeURIComponent(org.id) + '/invoices?page=' + page, hasInvoices);
  return <Panel title={org.name + ' · 发票'} action={<button className="admin-action" onClick={resource.reload} disabled={resource.loading}>刷新发票</button>}
    note={resource.data && ('共 ' + resource.data.total + ' 张')}>
    <ReadState resource={resource} title="发票" empty={resource.data?.invoices.length === 0}>
      {resource.data && <div className="ap-table-scroll"><table><thead><tr>{['发票号', '开票日期', '总金额', '发票状态', '付款状态'].map(h => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>{resource.data.invoices.map(i => <tr key={i.id}><td>{i.number || '—'}</td><td>{i.issued || '—'}</td><td>{invoiceAmount(i)}</td>
          <td>{statusLabels[i.status] ?? i.status}</td><td>{statusLabels[i.payment] ?? i.payment}</td></tr>)}</tbody></table></div>}
    </ReadState>
    {(resource.data || page > 1) && <Pager page={page} setPage={setPage} hasNext={resource.data?.hasNext} />}
  </Panel>;
}

function Billing({ onNavigate }) {
  const resource = useRead(base + '/lago/organizations', hasOrgs);
  const [selected, setSelected] = useState('');
  const orgs = resource.data?.organizations ?? [];
  const org = orgs.find(item => item.id === selected) ?? orgs[0];
  return <div className="admin-page ops-page admin-ap">
    <Header title="Lago 组织账单" description="使用 UniHub 管理员身份查看已接入组织的实时发票。">
      <Link href={parent} onNavigate={onNavigate}>返回子系统对接</Link>
      <Link href="/admin/reconciliation" onNavigate={onNavigate}>出账队列与重试</Link>
    </Header>
    <Panel title="账单组织" action={<button className="admin-action" onClick={resource.reload} disabled={resource.loading}>刷新组织</button>}>
      <ReadState resource={resource} title="组织">
        {resource.data?.unavailableCount > 0 && <p className="ops-state" role="alert">{resource.data.unavailableCount} 个组织连接失败，请核对服务端凭据后刷新。</p>}
        {org ? <div className="ops-pad"><AdminField label="Lago 组织"><AdminSelect value={org.id} onChange={e => setSelected(e.target.value)}>
          {orgs.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}</AdminSelect></AdminField></div>
          : resource.data?.unavailableCount === 0 && <p className="ops-state">尚未配置可读取发票的 Lago 组织。</p>}
      </ReadState>
    </Panel>
    {org && <Invoices key={org.id} org={org} />}
  </div>;
}

export function OperatorUsersPage(props) {
  return <PlatformPage {...props} view={Users} />;
}

export function OperatorBillingPage(props) {
  return <PlatformPage {...props} view={Billing} />;
}
