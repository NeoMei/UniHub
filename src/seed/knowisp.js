import { deepSeekFlashRoute, deepSeekProRoute } from '../commerce/deepseek-pricing.js';
import { readRouterCatalog } from '../commerce/router-catalog.js';
import { computeMinLedgerUnits } from '../commerce/validation.js';
import { applyDeclarativeSeed } from './apply-seed.js';

export const KNOWISP_APP_ID = 'd5d870f8-71d9-4195-8ec6-42f56cb11082';
export const KNOWISP_APP_NAME = 'Knowisp';
export const KNOWISP_APP_DESCRIPTION = '灵犀知识库';
export const KNOWISP_DEFAULT_REDIRECT_URIS = Object.freeze([
  'https://115.57.141.130',
]);

export const KNOWISP_KNOWLEDGE_OPERATIONS = new Set([
  'embedding',
  'rerank',
  'multimodal_embedding',
  'ocr_parse',
  'ocr',
  'transcription',
  'speech',
  'chat',
  'vision',
]);

const LEGACY_SUPERSEDED_ROUTES = new Map([
  ['volc:seedream-4.0', 'volc:doubao-seedream-5-5-261028'],
  ['baidu:paddleocr-vl', 'baidu:PaddleOCR-VL-1.8'],
  ['baidu:PaddleOCR-VL-1.6', 'baidu:PaddleOCR-VL-1.8'],
]);

const MULTIMODAL_PARSE_AUDIO_OPS = new Set([
  'ocr_parse',
  'ocr',
  'speech',
  'transcription',
]);

function isApiRouterRoute(route) {
  return route?.meterVersion === 'm_apir_dynamic_v1'
    || route?.routerRateVersion === 'r_apir_dynamic_v1'
    || route?.operation === 'api_call';
}

function defaultMultiplierForKnowispRoute(route) {
  const op = String(route?.operation ?? '').toLowerCase();
  if (op === 'embedding') return '1.00';
  if (MULTIMODAL_PARSE_AUDIO_OPS.has(op)) return '1.15';
  return '1.10';
}

/**
 * Deterministic baseline routes aligned with SuperWagie Knowledge Library
 * (WeKnora) model requirements:
 * - Embedding: text-embedding-v4 (1024-dim vector indexing & retrieval)
 * - Rerank: gte-rerank-v2 (hybrid search reranking)
 * - Multimodal Embedding: qwen3-vl-embedding (cross-modal vector indexing)
 * - Document OCR: PaddleOCR-VL-1.8 (PDF/image layout, table & formula parsing)
 * - ASR / TTS: qwen3-asr-flash & qwen3-tts-flash (audio ingest & read-aloud)
 * - KnowledgeQA & Wiki/Graph Synthesis: deepseek-flash & deepseek-v4-pro (CN)
 */
export function buildKnowispRoutes(isUs = false) {
  return [
    ...(!isUs ? [
      { ...deepSeekFlashRoute },
      { ...deepSeekProRoute },
    ] : []),
    {
      modelId: 'text-embedding-v4',
      routeId: 'ali:text-embedding-v4',
      operation: 'embedding',
      unit: '1K tokens',
      minBillableQty: '0.04',
      meterVersion: 'm_ali_emb_v4',
      routerRateVersion: 'r_ali_v1',
      baseAmountDecimal: isUs ? '0.00007' : '0.0005',
      unihubMultiplier: '1.00',
    },
    {
      modelId: 'gte-rerank-v2',
      routeId: 'ali:gte-rerank-v2',
      operation: 'rerank',
      unit: '1K tokens',
      minBillableQty: '0.1',
      meterVersion: 'm_ali_rerank_v2',
      routerRateVersion: 'r_ali_v1',
      baseAmountDecimal: isUs ? '0.00014' : '0.001',
      unihubMultiplier: '1.10',
    },
    {
      modelId: 'qwen3-vl-embedding',
      routeId: 'ali:qwen3-vl-embedding',
      operation: 'multimodal_embedding',
      unit: '1K tokens',
      minBillableQty: '0.1',
      meterVersion: 'm_ali_vl_emb_v1',
      routerRateVersion: 'r_ali_v1',
      baseAmountDecimal: isUs ? '0.00028' : '0.002',
      unihubMultiplier: '1.10',
    },
    {
      modelId: 'PaddleOCR-VL-1.8',
      routeId: 'baidu:PaddleOCR-VL-1.8',
      operation: 'ocr_parse',
      unit: '页',
      minBillableQty: '1',
      meterVersion: 'm_baidu_ocr_18_v1',
      routerRateVersion: 'r_baidu_v1',
      baseAmountDecimal: isUs ? '0.005' : '0.03',
      unihubMultiplier: '1.15',
    },
    {
      modelId: 'qwen3-asr-flash',
      routeId: 'ali:qwen3-asr-flash',
      operation: 'transcription',
      unit: '秒',
      minBillableQty: '1',
      meterVersion: 'm_ali_asr_flash_v1',
      routerRateVersion: 'r_ali_v1',
      baseAmountDecimal: isUs ? '0.000035' : '0.00022',
      unihubMultiplier: '1.15',
    },
    {
      modelId: 'qwen3-tts-flash',
      routeId: 'ali:qwen3-tts-flash',
      operation: 'speech',
      unit: '1K 字符',
      minBillableQty: '0.01',
      meterVersion: 'm_ali_tts_flash_v1',
      routerRateVersion: 'r_ali_v1',
      baseAmountDecimal: isUs ? '0.014' : '0.08',
      unihubMultiplier: '1.15',
    },
  ];
}

