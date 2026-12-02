import React, { useEffect, useState } from 'react';
import { Building2, ChevronDown, Layers2, UserRound } from 'lucide-react';
import { apiRequest } from '../lib/api.js';

export function AdminField({ label, children }) {
  return <label className="admin-field"><span>{label}</span>{children}</label>;
}

export function AdminSelect({ children, icon: Icon, ...props }) {
  return (
    <span className="admin-select">
      {Icon && <Icon aria-hidden="true" className="admin-select-icon" />}
      <select {...props}>{children}</select>
      <ChevronDown aria-hidden="true" className="admin-chevron" />
    </span>
  );
}

export function DirectoryPager({ page, setPage, hasNext }) {
  return <div className="ops-actions ops-pad">
    <button type="button" className="admin-action" disabled={page === 1} onClick={() => setPage(page - 1)}>上一页</button>
    <span>第 {page} 页</span>
    <button type="button" className="admin-action" disabled={!hasNext} onClick={() => setPage(page + 1)}>下一页</button>
  </div>;
}

export function AdminProductScope({ title, appId, kind, onAppChange, onKindChange, actions, children }) {
  const [apps, setApps] = useState([]);
  const [status, setStatus] = useState('loading');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    apiRequest('/api/admin/apps').then(({ data }) => {
      if (!current) return;
      setApps(data.apps);
      setStatus('ready');
    }).catch(() => { if (current) setStatus('error'); });
    return () => { current = false; };
  }, [attempt]);

  const selectedId = appId ?? apps[0]?.id;
  const selected = apps.find(app => app.id === selectedId);
  return (
    <div className="admin-page space-y-5">
      <header className="operator-page-head">
        <h1 className="admin-title">{title}</h1>
        <div className="operator-page-scope">
          <AdminField label="应用">
            <AdminSelect icon={Layers2} value={selected?.id ?? ''} disabled={!apps.length} onChange={event => onAppChange(event.target.value)}>
              {!selected && <option value="">{apps.length ? '选择其他应用' : status === 'ready' ? '暂无应用' : '选择应用'}</option>}
              {apps.map(app => <option key={app.id} value={app.id}>{app.name}</option>)}
            </AdminSelect>
          </AdminField>
          <fieldset className="admin-edition">
            <legend>账户类型</legend>
            <div className="admin-segments">
              {[[ 'personal', '个人版', UserRound ], [ 'enterprise', '企业版', Building2 ]].map(([value, label, Icon]) => (
                <label key={value}>
                  <input type="radio" name="account-kind" value={value} checked={kind === value} onChange={() => onKindChange(value, selected?.id)} />
                  <span><Icon aria-hidden="true" size={15} />{label}</span>
                </label>
              ))}
            </div>
          </fieldset>
          {selected && (typeof actions === 'function' ? actions(selected.id, kind) : actions)}
        </div>
      </header>
      {selected ? <React.Fragment key={selected.id + kind}>{children(selected.id, kind)}</React.Fragment> : (
        <div className="admin-empty" role={status === 'error' ? 'alert' : 'status'}>
          {status === 'error' ? <>无法读取应用列表。 <button type="button" className="admin-action" onClick={() => { setStatus('loading'); setAttempt(n => n + 1); }}>重试</button></>
            : status === 'loading' ? '正在读取应用…' : appId ? '找不到该应用或当前账号无管理权限。' : '当前没有可管理的应用。'}
        </div>
      )}
    </div>
  );
}
