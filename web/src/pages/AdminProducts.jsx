import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AdminProductScope } from '../components/AdminControls.jsx';
import { apiRequest } from '../lib/api.js';
import { ProductActions, ProductEditor, ProductStatus } from './AdminProductEditor.jsx';
import { ProductDialog, ProductHistory, ProductShelf } from './AdminProductVersions.jsx';
import { byRank, copyProductForm, editionLabel, priceLabel, readProductForm, toProductForm, typeLabel } from './adminProductForm.js';
import './admin-products.css';

const errorMessages = {
  duplicate_tier_id: '当前范围已使用此商品编码，请更换编码。',
  tier_id_currently_published: '另一张线上商品卡仍在使用此编码。请更换编码，或先更新该线上卡。',
  invalid_pack_eligibility: '积分包购买门槛无效，请在编辑区补齐最低会员档位或更换购买资格后重新上架。',
  invalid_product_card: '商品字段未通过服务端校验，请核对计费规则和展示文案。',
  card_not_found: '商品卡已不存在，请重新读取页面。',
  app_forbidden: '当前账号无权管理此应用。',
  card_currently_published: '该商品卡已上架，请重新读取页面后确认下架或删除。',
  effective_at_conflict: '该生效时间已有版本，请重试。',
};

export function AdminProductsPage({ session, appId, kind = 'personal', onAppChange, onKindChange }) {
  const [active, setActive] = useState(null);
  return <AdminProductScope title="商品卡配置" session={session} appId={appId} kind={kind} onAppChange={onAppChange} onKindChange={onKindChange}
    actions={(id, edition) => <ProductHistory key={id + edition} appId={id} kind={edition} active={active?.scope === id + edition ? active.id : undefined} />}>
    {(id, edition) => <ProductWorkspace key={id + edition} session={session} appId={id} kind={edition} onActive={setActive} />}
  </AdminProductScope>;
}

function omitKey(object, key) {
  const { [key]: removed, ...rest } = object;
  return rest;
}

