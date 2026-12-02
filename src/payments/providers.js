import { createHash, createSign, randomBytes } from 'node:crypto';
import { BillingError } from '../billing/errors.js';
import { verifyAlipayApiResponse, verifyWechatV3 } from './verifiers.js';

function signRsaSha256(privateKeyPem, message) {
  const signer = createSign('RSA-SHA256');
  signer.update(message, 'utf8');
  signer.end();
  return signer.sign(privateKeyPem, 'base64');
}

export function formatMinorToDecimal(amountMinor) {
  const raw = typeof amountMinor === 'bigint' ? amountMinor : BigInt(amountMinor);
  const whole = raw / 100n;
  const frac = (raw % 100n).toString().padStart(2, '0');
  return `${whole}.${frac}`;
}

function formatChinaTime(date) {
  const cst = new Date(date.getTime() + 8 * 3600_000);
  const p = (n) => String(n).padStart(2, '0');
  return `${cst.getUTCFullYear()}-${p(cst.getUTCMonth() + 1)}-${p(cst.getUTCDate())} `
    + `${p(cst.getUTCHours())}:${p(cst.getUTCMinutes())}:${p(cst.getUTCSeconds())}`;
}

export async function createWechatNativeCheckout({
  config,
  orderId,
  amountMinor,
  description = 'UniHub Wallet Recharge',
  expiresAt = new Date(Date.now() + 15 * 60_000),
}) {
  const baseUrl = String(config.apiBaseUrl ?? 'https://api.mch.weixin.qq.com').replace(/\/+$/, '');
  const path = '/v3/pay/transactions/native';
  const payload = {
    appid: config.appId,
    mchid: config.merchantId,
    description,
    out_trade_no: orderId.replaceAll('-', ''),
    time_expire: expiresAt.toISOString().replace(/\.\d{3}Z$/, '+00:00'),
    notify_url: config.notifyUrl,
    amount: { total: Number(amountMinor), currency: 'CNY' },
  };
  const body = JSON.stringify(payload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(16).toString('hex');
  const signature = signRsaSha256(
    config.privateKey,
    `POST\n${path}\n${timestamp}\n${nonce}\n${body}\n`,
  );

  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `WECHATPAY2-SHA256-RSA2048 mchid="${config.merchantId}",nonce_str="${nonce}",timestamp="${timestamp}",serial_no="${config.certificateSerial}",signature="${signature}"`,
    },
    body,
  });

  const rawBody = await response.text();
  if (!response.ok) {
    throw new Error(`WeChat Native checkout failed (${response.status}): ${rawBody.slice(0, 200)}`);
  }

  if (config.platformPublicKeys) {
    const headers = Object.fromEntries(response.headers.entries());
    const verified = verifyWechatV3({
      headers,
      rawBody,
      platformPublicKeys: config.platformPublicKeys,
    });
    if (!verified.valid) {
      throw new Error(`WeChat response signature invalid: ${verified.reason}`);
    }
  }

  const json = JSON.parse(rawBody);
  if (typeof json.code_url !== 'string' || !/^weixin:\/\/wxpay\/bizpayurl\?pr=[^\s#]+$/.test(json.code_url)) {
    throw new Error('WeChat Native response missing payment QR');
  }
  return { kind: 'qrcode', provider: 'wechat', codeUrl: json.code_url, expiresAt: expiresAt.toISOString() };
}

