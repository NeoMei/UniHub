import { readFile, writeFile, rename } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { bridgeKey, internalAuth, issueToken, internalOrigin, siteProbeVersion } from '../../../src/monitoring/protocol.js';

const statusPath = '/run/unihub-probes/results.json';
const faults = [null, 'SITE_HTTP_ERROR', 'SITE_UNREACHABLE', 'SITE_NOT_HTML'];
const timeout = () => ({ signal: AbortSignal.timeout(7000), redirect: 'error' });

export async function check(host, request = fetch) {
  if (!/^[a-z0-9.-]+$/.test(host)) throw new Error('Invalid site');
  try {
    const result = await request('https://' + host + '/', timeout());
    await result.body?.cancel();
    if (result.status !== 200) return 'SITE_HTTP_ERROR';
    return /^text\/html\b/i.test(result.headers.get('content-type')) ? null : 'SITE_NOT_HTML';
  } catch { return 'SITE_UNREACHABLE'; }
}

// Use one existing snapshot for the whole fleet. Only this loopback-only
// process has signing permission. The public HTTPS worker never sees a grant.
export async function submit(sites, results, key, ids, request = fetch) {
  const hub = internalOrigin(process.env.MONITOR_HUB_ORIGIN, 'http://127.0.0.1:14000');
  const collector = internalOrigin(process.env.MONITOR_SERVICE_ORIGIN, 'http://127.0.0.1:14081');
  if (!Number.isSafeInteger(results.at) || Math.abs(Date.now() - results.at) > 90000) throw new Error('Stale checks');
  const snapshot = await request(hub + '/internal/monitoring/grants', {
    ...timeout(), headers: { authorization: internalAuth(key, 'grants') },
  });
  if (!snapshot.ok) throw new Error('Grant sync unavailable');
  const { grants } = await snapshot.json();
  let failed = 0;
  for (const { host, appId } of sites) {
    const grant = grants.find(g => g.source === 'backend' && g.appId === appId);
    if (!grant?.policy.runtime) continue;
    const fault = results.sites[host];
    if (!faults.includes(fault)) throw new Error('Invalid check result');
    if (fault && !grant.policy.faults) continue;
    const { token } = issueToken(key, grant.ref, Date.now() + 30000);
    try {
      const result = await request(collector + '/api/apps/monitoring/report', {
        ...timeout(), method: 'POST',
        headers: { authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ installationId: ids[appId], platform: 'web', version: siteProbeVersion, fault }),
      });
      await result.body?.cancel();
      if (result.status !== 204) failed++;
    } catch { failed++; }
  }
  if (failed) throw new Error('Failed site reports: ' + failed);
}

if (import.meta.main) {
  const sites = JSON.parse(await readFile(process.argv[3], 'utf8'));
  if (process.argv[2] === 'check') {
    const checks = await Promise.all(sites.map(async ({ host }) => [host, await check(host)]));
    await writeFile(statusPath, JSON.stringify({ at: Date.now(), sites: Object.fromEntries(checks) }), { mode: 0o644 });
  } else if (process.argv[2] === 'report') {
    const file = '/var/lib/unihub-site-reports/installation.json';
    let ids = {};
    try { ids = JSON.parse(await readFile(file, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    for (const { appId } of sites) ids[appId] ??= randomUUID();
    await writeFile(file + '.new', JSON.stringify(ids), { mode: 0o600 });
    await rename(file + '.new', file);
    await submit(sites, JSON.parse(await readFile(statusPath, 'utf8')), bridgeKey(process.env), ids);
  } else throw new Error('Expected check or report');
}
