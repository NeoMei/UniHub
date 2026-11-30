import { deepSeekFlashRoute } from '../../../src/commerce/deepseek-pricing.js';
import React, { useEffect, useState } from 'react';
import { History, Plus, RefreshCw, ShieldAlert } from 'lucide-react';
import { AdminField, AdminProductScope, AdminSelect } from '../components/AdminControls.jsx';
import { AdminProductCard } from '../components/AdminProductCard.jsx';
import { apiRequest, formatDateTime, formatMoney } from '../lib/api.js';

export function AdminAppsPage({ session }) {
  const [apps, setApps] = useState([]);
  const [name, setName] = useState('');
  const [redirectUri, setRedirectUri] = useState('https://app.example.test/auth/callback');
  const [secretBanner, setSecretBanner] = useState('');
  const [errMsg, setErrMsg] = useState('');

  async function load() {
    const res = await apiRequest('/api/admin/apps');
    setApps(res.data.apps ?? []);
  }
  useEffect(() => { load().catch((e) => setErrMsg(e.message)); }, []);

  async function createApp(e) {
    e.preventDefault();
    try {
      const res = await apiRequest('/api/admin/apps', {
        method: 'POST', csrf: session.csrf, body: { name, redirectUris: [redirectUri] },
      });
      setSecretBanner(`应用 ${res.data.app.name} 已创建，Client Secret（仅展示一次）：${res.data.clientSecret}`);
      setName('');
      await load();
    } catch (e2) {
      setErrMsg(e2.message);
    }
  }

  async function rotateSecret(appId) {
    try {
      const res = await apiRequest(`/api/admin/apps/${appId}/rotate-secret`, { method: 'POST', csrf: session.csrf, body: {} });
      setSecretBanner(`新 Client Secret（仅展示一次）：${res.data.clientSecret}`);
    } catch (e2) {
      setErrMsg(e2.message);
    }
  }

  return (
    <div className="admin-page space-y-6">
      <h1 className="admin-title">应用登记与凭证管理</h1>
      {errMsg && <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{errMsg}</div>}
      {secretBanner && <div className="rounded-xl border border-[#35C4A3] bg-[#35C4A3]/10 p-4 font-mono text-xs break-all">{secretBanner}</div>}

      {session.isPlatformOperator && (
        <form onSubmit={createApp} className="rounded-2xl border border-[#DEE8EC] bg-white p-5 grid gap-3 sm:grid-cols-3 items-end">
          <AdminField label="应用名称">
            <input value={name} onChange={(e) => setName(e.target.value)} required />
          </AdminField>
          <AdminField label="回调地址 (Redirect URI)">
            <input value={redirectUri} onChange={(e) => setRedirectUri(e.target.value)} required />
          </AdminField>
          <button type="submit" className="admin-action primary">
            <Plus className="h-4 w-4" /> 登记新应用
          </button>
        </form>
      )}

      <div className="space-y-3">
        {apps.map((app) => (
          <div key={app.id} className="rounded-2xl border border-[#DEE8EC] bg-white p-5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="font-bold text-[#142B35]">{app.name}</div>
              <div className="font-mono text-xs text-[#142B35]/60">ID: {app.id} · 版本数: {app.publishedVersionCount ?? 0}</div>
            </div>
            {session.isPlatformOperator && (
              <button type="button" onClick={() => rotateSecret(app.id)} className="admin-action">
                <RefreshCw className="h-3.5 w-3.5" /> 轮换 Client Secret
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export function AdminCommercePage({ session }) {
  return (
    <AdminProductScope title="商品管理">
      {(appId, kind) => <CommerceCards session={session} appId={appId} kind={kind} />}
    </AdminProductScope>
  );
}

function CommerceCards({ session, appId, kind }) {
  const [drafts, setDrafts] = useState(null);
  const [versions, setVersions] = useState([]);
  const [showVersions, setShowVersions] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [productType, setProductType] = useState('membership');
  const [billingCycle, setBillingCycle] = useState('monthly');
  const [validDays, setValidDays] = useState(90);
  const [tierId, setTierId] = useState('custom_pro');
  const [priceMinor, setPriceMinor] = useState(9900);
  const [baseCredits, setBaseCredits] = useState(2000);
  const [bonusCredits, setBonusCredits] = useState(500);
  const [displayName, setDisplayName] = useState('Pro 月付');
  const [msg, setMsg] = useState('');

  async function loadDrafts() {
    setDrafts(null);
    setError('');
    const [d, v] = await Promise.all([
      apiRequest(`/api/admin/apps/${appId}/product-drafts?kind=${kind}`),
      apiRequest(`/api/admin/apps/${appId}/versions?type=commerce`),
    ]);
    setDrafts(d.data.cards ?? []);
    setVersions(v.data.versions ?? []);
  }

  useEffect(() => { loadDrafts().catch(e => setError(e.message)); }, [appId, kind]);

  async function createCard(e) {
    e.preventDefault();
    const isPack = productType === 'credit_pack';
    const rule = isPack
      ? { priceMinor: Number(priceMinor), packCredits: Number(baseCredits), validDays: Number(validDays), packEligibility: 'active_member' }
      : { billingCycle, priceMinor: Number(priceMinor), baseCredits: Number(baseCredits), bonusCredits: Number(bonusCredits) };
    const benefitText = isPack
      ? `${validDays} 天有效期，到账 ${baseCredits} 积分`
      : `每${billingCycle === 'yearly' ? '年按月' : '月'} ${baseCredits} + ${bonusCredits} 积分`;
    setBusy(true);
    setError('');
    setMsg('');
    try {
      await apiRequest(`/api/admin/apps/${appId}/product-drafts`, {
        method: 'POST',
        csrf: session.csrf,
        body: {
          accountKind: kind,
          productType,
          tierId,
          tierRank: drafts.length * 10 + 10,
          rule,
          display: { name: displayName, description: `${displayName} ${isPack ? '积分包' : '订阅方案'}`, benefits: [benefitText] },
        },
      });
      setMsg('草稿已创建。');
      setShowForm(false);
      await loadDrafts();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function deleteDraft(cardId) {
    setBusy(true);
    setError('');
    setMsg('');
    try {
      await apiRequest(`/api/admin/apps/${appId}/product-drafts/${cardId}`, {
        method: 'DELETE', csrf: session.csrf,
      });
      setMsg('草稿卡已删除。');
      await loadDrafts();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function publishSingle(cardId, action) {
    setBusy(true);
    setError('');
    setMsg('');
    try {
      await apiRequest(`/api/admin/apps/${appId}/product-drafts/${cardId}/${action}`, {
        method: 'POST', csrf: session.csrf, body: {},
      });
      setMsg(action === 'publish' ? '单卡已独立上架生成不可变版本快照。' : '单卡已独立下架，历史订单仍可回读原版本。');
      await loadDrafts();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="product-cards-heading" className="space-y-4">
      <div className="admin-section-heading">
        <h2 id="product-cards-heading">商品卡 {drafts && <span className="admin-count">{drafts.length}</span>}</h2>
        <div className="admin-section-actions">
          <button type="button" className="admin-action quiet" aria-expanded={showVersions} aria-controls="commerce-history"
            disabled={!drafts} onClick={() => setShowVersions(open => !open)}>
            <History aria-hidden="true" size={16} /> 历史版本 <span className="admin-count">{versions.length}</span>
          </button>
          <button type="button" className="admin-action primary" aria-expanded={showForm} aria-controls="commerce-create"
            disabled={!drafts || busy} onClick={() => setShowForm(open => !open)}>
            <Plus aria-hidden="true" size={16} /> 新建草稿
          </button>
        </div>
      </div>

      {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {msg && <div role="status" className="rounded-lg border border-[#b8dcd5] bg-[#edf8f4] p-3 text-sm">{msg}</div>}

      {showVersions && (
        <section id="commerce-history" aria-label="应用版本历史" className="rounded-xl border border-[#d5e1e4] bg-white p-5">
          <h3 className="mb-2 font-semibold">应用版本历史</h3>
          {versions.length === 0 && <p className="text-sm text-[#4d646e]">此应用还没有发布记录。</p>}
          <ul className="divide-y divide-[#e2ebed]">
            {versions.map(v => (
              <li key={v.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5 text-sm">
                <div className="min-w-0 break-words">{v.changeSummary}<div className="break-all font-mono text-xs text-[#536b76]">{v.versionCode}</div></div>
                <time className="text-xs text-[#536b76]">{formatDateTime(v.effectiveAt)}</time>
              </li>
            ))}
          </ul>
        </section>
      )}

      {showForm && <form id="commerce-create" onSubmit={createCard} className="rounded-xl border border-[#d5e1e4] bg-white p-5">
        <h3 className="mb-4 font-semibold">新建商品草稿</h3>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <AdminField label="商品类型">
            <AdminSelect value={productType} onChange={(e) => setProductType(e.target.value)}>
              <option value="membership">订阅会员</option>
              <option value="credit_pack">加量积分包</option>
            </AdminSelect>
          </AdminField>
          <AdminField label="Tier ID">
            <input value={tierId} onChange={(e) => setTierId(e.target.value)} required />
          </AdminField>
          <AdminField label="对客名称">
            <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} required />
          </AdminField>
          <AdminField label="单价（最小货币单位）">
            <input type="number" min="0" value={priceMinor} onChange={(e) => setPriceMinor(e.target.value)} required />
          </AdminField>
          <AdminField label={productType === 'credit_pack' ? '包内积分' : '基础积分'}>
            <input type="number" min="0" value={baseCredits} onChange={(e) => setBaseCredits(e.target.value)} required />
          </AdminField>
          {productType === 'membership' ? (
            <>
              <AdminField label="赠送积分">
                <input type="number" min="0" value={bonusCredits} onChange={(e) => setBonusCredits(e.target.value)} required />
              </AdminField>
              <AdminField label="计费周期">
                <AdminSelect value={billingCycle} onChange={(e) => setBillingCycle(e.target.value)}>
                  <option value="monthly">按月</option>
                  <option value="yearly">按年</option>
                </AdminSelect>
              </AdminField>
            </>
          ) : (
            <AdminField label="有效天数">
              <input type="number" min="1" value={validDays} onChange={(e) => setValidDays(e.target.value)} required />
            </AdminField>
          )}
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="submit" disabled={busy || !drafts} className="admin-action primary">保存草稿</button>
          <button type="button" disabled={busy} className="admin-action" onClick={() => setShowForm(false)}>收起</button>
        </div>
      </form>}

      {drafts === null ? (
        <div className="admin-empty">
          {error ? <button type="button" className="admin-action" onClick={() => loadDrafts().catch(e => setError(e.message))}>重新读取</button> : '正在读取商品卡…'}
        </div>
      ) : drafts.length === 0 ? (
        <p className="admin-empty">当前应用的{kind === 'personal' ? '个人版' : '企业版'}暂无商品卡。</p>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {drafts.map(card => <AdminProductCard key={card.id} card={card} currency={session.currency} busy={busy} onPublish={publishSingle} onDelete={deleteDraft} />)}
        </div>
      )}
    </section>
  );
}

export function AdminPricingPage({ session }) {
  return (
    <AdminProductScope title="模型路由与售价">
      {(appId, kind) => <RoutePricing session={session} appId={appId} kind={kind} />}
    </AdminProductScope>
  );
}

function RoutePricing({ session, appId, kind }) {
  const isUs = session.region === 'us';
  const [activeVer, setActiveVer] = useState();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [cpc, setCpc] = useState(isUs ? 1500 : 200);
  const [msg, setMsg] = useState('');

  async function loadPricing() {
    setError('');
    setActiveVer(undefined);
    const res = await apiRequest(`/api/admin/apps/${appId}/route-pricing?kind=${kind}`);
    setActiveVer(res.data.activeVersion ?? null);
    if (res.data.activeVersion?.creditsPerCurrency) {
      setCpc(res.data.activeVersion.creditsPerCurrency);
    } else {
      setCpc(isUs ? 1500 : 200);
    }
  }

  useEffect(() => { loadPricing().catch(e => setError(e.message)); }, [appId, kind, isUs]);

  async function publishDefaultFiveRoutes() {
    setSaving(true);
    setMsg('');
    setError('');
    try {
      await apiRequest(`/api/admin/apps/${appId}/route-pricing/publish`, {
        method: 'POST',
        csrf: session.csrf,
        body: {
          accountKind: kind,
          creditsPerCurrency: Number(cpc),
          routes: [
            ...(!isUs ? [deepSeekFlashRoute] : []),
            { modelId: 'text-embedding-v4', routeId: 'ali:text-embedding-v4', operation: 'embedding', unit: '1K tokens', minBillableQty: '0.04', meterVersion: 'm_ali_emb_v4', routerRateVersion: 'r_ali_v1', baseAmountDecimal: isUs ? '0.00007' : '0.0005', unihubMultiplier: '1.00' },
            { modelId: 'gte-rerank-v2', routeId: 'ali:gte-rerank-v2', operation: 'rerank', unit: '1K tokens', minBillableQty: '0.1', meterVersion: 'm_ali_rerank_v2', routerRateVersion: 'r_ali_v1', baseAmountDecimal: isUs ? '0.00014' : '0.001', unihubMultiplier: '1.10' },
            { modelId: 'doubao-seedream-5-5-261028', routeId: 'volc:doubao-seedream-5-5-261028', operation: 'image_generation', unit: '张', minBillableQty: '1', meterVersion: 'm_volc_seedream_55_v1', routerRateVersion: 'r_volc_v1', baseAmountDecimal: isUs ? '0.03' : '0.20', unihubMultiplier: '1.15' },
            { modelId: 'qwen3-vl-embedding', routeId: 'ali:qwen3-vl-embedding', operation: 'multimodal_embedding', unit: '1K tokens', minBillableQty: '0.1', meterVersion: 'm_ali_vl_emb_v1', routerRateVersion: 'r_ali_v1', baseAmountDecimal: isUs ? '0.00028' : '0.002', unihubMultiplier: '1.10' },
            { modelId: 'PaddleOCR-VL-1.6', routeId: 'baidu:PaddleOCR-VL-1.6', operation: 'ocr_parse', unit: '页', minBillableQty: '1', meterVersion: 'm_baidu_ocr_16_v1', routerRateVersion: 'r_baidu_v1', baseAmountDecimal: isUs ? '0.005' : '0.03', unihubMultiplier: '1.20' },
          ],
        },
      });
      setMsg('已校验最小计费粒度并发布云端 API 路由定价版本。');
      await loadPricing();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">
        {error} {activeVer === undefined && <button className="admin-action" onClick={() => loadPricing().catch(e => setError(e.message))}>重新读取</button>}
      </div>}
      {msg && <div role="status" className="rounded-lg border border-[#b8dcd5] bg-[#edf8f4] p-3 text-sm">{msg}</div>}

      <div className="rounded-2xl border border-[#DEE8EC] bg-white p-5 flex flex-wrap items-end justify-between gap-3">
        <AdminField label="每单位本位币可兑换积分">
          <input type="number" value={cpc} onChange={(e) => setCpc(e.target.value)} />
        </AdminField>
        <button type="button" onClick={publishDefaultFiveRoutes} disabled={saving || activeVer === undefined} className="admin-action primary">
          发布云端路由基线定价
        </button>
      </div>

      <div className="rounded-2xl border border-[#DEE8EC] bg-white p-5 space-y-2 overflow-x-auto">
        <div className="text-xs font-semibold text-[#142B35]/60">当前生效版本：{activeVer === undefined ? '—' : activeVer?.versionCode ?? '未发布'}</div>
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-[#DEE8EC] text-xs text-[#142B35]/60">
              <th className="py-2 pr-3">Model ID</th>
              <th className="py-2 pr-3">Route ID</th>
              <th className="py-2 pr-3">基础单价</th>
              <th className="py-2 pr-3">倍率</th>
              <th className="py-2">最小粒度单位(1e-6)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#DEE8EC]">
            {(activeVer?.routesSnapshot ?? []).map((r) => (
              <tr key={r.routeId}>
                <td className="py-2 pr-3 font-mono text-xs">{r.modelId}</td>
                <td className="py-2 pr-3 font-mono text-xs">{r.routeId}</td>
                <td className="py-2 pr-3 tabular-nums">{r.baseAmountDecimal}</td>
                <td className="py-2 pr-3 tabular-nums">{r.unihubMultiplier}x</td>
                <td className="py-2 tabular-nums font-mono text-xs">{r.minLedgerUnits}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function AdminOperationsPage({ session }) {
  const [overview, setOverview] = useState(null);
  const [recon, setRecon] = useState(null);
  const [diffs, setDiffs] = useState([]);
  const [failedLago, setFailedLago] = useState([]);
  const [settings, setSettings] = useState([]);
  const [settingKey, setSettingKey] = useState('proxy_display_domain');
  const [settingVal, setSettingVal] = useState('gateway.unihub.example');
  const [msg, setMsg] = useState('');

  async function loadAll() {
    const [ov, rc, df, lg, st] = await Promise.all([
      apiRequest('/api/admin/overview'),
      apiRequest('/api/admin/billing/reconciliation'),
      apiRequest('/api/admin/platform-differences'),
      apiRequest('/api/admin/lago/failed'),
      apiRequest('/api/admin/settings'),
    ]);
    setOverview(ov.data);
    setRecon(rc.data);
    setDiffs(df.data.differences ?? []);
    setFailedLago(lg.data.orders ?? []);
    setSettings(st.data.settings ?? []);
  }

  useEffect(() => { loadAll().catch((e) => setMsg(e.message)); }, []);

  async function runAction(url, label) {
    try {
      await apiRequest(url, { method: 'POST', csrf: session.csrf, body: {} });
      setMsg(`${label} 执行完毕。`);
      await loadAll();
    } catch (e) {
      setMsg(e.message);
    }
  }

  async function saveSetting(e) {
    e.preventDefault();
    try {
      await apiRequest('/api/admin/settings', {
        method: 'PUT', csrf: session.csrf, body: { key: settingKey, value: settingVal },
      });
      setMsg('非敏感运行参数已更新。');
      await loadAll();
    } catch (err) {
      setMsg(err.message);
    }
  }

  return (
    <div className="admin-page space-y-6">
      <h1 className="admin-title">平台对账、运维调度与非密钥配置</h1>
      {msg && <div className="rounded-xl border border-[#35C4A3] bg-[#35C4A3]/10 p-3 text-sm">{msg}</div>}

      <nav aria-label="服务后台" className="flex flex-wrap gap-3">
        {[
          ['/llmrouter', '万流 LLMRouter'],
          ['/auth', 'Logto 管理控制台'],
          ['/paylab', 'Lago 账单后台'],
        ].map(([href, label]) => (
          <a key={href} href={href} className="admin-action">{label}</a>
        ))}
      </nav>

      <div className="grid gap-4 sm:grid-cols-4">
        <div className="rounded-2xl border border-[#DEE8EC] bg-white p-4"><div className="text-xs text-[#142B35]/65">现金/积分守恒状态</div><div className="mt-1 text-lg font-bold text-[#087F8C]">{recon ? (recon.ok ? '守恒一致' : '异常待核') : '—'}</div></div>
        <div className="rounded-2xl border border-[#DEE8EC] bg-white p-4"><div className="text-xs text-[#142B35]/65">生效订阅数</div><div className="mt-1 text-lg font-bold">{overview?.activeSubscriptionsCount ?? '--'}</div></div>
        <div className="rounded-2xl border border-[#DEE8EC] bg-white p-4"><div className="text-xs text-[#142B35]/65">在途预扣数</div><div className="mt-1 text-lg font-bold">{overview?.openHoldsCount ?? '--'}</div></div>
        <div className="rounded-2xl border border-[#DEE8EC] bg-white p-4"><div className="text-xs text-[#142B35]/65">平台差异记录</div><div className="mt-1 text-lg font-bold">{overview?.platformDifferencesCount ?? '--'}</div></div>
      </div>

      <div className="flex flex-wrap gap-3">
        <button type="button" onClick={() => runAction('/api/internal/billing/outbox/process', 'Outbox 队列重放')} className="admin-action primary">执行 Outbox 队列</button>
        <button type="button" onClick={() => runAction('/api/internal/billing/renewals/process', '订阅续费与按月发分')} className="admin-action">执行续费检查</button>
        <button type="button" onClick={() => runAction('/api/internal/billing/holds/reconcile', '超期预扣巡检')} className="admin-action">巡检超期预扣</button>
      </div>

      {failedLago.length > 0 && (
        <div className="rounded-2xl border border-[#DEE8EC] bg-white p-5 space-y-2">
          <div className="text-sm font-bold">Lago 开票同步失败重试队列 ({failedLago.length})</div>
          {failedLago.map((o) => (
            <div key={o.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#F3F8FA] p-3 text-xs">
              <div className="font-mono">
                {o.orderNo} · {formatMoney(o.paidMinor, o.currency)} · {o.lastError || 'sync_failed'}
              </div>
              <button
                type="button"
                onClick={() => runAction(`/api/admin/lago/retry/${o.id}`, `重试开票 ${o.orderNo}`)}
                className="admin-action primary"
              >
                重试开票
              </button>
            </div>
          ))}
        </div>
      )}

      <form onSubmit={saveSetting} className="rounded-2xl border border-[#DEE8EC] bg-white p-5 grid gap-3 sm:grid-cols-3 items-end">
        <AdminField label="参数键（禁止密钥/证书名）">
          <input value={settingKey} onChange={(e) => setSettingKey(e.target.value)} required />
        </AdminField>
        <AdminField label="参数值">
          <input value={settingVal} onChange={(e) => setSettingVal(e.target.value)} required />
        </AdminField>
        <button type="submit" className="admin-action primary">保存运行配置</button>
      </form>

      {settings.length > 0 && (
        <div className="rounded-2xl border border-[#DEE8EC] bg-white p-5 text-xs space-y-1.5">
          <div className="font-bold text-sm mb-2">已保存非敏感运行配置</div>
          {settings.map((s) => <div key={s.key} className="font-mono">{s.key} = {JSON.stringify(s.value)}</div>)}
        </div>
      )}

      {diffs.length > 0 && (
        <div className="rounded-2xl border border-[#DEE8EC] bg-white p-5 space-y-2">
          <div className="flex items-center gap-2 text-sm font-bold"><ShieldAlert className="h-4 w-4 text-amber-600" /> 平台超额/超时成本差异明细</div>
          {diffs.map((d) => (
            <div key={d.id} className="rounded-xl bg-[#F3F8FA] p-3 text-xs font-mono">
              hold={d.holdId} · reason={d.reason} · expected={d.expectedUnits} · settled={d.settledUnits} · diff={d.diffUnits}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
