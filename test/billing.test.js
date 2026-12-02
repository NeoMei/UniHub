import { mockExperience, startLogin } from '../test-support/experience.js';
import assert from 'node:assert/strict';
import {
  createCipheriv,
  createHash,
  createHmac,
  createSign,
  createVerify,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign,
} from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import pg from 'pg';
import { buildApp } from '../src/app.js';
import { buildAlipaySignString } from '../src/payments/verifiers.js';
import { startBackgroundWorkers } from '../src/worker.js';
import { processRefundRequests } from '../src/billing/refund-processing.js';

async function testDatabase(t) {
  const connectionString = process.env.UNIHUB_TEST_DATABASE_URL;
  assert.ok(connectionString, 'set UNIHUB_TEST_DATABASE_URL to a dedicated PostgreSQL test database');
  const control = new pg.Pool({ connectionString });
  const schema = `unihub_2b_${randomBytes(8).toString('hex')}`;
  await control.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({ connectionString, options: `-c search_path=${schema}` });
  t.after(async () => {
    await pool.end();
    try { await control.query(`DROP SCHEMA ${schema} CASCADE`); }
    finally { await control.end(); }
  });
  return pool;
}

async function fixture(t, { region = 'cn', currency = 'CNY', paymentConfig = {} } = {}) {
  const pool = await testDatabase(t);
  const clientId = 'unihub-2b-test';
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
  let attempt;
  const gatewayRoutes = [];
  let issuer;
  let subject = 'operator';
  const experience = mockExperience((url) => { attempt = url; }, 'valid-code');
  const provider = createServer(async (request, response) => {
    if (await experience(request, response)) return;
    const send = (status, value) => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(value));
    };
    if (request.url.startsWith('/route-catalog?')) return send(200, { region, currency, routes: gatewayRoutes });
    if (request.url === '/oidc/.well-known/openid-configuration') {
      return send(200, {
        issuer, authorization_endpoint: `${issuer}/auth`, token_endpoint: `${issuer}/token`,
        end_session_endpoint: `${issuer}/session/end`, jwks_uri: `${issuer}/jwks`,
        id_token_signing_alg_values_supported: ['ES384'], code_challenge_methods_supported: ['S256'],
      });
    }
    if (request.url === '/oidc/jwks') {
      return send(200, { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'fixture', alg: 'ES384' }] });
    }
    if (request.url === '/oidc/token' && request.method === 'POST') {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = new URLSearchParams(Buffer.concat(chunks).toString());
      const challenge = createHash('sha256').update(body.get('code_verifier') ?? '').digest('base64url');
      if (body.get('code') !== 'valid-code' || challenge !== attempt?.searchParams.get('code_challenge')) {
        return send(400, { error: 'invalid_grant' });
      }
      const now = Math.floor(Date.now() / 1000);
      const payload = {
        iss: issuer, aud: clientId, sub: subject, iat: now, exp: now + 600,
        nonce: attempt.searchParams.get('nonce'), name: subject, email: `${subject}@example.test`,
      };
      const parts = [{ alg: 'ES384', kid: 'fixture' }, payload].map((item) => Buffer.from(JSON.stringify(item)).toString('base64url'));
      const unsigned = parts.join('.');
      const signature = sign('sha384', Buffer.from(unsigned), { key: privateKey, dsaEncoding: 'ieee-p1363' });
      return send(200, { token_type: 'Bearer', access_token: 'fixture-token', id_token: `${unsigned}.${signature.toString('base64url')}` });
    }
    return send(404, { error: 'not_found' });
  });
  await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => provider.close(resolve)));
  issuer = `http://127.0.0.1:${provider.address().port}/oidc`;

  const app = await buildApp({
    routeCatalogUrl: new URL('/route-catalog', issuer).href,
    origin: new URL('http://127.0.0.1:14000'), issuer: new URL(issuer), clientId,
    clientSecret: 'fixture-client-secret', sessionKey: randomBytes(32),
    pool, region, currency, operatorSubjects: new Set(['operator']),
    paymentConfig,
  });
  t.after(() => app.close());

  async function signIn(userSubject) {
    subject = userSubject;
    const loginRes = await startLogin(app, '/login');
    const loginCookie = loginRes.cookies[0];
    const cbRes = await app.inject({
      url: loginRes.headers.location,
      cookies: { [loginCookie.name]: loginCookie.value },
    });
    const sessionCookie = cbRes.cookies[0];
    const cookies = { [sessionCookie.name]: sessionCookie.value };
    const sessionRes = await app.inject({ url: '/api/session', cookies });
    return { cookies, ...sessionRes.json() };
  }

  function req(session, method, url, payload) {
    return app.inject({
      method, url, cookies: session.cookies, payload,
      headers: method === 'GET' ? {} : { 'x-csrf-token': session.csrf },
    });
  }

  return { app, pool, gatewayRoutes, signIn, req };
}

async function seedMembershipProduct(req, operator, appId, {
  accountKind = 'personal', tierId = 'pro_monthly', tierRank = 20, priceMinor = 9900,
  billingCycle = 'monthly', baseCredits = 2000, bonusCredits = 500, displayName = tierId,
} = {}) {
  const draft = await req(operator, 'POST', `/api/admin/apps/${appId}/product-drafts`, {
    accountKind,
    productType: 'membership',
    tierId,
    tierRank,
    rule: { billingCycle, priceMinor, baseCredits, bonusCredits },
    display: { name: displayName, description: 'Membership plan', benefits: ['Unified API access'] },
  });
  assert.equal(draft.statusCode, 201, draft.body);
  const pub = await req(operator, 'POST', `/api/admin/apps/${appId}/product-drafts/${draft.json().card.id}/publish`, {
    changeSummary: 'Publish product',
  });
  assert.equal(pub.statusCode, 201, pub.body);
  return pub.json().version;
}

function buildWechatSignedRequest(payloadObj, { serial, rsaPrivateKey, apiV3Key }) {
  const nonce = randomBytes(12).toString('hex');
  const associatedData = 'transaction';
  const iv = Buffer.from(nonce.slice(0, 12), 'utf8');
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(apiV3Key, 'utf8'), iv);
  cipher.setAAD(Buffer.from(associatedData, 'utf8'));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(payloadObj), 'utf8'), cipher.final(), cipher.getAuthTag()]);
  const bodyObj = {
    id: randomUUID(),
    event_type: 'TRANSACTION.SUCCESS',
    resource: {
      algorithm: 'AEAD_AES_256_GCM',
      ciphertext: encrypted.toString('base64'),
      nonce: iv.toString('utf8'),
      associated_data: associatedData,
    },
  };
  const rawBody = JSON.stringify(bodyObj);
  const ts = String(Math.floor(Date.now() / 1000));
  const msgNonce = randomBytes(8).toString('hex');
  const signer = createSign('RSA-SHA256');
  signer.update(`${ts}\n${msgNonce}\n${rawBody}\n`, 'utf8');
  signer.end();
  const signature = signer.sign(rsaPrivateKey, 'base64');
  return {
    headers: {
      'content-type': 'application/json',
      'wechatpay-timestamp': ts,
      'wechatpay-nonce': msgNonce,
      'wechatpay-serial': serial,
      'wechatpay-signature': signature,
    },
    payload: rawBody,
  };
}

async function readRequestBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

function sendWechatJson(response, value, { privateKey, serial, invalidSignature = false, httpStatus = 200 }) {
  const rawBody = JSON.stringify(value);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(8).toString('hex');
  const signer = createSign('RSA-SHA256');
  signer.update(`${timestamp}\n${nonce}\n${rawBody}\n`, 'utf8');
  signer.end();
  response.writeHead(httpStatus, {
    'content-type': 'application/json',
    'wechatpay-timestamp': timestamp,
    'wechatpay-nonce': nonce,
    'wechatpay-serial': serial,
    'wechatpay-signature': invalidSignature ? 'aW52YWxpZA==' : signer.sign(privateKey, 'base64'),
  });
  response.end(rawBody);
}

function wechatAuthorizationValid(authorization, path, rawBody, publicKey, method = 'POST') {
  const fields = Object.fromEntries([...String(authorization).matchAll(/(mchid|nonce_str|timestamp|serial_no|signature)="([^"]*)"/g)]
    .map((match) => [match[1], match[2]]));
  if (!fields.timestamp || !fields.nonce_str || !fields.signature) return false;
  const verifier = createVerify('RSA-SHA256');
  verifier.update(`${method}\n${path}\n${fields.timestamp}\n${fields.nonce_str}\n${rawBody}\n`, 'utf8');
  verifier.end();
  return verifier.verify(publicKey, Buffer.from(fields.signature, 'base64'));
}

function sendAlipayGatewayJson(response, responseKey, value, privateKey, invalidSignature = false) {
  const content = JSON.stringify(value);
  const signer = createSign('RSA-SHA256');
  signer.update(content, 'utf8');
  signer.end();
  const signature = invalidSignature ? 'aW52YWxpZA==' : signer.sign(privateKey, 'base64');
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(`{"${responseKey}":${content},"sign":${JSON.stringify(signature)}}`);
}

