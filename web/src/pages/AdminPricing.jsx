import React, { useEffect, useRef, useState } from 'react';
import { AdminProductScope } from '../components/AdminControls.jsx';
import { apiRequest, formatDateTime } from '../lib/api.js';
import { computeMinLedgerUnits, computeUnitLedgerUnits, parseDecimalScaled12, validateRoutePricingPublishInput } from '../../../src/commerce/validation.js';
import { deepSeekPrices } from '../../../src/commerce/deepseek-pricing.js';
import './admin-apps-pricing.css';

const messages = {
  route_catalog_not_configured: '尚未配置 LLMRouter 计量目录地址，请联系平台管理员。',
  route_catalog_unavailable: '无法读取 LLMRouter 计量目录，请检查网关连接后重试。',
  route_catalog_changed: '网关路由或计量版本已变化，请刷新目录并核对定价。',
  invalid_route_catalog: '网关目录缺少有效的路由计量字段，或账区、币种不匹配。',
  invalid_metering_manifest: '请核对清单的账区、币种和逐路由计量字段，支持 1–200 条路由。',
  app_forbidden: '没有此应用的运营权限。',
  invalid_credits_per_currency: '每单位本位币对应的积分数应为 1–1,000,000 的整数。',
  invalid_effective_at: '请选择有效的生效时刻。',
  invalid_routes: '草稿需包含 1–200 条具有完整计量信息的路由。',
  no_enabled_routes: '请至少启用一条路由。',
  invalid_entitlement_filter: '权益过滤键需使用 key=value 格式。',
  invalid_route_pricing: '请核对售价系数与计量精度，最多支持 12 位小数。',
  granularity_underflow: '最小计费粒度归零，请调整售价系数或换算比例。',
  effective_at_conflict: '同一适用范围已有此生效时刻的版本，请更改时间。',
};
const meteringSteps = {
  receipt_store_unconfigured: <>请在计费桥配置持久回执目录 <code>UNIHUB_RECEIPT_STATE_DIR</code>，启动服务后重新拉取目录。</>,
  receipt_unavailable: <>检查万流计费桥到网关用量回执接口的连接，确认中继 Key 能读取自己的消费记录，然后重新拉取目录。</>,
  pricing_unavailable: '检查万流计费桥到网关定价接口的连接，核对模型费率与每单位网关消费额度的本位币金额，然后重新拉取目录。',
};

function issue(code, routeId) {
  return [routeId, messages[code] || `请求失败（${code}）。`].filter(Boolean).join(' · ');
}

function useRead(path, revision = 0) {
  const [request, setRequest] = useState({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setRequest({});
    if (path) apiRequest(path).then(({ data }) => { if (current) setRequest({ path, data }); })
      .catch(error => { if (current) setRequest({ path, error: issue(error.code) }); });
    return () => { current = false; };
  }, [path, revision, attempt]);
  return { ...(request.path === path ? request : {}), retry: () => setAttempt(n => n + 1) };
}

function ReadState({ query }) {
  return query.error
    ? <div className="ap-note error" role="alert">{query.error} <button className="admin-action" onClick={query.retry}>重试</button></div>
    : <p className="ap-muted" role="status">正在读取…</p>;
}

