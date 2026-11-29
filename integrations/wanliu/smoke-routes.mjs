import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import {
  childProcess, ready, secret, serve, startBridge, startDatabase,
  startUniHub,
} from './smoke-fixture.mjs';

const models = {
  embedding: 'text-embedding-v4',
  rerank: 'gte-rerank-v2',
  multimodal_embedding: 'qwen3-vl-embedding',
  image_generation: 'seedream-4.0',
  ocr_parse: 'paddleocr-vl',
};
const imageDataURI = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAeklEQVR4nO3PUQkAIBTAwBfROMYxqiH8OITBAtxmr/N1wwUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWNKAFDWhBA1rQgBY0oAUNaEEDWtCAFjSgBQ1oQQNa0IAWPHYBgCOBS6KdMakAAAAASUVORK5CYII=';
const longText = 'a'.repeat(120);
const longDocument = 'w'.repeat(70);
const smokeCreditGrant = 10_000;

const routeDefinitions = [
  { modelId: models.embedding, routeId: 'ali:text-embedding-v4', operation: 'embedding', unit: '1K tokens', minBillableQty: '0.04', meterVersion: 'm_ali_emb_v4', routerRateVersion: 'r_ali_v1', baseAmountDecimal: '0.0005', unihubMultiplier: '1' },
  { modelId: models.rerank, routeId: 'ali:gte-rerank-v2', operation: 'rerank', unit: '1K tokens', minBillableQty: '0.1', meterVersion: 'm_ali_rerank_v2', routerRateVersion: 'r_ali_v1', baseAmountDecimal: '0.001', unihubMultiplier: '1' },
  { modelId: models.image_generation, routeId: 'volc:seedream-4.0', operation: 'image_generation', unit: '张', minBillableQty: '1', meterVersion: 'm_volc_seedream_v1', routerRateVersion: 'r_volc_v1', baseAmountDecimal: '0.20', unihubMultiplier: '1' },
  { modelId: models.multimodal_embedding, routeId: 'ali:qwen3-vl-embedding', operation: 'multimodal_embedding', unit: '1K tokens', minBillableQty: '0.1', meterVersion: 'm_ali_vl_emb_v1', routerRateVersion: 'r_ali_v1', baseAmountDecimal: '0.002', unihubMultiplier: '1' },
  { modelId: models.ocr_parse, routeId: 'baidu:paddleocr-vl', operation: 'ocr_parse', unit: '页', minBillableQty: '1', meterVersion: 'm_baidu_ocr_vl_v1', routerRateVersion: 'r_baidu_v1', baseAmountDecimal: '0.03', unihubMultiplier: '1' },
];

async function jsonRequest(url, { accessToken, ...options } = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      'content-type': 'application/json',
      ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
      ...options.headers,
    },
  });
  const body = await response.json();
  assert.ok(response.ok && body.success !== false, `${options.method ?? 'GET'} ${new URL(url).pathname} failed with HTTP ${response.status}`);
  return body;
}