test('Stage 2b (2b-1 & refund/chargeback): 余额不足保留待购上下文、真验签微信/支付宝/Stripe回调、3次重放幂等与错币拦截', async (t) => {
  const wechatKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const alipayKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const apiV3Key = '0123456789abcdef0123456789abcdef';
  const serial = 'WX-PLATFORM-001';
  let alipayRefundRequest = null;
  let alipayRefundCalls = 0;
  const alipayGateway = createServer(async (request, response) => {
    const raw = await readRequestBody(request);
    if (request.method === 'POST' && request.url === '/gateway.do?charset=utf-8') {
      const params = new URLSearchParams(raw);
      assert.equal(params.get('method'), 'alipay.trade.precreate');
      const biz = JSON.parse(params.get('biz_content'));
      assert.equal(biz.seller_id, 'ali-mch-01');
      return sendAlipayGatewayJson(response, 'alipay_trade_precreate_response', {
        code: '10000', out_trade_no: biz.out_trade_no, qr_code: 'https://qr.alipay.com/test-order',
      }, alipayKeys.privateKey);
    }
    if (request.method !== 'POST' || request.url !== '/gateway.do') {
      response.writeHead(404);
      return response.end();
    }
    alipayRefundCalls += 1;
    alipayRefundRequest = raw;
    const params = new URLSearchParams(raw);
    const biz = JSON.parse(params.get('biz_content'));
    const responseContent = JSON.stringify({
      code: '10000', msg: 'Success', trade_no: biz.trade_no, out_trade_no: biz.out_trade_no,
      buyer_logon_id: 'buyer***@example.test', fund_change: 'Y', refund_fee: biz.refund_amount,
    });
    const signer = createSign('RSA-SHA256');
    signer.update(responseContent, 'utf8');
    signer.end();
    const signature = signer.sign(alipayKeys.privateKey, 'base64');
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(`{"alipay_trade_refund_response":${responseContent},"sign":${JSON.stringify(signature)}}`);
  });
  await new Promise((resolve) => alipayGateway.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => alipayGateway.close(resolve)));

  const cnCtx = await fixture(t, {
    region: 'cn',
    currency: 'CNY',
    paymentConfig: {
      wechat: {
        platformPublicKeys: { [serial]: wechatKeys.publicKey.export({ type: 'spki', format: 'pem' }) },
        apiV3Key,
      },
      alipay: {
        alipayPublicKey: alipayKeys.publicKey.export({ type: 'spki', format: 'pem' }),
        appId: 'aliapp1', sellerId: 'ali-mch-01',
        privateKey: alipayKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }),
        notifyUrl: 'https://hub.example.test/api/webhooks/payments/alipay',
        returnUrl: 'https://hub.example.test/console/wallet',
        gatewayUrl: `http://127.0.0.1:${alipayGateway.address().port}/gateway.do`,
      },
    },
  });

  const operator = await cnCtx.signIn('operator');
  const user = await cnCtx.signIn('buyer-1');
  const createdApp = await cnCtx.req(operator, 'POST', '/api/admin/apps', {
    name: 'SuperWagie', redirectUris: ['https://sw.example.test/cb'],
  });
  const appId = createdApp.json().app.id;
  const version = await seedMembershipProduct(cnCtx.req, operator, appId, { priceMinor: 9900 });

  // 1. Checkout with 0 balance -> 402 preserves pendingCheckout and creates pending paymentOrder
  const lowBalanceRes = await cnCtx.req(user, 'POST', '/api/billing/checkout', {
    appId, tierId: 'pro_monthly', quantity: 1, provider: 'wechat', merchantId: 'mch-cn-01',
    returnUrl: 'https://sw.example.test/billing/done',
  });
  assert.equal(lowBalanceRes.statusCode, 402);
  const lowBody = lowBalanceRes.json();
  assert.equal(lowBody.error, 'insufficient_funds');
  assert.equal(lowBody.amountMinor, '9900');
  assert.equal(lowBody.pendingCheckout.tierId, 'pro_monthly');
  assert.equal(lowBody.pendingCheckout.versionId, version.id);
  assert.equal(lowBody.paymentOrder.status, 'pending');

  // Pending order is visible via GET /api/wallet/payment-orders
  const pendingList = await cnCtx.req(user, 'GET', '/api/wallet/payment-orders');
  assert.equal(pendingList.statusCode, 200);
  assert.equal(pendingList.json().paymentOrders.length, 1);

  const paymentOrderId = lowBody.paymentOrder.id;

  // 2. Reject invalid signature with 401 and zero ledger change
  const badSig = await cnCtx.app.inject({
    method: 'POST',
    url: '/api/webhooks/payments/wechat',
    headers: { 'content-type': 'application/json', 'wechatpay-serial': serial, 'wechatpay-timestamp': String(Math.floor(Date.now() / 1000)), 'wechatpay-nonce': 'n1', 'wechatpay-signature': 'bad==' },
    payload: JSON.stringify({ out_trade_no: paymentOrderId }),
  });
  assert.equal(badSig.statusCode, 401);

  // 3. Reject cross-region / wrong currency (USD on CN server) cleanly with 400 and zero ledger mutation
  const wrongCurrencySigned = buildWechatSignedRequest({
    out_trade_no: paymentOrderId.replaceAll('-', ''),
    trade_state: 'SUCCESS',
    mchid: 'mch-cn-01',
    transaction_id: 'wx-trade-wrong-currency',
    amount: { total: 9900, currency: 'USD' },
  }, { serial, rsaPrivateKey: wechatKeys.privateKey, apiV3Key });
  const wrongCurrencyRes = await cnCtx.app.inject({
    method: 'POST', url: '/api/webhooks/payments/wechat', ...wrongCurrencySigned,
  });
  assert.equal(wrongCurrencyRes.statusCode, 400);
  assert.equal((await cnCtx.req(user, 'GET', '/api/wallet')).json().wallet.availableMinor, '0');

  // 4. Signed WeChat v3 AEAD webhook replayed 3 times -> settles payment and credits wallet ONCE
  const wxSigned = buildWechatSignedRequest({
    out_trade_no: paymentOrderId.replaceAll('-', ''),
    trade_state: 'SUCCESS',
    mchid: 'mch-cn-01',
    transaction_id: 'wx-trade-9900-1',
    amount: { total: 9900, currency: 'CNY' },
  }, { serial, rsaPrivateKey: wechatKeys.privateKey, apiV3Key });

  for (let i = 0; i < 3; i++) {
    const res = await cnCtx.app.inject({ method: 'POST', url: '/api/webhooks/payments/wechat', ...wxSigned });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().duplicate, i > 0);
    assert.equal(res.json().wallet.availableMinor, '9900');
  }
  const ledgerAfterWx = await cnCtx.req(user, 'GET', '/api/wallet/ledger');
  assert.equal(ledgerAfterWx.json().entries.length, 1);

  // 5. Return to checkout using preserved pendingCheckout -> succeeds and queues outbox
  const checkoutRes = await cnCtx.req(user, 'POST', '/api/billing/checkout', lowBody.pendingCheckout);
  assert.equal(checkoutRes.statusCode, 201, checkoutRes.body);
  assert.equal(checkoutRes.json().wallet.availableMinor, '0');

  // 6. Alipay RSA2 recharge + partial refund + chargeback arrears freeze + recharge repayment
  const aliOrderRes = await cnCtx.req(user, 'POST', '/api/wallet/recharges', {
    provider: 'alipay', amountMinor: 10000,
  });
  assert.equal(aliOrderRes.statusCode, 201);
  assert.equal(aliOrderRes.json().checkoutSession.codeUrl, 'https://qr.alipay.com/test-order');
  assert.equal(aliOrderRes.json().paymentOrder.merchantId, 'ali-mch-01');
  const aliPaymentId = aliOrderRes.json().paymentOrder.id;
  const aliParams = {
    out_trade_no: aliPaymentId,
    seller_id: 'ali-mch-01',
    app_id: 'aliapp1',
    trade_no: 'ali-trade-001',
    total_amount: '100.00',
    trade_status: 'TRADE_SUCCESS',
    sign_type: 'RSA2',
  };
  const aliSignStr = buildAlipaySignString(aliParams);
  const aliSigner = createSign('RSA-SHA256');
  aliSigner.update(aliSignStr, 'utf8');
  aliSigner.end();
  aliParams.sign = aliSigner.sign(alipayKeys.privateKey, 'base64');

  const aliCb = await cnCtx.app.inject({
    method: 'POST', url: '/api/webhooks/payments/alipay',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: new URLSearchParams(aliParams).toString(),
  });
  assert.equal(aliCb.statusCode, 200, aliCb.body);
  assert.equal(aliCb.body, 'success');
  assert.equal((await cnCtx.req(user, 'GET', '/api/wallet')).json().wallet.availableMinor, '10000');

  // Operator refunds 30.00 CNY back to original channel (idempotent)
  const ref1 = await cnCtx.req(operator, 'POST', `/api/admin/billing/payments/${aliPaymentId}/refund`, {
    amountMinor: 3000, idempotencyKey: 'ref-req-1',
  });
  assert.equal(ref1.statusCode, 200, ref1.body);
  assert.equal(ref1.json().wallet.availableMinor, '7000');
  assert.equal(ref1.json().paymentOrder.refundableMinor, '7000');
  assert.ok(alipayRefundRequest, 'Alipay official refund endpoint must be called');
  const alipayRequestParams = Object.fromEntries(new URLSearchParams(alipayRefundRequest));
  const alipayBiz = JSON.parse(alipayRequestParams.biz_content);
  assert.equal(alipayRequestParams.method, 'alipay.trade.refund');
  assert.equal(alipayBiz.trade_no, 'ali-trade-001');
  assert.equal(alipayBiz.out_trade_no, aliPaymentId);
  assert.equal(alipayBiz.refund_amount, '30.00');
  assert.match(alipayBiz.out_request_no, /^[a-f0-9]{64}$/);
  const alipayRefundSignString = Object.keys(alipayRequestParams)
    .filter((key) => key !== 'sign')
    .sort()
    .map((key) => `${key}=${alipayRequestParams[key]}`)
    .join('&');
  const alipayRequestVerifier = createVerify('RSA-SHA256');
  alipayRequestVerifier.update(alipayRefundSignString, 'utf8');
  alipayRequestVerifier.end();
  assert.equal(alipayRequestVerifier.verify(alipayKeys.publicKey, Buffer.from(alipayRequestParams.sign, 'base64')), true);
  const refDup = await cnCtx.req(operator, 'POST', `/api/admin/billing/payments/${aliPaymentId}/refund`, {
    amountMinor: 3000, idempotencyKey: 'ref-req-1',
  });
  assert.equal(refDup.json().duplicate, true);
  assert.equal(refDup.json().wallet.availableMinor, '7000');
  assert.equal(alipayRefundCalls, 1);

  // Chargeback for full 100.00 CNY leaves 0 available + 30.00 CNY arrears and freezes wallet
  const cbRes = await cnCtx.req(operator, 'POST', `/api/admin/billing/payments/${aliPaymentId}/chargeback`, {
    amountMinor: 10000, disputeId: 'disp-1',
  });
  assert.equal(cbRes.statusCode, 200, cbRes.body);
  assert.equal(cbRes.json().wallet.availableMinor, '0');
  assert.equal(cbRes.json().wallet.arrearsMinor, '3000');
  assert.equal(cbRes.json().wallet.frozenReason, 'chargeback_arrears');

  // Process outbox for earlier order, verify frozen wallet rejects new credit hold
  await cnCtx.req(operator, 'POST', '/api/internal/billing/outbox/process', {});
  const frozenHold = await cnCtx.req(user, 'POST', '/api/billing/credits/holds', {
    appId, requestId: 'req-while-frozen', authorizedUnits: '1000000', pricingSnapshot: { model: 'm1' },
  });
  assert.equal(frozenHold.statusCode, 409);
  assert.equal(frozenHold.json().error, 'wallet_frozen');

  // US Stripe HMAC webhook verification test
  const stripeSecret = 'whsec_test_secret_12345';
  const usCtx = await fixture(t, {
    region: 'us',
    currency: 'USD',
    paymentConfig: { stripe: { webhookSecret: stripeSecret } },
  });
  const usUser = await usCtx.signIn('us-buyer');
  const usPay = await usCtx.req(usUser, 'POST', '/api/wallet/recharges', {
    provider: 'stripe', merchantId: 'us-mch-01', amountMinor: 2500,
  });
  assert.equal(usPay.statusCode, 201);
  const stripeRaw = JSON.stringify({
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_test_001',
        payment_intent: 'pi_test_001',
        amount_total: 2500,
        currency: 'usd',
        metadata: { paymentOrderId: usPay.json().paymentOrder.id, merchantId: 'us-mch-01', region: 'us' },
      },
    },
  });
  const ts = Math.floor(Date.now() / 1000);
  const sigHex = createHmac('sha256', stripeSecret).update(`${ts}.${stripeRaw}`, 'utf8').digest('hex');
  const stripeCb = await usCtx.app.inject({
    method: 'POST', url: '/api/webhooks/payments/stripe',
    headers: { 'content-type': 'application/json', 'stripe-signature': `t=${ts},v1=${sigHex}` },
    payload: stripeRaw,
  });
  assert.equal(stripeCb.statusCode, 200, stripeCb.body);
  assert.equal(stripeCb.json().wallet.availableMinor, '2500');
});

