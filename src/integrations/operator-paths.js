// Only named, same-origin management pages may be used as a post-login destination.
export const operatorPaths = new Set([
  '/admin', '/admin/users', '/admin/apps', '/admin/pricing', '/admin/reconciliation', '/admin/integrations/subsystems',
  '/admin/integrations/subsystems/users', '/admin/integrations/subsystems/billing',
]);

export function operatorLoginQuery(path) {
  const normalized = path.replace(/\/+$/, '');
  if (normalized !== '/admin' && !normalized.startsWith('/admin/')) return '';
  const destination = operatorPaths.has(normalized) ? normalized : '/admin';
  return '?' + new URLSearchParams({ portal: destination.slice(1) });
}
