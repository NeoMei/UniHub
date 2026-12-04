import React, { useState } from 'react';
import { EnterpriseGroups } from '../components/EnterpriseGroups.jsx';
import { AdminField, DirectoryPager } from '../components/AdminControls.jsx';
import { apiRequest, ROLE_LABELS } from '../lib/api.js';
import { Panel, ReadState, useRead } from './AdminOperations.jsx';

const hasDetail = data => Boolean(data.enterprise?.id) && Array.isArray(data.members) && typeof data.hasNext === 'boolean';

export function EnterpriseDetail({ enterpriseId, session, onRefreshSession }) {
  const url = '/api/admin/enterprises/' + encodeURIComponent(enterpriseId);
  const [page, setPage] = useState(1);
  const detail = useRead(url + '?page=' + page, hasDetail);
  const enterprise = detail.data?.enterprise;
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function rename(event) {
    event.preventDefault();
    if (!draft?.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      await apiRequest(url, { method: 'PATCH', csrf: session.csrf, body: { name: draft } });
      setDraft(null);
      detail.reload();
      if (session.accounts.some(account => account.id === enterpriseId)) onRefreshSession();
    } catch {
      setError('保存失败，请核对企业名称后重试。');
    } finally {
      setBusy(false);
    }
  }

  if (detail.code === 'enterprise_not_found') return <p className="ops-state" role="alert">找不到该企业。</p>;
  return <ReadState resource={detail} title="企业详情">
    {enterprise && <>
      <Panel title={enterprise.name} note={'企业 ID · ' + enterpriseId}
        action={draft === null && <button className="admin-action" onClick={() => setDraft(enterprise.name)}>修改名称</button>}>
        <div className="ops-pad">所有者 · {enterprise.owner.name}{enterprise.owner.email || enterprise.owner.phone ? `（${[enterprise.owner.email, enterprise.owner.phone ? `+${enterprise.owner.phone}` : ''].filter(Boolean).join(' / ')}）` : ''}</div>
        {draft !== null && <form className="ops-pad ap-actions" onSubmit={rename}>
          <AdminField label="新企业名称"><input required maxLength={160} value={draft} disabled={busy} onChange={e => setDraft(e.target.value)} /></AdminField>
          <button className="admin-action primary" disabled={busy || !draft.trim()}>保存名称</button>
          <button type="button" className="admin-action" disabled={busy} onClick={() => { setDraft(null); setError(''); }}>取消</button>
          {error && <p role="alert">{error}</p>}
        </form>}
      </Panel>
      <Panel title="企业成员" note={'共 ' + enterprise.memberCount + ' 人'}>
        <div className="ap-table-scroll"><table>
          <thead><tr><th>姓名</th><th>邮箱 / 手机</th><th>企业角色</th><th>成员类型</th></tr></thead>
          <tbody>{detail.data.members.map(member => <tr key={member.id}>
            <td>{member.name}</td><td>{[member.email, member.phone ? `+${member.phone}` : ''].filter(Boolean).join(' / ') || '—'}</td><td>{ROLE_LABELS[member.role]}</td><td>{member.accessTier === 'free' ? '免费成员' : '付费成员'}</td>
          </tr>)}</tbody>
        </table></div>
        {(page > 1 || detail.data.hasNext) && <DirectoryPager page={page} setPage={setPage} hasNext={detail.data.hasNext} />}
      </Panel>
      <EnterpriseGroups key={enterpriseId} accountId={enterpriseId} csrf={session.csrf} operator />
    </>}
  </ReadState>;
}
