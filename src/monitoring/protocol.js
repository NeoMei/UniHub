import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

// Reserved marker for the authenticated website check, independent of client versions.
export const siteProbeVersion = '1.0.0-probe';
export const refreshMs = 30_000;
export const maxAgeMs = 90_000;
export const maxGrants = 25_000;
export const sha256 = value => createHash('sha256').update(value).digest();
const mac = (key, value) => createHmac('sha256', key).update(value).digest('base64url');
export const verifier = (key, source, hash, appId = '') =>
  mac(key, ['grant', source, appId, hash.toString('hex')].join(':'));
export const subject = (key, appId, userId) => mac(key, 'subject:' + appId + ':' + userId);
export const internalAuth = (key, purpose) => 'Bearer ' + mac(key, 'internal:' + purpose);
// Public, write-only and bound to one app. Never a device grant or a PostHog project token.
export const writeKey = (key, id) => 'uaw_' + mac(key, 'public-events:' + id);

export function matches(left, right) {
  if (typeof left !== 'string') return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function internalOrigin(input, fallback) {
  const url = new URL(input || fallback);
  if (url.username || url.password || url.href !== url.origin + '/' ||
      !(url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)))) {
    throw new Error('Expected a private HTTPS origin or local loopback');
  }
  return url.origin;
}

export function bridgeKey(env) {
  const value = env.MONITOR_BRIDGE_KEY;
  if (!/^[0-9a-f]{64}$/.test(value ?? '')) throw new Error('Monitoring requires an independent 32-byte hex bridge key');
  return value;
}

// A signed, read-nothing reporting capability. The corresponding live grant must
// also be present in the latest snapshot. No identity or account data in a token.
export function issueToken(key, ref, expiresAt) {
  const until = Math.min(Date.now() + 3600_000, expiresAt ?? Infinity);
  const body = 'um1.' + ref + '.' + until;
  return { token: body + '.' + mac(key, body), expiresAt: new Date(until).toISOString() };
}

export function reportRef(key, header, now) {
  const match = /^Bearer (um1\.([\w-]{43})\.(\d{13}))\.([\w-]{43})$/.exec(header);
  if (!match || Number(match[3]) <= now || !matches(match[4], mac(key, match[1]))) return null;
  return match[2];
}
