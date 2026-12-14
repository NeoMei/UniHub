import React, { useEffect, useRef, useState } from 'react';
import { Plus, Search, X } from 'lucide-react';
import { apiRequest, formatDateTime, formatMoney as money } from '../lib/api.js';
import './AdminManualEntries.css';

const root = '/api/admin/billing/manual-entries';
const kinds = { offline: '线下实收', gift: '赠送', compensation: '补偿' };
const messages = {
  wallet_changed: '余额已变动，请重新选择账户并核对余额。',
  manual_wallet_blocked: '账户已冻结或有欠款，暂时无法操作。',
  manual_entry_not_reversible: '原记录已使用或已冲正，请刷新记录。',
  duplicate_reference: '该收款凭证号已登记，请核对原记录。已冲正的凭证号也不能重复使用。',
  idempotency_conflict: '本次请求已提交过其他内容，请核对入账记录。',
  invalid_manual_entry: '请检查金额、凭证号和原因，确保金额与余额未超限。',
  operator_required: '仅平台管理员可操作。',
  wallet_not_found: '未找到对应钱包。',
  manual_entry_not_found: '未找到原记录。',
};
const accountType = kind => kind === 'enterprise' ? '企业' : '个人';
const maxMinor = 9223372036854775807n;

function toMinor(text) {
  if (!/^\d{1,17}(?:\.\d{1,2})?$/.test(text)) return 0n;
  const [whole, decimal = ''] = text.split('.');
  return BigInt(whole + decimal.padEnd(2, '0'));
}

function useResource(url, version = 0) {
  const [result, setResult] = useState({});
  // Discard older responses if a different wallet or search has since been selected.
  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      apiRequest(url).then(({ data }) => {
        if (current) setResult({ url, version, data });
      }).catch(() => {
        if (current) setResult({ url, version, error: '加载失败，请重试。' });
      });
    }, 180);
    return () => { current = false; clearTimeout(timer); };
  }, [url, version]);
  return result.url === url && result.version === version ? result : {};
}

function Pager({ page, hasNext, setPage }) {
  if (!hasNext && page === 1) return null;
  return <div className="me-actions">
    <button className="admin-action" disabled={page === 1} onClick={() => setPage(page - 1)}>上一页</button>
    第 {page} 页
    <button className="admin-action" disabled={!hasNext} onClick={() => setPage(page + 1)}>下一页</button>
  </div>;
}

function Account({ account }) {
  return <div className="me-account">
    <div><span className="admin-count">{accountType(account.kind)}</span> <strong>{account.name}</strong></div>
    <span>{[account.ownerName, account.email, account.phone].filter(Boolean).join(' · ')}</span>
    <code>{account.id}</code>
  </div>;
}

function Picker({ select, currency }) {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [version, reload] = useState(0);
  const { data, error } = useResource(root + '/accounts?q=' + encodeURIComponent(query.trim()) + '&page=' + page, version);
  return <>
    <label className="admin-field"><span>查找个人或企业钱包</span>
      <input type="search" maxLength={254} placeholder="名称、邮箱、手机号或完整 ID" value={query}
        onChange={e => { setQuery(e.target.value); setPage(1); }} />
    </label>
    <div className="me-options">
      {error ? <button className="admin-action" onClick={() => reload(version + 1)}>{error}</button>
        : !data ? '正在查询…' : !data.accounts.length ? '没有匹配的钱包，请检查搜索条件。'
          : data.accounts.map(account => <button key={account.id} onClick={() => select(account)}>
            <Account account={account} />
            <span>{account.blocked ? '账户受限' : money(account.availableMinor, currency)}</span>
          </button>)}
    </div>
    {data && <Pager page={page} setPage={setPage} hasNext={data.hasNext} />}
  </>;
}

