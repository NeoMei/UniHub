import { enterpriseIdFromPath } from '../../../src/integrations/operator-paths.js';

const platformPages = {
  '/admin': 'overview',
  '/admin/users': 'users',
  '/admin/apps': 'apps',
  '/admin/enterprises': 'enterprises',
  '/admin/affiliates': 'affiliates',
  '/admin/suppliers': 'suppliers',
  '/admin/manual-entries': 'manualEntries',
  '/admin/reconciliation': 'reconciliation',
  '/admin/operations': 'reconciliation',
  '/admin/integrations/subsystems': 'subsystems',
  '/admin/integrations/subsystems/users': 'users',
  '/admin/integrations/subsystems/billing': 'billing',
  '/admin/integrations/payments': 'payments',
};

export function adminRoute(path, session) {
  const platform = session.isPlatformOperator;
  const grants = session.operatorApps ?? [];
  if (!platform && !grants.length) return { page: 'forbidden' };
  if (path === '/admin' && !platform) return { page: 'products', appId: grants[0].id };
  const enterpriseId = enterpriseIdFromPath(path);
  if (enterpriseId) return platform ? { page: 'enterprises', enterpriseId } : { page: 'forbidden' };
  if (Object.hasOwn(platformPages, path)) return { page: platform ? platformPages[path] : 'forbidden' };
  if (path === '/admin/commerce') return { page: 'products' };
  if (path === '/admin/pricing') return { page: 'routes' };
  const monitor = /^\/admin\/apps\/([a-f0-9-]{36})\/(monitoring|analytics)$/.exec(path);
  if (monitor) return platform ? { page: monitor[2], appId: monitor[1] } : { page: 'forbidden' };
  const scoped = /^\/admin\/apps\/([^/]+)\/(products|routes)$/.exec(path);
  if (!scoped) return { page: 'missing' };
  const [, appId, page] = scoped;
  if (!platform && !grants.some(app => app.id === appId)) return { page: 'forbidden' };
  return { page, appId };
}

export function appAdminPath(page, appId, kind = 'personal') {
  const path = appId ? `/admin/apps/${encodeURIComponent(appId)}/${page}`
    : page === 'routes' ? '/admin/pricing' : '/admin/commerce';
  return kind === 'enterprise' ? path + '?kind=enterprise' : path;
}

export function adminGroups(session, appId, kind) {
  const products = { page: 'products', label: '商品卡配置', href: appAdminPath('products', appId, kind) };
  const routes = { page: 'routes', label: '模型路由与售价', href: appAdminPath('routes', appId, kind) };
  if (!session.isPlatformOperator) {
    return session.operatorApps?.length ? [{ label: '应用与商品（已授权）', items: [products, routes] }] : [];
  }
  return [
    { items: [{ page: 'overview', label: '运营总览', href: '/admin' }] },
    { label: '组织与账号', items: [
      { page: 'users', label: '用户管理', href: '/admin/users' },
      { page: 'enterprises', label: '企业管理', href: '/admin/enterprises' },
    ] },
    { label: '应用与商品', items: [{ page: 'apps', label: '接入应用管理', href: '/admin/apps' }, products, routes] },
    { label: '账务与对账', items: [
      { page: 'manualEntries', label: '人工入账', href: '/admin/manual-entries' },
      { page: 'suppliers', label: '供货商额度与充值', href: '/admin/suppliers' },
      { page: 'affiliates', label: '分销与提现', href: '/admin/affiliates' },
      { page: 'reconciliation', label: '账务核对与巡检', href: '/admin/reconciliation' },
    ] },
    { label: '系统与支付', items: [
      { page: 'subsystems', label: '子系统对接', href: '/admin/integrations/subsystems' },
      { page: 'payments', label: '支付渠道配置', href: '/admin/integrations/payments' },
    ] },
  ];
}