async function createAlipayScanCheckout({ config, orderId, amountMinor, description, expiresAt = new Date(Date.now() + 15 * 60_000) }) {
  const gateway = new URL(config.gatewayUrl ?? 'https://openapi.alipay.com/gateway.do');
  gateway.searchParams.set('charset', 'utf-8');
  const params = {
    app_id: config.appId,
    method: 'alipay.trade.precreate',
    format: 'JSON',
    charset: 'utf-8',
    sign_type: 'RSA2',
    timestamp: formatChinaTime(new Date()),
    version: '1.0',
    notify_url: config.notifyUrl,
    biz_content: JSON.stringify({
      out_trade_no: orderId, seller_id: config.sellerId, subject: description,
      total_amount: formatMinorToDecimal(amountMinor), time_expire: formatChinaTime(expiresAt),
    }),
  };
  const canonical = Object.keys(params).sort().map(key => `${key}=${params[key]}`).join('&');
  params.sign = signRsaSha256(config.privateKey, canonical);
  const response = await fetch(gateway, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
    headers: { 'content-type': 'application/x-www-form-urlencoded;charset=utf-8' },
    body: new URLSearchParams(params),
  });
  if (!response.ok) throw new Error('Alipay precreate request failed');
  const rawBody = await response.text();
  const json = JSON.parse(rawBody);
  const responseKey = 'alipay_trade_precreate_response';
  const verified = verifyAlipayApiResponse({
    rawBody, responseKey, signature: json.sign, alipayPublicKey: config.alipayPublicKey,
  });
  const result = json[responseKey];
  if (!verified.valid || result?.code !== '10000' || result.out_trade_no !== orderId) {
    throw new Error('Alipay precreate response invalid');
  }
  const qr = new URL(result.qr_code);
  if (qr.origin !== 'https://qr.alipay.com' || qr.username || qr.password || qr.pathname === '/') {
    throw new Error('Alipay precreate QR invalid');
  }
  return { kind: 'qrcode', provider: 'alipay', codeUrl: qr.href, expiresAt: expiresAt.toISOString() };
}

export function createAlipayPageCheckout({
  config,
  orderId,
  amountMinor,
  description = 'UniHub Wallet Recharge',
  expiresAt = new Date(Date.now() + 15 * 60_000),
  returnUrl = null,
}) {
  const gatewayUrl = config.gatewayUrl ?? 'https://openapi.alipay.com/gateway.do';
  const bizContent = JSON.stringify({
    out_trade_no: orderId,
    total_amount: formatMinorToDecimal(amountMinor),
    subject: description,
    product_code: 'FAST_INSTANT_TRADE_PAY',
    time_expire: formatChinaTime(expiresAt),
  });
  const params = {
    app_id: config.appId,
    method: 'alipay.trade.page.pay',
    format: 'JSON',
    charset: 'utf-8',
    sign_type: 'RSA2',
    timestamp: formatChinaTime(new Date()),
    version: '1.0',
    notify_url: config.notifyUrl,
    return_url: returnUrl || config.returnUrl,
    biz_content: bizContent,
  };
  const signString = Object.keys(params)
    .filter((k) => params[k] !== '' && params[k] !== null && params[k] !== undefined)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&');
  params.sign = signRsaSha256(config.privateKey, signString);
  const qs = new URLSearchParams(params).toString();
  return { kind: 'redirect', provider: 'alipay', redirectUrl: `${gatewayUrl}?${qs}`, expiresAt: expiresAt.toISOString() };
}

export async function createStripeCheckoutSession({
  config,
  orderId,
  amountMinor,
  currency = 'USD',
  description = 'UniHub Wallet Recharge',
  returnUrl = null,
}) {
  const baseUrl = String(config.apiBaseUrl ?? 'https://api.stripe.com').replace(/\/+$/, '');
  const successUrl = returnUrl || config.successUrl;
  const cancelUrl = config.cancelUrl || successUrl;
  const form = new URLSearchParams({
    mode: 'payment',
    'line_items[0][price_data][currency]': currency.toLowerCase(),
    'line_items[0][price_data][product_data][name]': description,
    'line_items[0][price_data][unit_amount]': String(amountMinor),
    'line_items[0][quantity]': '1',
    'metadata[paymentOrderId]': orderId,
    success_url: successUrl,
    cancel_url: cancelUrl,
  });

  const response = await fetch(`${baseUrl}/v1/checkout/sessions`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${config.secretKey}`,
      'idempotency-key': `unihub:${orderId}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: form.toString(),
  });
  const rawBody = await response.text();
  if (!response.ok) {
    throw new Error(`Stripe Checkout creation failed (${response.status}): ${rawBody.slice(0, 200)}`);
  }
  const json = JSON.parse(rawBody);
  if (!json.url) throw new Error('Stripe Checkout response missing url');
  return {
    kind: 'redirect',
    provider: 'stripe',
    redirectUrl: json.url,
    providerSessionId: json.id,
  };
}