test('微信运营退款验签成功后才记账，失败重试和内部重放均幂等', async (t) => {
  const merchantKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const platformKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const serial = 'WX-REFUND-PLATFORM';
  const refundRequests = [];
  let queryCalls = 0;
  let authorizationValid = true;
  const provider = createServer(async (request, response) => {
    const raw = await readRequestBody(request);
    if (request.url === '/v3/pay/transactions/native') {
      return sendWechatJson(response, { code_url: 'weixin://wxpay/bizpayurl?pr=refund-test' }, {
        privateKey: platformKeys.privateKey, serial,
      });
    }
    if (request.url.startsWith('/v3/refund/domestic/refunds/')) {
      queryCalls += 1;
      const requestNo = request.url.split('/').at(-1);
      const body = refundRequests.find((item) => item.body.out_refund_no === requestNo).body;
      if (queryCalls === 1) {
        return sendWechatJson(response, { code: 'RESOURCE_NOT_EXISTS', message: 'refund not found' }, {
          privateKey: platformKeys.privateKey, serial, httpStatus: 404,
        });
      }
      return sendWechatJson(response, {
        refund_id: 'wx-refund-1', out_refund_no: requestNo, transaction_id: body.transaction_id,
        status: 'SUCCESS', amount: { total: 1000, refund: 400, currency: 'CNY' },
      }, { privateKey: platformKeys.privateKey, serial });
    }
    if (request.url !== '/v3/refund/domestic/refunds') {
      response.writeHead(404);
      return response.end();
    }
    const body = JSON.parse(raw);
    refundRequests.push({ body, idempotencyKey: body.out_refund_no });
    authorizationValid = authorizationValid && wechatAuthorizationValid(
      request.headers.authorization, '/v3/refund/domestic/refunds', raw, merchantKeys.publicKey,
    );
    return sendWechatJson(response, {
      refund_id: 'wx-refund-1', out_refund_no: body.out_refund_no,
      transaction_id: body.transaction_id, out_trade_no: 'wx-merchant-order',
      channel: 'ORIGINAL', user_received_account: 'buyer-openid',
      create_time: '2026-11-29T14:00:00+08:00', status: 'SUCCESS', funds_account: 'UNSETTLED',
      amount: {
        total: body.amount.total, refund: body.amount.refund,
        payer_total: body.amount.total, payer_refund: body.amount.refund,
        settlement_total: body.amount.total, settlement_refund: body.amount.refund,
        discount_refund: 0, currency: body.amount.currency,
      },
    }, { privateKey: platformKeys.privateKey, serial, invalidSignature: refundRequests.length === 1 });
  });
  await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => provider.close(resolve)));
  const paymentConfig = {
      wechat: {
        appId: 'wxapp1', merchantId: 'wxmch1', certificateSerial: 'WXMCHCERT1',
        privateKey: merchantKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }),
        notifyUrl: 'https://hub.example.test/api/webhooks/payments/wechat',
        platformPublicKeys: { [serial]: platformKeys.publicKey.export({ type: 'spki', format: 'pem' }) },
        apiV3Key: '0123456789abcdef0123456789abcdef',
        apiBaseUrl: `http://127.0.0.1:${provider.address().port}`,
      },
  };
  const ctx = await fixture(t, { paymentConfig });
  const operator = await ctx.signIn('operator');
  const user = await ctx.signIn('wechat-refund-user');
  const recharge = await ctx.req(user, 'POST', '/api/wallet/recharges', {
    provider: 'wechat', merchantId: 'wxmch1', amountMinor: 1000,
  });
  assert.equal(recharge.statusCode, 201, recharge.body);
  const paymentId = recharge.json().paymentOrder.id;
  await ctx.req(user, 'POST', `/api/wallet/payment-orders/${paymentId}/sandbox-settle`, {
    providerTradeNo: 'wx-transaction-refund-1',
  });
  const refundInput = { amountMinor: 400, idempotencyKey: 'wechat-refund-request-1' };

  const invalidSignature = await ctx.req(operator, 'POST', `/api/admin/billing/payments/${paymentId}/refund`, refundInput);
  assert.equal(invalidSignature.statusCode, 200, invalidSignature.body);
  assert.equal(invalidSignature.json().status, 'processing');
  assert.equal(invalidSignature.json().wallet.availableMinor, '600');
  assert.equal(invalidSignature.json().wallet.refundPendingMinor, '400');
  assert.equal(invalidSignature.json().paymentOrder.refundableMinor, '600');
  assert.equal((await ctx.pool.query("SELECT 1 FROM cash_ledger_entries WHERE entry_type = 'original_refund'")).rowCount, 0);

  const recovered = await processRefundRequests(ctx.pool, { paymentConfig, pollIntervalMs: 0 });
  assert.equal(recovered.succeeded, 1);
  assert.equal((await ctx.req(user, 'GET', '/api/wallet')).json().wallet.availableMinor, '600');
  assert.equal((await ctx.req(user, 'GET', '/api/wallet')).json().wallet.refundPendingMinor, '0');
  assert.equal((await ctx.req(user, 'GET', `/api/wallet/payment-orders/${paymentId}`)).json().paymentOrder.refundableMinor, '600');
  assert.equal(authorizationValid, true);
  assert.equal(refundRequests.length, 2);
  assert.equal(refundRequests[0].body.out_refund_no, refundRequests[1].body.out_refund_no);
  assert.deepEqual(refundRequests[0].body.amount, { refund: 400, total: 1000, currency: 'CNY' });
  assert.equal(refundRequests[0].body.transaction_id, 'wx-transaction-refund-1');

  const duplicate = await ctx.req(operator, 'POST', `/api/admin/billing/payments/${paymentId}/refund`, refundInput);
  assert.equal(duplicate.json().duplicate, true);
  assert.equal(duplicate.json().wallet.availableMinor, '600');
  assert.equal(refundRequests.length, 2);
});

test('Stripe 运营退款使用官方鉴权和幂等键，外部失败不扣内部余额', async (t) => {
  const refundForms = [];
  const idempotencyKeys = [];
  let storedRefund;
  let listCalls = 0;
  let authorization = '';
  const provider = createServer(async (request, response) => {
    const raw = await readRequestBody(request);
    if (request.url === '/v1/checkout/sessions') {
      response.writeHead(200, { 'content-type': 'application/json' });
      return response.end(JSON.stringify({ id: 'cs_test_refund', url: 'https://checkout.stripe.test/pay/cs_test_refund' }));
    }
    if (request.url.startsWith('/v1/refunds?') && request.method === 'GET') {
      listCalls += 1;
      storedRefund.currency = listCalls === 1 ? 'eur' : 'usd';
      response.writeHead(200, { 'content-type': 'application/json' });
      return response.end(JSON.stringify({ object: 'list', data: [storedRefund], has_more: false, url: '/v1/refunds' }));
    }
    if (request.url !== '/v1/refunds') {
      response.writeHead(404);
      return response.end();
    }
    authorization = request.headers.authorization;
    idempotencyKeys.push(request.headers['idempotency-key']);
    refundForms.push(Object.fromEntries(new URLSearchParams(raw)));
    storedRefund = {
      id: 're_test_1', object: 'refund', amount: 700, balance_transaction: 'txn_test_1',
      charge: null, created: 1_795_000_000, currency: 'usd', destination_details: null,
      metadata: { refundRequestNo: refundForms.at(-1)['metadata[refundRequestNo]'] },
      payment_intent: 'pi_test_refund', reason: null, receipt_number: null,
      source_transfer_reversal: null, status: 'succeeded', transfer_reversal: null,
    };
    if (Object.hasOwn(refundForms.at(-1), 'currency')) {
      response.writeHead(400, { 'content-type': 'application/json' });
      return response.end(JSON.stringify({ error: { code: 'parameter_unknown', param: 'currency' } }));
    }
    response.writeHead(refundForms.length === 1 ? 500 : 200, { 'content-type': 'application/json' });
    if (refundForms.length === 1) return response.end(JSON.stringify({ error: { message: 'temporary failure' } }));
    if (refundForms.length === 3) await new Promise((resolve) => setTimeout(resolve, 50));
    return response.end(JSON.stringify({
      id: 're_test_1', object: 'refund', amount: 700, balance_transaction: 'txn_test_1',
      charge: null, created: 1_795_000_000, currency: refundForms.length === 2 ? 'eur' : 'usd', destination_details: null,
      metadata: {}, payment_intent: 'pi_test_refund', reason: null, receipt_number: null,
      source_transfer_reversal: null, status: 'succeeded', transfer_reversal: null,
    }));
  });
  await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => provider.close(resolve)));
  const paymentConfig = {
      stripe: {
        secretKey: 'sk_test_local_refund', successUrl: 'https://us.example.test/console/wallet',
        cancelUrl: 'https://us.example.test/console/wallet', apiBaseUrl: `http://127.0.0.1:${provider.address().port}`,
      },
  };
  const ctx = await fixture(t, { region: 'us', currency: 'USD', paymentConfig });
  const operator = await ctx.signIn('operator');
  const user = await ctx.signIn('stripe-refund-user');
  const recharge = await ctx.req(user, 'POST', '/api/wallet/recharges', {
    provider: 'stripe', merchantId: 'us-mch-01', amountMinor: 2500,
  });
  assert.equal(recharge.statusCode, 201, recharge.body);
  const paymentId = recharge.json().paymentOrder.id;
  await ctx.req(user, 'POST', `/api/wallet/payment-orders/${paymentId}/sandbox-settle`, {
    providerTradeNo: 'pi_test_refund',
  });
  const refundInput = { amountMinor: 700, idempotencyKey: 'stripe-refund-request-1' };

  const failed = await ctx.req(operator, 'POST', `/api/admin/billing/payments/${paymentId}/refund`, refundInput);
  assert.equal(failed.statusCode, 200, failed.body);
  assert.equal(failed.json().status, 'processing');
  assert.equal(failed.json().wallet.availableMinor, '1800');
  assert.equal(failed.json().wallet.refundPendingMinor, '700');
  assert.equal(failed.json().paymentOrder.refundableMinor, '1800');
  assert.equal((await ctx.pool.query("SELECT 1 FROM cash_ledger_entries WHERE entry_type = 'original_refund'")).rowCount, 0);

  const wrongResponseCurrency = await processRefundRequests(ctx.pool, { paymentConfig, pollIntervalMs: 0 });
  assert.equal(wrongResponseCurrency.errors, 1);
  assert.equal((await ctx.req(user, 'GET', '/api/wallet')).json().wallet.availableMinor, '1800');
  assert.equal((await ctx.req(user, 'GET', '/api/wallet')).json().wallet.refundPendingMinor, '700');
  assert.equal((await ctx.pool.query("SELECT 1 FROM cash_ledger_entries WHERE entry_type = 'original_refund'")).rowCount, 0);

  const recovered = await processRefundRequests(ctx.pool, { paymentConfig, pollIntervalMs: 0 });
  assert.equal(recovered.succeeded, 1);
  assert.equal((await ctx.req(user, 'GET', '/api/wallet')).json().wallet.availableMinor, '1800');
  assert.equal((await ctx.req(user, 'GET', '/api/wallet')).json().wallet.refundPendingMinor, '0');
  assert.equal((await ctx.req(user, 'GET', `/api/wallet/payment-orders/${paymentId}`)).json().paymentOrder.refundableMinor, '1800');
  assert.equal(authorization, 'Bearer sk_test_local_refund');
  assert.equal(refundForms[0].payment_intent, 'pi_test_refund');
  assert.equal(refundForms[0].amount, '700');
  assert.equal(refundForms[0].currency, undefined);
  assert.equal(idempotencyKeys.length, 1);
  assert.match(idempotencyKeys[0], /^[a-f0-9]{64}$/);

  const duplicate = await ctx.req(operator, 'POST', `/api/admin/billing/payments/${paymentId}/refund`, refundInput);
  assert.equal(duplicate.json().duplicate, true);
  assert.equal(duplicate.json().wallet.availableMinor, '1800');
  assert.equal(refundForms.length, 1);
});

