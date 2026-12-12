import { createHmac, randomUUID } from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';

function rfc3986Encode(str) {
  return encodeURIComponent(String(str)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

function encodeMimeHeaderUtf8(text) {
  const clean = String(text ?? '').replace(/[\r\n]+/g, ' ').trim();
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

function wrapBase64Lines(buf) {
  const b64 = Buffer.from(buf, 'utf8').toString('base64');
  return b64.replace(/(.{76})/g, '$1\r\n');
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function parseAlertRecipients(raw) {
  if (typeof raw !== 'string') return [];
  const seen = new Set();
  const list = [];
  for (const item of raw.split(/[,;\s]+/)) {
    const email = item.trim();
    if (!email) continue;
    if (email.length <= 320 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) {
      const lower = email.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        list.push(email);
      }
    }
  }
  return list;
}

export function categoryDisplayBadge(category, subtype) {
  if (category === 'llm') return 'LLM 供应商';
  if (subtype === 'mcp_server') return 'MCP 供应商';
  return 'API 供应商';
}

export function buildSupplierAlertEmailContent({
  level,
  supplier,
  reason,
  adminOrigin = '',
}) {
  const catLabel = categoryDisplayBadge(supplier.category, supplier.subtype);
  const levelLabelMap = {
    critical: 'P0 紧急',
    warning: 'P1 预警',
    sync_error: '巡检异常',
    recovered: '已恢复',
  };
  const levelLabel = levelLabelMap[level] || '通知';
  const subject = `[UniHub ${levelLabel}][${catLabel}] ${supplier.name} · ${reason.slice(0, 56)}`;
  const dashboardUrl = adminOrigin ? `${String(adminOrigin).replace(/\/+$/, '')}/admin/suppliers` : '/admin/suppliers';

  const balanceStr = supplier.latestBalance == null
    ? '未读取'
    : `${supplier.latestBalance} ${supplier.unit}`;
  const runwayStr = supplier.estimatedRunwayDays == null
    ? '—'
    : `约 ${supplier.estimatedRunwayDays} 天`;
  const exclusiveList = Array.isArray(supplier.collectorConfig?.exclusiveRoutes)
    ? supplier.collectorConfig.exclusiveRoutes
    : [];

  const text = [
    `归一（UniHub）上游供货商额度监控告警`,
    `========================================`,
    `告警级别：${levelLabel}`,
    `供应商分类：${catLabel} (${supplier.category} / ${supplier.subtype})`,
    `供货商名称：${supplier.name}`,
    `触发原因：${reason}`,
    `当前可用余量：${balanceStr}`,
    `近 24h 消耗：${supplier.burn24h ?? 0} ${supplier.unit}`,
    `预计可用时长：${runwayStr}`,
    ...(exclusiveList.length ? [`受影响独占服务：${exclusiveList.join('、')}`] : []),
    ...(supplier.subjectNote ? [`开户主体备注：${supplier.subjectNote}`] : []),
    ...(supplier.rechargeUrl ? [`官方充值入口：${supplier.rechargeUrl}`] : []),
    `UniHub 管理后台：${dashboardUrl}`,
  ].join('\n');

  const accentColor = level === 'critical' ? '#b42318' : level === 'recovered' ? '#15703a' : '#b54708';
  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<body style="font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', sans-serif; color: #142b35; background: #f3f8fa; padding: 20px;">
  <div style="max-width: 620px; margin: 0 auto; background: #ffffff; border: 1px solid #dee8ec; border-radius: 12px; overflow: hidden;">
    <div style="padding: 16px 20px; border-bottom: 1px solid #dee8ec; border-left: 5px solid ${accentColor};">
      <div style="font-size: 12px; color: #516872; font-weight: 600;">归一（UniHub）供货商额度与充值监控 · ${escapeHtml(catLabel)}</div>
      <h2 style="margin: 6px 0 0; font-size: 18px; color: ${accentColor};">[${escapeHtml(levelLabel)}] ${escapeHtml(supplier.name)}</h2>
    </div>
    <div style="padding: 18px 20px; font-size: 14px; line-height: 1.6;">
      <p style="margin: 0 0 14px;"><strong>触发原因：</strong>${escapeHtml(reason)}</p>
      <table style="width: 100%; border-collapse: collapse; font-size: 13px; background: #f8fbfc; border: 1px solid #dee8ec;">
        <tr><td style="padding: 8px 12px; color: #516872;">供应商类别</td><td style="padding: 8px 12px; font-weight: 600;">${escapeHtml(catLabel)}</td></tr>
        <tr><td style="padding: 8px 12px; color: #516872;">当前可用余量</td><td style="padding: 8px 12px; font-weight: 700;">${escapeHtml(balanceStr)}</td></tr>
        <tr><td style="padding: 8px 12px; color: #516872;">近 24h 消耗速率</td><td style="padding: 8px 12px;">${escapeHtml(String(supplier.burn24h ?? 0))} ${escapeHtml(supplier.unit)}</td></tr>
        <tr><td style="padding: 8px 12px; color: #516872;">预计可用时长</td><td style="padding: 8px 12px; font-weight: 700; color: ${accentColor};">${escapeHtml(runwayStr)}</td></tr>
        ${exclusiveList.length ? `<tr><td style="padding: 8px 12px; color: #516872;">承载独占能力</td><td style="padding: 8px 12px;">${escapeHtml(exclusiveList.join('、'))}</td></tr>` : ''}
        ${supplier.subjectNote ? `<tr><td style="padding: 8px 12px; color: #516872;">账号主体提示</td><td style="padding: 8px 12px;">${escapeHtml(supplier.subjectNote)}</td></tr>` : ''}
      </table>
      <div style="margin-top: 18px;">
        ${supplier.rechargeUrl ? `<a href="${escapeHtml(supplier.rechargeUrl)}" style="display: inline-block; padding: 9px 16px; background: #086e78; color: #ffffff; text-decoration: none; border-radius: 7px; font-weight: 600; margin-right: 10px;">前往官方充值页 ↗</a>` : ''}
        <a href="${escapeHtml(dashboardUrl)}" style="display: inline-block; padding: 9px 16px; border: 1px solid #bfced2; color: #142b35; text-decoration: none; border-radius: 7px; font-weight: 600;">打开 UniHub 登记充值</a>
      </div>
    </div>
  </div>
</body>
</html>`;

  return { subject, text, html };
}

/**
 * Pure Node.js SMTP over TLS / STARTTLS client (supports port 465 implicit TLS and port 587 STARTTLS).
 */
async function sendViaSmtp({
  host,
  port = 465,
  secure = Number(port) === 465,
  username,
  password,
  fromAddress,
  fromName,
  recipients,
  subject,
  text,
  html,
}) {
  if (!host || !fromAddress) {
    throw new Error('smtp_not_configured');
  }

  return new Promise((resolve, reject) => {
    let socket = null;
    let buffer = '';
    let settled = false;
    let pendingResolver = null;

    const timer = setTimeout(() => {
      fail(new Error('smtp_timeout'));
    }, 15_000);

    function finish(result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket?.end(); } catch {}
      resolve(result);
    }

    function fail(err) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket?.destroy(); } catch {}
      reject(err);
    }

    function attachReader(stream) {
      buffer = '';
      let replyLines = [];
      stream.setEncoding('utf8');
      stream.on('error', fail);
      stream.on('close', () => {
        if (!settled && pendingResolver) fail(new Error('smtp_connection_closed'));
      });
      stream.on('data', (chunk) => {
        buffer += chunk;
        const lines = buffer.split('\r\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (/^\d{3}-/.test(line)) {
            replyLines.push(line);
          } else if (/^\d{3}(?: |$)/.test(line)) {
            replyLines.push(line);
            const fullReply = replyLines.join('\n');
            replyLines = [];
            if (pendingResolver) {
              const cb = pendingResolver;
              pendingResolver = null;
              cb(fullReply);
            }
          }
        }
      });
    }

    function waitReply() {
      return new Promise((res) => { pendingResolver = res; });
    }

    async function sendCmd(stream, cmd, expectedPrefix = '2') {
      stream.write(`${cmd}\r\n`);
      const reply = await waitReply();
      if (!Array.isArray(expectedPrefix) ? !reply.startsWith(expectedPrefix) : !expectedPrefix.some((p) => reply.startsWith(p))) {
        throw new Error(`smtp_error_${reply.slice(0, 3)}: ${reply}`);
      }
      return reply;
    }

    async function runSession() {
      socket = secure
        ? tls.connect({ host, port: Number(port), servername: host })
        : net.createConnection({ host, port: Number(port) });
      attachReader(socket);

      const greeting = await waitReply();
      if (!greeting.startsWith('220')) throw new Error(`smtp_bad_greeting: ${greeting}`);

      const ehloReply = await sendCmd(socket, 'EHLO unihub.local', '250');

      const isLoopback = ['127.0.0.1', 'localhost', '::1'].includes(String(host).toLowerCase());
      if (!secure && /STARTTLS/i.test(ehloReply)) {
        await sendCmd(socket, 'STARTTLS', '220');
        socket.removeAllListeners('data');
        socket = tls.connect({ socket, servername: host });
        attachReader(socket);
        await sendCmd(socket, 'EHLO unihub.local', '250');
      } else if (!secure && username && password && !isLoopback) {
        throw new Error('smtp_starttls_required_for_auth');
      }

      if (username && password) {
        await sendCmd(socket, 'AUTH LOGIN', '334');
        await sendCmd(socket, Buffer.from(String(username), 'utf8').toString('base64'), '334');
        await sendCmd(socket, Buffer.from(String(password), 'utf8').toString('base64'), '235');
      }

      await sendCmd(socket, `MAIL FROM:<${fromAddress}>`, '250');
      for (const rcpt of recipients) {
        await sendCmd(socket, `RCPT TO:<${rcpt}>`, ['250', '251']);
      }
      await sendCmd(socket, 'DATA', '354');

      const boundary = `unihub_${randomUUID().replace(/-/g, '')}`;
      const fromHeader = fromName
        ? `${encodeMimeHeaderUtf8(fromName)} <${fromAddress}>`
        : fromAddress;
      const mimeMessage = [
        `From: ${fromHeader}`,
        `To: ${recipients.join(', ')}`,
        `Subject: ${encodeMimeHeaderUtf8(subject)}`,
        `Date: ${new Date().toUTCString()}`,
        `Message-ID: <${randomUUID()}@unihub.local>`,
        'MIME-Version: 1.0',
        `Content-Type: multipart/alternative; boundary="${boundary}"`,
        '',
        `--${boundary}`,
        'Content-Type: text/plain; charset="UTF-8"',
        'Content-Transfer-Encoding: base64',
        '',
        wrapBase64Lines(text),
        `--${boundary}`,
        'Content-Type: text/html; charset="UTF-8"',
        'Content-Transfer-Encoding: base64',
        '',
        wrapBase64Lines(html),
        `--${boundary}--`,
        '',
      ].join('\r\n');

      const dotStuffed = mimeMessage.replace(/^\./gm, '..');
      const dataReply = await sendCmd(socket, `${dotStuffed}\r\n.`, '250');
      try { socket.write('QUIT\r\n'); } catch {}
      finish({ delivered: true, driver: 'smtp', response: dataReply });
    }

    runSession().catch(fail);
  });
}

/**
 * Aliyun DirectMail Official HTTPS OpenAPI (dm.aliyuncs.com SingleSendMail 2015-11-23)
 */
async function sendViaAliyunDirectMail({
  accessKeyId,
  accessKeySecret,
  endpoint = 'https://dm.aliyuncs.com',
  fromAddress,
  fromName,
  recipients,
  subject,
  html,
  text,
  fetchImpl = fetch,
}) {
  if (!accessKeyId || !accessKeySecret || !fromAddress) {
    throw new Error('aliyun_directmail_not_configured');
  }
  const params = {
    Action: 'SingleSendMail',
    AccountName: fromAddress,
    AddressType: '1',
    ReplyToAddress: 'false',
    ToAddress: recipients.join(','),
    Subject: subject,
    HtmlBody: html,
    TextBody: text,
    ...(fromName ? { FromAlias: fromName } : {}),
    Format: 'JSON',
    Version: '2015-11-23',
    AccessKeyId: accessKeyId,
    SignatureMethod: 'HMAC-SHA1',
    Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    SignatureVersion: '1.0',
    SignatureNonce: randomUUID(),
  };
  const canonicalized = Object.keys(params)
    .sort()
    .map((k) => `${rfc3986Encode(k)}=${rfc3986Encode(params[k])}`)
    .join('&');
  const stringToSign = `POST&${rfc3986Encode('/')}&${rfc3986Encode(canonicalized)}`;
  const signature = createHmac('sha1', `${accessKeySecret}&`).update(stringToSign, 'utf8').digest('base64');
  const body = `${canonicalized}&Signature=${rfc3986Encode(signature)}`;

  const resp = await fetchImpl(`${endpoint.replace(/\/+$/, '')}/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(15_000),
  });
  const json = await resp.json().catch(() => null);
  if (!resp.ok || json?.Code) {
    throw new Error(`aliyun_directmail_${json?.Code || resp.status}: ${json?.Message || 'send failed'}`);
  }
  return { delivered: true, driver: 'aliyun_directmail', envId: json?.EnvId ?? null };
}

/**
 * Resend HTTPS Email API (https://api.resend.com/emails)
 */
async function sendViaResendApi({
  apiKey,
  endpoint = 'https://api.resend.com/emails',
  fromAddress,
  fromName,
  recipients,
  subject,
  html,
  text,
  fetchImpl = fetch,
}) {
  if (!apiKey || !fromAddress) {
    throw new Error('resend_not_configured');
  }
  const from = fromName ? `${fromName} <${fromAddress}>` : fromAddress;
  const resp = await fetchImpl(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ from, to: recipients, subject, html, text }),
    signal: AbortSignal.timeout(15_000),
  });
  const json = await resp.json().catch(() => null);
  if (!resp.ok) {
    throw new Error(`resend_HTTP_${resp.status}: ${json?.message || 'send failed'}`);
  }
  return { delivered: true, driver: 'resend_api', id: json?.id ?? null };
}

