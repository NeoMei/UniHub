# UniHub 应用接入指南

本文面向接入 UniHub 的 **Web 应用**、**原生桌面/设备客户端** 以及 **AI 模型网关调用方**，系统说明从应用登记、统一登录、业务交接（购买/充值/领 Key）、原生设备认证与商店支付，到统一 AI 模型网关调用的完整集成规范。

> 如需查阅全量 HTTP 接口清单（含门户、运营后台与内网计费协议），请结合阅读 [UniHub API 参考手册](api-reference.md)。

---

## 目录

1. [接入模式与架构选型](#1-接入模式与架构选型)
2. [接入前准备：应用登记与环境配置](#2-接入前准备应用登记与环境配置)
3. [Web 应用统一登录接入](#3-web-应用统一登录接入)
4. [Web 应用门户业务交接（Handoff）](#4-web-应用门户业务交接handoff)
5. [原生桌面 / 客户端设备接入](#5-原生桌面--客户端设备接入)
6. [统一 AI 模型网关接入（`/v1/*`）](#6-统一-ai-模型网关接入v1)
7. [企业账户、席位与免费/付费成员模型](#7-企业账户席位与免费付费成员模型)
8. [全生态分销合伙人归因接入规范](#8-全生态分销合伙人归因接入规范)
9. [常见错误码与联调自检清单](#9-常见错误码与联调自检清单)

---

## 1. 接入模式与架构选型

UniHub 是多应用的统一账户、计费与模型权限控制面。不同形态的应用可按需组合以下三种接入模式：

```mermaid
flowchart TB
    subgraph WebApp["Web 应用（有独立后端）"]
        W1["浏览器跳转 GET /login"] --> W2["回调接收 code + state"]
        W2 --> W3["后端 Basic Auth 兑换 userId"]
        W1 -.-> W4["业务交接 GET /handoff<br/>购买 / 充值 / 领 Key"]
    end

    subgraph DeviceApp["原生桌面 / 客户端设备应用（公开客户端）"]
        D1["原生 JSON 认证 /api/device/native/*<br/>或设备码流 /api/device/start"] --> D2["获取 8 小时 Device Bearer"]
        D2 --> D3["设备接口：会话 / 商店 / 结账 / 充值<br/>资料头像 / Key 管理 / 调用活动"]
    end

    subgraph ModelCall["AI 模型调用（任何应用或后端）"]
        M1["携带 API Key (uh_live_...)"] --> M2["模型网关 /v1/models & /v1/*"]
        M2 --> M3["UniHub 实时校验权限、预扣与结算"]
    end

    WebApp --> Hub["UniHub 控制面"]
    DeviceApp --> Hub
    M3 --> Hub
```

| 接入模式 | 适用场景 | 持有凭据 | 核心能力 |
| --- | --- | --- | --- |
| **Web 应用登录交接** | 有独立服务端的 Web 网站 / SaaS（如 AgentWiki、DocFlow AI） | 公开 `appId` + 服务端保密 `clientSecret` | 浏览器 SSO 登录、获取稳定 `userId`、安全跳转门户完成付费/领 Key |
| **原生设备应用接入** | 无法安全保存 `clientSecret` 的桌面端 / 本地客户端（如 SuperWagie / 犇马） | 仅需部署配置的 `appId`（`UNIHUB_DEVICE_APP_ID`） | 原生窗体内密码/短信/邮箱验证码登录与注册、MFA、多账户选择、内置商店/结账/扫码充值、共享资料与头像、自助管理 API Key、查询消费明细 |
| **统一模型网关调用** | 所有需要调用云端大模型、向量、重排、生图、语音、OCR、视频的应用或 Agent | 用户签发的模型 API Key（`uh_live_...`） | OpenAI 兼容及多模态 `/v1/*` 接口、同源模型目录、自动按应用积分池预扣与结算 |

### 凭据严格隔离原则

- **`clientSecret`** 仅用于 Web 应用后端调用 `POST /api/apps/login/exchange`，**绝不可**写入前端代码、桌面安装包或移动端。
- **Device Bearer Token**（原生/设备码登录签发，43 位 base64url 字符串）仅用于调用 `/api/device/*` 账户与商店接口，**不是**模型 API Key，不能直接调用 `/v1/*`。
- **模型 API Key**（前缀 `uh_live_`）绑定特定 `appId + accountId + userId + region + currency`，仅用于调用 AI 模型网关 `/v1/*`。

---

## 2. 接入前准备：应用登记与环境配置

### 2.1 双区隔离规则

UniHub 按服务区独立部署，数据库、身份签发方（Logto OSS）、支付渠道与凭据完全物理隔离：

| 服务区 | `UNIHUB_REGION` | `UNIHUB_CURRENCY` | 收款渠道 |
| --- | --- | --- | --- |
| 中国大陆区 | `cn` | `CNY` | 微信支付、支付宝 |
| 北美区 | `us` | `USD` | Stripe |

应用需在目标服务区的 UniHub 实例中分别登记，并配置指向对应服务区的 UniHub 根地址与网关地址。跨区使用 `appId`、模型 Key 或订单会被拒绝（`region_currency_mismatch`）。

### 2.2 在 UniHub 登记应用

平台管理员可通过运营后台 **「接入应用管理」（`/admin/apps`）** 或 API 登记新应用（需携带管理员门户 Cookie 与 `X-CSRF-Token`）：

```http
POST /api/admin/apps
Content-Type: application/json
X-CSRF-Token: <csrf_token>

{
  "name": "DocFlow AI",
  "description": "智能文档工作流与云端 OCR 解析",
  "redirectUris": [
    "https://docflow.example.com/api/auth/unihub/callback",
    "https://docflow.example.com/billing/return",
    "http://127.0.0.1:3000/api/auth/unihub/callback"
  ],
  "enabled": true
}
```

成功返回 **HTTP 201**：

```json
{
  "app": {
    "id": "c7a8d1f2-1234-4abc-9def-0123456789ab",
    "name": "DocFlow AI",
    "description": "智能文档工作流与云端 OCR 解析",
    "redirectUris": [
      "https://docflow.example.com/api/auth/unihub/callback",
      "https://docflow.example.com/billing/return",
      "http://127.0.0.1:3000/api/auth/unihub/callback"
    ],
    "enabled": true
  },
  "clientSecret": "仅此一次返回的 43 位 base64url 密钥，请立即保存至应用后端安全存储"
}
```

#### 字段与回调地址校验规则

- `name`：非空字符串，≤ 160 字符，禁止 `\0`。
- `description`：可选字符串，≤ 500 字符。
- `redirectUris`：必填数组，1–20 条（自动去重）。每条回调地址须满足：
  - 长度 ≤ 1024 字节，禁止空白、控制字符、`\`、`#`（禁止 fragment）。
  - 必须为 `https://`，或本地联调的回环地址 `http://localhost`、`http://127.0.0.1`、`http://[::1]`。
  - 禁止包含 URL 用户名、密码，禁止预设 `code` 或 `state` 查询参数。
  - 登录与业务交接时，传入的 `redirect_uri` 必须与登记值**逐字完全匹配**。

### 2.3 更新应用配置、轮换密钥与分配应用运营

| 操作 | 接口 | 说明 |
| --- | --- | --- |
| 更新应用配置 | `PUT /api/admin/apps/:appId` | 需提交完整的 `name`、`description`、`redirectUris`、`enabled`。停用应用或移除某个回调后，关联的未使用登录码会立即清除。 |
| 删除应用 | `DELETE /api/admin/apps/:appId` | 空白应用可直接删除；已配置商品草稿、发布版本、API Key 或登录授权的应用须先设为 `enabled: false` 停用，只要无历史订单、订阅、企业席位与积分账本记录且非内置设备端应用，即可一并清理配置与密钥后彻底删除（含历史账务记录的应用返回 `409 app_in_use`）。 |
| 轮换客户端密钥 | `POST /api/admin/apps/:appId/rotate-secret` | 立即生成新 `clientSecret`（仅返回一次），旧密钥立刻失效。 |
| 分配应用运营人员 | `POST /api/admin/apps/:appId/operators`（`{"email": "..."}`）或 `PUT /api/admin/apps/:appId/operators/:userId` | 授权指定用户管理该应用的商品卡、模型路由与售价；移除使用 `DELETE .../operators/:userId`。 |

### 2.4 产品的标准化 Provider 标识（`productProvider`）

UniHub 会为每个接入应用自动生成规范化的产品 Provider 元数据（用于 `/api/device/session`、`/api/device/store`、`/api/device/activity` 及 `/v1/models` 的 `owned_by` 字段）：

- 规则：取应用 `name` 转小写，非 `[a-z0-9]` 字符折叠为 `-` 并去除首尾 `-`，最长 64 字符（例如 `"SuperWagie"` → `{"id": "superwagie", "name": "SuperWagie"}`，`"DocFlow AI"` → `{"id": "docflow-ai", "name": "DocFlow AI"}`）。
- 若名称不含 ASCII 字母数字，则回退为 `app-<appId前8位十六进制>`。

### 2.5 配置商品卡与模型定价版本（上线前必做）

如果接入应用需要售卖会员/积分包或提供云端模型调用，请在运营后台完成以下配置并发布不可变版本：

1. **商品卡配置**（`/admin/apps/:appId/products`）：分别为 **个人账户（`personal`）** 和 **企业账户（`enterprise`）** 创建草稿并上架发布（会员档位、月/年付售价、连续订阅价、基础/赠送积分、积分包购买资格等）。
2. **模型路由与售价**（`/admin/apps/:appId/routes`）：从万流计费桥拉取当前可计量路由（详见 [LLMRouter 计量目录对接](llmrouter-route-catalog.md)），配置本区币种换积分比例（`creditsPerCurrency`）与每条路由的售价系数（`unihubMultiplier`），点击发布后立即在对应生效时刻进入客户端目录。

---

## 3. Web 应用统一登录接入

Web 应用采用**授权码交接模式（类 OAuth2 Authorization Code）**，用户全程在 UniHub 同域完成登录/注册/MFA，应用后端通过服务端秘钥换取 UniHub 唯一用户 ID（`userId`）。

```mermaid
sequenceDiagram
    participant Browser as 用户浏览器
    participant App as 接入应用后端
    participant Hub as UniHub 服务端

    Browser->>App: 点击“使用 UniHub 登录”
    App->>App: 生成高熵随机 state 并绑定浏览器登录会话(HttpOnly Cookie)
    App-->>Browser: 302 重定向到 UniHub /login?app_id=...&redirect_uri=...&state=...
    Browser->>Hub: 打开 /login（若已有 UniHub 会话则直接签发 code）
    Hub->>Browser: 登录 / 注册 / 验证码 / MFA（首次需确认授权）
    Hub-->>Browser: 303 重定向至 redirect_uri?code=<43位>&state=<state>
    Browser->>App: 请求回调地址
    App->>App: 校验 state 与本地事务完全一致并销毁 state
    App->>Hub: POST /api/apps/login/exchange (HTTP Basic appId:clientSecret)
    Hub-->>App: 200 { "userId": "<uuid>" }
    App->>App: 以 userId 建立应用自身会话
    App-->>Browser: 登录成功，跳转业务首页
```

### 3.1 第一步：发起登录或注册重定向

应用后端生成至少 128 bit 熵的随机 `state`（不超过 256 字节），将其存入用户浏览器的防篡改会话或短期 HttpOnly Cookie 中，再将浏览器重定向到：

```text
GET https://<UNIHUB_ORIGIN>/login?app_id=<APP_UUID>&redirect_uri=<URL_ENCODED_URI>&state=<RANDOM_STATE>
```

- 如希望默认打开注册标签页，将路径替换为 `GET /register`，参数完全相同。
- 若用户在 UniHub 浏览器中**已存在有效门户会话**，访问 `/login` 会跳过输入密码直接签发一次性 `code` 并 303 跳回 `redirect_uri`。
- 若 `app_id`、`redirect_uri` 或 `state` 任一无效、应用已停用、或 `redirect_uri` 未在白名单逐字登记，UniHub 直接返回 **HTTP 400** `{"error": "invalid_app_login"}`（不会重定向到未知地址）。

### 3.2 第二步：回调接收并校验 `state`

用户完成认证后，UniHub 将浏览器 303 跳转至：

```text
<redirect_uri>?code=<43位base64url授权码>&state=<原样回传的state>
```

> 若登记的 `redirect_uri` 本身已带有查询参数，UniHub 会使用 `&` 自动拼接 `code` 与 `state`。

应用回调接口**必须**执行以下安全校验：
1. 比对查询参数 `state` 与当前浏览器绑定会话中的期望值（使用常量时间比较），不匹配则立即拒绝以防 Login CSRF。
2. 校验通过后立刻作废本地 `state`，防止重放。

### 3.3 第三步：后端兑换 UniHub `userId`

应用后端在 **2 分钟内**（授权码有效期 120 秒且仅可兑换一次）向 UniHub 发起服务端 POST 请求：

```http
POST https://<UNIHUB_ORIGIN>/api/apps/login/exchange
Authorization: Basic <base64(appId + ":" + clientSecret)>
Content-Type: application/json

{
  "code": "<回调收到的 43 位授权码>",
  "redirectUri": "https://docflow.example.com/api/auth/unihub/callback"
}
```

**成功响应（HTTP 200）：**

```json
{
  "userId": "3f9a1c02-5678-4def-8abc-112233445566"
}
```

**可选扩展字段：**
- `localUserId`：仅在启用了旧账号迁移绑定（如 AgentWiki 密码证明迁移）的应用中返回，值为老系统的原用户 ID，便于应用将 UniHub `userId` 无缝关联到历史账号。
- `registrationEmail`：在特定注册交接流程中记录的验证邮箱。

**失败响应：**
- **HTTP 401** `{"error": "invalid_app_login"}`（附带 `WWW-Authenticate: Basic realm="UniHub apps"`）：Basic 凭据缺失、格式错误、应用被禁用或 `clientSecret` 不匹配。
- **HTTP 400** `{"error": "invalid_app_login"}`：`code` 格式不合法、已过期（超过 2 分钟）、已被兑换、`redirectUri` 与签发时不一致、或对应门户会话已撤销。

### 3.4 节点代码参考（Node.js）

```js
import crypto from 'node:crypto';

// 1. 构造跳转地址
export function buildUniHubLoginUrl({ unihubOrigin, appId, redirectUri }) {
  const state = crypto.randomBytes(24).toString('base64url');
  const url = new URL('/login', unihubOrigin);
  url.searchParams.set('app_id', appId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('state', state);
  return { url: url.toString(), state };
}

// 2. 服务端兑换 userId
export async function exchangeUniHubCode({ unihubOrigin, appId, clientSecret, code, redirectUri }) {
  const basic = Buffer.from(`${appId}:${clientSecret}`, 'utf8').toString('base64');
  const res = await fetch(new URL('/api/apps/login/exchange', unihubOrigin), {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ code, redirectUri }),
  });
  if (!res.ok) {
    throw new Error(`UniHub exchange failed: HTTP ${res.status}`);
  }
  return res.json(); // { userId, localUserId?, registrationEmail? }
}
```

### 3.5 用户授权撤销说明

每次登录交接都会记录在用户的 **「授权安全中心」**（`GET /api/me/authorized-apps`）。若用户在门户中点击撤销该应用授权（`DELETE /api/me/authorized-apps/:appId`），UniHub 会立即清除该用户针对此应用的所有未兑换授权码与资料共享授权。应用如需实时感知登出，建议结合自身会话过期策略引导用户重新走 `/login`。

### 3.6 存量系统老用户迁移（以 AgentWiki 为例）

若已有业务系统需要平滑切换至 UniHub 统一登录且保留老用户密码验证迁移能力，可参考 [AgentWiki 统一登录部署指南](../integrations/agentwiki/README.md) 与数据库迁移 `009_agentwiki_login.sql`：通过只读 PostgreSQL 密码校验函数核验老密码，自动完成 Logto 邮箱验证码建号并在 `agentwiki_login_bindings` 持久化映射，随后通过 `/api/apps/login/exchange` 返回 `localUserId`。

---

## 4. Web 应用门户业务交接（Handoff）

Web 应用无需自己实现收银台、支付回调或 API Key 管理界面，可通过 **UniHub Handoff** 将用户直接引导至 UniHub 门户完成 **购买会员/积分包**、**钱包充值** 或 **签发模型 API Key**，操作完成后页面会提供带原 `state` 的返回按钮送回应用。

### 4.1 入口与参数

将用户浏览器导航至：

```text
GET https://<UNIHUB_ORIGIN>/handoff?app_id=<APP_UUID>&redirect_uri=<ENCODED_URI>&action=<ACTION>&state=<STATE>[&sku_id=<SKU>&tier_id=<TIER>&intent=register&ref=<PARTNER_CODE>]
```

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `app_id` | 是 | 已启用的 UniHub 应用 UUID（例如独立 Token 服务应用 `LLMRouter` 为 `b4e9c210-6f3a-4d8e-9a12-7c5f80e319ab`、`APIRouter` 为 `c8d4e520-7a1b-4c9f-8e34-6b2d91f428cd`） |
| `redirect_uri` | 是 | 必须逐字匹配应用已登记的 `redirectUris` 白名单之一 |
| `action` | 是 | 交接动作，支持四个枚举值：<br>• `checkout`：跳转到 `/console/store`（锁定该应用的会员与积分商城）<br>• `recharge`：跳转到 `/console/wallet`（钱包与充值页）<br>• `issue_key`：跳转到 `/console/keys`（锁定该应用的模型 API Key 管理页）<br>• `models`：跳转到 `/console/models`（锁定该应用的同源模型目录与实时积分价格页） |
| `state` | 是 | 应用生成的防篡改上下文标识（非空，≤ 256 字节） |
| `sku_id` | 否 | 预选商品 SKU 标识（≤ 160 字节，用于商城定位） |
| `tier_id` | 否 | 预选套餐档位 ID（≤ 160 字节，用于商城高亮/定位） |
| `intent` | 否 | 传 `register` 时，若用户尚未登录 UniHub，将直接打开 `/register` 注册页（已登录用户则直接进入目标控制台页） |
| `ref` | 否 | 6–16 位字母数字分销邀请码（如 `UH7K9M2P`）；未登录时自动透传至 `/login` 或 `/register` 并写入 30 天归因 Cookie |

### 4.2 流转行为

1. 若参数合法但用户尚未登录 UniHub，`/handoff` 会自动 303 重定向到 `/login?return_to=/handoff?...`（或当 `intent=register` 时跳转 `/register?return_to=/handoff?...`，并自动附带合法的 `ref` 与 `product`），登录或注册完成后自动回到目标控制台页面。
2. 若用户已登录，直接 303 跳转至对应的控制台页面（`/console/store`、`/console/wallet`、`/console/keys` 或 `/console/models`）并保留交接上下文；交接顶栏支持在这四个关联页面之间一键切换而不丢失来源应用返回上下文。
3. 门户前端通过 `GET /api/handoff?<query>` 验证交接上下文并获取 `returnUrl`（即 `<redirect_uri>?state=<state>`）。用户在门户完成付款账户确认、充值、下单或签发 Key 后，点击返回即可回到应用并携带原 `state`。
4. 参数非法或应用未登记时返回 **HTTP 400** `{"error": "invalid_app_handoff"}`。

---

## 5. 原生桌面 / 客户端设备接入

对于桌面客户端或本地服务（如 SuperWagie / 犇马），无法安全内置 `clientSecret`。UniHub 提供基于 **pinned `appId`** 的完整设备 API 体系：客户端既可在自带窗口内使用 **原生 JSON 认证流（推荐）**，也可兼容旧版的 **设备码浏览器授权流**，登录成功后使用短期 Device Bearer Token 调用商店、结账、充值、共享资料、API Key 与账单活动接口。

### 5.1 服务端与客户端配置

- **UniHub 服务端**：通过环境变量 `UNIHUB_DEVICE_APP_ID` 绑定本部署默认的设备授权应用 UUID（中国区默认 `909e1319-20f9-492c-a659-5d3d24bdcf9a`；美区与私有部署须显式设为本库登记的应用 UUID）。如需允许多个已登记应用使用原生 JSON 认证流（`/api/device/native/*` 与 `/api/device/session`），可额外配置逗号分隔的应用 UUID 白名单 `UNIHUB_NATIVE_APP_IDS`（`UNIHUB_DEVICE_APP_ID` 始终自动包含在白名单中）。
- **客户端配置**：只需配置公开的 UniHub 根地址（例如 `OPENCHAMBER_UNIHUB_API_URL`）和与之完全一致的应用 UUID（例如 `OPENCHAMBER_UNIHUB_APP_ID`），**不需要** `clientSecret`。
- 所有原生认证与 `/api/device/*` 接口均采用纯 JSON 通信，**不设置**门户 Cookie，**不需要** CSRF Token。

---

### 5.2 方式 A（推荐）：原生 JSON 认证流（`/api/device/native/*`）

原生流由 UniHub 服务端代理完成 Logto Experience 交互、OIDC 授权码、PKCE、`state`、`nonce` 与 ID Token 签名校验，客户端只需渲染原生表单并处理返回状态机。

```mermaid
stateDiagram-v2
    [*] --> ProbeMethods: GET /api/device/native/methods
    ProbeMethods --> PasswordLogin: 密码登录 POST /native/login
    ProbeMethods --> CodeSend: 短信/邮箱验证码 POST /native/code/send
    ProbeMethods --> LegacyRegister: 用户名注册 POST /native/register

    CodeSend --> CodeVerify: POST /native/code/verify
    CodeVerify --> MFA: status = mfa_required
    CodeVerify --> AccountPick: status = account_required
    CodeVerify --> Issued: status = issued

    PasswordLogin --> MFA: status = mfa_required
    PasswordLogin --> AccountPick: status = account_required
    PasswordLogin --> Issued: status = issued

    MFA --> AccountPick: POST /native/mfa (多账户)
    MFA --> Issued: POST /native/mfa (单账户)

    AccountPick --> Issued: POST /native/authorize
    LegacyRegister --> PasswordLogin: 201 CREATED (loginRequired=true)
    Issued --> [*]
```

#### 1) 动态探测登录与注册能力

客户端在展示登录/注册界面前应先调用此接口，动态同步 Logto 当前启用的邮箱/手机号/密码/验证码方式与密码强度规则（服务端缓存 30 秒，后台调整无需重启）：

```http
GET /api/device/native/methods?appId=<APP_UUID>
```

响应示例（HTTP 200）：

```json
{
  "signIn": {
    "methods": [
      { "identifier": "email", "password": true, "verificationCode": true },
      { "identifier": "phone", "password": false, "verificationCode": true }
    ]
  },
  "signUp": {
    "enabled": true,
    "identifiers": ["email", "phone"],
    "password": true,
    "verify": true
  },
  "forgotPassword": {
    "email": true,
    "phone": true,
    "url": "https://unihub.example.com/forgot-password"
  },
  "passwordPolicy": {
    "minLength": 8,
    "maxLength": 256,
    "characterTypesMin": 2,
    "rejectSequences": true,
    "rejectPwned": true,
    "rejectUserInfo": true,
    "asciiPrintableOnly": true
  }
}
```

#### 2) 密码登录

```http
POST /api/device/native/login
Content-Type: application/json

{
  "appId": "<APP_UUID>",
  "identifierType": "email",
  "identifier": "user@example.com",
  "password": "StrongPassword123"
}
```

- 支持 `identifierType`：`email`、`phone`、`username`；为兼容旧客户端，也可省略 `identifierType` 与 `identifier` 而传 `username`（含 `@` 自动按邮箱处理，否则按用户名处理；`identifier` 与 `username` 不可同时传递）。
- 手机号规范化：中国区（`cn`）自动补齐 `86` 前缀，美区（`us`）自动补齐 `1` 前缀。

**三种成功返回（HTTP 200）：**
1. **单账户直接签发**（默认授予资料共享权限）：
   ```json
   {
     "status": "issued",
     "accessToken": "<43位 base64url 设备令牌>",
     "expiresAt": "2026-12-05T09:30:00.000Z"
   }
   ```
2. **多付款账户待选择**（个人 + 一个或多个企业账户）：
   ```json
   {
     "status": "account_required",
     "authorizationId": "<10分钟有效的一次性43位令牌>",
     "user": { "id": "<uuid>", "name": "林舟", "email": "user@example.com", "phone": "8613800138000" },
     "accounts": [
       { "id": "<uuid>", "name": "个人账户", "kind": "personal" },
       { "id": "<uuid>", "name": "星河科技", "kind": "enterprise" }
     ]
   }
   ```
3. **需要两步验证（MFA）**：
   ```json
   {
     "status": "mfa_required",
     "authorizationId": "<10分钟有效的一次性43位令牌>",
     "factors": ["Totp", "BackupCode"]
   }
   ```

#### 3) 邮箱 / 手机验证码登录与注册

**发送验证码：**

```http
POST /api/device/native/code/send
Content-Type: application/json

{
  "appId": "<APP_UUID>",
  "intent": "login",
  "identifierType": "phone",
  "identifier": "13800138000"
}
```

- `intent`：`login` 或 `register`。
- `identifierType`：`email` 或 `phone`。
- 成功返回 HTTP 200：
  ```json
  {
    "status": "verification_required",
    "verificationId": "<43位令牌>",
    "intent": "login",
    "identifierType": "phone",
    "identifier": "8613800138000",
    "requirePassword": false,
    "resendAfter": 60
  }
  ```

**重发验证码**（冷却时间 60 秒，未满返回 HTTP 429 `rate_limited` + `Retry-After`）：

```http
POST /api/device/native/code/resend
Content-Type: application/json

{
  "appId": "<APP_UUID>",
  "verificationId": "<43位令牌>"
}
```

**提交验证码完成登录或注册：**

```http
POST /api/device/native/code/verify
Content-Type: application/json

{
  "appId": "<APP_UUID>",
  "verificationId": "<43位令牌>",
  "code": "123456",
  "password": "仅当 requirePassword 为 true 时必填"
}
```

- 成功时与密码登录一致，按情况返回 `issued`、`account_required` 或 `mfa_required`。
- **密码策略重试保护**：注册时若验证码已核验通过但密码不符合策略，UniHub 返回 HTTP 422 `{"error": "invalid_password", "password_issues": [...], "codeVerified": true}`，并在服务端保留已验证状态；客户端**无需重发验证码**，直接以同一 `verificationId` 和新 `password` 再次调用 `/code/verify`（此时可省略 `code`）。

#### 3.1) 注册时可选互绑邮箱 / 手机号（避免同一人注册两个账号）

当 `GET /api/device/native/methods` 返回 `secondaryContactBinding.enabled === true` 时（例如 `byPrimary: { "phone": "email", "email": "phone" }`），客户端可在自身注册窗口中实现「手机注册时可选绑定邮箱、邮箱注册时可选绑定手机号」，在**创建账号前**校验冲突并将两者原子写入同一账号：

1. **开启可选互绑流程**：调用 `POST /api/device/native/code/send`（`intent: "register"`）或 `POST /api/device/native/code/verify` 时传入 `allowSecondaryBinding: true`（不传则保持向后兼容，直接完成注册并签发令牌）。
2. **主方式校验完成进入可选绑定步**：`/code/verify` 校验主验证码并暂存主联系方式与密码（此时立即校验主号码冲突与密码策略，但**尚未创建账号**），返回 HTTP 200：
   ```json
   {
     "status": "secondary_binding_optional",
     "bindingId": "<10分钟有效的43位令牌>",
     "primaryIdentifierType": "phone",
     "primaryIdentifier": "8613800138000",
     "secondaryIdentifierType": "email",
     "optional": true,
     "expiresAt": "2026-12-15T04:00:00.000Z"
   }
   ```
3. **分支 A — 用户选择绑定另一联系方式**：
   - 发送验证码：`POST /api/device/native/register/bind/send`，提交 `{ "appId": "<APP_UUID>", "bindingId": "<43位令牌>", "identifierType": "email", "identifier": "alice@example.com" }`（`identifierType` 可省略，默认取该流程的 `secondaryIdentifierType`；若该号码/邮箱已注册，直接返回 HTTP 409 `{"error": "identifier_already_in_use", "identifierType": "email"}`，不发送验证码且不建空壳账号）。
   - 重发验证码（60 秒冷却）：`POST /api/device/native/register/bind/resend`，提交 `{ "appId": "<APP_UUID>", "bindingId": "<43位令牌>" }`。
   - 核验并完成注册：`POST /api/device/native/register/bind/confirm`，提交 `{ "appId": "<APP_UUID>", "bindingId": "<43位令牌>", "code": "654321" }`。成功后原子创建包含邮箱和手机号的同一账号，并返回 `issued` 或 `account_required`。若此时发现另一联系方式已被占用，同样返回 HTTP 409 `identifier_already_in_use`（**仍未创建重复账号**，客户端可引导用户直接登录原账号、更换号码或跳过）。
4. **分支 B — 用户跳过绑定**：
   - 调用 `POST /api/device/native/register/bind/skip`，提交 `{ "appId": "<APP_UUID>", "bindingId": "<43位令牌>" }`，按主联系方式完成注册并返回 `issued` 或 `account_required`。

#### 4) 提交两步验证（MFA）

```http
POST /api/device/native/mfa
Content-Type: application/json

{
  "appId": "<APP_UUID>",
  "authorizationId": "<43位令牌>",
  "factor": "Totp",
  "code": "654321"
}
```

- `factor` 支持 `Totp` 和 `BackupCode`。
- 验证码错误返回 HTTP 422 `invalid_credentials`（可重试）；成功、过期或已消费后不可再用，需重新登录。成功后按付款账户数量返回 `issued` 或 `account_required`。

#### 5) 多账户授权确认

```http
POST /api/device/native/authorize
Content-Type: application/json

{
  "appId": "<APP_UUID>",
  "authorizationId": "<43位令牌>",
  "accountId": "<选中的个人或企业账户 UUID>",
  "shareProfile": true
}
```

- 服务端原子重新校验会话、应用状态与付款账户成员资格，返回 `{"status": "issued", "accessToken": "...", "expiresAt": "..."}`。
- `shareProfile`（布尔值必填）仅控制**本次设备**对统一用户头像和显示名的写入授权，不会撤销其他已授权设备的权限。

#### 6) 用户名 + 密码幂等注册（传统用户名模式）

当服务端启用了 `username` 注册方式时可用：

```http
POST /api/device/native/register
Content-Type: application/json

{
  "appId": "<APP_UUID>",
  "username": "linzhou",
  "password": "StrongPassword123",
  "email": "linzhou@example.com",
  "displayName": "林舟",
  "idempotencyKey": "<客户端生成的 UUID>"
}
```

- **HTTP 201**：`{"registrationId": "<uuid>", "status": "CREATED", "loginRequired": true}`，随后调用 `/api/device/native/login` 获取令牌。
- **HTTP 202**：`{"registrationId": "<uuid>", "status": "UNKNOWN", "loginRequired": false}`（上游超时或进程中断导致结果未明，不自动重发建号）。
- **幂等重放**：相同 `idempotencyKey` + 相同请求内容返回原状态与响应；已有记录可省略 `password` 免密查询结果；资料或密码不一致返回 **HTTP 409** `{"error": "idempotency_conflict"}`。新注册缺少 `password` 返回 **HTTP 400** `{"error": "platform_registration_password_required"}`。

#### 7) 原生流限流与密码细分错误码

- 限流：按真实 TCP 对端来源与 `appId` 限制 **30 次/分钟**，超限返回 HTTP 429 `{"error": "rate_limited", "retry_after": 60}` 及 `Retry-After` 头。
- 密码策略失败返回 HTTP 422 `{"error": "invalid_password", "password_issues": [...]}`，细分码包括：
  `too_short`、`too_long`、`letter_case_and_digit_required`、`control_character`、`repeated_character`、`sequential_character`、`pwned`、`contains_user_info`、`restricted_word`。

---

### 5.3 方式 B（兼容）：设备码浏览器授权流

适用于希望借助系统浏览器登录（复用已有浏览器会话或扫码）的客户端：

1. **发起设备请求**：
   ```http
   POST /api/device/start
   Content-Type: application/json

   { "appId": "<APP_UUID>", "intent": "login" }
   ```
   `intent` 可选 `login` 或 `register`。返回：
   ```json
   {
     "verificationUrl": "https://unihub.example.com/device/verify/<uuid>",
     "userCode": "ABCD-2345",
     "deviceCode": "<43位密钥，仅客户端本地保管>",
     "interval": 5,
     "expiresIn": 600
   }
   ```
   限流：每 TCP 对端 IP 每分钟 30 次，全库未完结请求上限 10,000 个，超限返回 HTTP 429 `{"error": "slow_down"}`（`Retry-After: 60`）。

2. **用户浏览器确认**：客户端展示 8 位 `userCode` 并在浏览器打开 `verificationUrl`。用户登录后输入设备码（连续输错 5 次自动终止请求）、选择付款账户、确认是否允许资料共享，点击“确认授权”。

3. **轮询换取设备令牌**：客户端按 `interval`（5 秒）轮询：
   ```http
   POST /api/device/token
   Content-Type: application/json

   { "appId": "<APP_UUID>", "deviceCode": "<43位密钥>" }
   ```
   - **HTTP 200**：`{"accessToken": "<43位令牌>", "expiresAt": "<ISO 8601 UTC>"}`（每个请求仅可兑换一次）。
   - **HTTP 400** `{"error": "authorization_pending"}`：用户尚未确认，继续按 `interval` 轮询。
   - **HTTP 429** `{"error": "slow_down"}`：轮询过快，按响应头 `Retry-After` 等待后再试。
   - **HTTP 400** `{"error": "expired_token"}` 或 `{"error": "access_denied"}`：过期、已兑换或用户拒绝，**必须终止轮询**。

---

### 5.4 设备会话、生命周期与退出

每个独立应用登记自己的 UUID。应用后端用设备令牌为用户登录、绑定设备或充值前，请调用 `GET /api/device/session?appId=<本应用 UUID>`，传入服务端配置的 UUID。仅接受 HTTP 200 且响应的 `appId` 与本应用相同的会话，再核对当前用户。其他应用签发的令牌或已撤销授权会被拒绝。未传此参数时保留旧响应，不能用来确认应用归属。

签发后的设备令牌最长有效 **8 小时**（同时受背后门户会话有效期约束）。以下所有 `/api/device/*` 接口均需携带请求头：

```http
Authorization: Bearer <accessToken>
```

> 门户内切换付款账户**不会**改变已授权设备绑定的 `accountId`。每次请求服务端均实时校验应用启用状态、门户会话、应用授权及账户成员资格；任一失效立即返回 **HTTP 401** `{"error": "invalid_token"}`。

- **读取当前设备会话**：`GET /api/device/session`
  ```json
  {
    "user": {
      "id": "<uuid>",
      "name": "林舟",
      "email": "user@example.com",
      "phone": "8613800138000"
    },
    "accountId": "<付款账户 UUID>",
    "accessTier": "paid",
    "usageMode": "paid",
    "provider": { "id": "superwagie", "name": "SuperWagie" },
    "expiresAt": "2026-12-05T09:30:00.000Z"
  }
  ```
  - 当绑定的企业成员类型为免费成员时，返回 `accessTier: "free"`、`usageMode: "included"`（客户端据此启用内置免费额度，**不应**尝试创建企业模型 Key）。
- **退出当前设备**：`POST /api/device/logout`（成功返回 **HTTP 204**，立即吊销该设备 Bearer）。

---

### 5.5 设备端商店、结账、套餐升级与扫码充值

#### 1) 拉取商店与账户全景

```http
GET /api/device/store
Authorization: Bearer <accessToken>
```

一次性返回当前付款账户在该应用下的：
- `account`（含企业成员实时 `canPurchase`）、`user`、`appId`、`provider`、`currency`
- `catalog`：`{ versionId, cards }`（当前生效版本的商品卡片快照）
- `wallet`：可用现金余额（`availableMinor`）与欠款/冻结状态
- `credits`：`{ availableUnits, heldUnits }`（百万分之一积分单位字符串）
- `memberships`：当前与历史订阅列表（含 `tierId`、`seatCount`、`autoRenew`、`periodEnd`、`billingCycle`）
- `orders`：最近 100 笔商品订单及发放状态（`fulfilled` / `pending` / `review`）
- `providers`：当前已启用且支持扫码支付的渠道列表（如 `["wechat", "alipay"]`）
- `topups`：最近 100 笔设备充值单
- `errors`：部分子区块读取失败时列出区块名，避免整页不可用

#### 2) 结账购买 / 个人套餐升级报价与下单

统一入口：`POST /api/device/checkout`

- **普通购买（会员、企业席位或积分包）**：
  ```json
  {
    "versionId": "<catalog.versionId>",
    "tierId": "pro_monthly",
    "quantity": 1,
    "autoRenew": true,
    "idempotencyKey": "<UUID>"
  }
  ```
  `autoRenew: true` 选用连续订阅价，省略或 `false` 选用普通售价。重试时须复用同一 `idempotencyKey` 与完全一致的购买参数（新下单返回 **HTTP 201**，幂等重放返回 **HTTP 200**）。

- **个人套餐升级第 1 步 — 查询升级报价**：
  ```json
  {
    "operation": "quote",
    "versionId": "<catalog.versionId>",
    "tierId": "max_yearly",
    "autoRenew": true
  }
  ```
  返回：
  ```json
  {
    "quote": {
      "oldSubscriptionId": "<uuid>",
      "estimatedReturnMinor": "2800",
      "priceMinor": "67200"
    }
  }
  ```
  若商品版本已切换，返回 HTTP 409 `{"error": "offer_changed"}`，客户端应重新拉取 `/api/device/store`。

- **个人套餐升级第 2 步 — 提交升级**：
  ```json
  {
    "versionId": "<catalog.versionId>",
    "tierId": "max_yearly",
    "autoRenew": true,
    "idempotencyKey": "<UUID>",
    "upgrade": {
      "oldSubscriptionId": "<quote.oldSubscriptionId>",
      "estimatedReturnMinor": "2800"
    }
  }
  ```
  下单成功返回 `{ "order": { "id", "orderNo", "status", "paidMinor" } }`。若钱包余额不足返回 **HTTP 402** `{"error": "insufficient_funds", ...}`，客户端可引导用户走下方扫码充值流程。

- **管理订阅自动续费**：
  ```http
  PUT /api/device/subscriptions/:subscriptionId/auto-renew
  Authorization: Bearer <accessToken>
  Content-Type: application/json

  { "autoRenew": false, "authorizedPriceMinor": null }
  ```

#### 3) 设备端扫码充值

- **发起充值并获取收款二维码**：
  ```http
  POST /api/device/topups
  Authorization: Bearer <accessToken>
  Content-Type: application/json

  {
    "provider": "wechat",
    "amountMinor": "10000",
    "idempotencyKey": "<UUID>"
  }
  ```
  - `provider` 支持 `wechat` 或 `alipay`，`amountMinor` 为最小货币单位（如人民币“分”，`10000` 表示 ¥100.00）。
  - 返回支付单与 `checkoutSession: { kind: "qrcode", provider, codeUrl, expiresAt }`，客户端将 `codeUrl` 渲染为二维码供用户扫码。
- **轮询充值状态**：`GET /api/device/topups/:id`，当 `status` 变为 `paid` 时钱包余额已实时入账，可继续结账。

---

### 5.6 设备端共享用户资料、头像与邮箱/手机号同号绑定

UniHub 维护跨应用的统一用户显示名、头像以及同一账号下的邮箱与手机号绑定（`profile_version` 递增；绑定后用户可使用邮箱或手机号任意方式登录同一 UniHub 账号）：

| 接口 | 说明 |
| --- | --- |
| `GET /api/device/profile` | 返回 `{ id, name, email, phone, displayName, avatarAvailable, version, canEditProfile }` |
| `PATCH /api/device/profile` | 修改显示名，仅接受 `{"displayName": "..."}`（≤ 80 字符）。需设备授权时勾选 `shareProfile: true`，否则返回 403 `profile_sharing_required`。 |
| `GET /api/device/profile/avatar` | 返回头像二进制图片（`image/png` 或 `image/jpeg`，`Cache-Control: private, no-store`）；未设置返回 404 `avatar_not_found`。 |
| `PUT /api/device/profile/avatar` | 上传头像：`{"contentType": "image/png" \| "image/jpeg", "dataBase64": "..."}`。原始字节 ≤ 512 KiB、像素 ≤ 4096×4096，服务端自动按 EXIF 旋转并归一化为 `256×256` sRGB PNG。需 `shareProfile` 权限。 |
| `DELETE /api/device/profile/avatar` | 清除头像（需 `shareProfile` 权限）。 |
| `GET /api/device/profile/contact/options` | 返回 `{ email: { value, bound }, phone: { value, masked, bound }, verificationMethods, currentEmail, currentPhoneMasked, canEditProfile }`。 |
| `POST /api/device/profile/contact/verify-identity/send-code` | 第 1 步（可选）：提交 `{"channel": "email" \| "phone", "flowId"?: "..."}` 向当前已绑定渠道下发身份核验验证码（需 `shareProfile` 权限，60 秒重发冷却）。 |
| `POST /api/device/profile/contact/verify-identity` | 第 1 步：提交 `{"method": "password", "password": "..."}` 或 `{"method": "code", "flowId": "...", "code": "123456"}`（若触发两步验证返回 `status: "mfa_required"`，再提交 `{"method": "mfa", "flowId", "factor", "code"}`），通过后返回 `{ status: "identity_verified", flowId, expiresAt }`（10 分钟有效）。 |
| `POST /api/device/profile/contact/bind/send-code` | 第 2 步：提交 `{"flowId": "...", "identifierType": "email" \| "phone", "identifier": "..."}` 向新邮箱/手机号发送验证码；若已被其他账号注册返回 `409 identifier_already_in_use`（同一目标 60 秒冷却、更换目标 10 秒冷却）。 |
| `POST /api/device/profile/contact/bind/confirm` | 第 2 步确认：提交 `{"flowId": "...", "code": "123456"}`，校验成功后将新邮箱或手机号绑定至当前同一账号并返回最新用户资料（含 `canEditProfile: true`）。 |

**客户端调用要点与错误恢复**：
- **与注册期互绑的区别**：注册期可选绑定（第 5.1 节 `/api/device/native/register/bind/*`）发生在**建号前**、无需 Bearer Token；本节 `/api/device/profile/contact/*` 用于**已登录后**在应用个人资料/账号设置页补绑或换绑邮箱与手机号，需携带 `Authorization: Bearer <accessToken>` 且授权时已勾选 `shareProfile: true`。
- **常见错误码处理**：
  - `401 identity_verification_expired` / `401 oidc_token_expired` / `409 flow_expired`：第 1 步身份核验已超时或凭证失效，客户端应重置回第 1 步重新核验本人身份（密码或原邮箱/手机验证码）。
  - `403 profile_sharing_required`：当前设备令牌未开启 `shareProfile` 资料共享权限，不可修改联系方式。
  - `409 identifier_already_in_use`：新邮箱或手机号已被其他 UniHub 账号绑定，提示用户更换号码或直接登录原账号（`flowId` 仍保持在已核验状态，可直接重发其他新号码的验证码）。
  - `409 identifier_unchanged`：输入与当前账号已绑定邮箱/手机号一致。
  - `422 invalid_credentials` / `422 invalid_verification_code` / `422 verification_code_expired` / `422 invalid_identifier`：表单行内展示 `message` 供用户修改重试。
  - `429 rate_limited`：响应附带 `retry_after`（秒）与 `Retry-After` 头，按倒计时限制重发。
  - `503 contact_binding_unavailable`：服务端 Logto Account API 未开启，引导用户联系管理员。
- **Web 门户深链**：若应用选择跳转至 UniHub 门户完成绑定，可直接打开 `/console/profile?bind=email` 或 `/console/profile?bind=phone` 自动展开对应绑定面板。

---

### 5.7 设备端 API Key 管理与调用账单

- **列出当前用户在该应用与付款账户下的模型 Key**：`GET /api/device/keys`
- **创建模型 Key**：`POST /api/device/keys`（请求体可选 `{"name": "My Desktop Key"}`）→ **HTTP 201** 返回 `{ key, plaintextKey }`（`plaintextKey` 为 `uh_live_...`，**仅创建或轮换时返回一次**）。
- **轮换模型 Key**：`POST /api/device/keys/:keyId/rotate` → 吊销旧 Key 并返回新 `{ key, plaintextKey, rotatedFromId }`。
- **吊销模型 Key**：`DELETE /api/device/keys/:keyId` → **HTTP 204**。
- **查询真实调用与账单汇总**：`GET /api/device/activity` → 返回当前 `accountId + appId + userId` 范围内的调用预扣/结算记录（最多 200 条，`usage` 已扁平化为标量键值）、对应积分流水，以及现金 `charged` / `spent` / `toppedUp` 汇总。

---

## 6. 统一 AI 模型网关接入（`/v1/*`）

无论通过门户（`/console/keys`）还是设备接口（`/api/device/keys`）创建的模型 API Key（`uh_live_...`），均可直接访问 UniHub 品牌的云端模型网关（由万流 / LLMRouter 计费桥承载）。

### 6.1 动态获取网关地址与鉴权

- 可通过公开无鉴权接口获取当前部署的对外模型网关根地址：
  ```http
  GET https://<UNIHUB_ORIGIN>/api/public/gateway-endpoint
  ```
  返回：`{ "origin": "https://llmrouter.example.com" }`（`Cache-Control: no-store`）。
- 所有模型请求在 Header 中携带：
  - `Authorization: Bearer uh_live_<your_key>`（必填）
  - `X-Request-Id: <client_unique_id>`（**强烈建议**：客户端重试同一逻辑请求时复用同一 `X-Request-Id`，防止重复预扣）

### 6.2 查询可用模型目录（同源过滤）

```bash
curl -s https://<GATEWAY_ORIGIN>/v1/models \
  -H "Authorization: Bearer uh_live_your_key"
```

网关实时向 UniHub 校验该 Key 绑定的 `appId + accountId + userId + region + currency`，返回**当前已发布售价版本**与**网关当前可用可计量路由**的交集。响应除标准 OpenAI `data[]`（含 `id`、`owned_by` 对应产品 provider ID、`operations`、`input_modalities`、`pricing`、`routes`）外，还附带 `app`、`accountKind`、`region`、`currency`、`pricingVersionId` 与 `pricingVersionCode`。

### 6.3 支持的云端 `/v1/*` 接口全表

| 能力类别 | 方法与路径 | 默认/代表模型（CN 区） | 计量口径与输入约束 |
| --- | --- | --- | --- |
| **对话补全** | `POST /v1/chat/completions`<br>`POST /v1/completions`<br>`POST /v1/responses` | `deepseek-flash`、`deepseek-v4-pro`、`kimi-k3.1-pro`、`kimi-k2.7-code`、`glm-5.3-flash`、`qwen3.8-max` 等 | 按输入/缓存命中/输出 Token（或原生实扣额度）结算；支持流式 SSE。 |
| **文本向量** | `POST /v1/embeddings`<br>`POST /compatible-mode/v1/embeddings` | `text-embedding-v4` | 按官方返回输入 1K tokens 计量。 |
| **语义重排序** | `POST /v1/rerank`<br>`POST /api/v1/services/rerank/text-rerank/text-rerank` | `gte-rerank-v2` | 按官方输入计费用量（1K tokens）计量，不计排序条数。 |
| **图像生成** | `POST /v1/images/generations` | `doubao-seedream-5-5-261028` | 按实际成功生成张数结算；`n` 须在 **1–8** 之间，不支持无上限连续生图。 |
| **多模态向量** | `POST /v1/multimodal/embeddings`<br>`POST /api/v1/services/embeddings/multimodal-embedding/multimodal-embedding` | `qwen3-vl-embedding` | 区分文本与视觉 Token 计量；仅接受本地可解码的 PNG/JPEG/GIF `data:` URL（单图 64–2048 px），拒绝不可定界的远程图片 URL 或视频。 |
| **语音合成 (TTS)** | `POST /v1/audio/speech`<br>`POST /v1/native/bailian/audio/speech` | `qwen3-tts-flash` | 支持 OpenAI 兼容参数（标准 OpenAI 音色自动映射默认音色）与百炼原生参数。 |
| **语音识别 (ASR)** | `POST /v1/audio/transcriptions` | `qwen3-asr-flash` | `multipart/form-data` 上传音频（WAV/MP3/OGG/FLAC），请求体 ≤ 25 MiB，时长 ≤ 3600 秒。 |
| **文档解析 (OCR)** | `POST /v1/ocr/parse`（JSON）<br>`POST /v1/ocr`（JSON 或 Multipart）<br>`GET /v1/ocr/{taskId}` | `PaddleOCR-VL-1.8` | • JSON 模式：`document` 为 PDF/PNG/JPEG 的 Base64 `data:` URL，必填实际 `pages`（≤ 100），请求体 ≤ 4 MiB。<br>• Multipart 模式：上传 PDF/PNG/JPEG 文件（≤ 32 MiB），自动校验页数并支持按 `taskId` 轮询结果。<br>按成功解析页数结算。 |
| **异步视频生成** | `POST /v1/videos`<br>`GET /v1/videos/{id}`<br>`GET /v1/videos/{id}/content` | `wan3.0-video`、`wan3.0-video-prime`、`doubao-seedance-2-5-260628`、`doubao-seedance-2-5-flash-261115` | • 提交 JSON：`model`、`prompt`、可选 `seconds`（4–30 秒）与 `size`（480p / 720p / 支持的 1080p），返回 **HTTP 202** 与任务 `id`。<br>• 用原 Key 轮询 `GET /v1/videos/{id}`，完成后通过 `content_url`（`/v1/videos/{id}/content`）读取视频。 |

### 6.4 典型调用示例

**Chat Completions（OpenAI SDK 兼容）：**

```bash
curl -s https://<GATEWAY_ORIGIN>/v1/chat/completions \
  -H "Authorization: Bearer uh_live_your_key" \
  -H "X-Request-Id: req-20261205-0001" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "deepseek-flash",
    "messages": [{"role": "user", "content": "用三句话总结 UniHub 的双层计价机制"}],
    "max_tokens": 512
  }'
```

**OCR 文档解析（JSON Base64 模式）：**

```bash
curl -s https://<GATEWAY_ORIGIN>/v1/ocr/parse \
  -H "Authorization: Bearer uh_live_your_key" \
  -H "X-Request-Id: ocr-20261205-0001" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "PaddleOCR-VL-1.8",
    "pages": 2,
    "document": "data:application/pdf;base64,<BASE64_DATA>"
  }'
```

**异步视频生成与结果轮询：**

```bash
# 1. 提交任务（返回 HTTP 202 及任务 id）
curl -s -X POST https://<GATEWAY_ORIGIN>/v1/videos \
  -H "Authorization: Bearer uh_live_your_key" \
  -H "X-Request-Id: vid-20261205-0001" \
  -H "Content-Type: application/json" \
  -d '{"model":"wan3.0-video","prompt":"晨雾中的高山湖泊延时摄影","seconds":5,"size":"720p"}'

# 2. 轮询状态（completed 后返回 content_url）
curl -s https://<GATEWAY_ORIGIN>/v1/videos/<VIDEO_ID> \
  -H "Authorization: Bearer uh_live_your_key"

# 3. 使用同一 Key 下载成品视频
curl -L -o output.mp4 https://<GATEWAY_ORIGIN>/v1/videos/<VIDEO_ID>/content \
  -H "Authorization: Bearer uh_live_your_key"
```

### 6.5 两层计价与预扣结算保障

- **第一层（网关基础金额）**：网关根据官方计费口径和渠道倍率计算基础金额（`baseAmount`）。
- **第二层（UniHub 应扣积分）**：按授权时刻生效的不可变售价版本计算：
  `应扣积分 = 换算本区币种(baseAmount) × unihubMultiplier × creditsPerCurrency`
- **高精度账本**：积分账本以 **1 积分 = 1,000,000 账本单位（`LEDGER_UNITS_PER_CREDIT`）** 整数记账。预扣时向上取整一次，结算时按实耗四舍五入，杜绝小额调用精度归零。
- **严禁静默截断**：若积分不足以覆盖请求上限，直接返回 HTTP 402 `insufficient_credits`，绝不私自缩减 `max_tokens`。
- **超额封顶保护**：若可核验的实际用量意外超过预扣上限，用户侧仅按 `min(实耗, 已授权预扣)` 结算，差额由平台差异账记录，不产生负余额或跨期追扣。
- **扣费顺序**：按积分批次到期时间从早到晚扣减（同到期日优先 `plan_base` → `credit_pack` → 其他）。

---

## 7. 企业账户、席位与免费/付费成员模型

应用在处理企业用户时，需清晰理解以下隔离与权限语义：

1. **现金与积分归属**：现金按**付款账户**归属（同一账户的现金可在本区多个应用下消费），积分与订阅按**付款账户 + 应用**独立归属。企业积分进入该企业在对应应用的共享池。
2. **按应用分配席位（Per-App Seat）**：
   - 所有企业成员（包括 `owner` 和 `admin`）要为某应用签发模型 API Key、轮换 Key 或调用付费模型路由，均须持有**该应用有效订阅下的席位**（否则返回 403 `app_seat_required`）。
   - 企业 `owner` 与具备 `canPurchase` 权限的 `admin` 可以在尚未持有席位时为企业购买首批席位；普通 `member` 购买商品需同时具备 `canPurchase` 与有效席位。
   - 撤销应用 A 的席位不影响该成员在应用 B 的席位。
3. **免费成员 vs 付费成员（`accessTier`）**：
   - 企业管理员可在成员列表或生成邀请链接时将成员设为 `free` 或 `paid`（默认 `paid`）。
   - **免费成员**不占用付费席位，禁止签发、轮换或使用企业模型 API Key（返回 403 `free_member_token_not_allowed`）。成员被降级为 `free` 时，其既有应用席位立即释放、名下活跃企业模型 Key 立即吊销。
   - 客户端调用 `GET /api/device/session` 会收到 `accessTier: "free"` 与 `usageMode: "included"`，据此切换为应用内置免费模式，无需引导用户创建企业模型 Key。
4. **成员周期消费上限**：企业管理员可通过 `PUT /api/accounts/:accountId/apps/:appId/members/:userId/limit` 为成员设置单个订阅周期的积分上限，触达后模型调用返回 409 `member_cycle_limit`。
5. **多层分组与邀请链接**：企业支持无限层级自定义分组（`/api/accounts/:accountId/groups`）和带邀请人预览的一次性邀请链接（`/invite/:token`）。

---

## 8. 全生态分销合伙人归因接入规范

UniHub 对接入生态的**所有产品**（Web SaaS 应用、桌面/本地原生客户端、设备码客户端及门户钱包）实施统一的**分销合伙人返佣策略**。接入产品只需在**新用户注册环节**支持透传或填写 8 位分销码，后续计佣、冻结解冻、退费冲正与提现结算均由 UniHub 账本自动完成。

### 8.1 核心业务边界（全生态统一执行）

1. **仅限新用户首次注册唯一绑定**：
   - 分销推荐关系（`affiliate_referrals`）**仅在全新用户完成注册建号时一次性写入**，绑定后终身不可更改。
   - **老用户永不补绑**：已注册的存量用户后续登录、充值或结账时即使携带分销链接/分销码，系统也不会建立或覆盖绑定；存量系统老账号迁移建号（如 `wikiProof`）同样不触发新客绑定；禁止自推自买（`partner.user_id === referred_user_id`）。
   - **前置校验防误填**：注册时若用户手工填写了不存在或已停用的分销码，UniHub 会在发码/建号前直接返回 **HTTP 422** `{"error": "invalid_referral_code"}`，提示用户修正或留空，避免白白浪费唯一一次新客绑定机会。
2. **长期 10% 个人现金自充返佣（不接受代充）**：
   - 绑定成功后，该用户未来在 **UniHub 门户及所有接入产品** 中对其 **个人账户（`accounts.kind = 'personal'` 且 `owner_id = initiator_user_id`）** 发起的所有现金充值，统一按实付金额 **10%（向下取整到分）** 为合伙人计佣，并在合伙人后台标记具体来源产品（`sourceAppName`）。
   - 企业账户充值、他人代充等非本人个人账户充值不计佣。
3. **7 天冻结期与全链路退费扣回**：
   - 充值到账立即生成 `pending` 佣金（冻结 7 天），满 7 天且无处理中退款后由后台 Worker 自动解冻转入可提现余额（满 `¥50.00` 可申请微信/支付宝提现）。
   - 发生全额/部分退款或拒付时，冻结期内直接扣减待解冻佣金；已解冻则扣减可提现余额，不足部分记入 `arrears_minor`（退费待抵扣欠款）由后续新解冻佣金自动冲抵，同时自动拦截待打款提现单。

### 8.2 Web 应用接入方式（SSO 登录/注册交接）

1. **合伙人产品专属短链**：合伙人可在 UniHub 后台（`/console/partner`）直接生成任意已启用应用的专属推广短链：
   ```text
   https://<UNIHUB_ORIGIN>/r/<8位分销码>?app=<APP_UUID>
   ```
   用户访问后，UniHub 自动种下 30 天 HMAC 签名的 `HttpOnly` 归因 Cookie（`unihub_ref`），并在注册页展示「完成注册即可通行『应用名』及归一（UniHub）全系生态应用」。
2. **应用自有落地页 `?ref=` 透传**：若推广链接直接指向接入应用自身域名（如 `https://app.example.com/?ref=UH7K9M2P`），应用前端/后端在构造第 3.1 节的 UniHub `/login` 或 `/register` 跳转 URL 时，只需原样附加 `ref` 参数：
   ```text
   GET https://<UNIHUB_ORIGIN>/login?app_id=<APP_UUID>&redirect_uri=<ENCODED_URI>&state=<STATE>&ref=UH7K9M2P
   ```
   - UniHub 打开 `/login` 时会自动写入 `unihub_ref` 签名 Cookie，并在「还没有账号？注册」切换链接中保留 `ref=UH7K9M2P`；若老用户直接登录则自动忽略，若新用户切换注册则自动预填并完成永久归因。

### 8.3 原生桌面 / 客户端接入方式（`/api/device/native/*` 与 `/api/device/start`）

使用原生 JSON 认证流的客户端（如 SuperWagie、AgentWiki、招投标信息查询等），在**注册界面**提供选填的「邀请码 / 分销码（选填，仅新用户注册可绑定）」输入框（**登录界面不展示**）：

1. **URL `?ref=` 自动捕获（Web/混合客户端推荐）**：应用启动时读取 `new URLSearchParams(window.location.search).get('ref')`，规范化为大写字母数字（最长 16 位）后暂存至 `sessionStorage`，打开注册弹窗时自动预填。
2. **邮箱/手机验证码注册透传 `referralCode`**：
   - 在 `POST /api/device/native/code/send`（当 `intent: "register"` 时）与 `POST /api/device/native/code/verify` 请求体中传入可选字段 `referralCode`：
     ```json
     {
       "appId": "<APP_UUID>",
       "intent": "register",
       "identifierType": "phone",
       "identifier": "13800138000",
       "referralCode": "UH7K9M2P"
     }
     ```
   - 若分销码无效，`/code/send` 立即返回 **HTTP 422** `{"error": "invalid_referral_code"}`，客户端应提示「分销码无效或不存在，请核对后重试（如无分销码可清空）」。
3. **用户名+密码注册透传 `referralCode`**：`POST /api/device/native/register` 请求体同样支持可选字段 `referralCode`（无效返回 422 `invalid_referral_code`）。
4. **传统设备码浏览器流**：`POST /api/device/start` 在 `intent: "register"` 时支持传入可选 `referralCode`，返回的 `verificationUrl` 会携带 `?ref=<CODE>` 引导浏览器注册归因。
5. **充值零改造**：客户端现有的 `POST /api/device/topups` 扫码充值与 Web `/handoff?action=recharge` 无需任何接口改动，支付回调入账时自动按绑定关系计佣并记录来源应用。

---

## 9. 常见错误码与联调自检清单

### 9.1 常见 HTTP 状态码与 `error` 码对照

| 分类 | HTTP 状态 | `error` 码 | 含义与建议处理 |
| --- | --- | --- | --- |
| **Web 登录 / Handoff** | `400` | `invalid_app_login` | `app_id`/`redirect_uri`/`state` 不匹配、授权码过期（>2 分钟）或已被使用 |
| | `401` | `invalid_app_login` | Basic Auth 应用 ID 或 `clientSecret` 错误、应用已停用 |
| | `400` | `invalid_app_handoff` | `/handoff` 的 `action`、`redirect_uri` 或参数不合法 |
| **原生设备认证** | `401` | `invalid_credentials` | 账号或密码错误 |
| | `422` | `invalid_password` | 密码不满足策略（查看 `password_issues[]`；若 `codeVerified: true` 可直接重填密码） |
| | `422` | `invalid_verification_code` / `verification_code_expired` | 邮箱或短信验证码错误 / 已过期 |
| | `422` | `invalid_referral_code` | 新用户注册填写的 8 位分销码格式无效、不存在或合伙人已停用（提示核对或留空） |
| | `409` | `registration_conflict` | 用户名、邮箱或手机号已被注册 |
| | `409` | `idempotency_conflict` | 同一 `idempotencyKey` 提交了不一致的注册资料或密码 |
| | `409` | `interaction_required` | `authorizationId` / `verificationId` 已过期、已消费或交互状态失效，须重新发起流程 |
| | `429` | `rate_limited` | 触发限流或验证码重发冷却，按 `retry_after` 秒 / `Retry-After` 头等待 |
| **设备码流** | `400` | `authorization_pending` | 等待用户浏览器确认，按 `interval` 继续轮询 |
| | `429` | `slow_down` | 轮询过快或发起超限，遵守 `Retry-After` |
| | `400` | `expired_token` / `access_denied` | 流程已过期、已兑换或被拒绝，立即停止轮询 |
| **设备 Bearer / 资料** | `401` | `invalid_token` | 设备令牌无效、已过期（>8 小时）、门户退出或授权已被撤销，引导重新登录 |
| | `403` | `profile_sharing_required` | 该设备未获 `shareProfile` 写权限，不可修改统一昵称或头像 |
| **商店 / 结账 / 充值** | `402` | `insufficient_funds` | 钱包现金余额不足，跳转充值或调用 `/api/device/topups` |
| | `409` | `offer_changed` | 商品版本已变更，重新拉取 `/api/device/store` 后重试报价与下单 |
| | `503` | `payment_provider_unconfigured` | 对应支付渠道未配置商户/扫码参数 |
| **模型网关调用** | `401` | `invalid_api_key` | 模型 Key 格式错误、不存在或已被吊销 |
| | `400` | `region_currency_mismatch` | Key 所属账区/币种与当前网关部署不匹配 |
| | `402` | `insufficient_credits` | 应用积分池不足以覆盖当前请求预扣上限，提示购买积分包或续费会员 |
| | `403` | `app_seat_required` | 企业成员缺少该应用的有效付费席位 |
| | `403` | `free_member_token_not_allowed` | 企业免费成员禁止使用或签发企业模型 API Key |
| | `403` | `route_not_allowed` / `unsupported_billable_endpoint` | 所选模型未对该应用/账户类型发布，或请求路径不受支持 |
| | `409` | `member_cycle_limit` | 企业成员达到当期订阅周期个人消费上限 |
| | `429` | `gateway_receipt_rate_limited` | 网关回执查询受限，按 `Retry-After` 退避重试 |

### 9.2 上线前接入自检清单

- [ ] **应用登记与白名单**：生产环境 `redirectUris` 全部使用 HTTPS，未遗留测试回环地址（如无必要），`clientSecret` 仅保存在后端密钥管理中。
- [ ] **防 CSRF 与防重放**：Web 登录回调严格校验并作废 `state`；设备端下单、充值、注册均生成并持久化独立 UUID `idempotencyKey`。
- [ ] **双区隔离校验**：确认 `UNIHUB_ORIGIN`、`appId` 与模型网关域名同属 `cn/CNY` 或 `us/USD`。
- [ ] **商品与模型目录已发布**：在运营后台已为目标应用的 `personal` 和 `enterprise` 分别发布商品卡与模型路由售价版本。
- [ ] **多账户与企业场景**：验证个人账户、企业付费成员（有席位/无席位）、企业免费成员（`accessTier: "free"`）、余额/积分不足（402）和授权撤销（401）五类核心边界场景。
- [ ] **幂等与重试**：模型网关调用携带 `X-Request-Id`，长耗时 OCR / 异步视频实现客户端轮询与断线续查。

## 数据分析与终端监测

在 UniHub「接入应用管理」进入该应用的「监测设置」。使用本应用的应用 ID 和公开写入码。网站、应用和设备视图分别使用 `/admin/apps/<appId>/analytics`、`?view=app` 和 `?view=devices`。管理接口仍要求绑定分析子系统的平台管理员身份。

- 网站使用 `web` 和匿名计数模式。浏览页面上报 `page_viewed`，页面类别按预设事件统计，可见停留时间分为不足 10 秒、10 至 60 秒、至少 60 秒。不发送完整 URL。匿名批次不计算独立访客和留存。
- 应用使用 `macos`、`windows`、`linux`、`ios`、`android` 或 `webapp`。每个安装保存独立随机 UUID v4。允许 `app_started` 和 `app_foreground` 后，每次启动调用一次 `monitor.track('app_started')`。每次转入后台时用单调时钟计算本次可见整秒数并调用 `monitor.foreground(seconds)`。使用 SDK 自带的低频队列，退出时尽力发送。禁止在心跳、自动重连和回到前台时重复计启动。直接使用事件接口时，仅 `app_foreground` 可在事件的 id、name、at 外增加 seconds，范围 1 至 86400，at 为时段结束时的毫秒时间戳。
- 设备通过已认证状态接口更新最后在线时间、平台、版本和异常码。ESP32 的 version 表示固件版本。近 90 天有记录的设备中，近 15 分钟有状态上报就按在线展示，其余按离线展示。休眠和禁用后台联网会影响判断。网站巡检、公开行为上报均不能写入设备状态。

使用北京时间自然日。激活按首次收到启动事件的安装标识计算，无法追溯未采集的历史安装。DAU 和 MAU 分别统计今天、截至今天近 30 天内有客户端事件的不同安装标识。留存取首次启动后第 1、7、30 天仍有客户端事件的比例，分母仅含对应日期已结束的激活安装。版本分布按期内最后一次客户端事件统计。前台时长按时段结束日累计，突然退出可能漏报。账号授权、设备心跳、网关及固件动作均不替代应用启动。

应用行为支持 7、30、90 天查询，按应用、设置版本、视图、日期、时段和漏斗步骤缓存至多 60 秒。设备视图按应用读取采集器快照，不查询 PostHog。发布时先更新采集器，再更新管理站，最后在目标应用启用事件并升级客户端。