function providerUnconfigured() {
  throw new BillingError('payment_provider_unconfigured', 503);
}

function decimalMinor(value) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
}

async function createWechatRefund({
  config, providerTradeNo, amountMinor, totalMinor, currency, requestNo,
}) {
  if (!config?.merchantId || !config?.certificateSerial || !config?.privateKey || !config?.platformPublicKeys) {
    providerUnconfigured();
  }
  if (!providerTradeNo || currency !== 'CNY') throw new Error('Invalid WeChat refund source');
  const baseUrl = String(config.apiBaseUrl ?? 'https://api.mch.weixin.qq.com').replace(/\/+$/, '');
  const path = '/v3/refund/domestic/refunds';
  const payload = {
    transaction_id: providerTradeNo,
    out_refund_no: requestNo,
    amount: { refund: Number(amountMinor), total: Number(totalMinor), currency: 'CNY' },
  };
  const body = JSON.stringify(payload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(16).toString('hex');
  const signature = signRsaSha256(config.privateKey, `POST\n${path}\n${timestamp}\n${nonce}\n${body}\n`);
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `WECHATPAY2-SHA256-RSA2048 mchid="${config.merchantId}",nonce_str="${nonce}",timestamp="${timestamp}",serial_no="${config.certificateSerial}",signature="${signature}"`,
    },
    body,
  });
  const rawBody = await response.text();
  if (!response.ok) {
    if (response.status === 400) {
      const verifiedError = verifyWechatV3({
        headers: Object.fromEntries(response.headers.entries()), rawBody,
        platformPublicKeys: config.platformPublicKeys,
      });
      const code = verifiedError.valid ? JSON.parse(rawBody).code : null;
      if (['INVALID_REQUEST', 'PARAM_ERROR', 'INVALID_TRANSACTIONID', 'INVALID_OUT_TRADE_NO'].includes(code)) {
        return { status: 'failed', requestNo };
      }
    }
    throw new Error(`WeChat refund failed (${response.status})`);
  }
  const verified = verifyWechatV3({
    headers: Object.fromEntries(response.headers.entries()), rawBody,
    platformPublicKeys: config.platformPublicKeys,
  });
  if (!verified.valid) throw new Error(`WeChat refund response signature invalid: ${verified.reason}`);
  const json = JSON.parse(rawBody);
  if (!['SUCCESS', 'PROCESSING', 'ABNORMAL', 'CLOSED'].includes(json.status) || !json.refund_id || json.out_refund_no !== requestNo
    || json.transaction_id !== providerTradeNo || json.amount?.refund !== Number(amountMinor)
    || json.amount?.total !== Number(totalMinor) || json.amount?.currency !== 'CNY') {
    throw new Error('WeChat refund response mismatch');
  }
  return {
    status: json.status === 'SUCCESS' ? 'succeeded' : json.status === 'PROCESSING' ? 'processing'
      : json.status === 'ABNORMAL' ? 'abnormal' : 'failed',
    providerRefundId: json.refund_id,
    requestNo,
  };
}

