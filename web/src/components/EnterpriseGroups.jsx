import React, { useEffect, useMemo, useRef, useState } from 'react';
import { apiRequest } from '../lib/api.js';

const input = 'min-w-0 max-w-full rounded-lg border border-[#bfced2] bg-white px-3 py-2';
const button = 'rounded-lg border border-[#bfced2] bg-white px-3 py-2 font-medium disabled:opacity-50';
const primary = 'rounded-lg bg-[#087F8C] px-3 py-2 font-semibold text-white disabled:opacity-50';
const errors = {
  group_name_taken: '同一上级下已有同名分组。',
  group_cycle: '上级不能是当前分组或其下级。',
  group_has_children: '请先移走或删除此分组的下级。',
  parent_group_not_found: '上级分组已不存在，请刷新。',
  invalid_group_details: '请填写 1 至 120 个字符的分组名称。',
  enterprise_member_not_found: '该用户已不在企业内，请刷新。',
  group_not_found: '该分组已移除，请刷新。',
  account_forbidden: '当前账号没有管理此企业分组的权限。',
};

// Walk iteratively so the UI has no recursion or preset depth limit.
function flattenGroups(groups) {
  const children = new Map();
  for (const group of groups) {
    if (!children.has(group.parentId)) children.set(group.parentId, []);
    children.get(group.parentId).push(group);
  }
  const tree = [];
  const stack = (children.get(null) ?? []).map(group => ({ group, path: group.name, depth: 0 })).reverse();
  while (stack.length) {
    const { group, path, depth } = stack.pop();
    const nested = children.get(group.id) ?? [];
    tree.push({ ...group, path, depth, hasChildren: nested.length > 0 });
    for (let i = nested.length - 1; i >= 0; i--) {
      stack.push({ group: nested[i], depth: depth + 1, path: path + ' / ' + nested[i].name });
    }
  }
  return tree;
}

function GroupForm({ group, parents, busy, save }) {
  const [name, setName] = useState(group?.name ?? '');
  const [parentId, setParentId] = useState(group?.parentId ?? '');
  const label = group ? '编辑分组' : '新建分组';
  const unchanged = group && name.trim() === group.name && (parentId || null) === group.parentId;
  return <form className="flex flex-wrap items-end gap-2" aria-label={label} onSubmit={async e => {
    e.preventDefault();
    if (await save({ name: name.trim(), parentId: parentId || null }) && !group) setName('');
  }}>
    <label className="grid gap-1"><span>分组名称</span>
      <input className={input} value={name} maxLength={120} required onChange={e => setName(e.target.value)} /></label>
    <label className="grid min-w-0 max-w-full gap-1"><span>上级分组</span>
      <select aria-label="上级分组" className={input} value={parentId} onChange={e => setParentId(e.target.value)}>
        <option value="">企业根目录</option>{parents.map(g => <option key={g.id} value={g.id}>{g.path}</option>)}
      </select></label>
    <button className={primary} disabled={busy || !name.trim() || unchanged}>{group ? '保存分组' : '创建分组'}</button>
  </form>;
}

function GroupDetail({ group, tree, members, busy, update, remove, assign }) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [candidate, setCandidate] = useState('');
  const assigned = new Set(group.memberIds);
  const available = members.filter(m => !assigned.has(m.id));
  const selected = available.find(m => m.id === candidate)?.id ?? '';
  const start = tree.indexOf(group);
  let end = start + 1;
  while (end < tree.length && tree[end].depth > group.depth) end++;
  const parents = [...tree.slice(0, start), ...tree.slice(end)];
  return <div className="space-y-4 rounded-xl border border-[#dee8ec] p-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="font-semibold">{group.path}</h3>
      {confirmDelete ? <div className="flex flex-wrap items-center gap-2">
        <span>删除「{group.name}」及其分组归属？成员会留在企业内。</span>
        <button className={button} disabled={busy} onClick={() => setConfirmDelete(false)}>取消</button>
        <button className={button + ' text-red-700'} disabled={busy} onClick={remove}>确认删除</button>
      </div> : <button className={button} disabled={busy || group.hasChildren} title={group.hasChildren ? '请先移走或删除下级分组' : undefined} onClick={() => setConfirmDelete(true)}>删除分组</button>}
    </div>
    <details><summary className="cursor-pointer text-[#087F8C]">编辑名称或移动分组</summary>
      <div className="mt-2"><GroupForm group={group} parents={parents} busy={busy} save={update} /></div>
    </details>
    <h4 className="font-semibold">组内成员（{assigned.size}）</h4>
    {assigned.size > 0 ? <ul className="divide-y divide-[#dee8ec]">{members.filter(m => assigned.has(m.id)).map(m =>
      <li key={m.id} className="flex items-center justify-between gap-2 py-2">
        <span className="break-all">{m.name || '未命名成员'} <small>{m.id}</small></span>
        <button className={button + ' shrink-0'} disabled={busy} onClick={() => assign(m.id, false)}>移出分组</button>
      </li>)}</ul> : <p>该分组暂无成员。</p>}
    {available.length > 0 && <form className="flex flex-wrap items-end gap-2" onSubmit={e => {
      e.preventDefault();
      if (selected) assign(selected, true);
    }}>
      <label className="grid min-w-0 gap-1"><span>企业成员</span><select aria-label="企业成员" className={input} value={selected} onChange={e => setCandidate(e.target.value)}>
        <option value="">选择已有企业成员</option>{available.map(m => <option value={m.id} key={m.id}>{m.name || '未命名成员'}（{m.id}）</option>)}
      </select></label>
      <button className={button} disabled={busy || !selected}>加入分组</button>
    </form>}
  </div>;
}