function EntryDialog({ session, mode, initialId, original, close, done }) {
  const modal = useRef(null);
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [account, setAccount] = useState(null);
  const [kind, setKind] = useState(original?.kind ?? 'offline');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [reference, setReference] = useState(original?.reference ?? '');
  const [request, setRequest] = useState(null);
  const [error, setError] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const action = original ? '冲正' : '入账';
  const { currency } = session;
  const delta = original ? -BigInt(original.deltaMinor) : toMinor(amount);
  const after = BigInt(account?.availableMinor ?? 0) + delta;
  const valid = !!delta && after >= 0n && after <= maxMinor && reason.trim() && (kind !== 'offline' || reference.trim());

  useEffect(() => {
    const dialog = modal.current;
    dialog.showModal();
    let active = true;
    if (initialId) {
      apiRequest(root + '/accounts?q=' + initialId).then(({ data }) => {
        if (!active) return;
        const match = data.accounts.find(row => row.id === initialId);
        if (match) setAccount(match);
        else setError(messages.wallet_not_found);
      }).catch(() => { if (active) setError('读取最新余额失败，请关闭后重试。'); });
    }
    return () => { active = false; dialog.close(); };
  }, [initialId]);

  function review(event) {
    event.preventDefault();
    if (!valid || request) return;
    setError('');
    setRequest({
      accountId: account.id, expectedBalanceMinor: account.availableMinor,
      reason: reason.trim(), idempotencyKey: crypto.randomUUID(),
      ...(!original && { kind, amountMinor: delta.toString(), reference: reference.trim() }),
    });
  }

  async function submit() {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError('');
    try {
      const { data } = await apiRequest(original ? root + '/' + original.id + '/reverse' : root,
        { method: 'POST', csrf: session.csrf, body: request });
      done(account, data.entry, action);
    } catch (err) {
      const ambiguous = !err.status || err.status >= 500;
      setUncertain(ambiguous);
      setError(ambiguous ? '结果暂未确认。可重试同一笔请求，或关闭后核对记录，请勿重新入账。'
        : messages[err.code] || '操作失败，请刷新页面并核对记录。');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return <dialog className="me-dialog" aria-labelledby="me-title" ref={modal}
    onCancel={event => { event.preventDefault(); if (!sending.current) close(); }}>
    <div className="me-stack">
      <header className="operator-page-head">
        <h2 id="me-title">{mode === 'filter' ? '按账户筛选' : request ? '核对' + action : original ? '冲正入账' : '新增入账'}</h2>
        <button className="admin-action quiet" aria-label="关闭" disabled={busy} onClick={close}><X size={18} /></button>
      </header>
      {!account && (initialId ? !error && '正在核对余额…' : <Picker currency={currency} select={mode === 'filter' ? done : setAccount} />)}
      {account && <>
        <div className="me-highlight">
          <Account account={account} />
          <strong>可用余额 {money(account.availableMinor, currency)}{request && ' → ' + money(after, currency)}</strong>
        </div>
        {original && <div className="me-source">原记录 · {kinds[kind]} {money(original.deltaMinor, currency)} · {formatDateTime(original.createdAt)}
          <p>{original.reason} {reference && ' · 凭证号 ' + reference}</p><code>{original.id}</code>
        </div>}
        {account.blocked ? <p role="alert">{messages.manual_wallet_blocked}</p>
          : request ? <>
            <dl className="me-review">
              <dt>{action}金额</dt><dd className={original ? 'me-negative' : 'me-positive'}>{kinds[kind]} {money(delta, currency)}</dd>
              {reference && <><dt>凭证号</dt><dd>{reference}</dd></>}
              <dt>{action}原因</dt><dd>{request.reason}</dd>
            </dl>
            <p>确认后余额立即变更，记录永久保留。{original ? '冲正不会向外部付款。' : '仅剩余金额等于原额时可整笔冲正。'}</p>
            <div className="me-actions">
              <button className="admin-action" disabled={busy || uncertain} onClick={() => { setRequest(null); setError(''); }}>返回修改</button>
              <button className="admin-action primary" disabled={busy} onClick={submit}>{busy ? '提交中…' : (uncertain ? '重试' : '确认') + action}</button>
            </div>
          </> : <form className="me-stack" onSubmit={review}>
            {!original && <>
              <fieldset className="admin-edition">
                <legend>入账类型</legend>
                <div className="admin-segments">{Object.entries(kinds).map(([key, label]) =>
                  <label key={key}><input type="radio" name="kind" checked={kind === key} onChange={() => setKind(key)} /><span>{label}</span></label>)}</div>
              </fieldset>
              <p>{kind === 'offline' ? '仅登记已核实的线下收款。请填写唯一凭证号，不能重复使用。' : '此金额优先抵扣消费，不可提现、退款或开票。'}</p>
              <label className="admin-field"><span>入账金额（{currency}）</span>
                <input inputMode="decimal" maxLength={20} required placeholder="0.00" value={amount} onChange={e => setAmount(e.target.value)} />
                {amount && (!delta || after > maxMinor) && <small>请输入大于零且未超限的金额，最多两位小数。</small>}
              </label>
              <label className="admin-field"><span>{kind === 'offline' ? '收款凭证号' : '关联单号（选填）'}</span>
                <input maxLength={100} required={kind === 'offline'} value={reference} onChange={e => setReference(e.target.value)} />
              </label>
            </>}
            <label className="admin-field"><span>{action}原因</span>
              <input maxLength={300} required placeholder="仅平台管理员可见" value={reason} onChange={e => setReason(e.target.value)} />
            </label>
            {after < 0n && <p role="alert">余额不足，无法冲正。</p>}
            <div className="me-actions">
              {!initialId && <button type="button" className="admin-action" onClick={() => { setAccount(null); setAmount(''); setReason(''); setReference(''); }}>重选账户</button>}
              <button className="admin-action primary" disabled={!valid}>核对{action}</button>
            </div>
          </form>}
      </>}
      {error && <p role="alert">{error}</p>}
    </div>
  </dialog>;
}

function History({ entries, reverse }) {
  if (!entries.length) return <div className="me-empty">暂无人工入账记录</div>;
  return <div className="me-scroll">
    <table>
      <thead><tr><th>账户 / 时间</th><th>类型 / 变动</th><th>入账前 → 入账后</th><th>原因 / 凭证号</th><th>操作人</th><th>状态 / 操作</th></tr></thead>
      <tbody>{entries.map(row => <tr key={row.id}>
        <td><strong>{row.accountName}</strong> <span className="admin-count">{accountType(row.accountKind)}</span>
          <small>{row.ownerContact}</small><small>{formatDateTime(row.createdAt)}</small>
          <details><summary>查看编号</summary>账户 <code>{row.accountId}</code><br />记录 <code>{row.id}</code>
            {(row.reversalOf || row.reversalId) && <><br />{row.reversalOf ? '原记录' : '冲正记录'} <code>{row.reversalOf || row.reversalId}</code></>}
          </details></td>
        <td>{kinds[row.kind]}{row.reversalOf && '冲正'}
          <strong className={row.reversalOf ? 'me-negative' : 'me-positive'}>{!row.reversalOf && '+'}{money(row.deltaMinor, row.currency)}</strong></td>
        <td>{money(row.beforeMinor, row.currency)} → {money(row.afterMinor, row.currency)}</td>
        <td>{row.reason}{row.reference && <small>凭证号 {row.reference}</small>}</td>
        <td>{row.operatorName || row.operatorEmail || row.operatorId}<small>{row.operatorName && (row.operatorEmail || row.operatorId)}</small></td>
        <td>{row.reversalOf ? '冲正完成' : row.reversalId ? '已冲正'
          : row.remainingMinor === row.deltaMinor ? <button className="admin-action danger" onClick={() => reverse(row)}>冲正</button>
            : row.remainingMinor === '0' ? '已用完' : '剩余 ' + money(row.remainingMinor, row.currency)}</td>
      </tr>)}</tbody>
    </table>
  </div>;
}

export function AdminManualEntries({ session }) {
  const [filter, setFilter] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [notice, setNotice] = useState('');
  const [version, reload] = useState(0);
  const [page, setPage] = useState(1);
  const { data, error } = useResource(root + '?page=' + page + (filter ? '&accountId=' + filter.id : ''), version);
  const show = account => { setFilter(account); setPage(1); setNotice(''); setDialog(null); };
  const finish = (account, entry, action) => {
    show(account);
    reload(version + 1);
    setNotice(`${action}成功 · ${account.name} · ${kinds[entry.kind]} ${money(entry.deltaMinor, session.currency)} · 操作后余额 ${money(entry.afterMinor, session.currency)}`);
  };
  return <section className="admin-page me-page me-stack">
    <header className="operator-page-head">
      <div><h1 className="admin-title">人工入账</h1><p>登记个人或企业钱包的线下实收、赠送与补偿。人工入账不产生渠道支付单或分佣。</p></div>
      <button className="admin-action primary" onClick={() => setDialog({ mode: 'new', initialId: filter?.id })}><Plus size={16} />新增入账</button>
    </header>
    {notice && <p role="status" className="me-highlight">{notice}</p>}
    <div className="me-panel">
      <div className="operator-page-head me-toolbar">
        {filter ? <Account account={filter} /> : <h2>全部账户</h2>}
        <div className="me-actions">
          {filter && <button className="admin-action quiet" onClick={() => show(null)}>清除筛选</button>}
          <button className="admin-action" onClick={() => setDialog({ mode: 'filter' })}><Search size={15} />按账户筛选</button>
        </div>
      </div>
      <div className="me-totals">
        {Object.entries(kinds).map(([key, label]) => <div key={key}>{label}净入账
          <strong>{data ? money(data.summary[key + 'Minor'], session.currency) : '—'}</strong></div>)}
      </div>
    </div>
    <section className="me-panel">
      <div className="operator-page-head me-toolbar">
        <div><h2>入账记录</h2><p>净入账已扣除冲正，未扣除消费。仅原款全额可用时支持整笔冲正。</p></div>
        <button className="admin-action" onClick={() => reload(version + 1)}>刷新记录</button>
      </div>
      {data ? <>
        <History entries={data.entries} reverse={row => setDialog({ mode: 'reverse', original: row, initialId: row.accountId })} />
        <Pager page={page} setPage={setPage} hasNext={data.hasNext} />
      </> : <p className="me-empty">{error || '正在读取记录…'}</p>}
    </section>
    {dialog && <EntryDialog {...dialog} session={session} done={dialog.mode === 'filter' ? show : finish}
      close={() => { setDialog(null); reload(version + 1); }} />}
  </section>;
}
