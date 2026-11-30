import React, { useEffect, useRef, useState } from 'react';
import { PortalShell, PublicHeader } from './components/Layout.jsx';
import { apiRequest } from './lib/api.js';
import { AboutPage, BrandPage, DocsPage, HomePage } from './pages/PublicPages.jsx';
import { ConsoleOverview } from './pages/ConsoleOverview.jsx';
import {
  EnterprisePage,
  KeysPage,
  ModelsPage,
  OrdersPage,
  SecurityPage,
  StorePage,
  WalletPage,
} from './pages/PortalPages.jsx';
import {
  AdminAppsPage,
  AdminCommercePage,
  AdminOperationsPage,
  AdminPricingPage,
} from './pages/AdminPages.jsx';
import { InviteClaimPage } from './pages/FocusPages.jsx';

export default function App({ initialPage, location = window.location }) {
  const [route, setRoute] = useState(() => location.pathname || '/');
  const [locationSearch, setLocationSearch] = useState(() => location.search);
  const [session, setSession] = useState(initialPage?.session ?? null);
  const [publicApps, setPublicApps] = useState(initialPage?.publicApps ?? []);
  const [regionInfo, setRegionInfo] = useState(initialPage?.regionInfo ?? { region: 'cn', currency: 'CNY' });
  const [handoff, setHandoff] = useState(initialPage?.handoff ?? null);
  const [handoffError, setHandoffError] = useState(initialPage?.handoffError ?? false);
  const [loaded, setLoaded] = useState(Boolean(initialPage));
  const handoffRequestRef = useRef({ id: 0, search: null, promise: null });

  async function refreshSession() {
    try {
      const res = await apiRequest('/api/session');
      setSession(res.data);
    } catch {
      setSession(null);
    }
  }

  function syncHandoff(search) {
    const params = new URLSearchParams(search);
    const handoffKeys = ['app_id', 'redirect_uri', 'action', 'state', 'sku_id', 'tier_id'];
    const hasHandoff = ['app_id', 'redirect_uri', 'action'].some((key) => params.has(key));
    const handoffParams = new URLSearchParams();
    for (const key of handoffKeys) {
      for (const value of params.getAll(key)) handoffParams.append(key, value);
    }
    const handoffSearch = handoffParams.toString();
    const current = handoffRequestRef.current;
    if (!hasHandoff) {
      handoffRequestRef.current = { id: current.id + 1, search: '', promise: null };
      setHandoff(null);
      setHandoffError(false);
      return Promise.resolve();
    }
    if (current.search === handoffSearch && current.promise) return current.promise;

    const id = current.id + 1;
    setHandoff(null);
    setHandoffError(false);
    const promise = apiRequest(`/api/handoff?${handoffSearch}`)
      .then((res) => {
        if (handoffRequestRef.current.id === id) setHandoff(res.data.handoff);
      })
      .catch(() => {
        if (handoffRequestRef.current.id === id) setHandoffError(true);
      });
    handoffRequestRef.current = { id, search: handoffSearch, promise };
    return promise;
  }

  useEffect(() => {
    const onPop = () => {
      setRoute(window.location.pathname || '/');
      setLocationSearch(window.location.search);
      syncHandoff(window.location.search);
    };
    window.addEventListener('popstate', onPop);
    if (!initialPage) {
      Promise.all([
        apiRequest('/api/apps/public').then((res) => {
          setPublicApps(res.data.apps ?? []);
          setRegionInfo({ region: res.data.region, currency: res.data.currency });
        }).catch(() => {}),
        refreshSession(),
        syncHandoff(window.location.search),
      ]).finally(() => setLoaded(true));
    }
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  function navigate(nextPath) {
    const nextUrl = new URL(nextPath, window.location.origin);
    window.history.pushState({}, '', nextPath);
    setRoute(nextUrl.pathname || '/');
    setLocationSearch(nextUrl.search);
    syncHandoff(nextUrl.search);
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  async function switchAccount(accountId) {
    if (!session) return;
    await apiRequest('/api/session/account', { method: 'POST', csrf: session.csrf, body: { accountId } });
    await refreshSession();
  }

  if (!loaded) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F3F8FA] text-sm text-[#142B35]/70">
        正在加载 UniHub...
      </div>
    );
  }

  if (route.startsWith('/invite/')) {
    const token = route.slice('/invite/'.length);
    return <InviteClaimPage token={token} session={session} onNavigate={navigate} onRefreshSession={refreshSession} />;
  }

  const isConsoleOrAdmin = route.startsWith('/console') || route.startsWith('/admin');
  if (isConsoleOrAdmin && !session?.user) {
    return (
      <div className="min-h-screen bg-[#F3F8FA]">
        <PublicHeader route={route} session={session} regionInfo={regionInfo} onNavigate={navigate} />
        <div className="mx-auto max-w-md px-4 py-16 text-center space-y-4">
          <h1 className="text-xl font-bold text-[#142B35]">需要登录 UniHub</h1>
          <p className="text-sm text-[#142B35]/70">请先完成统一身份认证后再访问控制台或运营管理后台。</p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <a href="/login" className="inline-block rounded-xl bg-[#087F8C] px-6 py-2.5 text-sm font-semibold text-white hover:bg-[#066973]">
              前往登录 UniHub
            </a>
            <a href="/register" className="inline-block rounded-xl border border-[#087F8C] bg-white px-6 py-2.5 text-sm font-semibold text-[#087F8C] hover:bg-[#F3F8FA]">
              注册新账号
            </a>
          </div>
        </div>
      </div>
    );
  }

  if (route.startsWith('/console') && session?.user) {
    const consolePage = (() => {
      if (route === '/console/wallet') return <WalletPage key={locationSearch} locationSearch={locationSearch} session={session} onNavigate={navigate} handoff={handoff} />;
      if (route === '/console/store') return <StorePage session={session} publicApps={publicApps} onNavigate={navigate} handoff={handoff} />;
      if (route === '/console/models') return <ModelsPage session={session} publicApps={publicApps} />;
      if (route === '/console/keys') return <KeysPage session={session} publicApps={publicApps} handoff={handoff} />;
      if (route === '/console/orders') return <OrdersPage session={session} publicApps={publicApps} />;
      if (route === '/console/enterprise') return <EnterprisePage session={session} publicApps={publicApps} onRefreshSession={refreshSession} />;
      if (route === '/console/security') return <SecurityPage session={session} />;
      return <ConsoleOverview key={session.activeAccountId} session={session} onNavigate={navigate} />;
    })();
    return (
      <PortalShell route={route} session={session} onNavigate={navigate} onSwitchAccount={switchAccount}>
        {handoffError && (
          <div role="alert" className="mb-6 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
            外部应用交接参数无效，请从来源应用重新发起。
          </div>
        )}
        {consolePage}
      </PortalShell>
    );
  }

  if (route.startsWith('/admin') && session?.user) {
    const canAccessAdmin = Boolean(session?.isPlatformOperator || (session?.operatorApps?.length ?? 0) > 0);
    const adminPage = (() => {
      if (!canAccessAdmin) {
        return (
          <div className="rounded-2xl border border-red-200 bg-white p-6 space-y-3">
            <h1 className="text-lg font-bold text-[#142B35]">无运营管理权限</h1>
            <p className="text-sm text-[#142B35]/70">当前身份仅具备门户客户权限，未授权访问运营或平台管理控制台。</p>
            <button type="button" onClick={() => navigate('/console')} className="rounded-xl bg-[#087F8C] px-4 py-2 text-sm font-semibold text-white">
              返回控制台首页
            </button>
          </div>
        );
      }
      if (route === '/admin/apps') return <AdminAppsPage session={session} />;
      if (route === '/admin/pricing') return <AdminPricingPage session={session} />;
      if (route === '/admin/operations') {
        return session.isPlatformOperator
          ? <AdminOperationsPage session={session} />
          : (
            <div className="rounded-2xl border border-amber-200 bg-white p-6 text-sm text-[#142B35]/80">
              平台对账与运行配置仅限平台超级运营主体访问。
            </div>
          );
      }
      return <AdminCommercePage session={session} />;
    })();
    return (
      <PortalShell route={route} session={session} onNavigate={navigate} onSwitchAccount={switchAccount}>
        {adminPage}
      </PortalShell>
    );
  }

  return (
    <div className="min-h-screen bg-[#F3F8FA] text-[#142B35]">
      <PublicHeader route={route} session={session} regionInfo={regionInfo} onNavigate={navigate} />
      {route === '/' && new URLSearchParams(locationSearch).get('login') === 'failed' && (
        <p role="alert" className="mx-auto max-w-6xl px-4 pt-4 text-sm text-red-700">
          {session?.user ? '应用登录未完成，请从应用重试。' : '登录未完成，请重试。'}
        </p>
      )}
      {route === '/docs' && <DocsPage />}
      {route === '/about' && <AboutPage />}
      {route === '/brand' && <BrandPage />}
      {route !== '/docs' && route !== '/about' && route !== '/brand' && (
        <HomePage publicApps={publicApps} regionInfo={regionInfo} session={session} onNavigate={navigate} />
      )}
    </div>
  );
}