async function startNativeRelay(resources, { dir, providerURL, signal }) {
  let url;
  { await using reservation = new AsyncDisposableStack(); url = await serve(reservation, () => {}); }
  const executable = process.env.WANLIU_GATEWAY_BIN ? resolve(process.env.WANLIU_GATEWAY_BIN) : 'new-api';
  const done = childProcess(resources, executable, ['--log-dir='], dir, {
    HOST: '127.0.0.1', SERVER_BIND_ADDRESS: '127.0.0.1', PORT: new URL(url).port,
    GIN_MODE: 'release', SQLITE_PATH: join(dir, 'native-relay.sqlite'), SESSION_SECRET: secret(),
    UNIHUB_V2_BILLING_ENABLED: 'false',
  });
  await ready('Native New API', done, async () => {
    const response = await fetch(`${url}/api/setup`, { signal: AbortSignal.timeout(1000) });
    return response.ok;
  }, signal);
  const password = 'WanliuSmoke!2026';
  await jsonRequest(`${url}/api/setup`, { method: 'POST', body: JSON.stringify({
    username: 'root', password, confirmPassword: password, SelfUseModeEnabled: true, DemoSiteEnabled: false,
  }) });
  const login = await jsonRequest(`${url}/api/user/login`, { method: 'POST', body: JSON.stringify({ username: 'root', password }) });
  const accessToken = login.data.access_token;
  assert.ok(accessToken, 'native setup did not issue a dashboard session');
  const admin = (path, options = {}) => jsonRequest(url + path, { accessToken, ...options });
  const channel = async body => admin('/api/channel/', { method: 'POST', body: JSON.stringify({ mode: 'single', channel: body }) });
  await channel({
    type: 17, name: 'ali-smoke', key: 'provider-fixture-key', base_url: providerURL,
    models: [models.embedding, models.rerank, models.multimodal_embedding].join(','), group: 'default', status: 1,
  });
  await channel({
    type: 45, name: 'volc-smoke', key: 'provider-fixture-key', base_url: providerURL,
    models: models.image_generation, group: 'default', status: 1,
    model_mapping: JSON.stringify({ [models.image_generation]: 'doubao-seedream-4-0-250828' }),
  });
  await channel({
    type: 15, name: 'ocr-catalog-smoke', key: 'provider-fixture-key', base_url: providerURL,
    models: models.ocr_parse, group: 'default', status: 1,
  });
  await admin('/api/token/', { method: 'POST', body: JSON.stringify({
    name: 'native-smoke', expired_time: -1, remain_quota: 0, unlimited_quota: true,
    model_limits_enabled: false, model_limits: '', group: 'default',
  }) });
  const tokens = await admin('/api/token/?p=1&page_size=10');
  const token = tokens.data.items.find(item => item.name === 'native-smoke');
  assert.ok(token?.id, 'native relay token was not created');
  const revealed = await admin(`/api/token/${token.id}/key`, { method: 'POST', body: '{}' });
  const key = `sk-${revealed.data.key}`;
  const listing = await jsonRequest(`${url}/v1/models`, { accessToken: key });
  for (const model of Object.values(models)) {
    assert.ok(listing.data.some(item => item.id === model), `native relay does not list ${model}; available ${JSON.stringify(listing.data.map(item => item.id))}`);
  }
  return { url, key };
}

async function startProviders(resources) {
  const calls = [];
  const providerKey = 'provider-fixture-key';
  const url = await serve(resources, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString();
    calls.push({ path: req.url, body: raw ? JSON.parse(raw) : null });
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== `Bearer ${providerKey}`) {
      res.writeHead(401).end('{"error":"provider authentication failed"}');
      return;
    }
    switch (req.url) {
      case '/compatible-mode/v1/embeddings':
        res.end(JSON.stringify({ object: 'list', model: models.embedding, data: [{ object: 'embedding', index: 0, embedding: [0.1] }], usage: { prompt_tokens: 120, total_tokens: 120 } }));
        return;
      case '/api/v1/services/rerank/text-rerank/text-rerank':
        res.end(JSON.stringify({ request_id: 'ali-rerank', output: { results: [{ index: 0, relevance_score: 0.9 }] }, usage: { input_tokens: 0, output_tokens: 0, total_tokens: 80 } }));
        return;
      case '/api/v1/services/embeddings/multimodal-embedding/multimodal-embedding':
        res.end(JSON.stringify({ request_id: 'ali-multimodal', output: { embeddings: [{ index: 0, embedding: [0.2] }] }, usage: { input_tokens: 50, image_tokens: 30, output_tokens: 0, total_tokens: 80 } }));
        return;
      case '/api/v3/images/generations':
        res.end(JSON.stringify({ created: 1, model: 'doubao-seedream-4-0-250828', data: [{ url: 'https://example.invalid/1.png' }], usage: { generated_images: 1, output_tokens: 100, total_tokens: 100 } }));
        return;
      default:
        res.writeHead(404).end('{"error":"unknown provider endpoint"}');
    }
  });
  const ocrKey = 'ocr-fixture-key';
  const ocrURL = await serve(resources, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push({ path: `ocr${req.url}`, body: JSON.parse(Buffer.concat(chunks).toString()) });
    res.setHeader('content-type', 'application/json');
    res.setHeader('x-oneapi-request-id', 'native-ocr-smoke');
    if (req.url !== '/v1/ocr/parse' || req.headers.authorization !== `Bearer ${ocrKey}`) {
      res.writeHead(401).end('{"error":"ocr authentication failed"}');
      return;
    }
    res.end(JSON.stringify({ model: models.ocr_parse, pages: 3, markdown: 'parsed', usage: { pages: 3 } }));
  });
  return { url, ocrURL, ocrKey, calls };
}