test('Stripe 丢响应无退款 ID 时保留预留，pending 经 worker 成功且 canceled 释放', async (t) => {
  const refunds = new Map();
  const postKeys = [];
  let posts = 0;
  let listCalls = 0;
  const provider = createServer(async (request, response) => {
    const raw = await readRequestBody(request);
    if (request.url === '/v1/checkout/sessions') {
      response.writeHead(200, { 'content-type': 'application/json' });
      return response.end(JSON.stringify({ id: 'cs_async', url: 'https://checkout.stripe.test/cs_async' }));
    }
    if (request.url === '/v1/refunds' && request.method === 'POST') {
      posts += 1;
      const form = Object.fromEntries(new URLSearchParams(raw));
      const key = request.headers['idempotency-key'];
      postKeys.push(key);
      let refund = refunds.get(key);
      if (!refund) {
        refund = {
          id: `re_async_${refunds.size + 1}`, object: 'refund', amount: Number(form.amount), currency: 'usd',
          payment_intent: form.payment_intent, charge: null,
          metadata: { refundRequestNo: form['metadata[refundRequestNo]'] },
          status: Number(form.amount) === 50 ? 'canceled' : 'pending',
        };
        refunds.set(key, refund);
      }
      if (posts === 1) {
        request.socket.destroy();
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      return response.end(JSON.stringify(refund));
    }
    if (request.url.startsWith('/v1/refunds?') && request.method === 'GET') {
      listCalls += 1;
      response.writeHead(200, { 'content-type': 'application/json' });
      return response.end(JSON.stringify({ object: 'list', data: [...refunds.values()], has_more: false, url: '/v1/refunds' }));
    }
    if (request.url.startsWith('/v1/refunds/') && request.method === 'GET') {
      const id = request.url.split('/').at(-1);
      const refund = [...refunds.values()].find((item) => item.id === id);
      response.writeHead(200, { 'content-type': 'application/json' });
      return response.end(JSON.stringify(refund));
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => provider.close(resolve)));
  const paymentConfig = {
    stripe: {
      secretKey: 'sk_async', successUrl: 'https://us.example.test/wallet',
      apiBaseUrl: `http://127.0.0.1:${provider.address().port}`,
    },
  };
  const ctx = await fixture(t, { region: 'us', currency: 'USD', paymentConfig });
  const operator = await ctx.signIn('operator');
  const user = await ctx.signIn('stripe-async-user');
  const recharge = await ctx.req(user, 'POST', '/api/wallet/recharges', {
    provider: 'stripe', merchantId: 'us-mch-01', amountMinor: 2500,
  });
  const paymentId = recharge.json().paymentOrder.id;
  await ctx.req(user, 'POST', `/api/wallet/payment-orders/${paymentId}/sandbox-settle`, {
    providerTradeNo: 'pi_async_refund',
  });
  const input = { amountMinor: 700, idempotencyKey: 'stripe-lost-id' };
  const endpoint = `/api/admin/billing/payments/${paymentId}/refund`;
  const [first, duplicate] = await Promise.all([
    ctx.req(operator, 'POST', endpoint, input), ctx.req(operator, 'POST', endpoint, input),
  ]);
  assert.equal(first.statusCode, 200, first.body);
  assert.equal(duplicate.statusCode, 200, duplicate.body);
  assert.equal(first.json().status, 'processing');
  assert.equal(first.json().wallet.availableMinor, '1800');
  assert.equal(first.json().wallet.refundPendingMinor, '700');
  assert.equal(posts, 1);
  const { rows: [stored] } = await ctx.pool.query('SELECT * FROM refund_requests');
  assert.equal(stored.provider_refund_id, null);

  refunds.clear();
  await ctx.pool.query("UPDATE refund_requests SET created_at = statement_timestamp() - interval '25 hours'");
  const expiredRetry = await processRefundRequests(ctx.pool, { paymentConfig, pollIntervalMs: 0 });
  assert.equal(expiredRetry.abnormal, 1);
  assert.equal(posts, 1, 'an expired Stripe idempotency key must not create a possibly duplicate refund');
  await ctx.pool.query('UPDATE refund_requests SET created_at = statement_timestamp()');

  const pending = await processRefundRequests(ctx.pool, { paymentConfig, pollIntervalMs: 0 });
  assert.equal(pending.processing, 1);
  assert.equal(new Set(postKeys).size, 1);
  assert.equal(posts, 2, 'a missing external refund is safely resubmitted inside the idempotency retention window');
  assert.equal(listCalls, 2);
  const { rows: [identified] } = await ctx.pool.query('SELECT * FROM refund_requests');
  assert.equal(identified.provider_refund_id, 're_async_1');
  assert.equal(identified.poll_attempts, 2);
  refunds.get(postKeys[0]).status = 'succeeded';
  const completed = await processRefundRequests(ctx.pool, { paymentConfig, pollIntervalMs: 0 });
  assert.equal(completed.succeeded, 1);
  assert.equal((await ctx.req(user, 'GET', '/api/wallet')).json().wallet.availableMinor, '1800');
  assert.equal((await ctx.req(user, 'GET', '/api/wallet')).json().wallet.refundPendingMinor, '0');
  assert.equal((await ctx.pool.query("SELECT 1 FROM cash_ledger_entries WHERE entry_type = 'original_refund'")).rowCount, 1);

  await ctx.pool.query(
    "UPDATE wallet_accounts SET available_minor = available_minor + 100, arrears_minor = 100, frozen_reason = 'chargeback_arrears'",
  );
  const canceled = await ctx.req(operator, 'POST', endpoint, {
    amountMinor: 50, idempotencyKey: 'stripe-cancel',
  });
  assert.equal(canceled.json().status, 'failed');
  assert.equal(canceled.json().wallet.availableMinor, '1850');
  assert.equal(canceled.json().wallet.arrearsMinor, '50');
  assert.equal(canceled.json().wallet.frozenReason, 'chargeback_arrears');
  assert.equal(canceled.json().wallet.refundPendingMinor, '0');
  assert.equal((await ctx.req(user, 'GET', `/api/wallet/payment-orders/${paymentId}`)).json().paymentOrder.refundableMinor, '1800');
  const canceledAgain = await ctx.req(operator, 'POST', endpoint, {
    amountMinor: 50, idempotencyKey: 'stripe-cancel-again',
  });
  assert.equal(canceledAgain.json().wallet.availableMinor, '1800');
  assert.equal(canceledAgain.json().wallet.arrearsMinor, '0');
  assert.equal(canceledAgain.json().wallet.frozenReason, null);
});

test('生产充值在渠道配置不足时明确失败且不留 pending 支付单', async (t) => {
  const ctx = await fixture(t, {
    paymentConfig: { allowSandboxSettle: false, wechat: { merchantId: 'wxmch1' } },
  });
  const user = await ctx.signIn('production-recharge-unconfigured');

  const response = await ctx.req(user, 'POST', '/api/wallet/recharges', {
    provider: 'wechat', merchantId: 'wxmch1', amountMinor: 9900,
  });

  assert.equal(response.statusCode, 503, response.body);
  assert.equal(response.json().error, 'payment_provider_unconfigured');
  const { rows } = await ctx.pool.query('SELECT id, status FROM payment_orders');
  assert.deepEqual(rows, []);
});

test('生产充值渠道下单结果不明时保留 pending 并返回续付单号', async (t) => {
  const merchantKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  let checkoutCalls = 0;
  const provider = createServer((request, response) => {
    checkoutCalls += 1;
    response.writeHead(checkoutCalls === 1 ? 500 : 200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(checkoutCalls === 1
      ? { code: 'SYSTEM_ERROR' }
      : { code_url: 'weixin://wxpay/bizpayurl?pr=recovered-checkout' }));
  });
  await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => provider.close(resolve)));
  const ctx = await fixture(t, {
    paymentConfig: {
      allowSandboxSettle: false,
      wechat: {
        appId: 'wxapp1',
        merchantId: 'wxmch1',
        certificateSerial: 'WXMCHCERT1',
        privateKey: merchantKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }),
        notifyUrl: 'https://hub.example.test/api/webhooks/payments/wechat',
        apiBaseUrl: `http://127.0.0.1:${provider.address().port}`,
      },
    },
  });
  const user = await ctx.signIn('production-recharge-provider-failure');

  const response = await ctx.req(user, 'POST', '/api/wallet/recharges', {
    provider: 'wechat', merchantId: 'wxmch1', amountMinor: 9900,
  });

  assert.equal(response.statusCode, 502, response.body);
  assert.equal(response.json().error, 'payment_provider_checkout_failed');
  const paymentOrderId = response.json().paymentOrderId;
  assert.equal(typeof paymentOrderId, 'string');
  assert.match(paymentOrderId, /^[0-9a-f-]{36}$/);
  const { rows } = await ctx.pool.query('SELECT id, status FROM payment_orders');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, paymentOrderId);
  assert.equal(rows[0].status, 'pending');

  const resumed = await ctx.req(user, 'POST', '/api/wallet/recharges', { paymentOrderId });
  assert.equal(resumed.statusCode, 200, resumed.body);
  assert.equal(resumed.json().paymentOrder.id, paymentOrderId);
  assert.equal(resumed.json().checkoutSession.codeUrl, 'weixin://wxpay/bizpayurl?pr=recovered-checkout');
  const { rows: afterResume } = await ctx.pool.query('SELECT id, status FROM payment_orders');
  assert.equal(afterResume.length, 1);
  assert.equal(afterResume[0].status, 'pending');
});

