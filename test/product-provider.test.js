import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inferInputModalities, normalizeActivityUsage, productProviderForApp } from '../src/product-provider.js';

test('productProviderForApp derives canonical product-named providers for every integrated app', () => {
  assert.deepEqual(productProviderForApp({ id: '909e1319-20f9-492c-a659-5d3d24bdcf9a', name: 'SuperWagie' }), {
    id: 'superwagie',
    name: 'SuperWagie',
  });
  assert.deepEqual(productProviderForApp({ id: '11111111-2222-3333-4444-555555555555', name: 'DocFlow AI' }), {
    id: 'docflow-ai',
    name: 'DocFlow AI',
  });
  assert.deepEqual(productProviderForApp({ id: 'abcdef12-0000-0000-0000-000000000000', name: '中文应用' }), {
    id: 'app-abcdef12',
    name: '中文应用',
  });
});

test('normalizeActivityUsage flattens nested nativeUsage payloads and drops null/deep objects', () => {
  const normalized = normalizeActivityUsage({
    qty: 1,
    unit: '张',
    modelId: 'doubao-seedream-5-5-261028',
    routeId: 'volc:doubao-seedream-5-5-261028',
    nativeUsage: {
      delivered_images: 1,
      prompt_tokens: 14,
      nested_details: { ignored: true },
      nullable: null,
    },
    extraObject: { ignored: true },
    nullableField: null,
  });
  assert.deepEqual(normalized, {
    qty: 1,
    unit: '张',
    modelId: 'doubao-seedream-5-5-261028',
    routeId: 'volc:doubao-seedream-5-5-261028',
    delivered_images: 1,
    prompt_tokens: 14,
  });
  assert.equal(normalizeActivityUsage(null), null);
  assert.equal(normalizeActivityUsage({ onlyObject: {} }), null);
});

test('inferInputModalities identifies vision and ocr models from model id and operations', () => {
  assert.deepEqual(inferInputModalities('qwen3-vl-plus', ['chat']), ['text', 'image']);
  assert.deepEqual(inferInputModalities('qwen-vl-ocr', ['chat']), ['text', 'image']);
  assert.deepEqual(inferInputModalities('PaddleOCR-VL-1.6', ['ocr_parse']), ['text', 'image']);
  assert.equal(inferInputModalities('qwen3.7-plus', ['chat']), undefined);
});