async function queryWechatRefund({ config, providerTradeNo, amountMinor, totalMinor, currency, requestNo }) {
  if (!config?.merchantId || !config?.certificateSerial || !config?.privateKey || !config?.platformPublicKeys) {
    providerUnconfigured();
  }
  const baseUrl = String(config.apiBaseUrl ?? 'https://api.mch.weixin.qq.com').replace(/\/+$/, '');
  const path = `/v3/refund/domestic/refunds/${requestNo}`;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(16).toString('hex');
  const signature = signRsaSha256(config.privateKey, `GET\n${path}\n${timestamp}\n${nonce}\n\n`);
  const response = await fetch(`${baseUrl}${path}`, {
    headers: {
      accept: 'application/json',
      authorization: `WECHATPAY2-SHA256-RSA2048 mchid="${config.merchantId}",nonce_str="${nonce}",timestamp="${timestamp}",serial_no="${config.certificateSerial}",signature="${signature}"`,
    },
  });
  const rawBody = await response.text();
  if (response.status === 404) {
    const verifiedError = verifyWechatV3({
      headers: Object.fromEntries(response.headers.entries()), rawBody,
      platformPublicKeys: config.platformPublicKeys,
    });
    if (!verifiedError.valid) throw new Error('WeChat refund query error signature invalid');
    if (JSON.parse(rawBody).code === 'RESOURCE_NOT_EXISTS') return { status: 'not_found', requestNo };
  }
  if (!response.ok) throw new Error(`WeChat refund query failed (${response.status})`);
  const verified = verifyWechatV3({
    headers: Object.fromEntries(response.headers.entries()), rawBody,
    platformPublicKeys: config.platformPublicKeys,
  });
  if (!verified.valid) throw new Error('WeChat refund query signature invalid');
  const json = JSON.parse(rawBody);
  if (!['SUCCESS', 'PROCESSING', 'CLOSED', 'ABNORMAL'].includes(json.status)
    || json.out_refund_no !== requestNo || json.transaction_id !== providerTradeNo
    || json.amount?.refund !== Number(amountMinor) || json.amount?.total !== Number(totalMinor)
    || json.amount?.currency !== currency) {
    throw new Error('WeChat refund query response mismatch');
  }
  return {
    status: json.status === 'SUCCESS' ? 'succeeded' : json.status === 'PROCESSING' ? 'processing'
      : json.status === 'ABNORMAL' ? 'abnormal' : 'failed',
    providerRefundId: json.refund_id,
    requestNo,
  };
}

async function createAlipayRefund({
  config, paymentOrderId, providerTradeNo, amountMinor, totalMinor, refundedBeforeMinor, currency, requestNo,
}) {
  if (!config?.appId || !config?.privateKey || !config?.alipayPublicKey) providerUnconfigured();
  if (!providerTradeNo || currency !== 'CNY') throw new Error('Invalid Alipay refund source');
  const gatewayUrl = config.gatewayUrl ?? 'https://openapi.alipay.com/gateway.do';
  const params = {
    app_id: config.appId,
    method: 'alipay.trade.refund',
    format: 'JSON',
    charset: 'utf-8',
    sign_type: 'RSA2',
    timestamp: formatChinaTime(new Date()),
    version: '1.0',
    biz_content: JSON.stringify({
      out_trade_no: paymentOrderId,
      trade_no: providerTradeNo,
      refund_amount: formatMinorToDecimal(amountMinor),
      out_request_no: requestNo,
    }),
  };
  const signString = Object.keys(params).sort().map((key) => `${key}=${params[key]}`).join('&');
  params.sign = signRsaSha256(config.privateKey, signString);
  const response = await fetch(gatewayUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
  });
  const rawBody = await response.text();
  if (!response.ok) throw new Error(`Alipay refund failed (${response.status})`);
  const json = JSON.parse(rawBody);
  const result = json.alipay_trade_refund_response;
  const verified = verifyAlipayApiResponse({
    rawBody,
    responseKey: 'alipay_trade_refund_response',
    signature: json.sign,
    alipayPublicKey: config.alipayPublicKey,
  });
  if (result?.code !== '10000') {
    if (verified.valid && result?.sub_code && !['ACQ.SYSTEM_ERROR', 'ACQ.SYSTEM_BUSY'].includes(result.sub_code)) {
      return { status: 'failed', requestNo };
    }
    throw new Error('Alipay refund was not successful');
  }
  if (!verified.valid || result.trade_no !== providerTradeNo || result.out_trade_no !== paymentOrderId) {
    throw new Error('Alipay refund response mismatch');
  }
  if (result.fund_change === 'Y') {
    if (decimalMinor(result.refund_fee) !== refundedBeforeMinor + amountMinor) {
      throw new Error('Alipay refund amount mismatch');
    }
    return { status: 'succeeded', providerRefundId: `${providerTradeNo}:${requestNo}`, requestNo };
  }
  if (result.fund_change !== 'N' && result.fund_change !== undefined) {
    throw new Error('Alipay refund response mismatch');
  }
  const queryParams = {
    app_id: config.appId, method: 'alipay.trade.fastpay.refund.query', format: 'JSON', charset: 'utf-8',
    sign_type: 'RSA2', timestamp: formatChinaTime(new Date()), version: '1.0',
    biz_content: JSON.stringify({ out_trade_no: paymentOrderId, trade_no: providerTradeNo, out_request_no: requestNo }),
  };
  const querySignString = Object.keys(queryParams).sort().map((key) => `${key}=${queryParams[key]}`).join('&');
  queryParams.sign = signRsaSha256(config.privateKey, querySignString);
  const queryResponse = await fetch(gatewayUrl, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(queryParams).toString(),
  });
  const queryRaw = await queryResponse.text();
  if (!queryResponse.ok) throw new Error(`Alipay refund query failed (${queryResponse.status})`);
  const queryJson = JSON.parse(queryRaw);
  const query = queryJson.alipay_trade_fastpay_refund_query_response;
  const queryVerified = verifyAlipayApiResponse({
    rawBody: queryRaw, responseKey: 'alipay_trade_fastpay_refund_query_response',
    signature: queryJson.sign, alipayPublicKey: config.alipayPublicKey,
  });
  if (!queryVerified.valid || query?.code !== '10000' || query?.refund_status !== 'REFUND_SUCCESS'
    || query?.out_request_no !== requestNo || query?.trade_no !== providerTradeNo
    || query?.out_trade_no !== paymentOrderId || decimalMinor(query?.refund_amount) !== amountMinor
    || decimalMinor(query?.total_amount) !== totalMinor) {
    throw new Error('Alipay refund query response mismatch');
  }
  return { status: 'succeeded', providerRefundId: `${providerTradeNo}:${requestNo}`, requestNo };
}

