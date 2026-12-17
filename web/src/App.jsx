import React, { useEffect, useRef, useState } from 'react';
import { PortalShell, PublicFooter, PublicHeader } from './components/Layout.jsx';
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
import { AdminShell } from './components/AdminShell.jsx';
import { adminRoute, appAdminPath } from './lib/admin-navigation.js';
import { AdminProductsPage } from './pages/AdminProducts.jsx';
import { AdminEnterprisesPage } from './pages/AdminEnterprises.jsx';
import { AdminApplicationsPage } from './pages/AdminApplications.jsx';
import { AdminAppMonitoring } from './pages/AdminAppMonitoring.jsx';
import { AdminApplicationAnalytics } from './pages/AdminApplicationAnalytics.jsx';
import { AdminPricingPage } from './pages/AdminPricing.jsx';
import { OperatorUsersPage, OperatorBillingPage } from './pages/OperatorDirectory.jsx';
import { operatorLoginQuery } from '../../src/integrations/operator-paths.js';
import { AdminManualEntries } from './pages/AdminManualEntries.jsx';
import { AdminOverviewPage, AdminReconciliationPage, AdminSubsystemsPage, AdminPaymentsPage } from './pages/AdminOperations.jsx';
import { AdminAffiliatesPage } from './pages/AdminAffiliates.jsx';
import { AdminSuppliersPage } from './pages/AdminSuppliers.jsx';
import { InviteClaimPage } from './pages/FocusPages.jsx';
import { PartnerConsolePage, PartnerLandingPage } from './pages/PartnerPages.jsx';
import { ProfilePage } from './pages/ProfilePage.jsx';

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

  function navigate(nextPath, options = {}) {
    const nextUrl = new URL(nextPath, window.location.origin);
    window.history.pushState({}, '', nextPath);
    setRoute(nextUrl.pathname || '/');
    setLocationSearch(nextUrl.search);
    syncHandoff(nextUrl.search);
    if (!options?.preserveScroll) {
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
  }

  async function switchAccount(accountId) {
    if (!session) return;
    await apiRequest('/api/session/account', { method: 'POST', csrf: session.csrf, body: { accountId } });
    await refreshSession();
  }

  if (!loaded) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F3F8FA] text-sm text-[#142B35]/70">
        正在加载归一（UniHub）...
      </div>
    );
  }

  if (route.startsWith('/invite/')) {
    const rawToken = route.slice('/invite/'.length);
    let token = rawToken;
    try {
      token = decodeURIComponent(rawToken);
    } catch {
      token = rawToken;
    }
    return (
      <InviteClaimPage
        token={token}
        initialPreview={initialPage?.invitePreview ?? null}
        session={session}
        onNavigate={navigate}
        onRefreshSession={refreshSession}
        onSwitchAccount={switchAccount}
      />
    );
  }

  const isConsoleOrAdmin = route.startsWith('/console') || route.startsWith('/admin');
  if (isConsoleOrAdmin && !session?.user) {
    const loginQuery = route === '/console/partner'
      ? '?return_to=%2Fconsole%2Fpartner'
      : operatorLoginQuery(route);
    return (
      <div className="min-h-screen bg-[#F3F8FA]">
        <PublicHeader route={route} session={session} regionInfo={regionInfo} onNavigate={navigate} loginQuery={loginQuery} />
        <div className="mx-auto max-w-md px-4 py-16 text-center space-y-4">
          <h1 className="text-xl font-bold text-[#142B35]">需要登录归一（UniHub）</h1>
          <p className="text-sm text-[#142B35]/70">请先完成统一身份认证后再访问控制台或运营管理后台。</p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <a href={`/login${loginQuery}`} className="inline-block rounded-xl bg-[#087F8C] px-6 py-2.5 text-sm font-semibold text-white hover:bg-[#066973]">
              前往登录归一（UniHub）
            </a>
            <a href={`/register${loginQuery}`} className="inline-block rounded-xl border border-[#087F8C] bg-white px-6 py-2.5 text-sm font-semibold text-[#087F8C] hover:bg-[#F3F8FA]">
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
      if (route === '/console/models') return <ModelsPage session={session} publicApps={publicApps} onNavigate={navigate} handoff={handoff} />;
      if (route === '/console/keys') return <KeysPage session={session} publicApps={publicApps} onNavigate={navigate} handoff={handoff} />;
      if (route === '/console/orders') return <OrdersPage session={session} publicApps={publicApps} />;
      if (route === '/console/partner') return <PartnerConsolePage session={session} publicApps={publicApps} onNavigate={navigate} />;
      if (route === '/console/enterprise') return <EnterprisePage session={session} publicApps={publicApps} onRefreshSession={refreshSession} />;
      if (route === '/console/profile') return <ProfilePage session={session} locationSearch={locationSearch} onNavigate={navigate} onRefreshSession={refreshSession} />;
      if (route === '/console/security') return <SecurityPage session={session} onNavigate={navigate} />;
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
    const { page, appId, enterpriseId } = adminRoute(route.replace(/\/+$/, ''), session);
    const defaultId = (session.isPlatformOperator ? publicApps : session.operatorApps)?.[0]?.id;
    const searchParams = new URLSearchParams(locationSearch);
    const kind = searchParams.get('kind') === 'enterprise' ? 'enterprise' : 'personal';
    const initialGateway = searchParams.get('gateway') || '';
    const props = { session, enterpriseId, locationSearch, onNavigate: navigate, onRefreshSession: refreshSession, appId: appId ?? defaultId, kind, initialGateway,
      onAppChange: id => navigate(appAdminPath(page, id, kind)),
      onKindChange: (value, id) => navigate(appAdminPath(page, id || appId, value)),
    };
    const pages = {
      manualEntries: AdminManualEntries, overview: AdminOverviewPage, enterprises: AdminEnterprisesPage, apps: AdminApplicationsPage, products: AdminProductsPage,
      monitoring: AdminAppMonitoring, analytics: AdminApplicationAnalytics,
      routes: AdminPricingPage, suppliers: AdminSuppliersPage, affiliates: AdminAffiliatesPage, reconciliation: AdminReconciliationPage,
      subsystems: AdminSubsystemsPage, users: OperatorUsersPage, billing: OperatorBillingPage, payments: AdminPaymentsPage,
    };
    const Page = pages[page];
    return (
      <AdminShell page={page === 'billing' ? 'subsystems' : ['monitoring', 'analytics'].includes(page) ? 'apps' : page} session={session} appId={appId || defaultId} kind={kind} onNavigate={navigate}>
        {Page ? <Page {...props} /> : (
          <section className="admin-empty">
            <h1 className="admin-title">{page === 'forbidden' ? '无运营管理权限' : '未找到后台页面'}</h1>
            <p className="my-3">{page === 'forbidden' ? '当前账号没有此页面或应用的管理权限。' : '该后台地址不存在。'}</p>
            <a href="/console" className="admin-action">返回门户控制台</a>
          </section>
        )}
      </AdminShell>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-[#F3F8FA] text-[#142B35]">
      <PublicHeader route={route} session={session} regionInfo={regionInfo} onNavigate={navigate} />
      <div className="flex-1">
        {route === '/' && new URLSearchParams(locationSearch).get('login') === 'failed' && (
          <p role="alert" className="mx-auto max-w-6xl px-4 pt-4 text-sm text-red-700">
            {session?.user ? '应用登录未完成，请从应用重试。' : '登录未完成，请重试。'}
          </p>
        )}
        {route === '/docs' && <DocsPage />}
        {route === '/about' && <AboutPage />}
        {route === '/brand' && <BrandPage />}
        {route === '/partner' && <PartnerLandingPage session={session} publicApps={publicApps} onNavigate={navigate} />}
        {route !== '/docs' && route !== '/about' && route !== '/brand' && route !== '/partner' && (
          <HomePage publicApps={publicApps} regionInfo={regionInfo} session={session} onNavigate={navigate} />
        )}
      </div>
      <PublicFooter route={route} onNavigate={navigate} />
    </div>
  );
}
