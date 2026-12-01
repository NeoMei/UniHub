// Node 24.2+, UniHub npm dependencies, PG_BINDIR, WANLIU_GATEWAY_BIN (rc.52)
// and WANLIU_BRIDGE_BIN (standalone billing bridge). Both binaries run locally.
// Run from the repo root: node integrations/wanliu/smoke-native-quota.mjs
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { creditBalance } from '../../src/billing/credits.js';
import { parseDecimalScaled12 } from '../../src/commerce/validation.js';
import {
  childProcess, ready, secret, serve, startBridge, startDatabase, startUniHub, unusedLoopbackURL,
} from './smoke-fixture.mjs';

const model = 'qa-native-chat';
const multiplier = '1.5';
const creditsPerCurrency = 200;
const grant = 1000;
const promptTokens = 24;
const completionTokens = 4;
const chat = { model, messages: [{ role: 'user', content: 'Reply OK.' }], max_tokens: 32, stream: false };
const controller = new AbortController();

async function request(url, { headers, payload, method = payload === undefined ? 'GET' : 'POST', status = 200 } = {}) {
  const res = await fetch(url, { method, redirect: 'error', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
    headers: { ...(payload === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    body: payload === undefined ? undefined : JSON.stringify(payload) });
  const body = await res.json();
  const label = `${method} ${new URL(url).pathname}`;
  assert.equal(res.status, status, `${label} returned HTTP ${res.status} (${body.error?.code ?? body.error ?? body.code ?? 'no code'})`);
  assert.notEqual(body.success, false, `${label} failed: ${body.message ?? 'no message'}`);
  return { body, headers: res.headers, status: res.status };
}

const bearer = key => ({ authorization: `Bearer ${key}` });

async function startProvider(resources) {
  const key = secret();
  const id = 'chatcmpl-' + randomUUID();
  const calls = [];
  const url = await serve(resources, async (req, res) => {
    res.setHeader('content-type', 'application/json');
    calls.push(req.url);
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return res.writeHead(404).end('{}');
    if (req.headers.authorization !== bearer(key).authorization) return res.writeHead(401).end('{}');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    let input;
    try { input = JSON.parse(Buffer.concat(chunks)); } catch { return res.writeHead(400).end('{}'); }
    if (calls.length !== 1 || input.model !== model || input.messages?.[0]?.content !== chat.messages[0].content ||
        input.max_tokens !== chat.max_tokens || input.stream) return res.writeHead(400).end('{}');
    res.end(JSON.stringify({ id, object: 'chat.completion', model, created: Math.floor(Date.now() / 1000),
      choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens } }));
  });
  return { url, key, calls, id };
}

async function startNative(resources, { dir, executable, provider, signal }) {
  const url = await unusedLoopbackURL();
  const done = childProcess(resources, executable, ['--log-dir='], dir, {
    HOST: '127.0.0.1', SERVER_BIND_ADDRESS: '127.0.0.1', PORT: new URL(url).port,
    GIN_MODE: 'release', SQLITE_PATH: join(dir, 'native.sqlite'), SESSION_SECRET: secret(),
    UNIHUB_V2_BILLING_ENABLED: 'false',
  });
  await ready('Native New API', done, async () => {
    const res = await fetch(url + '/api/setup', { redirect: 'error', signal: AbortSignal.timeout(1000) });
    return res.ok && (await res.json()).data?.status === false;
  }, signal);
  const password = 'Qa1!' + secret().slice(0, 24);
  const username = 'qaadmin';
  await request(url + '/api/setup', { payload: { username, password, confirmPassword: password, SelfUseModeEnabled: true } });
  const login = await request(url + '/api/user/login', { payload: { username, password } });
  const usageToken = login.body.data.access_token;
  assert.ok(usageToken, 'missing disposable native dashboard session');
  const admin = async (path, options) => (await request(url + path, { headers: bearer(usageToken), ...options })).body.data;
  await admin('/api/channel/', { payload: { mode: 'single', channel: {
    name: 'qa-openai', type: 1, key: provider.key, base_url: provider.url, models: model, group: 'default', status: 1,
  } } });
  const { entries } = await admin('/api/option/model_pricing?model=' + model);
  const entry = entries.find(item => item.model_name === model);
  assert.ok(entry?.version, 'native model missing from pricing configuration');
  await admin('/api/option/model_pricing', { method: 'PATCH', payload: { changes: [{
    model_name: model, expected_version: entry.version, pricing: {
      'billing_setting.billing_mode': 'tiered_expr', 'billing_setting.billing_expr': 'tier("qa", p * 2 + c * 6)',
    },
  }] } });
  await admin('/api/token/', { payload: { name: 'qa-relay', expired_time: -1, unlimited_quota: true, group: 'default' } });
  const { items } = await admin('/api/token/?p=1&page_size=10');
  const token = items.find(item => item.name === 'qa-relay');
  assert.ok(token?.id, 'missing native relay token');
  const revealed = await admin(`/api/token/${token.id}/key`, { payload: {} });
  const key = 'sk-' + revealed.key;
  const listing = await request(url + '/v1/models', { headers: bearer(key) });
  assert.ok(listing.body.data.some(item => item.id === model), 'fixture model missing from native relay');
  return { url, key, usageToken };
}

async function enterpriseKey(qa, ownerId) {
  const api = async (path, payload, status = 200) => (await request(qa.internalURL + path,
    { headers: qa.operatorHeaders, payload, status })).body;
  const { accountId } = await api('/api/accounts/enterprises', { name: 'QA enterprise' }, 201);
  await api('/api/session/account', { accountId });
  const { paymentOrder } = await api('/api/wallet/recharges', { amountMinor: 100 }, 201);
  await api(`/api/wallet/payment-orders/${paymentOrder.id}/sandbox-settle`, { providerTradeNo: randomUUID() });
  await api('/api/billing/checkout', { appId: qa.appId, tierId: 'qa_seat', quantity: 1 }, 201);
  const outbox = await api('/api/internal/billing/outbox/process', {});
  assert.equal(outbox.failed.length, 0);
  const { subscriptions } = await api('/api/billing/subscriptions');
  assert.equal(subscriptions.length, 1);
  await api(`/api/accounts/${accountId}/apps/${qa.appId}/seats`, { subscriptionId: subscriptions[0].id, userId: ownerId }, 201);
  const { plaintextKey } = await api('/api/keys', { appId: qa.appId, name: 'QA enterprise key' }, 201);
  return plaintextKey;
}

async function exerciseCatalog({ bridgeURL, qa, pool, provider }) {
  const pricing = `${qa.internalURL}/api/admin/apps/${qa.appId}/route-pricing`;
  const operator = options => ({ headers: qa.operatorHeaders, ...options });
  const list = async (key, kind) => {
    const { body } = await request(bridgeURL + '/v1/models', { headers: bearer(key) });
    assert.equal(body.accountKind, kind);
    assert.equal(body.app.id, qa.appId);
    return body;
  };
  const { body: catalog } = await request(pricing + '/catalog?kind=personal', operator());
  const route = catalog.routes.find(item => item.modelId === model);
  assert.equal(route?.meterVersion, 'm_native_quota_v1', `native route unavailable (${catalog.nativeMeteringStatus ?? 'check native pricing'})`);
  assert.equal(route.operation, 'chat');
  const before = await list(qa.apiKey, 'personal');
  assert.deepEqual(before.data, []);
  const denied = await request(bridgeURL + '/v1/chat/completions', {
    payload: chat, headers: bearer(qa.apiKey), status: 403,
  });
  assert.equal(denied.body.error, 'model_not_allowed');
  assert.equal(provider.calls.length, 0);
  assert.equal((await pool.query('SELECT id FROM credit_holds')).rowCount, 0);
  const { body: { version } } = await request(pricing + '/publish', operator({ status: 201, payload: {
    accountKind: 'personal', creditsPerCurrency, routes: [{ ...route, unihubMultiplier: multiplier }],
  } }));
  assert.equal(version.routesSnapshot[0].unihubMultiplier, multiplier);
  const after = await list(qa.apiKey, 'personal');
  assert.equal(after.pricingVersionId, version.id);
  assert.deepEqual(after.data.map(item => item.id), [model]);
  assert.equal(after.data[0].routes[0].routeId, route.routeId);
  assert.equal(after.data[0].routes[0].routerRateVersion, route.routerRateVersion);
  assert.equal(after.data[0].pricing[0].minLedgerUnits, version.routesSnapshot[0].unitLedgerUnits);
  assert.equal(after.data[0].pricing[0].maxLedgerUnits, version.routesSnapshot[0].unitLedgerUnits);
  const entKey = await enterpriseKey(qa, version.publishedBy);
  const enterprise = await list(entKey, 'enterprise');
  assert.deepEqual(enterprise.data, []);
  const entDenied = await request(bridgeURL + '/v1/chat/completions', { payload: chat, headers: bearer(entKey), status: 403 });
  assert.equal(entDenied.body.error, 'model_not_allowed');
  assert.equal(provider.calls.length, 0);
  assert.equal((await pool.query('SELECT id FROM credit_holds')).rowCount, 0);
  return { route, version, before: before.data.map(item => item.id), after: after.data.map(item => item.id),
    unpublishedChatStatus: denied.status, enterpriseModels: enterprise.data, enterpriseChatStatus: entDenied.status };
}

async function verifySettlement({ pool, qa, native, route, version, requestId, response, before }) {
  const nativeId = response.headers.get('x-oneapi-request-id');
  assert.ok(nativeId, 'bridge did not return a native request ID');
  const query = new URLSearchParams({ request_id: nativeId, type: '2', page_size: '2' });
  const { body: { data: logs } } = await request(native.url + '/api/log/self?' + query, { headers: bearer(native.usageToken) });
  assert.equal(logs.total, 1);
  assert.equal(logs.items.length, 1);
  const [receipt] = logs.items;
  assert.equal(receipt.type, 2);
  assert.equal(receipt.model_name, model);
  assert.equal(receipt.request_id, nativeId);
  assert.equal(receipt.prompt_tokens, promptTokens);
  assert.equal(receipt.completion_tokens, completionTokens);
  const { body: { data: status } } = await request(native.url + '/api/status');
  // The fixture's default group has ratio 1. Its native expression is USD per million tokens.
  const expectedQuota = Math.round((2 * promptTokens + 6 * completionTokens) * status.quota_per_unit / 1_000_000);
  assert.ok(expectedQuota > 0);
  assert.equal(receipt.quota, expectedQuota);
  const { rows } = await pool.query('SELECT * FROM credit_holds');
  assert.equal(rows.length, 1);
  const [hold] = rows;
  assert.equal(hold.status, 'settled');
  assert.equal(hold.id, response.headers.get('x-unihub-hold-id'));
  assert.equal(hold.request_id, requestId);
  assert.equal(hold.user_id, qa.userId);
  assert.equal(hold.account_id, qa.accountId);
  assert.equal(hold.app_id, qa.appId);
  assert.equal(hold.pricing_snapshot.catalogVersionId, version.id);
  assert.equal(hold.pricing_snapshot.routeId, route.routeId);
  assert.equal(hold.pricing_snapshot.unihubMultiplier, multiplier);
  assert.equal(hold.actual_usage_json.nativeRequestId, nativeId);
  assert.equal(hold.actual_usage_json.qty, receipt.quota);
  assert.equal(hold.official_amount_json.nativeQuota, receipt.quota);
  assert.equal(hold.official_amount_json.routerRateVersion, route.routerRateVersion);

  // Use native status and the independently-read receipt as the oracle. Keep CNY in trillionths.
  const basePerQuota = parseDecimalScaled12(route.baseAmountDecimal);
  assert.ok(basePerQuota > 0n);
  assert.equal(basePerQuota * BigInt(status.quota_per_unit), parseDecimalScaled12(String(status.usd_exchange_rate)));
  const base = basePerQuota * BigInt(receipt.quota);
  assert.equal(hold.base_amount_json.currency, 'CNY');
  assert.equal(parseDecimalScaled12(hold.base_amount_json.amount), base);
  const reserveBase = basePerQuota * BigInt(hold.pricing_snapshot.officialAmount.maxNativeQuota);
  assert.equal(parseDecimalScaled12(hold.pricing_snapshot.baseAmount), reserveBase);
  // 1.5 = 3/2, 1 credit = 1e6 ledger units. Authorize with ceil, settle with round.
  const denom = 2_000_000n;
  const retail = amount => amount * 3n * BigInt(creditsPerCurrency);
  assert.equal(version.routesSnapshot[0].unitLedgerUnits, String((retail(basePerQuota) + denom / 2n) / denom));
  const authorized = (retail(reserveBase) + denom - 1n) / denom;
  const settled = (retail(base) + denom / 2n) / denom;
  const released = authorized - settled;
  assert.ok(settled > 0n && released > 0n);
  assert.equal(hold.authorized_units, String(authorized));
  assert.equal(hold.settled_units, String(settled));
  assert.equal(hold.released_units, String(released));
  assert.equal(response.headers.get('x-unihub-settled-units'), String(settled));
  const ledger = await pool.query(`SELECT entry_type, delta_available_units, delta_held_units, delta_settled_units
    FROM credit_ledger_entries WHERE ref_id = $1 ORDER BY entry_type`, [hold.id]);
  assert.deepEqual(ledger.rows, [
    { entry_type: 'hold', delta_available_units: String(-authorized), delta_held_units: String(authorized), delta_settled_units: '0' },
    { entry_type: 'settle', delta_available_units: String(released), delta_held_units: String(-authorized), delta_settled_units: String(settled) },
  ]);
  const after = await creditBalance(pool, qa);
  assert.equal(before.availableUnits, String(BigInt(grant) * 1_000_000n));
  assert.equal(BigInt(before.availableUnits) - BigInt(after.availableUnits), settled);
  assert.equal(BigInt(after.settledUnits) - BigInt(before.settledUnits), settled);
  assert.equal(after.heldUnits, '0');
  return { nativeRequestId: nativeId, holdId: hold.id, nativeQuota: receipt.quota, baseCny: hold.base_amount_json.amount,
    multiplier, creditsPerCurrency, authorizedUnits: hold.authorized_units, settledUnits: hold.settled_units,
    releasedUnits: hold.released_units, heldUnitsAfter: after.heldUnits };
}

async function run(signal) {
  assert.ok(process.env.WANLIU_GATEWAY_BIN && process.env.WANLIU_BRIDGE_BIN, 'set WANLIU_GATEWAY_BIN and WANLIU_BRIDGE_BIN');
  await using resources = new AsyncDisposableStack();
  const { dir, pool } = await startDatabase(resources, signal);
  const provider = await startProvider(resources);
  const native = await startNative(resources, { executable: resolve(process.env.WANLIU_GATEWAY_BIN), dir, provider, signal });
  const gatewayServiceToken = secret();
  const bridgeURL = await unusedLoopbackURL();
  const qa = await startUniHub(resources, pool, gatewayServiceToken, { routes: [], creditGrant: grant,
    enterpriseCards: [{ tierId: 'qa_seat', tierRank: 1, productType: 'membership',
      rule: { billingCycle: 'monthly', priceMinor: 100, baseCredits: grant },
      display: { name: 'QA seat', description: 'Disposable enterprise seat', benefits: [] } }],
    routeCatalogUrl: bridgeURL + '/api/internal/unihub/route-catalog' });
  await startBridge(resources, { dir, internalURL: qa.internalURL, bridgeURL, executable: resolve(process.env.WANLIU_BRIDGE_BIN),
    gatewayServiceToken, upstream: native, calendar: '', signal, environment: { UNIHUB_NATIVE_USAGE_TOKEN: native.usageToken } });
  const { route, version, ...visibility } = await exerciseCatalog({ bridgeURL, qa, pool, provider });
  const before = await creditBalance(pool, qa);
  const requestId = 'quota-' + randomUUID();
  const response = await request(bridgeURL + '/v1/chat/completions', {
    payload: chat, headers: { ...bearer(qa.apiKey), 'x-request-id': requestId },
  });
  assert.deepEqual(provider.calls, ['/v1/chat/completions']);
  assert.equal(response.body.id, provider.id);
  assert.equal(response.body.choices[0].message.content, 'OK');
  const settlement = await verifySettlement({ pool, qa, native, route, version, requestId, response, before });
  return { passed: true, model, visibility, providerCalls: provider.calls.length, settlement };
}

process.once('SIGINT', () => controller.abort());
process.once('SIGTERM', () => controller.abort());
try {
  console.log(JSON.stringify(await run(controller.signal), null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
