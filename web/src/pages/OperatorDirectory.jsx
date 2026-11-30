import React, { useState } from 'react';
import { AdminField, AdminSelect } from '../components/AdminControls.jsx';
import { Header, Link, Panel, PlatformPage, ReadState, useRead } from './AdminOperations.jsx';
import './admin-apps-pricing.css';

const base = '/api/admin/operations';
const parent = '/admin/integrations/subsystems';
const hasUsers = data => Array.isArray(data.users) && typeof data.hasNext === 'boolean';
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

function Users({ onNavigate }) {
  const [page, setPage] = useState(1);
  const users = useRead(base + '/users?page=' + page, hasUsers);
  return <div className="admin-page ops-page admin-ap">
    <Header title="统一用户目录" description="已登录 UniHub 的用户及其运营权限。">
      <Link href={parent} onNavigate={onNavigate}>返回子系统对接</Link>
      <Link href="/admin/apps" onNavigate={onNavigate}>管理应用授权</Link>
    </Header>
    <Panel title="平台用户">
      <ReadState resource={users} title="平台用户" empty={users.data?.users.length === 0}>
        {users.data && <div className="ap-table-scroll"><table><thead><tr>{['用户', '邮箱', 'UniHub 用户 ID', '运营权限'].map(h => <th key={h}>{h}</th>)}</tr></thead>
          <tbody>{users.data.users.map(u => <tr key={u.id}><td>{u.name || '—'}</td><td>{u.email || '—'}</td><td>{u.id}</td>
            <td>{u.platformOperator ? '全平台管理员' : u.operatorApps ? u.operatorApps + ' 个应用运营授权' : '普通用户'}</td></tr>)}</tbody></table></div>}
      </ReadState>
      {(users.data || page > 1) && <Pager page={page} setPage={setPage} hasNext={users.data?.hasNext} />}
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