test('微信 PROCESSING 退款预留余额并由 worker 幂等完成或释放', async (t) => {
  const merchantKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const platformKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const serial = 'WX-ASYNC-REFUND';
  const postBodies = [];
  const queryStatuses = new Map();
  let queryCalls = 0;
  let queryAuthorizationValid = true;
  const provider = createServer(async (request, response) => {
    const raw = await readRequestBody(request);
    if (request.url === '/v3/pay/transactions/native') {
      return sendWechatJson(response, { code_url: 'weixin://wxpay/bizpayurl?pr=async-refund' }, {
        privateKey: platformKeys.privateKey, serial,
      });
    }
    const refundResponse = (body, status) => ({
      refund_id: `refund-${body.out_refund_no}`, out_refund_no: body.out_refund_no,
      transaction_id: body.transaction_id, out_trade_no: 'merchant-order', status,
      amount: { total: body.amount.total, refund: body.amount.refund, currency: 'CNY' },
    });
    if (request.url === '/v3/refund/domestic/refunds') {
      const body = JSON.parse(raw);
      postBodies.push(body);
      if (body.amount.refund === 25) {
        return sendWechatJson(response, { code: 'INVALID_REQUEST', message: 'terminal rejection' }, {
          privateKey: platformKeys.privateKey, serial, httpStatus: 400,
        });
      }
      const status = postBodies.length === 3 ? 'ABNORMAL' : 'PROCESSING';
      queryStatuses.set(body.out_refund_no, status);
      await new Promise((resolve) => setTimeout(resolve, 30));
      return sendWechatJson(response, refundResponse(body, status), {
        privateKey: platformKeys.privateKey, serial,
      });
    }
    if (request.url.startsWith('/v3/refund/domestic/refunds/')) {
      queryCalls += 1;
      const requestNo = request.url.split('/').at(-1);
      queryAuthorizationValid = queryAuthorizationValid && wechatAuthorizationValid(
        request.headers.authorization, request.url, '', merchantKeys.publicKey, 'GET',
      );
      const original = postBodies.find((item) => item.out_refund_no === requestNo) ?? {
        out_refund_no: requestNo, transaction_id: 'wx-async-refund-trade',
        amount: { total: 1000, refund: 1, currency: 'CNY' },
      };
      return sendWechatJson(response, refundResponse(original, queryStatuses.get(requestNo) ?? 'PROCESSING'), {
        privateKey: platformKeys.privateKey, serial,
      });
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => provider.close(resolve)));
  const paymentConfig = {
    wechat: {
      appId: 'wxapp1', merchantId: 'wxmch1', certificateSerial: 'WXMCHCERT1',
      privateKey: merchantKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }),
      notifyUrl: 'https://hub.example.test/api/webhooks/payments/wechat',
      platformPublicKeys: { [serial]: platformKeys.publicKey.export({ type: 'spki', format: 'pem' }) },
      apiBaseUrl: `http://127.0.0.1:${provider.address().port}`,
    },
  };
  const ctx = await fixture(t, { paymentConfig });
  const operator = await ctx.signIn('operator');
  const user = await ctx.signIn('async-refund-user');
  const appId = (await ctx.req(operator, 'POST', '/api/admin/apps', {
    name: 'ReservedCashApp', redirectUris: ['https://app.example.test/cb'],
  })).json().app.id;
  await seedMembershipProduct(ctx.req, operator, appId, { priceMinor: 700 });
  const recharge = await ctx.req(user, 'POST', '/api/wallet/recharges', {
    provider: 'wechat', merchantId: 'wxmch1', amountMinor: 1000,
  });
  const paymentId = recharge.json().paymentOrder.id;
  await ctx.req(user, 'POST', `/api/wallet/payment-orders/${paymentId}/sandbox-settle`, {
    providerTradeNo: 'wx-async-refund-trade',
  });
  const input = { amountMinor: 400, idempotencyKey: 'async-refund-1' };

  const [first, concurrent] = await Promise.all([
    ctx.req(operator, 'POST', `/api/admin/billing/payments/${paymentId}/refund`, input),
    ctx.req(operator, 'POST', `/api/admin/billing/payments/${paymentId}/refund`, input),
  ]);
  assert.equal(first.statusCode, 200, first.body);
  assert.equal(concurrent.statusCode, 200, concurrent.body);
  assert.equal(first.json().status, 'processing');
  assert.equal(concurrent.json().status, 'processing');
  assert.equal([first.json().duplicate, concurrent.json().duplicate].filter(Boolean).length, 1);
  assert.equal(first.json().wallet.availableMinor, '600');
  assert.equal(first.json().wallet.refundPendingMinor, '400');
  assert.equal(first.json().paymentOrder.refundableMinor, '600');
  assert.equal(postBodies.length, 1);
  assert.equal((await ctx.pool.query("SELECT 1 FROM refund_requests WHERE status = 'processing'")).rowCount, 1);

  const blockedPurchase = await ctx.req(user, 'POST', '/api/billing/checkout', {
    appId, tierId: 'pro_monthly', quantity: 1,
  });
  assert.equal(blockedPurchase.statusCode, 402);
  assert.equal(blockedPurchase.json().error, 'insufficient_funds');
  const during = await ctx.req(operator, 'GET', '/api/admin/billing/reconciliation');
  assert.equal(during.json().ok, true, JSON.stringify(during.json().cashMismatches));
  assert.equal(during.json().totalRefundPendingMinor, '400');

  const workers = startBackgroundWorkers(ctx.pool, {
    region: 'cn', currency: 'CNY', paymentConfig, workerConfig: { enabled: false }, logger: { error() {} },
  });
  const firstRequestNo = postBodies[0].out_refund_no;
  queryStatuses.set(firstRequestNo, 'SUCCESS');
  await workers.runOnce();
  assert.equal(queryAuthorizationValid, true);
  assert.equal((await ctx.req(user, 'GET', '/api/wallet')).json().wallet.availableMinor, '600');
  assert.equal((await ctx.req(user, 'GET', '/api/wallet')).json().wallet.refundPendingMinor, '0');
  assert.equal((await ctx.pool.query("SELECT 1 FROM cash_ledger_entries WHERE entry_type = 'original_refund'")).rowCount, 1);
  assert.equal((await ctx.pool.query("SELECT 1 FROM refund_requests WHERE status = 'succeeded'")).rowCount, 1);
  assert.equal((await ctx.req(operator, 'GET', '/api/admin/billing/reconciliation')).json().ok, true);

  const secondInput = { amountMinor: 200, idempotencyKey: 'async-refund-2' };
  const second = await ctx.req(operator, 'POST', `/api/admin/billing/payments/${paymentId}/refund`, secondInput);
  assert.equal(second.json().status, 'processing');
  assert.equal(second.json().wallet.availableMinor, '400');
  assert.equal(second.json().wallet.refundPendingMinor, '200');
  const secondRequestNo = postBodies[1].out_refund_no;
  queryStatuses.set(secondRequestNo, 'CLOSED');
  await workers.runOnce();
  workers.stop();
  assert.equal((await ctx.req(user, 'GET', '/api/wallet')).json().wallet.availableMinor, '600');
  assert.equal((await ctx.req(user, 'GET', '/api/wallet')).json().wallet.refundPendingMinor, '0');
  assert.equal((await ctx.req(user, 'GET', `/api/wallet/payment-orders/${paymentId}`)).json().paymentOrder.refundableMinor, '600');
  assert.equal((await ctx.pool.query("SELECT 1 FROM refund_requests WHERE status = 'failed'")).rowCount, 1);
  assert.equal((await ctx.pool.query("SELECT 1 FROM cash_ledger_entries WHERE entry_type = 'original_refund'")).rowCount, 1);
  assert.equal(queryCalls, 2);
  assert.equal((await ctx.req(operator, 'GET', '/api/admin/billing/reconciliation')).json().ok, true);

  const third = await ctx.req(operator, 'POST', `/api/admin/billing/payments/${paymentId}/refund`, {
    amountMinor: 100, idempotencyKey: 'async-refund-abnormal',
  });
  assert.equal(third.statusCode, 200, third.body);
  assert.equal(third.json().status, 'abnormal');
  assert.equal(third.json().wallet.refundPendingMinor, '100');
  const abnormalRequestNo = postBodies[2].out_refund_no;
  queryStatuses.set(abnormalRequestNo, 'ABNORMAL');
  await workers.runOnce();
  assert.equal((await ctx.req(user, 'GET', '/api/wallet')).json().wallet.refundPendingMinor, '100');
  assert.equal((await ctx.pool.query("SELECT 1 FROM refund_requests WHERE status = 'abnormal'")).rowCount, 1);
  queryStatuses.set(abnormalRequestNo, 'SUCCESS');
  await ctx.pool.query("UPDATE refund_requests SET next_poll_at = statement_timestamp() WHERE status = 'abnormal'");
  await workers.runOnce();
  assert.equal((await ctx.req(user, 'GET', '/api/wallet')).json().wallet.refundPendingMinor, '0');
  assert.equal((await ctx.pool.query("SELECT 1 FROM cash_ledger_entries WHERE entry_type = 'original_refund'")).rowCount, 2);

  const rejected = await ctx.req(operator, 'POST', `/api/admin/billing/payments/${paymentId}/refund`, {
    amountMinor: 25, idempotencyKey: 'async-refund-rejected',
  });
  assert.equal(rejected.json().status, 'failed');
  assert.equal(rejected.json().wallet.availableMinor, '500');
  assert.equal(rejected.json().wallet.refundPendingMinor, '0');

  const { rows: [paymentRow] } = await ctx.pool.query('SELECT account_id FROM payment_orders WHERE id = $1', [paymentId]);
  for (let index = 0; index < 30; index += 1) {
    await ctx.pool.query(`
      INSERT INTO refund_requests (
        id, payment_order_id, account_id, provider, provider_trade_no, request_no,
        idempotency_key, amount_minor, status
      ) VALUES ($1, $2, $3, 'wechat', 'wx-async-refund-trade', $4, $5, 1, 'processing')`,
      [randomUUID(), paymentId, paymentRow.account_id, `fair-${index}`, `fair-${index}`]);
  }
  await ctx.pool.query(
    'UPDATE wallet_accounts SET available_minor = available_minor - 30, refund_pending_minor = refund_pending_minor + 30 WHERE account_id = $1',
    [paymentRow.account_id],
  );
  await ctx.pool.query('UPDATE payment_orders SET refundable_minor = refundable_minor - 30 WHERE id = $1', [paymentId]);
  const batch1 = await processRefundRequests(ctx.pool, { paymentConfig, limit: 25, pollIntervalMs: 60_000 });
  assert.equal(batch1.processing, 25);
  const batch2 = await processRefundRequests(ctx.pool, { paymentConfig, limit: 25, pollIntervalMs: 60_000 });
  assert.equal(batch2.processing, 5);
  const { rows: [fairness] } = await ctx.pool.query(
    "SELECT count(*)::int AS count, min(poll_attempts)::int AS min_attempts FROM refund_requests WHERE request_no LIKE 'fair-%'",
  );
  assert.equal(fairness.count, 30);
  assert.equal(fairness.min_attempts, 1);
});

