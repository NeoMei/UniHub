import React from 'react';
import {
  ArrowLeftRight,
  Building2,
  Cpu,
  Gift,
  KeyRound,
  Laptop,
  ShieldAlert,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import { GatewayEndpoint } from '../components/GatewayEndpoint.jsx';

const SECTIONS = [
  { id: 'overview', label: '1. 接入模式与凭据边界' },
  { id: 'setup', label: '2. 应用登记与双区准备' },
  { id: 'web-login', label: '3. Web 应用统一登录' },
  { id: 'handoff', label: '4. 门户业务交接 Handoff' },
  { id: 'device-app', label: '5. 原生桌面 / 设备接入' },
  { id: 'model-gateway', label: '6. 统一 AI 模型网关 /v1/*' },
  { id: 'enterprise', label: '7. 企业席位与权限模型' },
  { id: 'affiliate', label: '8. 全生态分销归因接入' },
  { id: 'errors', label: '9. 常见错误码速查' },
];

const MODEL_CAPABILITIES = [
  {
    model: 'deepseek-flash / deepseek-v4-pro / kimi-k3.1-pro / qwen3.8-max',
    endpoint: 'POST /v1/chat/completions、/v1/completions、/v1/responses',
    capability: '对话与文本补全（支持流式 SSE）',
    metering: '按输入、缓存命中与输出 tokens（或原生实扣额度）两层锁版结算',
  },
  {
    model: 'text-embedding-v4',
    endpoint: 'POST /v1/embeddings',
    capability: '文本向量化',
    metering: '按官方输入 1K tokens 计量',
  },
  {
    model: 'gte-rerank-v2',
    endpoint: 'POST /v1/rerank',
    capability: '语义重排序',
    metering: '按官方输入计费用量（1K tokens）计量，不计排序条数',
  },
  {
    model: 'doubao-seedream-5-5-261028',
    endpoint: 'POST /v1/images/generations',
    capability: '图像生成',
    metering: '按实际成功生成张数结算；n 限制 1–8，不支持无上限连续生图',
  },
  {
    model: 'qwen3-vl-embedding',
    endpoint: 'POST /v1/multimodal/embeddings',
    capability: '多模态向量化',
    metering: '区分文本与视觉 tokens；仅接受本地 PNG/JPEG/GIF data URL（单图 64–2048 px）',
  },
  {
    model: 'qwen3-tts-flash',
    endpoint: 'POST /v1/audio/speech、/v1/native/bailian/audio/speech',
    capability: '语音合成 (TTS)',
    metering: '兼容 OpenAI 参数与百炼原生参数，按实耗计量结算',
  },
  {
    model: 'qwen3-asr-flash',
    endpoint: 'POST /v1/audio/transcriptions',
    capability: '语音识别 (ASR)',
    metering: 'multipart/form-data 上传 WAV/MP3/OGG/FLAC（≤ 25 MiB，≤ 3600 秒）',
  },
  {
    model: 'PaddleOCR-VL-1.8',
    endpoint: 'POST /v1/ocr/parse、POST /v1/ocr、GET /v1/ocr/{taskId}',
    capability: '文档解析 (OCR)',
    metering: '支持 JSON Base64（≤ 4 MiB，pages ≤ 100）与 Multipart 上传（≤ 32 MiB）；按成功解析页数结算',
  },
  {
    model: 'wan3.0-video / doubao-seedance-2-5-*',
    endpoint: 'POST /v1/videos、GET /v1/videos/{id}、GET /v1/videos/{id}/content',
    capability: '异步视频生成',
    metering: 'POST 返回 HTTP 202（seconds 4–30，480p/720p/1080p），同 Key 轮询并下载成品',
  },
];

const ERROR_CODES = [
  { group: 'Web 登录 / Handoff', status: '400 / 401', code: 'invalid_app_login', desc: '应用参数无效、Basic 密钥错误、授权码过期（>2 分钟）或已被使用。' },
  { group: 'Web 登录 / Handoff', status: '400', code: 'invalid_app_handoff', desc: 'action 不在 checkout / recharge / issue_key 内或 redirect_uri 未逐字匹配白名单。' },
  { group: '原生设备认证', status: '401', code: 'invalid_credentials', desc: '账号、密码或 MFA 验证码错误。' },
  { group: '原生设备认证', status: '422', code: 'invalid_password', desc: '密码不满足策略（查看 password_issues[]；若含 codeVerified: true 可直接重填密码）。' },
  { group: '原生设备认证', status: '422', code: 'invalid_verification_code / verification_code_expired', desc: '邮箱或短信验证码错误或已过期。' },
  { group: '分销归因（注册）', status: '422', code: 'invalid_referral_code', desc: '新用户注册填写的 8 位分销码格式无效、不存在或合伙人已停用（提示核对或清空后再注册）。' },
  { group: '原生设备认证', status: '409', code: 'registration_conflict / idempotency_conflict', desc: '账号已被注册，或同一 idempotencyKey 提交了不一致的注册资料/密码。' },
  { group: '原生设备认证', status: '409', code: 'interaction_required', desc: 'authorizationId / verificationId 已过期、已消费或交互状态失效，请重新发起。' },
  { group: '原生 / 设备码流', status: '429', code: 'rate_limited / slow_down', desc: '触发频率限制或验证码 60 秒重发冷却，请遵守 Retry-After / retry_after。' },
  { group: '设备令牌与资料', status: '401', code: 'invalid_token', desc: '设备 Bearer 无效、已超 8 小时、门户已退出或应用授权已被撤销。' },
  { group: '设备令牌与资料', status: '403', code: 'profile_sharing_required', desc: '该设备授权时未允许资料共享（shareProfile），无法修改统一昵称或头像。' },
  { group: '商店与支付', status: '402', code: 'insufficient_funds', desc: '钱包现金余额不足，请引导跳转充值页或调用 /api/device/topups 扫码充值。' },
  { group: '商店与支付', status: '409', code: 'offer_changed', desc: '商品版本已更新，重新拉取 /api/device/store 后再报价与下单。' },
  { group: '模型网关调用', status: '402', code: 'insufficient_credits', desc: '积分池不足以覆盖请求授权上限（系统直接拒绝，绝不私自截断 max_tokens）。' },
  { group: '模型网关调用', status: '403', code: 'app_seat_required', desc: '企业账户成员尚未获配该应用的有效订阅席位，或席位已被管理员收回。' },
  { group: '模型网关调用', status: '403', code: 'free_member_token_not_allowed', desc: '企业免费成员（accessTier: free）禁止签发、轮换或使用企业模型 API Key。' },
  { group: '模型网关调用', status: '409', code: 'member_cycle_limit', desc: '企业成员已触达当期订阅周期内设定的个人消费上限。' },
];

function CodeBlock({ children }) {
  return (
    <pre className="overflow-x-auto rounded-xl bg-[#142B35] p-4 font-mono text-xs leading-relaxed text-[#F3F8FA]">
      <code>{children}</code>
    </pre>
  );
}

function InlineCode({ children }) {
  return (
    <code className="rounded bg-[#F3F8FA] px-1.5 py-0.5 font-mono text-xs text-[#087F8C]">
      {children}
    </code>
  );
}

export function DocsPage() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
      <div className="mb-8 rounded-3xl border border-[#DEE8EC] bg-white p-6 shadow-xs sm:p-8">
        <div className="space-y-3">
          <span className="inline-flex items-center gap-2 rounded-full bg-[#35C4A3]/15 px-3 py-1 text-xs font-semibold text-[#087F8C]">
            <Wrench className="h-3.5 w-3.5" />
            归一（UniHub）开发者文档
          </span>
          <h1 className="text-2xl font-bold tracking-tight text-[#142B35] sm:text-3xl">
            应用接入、设备客户端与统一 AI 模型网关文档
          </h1>
          <p className="max-w-3xl text-sm leading-relaxed text-[#142B35]/75">
            覆盖 Web 应用统一登录交接、门户 Handoff（购买 / 充值 / 领 Key）、原生桌面与设备客户端认证及内置商店 API，以及基于统一 API Key（<InlineCode>uh_live_...</InlineCode>）的全云端模型网关调用规范。
          </p>
        </div>
        <div className="mt-6 grid gap-4 sm:grid-cols-3">
          <a
            href="#web-login"
            className="rounded-2xl border border-[#DEE8EC] bg-[#F3F8FA] p-4 transition hover:border-[#087F8C]"
          >
            <ArrowLeftRight className="mb-2 h-5 w-5 text-[#087F8C]" />
            <div className="text-sm font-bold text-[#142B35]">Web 应用登录与 Handoff</div>
            <p className="mt-1 text-xs leading-relaxed text-[#142B35]/70">
              浏览器重定向登录、Basic Auth 兑换 userId，以及跳入归一（UniHub）门户完成结账、充值与发 Key。
            </p>
          </a>
          <a
            href="#device-app"
            className="rounded-2xl border border-[#DEE8EC] bg-[#F3F8FA] p-4 transition hover:border-[#087F8C]"
          >
            <Laptop className="mb-2 h-5 w-5 text-[#087F8C]" />
            <div className="text-sm font-bold text-[#142B35]">原生桌面 / 设备客户端</div>
            <p className="mt-1 text-xs leading-relaxed text-[#142B35]/70">
              无需 clientSecret：支持原生密码/短信/邮箱验证码登录、MFA、内置商店、扫码充值、共享资料与 Key 管理。
            </p>
          </a>
          <a
            href="#model-gateway"
            className="rounded-2xl border border-[#DEE8EC] bg-[#F3F8FA] p-4 transition hover:border-[#087F8C]"
          >
            <Cpu className="mb-2 h-5 w-5 text-[#087F8C]" />
            <div className="text-sm font-bold text-[#142B35]">统一 AI 模型网关 /v1/*</div>
            <p className="mt-1 text-xs leading-relaxed text-[#142B35]/70">
              一套 Key 调用对话、向量、重排、生图、多模态、TTS/ASR、OCR 与异步视频，双层锁版预扣结算。
            </p>
          </a>
        </div>
      </div>

      <div className="grid gap-8 lg:grid-cols-[220px_minmax(0,1fr)]">
        <aside className="lg:sticky lg:top-20 lg:self-start">
          <nav
            aria-label="文档目录"
            className="rounded-2xl border border-[#DEE8EC] bg-white p-4"
          >
            <div className="mb-3 text-xs font-semibold uppercase tracking-wide text-[#142B35]/55">
              文档目录
            </div>
            <ul className="space-y-1.5 text-sm">
              {SECTIONS.map((item) => (
                <li key={item.id}>
                  <a
                    href={`#${item.id}`}
                    className="block rounded-lg px-2.5 py-1.5 text-[#142B35]/80 transition hover:bg-[#F3F8FA] hover:text-[#087F8C]"
                  >
                    {item.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        </aside>

        <div className="space-y-8">
          <section id="overview" className="scroll-mt-24 rounded-2xl border border-[#DEE8EC] bg-white p-6 space-y-4">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-5 w-5 text-[#087F8C]" />
              <h2 className="text-lg font-bold text-[#142B35]">1. 接入模式与凭据边界</h2>
            </div>
            <p className="text-sm leading-relaxed text-[#142B35]/75">
              接入应用需严格区分三类凭据，避免跨边界混用造成权限泄露：
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-[#DEE8EC] text-xs text-[#142B35]/65">
                    <th className="py-2 pr-4">凭据类型</th>
                    <th className="py-2 pr-4">适用对象</th>
                    <th className="py-2">用途与安全约束</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#DEE8EC] text-[#142B35]/80">
                  <tr>
                    <td className="py-2.5 pr-4 font-semibold">应用密钥 (<InlineCode>clientSecret</InlineCode>)</td>
                    <td className="py-2.5 pr-4">Web 应用后端</td>
                    <td className="py-2.5">仅用于 HTTP Basic 调用 <InlineCode>POST /api/apps/login/exchange</InlineCode>；严禁下发到前端或桌面安装包。</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 pr-4 font-semibold">设备访问令牌 (Device Bearer)</td>
                    <td className="py-2.5 pr-4">桌面 / 原生客户端</td>
                    <td className="py-2.5">43 位 base64url 令牌，最长 8 小时有效，仅用于 <InlineCode>/api/device/*</InlineCode> 账户、商店与 Key 管理接口；<strong>不能</strong>直接调用模型网关。</td>
                  </tr>
                  <tr>
                    <td className="py-2.5 pr-4 font-semibold">模型 API Key (<InlineCode>uh_live_...</InlineCode>)</td>
                    <td className="py-2.5 pr-4">任意模型调用方</td>
                    <td className="py-2.5">绑定 <InlineCode>appId + accountId + userId + region + currency</InlineCode>，用于调用 <InlineCode>/v1/models</InlineCode> 与全部云端推理接口。</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>

          <section id="setup" className="scroll-mt-24 rounded-2xl border border-[#DEE8EC] bg-white p-6 space-y-4">
            <div className="flex items-center gap-2">
              <KeyRound className="h-5 w-5 text-[#087F8C]" />
              <h2 className="text-lg font-bold text-[#142B35]">2. 应用登记与双区准备</h2>
            </div>
            <ol className="list-decimal space-y-2 pl-5 text-sm leading-relaxed text-[#142B35]/80">
              <li>
                <strong>双区物理隔离</strong>：中国大陆区（<InlineCode>cn / CNY</InlineCode>，微信/支付宝）与北美区（<InlineCode>us / USD</InlineCode>，Stripe）独立部署与建库。应用需在目标服分别登记，跨区 Key 与订单会被拒绝。
              </li>
              <li>
                <strong>登记应用</strong>：平台管理员在「运营后台 → 接入应用管理」（<InlineCode>/admin/apps</InlineCode>）或调用 <InlineCode>POST /api/admin/apps</InlineCode> 创建应用，获取应用 UUID 与仅展示一次的 <InlineCode>clientSecret</InlineCode>（支持 <InlineCode>POST /api/admin/apps/:appId/rotate-secret</InlineCode> 轮换）。
              </li>
              <li>
                <strong>回调地址白名单规则</strong>：每应用支持 1–20 条 <InlineCode>redirectUris</InlineCode>，仅允许 <InlineCode>https://</InlineCode> 或本地回环 <InlineCode>http://127.0.0.1</InlineCode> / <InlineCode>localhost</InlineCode> / <InlineCode>[::1]</InlineCode>；禁止内嵌用户名密码、<InlineCode>#</InlineCode> fragment 或预设 <InlineCode>code</InlineCode>/<InlineCode>state</InlineCode> 参数。调用时须<strong>逐字匹配</strong>。
              </li>
              <li>
                <strong>商品与模型目录发布</strong>：应用运营人员（由 <InlineCode>/api/admin/apps/:appId/operators</InlineCode> 授权）需分别针对个人版（<InlineCode>personal</InlineCode>）和企业版（<InlineCode>enterprise</InlineCode>）发布不可变商品版本与模型路由售价版本，客户商城与 <InlineCode>/v1/models</InlineCode> 方可见。
              </li>
              <li>
                <strong>产品 Provider 标识</strong>：归一（UniHub）自动将应用名称规整为标准 slug（如 <InlineCode>SuperWagie → superwagie</InlineCode>、<InlineCode>DocFlow AI → docflow-ai</InlineCode>），统一体现在设备会话、活动明细及 <InlineCode>/v1/models</InlineCode> 的 <InlineCode>owned_by</InlineCode> 中。
              </li>
            </ol>
          </section>

          <section id="web-login" className="scroll-mt-24 rounded-2xl border border-[#DEE8EC] bg-white p-6 space-y-4">
            <div className="flex items-center gap-2">
              <ArrowLeftRight className="h-5 w-5 text-[#087F8C]" />
              <h2 className="text-lg font-bold text-[#142B35]">3. Web 应用统一登录接入</h2>
            </div>
            <p className="text-sm leading-relaxed text-[#142B35]/75">
              适用于拥有独立后端的 Web / SaaS 应用。用户全程在归一（UniHub）同域完成密码、邮箱/短信验证码或 MFA 登录，应用后端通过一次性授权码兑换稳定 <InlineCode>userId</InlineCode>。
            </p>
            <div className="space-y-3 text-sm text-[#142B35]/80">
              <div>
                <strong>第一步：生成随机 <InlineCode>state</InlineCode> 并重定向至 UniHub</strong>
                <p className="mt-1 text-xs text-[#142B35]/65">
                  将高熵随机 <InlineCode>state</InlineCode>（≤ 256 字节）绑定至当前浏览器登录会话，再跳转至 <InlineCode>/login</InlineCode>（如需默认打开注册页可使用 <InlineCode>/register</InlineCode>）：
                </p>
              </div>
              <CodeBlock>{`GET /login?app_id=<APP_UUID>&redirect_uri=<URL_ENCODED_CALLBACK>&state=<RANDOM_STATE>`}</CodeBlock>
              <div>
                <strong>第二步：回调核验 <InlineCode>state</InlineCode> 并后端兑换 <InlineCode>userId</InlineCode></strong>
                <p className="mt-1 text-xs text-[#142B35]/65">
                  认证完成后 UniHub 303 重定向至 <InlineCode>&lt;redirect_uri&gt;?code=&lt;43位授权码&gt;&amp;state=&lt;state&gt;</InlineCode>。应用回调须先校验并作废本地 <InlineCode>state</InlineCode>，随后在 <strong>2 分钟内</strong>由服务端使用 HTTP Basic（<InlineCode>appId:clientSecret</InlineCode>）一次性兑换：
                </p>
              </div>
              <CodeBlock>{`POST /api/apps/login/exchange
Authorization: Basic <base64(appId + ":" + clientSecret)>
Content-Type: application/json

{
  "code": "<回调收到的 43 位授权码>",
  "redirectUri": "https://app.example.com/api/auth/unihub/callback"
}

# HTTP 200 响应：
{
  "userId": "3f9a1c02-5678-4def-8abc-112233445566"
}`}</CodeBlock>
              <p className="text-xs leading-relaxed text-[#142B35]/65">
                提示：若应用启用了存量老账号迁移（如 AgentWiki），响应还会附带 <InlineCode>localUserId</InlineCode>（以及注册交接场景的 <InlineCode>registrationEmail</InlineCode>）。用户可在 UniHub「授权安全中心」随时撤销应用授权（<InlineCode>DELETE /api/me/authorized-apps/:appId</InlineCode>）。
              </p>
            </div>
          </section>

          <section id="handoff" className="scroll-mt-24 rounded-2xl border border-[#DEE8EC] bg-white p-6 space-y-4">
            <h2 className="text-lg font-bold text-[#142B35]">4. 门户业务交接（Handoff：购买 / 充值 / 领 Key）</h2>
            <p className="text-sm leading-relaxed text-[#142B35]/75">
              Web 应用可直接引导用户跳入归一（UniHub）门户完成付费、充值或签发 API Key，无需自建收银台；未登录时会自动经 <InlineCode>/login</InlineCode> 衔接，完成后带原 <InlineCode>state</InlineCode> 返回应用。
            </p>
            <CodeBlock>{`GET /handoff?app_id=<APP_UUID>&redirect_uri=<CALLBACK>&action=<ACTION>&state=<STATE>[&sku_id=<SKU>&tier_id=<TIER>]`}</CodeBlock>
            <div className="grid gap-3 sm:grid-cols-3 text-sm">
              <div className="rounded-xl border border-[#DEE8EC] bg-[#F3F8FA] p-3.5">
                <div className="font-mono text-xs font-bold text-[#087F8C]">action=checkout</div>
                <p className="mt-1 text-xs text-[#142B35]/75">跳转至 <InlineCode>/console/store</InlineCode>，可结合 <InlineCode>sku_id</InlineCode>/<InlineCode>tier_id</InlineCode> 定位会员或积分包商品。</p>
              </div>
              <div className="rounded-xl border border-[#DEE8EC] bg-[#F3F8FA] p-3.5">
                <div className="font-mono text-xs font-bold text-[#087F8C]">action=recharge</div>
                <p className="mt-1 text-xs text-[#142B35]/75">跳转至 <InlineCode>/console/wallet</InlineCode>，由用户确认付款账户并发起微信/支付宝或 Stripe 充值。</p>
              </div>
              <div className="rounded-xl border border-[#DEE8EC] bg-[#F3F8FA] p-3.5">
                <div className="font-mono text-xs font-bold text-[#087F8C]">action=issue_key</div>
                <p className="mt-1 text-xs text-[#142B35]/75">跳转至 <InlineCode>/console/keys</InlineCode>，自助创建或轮换绑定该应用的模型 API Key。</p>
              </div>
            </div>
          </section>

          <section id="device-app" className="scroll-mt-24 rounded-2xl border border-[#DEE8EC] bg-white p-6 space-y-5">
            <div className="flex items-center gap-2">
              <Laptop className="h-5 w-5 text-[#087F8C]" />
              <h2 className="text-lg font-bold text-[#142B35]">5. 原生桌面 / 客户端设备接入（Device API）</h2>
            </div>
            <p className="text-sm leading-relaxed text-[#142B35]/75">
              适用于桌面端或本地客户端（如 SuperWagie / 犇马）。服务端由 <InlineCode>UNIHUB_DEVICE_APP_ID</InlineCode> 绑定已启用应用 UUID，客户端仅需配置公开 <InlineCode>appId</InlineCode>，无需 <InlineCode>clientSecret</InlineCode>、不设 Cookie、无需 CSRF。
            </p>

            <div className="space-y-3">
              <h3 className="text-sm font-bold text-[#142B35]">5.1 原生 JSON 认证流（推荐）</h3>
              <ol className="list-decimal space-y-1.5 pl-5 text-sm text-[#142B35]/80">
                <li><strong>能力探测</strong>：<InlineCode>GET /api/device/native/methods?appId=&lt;uuid&gt;</InlineCode> 动态获取已启用的登录/注册方式（邮箱、手机号、密码、验证码）、找回密码链接、密码策略与 <InlineCode>secondaryContactBinding</InlineCode> 注册可选互绑能力（30 秒同步后台配置）。</li>
                <li><strong>密码登录</strong>：<InlineCode>POST /api/device/native/login</InlineCode> 提交 <InlineCode>{`{ appId, identifierType, identifier, password }`}</InlineCode>（兼容旧字段 <InlineCode>username</InlineCode>）。单账户直接返回 <InlineCode>status: "issued"</InlineCode> 与 8 小时 <InlineCode>accessToken</InlineCode>；多账户返回 <InlineCode>account_required</InlineCode>；需两步验证返回 <InlineCode>mfa_required</InlineCode>。</li>
                <li><strong>邮箱 / 短信验证码登录与注册</strong>：<InlineCode>POST /api/device/native/code/send</InlineCode>（<InlineCode>intent: "login" | "register"</InlineCode>）→ 可选 <InlineCode>/code/resend</InlineCode>（60 秒冷却）→ <InlineCode>/code/verify</InlineCode> 提交 <InlineCode>code</InlineCode>（注册需密码时一并提交 <InlineCode>password</InlineCode>；若密码不合策略会返回 <InlineCode>codeVerified: true</InlineCode>，无需重发验证码即可直接重填密码）。</li>
                <li><strong>注册时可选互绑邮箱 / 手机号</strong>：在注册 <InlineCode>/code/send</InlineCode> 或 <InlineCode>/code/verify</InlineCode> 传入 <InlineCode>allowSecondaryBinding: true</InlineCode>，主方式校验通过后返回 <InlineCode>status: "secondary_binding_optional"</InlineCode> 与 <InlineCode>bindingId</InlineCode>（尚未建号）；随后可调用 <InlineCode>POST /api/device/native/register/bind/send</InlineCode>、<InlineCode>/resend</InlineCode>、<InlineCode>/confirm</InlineCode> 将手机与邮箱原子绑定至同一账号（冲突返回 409 <InlineCode>identifier_already_in_use</InlineCode> 且不建重复账号），或调用 <InlineCode>/register/bind/skip</InlineCode> 跳过并完成注册。</li>
                <li><strong>两步验证与多账户确认</strong>：<InlineCode>POST /api/device/native/mfa</InlineCode> 支持 <InlineCode>Totp</InlineCode>/<InlineCode>BackupCode</InlineCode>；<InlineCode>POST /api/device/native/authorize</InlineCode> 提交 <InlineCode>{`{ appId, authorizationId, accountId, shareProfile }`}</InlineCode> 原子签发令牌。</li>
                <li><strong>幂等用户名注册</strong>：<InlineCode>POST /api/device/native/register</InlineCode> 携带 UUID <InlineCode>idempotencyKey</InlineCode>，返回 <InlineCode>201 CREATED</InlineCode> 或 <InlineCode>202 UNKNOWN</InlineCode>（重放同键免密可查状态，参数不一致返回 409）。</li>
              </ol>
            </div>

            <div className="space-y-2">
              <h3 className="text-sm font-bold text-[#142B35]">5.2 兼容设备码浏览器流</h3>
              <p className="text-sm leading-relaxed text-[#142B35]/75">
                调用 <InlineCode>POST /api/device/start</InlineCode> 获取 <InlineCode>verificationUrl</InlineCode>、8 位 <InlineCode>userCode</InlineCode> 与 <InlineCode>deviceCode</InlineCode>（10 分钟有效，5 秒轮询间隔）；引导用户在浏览器确认授权后，轮询 <InlineCode>POST /api/device/token</InlineCode> 一次性换取 <InlineCode>accessToken</InlineCode>。
              </p>
            </div>

            <div className="space-y-2">
              <h3 className="text-sm font-bold text-[#142B35]">5.3 设备令牌受保护接口（<InlineCode>Authorization: Bearer &lt;accessToken&gt;</InlineCode>）</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-[#DEE8EC] text-xs text-[#142B35]/65">
                      <th className="py-2 pr-4">接口</th>
                      <th className="py-2">能力说明</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#DEE8EC] text-[#142B35]/80">
                    <tr>
                      <td className="py-2 pr-4 font-mono text-xs">GET /api/device/session<br />POST /api/device/logout</td>
                      <td className="py-2">返回用户、绑定付款账户、<InlineCode>accessTier</InlineCode>（<InlineCode>paid</InlineCode>/<InlineCode>free</InlineCode>）、<InlineCode>usageMode</InlineCode>（<InlineCode>paid</InlineCode>/<InlineCode>included</InlineCode>）、<InlineCode>provider</InlineCode> 与到期时间；登出立即吊销当前设备令牌。</td>
                    </tr>
                    <tr>
                      <td className="py-2 pr-4 font-mono text-xs">GET /api/device/store<br />POST /api/device/checkout<br />PUT /api/device/subscriptions/:id/auto-renew</td>
                      <td className="py-2">拉取商品卡、钱包、积分、订阅、订单与扫码渠道；下单需传 UUID <InlineCode>idempotencyKey</InlineCode>，支持 <InlineCode>operation: "quote"</InlineCode> 个人升级报价、提交升级及连续订阅开关。</td>
                    </tr>
                    <tr>
                      <td className="py-2 pr-4 font-mono text-xs">POST /api/device/topups<br />GET /api/device/topups/:id</td>
                      <td className="py-2">发起微信/支付宝扫码充值，返回 <InlineCode>checkoutSession.codeUrl</InlineCode> 供渲染二维码并轮询到账状态。</td>
                    </tr>
                    <tr>
                      <td className="py-2 pr-4 font-mono text-xs">GET/PATCH /api/device/profile<br />GET/PUT/DELETE /api/device/profile/avatar<br />GET /api/device/profile/contact/options<br />POST /api/device/profile/contact/*</td>
                      <td className="py-2">读写跨应用共享显示名与头像，并支持同一账号补绑/换绑邮箱与手机号（写入需 <InlineCode>shareProfile</InlineCode> 权限；依次调用 <InlineCode>verify-identity/send-code</InlineCode>、<InlineCode>verify-identity</InlineCode>、<InlineCode>bind/send-code</InlineCode>、<InlineCode>bind/confirm</InlineCode>）。</td>
                    </tr>
                    <tr>
                      <td className="py-2 pr-4 font-mono text-xs">GET/POST /api/device/keys<br />POST /api/device/keys/:id/rotate<br />DELETE /api/device/keys/:id</td>
                      <td className="py-2">自助管理当前应用与付款方下的模型 API Key（<InlineCode>plaintextKey</InlineCode> 仅在创建和轮换响应返回一次）。</td>
                    </tr>
                    <tr>
                      <td className="py-2 pr-4 font-mono text-xs">GET /api/device/activity</td>
                      <td className="py-2">查询当前授权范围内的真实模型调用预扣/结算记录（标量化 <InlineCode>usage</InlineCode>）与现金/积分汇总。</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </section>

          <section id="model-gateway" className="scroll-mt-24 rounded-2xl border border-[#DEE8EC] bg-white p-6 space-y-5">
            <div className="flex items-center gap-2">
              <Cpu className="h-5 w-5 text-[#087F8C]" />
              <h2 className="text-lg font-bold text-[#142B35]">6. 统一 AI 模型网关接入（<InlineCode>/v1/*</InlineCode>）</h2>
            </div>
            <p className="text-sm leading-relaxed text-[#142B35]/75">
              在「控制台 → API Key」或通过设备接口为个人账户/已获席位的企业账户创建密钥（格式 <InlineCode>uh_live_...</InlineCode>）。客户端可通过无鉴权接口 <InlineCode>GET /api/public/gateway-endpoint</InlineCode> 动态读取网关根地址；建议每次推理请求均携带唯一 <InlineCode>X-Request-Id</InlineCode> 以保障重试幂等。
            </p>
            <GatewayEndpoint example />

            <div className="space-y-2">
              <h3 className="text-sm font-bold text-[#142B35]">全云端 API 路由与计量口径</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-[#DEE8EC] text-xs text-[#142B35]/65">
                      <th className="py-2 pr-4">代表模型</th>
                      <th className="py-2 pr-4">接口路径</th>
                      <th className="py-2 pr-4">能力</th>
                      <th className="py-2">计量与输入约束</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#DEE8EC] text-[#142B35]/80">
                    {MODEL_CAPABILITIES.map((row) => (
                      <tr key={row.endpoint}>
                        <td className="py-2.5 pr-4 font-mono text-xs">{row.model}</td>
                        <td className="py-2.5 pr-4 font-mono text-xs">{row.endpoint}</td>
                        <td className="py-2.5 pr-4">{row.capability}</td>
                        <td className="py-2.5 text-xs leading-relaxed">{row.metering}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="rounded-xl border border-[#DEE8EC] bg-[#F3F8FA] p-4 text-xs leading-relaxed text-[#142B35]/80 space-y-1.5">
              <div className="font-bold text-[#142B35]">双层计价与预扣结算保障</div>
              <p>
                • <strong>精度保障</strong>：积分账本以百万分之一积分（<InlineCode>1 积分 = 1,000,000 账本单位</InlineCode>）整数记录；预扣向上取整、结算四舍五入，优先扣减最早到期批次。
              </p>
              <p>
                • <strong>透明不截断</strong>：积分不足覆盖请求上限时直接返回 402，绝不静默篡改 <InlineCode>max_tokens</InlineCode>；可核验实耗意外超过预扣上限时按 <InlineCode>min(实耗, 已授权预扣)</InlineCode> 结算，差额由平台成本差异账兜底。
              </p>
            </div>
          </section>

          <section id="enterprise" className="scroll-mt-24 rounded-2xl border border-[#DEE8EC] bg-white p-6 space-y-4">
            <div className="flex items-center gap-2">
              <Building2 className="h-5 w-5 text-[#087F8C]" />
              <h2 className="text-lg font-bold text-[#142B35]">7. 企业账户、席位与免费/付费成员模型</h2>
            </div>
            <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-[#142B35]/80">
              <li><strong>现金共享、积分按应用隔离</strong>：同一付款账户的现金可在本服购买各应用商品；积分按「付款账户 + 应用」独立建池，企业成员消费企业对应应用的共享积分池。</li>
              <li><strong>按应用分配席位</strong>：企业所有成员（含 owner 与 admin）签发或使用某应用的模型 Key 均需持有该应用有效订阅下的席位；只撤销应用 A 席位不影响应用 B。</li>
              <li><strong>免费成员与付费成员</strong>：企业管理员可将成员设为 <InlineCode>accessTier: "free"</InlineCode>。免费成员不占付费席位、禁止签发或使用企业模型 Key（降级时即时释放席位并吊销 Key）；客户端通过 <InlineCode>GET /api/device/session</InlineCode> 读到 <InlineCode>usageMode: "included"</InlineCode> 时应切换至应用内置免费模式。</li>
              <li><strong>成员周期额度与多层分组</strong>：企业管理员可为成员设定订阅周期消费上限（触达返回 409 <InlineCode>member_cycle_limit</InlineCode>），并支持一次性邀请链接（<InlineCode>/invite/:token</InlineCode>）与无限层级自定义分组。</li>
            </ul>
          </section>

          <section id="affiliate" className="scroll-mt-24 rounded-2xl border border-[#DEE8EC] bg-white p-6 space-y-4">
            <div className="flex items-center gap-2">
              <Gift className="h-5 w-5 text-[#087F8C]" />
              <h2 className="text-lg font-bold text-[#142B35]">8. 全生态分销合伙人归因接入</h2>
            </div>
            <p className="text-sm leading-relaxed text-[#142B35]/75">
              归一（UniHub）对全系接入应用实施统一的<strong>10% 长期个人现金充值返佣策略</strong>（7 天冻结期、退费自动按净额重算扣回、满 ¥50 提现）。接入产品仅需在<strong>新用户注册入口</strong>支持分销码透传，充值与商城无需额外改造：
            </p>
            <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-[#142B35]/80">
              <li>
                <strong>仅限新用户首次注册绑定</strong>：分销关系仅在全新用户建号瞬间一次性锁定，老用户登录或充值永不补绑/改绑，企业代充不计佣。若注册填写了无效分销码，服务端前置返回 <InlineCode>422 invalid_referral_code</InlineCode>。
              </li>
              <li>
                <strong>Web 应用（SSO 交接）</strong>：合伙人可使用产品专属短链 <InlineCode>/r/&lt;CODE&gt;?app=&lt;APP_UUID&gt;</InlineCode>；若推广链接落地在应用自有域名（如 <InlineCode>?ref=UH7K9M2P</InlineCode>），重定向至 UniHub <InlineCode>/login</InlineCode> 或 <InlineCode>/register</InlineCode> 时附加 <InlineCode>&amp;ref=&lt;CODE&gt;</InlineCode> 即可自动种下 30 天签名归因 Cookie 并在切换注册时自动预填。
              </li>
              <li>
                <strong>原生桌面 / 客户端（Device API）</strong>：仅在<strong>注册界面</strong>展示选填分销码输入框（支持启动时捕获 URL <InlineCode>?ref=</InlineCode> 自动预填），调用 <InlineCode>POST /api/device/native/code/send</InlineCode>（<InlineCode>intent: "register"</InlineCode>）、<InlineCode>/code/verify</InlineCode>、<InlineCode>/register</InlineCode> 或 <InlineCode>/api/device/start</InlineCode> 时传入可选字段 <InlineCode>referralCode</InlineCode>。
              </li>
            </ul>
          </section>

          <section id="errors" className="scroll-mt-24 rounded-2xl border border-[#DEE8EC] bg-white p-6 space-y-4">
            <div className="flex items-center gap-2">
              <ShieldAlert className="h-5 w-5 text-[#087F8C]" />
              <h2 className="text-lg font-bold text-[#142B35]">9. 常见 HTTP 状态码与业务错误码速查</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-[#DEE8EC] text-xs text-[#142B35]/65">
                    <th className="py-2 pr-3">分类</th>
                    <th className="py-2 pr-3">状态</th>
                    <th className="py-2 pr-3">error 码</th>
                    <th className="py-2">说明与处理建议</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#DEE8EC] text-[#142B35]/80">
                  {ERROR_CODES.map((item) => (
                    <tr key={`${item.group}-${item.code}`}>
                      <td className="py-2 pr-3 text-xs font-medium whitespace-nowrap">{item.group}</td>
                      <td className="py-2 pr-3 font-mono text-xs whitespace-nowrap">{item.status}</td>
                      <td className="py-2 pr-3 font-mono text-xs text-[#087F8C]">{item.code}</td>
                      <td className="py-2 text-xs leading-relaxed">{item.desc}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
