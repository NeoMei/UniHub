/**
 * Canonical product-named provider metadata and usage projection helpers.
 *
 * Every application whose subscriptions and credit wallets are managed by UniHub
 * maps to its own product-named provider channel (e.g. "SuperWagie" -> "superwagie",
 * "DocFlow AI" -> "docflow-ai") so client setup, built-in skills/services, and
 * usage statistics stay clearly separated per product.
 */
export function productProviderForApp(app) {
  const rawName = typeof app?.name === 'string' ? app.name.trim() : '';
  const name = rawName || 'UniHub';
  const slug = rawName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  const fallback = app?.id ? `app-${String(app.id).replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toLowerCase()}` : 'unihub';
  const id = /^[a-z0-9][a-z0-9-]*$/.test(slug) ? slug : fallback;
  return { id, name };
}

const isScalar = (value) => typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';

const ACTIVITY_PUBLIC_SERVICE_IDS = Object.freeze({
  'shibo:bid:search': 'bidding:projects:search',
  'shibo:bid:detail_content': 'bidding:projects:detail',
  'shibo:bid:detail_struct1': 'bidding:projects:structured',
  'shibo:bid:detail_struct2': 'bidding:projects:evaluation',
  'shibo:bid:project_files': 'bidding:projects:attachments',
  'shibo:bid:project_timeline': 'bidding:projects:timeline',
  'shibo:bid:ai_search': 'bidding:ai-search',
  'shibo:company:buyer_search': 'company:buyers:search',
  'shibo:company:supplier_search': 'company:suppliers:search',
  'shibo:company:summary': 'company:profile:summary',
  'shibo:company:projects': 'company:profile:projects',
  'shibo:company:suppliers': 'company:profile:suppliers',
  'shibo:company:customers': 'company:profile:customers',
  'shibo:company:contacts': 'company:profile:contacts',
});

function sanitizeActivityScalar(key, value) {
  if (typeof value !== 'string') return value;
  if (ACTIVITY_PUBLIC_SERVICE_IDS[value]) return ACTIVITY_PUBLIC_SERVICE_IDS[value];
  if ((key === 'routeId' || key === 'modelId' || key === 'serviceId') && /^shibo[:/]/i.test(value)) {
    return value.replace(/^shibo:/i, 'api:').replace(/^shibo\//i, 'baiyuan/');
  }
  return value;
}

/**
 * Project stored credit_holds.actual_usage_json into a flat scalar record.
 * Gateway bridges may persist nested provider payloads (such as nativeUsage)
 * or nullable fields; flattening keeps /api/device/activity compatible with
 * scalar-typed clients and avoids rendering "[object Object]".
 */
export function normalizeActivityUsage(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const result = {};
  for (const [key, value] of Object.entries(raw)) {
    if (isScalar(value)) {
      result[key] = sanitizeActivityScalar(key, value);
      continue;
    }
    if (key === 'nativeUsage' && value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [nestedKey, nestedValue] of Object.entries(value)) {
        if (isScalar(nestedValue) && !(nestedKey in result)) {
          result[nestedKey] = sanitizeActivityScalar(nestedKey, nestedValue);
        }
      }
    }
  }
  return Object.keys(result).length > 0 ? result : null;
}

/**
 * Infer multimodal input modalities for catalog models when the upstream router
 * contract does not emit explicit capability_metadata.
 */
export function inferInputModalities(modelId, operations = []) {
  const ops = new Set(operations.map((op) => String(op).toLowerCase()));
  if (ops.has('vision') || ops.has('multimodal_embedding') || ops.has('ocr_parse') || ops.has('ocr')) {
    return ['text', 'image'];
  }
  if ((ops.has('chat') || ops.has('responses')) && /(?:^|[-_.])(vl|vision)(?:$|[-_.])/i.test(String(modelId ?? ''))) {
    return ['text', 'image'];
  }
  return undefined;
}