async function observeNativeRelay(resources, native) {
  const responses = [];
  const url = await serve(resources, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const upstream = await fetch(native.url + req.url, {
      method: req.method, body, redirect: 'error',
      headers: {
        authorization: req.headers.authorization, 'content-type': 'application/json',
        'x-request-id': req.headers['x-request-id'] ?? '',
        'x-unihub-billing-evidence': req.headers['x-unihub-billing-evidence'] ?? '',
      },
    });
    const raw = await upstream.text();
    responses.push({ path: req.url, status: upstream.status, body: raw });
    res.statusCode = upstream.status;
    res.setHeader('content-type', upstream.headers.get('content-type') ?? 'application/json');
    const requestId = upstream.headers.get('x-oneapi-request-id');
    if (requestId) res.setHeader('x-oneapi-request-id', requestId);
    res.end(raw);
  });
  return { url, key: native.key, responses };
}

async function run(signal) {
  await using resources = new AsyncDisposableStack();
  const providers = await startProviders(resources);
  const { pool, dir } = await startDatabase(resources, signal);
  const nativeRelay = await startNativeRelay(resources, { dir, providerURL: providers.url, signal });
  const native = await observeNativeRelay(resources, nativeRelay);
  const gatewayServiceToken = secret();
  const qa = await startUniHub(resources, pool, gatewayServiceToken, { routes: routeDefinitions, creditGrant: smokeCreditGrant });
  const bridge = await startBridge(resources, {
    dir, ...qa, gatewayServiceToken, upstream: native, calendar: '', signal,
    environment: { UNIHUB_OCR_UPSTREAM_BASE_URL: providers.ocrURL, UNIHUB_OCR_UPSTREAM_API_KEY: providers.ocrKey },
  });
  const cases = [
    { operation: 'embedding', path: '/v1/embeddings', body: { model: models.embedding, input: longText }, qty: 120 },
    { operation: 'rerank', path: '/v1/rerank', body: { model: models.rerank, query: 'hello', documents: [longDocument] }, qty: 80 },
    { operation: 'multimodal_embedding', path: '/v1/multimodal/embeddings', body: { model: models.multimodal_embedding, input: ['hello', { type: 'image_url', image_url: { url: imageDataURI } }] }, qty: 80 },
    { operation: 'image_generation', path: '/v1/images/generations', body: { model: models.image_generation, prompt: 'two flowers', n: 1, size: '1024x1024' }, qty: 1 },
    { operation: 'ocr_parse', path: '/v1/ocr/parse', body: { model: models.ocr_parse, document: 'https://example.invalid/document.pdf', pages: 3 }, qty: 3 },
  ];
  const results = [];
  for (const item of cases) {
    const requestId = `routes-${item.operation}-${randomUUID()}`;
    const response = await fetch(bridge + item.path, {
      method: 'POST', redirect: 'error',
      headers: { authorization: `Bearer ${qa.apiKey}`, 'content-type': 'application/json', 'x-request-id': requestId },
      body: JSON.stringify(item.body), signal: AbortSignal.timeout(30_000),
    });
    const text = await response.text();
    let body;
    try { body = JSON.parse(text); } catch { body = text; }
    const result = { operation: item.operation, status: response.status, body, requestId };
    if (response.ok) {
      const { rows: [hold] } = await pool.query('SELECT status, actual_usage_json FROM credit_holds WHERE request_id = $1', [requestId]);
      result.holdStatus = hold?.status;
      result.actualQty = hold?.actual_usage_json?.qty;
      result.nativeRequestId = hold?.actual_usage_json?.nativeRequestId;
      assert.equal(hold?.status, 'settled', `${item.operation} did not settle`);
      assert.equal(hold?.actual_usage_json?.qty, item.qty, `${item.operation} settled with the wrong native quantity`);
    }
    results.push(result);
  }
  assert.ok(results.every(result => result.status === 200), `native route smoke failures: ${JSON.stringify(results.map(({ operation, status, body }) => ({ operation, status, body })))}; native images: ${JSON.stringify(native.responses.filter(item => item.path.startsWith('/v1/images/')))}`);
  assert.ok(providers.calls.some(call => call.path === '/api/v1/services/embeddings/multimodal-embedding/multimodal-embedding'), 'multimodal request did not reach the Ali provider');
  assert.ok(providers.calls.some(call => call.path === 'ocr/v1/ocr/parse'), 'OCR request did not reach its configured provider');
  const providerCallsBeforeRejections = providers.calls.length;
  const holdsBeforeRejections = await pool.query('SELECT count(*)::int AS count FROM credit_holds');
  const invalidCases = [
    { operation: 'embedding', path: '/v1/embeddings', body: { model: models.embedding, input: [1, 2, 3] } },
    { operation: 'rerank', path: '/v1/rerank', body: { model: models.rerank, query: 'hello', documents: [{ text: 'world' }] } },
    { operation: 'multimodal_embedding', path: '/v1/multimodal/embeddings', body: { model: models.multimodal_embedding, input: [{ type: 'image_url', image_url: { url: 'https://example.invalid/image.png' } }] } },
    { operation: 'image_generation', path: '/v1/images/generations', body: { model: models.image_generation, prompt: 'flowers', n: 9 } },
    { operation: 'ocr_parse', path: '/v1/ocr/parse', body: { model: models.ocr_parse, document: 'https://example.invalid/document.pdf' } },
  ];
  const preDispatchRejections = [];
  for (const item of invalidCases) {
    const response = await fetch(bridge + item.path, {
      method: 'POST', redirect: 'error',
      headers: { authorization: `Bearer ${qa.apiKey}`, 'content-type': 'application/json', 'x-request-id': `unbounded-${item.operation}-${randomUUID()}` },
      body: JSON.stringify(item.body), signal: AbortSignal.timeout(30_000),
    });
    const body = await response.json();
    assert.equal(response.status, 400, `${item.operation} unbounded request returned HTTP ${response.status}`);
    assert.equal(body.error, 'unbounded_billable_request');
    preDispatchRejections.push({ operation: item.operation, status: response.status });
  }
  assert.equal(providers.calls.length, providerCallsBeforeRejections, 'an unbounded request reached a paid provider');
  const holdsAfterRejections = await pool.query('SELECT count(*)::int AS count FROM credit_holds');
  assert.equal(holdsAfterRejections.rows[0].count, holdsBeforeRejections.rows[0].count, 'an unbounded request created a hold');
  return { passed: true, creditGrant: smokeCreditGrant, results, preDispatchRejections, providerPaths: providers.calls.map(call => call.path), nativePaths: native.responses.map(item => item.path) };
}

const controller = new AbortController();
process.once('SIGINT', () => controller.abort());
process.once('SIGTERM', () => controller.abort());
try {
  console.log(JSON.stringify(await run(controller.signal), null, 2));
} catch (error) {
  console.error(error instanceof assert.AssertionError ? error.message : `Route smoke failed (${error.code ?? error.name})`);
  process.exitCode = 1;
}
