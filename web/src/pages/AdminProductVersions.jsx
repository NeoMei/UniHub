import React, { useEffect, useId, useRef, useState } from 'react';
import { apiRequest, formatDateTime } from '../lib/api.js';
import { ProductFace, ProductStatus } from './AdminProductEditor.jsx';
import { byRank, editionLabel, typeLabel } from './adminProductForm.js';

export function ProductDialog({ title, onClose, busy, children }) {
  const ref = useRef(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog className="pc-dialog" aria-labelledby={titleId} ref={ref} onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <div className="pc-wrap">
      <header className="pc-heading"><h2 id={titleId}>{title}</h2><button disabled={busy} onClick={onClose}>关闭</button></header>
      {children}
    </div>
  </dialog>;
}

function useResource(url, revision = '') {
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!url) return;
    let current = true;
    apiRequest(url).then(({ data }) => { if (current) setResult({ url, revision, attempt, data }); })
      .catch(() => { if (current) setResult({ url, revision, attempt, failed: true }); });
    return () => { current = false; };
  }, [url, revision, attempt]);
  const ready = result?.url === url && result.revision === revision && result.attempt === attempt;
  return { data: ready ? result.data : null, failed: ready && result.failed, retry: () => setAttempt(n => n + 1) };
}

function ReadStatus({ resource, subject }) {
  return resource.failed
    ? <p role="alert">无法读取{subject}。 <button onClick={resource.retry}>重试</button></p>
    : <p className="pc-muted" role="status">正在读取{subject}…</p>;
}

export function ProductHistory({ appId, kind, active }) {
  const [open, setOpen] = useState(false);
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState('');
  const history = useResource('/api/admin/apps/' + appId + '/versions?type=commerce&kind=' + kind + '&offset=' + offset, active);
  const detail = useResource(selected && '/api/commerce/versions/' + selected);
  const close = () => { setOpen(false); setSelected(''); setOffset(0); };
  function page(next) { setOffset(next); setSelected(''); }
  return <>
    <button className="admin-action" onClick={() => setOpen(true)}>历史版本{history.data ? ' (' + (history.data.total ?? history.data.versions.length) + ')' : ''}</button>
    {open && <ProductDialog title="已发布不可变历史版本与快照" onClose={close}>
      <p className="pc-muted">{editionLabel(kind)}商品版本按生效时间排列，可按版本 ID 回读发布时的完整货架。</p>
      {!history.data ? <ReadStatus resource={history} subject="版本列表" /> : <>
        {!history.data.versions.length && <p>当前范围还没有已发布版本。</p>}
        <div className="pc-history-list">{history.data.versions.map(version => <article key={version.id} className="pc-panel pc-row">
          <div><strong className="pc-code">{version.versionCode}</strong> <span className="pc-badge">{version.region} / {version.currency}</span>{' '}
            <span className="pc-badge" data-tone={active === version.id ? 'published' : ''}>{active === version.id ? '生效中' : new Date(version.effectiveAt) > new Date() ? '待生效' : '历史版本'}</span>
            <p className="pc-muted">{formatDateTime(version.effectiveAt)} · {version.changeSummary} · {version.itemCount} 张卡</p>
          </div>
          <button aria-pressed={selected === version.id} onClick={() => setSelected(version.id)}>回读快照</button>
        </article>)}</div>
        {(offset > 0 || history.data.total > 100) && <div className="pc-actions">
          <button disabled={!offset} onClick={() => page(offset - 100)}>上一页</button>
          <span>第 {offset / 100 + 1} 页</span>
          <button disabled={offset + 100 >= history.data.total} onClick={() => page(offset + 100)}>下一页</button>
        </div>}
      </>}
      {selected && <section className="pc-panel"><h3>只读快照</h3>
        {detail.data ? <pre>{JSON.stringify(detail.data.version, null, 2)}</pre> : <ReadStatus resource={detail} subject="版本快照" />}
      </section>}
    </ProductDialog>}
  </>;
}

export function ProductShelf({ active, cards, kind, currency, onEdit }) {
  const [includeDrafts, setIncludeDrafts] = useState(false);
  const live = useResource(active && '/api/commerce/versions/' + active.id);
  const draftCards = cards.filter(card => card.publishStatus !== 'published');
  const published = (live.data?.version.cardsSnapshot ?? []).map(card => ({ ...card, id: card.cardId, publishStatus: 'published' }));
  const listed = includeDrafts ? [...published, ...draftCards].sort(byRank) : published;
  return <section className="pc-panel">
    <header className="pc-row"><h3>整版用户侧货架预览（{editionLabel(kind)} · 线上实际可见 {active?.liveCardCount ?? 0} 张）</h3>
      <label><input type="checkbox" checked={includeDrafts} onChange={event => setIncludeDrafts(event.target.checked)} /> 同时预览未上架 / 待更新卡片 ({draftCards.length})</label>
    </header>
    {active && !live.data ? <ReadStatus resource={live} subject="生效版本货架" /> : !listed.length ? <p>当前暂无可预览的商品卡。</p>
      : <div className="pc-grid">{listed.map(card => <article className="pc-face" data-draft={card.publishStatus !== 'published'} key={card.id + ':' + card.publishStatus}>
        <div className="pc-row"><span className="pc-code">{card.tierId}</span><ProductStatus status={card.publishStatus} /></div>
        <span className="pc-muted">{typeLabel(card)} · rank {card.tierRank}</span>
        <ProductFace card={card} kind={kind} currency={currency} />
        {cards.some(draft => draft.id === card.id) && <button onClick={() => onEdit(card.id)}>编辑此商品卡</button>}
      </article>)}</div>}
  </section>;
}