export function EnterpriseGroups({ accountId, csrf, operator = false }) {
  const root = (operator ? '/api/admin/enterprises/' : '/api/accounts/') + accountId + '/groups';
  const [revision, setRevision] = useState(0);
  const [directory, setDirectory] = useState(null);
  const [readError, setReadError] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [selected, setSelected] = useState('');
  useEffect(() => {
    let current = true;
    apiRequest(root).then(({ data }) => {
      if (current) setDirectory(data);
    }).catch(() => {
      if (current) setReadError(true);
    });
    return () => { current = false; };
  }, [root, revision]);
  function reload() {
    setDirectory(null);
    setReadError(false);
    setRevision(n => n + 1);
  }
  async function mutate(path, method, body) {
    if (lock.current) return false;
    lock.current = true;
    setBusy(true);
    setMessage('');
    try {
      const { data } = await apiRequest(root + path, { method, csrf, body });
      if (method === 'POST') setSelected(data.id);
      reload();
      return true;
    } catch (error) {
      setMessage(errors[error.code] ?? '操作未完成，请刷新后重试。');
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const tree = useMemo(() => flattenGroups(directory?.groups ?? []), [directory]);
  const group = tree.find(g => g.id === selected) ?? tree[0];
  return <section className="min-w-0 space-y-4 rounded-2xl border border-[#dee8ec] bg-white p-5 text-sm" aria-label="企业分组">
    <div className="flex items-center justify-between gap-2">
      <h2 className="font-bold">{directory?.canManage === false ? '我加入的分组' : '企业分组'}</h2>
      <button className={button} disabled={busy} onClick={reload}>刷新分组</button>
    </div>
    {message && <p role="alert" className="text-red-700">{message}</p>}
    {readError ? <p role="alert">分组读取失败，请刷新重试。</p> : !directory ? <p role="status">正在读取分组…</p> : <>
      {directory.canManage && <>
        <p className="text-[#4d646e]">成员可加入多个分组。付款、席位和操作权限沿用企业账户。</p>
        <GroupForm parents={tree} busy={busy} save={body => mutate('', 'POST', body)} />
      </>}
      {!tree.length ? <p>{directory.canManage ? '企业尚未创建分组。' : '你尚未加入分组。'}</p> : directory.canManage ? <>
        <label className="grid max-w-full gap-1"><span>组织结构</span><select aria-label="当前分组" className={input} size={Math.min(8, Math.max(2, tree.length))} disabled={busy} value={group.id} onChange={e => setSelected(e.target.value)}>
          {tree.map(g => <option value={g.id} key={g.id} title={g.path}>
            {'　'.repeat(Math.min(8, g.depth))}{g.depth ? '└ ' : ''}{g.name}（{g.memberIds.length} 人）
          </option>)}
        </select></label>
        <GroupDetail key={group.id} group={group} tree={tree} members={directory.members} busy={busy}
          update={body => mutate('/' + group.id, 'PUT', body)} remove={() => mutate('/' + group.id, 'DELETE')}
          assign={(id, add) => mutate('/' + group.id + '/members/' + id, add ? 'PUT' : 'DELETE')} />
      </> : <ul>{tree.filter(g => g.joined).map(g => <li key={g.id}>{g.path}</li>)}</ul>}
    </>}
  </section>;
}
