export const GATEWAY_LLM = 'llmrouter';
export const GATEWAY_API = 'apirouter';

export const GATEWAY_META = {
  [GATEWAY_LLM]: {
    id: GATEWAY_LLM,
    name: 'LLMRouter',
    serviceLabel: '模型服务',
    fullLabel: 'LLMRouter · 模型服务',
    brandCategory: 'model',
    brandCategoryLabel: '模型品牌',
    itemNoun: '模型路由',
  },
  [GATEWAY_API]: {
    id: GATEWAY_API,
    name: 'APIRouter',
    serviceLabel: 'API 服务',
    fullLabel: 'APIRouter · API 服务',
    brandCategory: 'api',
    brandCategoryLabel: 'API 品牌',
    itemNoun: 'API 路由',
  },
};

const MODEL_BRAND_RULES = [
  { id: 'deepseek', name: 'DeepSeek', pattern: /(?:^|[-_/:.\s])deepseek(?:$|[-_/:.\s])/i },
  { id: 'google', name: 'Google Gemini', pattern: /(?:^|[-_/:.\s])(gemini|imagen|veo|gemma)(?:$|[-_/:.\s])|^text-embedding-00/i },
  { id: 'openai', name: 'OpenAI', pattern: /(?:^|[-_/:.\s])(gpt|chatgpt|dall-e|whisper|sora|text-embedding-3|tts-1|o[134])(?:$|[-_/:.\s])/i },
  { id: 'anthropic', name: 'Anthropic Claude', pattern: /(?:^|[-_/:.\s])claude(?:$|[-_/:.\s])/i },
  { id: 'moonshot', name: '月之暗面 Kimi', pattern: /(?:^|[-_/:.\s])(kimi|moonshot)(?:$|[-_/:.\s])/i },
  { id: 'alibaba', name: '阿里通义', pattern: /(?:^|[-_/:.\s])(qwen\d*|qwq|wan\d*|wanx|cosyvoice|paraformer|gte-rerank)(?:$|[-_/:.\s])|^text-embedding-v\d/i },
  { id: 'bytedance', name: '字节豆包', pattern: /(?:^|[-_/:.\s])(doubao|seedream|seedance|skylark)(?:$|[-_/:.\s])/i },
  { id: 'zhipu', name: '智谱 GLM', pattern: /(?:^|[-_/:.\s])(glm|chatglm|cogview|cogvideo)(?:$|[-_/:.\s])/i },
  { id: 'minimax', name: 'MiniMax', pattern: /(?:^|[-_/:.\s])(minimax|abab)(?:$|[-_/:.\s])/i },
  { id: 'baidu', name: '百度飞桨', pattern: /(?:^|[-_/:.\s])(paddleocr|paddle|ernie)(?:$|[-_/:.\s])/i },
  { id: 'xai', name: 'xAI Grok', pattern: /(?:^|[-_/:.\s])grok(?:$|[-_/:.\s])/i },
  { id: 'meta', name: 'Meta Llama', pattern: /(?:^|[-_/:.\s])llama(?:$|[-_/:.\s])/i },
  { id: 'mistral', name: 'Mistral', pattern: /(?:^|[-_/:.\s])(mistral|mixtral|codestral|pixtral)(?:$|[-_/:.\s])/i },
  { id: 'tencent', name: '腾讯混元', pattern: /(?:^|[-_/:.\s])hunyuan(?:$|[-_/:.\s])/i },
  { id: 'stepfun', name: '阶跃星辰', pattern: /(?:^|[-_/:.\s])(stepfun|step)(?:$|[-_/:.\s])/i },
  { id: 'xfyun', name: '讯飞星火', pattern: /(?:^|[-_/:.\s])spark(?:$|[-_/:.\s])/i },
  { id: 'yi', name: '零一万物', pattern: /(?:^|[-_/:.\s])yi(?:$|[-_/:.\s])/i },
  { id: 'cohere', name: 'Cohere', pattern: /(?:^|[-_/:.\s])(cohere|command-r|rerank-)(?:$|[-_/:.\s])/i },
  { id: 'baai', name: '智源 BGE', pattern: /(?:^|[-_/:.\s])bge(?:$|[-_/:.\s])/i },
  { id: 'jina', name: 'Jina AI', pattern: /(?:^|[-_/:.\s])jina(?:$|[-_/:.\s])/i },
];

