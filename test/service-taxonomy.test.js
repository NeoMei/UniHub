import assert from 'node:assert/strict';
import test from 'node:test';
import {
  GATEWAY_API,
  GATEWAY_LLM,
  groupByBrand,
  resolveModelGateway,
  resolveRouteGateway,
  resolveServiceBrand,
} from '../src/commerce/service-taxonomy.js';

test('resolveRouteGateway prefers authoritative catalog routeSources and falls back to contract heuristics', () => {
  const catalog = {
    routeSources: {
      'deepseek:deepseek-flash': GATEWAY_LLM,
      'custom:partner:lookup': GATEWAY_API,
    },
    modelSources: {
      'deepseek-flash': GATEWAY_LLM,
      'partner/lookup': GATEWAY_API,
    },
  };
  assert.equal(resolveRouteGateway({ routeId: 'deepseek:deepseek-flash', modelId: 'deepseek-flash' }, catalog), GATEWAY_LLM);
  assert.equal(resolveRouteGateway({ routeId: 'custom:partner:lookup', modelId: 'partner/lookup' }, catalog), GATEWAY_API);
  assert.equal(resolveModelGateway('partner/lookup', catalog), GATEWAY_API);
  assert.equal(resolveModelGateway('deepseek-flash', catalog), GATEWAY_LLM);

  // Heuristic fallback for historical published routes without catalog metadata
  assert.equal(resolveRouteGateway({ routeId: 'shibo:bid:search', meterVersion: 'm_apir_dynamic_v1' }), GATEWAY_API);
  assert.equal(resolveRouteGateway({ routeId: 'other:call', operation: 'api_call' }), GATEWAY_API);
  assert.equal(resolveRouteGateway({ routeId: 'ali:text-embedding-v4', operation: 'embedding' }), GATEWAY_LLM);
});

test('resolveServiceBrand distinguishes model brands (LLMRouter) from API brands (APIRouter)', () => {
  const modelCases = [
    [{ routeId: 'deepseek:deepseek-flash', modelId: 'deepseek-flash' }, 'DeepSeek'],
    [{ routeId: 'native:gemini-2.5-flash', modelId: 'gemini-2.5-flash' }, 'Google Gemini'],
    [{ routeId: 'native:gemini-embedding-001', modelId: 'gemini-embedding-001' }, 'Google Gemini'],
    [{ routeId: 'native:o3', modelId: 'o3' }, 'OpenAI'],
    [{ routeId: 'native:claude-sonnet-4', modelId: 'claude-sonnet-4' }, 'Anthropic Claude'],
    [{ routeId: 'native:kimi-k2.5', modelId: 'kimi-k2.5' }, '月之暗面 Kimi'],
    [{ routeId: 'ali:text-embedding-v4', modelId: 'text-embedding-v4' }, '阿里通义'],
    [{ routeId: 'ali:gte-rerank-v2', modelId: 'gte-rerank-v2' }, '阿里通义'],
    [{ routeId: 'ali:qwen3-tts-flash', modelId: 'qwen3-tts-flash' }, '阿里通义'],
    [{ routeId: 'volc:doubao-seedream-5-5-261028', modelId: 'doubao-seedream-5-5-261028' }, '字节豆包'],
    [{ routeId: 'native:glm-5.3', modelId: 'glm-5.3' }, '智谱 GLM'],
    [{ routeId: 'native:MiniMax-M2.5', modelId: 'MiniMax-M2.5' }, 'MiniMax'],
    [{ routeId: 'baidu:PaddleOCR-VL-1.6', modelId: 'PaddleOCR-VL-1.6' }, '百度飞桨'],
    [{ routeId: 'native:unknown-model', modelId: 'unknown-model' }, '其他模型品牌'],
  ];

  for (const [route, expectedName] of modelCases) {
    const brand = resolveServiceBrand({ gateway: GATEWAY_LLM, route });
    assert.equal(brand.category, 'model', route.routeId);
    assert.equal(brand.categoryLabel, '模型品牌');
    assert.equal(brand.name, expectedName, route.routeId);
  }

  // Known API brand by slug
  const shibo = resolveServiceBrand({
    gateway: GATEWAY_API,
    route: { routeId: 'shibo:bid:search', modelId: 'shibo/bid-search', operation: 'api_call' },
    model: { id: 'shibo/bid-search', displayName: '世舶·标讯检索列表' },
  });
  assert.equal(shibo.category, 'api');
  assert.equal(shibo.categoryLabel, 'API 品牌');
  assert.equal(shibo.name, '世舶科技');

  // Explicit upstream provider metadata overrides and simplifies compound names
  const explicitApi = resolveServiceBrand({
    gateway: GATEWAY_API,
    route: { routeId: 'shibo:bid:search', modelId: 'shibo/bid-search' },
    providerMeta: { id: 'shibo', name: '世舶科技·全国招投标大数据 API' },
  });
  assert.equal(explicitApi.name, '世舶科技');

  // Dynamic future API provider inferred from displayName prefix before '·'
  const dynamicApi = resolveServiceBrand({
    gateway: GATEWAY_API,
    route: { routeId: 'acme:weather:now', modelId: 'acme/weather-now' },
    model: { id: 'acme/weather-now', displayName: '晴空气象·实时天气' },
  });
  assert.equal(dynamicApi.category, 'api');
  assert.equal(dynamicApi.name, '晴空气象');

  // Dynamic future API provider without displayName falls back to formatted slug
  const slugApi = resolveServiceBrand({
    gateway: GATEWAY_API,
    route: { routeId: 'data_hub:corp:info', modelId: 'data_hub/corp-info' },
  });
  assert.equal(slugApi.name, 'Data Hub');
});

test('groupByBrand sorts brands by count descending and places fallback brand last', () => {
  const items = [
    { id: '1', brand: resolveServiceBrand({ gateway: GATEWAY_LLM, route: { modelId: 'mystery-1' } }) },
    { id: '2', brand: resolveServiceBrand({ gateway: GATEWAY_LLM, route: { modelId: 'mystery-2' } }) },
    { id: '3', brand: resolveServiceBrand({ gateway: GATEWAY_LLM, route: { modelId: 'mystery-3' } }) },
    { id: '4', brand: resolveServiceBrand({ gateway: GATEWAY_LLM, route: { modelId: 'deepseek-chat' } }) },
    { id: '5', brand: resolveServiceBrand({ gateway: GATEWAY_LLM, route: { modelId: 'gemini-2.5-flash' } }) },
    { id: '6', brand: resolveServiceBrand({ gateway: GATEWAY_LLM, route: { modelId: 'gemini-2.5-pro' } }) },
  ];
  const groups = groupByBrand(items, i => i.brand);
  assert.deepEqual(groups.map(g => [g.brand.name, g.items.length]), [
    ['Google Gemini', 2],
    ['DeepSeek', 1],
    ['其他模型品牌', 3],
  ]);
});