async function queryAlipayRefund({ config, paymentOrderId, providerTradeNo, amountMinor, totalMinor, requestNo }) {
  if (!config?.appId || !config?.privateKey || !config?.alipayPublicKey) providerUnconfigured();
  const gatewayUrl = config.gatewayUrl ?? 'https://openapi.alipay.com/gateway.do';
  const params = {
    app_id: config.appId, method: 'alipay.trade.fastpay.refund.query', format: 'JSON', charset: 'utf-8',
    sign_type: 'RSA2', timestamp: formatChinaTime(new Date()), version: '1.0',
    biz_content: JSON.stringify({ out_trade_no: paymentOrderId, trade_no: providerTradeNo, out_request_no: requestNo }),
  };
  const signString = Object.keys(params).sort().map((key) => `${key}=${params[key]}`).join('&');
  params.sign = signRsaSha256(config.privateKey, signString);
  const response = await fetch(gatewayUrl, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(),
  });
  const rawBody = await response.text();
  if (!response.ok) throw new Error('Alipay refund query failed');
  const json = JSON.parse(rawBody);
  const query = json.alipay_trade_fastpay_refund_query_response;
  const verified = verifyAlipayApiResponse({
    rawBody, responseKey: 'alipay_trade_fastpay_refund_query_response',
    signature: json.sign, alipayPublicKey: config.alipayPublicKey,
  });
  if (!verified.valid || query?.code !== '10000' || query?.out_request_no !== requestNo
    || query?.trade_no !== providerTradeNo || query?.out_trade_no !== paymentOrderId
    || decimalMinor(query?.total_amount) !== totalMinor) {
    throw new Error('Alipay refund query response mismatch');
  }
  if (!query.refund_status && decimalMinor(query.refund_amount) === 0n) {
    return { status: 'not_found', requestNo };
  }
  if (decimalMinor(query?.refund_amount) !== amountMinor) throw new Error('Alipay refund query amount mismatch');
  return {
    status: query.refund_status === 'REFUND_SUCCESS' ? 'succeeded' : query.refund_status === 'REFUND_FAIL' ? 'failed' : 'processing',
    providerRefundId: `${providerTradeNo}:${requestNo}`,
    requestNo,
  };
}

