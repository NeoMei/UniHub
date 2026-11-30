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

export function AdminProductScope({ title, children }) {
  const [apps, setApps] = useState([]);
  const [appId, setAppId] = useState('');
  const [kind, setKind] = useState('personal');
  const [status, setStatus] = useState('loading');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    apiRequest('/api/admin/apps').then(({ data }) => {
      if (!current) return;
      setApps(data.apps);
      setAppId(data.apps[0]?.id ?? '');
      setStatus('ready');
    }).catch(() => { if (current) setStatus('error'); });
    return () => { current = false; };
  }, [attempt]);

  return (
    <div className="admin-page space-y-5">
      <h1 className="admin-title">{title}</h1>
      <div className="admin-scope">
        <AdminField label="应用">
          <AdminSelect icon={Layers2} value={appId} disabled={!apps.length} onChange={event => setAppId(event.target.value)}>
            {!apps.length && <option value="">{status === 'ready' ? '暂无应用' : '选择应用'}</option>}
            {apps.map(app => <option key={app.id} value={app.id}>{app.name}</option>)}
          </AdminSelect>
        </AdminField>
        <fieldset className="admin-edition">
          <legend>账户类型</legend>
          <div className="admin-segments">
            {[[ 'personal', '个人版', UserRound ], [ 'enterprise', '企业版', Building2 ]].map(([value, label, Icon]) => (
              <label key={value}>
                <input type="radio" name="account-kind" value={value} checked={kind === value} onChange={() => setKind(value)} />
                <span><Icon aria-hidden="true" size={15} />{label}</span>
              </label>
            ))}
          </div>
        </fieldset>
      </div>
      {appId ? <React.Fragment key={appId + kind}>{children(appId, kind)}</React.Fragment> : (
        <div className="admin-empty" role={status === 'error' ? 'alert' : 'status'}>
          {status === 'error' ? <>无法读取应用列表。 <button type="button" className="admin-action" onClick={() => { setStatus('loading'); setAttempt(n => n + 1); }}>重试</button></>
            : status === 'loading' ? '正在读取应用…' : '当前没有可管理的应用。'}
        </div>
      )}
    </div>
  );
}