function VersionHistory({ appId, kind, revision }) {
  const [offset, setOffset] = useState(0);
  const list = useRead(`/api/admin/apps/${appId}/versions?type=pricing&kind=${kind}&offset=${offset}`, revision);
  const [open, setOpen] = useState(false);
  const [id, setId] = useState('');
  const snapshot = useRead(id ? `/api/pricing/versions/${id}` : null);
  const dialog = useRef(null);
  useEffect(() => { if (open) dialog.current?.showModal(); }, [open]);
  const latest = list.data?.versions[0];
  const scheduled = offset === 0 && latest && new Date(latest.effectiveAt) > new Date();
  const total = list.data?.total;
  const count = total ?? (list.data?.versions.length === 100 ? '最近 100' : list.data?.versions.length);
  function turnPage(next) { setId(''); setOffset(next); }
  return <div className="admin-ap ap-history">
    {scheduled && <span className="ap-tag" data-tone="warn">已排期 · {formatDateTime(latest.effectiveAt)} 生效</span>}
    <button className="admin-action" onClick={() => setOpen(true)}>历史版本{count !== undefined && ` (${count})`}</button>
    {open && <dialog className="ap-dialog" ref={dialog} onClose={() => { setOpen(false); turnPage(0); }} aria-label="定价历史版本">
      <div className="ap-stack"><header className="ap-row"><h2>定价历史版本</h2><button autoFocus className="admin-action" onClick={() => dialog.current.close()}>关闭</button></header>
        {!list.data ? <ReadState query={list} /> : !list.data.versions.length ? <p className="admin-empty">当前范围尚无已发布版本。</p> :
          <ul className="ap-operators">{list.data.versions.map(v => <li key={v.id} className="ap-row">
            <div><strong className="ap-mono">{v.versionCode}</strong><p className="ap-muted">{new Date(v.effectiveAt) > new Date() ? '待生效 · ' : ''}{formatDateTime(v.effectiveAt)} 生效 · {v.itemCount} 条路由</p></div>
            <button className="admin-action" aria-pressed={id === v.id} onClick={() => setId(v.id)}>查看快照</button>
          </li>)}</ul>}
        {(offset > 0 || total > 100) && <div className="ap-actions">
          <button className="admin-action" disabled={!offset} onClick={() => turnPage(offset - 100)}>上一页</button>
          <span>第 {offset / 100 + 1} 页</span>
          <button className="admin-action" disabled={total === undefined || offset + 100 >= total} onClick={() => turnPage(offset + 100)}>下一页</button>
        </div>}
        {id && (snapshot.data ? <pre>{JSON.stringify(snapshot.data.version, null, 2)}</pre> : <ReadState query={snapshot} />)}
      </div>
    </dialog>}
  </div>;
}

