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
      result[key] = value;
      continue;
    }
    if (key === 'nativeUsage' && value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [nestedKey, nestedValue] of Object.entries(value)) {
        if (isScalar(nestedValue) && !(nestedKey in result)) {
          result[nestedKey] = nestedValue;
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
