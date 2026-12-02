import React, { useState } from 'react';
import { AdminField, AdminSelect, DirectoryPager } from '../components/AdminControls.jsx';
import { apiRequest } from '../lib/api.js';
import { EnterpriseDetail } from './EnterpriseDetail.jsx';
import { Header, Link, Panel, ReadState, useRead } from './AdminOperations.jsx';
import './admin-apps-pricing.css';

const path = '/admin/enterprises';
const hasEnterprises = data => Array.isArray(data.enterprises) && typeof data.hasNext === 'boolean';
const hasUsers = data => Array.isArray(data.users) && typeof data.hasNext === 'boolean';

function CreateEnterprise({ session, onCreated, onCancel }) {
  const [name, setName] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [ownerId, setOwnerId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const users = useRead('/api/admin/operations/users?' + new URLSearchParams({ q: query, page }), hasUsers);

  function changePage(nextPage) {
    setOwnerId('');
    setPage(nextPage);
  }

  async function create(event) {
    event.preventDefault();
    if (!name.trim() || !ownerId || busy) return;
    setBusy(true);
    setError('');
    try {
      const { data } = await apiRequest('/api/admin/enterprises', {
        method: 'POST', csrf: session.csrf, body: { name, ownerId },
      });
      onCreated(data.accountId, ownerId);
    } catch (err) {
      setError(err.code === 'user_not_found' ? '所选用户已不存在，请重新选择。' : '创建失败，请核对企业名称和所有者后重试。');
    } finally {
      setBusy(false);
    }
  }

  return <Panel title="创建企业">
    <form className="ops-pad ap-stack" onSubmit={create}>
      <fieldset className="ap-stack" disabled={busy}>
        <AdminField label="企业名称"><input required maxLength={160} value={name} onChange={e => setName(e.target.value)} /></AdminField>
        <AdminField label="查找所有者"><input type="search" maxLength={320} placeholder="用户姓名、邮箱或用户 ID" value={query}
          onChange={e => { setQuery(e.target.value); changePage(1); }} /></AdminField>
        <ReadState resource={users} title="用户" empty={users.data?.users.length === 0}>
          <AdminField label="企业所有者"><AdminSelect required value={ownerId} onChange={e => setOwnerId(e.target.value)}>
            <option value="">请选择已有用户</option>
            {users.data?.users.map(user => <option key={user.id} value={user.id}>{user.name} · {user.email} · {user.id}</option>)}
          </AdminSelect></AdminField>
        </ReadState>
        {(page > 1 || users.data?.hasNext) && <DirectoryPager page={page} setPage={changePage} hasNext={users.data?.hasNext} />}
        <div className="ops-actions">
          <button className="admin-action primary" disabled={!name.trim() || !ownerId}>确认创建</button>
          <button type="button" className="admin-action" onClick={onCancel}>取消</button>
        </div>
      </fieldset>
      {error && <p role="alert">{error}</p>}
    </form>
  </Panel>;
}

function EnterpriseList({ onNavigate }) {
  const [q, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const result = useRead('/api/admin/enterprises?' + new URLSearchParams({ q, page }), hasEnterprises);
  return <Panel title="企业列表">
    <div className="ops-pad">
      <AdminField label="搜索企业"><input type="search" maxLength={320} placeholder="企业名称、企业 ID、所有者姓名或邮箱"
        value={q} onChange={e => { setQuery(e.target.value); setPage(1); }} /></AdminField>
    </div>
    <ReadState resource={result} title="企业" empty={result.data?.enterprises.length === 0}>
      <div className="ap-table-scroll"><table>
        <thead><tr><th>企业名称</th><th>所有者</th><th>成员数</th></tr></thead>
        <tbody>{result.data?.enterprises.map(e => <tr key={e.id}>
          <td><Link href={path + '/' + e.id} onNavigate={onNavigate} className="ops-link">{e.name}</Link><small>{e.id}</small></td>
          <td>{e.owner.name}<small>{e.owner.email}</small></td><td>{e.memberCount}</td>
        </tr>)}</tbody>
      </table></div>
    </ReadState>
    {(page > 1 || result.data?.hasNext) && <DirectoryPager page={page} setPage={setPage} hasNext={result.data?.hasNext} />}
  </Panel>;
}

export function AdminEnterprisesPage({ enterpriseId, session, onNavigate, onRefreshSession }) {
  const [creating, setCreating] = useState(false);
  if (!session.isPlatformOperator) return <p className="admin-empty">此页面需要平台管理员权限。</p>;
  return <div className="admin-page ops-page admin-ap">
    <Header title="企业管理" description={enterpriseId ? '维护企业名称和组织结构，查看成员与角色。' : '查询企业账户及所有者。'}>
      {enterpriseId ? <Link href={path} onNavigate={onNavigate}>返回企业列表</Link>
        : !creating && <button className="admin-action primary" onClick={() => setCreating(true)}>创建企业</button>}
    </Header>
    {enterpriseId ? <EnterpriseDetail key={enterpriseId} enterpriseId={enterpriseId} session={session} onRefreshSession={onRefreshSession} />
      : creating ? <CreateEnterprise session={session} onCancel={() => setCreating(false)}
        onCreated={(id, ownerId) => {
          setCreating(false);
          onNavigate(path + '/' + id);
          if (ownerId === session.user.id) onRefreshSession();
        }} />
      : <EnterpriseList onNavigate={onNavigate} />}
  </div>;
}