function credits(units) {
  if (units === null) return '—';
  const whole = units / 1_000_000n;
  const fraction = (units % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : String(whole);
}

function FirstVersion({ appId, kind, currency, region, csrf, busy, onBusy, onImport }) {
  const [mode, setMode] = useState('');
  const [source, setSource] = useState('');
  const [edition, setEdition] = useState(kind);
  const [raw, setRaw] = useState('');
  const [error, setError] = useState('');
  const apps = useRead(mode === 'version' ? '/api/admin/apps' : null);
  const version = useRead(mode === 'version' && source ? `/api/admin/apps/${source}/route-pricing?kind=${edition}` : null);
  const original = version.data?.activeVersion;
  async function importManifest() {
    setError('');
    let body;
    try { body = JSON.parse(raw); } catch { setError('清单不是有效 JSON，请检查后重试。'); return; }
    onBusy('import');
    try {
      const { data } = await apiRequest(`/api/admin/apps/${appId}/route-pricing/validate-catalog`, { method: 'POST', csrf, body });
      onImport({ routes: data.routes, source: '运营计量清单（手动导入）' });
    } catch (e) { setError(issue(e.code)); } finally { onBusy(''); }
  }
  return <div className="ap-inset ap-stack"><h3>初始化首版定价</h3>
    <div className="ap-actions">{[['version', '复用已发布定价'], ['manifest', '导入计量清单']].map(([id, label]) =>
      <button key={id} type="button" className="admin-action" aria-pressed={mode === id} disabled={busy}
        onClick={() => { setMode(id); setError(''); }}>{label}</button>)}</div>
    {mode === 'version' && (apps.data ? <>
      <div className="ap-grid"><label className="admin-field"><span>来源应用</span><select value={source} onChange={e => setSource(e.target.value)}>
        <option value="">选择有运营权限的应用</option>{apps.data.apps.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
      </select></label>
      <label className="admin-field"><span>来源账户类型</span><select value={edition} onChange={e => setEdition(e.target.value)}>
        <option value="personal">个人版</option><option value="enterprise">企业版</option>
      </select></label></div>
      {source && (!version.data ? <ReadState query={version} /> : !original ? <p role="status">来源范围没有当前生效的定价版本。</p> :
        <div className="ap-row"><span><code>{original.versionCode}</code> · {original.routesSnapshot.length} 条路由 · {original.currency} 1 = {original.creditsPerCurrency} 积分</span>
          <button className="admin-action" onClick={() => onImport({ routes: original.routesSnapshot, ratio: original.creditsPerCurrency,
            fxVersion: original.fxVersion, source: `已发布版本 ${original.versionCode}` })}>复制到当前草稿</button></div>)}
    </> : <ReadState query={apps} />)}
    {mode === 'manifest' && <>
      <label className="admin-field"><span>已核实的一层费率与计量清单（JSON）</span><textarea rows={5} spellCheck={false} value={raw} onChange={e => setRaw(e.target.value)} /></label>
      <p>顶层填写 region（{region}）、currency（{currency}）和 routes 数组。每条路由需提供 modelId、routeId、operation、unit、meterVersion、routerRateVersion，以及十进制字符串 baseAmountDecimal、minBillableQty。</p>
      <div><button className="admin-action" disabled={busy || !raw.trim()} onClick={importManifest}>校验并导入草稿</button></div>
    </>}
    {error && <p className="ap-error" role="alert">{error}</p>}
  </div>;
}

function CatalogModelName({ id, model }) {
  return <><strong>{model?.displayName || id}</strong>
    {model?.displayName && <small><code>{id}</code></small>}
    {model?.compatibilityIds?.length > 0 && <details><summary>兼容调用 ID（{model.compatibilityIds.length}）</summary>
      {model.compatibilityIds.map(alias => <small key={alias}><code>{alias}</code></small>)}</details>}</>;
}

function RouteRow({ route, model, source, latest, ratio, currency, published, update, remove, focusPrice }) {
  const input = { ...route, creditsPerCurrency: ratio };
  const perUnit = computeUnitLedgerUnits(input);
  const minimum = computeMinLedgerUnits(input);
  const components = perUnit === null ? null : deepSeekPrices(route, { currency, creditsPerCurrency: ratio });
  const newer = latest && (latest.meterVersion !== route.meterVersion || latest.routerRateVersion !== route.routerRateVersion);
  const metadataChanged = latest && (['modelId', 'operation', 'unit'].some(k => latest[k] !== route[k]) ||
    ['minBillableQty', 'baseAmountDecimal'].some(k => parseDecimalScaled12(latest[k]) !== parseDecimalScaled12(route[k])));
  const multiplier = parseDecimalScaled12(route.unihubMultiplier);
  const invalidPrice = !(multiplier > 0n) || minimum === 0n;
  let priceHint = Number(route.unihubMultiplier) > 1 ? '溢价' : Number(route.unihubMultiplier) < 1 ? '折扣' : '平价';
  if (!(multiplier > 0n)) priceHint = '请输入正数，最多 12 位小数';
  else if (minimum === 0n) priceHint = '最小粒度不足 1 账本单位';
  return <tr>
    <td><CatalogModelName id={route.modelId} model={model} />{source && <small>{source}</small>}<small>{route.routeId}</small><small>{route.operation}</small><small>{published ? '当前版本已包含' : '草稿新增'}</small></td>
    <td><code>{route.meterVersion}</code><small>{route.routerRateVersion}</small>
      {newer ? <div className="ap-stack-small"><span className="ap-tag" data-tone="warn">{latest.meterVersion} / {latest.routerRateVersion}</span>
        <button type="button" className="admin-action" onClick={() => update(latest)}>升级锁版</button></div> :
        latest && <small className={metadataChanged ? 'ap-error' : 'ap-success'}>{metadataChanged ? '同一锁版的计量信息不一致，保留原价' : '已是网关最新锁版'}</small>}
    </td>
    <td><strong>{currency} {route.baseAmountDecimal}</strong><small>每 {route.unit}</small></td>
    <td><input autoFocus={focusPrice} className="ap-coeff" aria-label={`${route.routeId} 售价系数`} value={route.unihubMultiplier} aria-invalid={invalidPrice} inputMode="decimal" maxLength={40}
      onChange={e => update({ unihubMultiplier: e.target.value })} />
      <small className={invalidPrice ? 'ap-error' : ''}>{priceHint}</small>
    </td>
    <td><strong className="ap-price">{credits(perUnit)} 积分 / {route.unit}</strong>
      <small className={minimum === 0n ? 'ap-error' : ''}>最小 {route.minBillableQty} {route.unit} · {minimum?.toString() ?? '—'} 账本单位</small>
      {components && <details><summary>分项售价</summary>{components.map(p => <small key={p.component}>{p.display}</small>)}</details>}
    </td>
    <td><input aria-label={`${route.routeId} 权益过滤键`} placeholder="不限（留空）" value={route.entitlementFilter || ''} onChange={e => update({ entitlementFilter: e.target.value })} /></td>
    <td><button className="admin-action" onClick={remove}>移出草稿</button></td>
  </tr>;
}

function sameRoute(route, other) {
  return other && ['modelId', 'operation', 'unit'].every(k => route[k] === other[k]);
}

function catalogContracts(catalog) {
  return [...(catalog?.routes ?? []), ...(catalog?.independentRoutes ?? []), ...(catalog?.compatibilityRoutes ?? [])];
}

function availableDraft(routes, catalog) {
  if (!catalog) return routes;
  const current = new Map(catalogContracts(catalog).map(r => [r.routeId, r]));
  return routes.filter(r => sameRoute(r, current.get(r.routeId)));
}

function PricingEditor({ data, initialCatalog, initialError, appId, kind, csrf, onPublished, reload }) {
  const active = data.activeVersion;
  const publishedRoutes = active?.routesSnapshot ?? [];
  const path = `/api/admin/apps/${appId}/route-pricing`;
  const [ratio, setRatio] = useState(String(active?.creditsPerCurrency ?? ''));
  const [fxVersion, setFxVersion] = useState(active?.fxVersion || 'fx_native_v1');
  const [draftSource, setDraftSource] = useState('');
  const [date, setDate] = useState('');
  const [routes, setRoutes] = useState(() => availableDraft(publishedRoutes, initialCatalog));
  const [addedRoute, setAddedRoute] = useState('');
  const [catalog, setCatalog] = useState(initialCatalog);
  const [catalogError, setCatalogError] = useState(initialError);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [syncMessage, setSyncMessage] = useState('');
  const gateway = new Map(catalogContracts(catalog).map(r => [r.routeId, r]));
  const models = new Map(catalog?.gatewayModels?.map(m => [m.id, m]));
  const external = new Set(catalog?.independentRoutes?.map(r => r.routeId));
  const legacy = new Set(catalog?.compatibilityRoutes?.map(r => r.routeId));
  const selected = new Set(routes.map(r => r.routeId));
  const pending = (catalog?.routes ?? []).filter(r => !selected.has(r.routeId));
  const pendingIndependent = (catalog?.independentRoutes ?? []).filter(r => !selected.has(r.routeId));
  const publishedById = new Map(publishedRoutes.map(r => [r.routeId, r]));
  const omitted = publishedRoutes.filter(r => !selected.has(r.routeId));
  const outdated = routes.find(r => {
    const latest = gateway.get(r.routeId);
    return latest && (r.meterVersion !== latest.meterVersion || r.routerRateVersion !== latest.routerRateVersion);
  });
  const body = {
    accountKind: kind, creditsPerCurrency: Number(ratio), fxVersion,
    effectiveAt: date ? new Date(date).toJSON() || 'invalid' : undefined,
    routes,
  };
  const validation = validateRoutePricingPublishInput(body);
  const normalized = validation.value;
  const dirty = Boolean(date || ratio !== String(active?.creditsPerCurrency ?? '') ||
    routes.length !== publishedRoutes.length ||
    routes.some(r => {
      const before = publishedById.get(r.routeId);
      return !before || ['routeId', 'modelId', 'operation', 'unit', 'minBillableQty', 'meterVersion', 'routerRateVersion',
        'baseAmountDecimal', 'unihubMultiplier', 'entitlementFilter'].some(k => (r[k] || '') !== (before[k] || ''));
    }));
  const snapshot = normalized && {
    appId, accountKind: kind, region: data.region, currency: data.currency, creditsPerCurrency: normalized.creditsPerCurrency,
    fxVersion: normalized.fxVersion, effectiveAt: dirty ? body.effectiveAt ?? null : active?.effectiveAt, routesSnapshot: normalized.routes,
  };
  const min = normalized?.routes.reduce((a, r) => a === null || BigInt(r.minLedgerUnits) < a ? BigInt(r.minLedgerUnits) : a, null);
  function update(id, change) {
    setError('');
    setRoutes(previous => previous.map(r => r.routeId === id ? { ...r, ...change } : r));
  }
  async function sync() {
    setBusy('sync'); setError(''); setSyncMessage('');
    try {
      const { data: fresh } = await apiRequest(`${path}/catalog?kind=${kind}`);
      const kept = availableDraft(routes, fresh);
      setCatalog(fresh);
      setCatalogError('');
      setRoutes(kept);
      const modelCount = new Set(fresh.routes.map(r => r.modelId)).size + fresh.unmeteredModelIds.length;
      setSyncMessage(`网关返回 ${modelCount} 个模型，${fresh.routes.length} 条已计量路由，${fresh.unmeteredModelIds.length} 个模型待接入计量。` +
        (kept.length < routes.length ? ` 已移出 ${routes.length - kept.length} 条不再匹配目录的草稿路由。` : ''));
    } catch (e) { setCatalogError(issue(e.code)); } finally { setBusy(''); }
  }
  const canPublish = catalog && !catalogError && !outdated && normalized && dirty && !busy;
  async function publish() {
    if (!canPublish) return;
    setError(''); setBusy('publish');
    try {
      const { data: result } = await apiRequest(`${path}/publish`, {
        method: 'POST', csrf, body: { ...body, routes: normalized.routes.map(({ unitLedgerUnits, minLedgerUnits, ...route }) => route) },
      });
      onPublished(result.version);
      reload();
    } catch (e) {
      const message = issue(e.code, e.data?.routeId);
      if (e.code === 'route_catalog_changed') setCatalogError(message);
      else setError(message);
    } finally { setBusy(''); }
  }
  function candidateList(items) {
    return <ul className="ap-candidates">{items.map(r => <li key={r.routeId}>
        <div><CatalogModelName id={r.modelId} model={models.get(r.modelId)} /><small><code>{r.routeId}</code> · {r.operation}</small>
          <small>{data.currency} {r.baseAmountDecimal} / {r.unit} · <code>{r.meterVersion}</code></small></div>
        <button className="admin-action" disabled={Boolean(busy || catalogError)} onClick={() => {
          setError('');
          setAddedRoute(r.routeId);
          const saved = publishedById.get(r.routeId);
          const added = sameRoute(r, saved) ? saved : { ...r, unihubMultiplier: '1', entitlementFilter: '' };
          setRoutes(previous => [added, ...previous]);
        }}>加入对外服务草稿</button>
      </li>)}</ul>;
  }
  return <div className="admin-ap ap-stack">
    <section className="ap-panel ap-stack">
      <div className="ap-row"><div className="ap-actions">
        <span className="ap-tag">{kind === 'enterprise' ? '企业版' : '个人版'} · {data.region} / {data.currency}</span>
        <span className="ap-tag" data-tone={dirty || !active ? 'warn' : 'good'}>{dirty ? '草稿 · 有未发布定价变更' : active ? '已发布生效中' : '暂无生效版本'}</span>
      </div><div className="ap-actions">
        <button className="admin-action" onClick={sync} disabled={Boolean(busy)}>{busy === 'sync' ? '正在拉取…' : '从 LLMRouter 拉取可路由模型'}</button>
        <button className="admin-action primary" onClick={publish} disabled={!canPublish}>{busy === 'publish' ? '正在发布…' : '发布不可变定价版本'}</button>
      </div></div>
      {active && <details className="ap-active"><summary>当前生效版本 <code>{active.versionCode}</code> · {publishedRoutes.length} 条路由</summary>
        <ul>{publishedRoutes.map(r => <li key={r.routeId}><code>{r.routeId}</code> · {r.unit} · 售价系数 {r.unihubMultiplier}</li>)}</ul>
      </details>}
      <fieldset className="ap-pricing-fields ap-divider" disabled={Boolean(busy)}>
        <label className="admin-field"><span>金额换积分比例（每 1 {data.currency}）</span><input type="number" min="1" max="1000000" step="1" value={ratio} onChange={e => setRatio(e.target.value)} /></label>
        <label className="admin-field"><span>版本生效时刻（本地时间，留空立即生效）</span><input type="datetime-local" value={date} onChange={e => setDate(e.target.value)} /></label>
        {normalized ? <span className="ap-tag" data-tone="good">✓ 最低粒度通过 · 最小 {String(min)} 账本单位</span> :
          <span className="ap-note warning">{issue(validation.error, validation.routeId)}</span>}
      </fieldset>
      {catalogError && <p role="alert" className="ap-note error">{catalogError} 请重新拉取目录后发布。</p>}
      {outdated && <p className="ap-note warning">{outdated.routeId} 的锁版已变更，请升级锁版或移出草稿后发布。</p>}
      {error && <p role="alert" className="ap-note error">{error}</p>}
      {syncMessage && <p role="status" className="ap-muted">{syncMessage}</p>}
      {draftSource && <p role="status" className="ap-muted">草稿来源 · {draftSource}</p>}
    </section>
    {catalog && <section className="ap-panel ap-stack" aria-label="待加入对外服务的路由">
      {catalog.gatewayModels && <div className="ap-muted">LLMRouter · {models.size} 个模型</div>}
      <h2>待加入对外服务的路由 <span className="admin-count">{pending.length}</span></h2>
      {pending.length ? candidateList(pending) : <p className="ap-muted">当前目录没有待加入的路由。</p>}
    </section>}
    {(pendingIndependent.length > 0 || catalog?.independentUnmeteredModelIds?.length > 0) && <section className="ap-panel ap-stack" aria-label="独立服务">
      <h2>独立服务</h2>{candidateList(pendingIndependent)}
      {catalog.independentUnmeteredModelIds?.map(id => <p key={id}><code>{id}</code> · 待接入计量</p>)}
    </section>}
    {(catalog?.unmeteredModelIds?.length > 0 || meteringSteps[catalog?.nativeMeteringStatus]) && <section className="ap-panel ap-stack" aria-label="待接入计量的网关模型">
      <h2>待接入计量的网关模型 <span className="admin-count">{catalog.unmeteredModelIds.length}</span></h2>
      <p className="ap-muted">目录中仅有模型 ID 的条目缺少可执行的计量合同。</p>
      <p className="ap-note warning">{meteringSteps[catalog.nativeMeteringStatus] || '请在网关配置模型费率，并在万流计费桥接入该模型的用量回执和计量单位，然后重新拉取目录。'}</p>
      <ul className="ap-discovered-models">{catalog.unmeteredModelIds.map(id => <li key={id}><CatalogModelName id={id} model={models.get(id)} /></li>)}</ul>
    </section>}
    <section className="ap-panel ap-table-panel ap-stack" aria-label="对外服务草稿">
      <header className="ap-row"><h2>对外服务草稿 <span className="admin-count">{routes.length} 条路由</span></h2>
        <span className="ap-muted">对客积分 = 一层基础价 × 售价系数 × 换算比例</span></header>
      {omitted.length > 0 && <p className="ap-note warning">此草稿生效后将移除当前版本中的路由：{omitted.map(r => r.routeId).join('、')}。</p>}
      {routes.length ? <fieldset disabled={Boolean(busy)} className="ap-table-scroll"><table>
        <thead><tr>{['模型 / 路由', '锁定计量 / 费率版本', '一层基础价', '二层售价系数', '对客积分与最小粒度', '权益过滤键', '操作'].map(name => <th key={name}>{name}</th>)}</tr></thead>
        <tbody>{routes.map(r => <RouteRow key={r.routeId} route={r} model={models.get(r.modelId)} source={external.has(r.routeId) ? '独立服务' : legacy.has(r.routeId) ? '已发布的兼容路由' : ''} latest={gateway.get(r.routeId)} published={sameRoute(r, publishedById.get(r.routeId))} focusPrice={r.routeId === addedRoute} currency={data.currency} ratio={Number(ratio)}
          update={change => update(r.routeId, change)} remove={() => {
            setError(''); setRoutes(previous => previous.filter(item => item.routeId !== r.routeId));
          }} />)}</tbody>
      </table></fieldset> : <p className="admin-empty">草稿中尚无路由。请从网关目录选择要对外服务的路由。</p>}
      {!active && <fieldset disabled={Boolean(busy)}><FirstVersion appId={appId} kind={kind} currency={data.currency} region={data.region} csrf={csrf} busy={Boolean(busy)} onBusy={setBusy}
        onImport={({ routes: imported, ratio: sourceRatio, fxVersion: fx, source }) => {
          setError(''); setSyncMessage(''); setDraftSource(source);
          if (sourceRatio) setRatio(String(sourceRatio));
          if (fx) setFxVersion(fx);
          const kept = availableDraft(imported, catalog).filter(r => !legacy.has(r.routeId) || publishedById.has(r.routeId));
          setRoutes(kept.map(r => ({ ...r, unihubMultiplier: r.unihubMultiplier ?? '1' })));
          if (kept.length < imported.length) setSyncMessage(`跳过 ${imported.length - kept.length} 条与当前网关目录不匹配的路由。`);
        }} /></fieldset>}
      <p className="ap-muted">版本生效后，新预扣使用草稿中的路由和售价。在途调用继续按原授权快照结算。</p>
    </section>
    {catalog && <section className="ap-panel ap-stack"><header className="ap-row"><h2>定价版本快照预览</h2><span className="ap-tag">{routes.length} 条草稿路由</span></header>
      {snapshot ? <>{snapshot.effectiveAt === null && <p className="ap-muted">立即生效，服务器在发布时写入生效时刻。</p>}
        <pre>{JSON.stringify(snapshot, null, 2)}</pre></> : <p className="ap-inset">配置通过校验后可预览将要发布的快照。</p>}
    </section>}
  </div>;
}

function ScopePricing({ appId, kind, session, refreshHistory }) {
  const query = useRead(`/api/admin/apps/${appId}/route-pricing?kind=${kind}`);
  const live = useRead(`/api/admin/apps/${appId}/route-pricing/catalog?kind=${kind}`);
  const [published, setPublished] = useState(null);
  return <div className="admin-ap ap-stack">
    {published && <p className="ap-note good" role="status">{new Date(published.effectiveAt) > new Date() ? '已发布，待生效' : '已发布'} {published.versionCode} · 生效时刻 {formatDateTime(published.effectiveAt)}</p>}
    {!query.data ? <ReadState query={query} /> : !live.data && !live.error ? <ReadState query={live} /> : <PricingEditor data={query.data} initialCatalog={live.data} initialError={live.error} appId={appId} kind={kind} csrf={session.csrf} reload={() => { query.retry(); live.retry(); }}
      onPublished={v => { setPublished(v); refreshHistory(); }} />}
  </div>;
}

export function AdminPricingPage({ session, appId, kind, onAppChange, onKindChange }) {
  const [revision, setRevision] = useState(0);
  const allowed = id => Boolean(id && (session?.isPlatformOperator || session?.operatorApps?.some(a => a.id === id)));
  if (!session?.isPlatformOperator && !session?.operatorApps?.length) return <p className="admin-empty" role="alert">当前没有可管理的应用。</p>;
  return <AdminProductScope title="模型路由与售价" session={session} appId={appId} kind={kind} onAppChange={onAppChange} onKindChange={onKindChange}
    actions={(id, k) => allowed(id) && <VersionHistory key={id + k} appId={id} kind={k} revision={revision} />}>
    {(selectedAppId, selectedKind) => allowed(selectedAppId) && <ScopePricing key={selectedAppId + selectedKind} appId={selectedAppId}
      kind={selectedKind} session={session} refreshHistory={() => setRevision(n => n + 1)} />}
  </AdminProductScope>;
}