/**
 * Merge deterministic baseline routes with live canonical knowledge-base models
 * discovered from LLMRouter (such as VLM vision models `qwen3-vl-plus` and
 * `qwen-vl-ocr` for WeKnora image description, and canonical `KnowledgeQA` /
 * Wiki synthesis chat models), while excluding APIRouter data routes, duplicate
 * compatibility aliases, and unrelated image/video generation routes.
 */
export function mergeKnowispCatalogRoutes(
  baselineRoutes,
  liveRoutes = [],
  { creditsPerCurrency = 200, compatibilityRouteIds = null } = {},
) {
  if (!Array.isArray(liveRoutes) || liveRoutes.length === 0) {
    return baselineRoutes.map((r) => ({ ...r }));
  }

  const compatSet = compatibilityRouteIds instanceof Set
    ? compatibilityRouteIds
    : new Set(Array.isArray(compatibilityRouteIds) ? compatibilityRouteIds : []);

  const liveByRouteId = new Map();
  for (const item of liveRoutes) {
    if (!item || typeof item.routeId !== 'string' || isApiRouterRoute(item)) continue;
    if (compatSet.has(item.routeId)) continue;
    liveByRouteId.set(item.routeId, item);
  }

  const merged = [];
  const seen = new Set();

  for (const base of baselineRoutes) {
    const live = liveByRouteId.get(base.routeId);
    const candidate = live
      ? {
          modelId: live.modelId,
          routeId: live.routeId,
          operation: live.operation,
          unit: live.unit,
          minBillableQty: live.minBillableQty,
          meterVersion: live.meterVersion,
          routerRateVersion: live.routerRateVersion,
          baseAmountDecimal: live.baseAmountDecimal,
          unihubMultiplier: String(base.unihubMultiplier),
        }
      : { ...base };
    merged.push(candidate);
    seen.add(candidate.routeId);
  }

  const extraLive = [...liveByRouteId.values()]
    .filter((item) => {
      if (seen.has(item.routeId)) return false;
      const op = String(item.operation ?? '').toLowerCase();
      if (!KNOWISP_KNOWLEDGE_OPERATIONS.has(op)) return false;
      // Guard against vendor-prefixed raw channel aliases when managed catalog metadata is absent
      if (typeof item.modelId === 'string' && item.modelId.includes('/')) return false;
      const supersededBy = LEGACY_SUPERSEDED_ROUTES.get(item.routeId);
      if (supersededBy && (seen.has(supersededBy) || liveByRouteId.has(supersededBy))) {
        return false;
      }
      return true;
    })
    .sort((a, b) => a.routeId.localeCompare(b.routeId));

  for (const item of extraLive) {
    if (merged.length >= 200) break;
    const mult = defaultMultiplierForKnowispRoute(item);
    const minUnits = computeMinLedgerUnits({
      baseAmountDecimal: String(item.baseAmountDecimal),
      unihubMultiplier: mult,
      creditsPerCurrency,
      minBillableQty: String(item.minBillableQty ?? '1'),
    });
    if (minUnits === null || minUnits < 1n) continue;
    merged.push({
      modelId: item.modelId,
      routeId: item.routeId,
      operation: item.operation,
      unit: item.unit,
      minBillableQty: String(item.minBillableQty ?? '1'),
      meterVersion: item.meterVersion,
      routerRateVersion: item.routerRateVersion,
      baseAmountDecimal: String(item.baseAmountDecimal),
      unihubMultiplier: mult,
    });
    seen.add(item.routeId);
  }

  return merged;
}

export async function seedKnowisp(pool, {
  operatorUserId,
  region,
  currency,
  appId = process.env.KNOWISP_APP_ID || KNOWISP_APP_ID,
  syncAppDescription = false,
  mergeRedirectUris = false,
  discoverLiveRoutes = true,
  routeCatalogUrl = process.env.LLMROUTER_ROUTE_CATALOG_URL,
  routeCatalogToken = process.env.LLMROUTER_ROUTE_CATALOG_TOKEN,
  catalogReader = readRouterCatalog,
}) {
  const isUs = region === 'us';
  const creditsPerCurrency = isUs ? 1500 : 200;
  let routes = buildKnowispRoutes(isUs);

  if (discoverLiveRoutes && routeCatalogUrl) {
    try {
      let liveCatalog = await catalogReader({
        appId,
        kind: 'personal',
        region,
        currency,
        gateway: 'llmrouter',
        managed: true,
        routeCatalogUrl,
        routeCatalogToken,
      });
      if (liveCatalog?.error) {
        liveCatalog = await catalogReader({
          appId,
          kind: 'personal',
          region,
          currency,
          gateway: 'llmrouter',
          managed: false,
          routeCatalogUrl,
          routeCatalogToken,
        });
      }
      const discovered = [
        ...(Array.isArray(liveCatalog?.routes) ? liveCatalog.routes : []),
        ...(Array.isArray(liveCatalog?.independentRoutes) ? liveCatalog.independentRoutes : []),
      ];
      const compatibilityRouteIds = Array.isArray(liveCatalog?.compatibilityRoutes)
        ? liveCatalog.compatibilityRoutes.map((r) => r.routeId)
        : [];
      if (discovered.length > 0) {
        routes = mergeKnowispCatalogRoutes(routes, discovered, {
          creditsPerCurrency,
          compatibilityRouteIds,
        });
      }
    } catch {
      // Fall back cleanly to deterministic baseline routes when the bridge is offline.
    }
  }

  return applyDeclarativeSeed(pool, {
    appId,
    appName: KNOWISP_APP_NAME,
    appDescription: KNOWISP_APP_DESCRIPTION,
    redirectUris: [...KNOWISP_DEFAULT_REDIRECT_URIS],
    operatorUserId,
    region,
    currency,
    creditsPerCurrency,
    personalCards: [],
    enterpriseCards: [],
    routes,
    syncAppDescription,
    mergeRedirectUris,
  });
}