test('支付宝丢响应重试在 fund_change=N 时验签查询后幂等入账', async (t) => {
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const refundRequests = [];
  const queryRequests = [];
  let queryCalls = 0;
  const gateway = createServer(async (request, response) => {
    const raw = await readRequestBody(request);
    const params = Object.fromEntries(new URLSearchParams(raw));
    const biz = JSON.parse(params.biz_content);
    if (params.method === 'alipay.trade.refund') {
      refundRequests.push({ raw, params, biz });
      if (refundRequests.length === 1) {
        request.socket.destroy();
        return;
      }
      return sendAlipayGatewayJson(response, 'alipay_trade_refund_response', {
        code: '10000', msg: 'Success', trade_no: biz.trade_no, out_trade_no: biz.out_trade_no,
        fund_change: 'N', refund_fee: '0.00',
      }, keys.privateKey);
    }
    if (params.method === 'alipay.trade.fastpay.refund.query') {
      queryCalls += 1;
      queryRequests.push({ raw, params, biz });
      return sendAlipayGatewayJson(response, 'alipay_trade_fastpay_refund_query_response', {
        code: '10000', msg: 'Success', trade_no: biz.trade_no, out_trade_no: biz.out_trade_no,
        out_request_no: biz.out_request_no, total_amount: '100.00',
        refund_amount: queryCalls === 2 ? '0.00' : '30.00',
        ...(queryCalls === 2 ? {} : { refund_status: 'REFUND_SUCCESS' }),
      }, keys.privateKey, queryCalls === 1);
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise((resolve) => gateway.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => gateway.close(resolve)));
  const ctx = await fixture(t, {
    paymentConfig: {
      alipay: {
        appId: 'aliapp1', privateKey: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }),
        alipayPublicKey: keys.publicKey.export({ type: 'spki', format: 'pem' }),
        notifyUrl: 'https://hub.example.test/api/webhooks/payments/alipay',
        returnUrl: 'https://hub.example.test/console/wallet',
        gatewayUrl: `http://127.0.0.1:${gateway.address().port}/gateway.do`,
      },
    },
  });
  const operator = await ctx.signIn('operator');
  const user = await ctx.signIn('alipay-query-user');
  const recharge = await ctx.req(user, 'POST', '/api/wallet/recharges', {
    provider: 'alipay', merchantId: 'ali-mch-01', amountMinor: 10000,
  });
  const paymentId = recharge.json().paymentOrder.id;
  await ctx.req(user, 'POST', `/api/wallet/payment-orders/${paymentId}/sandbox-settle`, {
    providerTradeNo: 'ali-query-trade',
  });
  const input = { amountMinor: 3000, idempotencyKey: 'alipay-query-retry-1' };
  const endpoint = `/api/admin/billing/payments/${paymentId}/refund`;

  const lost = await ctx.req(operator, 'POST', endpoint, input);
  assert.equal(lost.statusCode, 200, lost.body);
  assert.equal(lost.json().status, 'processing');
  assert.equal(lost.json().wallet.availableMinor, '7000');
  assert.equal(lost.json().wallet.refundPendingMinor, '3000');
  const paymentConfig = {
    alipay: {
      appId: 'aliapp1', privateKey: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }),
      alipayPublicKey: keys.publicKey.export({ type: 'spki', format: 'pem' }),
      gatewayUrl: `http://127.0.0.1:${gateway.address().port}/gateway.do`,
    },
  };
  const invalidQuery = await processRefundRequests(ctx.pool, { paymentConfig, pollIntervalMs: 0 });
  assert.equal(invalidQuery.errors, 1);
  assert.equal(queryCalls, 1);
  assert.equal((await ctx.req(user, 'GET', '/api/wallet')).json().wallet.refundPendingMinor, '3000');

  const recovered = await processRefundRequests(ctx.pool, { paymentConfig, pollIntervalMs: 0 });
  assert.equal(recovered.succeeded, 1);
  assert.equal((await ctx.req(user, 'GET', '/api/wallet')).json().wallet.availableMinor, '7000');
  assert.equal((await ctx.req(user, 'GET', '/api/wallet')).json().wallet.refundPendingMinor, '0');
  assert.equal((await ctx.req(user, 'GET', `/api/wallet/payment-orders/${paymentId}`)).json().paymentOrder.refundableMinor, '7000');
  assert.equal(refundRequests.length, 2);
  assert.equal(queryCalls, 3);
  assert.equal(queryRequests[1].biz.out_request_no, refundRequests[0].biz.out_request_no);
  assert.equal(queryRequests[1].biz.trade_no, 'ali-query-trade');
  const querySignString = Object.keys(queryRequests[1].params).filter((key) => key !== 'sign').sort()
    .map((key) => `${key}=${queryRequests[1].params[key]}`).join('&');
  const verifier = createVerify('RSA-SHA256');
  verifier.update(querySignString, 'utf8');
  verifier.end();
  assert.equal(verifier.verify(keys.publicKey, Buffer.from(queryRequests[1].params.sign, 'base64')), true);
  assert.equal(refundRequests.length, 2);
  assert.equal(queryCalls, 3);
  assert.equal(refundRequests[0].biz.out_request_no, refundRequests[1].biz.out_request_no);
  assert.equal((await ctx.pool.query("SELECT 1 FROM cash_ledger_entries WHERE entry_type = 'original_refund'")).rowCount, 1);
});

test('Stage 2b (2b-2): 扣款后未发分崩溃恢复(outbox幂等)、账本不可变触发器与资金/积分守恒核对', async (t) => {
  const ctx = await fixture(t, { region: 'cn', currency: 'CNY' });
  const operator = await ctx.signIn('operator');
  const user = await ctx.signIn('personal-2b2');
  const appId = (await ctx.req(operator, 'POST', '/api/admin/apps', {
    name: 'AppCrashTest', redirectUris: ['https://app.example.test/cb'],
  })).json().app.id;
  await seedMembershipProduct(ctx.req, operator, appId, {
    tierId: 'pro_yearly', displayName: '专业年付', billingCycle: 'yearly', priceMinor: 67200, baseCredits: 2000, bonusCredits: 500,
  });

  // Recharge via sandbox settle
  const payRes = await ctx.req(user, 'POST', '/api/wallet/recharges', { amountMinor: 67200 });
  const payId = payRes.json().paymentOrder.id;
  await ctx.req(user, 'POST', `/api/wallet/payment-orders/${payId}/sandbox-settle`, {
    providerTradeNo: 'sb-trade-2b2',
  });

  // Checkout commits wallet debit + confirmed order + pending outbox (simulating crash before worker runs)
  const coRes = await ctx.req(user, 'POST', '/api/billing/checkout', {
    appId, tierId: 'pro_yearly', quantity: 1,
  });
  assert.equal(coRes.statusCode, 201);
  assert.equal(coRes.json().order.status, 'confirmed');
  assert.equal((await ctx.req(user, 'GET', `/api/billing/credits?appId=${appId}`)).json().balance.availableUnits, '0');

  // Outbox worker runs twice -> grants once and is idempotent on replay
  const run1 = await ctx.req(operator, 'POST', '/api/internal/billing/outbox/process', {});
  assert.equal(run1.statusCode, 200);
  assert.equal(run1.json().processed, 1);
  const run2 = await ctx.req(operator, 'POST', '/api/internal/billing/outbox/process', {});
  assert.equal(run2.json().processed, 0);

  const credits = (await ctx.req(user, 'GET', `/api/billing/credits?appId=${appId}`)).json().balance;
  assert.equal(credits.grantedUnits, '2500000000'); // (2000 + 500) * 1_000_000
  assert.equal(credits.availableUnits, '2500000000');

  // Verify yearly subscription has period_end ~1 year ahead while cycle 0 batches expire ~1 month ahead
  const subs = (await ctx.req(user, 'GET', '/api/billing/subscriptions')).json().subscriptions;
  assert.equal(subs.length, 1);
  assert.equal(subs[0].billingCycle, 'yearly');
  const overview = (await ctx.req(user, 'GET', '/api/billing/overview')).json();
  assert.equal(overview.accountId, user.activeAccountId);
  const product = overview.products.find(p => p.id === appId);
  assert.equal(product.subscription.planName, '专业年付');
  assert.equal(new Date(product.subscription.periodEnd).getTime(), new Date(subs[0].periodEnd).getTime());
  assert.equal(product.availableUnits, credits.availableUnits);
  assert.equal(product.heldUnits, credits.heldUnits);
  assert.equal(product.settledUnits, credits.settledUnits);
  async function overviewProduct(session) {
    const response = await ctx.req(session, 'GET', '/api/billing/overview');
    assert.equal(response.statusCode, 200, response.body);
    return response.json().products.find(p => p.id === appId);
  }
  assert.equal(await overviewProduct(operator), undefined);

  // A retired product stays visible while the account still has available or held credits.
  await ctx.pool.query("UPDATE app_subscriptions SET status = 'expired' WHERE id = $1", [subs[0].id]);
  await ctx.pool.query('UPDATE apps SET enabled = false WHERE id = $1', [appId]);
  const retired = await overviewProduct(user);
  assert.equal(retired.enabled, false);
  assert.equal(retired.subscription.status, 'expired');
  assert.equal(retired.availableUnits, credits.availableUnits);
  const reserved = await ctx.req(user, 'POST', '/api/billing/credits/holds', {
    appId, requestId: 'overview-inflight', authorizedUnits: credits.availableUnits, pricingSnapshot: {},
  });
  assert.equal(reserved.statusCode, 201, reserved.body);
  const pending = await overviewProduct(user);
  assert.equal(pending.availableUnits, '0');
  assert.equal(pending.heldUnits, credits.availableUnits);
  const settled = await ctx.req(user, 'POST', `/api/billing/credits/holds/${reserved.json().hold.id}/settle`, {
    settledUnits: credits.availableUnits,
  });
  assert.equal(settled.statusCode, 200, settled.body);
  assert.equal(await overviewProduct(user), undefined);

  const { rows: batchRows } = await ctx.pool.query(
    'SELECT source_type, expires_at FROM credit_batches WHERE subscription_id = $1', [subs[0].id],
  );
  assert.equal(batchRows.length, 2);
  for (const row of batchRows) {
    assert.ok(new Date(row.expires_at).getTime() < new Date(subs[0].periodEnd).getTime());
  }

  // Immutable ledger triggers reject UPDATE/DELETE
  await assert.rejects(ctx.pool.query('UPDATE cash_ledger_entries SET delta_minor = 0'), /immutable/i);
  await assert.rejects(ctx.pool.query('DELETE FROM credit_ledger_entries'), /immutable/i);

  // Conservation reconciliation check passes with zero mismatches
  const recon = await ctx.req(operator, 'GET', '/api/admin/billing/reconciliation');
  assert.equal(recon.statusCode, 200);
  assert.equal(recon.json().ok, true);
  assert.deepEqual(recon.json().cashMismatches, []);
  assert.deepEqual(recon.json().batchMismatches, []);
});