const MODEL_ROUTE_PREFIX_BRANDS = {
  deepseek: { id: 'deepseek', name: 'DeepSeek' },
  google: { id: 'google', name: 'Google Gemini' },
  gemini: { id: 'google', name: 'Google Gemini' },
  openai: { id: 'openai', name: 'OpenAI' },
  anthropic: { id: 'anthropic', name: 'Anthropic Claude' },
  claude: { id: 'anthropic', name: 'Anthropic Claude' },
  moonshot: { id: 'moonshot', name: '月之暗面 Kimi' },
  kimi: { id: 'moonshot', name: '月之暗面 Kimi' },
  ali: { id: 'alibaba', name: '阿里通义' },
  aliyun: { id: 'alibaba', name: '阿里通义' },
  dashscope: { id: 'alibaba', name: '阿里通义' },
  qwen: { id: 'alibaba', name: '阿里通义' },
  volc: { id: 'bytedance', name: '字节豆包' },
  volcengine: { id: 'bytedance', name: '字节豆包' },
  doubao: { id: 'bytedance', name: '字节豆包' },
  bytedance: { id: 'bytedance', name: '字节豆包' },
  zhipu: { id: 'zhipu', name: '智谱 GLM' },
  glm: { id: 'zhipu', name: '智谱 GLM' },
  minimax: { id: 'minimax', name: 'MiniMax' },
  baidu: { id: 'baidu', name: '百度飞桨' },
  xai: { id: 'xai', name: 'xAI Grok' },
  meta: { id: 'meta', name: 'Meta Llama' },
  mistral: { id: 'mistral', name: 'Mistral' },
  tencent: { id: 'tencent', name: '腾讯混元' },
  stepfun: { id: 'stepfun', name: '阶跃星辰' },
  xfyun: { id: 'xfyun', name: '讯飞星火' },
};

const API_BRANDS = {
  shibo: { id: 'shibo', name: '世舶科技' },
  tianyancha: { id: 'tianyancha', name: '天眼查' },
  tyc: { id: 'tianyancha', name: '天眼查' },
  qichacha: { id: 'qichacha', name: '企查查' },
  qcc: { id: 'qichacha', name: '企查查' },
  qixin: { id: 'qixin', name: '启信宝' },
  qixinbao: { id: 'qixin', name: '启信宝' },
  amap: { id: 'amap', name: '高德地图' },
  gaode: { id: 'amap', name: '高德地图' },
  baidu: { id: 'baidu', name: '百度 API' },
  aliyun: { id: 'aliyun', name: '阿里云 API' },
  ali: { id: 'aliyun', name: '阿里云 API' },
  tencent: { id: 'tencent', name: '腾讯云 API' },
  juhe: { id: 'juhe', name: '聚合数据' },
  kdniao: { id: 'kdniao', name: '快递鸟' },
  kuaidi100: { id: 'kuaidi100', name: '快递100' },
  kd100: { id: 'kuaidi100', name: '快递100' },
  feishu: { id: 'feishu', name: '飞书开放平台' },
  lark: { id: 'feishu', name: '飞书开放平台' },
  dingtalk: { id: 'dingtalk', name: '钉钉开放平台' },
  wechat: { id: 'wechat', name: '微信开放平台' },
  weixin: { id: 'wechat', name: '微信开放平台' },
  wx: { id: 'wechat', name: '微信开放平台' },
};

const GENERIC_ROUTE_PREFIXES = new Set(['native', 'fixture', 'custom', 'qa', 'route', 'model', 'api', 'default']);