export async function dispatchSupplierAlertEmail({
  alertSettings,
  decryptedSecret,
  envMailConfig = {},
  recipients,
  subject,
  text,
  html,
  sendMailTransport = null,
  fetchImpl = fetch,
}) {
  if (!recipients || recipients.length === 0) {
    return { status: 'skipped_no_recipients', detail: '未配置有效的告警收件邮箱' };
  }

  if (typeof sendMailTransport === 'function') {
    const res = await sendMailTransport({ recipients, subject, text, html, alertSettings });
    return { status: 'sent', detail: res?.detail || `已投递至 ${recipients.join(', ')}` };
  }

  const driver = alertSettings?.driver || envMailConfig.driver || 'smtp';
  const fromAddress = alertSettings?.senderAddress || envMailConfig.fromAddress || '';
  const fromName = alertSettings?.senderName || envMailConfig.fromName || 'UniHub 供货商额度监控';
  const cfg = alertSettings?.driverConfig || {};

  if (driver === 'aliyun_directmail') {
    const ak = decryptedSecret?.accessKeyId || cfg.accessKeyId || envMailConfig.directMailAccessKeyId;
    const sk = decryptedSecret?.accessKeySecret || envMailConfig.directMailAccessKeySecret;
    if (!ak || !sk || !fromAddress) {
      return { status: 'skipped_unconfigured', detail: `待配置阿里云邮件推送发信凭据（目标收件人 ${recipients.join(', ')}）` };
    }
    await sendViaAliyunDirectMail({
      accessKeyId: ak,
      accessKeySecret: sk,
      endpoint: cfg.endpoint || envMailConfig.directMailEndpoint || 'https://dm.aliyuncs.com',
      fromAddress,
      fromName,
      recipients,
      subject,
      html,
      text,
      fetchImpl,
    });
    return { status: 'sent', detail: `已通过阿里云邮件推送送达 ${recipients.join(', ')}` };
  }

  if (driver === 'resend_api') {
    const apiKey = decryptedSecret?.apiKey || envMailConfig.resendApiKey;
    if (!apiKey || !fromAddress) {
      return { status: 'skipped_unconfigured', detail: `待配置 Resend API Key 与发件邮箱（目标收件人 ${recipients.join(', ')}）` };
    }
    await sendViaResendApi({
      apiKey,
      fromAddress,
      fromName,
      recipients,
      subject,
      html,
      text,
      fetchImpl,
    });
    return { status: 'sent', detail: `已通过 Resend API 送达 ${recipients.join(', ')}` };
  }

  const host = cfg.host || envMailConfig.smtpHost || '';
  const port = Number(cfg.port || envMailConfig.smtpPort || 465);
  const secure = cfg.secure !== undefined ? Boolean(cfg.secure) : port === 465;
  const username = cfg.username || envMailConfig.smtpUsername || '';
  const password = decryptedSecret?.password || envMailConfig.smtpPassword || '';

  if (!host || !fromAddress) {
    return { status: 'skipped_unconfigured', detail: `待在「邮件预警设置」填写发信 SMTP 服务（已预设收件人 ${recipients.join(', ')}）` };
  }

  await sendViaSmtp({
    host,
    port,
    secure,
    username,
    password,
    fromAddress,
    fromName,
    recipients,
    subject,
    text,
    html,
  });
  return { status: 'sent', detail: `已通过 SMTP 送达 ${recipients.join(', ')}` };
}