test('Stage 2b (2b-3 & 2b-4): 企业2席并发5人防超配、跨应用撤权隔离、成员移除级联与在途按原周期结算、一次性邀请认领', async (t) => {
  const ctx = await fixture(t, { region: 'cn', currency: 'CNY' });
  const operator = await ctx.signIn('operator');
  const owner = await ctx.signIn('ent-owner');
  const u1 = await ctx.signIn('member-1');
  const u2 = await ctx.signIn('member-2');
  const u3 = await ctx.signIn('member-3');
  const u4 = await ctx.signIn('member-4');

  // Create two apps A and B + route pricing for catalog check
  const appA = (await ctx.req(operator, 'POST', '/api/admin/apps', {
    name: 'AppA', redirectUris: ['https://a.example.test/cb'],
  })).json().app.id;
  const appB = (await ctx.req(operator, 'POST', '/api/admin/apps', {
    name: 'AppB', redirectUris: ['https://b.example.test/cb'],
  })).json().app.id;

  await seedMembershipProduct(ctx.req, operator, appA, {
    accountKind: 'enterprise', tierId: 'ent_a', priceMinor: 14900, baseCredits: 3000, bonusCredits: 500,
  });
  await seedMembershipProduct(ctx.req, operator, appB, {
    accountKind: 'enterprise', tierId: 'ent_b', priceMinor: 14900, baseCredits: 3000, bonusCredits: 500,
  });
  ctx.gatewayRoutes.push({
    routeId: 'ali:text-embedding-v4', modelId: 'text-embedding-v4', operation: 'embeddings',
    unit: '1k_tokens', baseAmountDecimal: '0.0007', unihubMultiplier: '1.25',
    minBillableQty: '0.04', meterVersion: 'v1', routerRateVersion: 'r1',
  });
  for (const appId of [appA, appB]) {
    const pubPrice = await ctx.req(operator, 'POST', `/api/admin/apps/${appId}/route-pricing/publish`, {
      accountKind: 'enterprise',
      creditsPerCurrency: 100,
      routes: ctx.gatewayRoutes,
    });
    assert.equal(pubPrice.statusCode, 201, pubPrice.body);
  }

  // Owner creates enterprise account
  const entRes = await ctx.req(owner, 'POST', '/api/accounts/enterprises', { name: 'Acme Corp' });
  assert.equal(entRes.statusCode, 201, entRes.body);
  const entId = entRes.json().accountId;
  await ctx.req(owner, 'POST', '/api/session/account', { accountId: entId });

  // 2b-4: One-time invite links: preview exposes enterprise & inviter trust context, u1 claims valid invite, replay fails (409), wrong-region & expired fail
  const futureExpiry = new Date(Date.now() + 86_400_000).toISOString();
  const inv1 = await ctx.req(owner, 'POST', `/api/accounts/${entId}/invites`, {
    role: 'member', expiresAt: futureExpiry,
  });
  assert.equal(inv1.statusCode, 201);
  const invToken = inv1.json().token;

  const previewOk = await ctx.app.inject(`/api/invites/${invToken}`);
  assert.equal(previewOk.statusCode, 200, previewOk.body);
  const previewInvite = previewOk.json().invite;
  assert.equal(previewInvite.status, 'valid');
  assert.equal(previewInvite.enterpriseName, 'Acme Corp');
  assert.equal(previewInvite.inviter.role, 'owner');
  assert.ok(previewInvite.inviter.name.length > 0);
  assert.equal(previewInvite.role, 'member');
  assert.equal(previewInvite.accessTier, 'paid');

  const claimOk = await ctx.req(u1, 'POST', `/api/invites/${invToken}/claim`, {});
  assert.equal(claimOk.statusCode, 201);
  assert.equal(claimOk.json().claimed, true);
  assert.equal(claimOk.json().enterpriseName, 'Acme Corp');

  const previewClaimed = await ctx.app.inject(`/api/invites/${invToken}`);
  assert.equal(previewClaimed.statusCode, 409);
  assert.equal(previewClaimed.json().error, 'invite_already_claimed');
  assert.equal(previewClaimed.json().invite, undefined);

  const claimReplay = await ctx.req(u2, 'POST', `/api/invites/${invToken}/claim`, {});
  assert.equal(claimReplay.statusCode, 409);

  // Direct DB expired & wrong-region invite checks
  const invExp = (await ctx.req(owner, 'POST', `/api/accounts/${entId}/invites`, {
    role: 'member', expiresAt: futureExpiry,
  })).json().token;
  const invExpHash = createHash('sha256').update(invExp).digest();
  await ctx.pool.query(
    "UPDATE enterprise_invites SET expires_at = statement_timestamp() - interval '1 hour' WHERE token_hash = $1",
    [invExpHash],
  );
  assert.equal((await ctx.app.inject(`/api/invites/${invExp}`)).statusCode, 409);
  const claimExp = await ctx.req(u2, 'POST', `/api/invites/${invExp}/claim`, {});
  assert.equal(claimExp.statusCode, 409);

  const invCross = (await ctx.req(owner, 'POST', `/api/accounts/${entId}/invites`, {
    role: 'member', expiresAt: futureExpiry,
  })).json().token;
  const invCrossHash = createHash('sha256').update(invCross).digest();
  await ctx.pool.query('UPDATE enterprise_invites SET region = $1 WHERE token_hash = $2', ['us', invCrossHash]);
  assert.equal((await ctx.app.inject(`/api/invites/${invCross}`)).statusCode, 400);
  const claimCross = await ctx.req(u2, 'POST', `/api/invites/${invCross}/claim`, {});
  assert.equal(claimCross.statusCode, 400);

  // Add u2, u3, u4 via invites so we have 5 members including owner
  for (const member of [u2, u3, u4]) {
    const tkn = (await ctx.req(owner, 'POST', `/api/accounts/${entId}/invites`, {
      role: 'member', expiresAt: futureExpiry,
    })).json().token;
    assert.equal((await ctx.req(member, 'POST', `/api/invites/${tkn}/claim`, {})).statusCode, 201);
  }
  for (const member of [u1, u2, u3, u4]) {
    await ctx.req(member, 'POST', '/api/session/account', { accountId: entId });
  }

  // Recharge enterprise wallet and buy 2 seats for App A + 2 seats for App B
  const payEnt = await ctx.req(owner, 'POST', '/api/wallet/recharges', { amountMinor: 100000 });
  await ctx.req(owner, 'POST', `/api/wallet/payment-orders/${payEnt.json().paymentOrder.id}/sandbox-settle`, {
    providerTradeNo: 'ent-sb-01',
  });
  await ctx.req(owner, 'POST', '/api/billing/checkout', { appId: appA, tierId: 'ent_a', quantity: 2 });
  await ctx.req(owner, 'POST', '/api/billing/checkout', { appId: appB, tierId: 'ent_b', quantity: 2 });
  await ctx.req(operator, 'POST', '/api/internal/billing/outbox/process', {});

  const subs = (await ctx.req(owner, 'GET', '/api/billing/subscriptions')).json().subscriptions;
  const subA = subs.find((s) => s.appId === appA);
  const subB = subs.find((s) => s.appId === appB);
  const enterpriseOverview = (await ctx.req(owner, 'GET', '/api/billing/overview')).json();
  assert.equal(enterpriseOverview.accountId, entId);
  for (const sub of [subA, subB]) {
    const product = enterpriseOverview.products.find(p => p.id === sub.appId);
    assert.equal(product.subscription.status, 'active');
    assert.equal(product.subscription.seatCount, 2);
    assert.equal(product.subscription.planName, sub.tierId);
    const { balance } = (await ctx.req(owner, 'GET', `/api/billing/credits?appId=${sub.appId}`)).json();
    assert.equal(product.availableUnits, balance.availableUnits);
  }

  // 2b-3: 5 concurrent seat assignment requests on 2-seat App A -> exactly 2 succeed, 3 hit 409 seat_limit_reached
  const candidates = [owner, u1, u2, u3, u4];
  const results = await Promise.all(candidates.map((candidate) => ctx.req(
    owner, 'POST', `/api/accounts/${entId}/apps/${appA}/seats`, {
      subscriptionId: subA.id, userId: candidate.user.id,
    },
  )));
  const successes = results.filter((r) => r.statusCode === 201);
  const conflicts = results.filter((r) => r.statusCode === 409 && r.json().error === 'seat_limit_reached');
  assert.equal(successes.length, 2);
  assert.equal(conflicts.length, 3);

  // Determine first seated user on App A, also grant u1 seat on App A (revoke one if u1 wasn't winner) and u1 seat on App B
  const seatsA = (await ctx.req(owner, 'GET', `/api/accounts/${entId}/apps/${appA}/seats`)).json().seats;
  if (!seatsA.some((s) => s.userId === u1.user.id)) {
    await ctx.req(owner, 'DELETE', `/api/accounts/${entId}/apps/${appA}/seats/${seatsA[0].userId}?subscriptionId=${subA.id}`, {});
    const grantU1 = await ctx.req(owner, 'POST', `/api/accounts/${entId}/apps/${appA}/seats`, {
      subscriptionId: subA.id, userId: u1.user.id,
    });
    assert.equal(grantU1.statusCode, 201);
  }
  await ctx.req(owner, 'POST', `/api/accounts/${entId}/apps/${appB}/seats`, {
    subscriptionId: subB.id, userId: u1.user.id,
  });

  // Set member cycle limit for u1 on App A (2 credits = 2,000,000 units), start an in-flight hold (1 credit)
  await ctx.req(owner, 'PUT', `/api/accounts/${entId}/apps/${appA}/members/${u1.user.id}/limit`, {
    cycleLimitUnits: '2000000',
  });
  const holdRes = await ctx.req(u1, 'POST', '/api/billing/credits/holds', {
    appId: appA, requestId: 'u1-inflight-before-revoke', authorizedUnits: '1000000', pricingSnapshot: { model: 'm1' },
  });
  assert.equal(holdRes.statusCode, 201);
  const holdId = holdRes.json().hold.id;

  // Revoke u1's App A seat -> App A catalog blocked immediately, App B catalog still works!
  const revokeA = await ctx.req(owner, 'DELETE', `/api/accounts/${entId}/apps/${appA}/seats/${u1.user.id}?subscriptionId=${subA.id}`, {});
  assert.equal(revokeA.statusCode, 204);
  const catA = (await ctx.req(u1, 'GET', `/api/catalog/models?appId=${appA}`)).json();
  const catB = (await ctx.req(u1, 'GET', `/api/catalog/models?appId=${appB}`)).json();
  assert.equal(catA.hasAppSeat, false);
  assert.equal(catA.models.length, 0);
  assert.equal(catB.hasAppSeat, true);
  assert.equal(catB.models.length, 1);

  // New hold on App A for u1 is rejected (app_seat_required)
  const newHoldA = await ctx.req(u1, 'POST', '/api/billing/credits/holds', {
    appId: appA, requestId: 'u1-new-after-revoke', authorizedUnits: '500000', pricingSnapshot: { model: 'm1' },
  });
  assert.equal(newHoldA.statusCode, 403);

  // Removing u1 from enterprise cascades removal of App B seat too, yet original App A in-flight hold settles cleanly
  const removeMember = await ctx.req(owner, 'DELETE', `/api/accounts/${entId}/members/${u1.user.id}`, {});
  assert.equal(removeMember.statusCode, 204);
  const seatsBAfterRemove = (await ctx.req(owner, 'GET', `/api/accounts/${entId}/apps/${appB}/seats`)).json().seats;
  assert.equal(seatsBAfterRemove.length, 0);

  const settleOldHold = await ctx.req(operator, 'POST', `/api/billing/credits/holds/${holdId}/settle`, {
    settledUnits: '600000',
  });
  assert.equal(settleOldHold.statusCode, 200);
  assert.equal(settleOldHold.json().hold.settledUnits, '600000');

  const { rows: [usageRow] } = await ctx.pool.query(
    'SELECT held_units, settled_units FROM enterprise_member_cycle_usage WHERE account_id = $1 AND app_id = $2 AND user_id = $3',
    [entId, appA, u1.user.id],
  );
  assert.equal(usageRow.held_units, '0');
  assert.equal(usageRow.settled_units, '600000');
});