function formatSlug(slug) {
  const clean = String(slug ?? '').trim();
  if (!clean) return '';
  return clean
    .split(/[-_]+/)
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function conciseProviderName(name) {
  const clean = String(name ?? '').trim();
  if (!clean) return '';
  if (clean.includes('·')) {
    const head = clean.split('·')[0].trim();
    if (head) return head;
  }
  return clean;
}

export function normalizeGateway(value) {
  return value === GATEWAY_API ? GATEWAY_API : value === GATEWAY_LLM ? GATEWAY_LLM : null;
}

export function resolveRouteGateway(route, catalog) {
  const explicit = normalizeGateway(route?.gateway)
    || normalizeGateway(catalog?.routeSources?.[route?.routeId])
    || normalizeGateway(catalog?.modelSources?.[route?.modelId]);
  if (explicit) return explicit;
  if (
    route?.meterVersion === 'm_apir_dynamic_v1'
    || route?.routerRateVersion === 'r_apir_dynamic_v1'
    || route?.operation === 'api_call'
  ) {
    return GATEWAY_API;
  }
  return GATEWAY_LLM;
}

export function resolveModelGateway(modelId, catalog) {
  const explicit = normalizeGateway(catalog?.modelSources?.[modelId]);
  if (explicit) return explicit;
  const routes = [
    ...(catalog?.routes ?? []),
    ...(catalog?.independentRoutes ?? []),
    ...(catalog?.compatibilityRoutes ?? []),
  ];
  const matched = routes.find(r => r.modelId === modelId);
  if (matched) return resolveRouteGateway(matched, catalog);
  return GATEWAY_LLM;
}

function makeBrand(category, id, name, fallback = false) {
  return {
    id: `${category}:${id}`,
    slug: id,
    name,
    category,
    categoryLabel: category === 'api' ? 'API 品牌' : '模型品牌',
    isFallback: fallback,
  };
}

export function resolveServiceBrand({ gateway, route, model, providerMeta } = {}) {
  const gw = normalizeGateway(gateway) ?? resolveRouteGateway(route);
  const modelId = String(route?.modelId ?? model?.id ?? '').trim();
  const routeId = String(route?.routeId ?? '').trim();
  const displayName = String(model?.displayName ?? route?.displayName ?? '').trim();
  const providerId = String(providerMeta?.id ?? '').trim().toLowerCase();
  const providerName = String(providerMeta?.name ?? '').trim();

  if (gw === GATEWAY_API) {
    const slugFromModel = modelId.includes('/') ? modelId.split('/')[0].trim().toLowerCase() : '';
    const slugFromRoute = routeId.includes(':') ? routeId.split(':')[0].trim().toLowerCase() : '';
    const slug = providerId || slugFromModel || slugFromRoute;

    if (providerName) {
      const known = slug && API_BRANDS[slug];
      return makeBrand('api', known?.id || slug || providerName.toLowerCase(), conciseProviderName(providerName));
    }
    if (slug && API_BRANDS[slug]) {
      return makeBrand('api', API_BRANDS[slug].id, API_BRANDS[slug].name);
    }
    if (displayName.includes('·')) {
      const prefix = displayName.split('·')[0].trim();
      if (prefix) return makeBrand('api', slug || prefix.toLowerCase(), prefix);
    }
    if (slug && !GENERIC_ROUTE_PREFIXES.has(slug)) {
      return makeBrand('api', slug, formatSlug(slug));
    }
    return makeBrand('api', 'other', '其他 API 品牌', true);
  }

  // LLMRouter: model brand
  if (providerName) {
    const known = providerId && MODEL_ROUTE_PREFIX_BRANDS[providerId];
    return makeBrand('model', known?.id || providerId || providerName.toLowerCase(), conciseProviderName(providerName));
  }
  const probeTexts = [modelId, displayName].filter(Boolean);
  for (const text of probeTexts) {
    for (const rule of MODEL_BRAND_RULES) {
      if (rule.pattern.test(text)) return makeBrand('model', rule.id, rule.name);
    }
  }
  const routePrefix = routeId.includes(':') ? routeId.split(':')[0].trim().toLowerCase() : '';
  if (routePrefix && MODEL_ROUTE_PREFIX_BRANDS[routePrefix]) {
    const known = MODEL_ROUTE_PREFIX_BRANDS[routePrefix];
    return makeBrand('model', known.id, known.name);
  }
  const modelPrefix = modelId.includes('/') ? modelId.split('/')[0].trim().toLowerCase() : '';
  if (modelPrefix && MODEL_ROUTE_PREFIX_BRANDS[modelPrefix]) {
    const known = MODEL_ROUTE_PREFIX_BRANDS[modelPrefix];
    return makeBrand('model', known.id, known.name);
  }
  if (modelPrefix && !GENERIC_ROUTE_PREFIXES.has(modelPrefix)) {
    return makeBrand('model', modelPrefix, formatSlug(modelPrefix));
  }
  if (routePrefix && !GENERIC_ROUTE_PREFIXES.has(routePrefix)) {
    return makeBrand('model', routePrefix, formatSlug(routePrefix));
  }
  return makeBrand('model', 'other', '其他模型品牌', true);
}

export function groupByBrand(items, getBrand) {
  const map = new Map();
  for (const item of items) {
    const brand = getBrand(item);
    let group = map.get(brand.id);
    if (!group) {
      group = { brand, items: [] };
      map.set(brand.id, group);
    }
    group.items.push(item);
  }
  return [...map.values()].sort((a, b) => {
    if (a.brand.isFallback !== b.brand.isFallback) return a.brand.isFallback ? 1 : -1;
    if (b.items.length !== a.items.length) return b.items.length - a.items.length;
    return a.brand.name.localeCompare(b.brand.name, 'zh-CN');
  });
}
