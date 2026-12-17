import { isUuid } from '../uuid.js';

// Only named, same-origin management pages may be used as a post-login destination.
export const operatorPaths = new Set([
  '/admin', '/admin/users', '/admin/enterprises', '/admin/apps', '/admin/pricing', '/admin/manual-entries', '/admin/reconciliation', '/admin/affiliates', '/admin/suppliers',
  '/admin/integrations/subsystems', '/admin/integrations/subsystems/users', '/admin/integrations/subsystems/billing',
]);

export function enterpriseIdFromPath(path) {
  const prefix = '/admin/enterprises/';
  const id = path.startsWith(prefix) ? path.slice(prefix.length) : '';
  return isUuid(id) ? id.toLowerCase() : null;
}

export function isOperatorPath(path) {
  const appPage = /^\/admin\/apps\/([^/]+)\/(analytics|monitoring)$/.exec(path);
  return operatorPaths.has(path) || enterpriseIdFromPath(path) !== null || isUuid(appPage?.[1]);
}

export function operatorLoginQuery(path) {
  const normalized = path.replace(/\/+$/, '');
  if (normalized !== '/admin' && !normalized.startsWith('/admin/')) return '';
  const destination = isOperatorPath(normalized) ? normalized : '/admin';
  return '?' + new URLSearchParams({ portal: destination.slice(1) });
}
