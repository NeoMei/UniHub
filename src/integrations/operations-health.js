// Probe only fixed read-only paths beneath deployment-owned endpoints. No service credentials are needed.
async function probe(base, path, validate) {
  if (!base) return { state: 'unconfigured' };
  let status;
  try {
    const url = new URL(base);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      return { state: 'invalid_configuration' };
    }
    const response = await fetch(url.href.replace(/\/+$/, '') + path, {
      headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(4000),
    });
    status = response.status;
    const observed = { httpStatus: status, checkedAt: new Date().toISOString() };
    if (!response.ok) {
      await response.body?.cancel();
      return { ...observed, state: status === 404 ? 'unsupported' : 'failed' };
    }
    const metadata = await response.json();
    const result = validate(metadata);
    return { ...observed, state: result ? 'reachable' : 'invalid_response', ...result };
  } catch {
    return { state: status ? 'invalid_response' : 'failed', httpStatus: status, checkedAt: new Date().toISOString() };
  }
}

export function probeLogto(issuer) {
  return probe(issuer, '/.well-known/openid-configuration', data =>
    data?.issuer === String(issuer) && data.jwks_uri && data.authorization_endpoint && data.token_endpoint ? {} : null);
}

export async function probeSubsystems(config) {
  const hasApiRouter = Boolean(config?.apiRouterAdminConfig?.statusBaseUrl);
  const [logto, router, lago, apirouter] = await Promise.all([
    probeLogto(config.issuer),
    probe(config.routerAdminConfig?.statusBaseUrl, '/api/status', data => {
      const version = data?.data?.version;
      return data?.success === true && typeof version === 'string' && version.trim() && version.length <= 128 ? { version } : null;
    }),
    // Lago accepts either an API root or a service base URL in deployment configuration.
    probe(config.lagoConfig?.baseUrl?.replace(/\/api\/v1\/?$/, ''), '/health', data =>
      data?.message === 'Success' && typeof data.version === 'string' && data.version ? {} : null),
    hasApiRouter
      ? probe(config.apiRouterAdminConfig.statusBaseUrl, '/api/status', data => {
        const version = data?.data?.version;
        return data?.success === true && typeof version === 'string' && version.trim() && version.length <= 128 ? { version } : null;
      })
      : Promise.resolve(null),
  ]);
  return hasApiRouter ? { logto, router, lago, apirouter } : { logto, router, lago };
}