function ProductWorkspace({ session, appId, kind, onActive }) {
  const base = '/api/admin/apps/' + appId + '/product-drafts';
  const [catalog, setCatalog] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [loadFailed, setLoadFailed] = useState(false);
  const [edits, setEdits] = useState({});
  const [selected, setSelected] = useState('');
  const [filter, setFilter] = useState('all');
  const [shelf, setShelf] = useState(false);
  const [confirm, setConfirm] = useState(null);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const [feedback, setFeedback] = useState(null);
  const [showErrors, setShowErrors] = useState('');
  const [fieldFailure, setFieldFailure] = useState(null);
  const nextId = useRef(0);
  const activeId = catalog?.activeVersion?.id;
  useEffect(() => {
    let current = true;
    apiRequest(base + '?kind=' + kind)
      .then(({ data }) => { if (current) setCatalog(data); })
      .catch(() => { if (current) setLoadFailed(true); });
    return () => { current = false; };
  }, [base, kind, attempt]);
  useEffect(() => {
    onActive({ scope: appId + kind, id: activeId });
  }, [appId, kind, activeId, onActive]);
  const reload = useCallback(() => { setCatalog(null); setLoadFailed(false); setAttempt(n => n + 1); }, []);

  if (!catalog) return <div className="admin-empty" role={loadFailed ? 'alert' : 'status'}>
    {loadFailed ? <>无法读取商品卡配置。 <button className="admin-action" onClick={reload}>重试</button></> : '正在读取商品卡…'}
  </div>;

  const savedCards = catalog.cards;
  const cards = savedCards.map(saved => {
    const form = edits[saved.id];
    if (!form) return saved;
    return { ...saved, ...readProductForm(form, kind).card, publishStatus: saved.publishStatus === 'published' ? 'modified' : saved.publishStatus };
  });
  for (const [id, form] of Object.entries(edits)) {
    if (id.startsWith('local-')) cards.push({ id, local: true, publishStatus: 'new', ...readProductForm(form, kind).card });
  }
  cards.sort(byRank);
  const publishedCount = cards.filter(card => card.publishStatus === 'published').length;
  const pendingCount = cards.length - publishedCount;
  const visible = cards.filter(card => filter === 'all' || (filter === 'published') === (card.publishStatus === 'published'));
  const current = visible.find(card => card.id === selected) ?? visible[0];
  const form = current && (edits[current.id] ?? toProductForm(current));
  const currency = catalog.currency;
  const issues = form && readProductForm(form, kind).errors;

  function editCard(id) {
    setSelected(id); setFilter('all'); setShelf(false);
  }
  function editFields(changes) {
    const next = { ...form, ...changes };
    setEdits(previous => ({ ...previous, [current.id]: next }));
    setSelected(current.id);
    if (filter === 'published') setFilter('all');
    setFieldFailure(null); setFeedback(null);
  }
  function makeLocal(next) {
    const id = 'local-' + (++nextId.current);
    setEdits(previous => ({ ...previous, [id]: next }));
    setFeedback(null); setFieldFailure(null); editCard(id);
    return id;
  }
  function create(type) {
    const lastRank = cards.at(-1)?.tierRank ?? 0;
    makeLocal(toProductForm({ productType: type, tierRank: Math.min(lastRank + 10, 100000) }));
  }
  const write = (url, method, body) => apiRequest(url, { method, csrf: session.csrf, body });
  function upsert(card, version) {
    setCatalog(previous => ({
      ...previous, cards: [...previous.cards.filter(item => item.id !== card.id), card],
      activeVersion: version ? { ...version, liveCardCount: version.cardsSnapshot.length } : previous.activeVersion,
    }));
  }
  async function save(id, input) {
    const { card, errors } = readProductForm(input, kind);
    if (Object.keys(errors).length) {
      editCard(id); setShowErrors(id);
      setFeedback({ error: true, text: '请修正标出的商品字段后重试。' });
      return null;
    }
    const isNew = id.startsWith('local-');
    const { data } = await write(isNew ? base : base + '/' + id, isNew ? 'POST' : 'PUT', card);
    upsert(data.card);
    setEdits(previous => omitKey(previous, id));
    setSelected(previous => previous === id ? data.card.id : previous);
    setShowErrors(''); setFieldFailure(null);
    return data.card;
  }
  async function run(action, card, copyForm) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true); setFeedback(null); setFieldFailure(null);
    let id = card.id;
    try {
      if (action === 'save' || (action === 'publish' && edits[id])) {
        const saved = await save(id, copyForm ?? edits[id]);
        if (!saved) return;
        id = saved.id;
      }
      if (action === 'publish' || action === 'unpublish') {
        const { data } = await write(base + '/' + id + '/' + action, 'POST', {});
        upsert(data.card, data.version);
        setFeedback({ text: '「' + data.card.display.name + '」已' + (action === 'publish' ? '上架' : '下架') + '，生效版本 ' + data.version.versionCode });
      } else if (action === 'delete') {
        if (!card.local) {
          const listed = ['published', 'modified'].includes(card.publishStatus);
          await write(base + '/' + id + (listed ? '?forceUnpublish=true' : ''), 'DELETE');
          reload();
        }
        setEdits(previous => omitKey(previous, id));
        setFeedback({ text: '商品卡已删除。' });
      } else setFeedback({ text: copyForm ? '副本已保存为未上架草稿。' : '当前商品卡草稿已保存。' });
      setConfirm(null);
    } catch (error) {
      const text = errorMessages[error.code] ?? (error.status === 401 ? '登录已失效，请重新登录。'
        : error.status === 403 ? '写入被拒绝，请检查登录状态和应用权限。' : '操作未能确认成功，请检查连接后重试。');
      if (error.code === 'invalid_pack_eligibility') {
        editCard(id); setShowErrors(id);
      }
      if (error.code === 'duplicate_tier_id' || error.code === 'tier_id_currently_published') {
        editCard(id); setFieldFailure({ id, fields: { tierId: text } });
      }
      setFeedback({ text, error: true });
    } finally {
      locked.current = false; setBusy(false);
    }
  }
  function act(action, card) {
    if (action === 'delete' || action === 'unpublish') {
      setFeedback(null); setConfirm({ action, card });
    } else if (action === 'copy') {
      const next = copyProductForm(edits[card.id] ?? toProductForm(card), new Set(cards.map(item => item.tierId)));
      const id = makeLocal(next);
      run('save', { id }, next);
    } else run(action, card);
  }
  const message = feedback && <p className={feedback.error ? 'pc-error' : 'pc-success'} role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>;
  return <div className="pc-wrap pc-main">
    <div className="pc-row"><strong>商品范围　{editionLabel(kind)} · {catalog.region} / {currency}</strong>
      <div className="pc-actions">
        <button disabled={busy} onClick={() => create('membership')}>+ 新增会员卡</button>
        <button disabled={busy} onClick={() => create('credit_pack')}>+ 新增积分包</button>
        <button aria-pressed={shelf} onClick={() => setShelf(!shelf)}>{shelf ? '← 返回单卡编辑' : '整版货架预览 (' + cards.length + ' 张)'}</button>
      </div>
    </div>
    <div className="pc-bar pc-row">
      <div className="pc-actions"><strong>当前线上版本</strong>
        {catalog.activeVersion ? <span className="pc-badge pc-code" data-tone="published" title={catalog.activeVersion.id}>{catalog.activeVersion.versionCode} · 生效中</span> : <span className="pc-badge">尚无生效版本</span>}
        {pendingCount > 0 && <span className="pc-badge" data-tone="modified">{pendingCount} 张未上架 / 待更新</span>}
      </div>
      <div className="pc-actions" role="group" aria-label="筛选商品卡状态">
        {[['all', '全部', cards.length], ['published', '已上架', publishedCount], ['draft', '未上架/待更新', pendingCount]].map(([value, label, count]) =>
          <button key={value} className="pc-filter" aria-pressed={filter === value} onClick={() => setFilter(value)}>{label} ({count})</button>)}
      </div>
    </div>
    {!confirm && message}
    <section className="pc-column">
      <header className="pc-row"><h3>本应用商品卡列表</h3><small className="pc-muted">按 rank 排序 · 下架仅停止新购，历史已购权益不受影响</small></header>
      {visible.length ? <div className="pc-grid">{visible.map(card => <article className="pc-strip" data-selected={card.id === current?.id} key={card.id}>
        <button className="pc-pick" aria-label={'编辑 ' + (card.display.name || '新商品卡')} aria-pressed={card.id === current?.id}
          disabled={busy} onClick={() => editCard(card.id)}>
          <span className="pc-row"><small>#{cards.indexOf(card) + 1}</small><span className="pc-actions"><ProductStatus status={card.publishStatus} /><span className="pc-badge">{typeLabel(card)}</span></span></span>
          <strong>{card.display.name || '待填写商品名称'}</strong>
          <b className="pc-code">{priceLabel(card, kind, currency)}</b>
          <small className="pc-code">{card.tierId || '待填写编码'} · rank {card.tierRank ?? '—'}{edits[card.id] ? ' · 未保存' : ''}</small>
        </button>
        <footer className="pc-row"><div className="pc-actions">
          <button className="pc-link" disabled={busy} onClick={() => act('copy', card)}>复制</button>
          <button className="pc-link pc-danger" disabled={busy} onClick={() => act('delete', card)}>删除</button>
        </div><ProductActions card={card} busy={busy} onAction={act} /></footer>
      </article>)}</div> : <p className="pc-empty">{cards.length ? '当前筛选条件下暂无商品卡。' : '当前范围暂无商品卡，可新增会员卡或积分包。'}</p>}
    </section>
    {shelf ? <ProductShelf active={catalog.activeVersion} cards={cards} kind={kind} currency={currency} onEdit={editCard} />
      : current && <ProductEditor key={current.id} card={current} form={form} errors={issues} showErrors={showErrors === current.id}
          fieldErrors={fieldFailure?.id === current.id ? fieldFailure.fields : {}} dirty={Boolean(edits[current.id])} kind={kind}
          currency={currency} busy={busy} onEdit={editFields} onAction={act} onSave={() => run('save', current)} />}
    {confirm && <ProductDialog title={'确认' + (confirm.action === 'delete' ? '删除' : '下架') + '商品卡「' + (confirm.card.display.name || '新商品卡') + '」？'}
      busy={busy} onClose={() => { setConfirm(null); setFeedback(null); }}>
      <p>{confirm.action === 'delete' ? '此卡将从配置列表移除，已上架的版本同时停止新购。历史订单快照和已购权益保留。'
        : '下架后用户将无法新购此卡，已购订单和权益继续有效，可随时重新上架。'}</p>
      {message}
      <div className="pc-actions pc-end"><button disabled={busy} onClick={() => setConfirm(null)}>取消</button>
        <button className="pc-destructive" disabled={busy} onClick={() => run(confirm.action, confirm.card)}>确认{confirm.action === 'delete' ? '删除' : '下架'}</button></div>
    </ProductDialog>}
  </div>;
}