test('积分包按生效订阅的成交 rank 校验，旧版本、充值返回及历史缺失门槛均无法放宽资格', async t => {
  const { pool, req, signIn } = await fixture(t);
  const operator = await signIn('operator');
  const createApp = async name => (await req(operator, 'POST', '/api/admin/apps', {
    name, redirectUris: ['https://test.example/callback'],
  })).json().app.id;
  const appId = await createApp('Rank fixture');
  const otherId = await createApp('Independent scope');
  const drafts = '/api/admin/apps/' + appId + '/product-drafts';
  const pack = {
    accountKind: 'personal', productType: 'credit_pack', tierId: 'credits', tierRank: 3,
    rule: { priceMinor: 11, packCredits: 1, validDays: 10, packEligibility: 'any_user' },
    display: { name: '测试积分包', description: '', benefits: [] },
  };
  const add = await req(operator, 'POST', drafts, pack);
  assert.equal(add.statusCode, 201);
  const url = drafts + '/' + add.json().card.id;
  const publish = async () => {
    const res = await req(operator, 'POST', url + '/publish', {});
    assert.equal(res.statusCode, 201, res.body);
    return res.json().version;
  };
  const openVersion = await publish();
  const update = rule => req(operator, 'PUT', url, { ...pack, rule: { ...pack.rule, ...rule } });
  const checkout = (user, args = {}) => req(user, 'POST', '/api/billing/checkout', { appId, tierId: 'credits', quantity: 1, ...args });
  const settle = async (user, amountMinor) => {
    const pay = await req(user, 'POST', '/api/wallet/recharges', { amountMinor });
    const paid = await req(user, 'POST', '/api/wallet/payment-orders/' + pay.json().paymentOrder.id + '/sandbox-settle', { providerTradeNo: randomUUID() });
    assert.equal(paid.statusCode, 200, paid.body);
  };
  const outsider = await signIn('no-membership');
  const pending = await checkout(outsider, { versionId: openVersion.id });
  assert.equal(pending.statusCode, 402, pending.body);
  await settle(outsider, 1000);
  assert.equal((await checkout(outsider)).statusCode, 201);
  const threshold = { packEligibility: 'min_tier_pro', minTierRank: 37, priceMinor: 13 };
  assert.equal((await update(threshold)).statusCode, 200);
  const restricted = await publish();

  async function balances(user) {
    const { rows: [state] } = await pool.query(`
      SELECT available_minor, (SELECT count(*) FROM commerce_orders) AS orders,
        (SELECT count(*) FROM payment_orders) AS payments, (SELECT count(*) FROM billing_outbox) AS outbox,
        (SELECT count(*) FROM cash_ledger_entries) AS cash, (SELECT count(*) FROM credit_batches) AS batches
      FROM wallet_accounts WHERE account_id = $1`, [user.activeAccountId]);
    return state;
  }
  async function denied(user, expected, args = {}, status = 403) {
    const before = await balances(user);
    const res = await checkout(user, args);
    assert.equal(res.statusCode, status, res.body);
    assert.equal(res.json().error, expected);
    assert.deepEqual(await balances(user), before);
  }
  await denied(outsider, 'membership_required', pending.json().pendingCheckout);
  await denied(outsider, 'membership_required', { minTierRank: 0, packEligibility: 'any_user' });

  // Choose unrelated codes deliberately; only the subscription rank has meaning.
  async function subscribe(userName, tierId, tierRank, targetApp = appId) {
    const user = await signIn(userName);
    await settle(user, 1000);
    await seedMembershipProduct(req, operator, targetApp, { tierId, tierRank, priceMinor: 17 });
    const res = await checkout(user, { appId: targetApp, tierId });
    assert.equal(res.statusCode, 201, res.body);
    const grant = await req(operator, 'POST', '/api/internal/billing/outbox/process', {});
    assert.equal(grant.statusCode, 200);
    return user;
  }
  const low = await subscribe('rank-low', 'PRO_999', 36);
  const equal = await subscribe('rank-equal', 'bravo', 37);
  const high = await subscribe('rank-high', 'alpha', 81);
  const elsewhere = await subscribe('other-member', 'bravo', 9000, otherId);
  await denied(elsewhere, 'membership_required');
  await denied(low, 'membership_tier_too_low');
  await denied(low, 'membership_tier_too_low', { versionId: openVersion.id });
  const pinned = await checkout(equal, { versionId: openVersion.id });
  assert.equal(pinned.statusCode, 201, pinned.body);
  assert.equal(pinned.json().order.paidMinor, '11');
  const granted = await checkout(high, { versionId: restricted.id, orderType: 'credit_pack' });
  assert.equal(granted.statusCode, 201, granted.body);
  assert.equal(granted.json().order.snapshot.card.rule.minTierRank, 37);

  // Even if the draft rank changes, previously purchased subscriptions keep their rank.
  await pool.query('UPDATE product_card_drafts SET tier_rank = 999 WHERE app_id = $1 AND tier_id = $2', [appId, 'PRO_999']);
  const { rows: [reranked] } = await pool.query('SELECT id FROM product_card_drafts WHERE app_id = $1 AND tier_id = $2', [appId, 'PRO_999']);
  assert.equal((await req(operator, 'POST', drafts + '/' + reranked.id + '/publish', {})).statusCode, 201);
  await denied(low, 'membership_tier_too_low');
  await pool.query("UPDATE app_subscriptions SET period_start = now() - interval '2 months', period_end = now() - interval '1 day' WHERE account_id = $1", [equal.activeAccountId]);
  await denied(equal, 'membership_required');
  assert.equal((await update({ packEligibility: 'active_member' })).statusCode, 200);
  await publish();
  await denied(equal, 'membership_required');
  assert.equal((await checkout(low)).statusCode, 201);
  await denied(low, 'membership_tier_too_low', { versionId: restricted.id });

  // Reproduce a pre-field draft and immutable snapshot without migrating history.
  await pool.query("UPDATE product_card_drafts SET rule_json = rule_json || '{\"packEligibility\":\"min_tier_pro\"}'::jsonb WHERE id = $1", [add.json().card.id]);
  const { rows: [legacy] } = await pool.query(`
    INSERT INTO commerce_versions (id, version_code, app_id, account_kind, region, currency, effective_at, cards_snapshot, published_by)
    SELECT gen_random_uuid(), 'legacy_rank', app_id, account_kind, region, currency, statement_timestamp(),
      jsonb_set(cards_snapshot, '{0,rule}', (cards_snapshot->0->'rule') - 'minTierRank'), published_by
    FROM commerce_versions WHERE id = $1 RETURNING id`, [restricted.id]);
  await denied(high, 'invalid_pack_eligibility', {}, 409);
  assert.equal((await update({ packEligibility: 'min_tier_pro' })).statusCode, 400);
  const invalidPub = await req(operator, 'POST', url + '/publish', {});
  assert.equal(invalidPub.statusCode, 409);
  assert.equal(invalidPub.json().error, 'invalid_pack_eligibility');
  assert.equal((await req(operator, 'POST', url + '/unpublish', {})).statusCode, 201);
  await denied(high, 'product_not_found', { versionId: restricted.id }, 404);
  assert.equal((await update(threshold)).statusCode, 200);
  await publish();
  assert.equal((await checkout(high)).statusCode, 201);
  await denied(high, 'invalid_pack_eligibility', { versionId: legacy.id }, 409);
  const historical = (await req(operator, 'GET', '/api/commerce/versions/' + legacy.id)).json().version;
  assert.equal(historical.cardsSnapshot[0].rule.packEligibility, 'min_tier_pro');
  assert.ok(!Object.hasOwn(historical.cardsSnapshot[0].rule, 'minTierRank'));
});

test('同一用户个人与企业订阅独立判断，rank 0 仍要求当前付款账户有有效会员', async t => {
  const { req, signIn } = await fixture(t);
  const operator = await signIn('operator'), owner = await signIn('owner');
  const appId = (await req(operator, 'POST', '/api/admin/apps', {
    name: 'Two scopes', redirectUris: ['https://test.example/callback'],
  })).json().app.id;
  for (const accountKind of ['personal', 'enterprise']) {
    await seedMembershipProduct(req, operator, appId, { accountKind, tierId: 'same-code', tierRank: 0, priceMinor: 0 });
    const base = '/api/admin/apps/' + appId + '/product-drafts';
    const add = await req(operator, 'POST', base, {
      accountKind, productType: 'credit_pack', tierId: 'pack', tierRank: 500,
      rule: { priceMinor: 0, packCredits: 2, validDays: 10, packEligibility: 'min_tier_pro', minTierRank: 0 },
      display: { name: 'Rank zero', benefits: [] },
    });
    assert.equal(add.statusCode, 201, add.body);
    assert.equal((await req(operator, 'POST', base + '/' + add.json().card.id + '/publish', {})).statusCode, 201);
  }
  const buy = (tierId, quantity = 1) => req(owner, 'POST', '/api/billing/checkout', { appId, tierId, quantity });
  const grant = () => req(operator, 'POST', '/api/internal/billing/outbox/process', {});
  assert.equal((await buy('same-code')).statusCode, 201);
  await grant();
  assert.equal((await buy('pack')).statusCode, 201);
  const enterprise = await req(owner, 'POST', '/api/accounts/enterprises', { name: 'Rank check' });
  const enterpriseId = enterprise.json().accountId;
  assert.equal((await req(owner, 'POST', '/api/session/account', { accountId: enterpriseId })).statusCode, 200);
  const denied = await buy('pack');
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.json().error, 'membership_required');
  assert.equal((await buy('same-code', 2)).statusCode, 201);
  await grant();
  const allowed = await buy('pack', 2);
  assert.equal(allowed.statusCode, 201, allowed.body);
  assert.equal(allowed.json().order.accountId, enterpriseId);
  assert.equal(allowed.json().order.snapshot.card.rule.minTierRank, 0);
});