async function createStripeRefund({
  config, paymentOrderId, providerTradeNo, amountMinor, currency, requestNo,
}) {
  if (!config?.secretKey) providerUnconfigured();
  const targetField = providerTradeNo?.startsWith('pi_') ? 'payment_intent'
    : providerTradeNo?.startsWith('ch_') ? 'charge' : null;
  if (!targetField || currency !== 'USD') throw new Error('Invalid Stripe refund source');
  const baseUrl = String(config.apiBaseUrl ?? 'https://api.stripe.com').replace(/\/+$/, '');
  const form = new URLSearchParams({
    [targetField]: providerTradeNo,
    amount: String(amountMinor),
    'metadata[paymentOrderId]': paymentOrderId,
    'metadata[refundRequestNo]': requestNo,
  });
  const response = await fetch(`${baseUrl}/v1/refunds`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${config.secretKey}`,
      'content-type': 'application/x-www-form-urlencoded',
      'idempotency-key': requestNo,
    },
    body: form.toString(),
  });
  const rawBody = await response.text();
  if (!response.ok) {
    if (response.status === 400 && JSON.parse(rawBody).error?.type === 'invalid_request_error') {
      return { status: 'failed', requestNo };
    }
    throw new Error(`Stripe refund failed (${response.status})`);
  }
  const json = JSON.parse(rawBody);
  if (!json.id || json.object !== 'refund' || !['succeeded', 'pending', 'requires_action', 'failed', 'canceled'].includes(json.status)
    || json[targetField] !== providerTradeNo || json.amount !== Number(amountMinor)
    || json.currency !== currency.toLowerCase()) {
    throw new Error('Stripe refund response mismatch');
  }
  return {
    status: json.status === 'succeeded' ? 'succeeded' : ['pending', 'requires_action'].includes(json.status) ? 'processing' : 'failed',
    providerRefundId: json.id,
    requestNo,
  };
}

async function queryStripeRefund(input) {
  const { config, providerTradeNo, amountMinor, currency, requestNo } = input;
  if (!config?.secretKey) providerUnconfigured();
  const baseUrl = String(config.apiBaseUrl ?? 'https://api.stripe.com').replace(/\/+$/, '');
  if (!input.providerRefundId) {
    const source = providerTradeNo.startsWith('pi_') ? 'payment_intent' : 'charge';
    const matches = [];
    let startingAfter = null;
    for (let page = 0; page < 100; page += 1) {
      const query = new URLSearchParams({ [source]: providerTradeNo, limit: '100' });
      if (startingAfter) query.set('starting_after', startingAfter);
      const listed = await fetch(`${baseUrl}/v1/refunds?${query}`, {
        headers: { authorization: `Bearer ${config.secretKey}`, accept: 'application/json' },
      });
      const listRaw = await listed.text();
      if (!listed.ok) throw new Error('Stripe refund list failed');
      const list = JSON.parse(listRaw);
      if (list.object !== 'list' || !Array.isArray(list.data)) throw new Error('Stripe refund list mismatch');
      for (const refund of list.data) {
        if (refund.metadata?.refundRequestNo !== requestNo || refund[source] !== providerTradeNo) continue;
        if (refund.amount !== Number(amountMinor) || refund.currency !== currency.toLowerCase()) {
          throw new Error('Stripe refund recovery amount or currency mismatch');
        }
        matches.push(refund);
      }
      if (matches.length > 1) throw new Error('Stripe refund could not be uniquely recovered');
      if (!list.has_more) {
        if (matches.length === 0) return { status: 'not_found', requestNo };
        const refund = matches[0];
        if (!['succeeded', 'pending', 'requires_action', 'failed', 'canceled'].includes(refund.status)) {
          throw new Error('Stripe refund recovery status mismatch');
        }
        return {
          status: refund.status === 'succeeded' ? 'succeeded' : ['pending', 'requires_action'].includes(refund.status) ? 'processing' : 'failed',
          providerRefundId: refund.id, requestNo,
        };
      }
      startingAfter = list.data.at(-1)?.id;
      if (!startingAfter) throw new Error('Stripe refund pagination is missing the next cursor');
    }
    throw new Error('Stripe refund pagination limit exceeded');
  }
  const providerRefundId = input.providerRefundId;
  const response = await fetch(`${baseUrl}/v1/refunds/${providerRefundId}`, {
    headers: { authorization: `Bearer ${config.secretKey}`, accept: 'application/json' },
  });
  const rawBody = await response.text();
  if (!response.ok) throw new Error(`Stripe refund query failed (${response.status})`);
  const json = JSON.parse(rawBody);
  if (json.id !== providerRefundId || json.object !== 'refund'
    || !['succeeded', 'pending', 'requires_action', 'failed', 'canceled'].includes(json.status)
    || json.amount !== Number(amountMinor) || json.currency !== currency.toLowerCase()
    || (providerTradeNo.startsWith('pi_') ? json.payment_intent : json.charge) !== providerTradeNo) {
    throw new Error('Stripe refund query response mismatch');
  }
  return {
    status: json.status === 'succeeded' ? 'succeeded' : ['pending', 'requires_action'].includes(json.status) ? 'processing' : 'failed',
    providerRefundId,
    requestNo: input.requestNo,
  };
}

export function refundRequestNo(paymentOrderId, idempotencyKey) {
  return createHash('sha256')
    .update(`${paymentOrderId}:${idempotencyKey}`, 'utf8')
    .digest('hex');
}

export async function refundProviderPayment(provider, paymentConfig, params) {
  const requestNo = refundRequestNo(params.paymentOrderId, params.idempotencyKey);
  try {
    const input = { ...params, config: paymentConfig?.[provider], requestNo };
    if (provider === 'wechat') return await createWechatRefund(input);
    if (provider === 'alipay') return await createAlipayRefund(input);
    if (provider === 'stripe') return await createStripeRefund(input);
    throw new BillingError('unsupported_payment_provider', 400);
  } catch (error) {
    if (error instanceof BillingError) throw error;
    throw new BillingError('payment_provider_refund_failed', 502);
  }
}

export async function queryProviderRefund(provider, paymentConfig, params) {
  try {
    const input = { ...params, config: paymentConfig?.[provider] };
    if (provider === 'wechat') return await queryWechatRefund(input);
    if (provider === 'alipay') return await queryAlipayRefund(input);
    if (provider === 'stripe') return await queryStripeRefund(input);
    throw new BillingError('unsupported_payment_provider', 400);
  } catch (error) {
    if (error instanceof BillingError) throw error;
    throw new BillingError('payment_provider_refund_query_failed', 502);
  }
}

export function refundProviderConfigured(provider, paymentConfig) {
  const config = paymentConfig?.[provider];
  if (provider === 'wechat') {
    return Boolean(config?.merchantId && config?.certificateSerial && config?.privateKey && config?.platformPublicKeys);
  }
  if (provider === 'alipay') return Boolean(config?.appId && config?.privateKey && config?.alipayPublicKey);
  if (provider === 'stripe') return Boolean(config?.secretKey);
  return false;
}

export function configuredMerchant(provider, paymentConfig) {
  if (provider === 'wechat') return paymentConfig?.wechat?.merchantId;
  if (provider === 'alipay') return paymentConfig?.alipay?.sellerId;
}

export function providerCheckoutConfigured(provider, paymentConfig, params) {
  const cfg = paymentConfig?.[provider];
  if (!cfg) return false;
  if (provider === 'wechat') {
    return Boolean(cfg.appId && cfg.merchantId && cfg.certificateSerial && cfg.privateKey && cfg.notifyUrl);
  }
  if (provider === 'alipay') {
    return Boolean(cfg.appId && cfg.privateKey && cfg.notifyUrl && (cfg.sellerId ? cfg.alipayPublicKey : (params.returnUrl || cfg.returnUrl)));
  }
  if (provider === 'stripe') return Boolean(cfg.secretKey && (params.returnUrl || cfg.successUrl));
  return false;
}

export async function createProviderCheckoutSession(provider, paymentConfig, params) {
  if (!providerCheckoutConfigured(provider, paymentConfig, params)) return null;
  const config = paymentConfig[provider];
  if (provider === 'wechat') return createWechatNativeCheckout({ config, ...params });
  if (provider === 'alipay' && config.sellerId) return createAlipayScanCheckout({ config, ...params });
  if (provider === 'alipay') return createAlipayPageCheckout({ config, ...params });
  return createStripeCheckoutSession({ config, ...params });
}
