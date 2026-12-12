# UniHub

面向终端用户和接入应用的统一账户、计费与模型权限控制面。提供同域 Logto 身份认证（邮箱/手机号验证码、密码、MFA）、Web 应用登录与业务交接（Handoff）、原生桌面/设备客户端认证与商店支付、个人和企业多账户体系、版本化商品与模型定价，以及面向万流（LLMRouter）统一 API Key 的预扣结算账本。

## 文档导航

| 文档 | 适用读者 | 说明 |
| --- | --- | --- |
| [**应用接入指南**](docs/app-integration.md) | 接入应用开发者 | **推荐首选**：Web 应用统一登录、门户业务交接（Handoff）、原生桌面/设备客户端接入、统一 AI 模型网关 `/v1/*` 调用、企业席位与错误码全指南 |
| [**HTTP API 参考手册**](docs/api-reference.md) | 后端与全栈开发者 | 全量公开、设备、门户、模型网关、运营管理与内网计费协议接口速查表 |
| [开源集成实施方案](docs/architecture.md) | 架构师与运维 | UniHub + Logto OSS + 新 LLMRouter + Lago OSS 总体边界、双层计价、预扣状态机与双区隔离设计 |
| [架构设计说明与评审指引](docs/architecture-rationale.md) | 架构评审 | 关键技术决策背景与取舍说明 |
| [LLMRouter 计量目录对接](docs/llmrouter-route-catalog.md) | 网关与运营 | 万流计费桥只读计量目录协议与首版定价发布验收 |
| [后台 API 评估](docs/integration-api-assessment.md) | 网关与计费开发 | Logto / Lago / LLMRouter 接口评估与多路由计量口径核验 |
| 子系统部署说明 | 运维人员 | [Logto 同域登录与阿里云短信](integrations/logto/README.md) · [万流计费桥与模型版本](integrations/wanliu/README.md) · [管理后台入口](integrations/admin-portals/README.md) · [AgentWiki 老用户迁移](integrations/agentwiki/README.md) |

---

## 本地运行

1. 使用 Node.js 24 或更新版本运行 `npm ci`（前端在 `web/` 目录运行 `npm ci` 并回到根目录执行 `npm run build:web`）。准备一个 PostgreSQL 数据库及有权建表的部署账户。
2. 在 Logto 创建传统 Web 应用，登记 `http://127.0.0.1:14000/auth/callback` 为回调地址，登记 `http://127.0.0.1:14000/` 为退出返回地址。
3. 将 `.env.example` 复制为 `.env`，填写 Logto 应用凭据和 `DATABASE_URL`。运行 `node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('base64url'))"` 生成 `UNIHUB_SESSION_KEY`。
4. 为数据库选择 `cn/CNY` 或 `us/USD`。首次启动写入账区绑定，后续启动校验配置。国内和美区分别使用独立数据库。
5. 保证 `LOGTO_ISSUER` 可达，运行 `npm start`，打开 `http://127.0.0.1:14000`。默认监听回环地址。部署时为 UniHub 和 Logto 配置 HTTPS。

平台管理员由 `UNIHUB_OPERATOR_SUBJECTS` 指定（当前 Logto 签发主体 `sub` 的 JSON 字符串数组，如 `["实际的Logto用户ID"]`）。登录后，`GET /api/session` 返回 UniHub 内部用户 ID、可选账户、当前付款账户和 CSRF 令牌。门户内可创建企业账户并切换付款账户。所有使用门户 Cookie 的写入 API 均需 `X-CSRF-Token` 请求头（门户原生表单使用 `csrf` 字段）。

---

## 应用接入速览

详细步骤、时序图、完整字段说明、代码示例与错误码请阅读 [**《UniHub 应用接入指南》**](docs/app-integration.md)。

### 1. Web 应用登录交接与门户 Handoff

- **应用登记**：平台管理员通过运营后台 `/admin/apps` 或 `POST /api/admin/apps` 提交 `name`、`description`、`redirectUris` 和 `enabled`，获取应用 UUID 与一次性 `clientSecret`（由应用后端安全保存，支持 `POST /api/admin/apps/:appId/rotate-secret` 轮换；已停用且无历史订单、订阅、企业席位与积分账本记录的应用可通过 `DELETE /api/admin/apps/:appId` 一并清理配置版本与密钥后彻底删除）。使用 `PUT/DELETE /api/admin/apps/:appId/operators/:userId` 或 `POST /api/admin/apps/:appId/operators` 分配单应用运营权限。
- **统一登录**：应用生成随机 `state` 绑定浏览器登录会话，重定向至 `GET /login?app_id=<uuid>&redirect_uri=<uri>&state=<state>`（注册可用 `/register`）。回调须逐字匹配已登记白名单（HTTPS 或回环 HTTP，禁止凭据、fragment 及预设 `code`/`state`）。
- **兑换用户 ID**：回调校验 `state` 后，应用后端使用 HTTP Basic（`appId:clientSecret`）向 `POST /api/apps/login/exchange` 提交 `{"code":"...","redirectUri":"..."}`。授权码 2 分钟内一次性有效，返回 UniHub `userId`（老系统迁移场景同时返回 `localUserId`）。
- **业务交接（Handoff）**：应用可重定向至 `GET /handoff?app_id=...&redirect_uri=...&action=<checkout|recharge|issue_key>&state=...`（可选 `sku_id`、`tier_id`），引导用户在 UniHub 门户完成购买、充值或签发 API Key 后携带原 `state` 返回应用。

### 2. 原生桌面 / 客户端设备接入（如 SuperWagie / 犇马）

- **配置**：服务端通过 `UNIHUB_DEVICE_APP_ID` 指定允许设备授权的已启用应用 UUID（中国区默认 `909e1319-20f9-492c-a659-5d3d24bdcf9a`，其他账区及私有部署须显式配置）。客户端配置公开的 `appId`（如 `OPENCHAMBER_UNIHUB_APP_ID`）与服务地址（`OPENCHAMBER_UNIHUB_API_URL`），无需 `clientSecret`，不发 Cookie，无需 CSRF。
- **原生 JSON 认证流（推荐）**：
  1. `GET /api/device/native/methods` 动态读取当前启用的登录/注册方式（邮箱、手机号、用户名、密码、验证码）、找回密码链接与密码策略（30 秒同步 Logto 配置）。
  2. `POST /api/device/native/login`（密码登录）或 `POST /api/device/native/code/send` + `resend` + `verify`（邮箱/短信验证码登录与注册，支持注册密码校验失败保留 `codeVerified: true` 直接重填密码）。按状态返回 `issued`、`account_required` 或 `mfa_required`。
  3. `POST /api/device/native/mfa` 提交 `Totp` / `BackupCode`；`POST /api/device/native/authorize` 确认多账户下的付款 `accountId` 与 `shareProfile`。
  4. `POST /api/device/native/register` 支持带 `idempotencyKey` 的幂等用户名注册（返回 `201 CREATED` 或 `202 UNKNOWN`）。
- **设备码浏览器流（兼容旧客户端）**：`POST /api/device/start` → 浏览器打开 `verificationUrl` 输入 8 位 `userCode` 并确认付款账户 → 按 `interval` 轮询 `POST /api/device/token` 换取 8 小时 Device Bearer。
- **设备端全套业务接口**（携带 `Authorization: Bearer <accessToken>`）：
  - 会话与退出：`GET /api/device/session`（含 `accessTier`、`usageMode` 与产品级 `provider` 标识）、`POST /api/device/logout`。
  - 商店、结账与扫码充值：`GET /api/device/store`、`POST /api/device/checkout`（普通购买、升级报价 `operation: "quote"` 与提交升级、`autoRenew`）、`PUT /api/device/subscriptions/:subscriptionId/auto-renew`、`POST /api/device/topups`（微信/支付宝二维码）与 `GET /api/device/topups/:id`。
  - 共享资料、头像与同账号邮箱/手机号绑定：`GET/PATCH /api/device/profile`、`GET/PUT/DELETE /api/device/profile/avatar`（PNG/JPEG ≤ 512 KiB，自动归一化为 256×256 PNG）、`GET/POST /api/device/profile/contact/*`（门户对应 `/console/profile` 与 `/api/me/contact/*`）。
  - API Key 与真实活动明细：`GET/POST /api/device/keys`、`POST /api/device/keys/:keyId/rotate`、`DELETE /api/device/keys/:keyId`、`GET /api/device/activity`。

### 3. 统一 AI 模型网关调用

- 公开接口 `GET /api/public/gateway-endpoint` 返回当前对外模型网关根地址。
- 使用 `Authorization: Bearer uh_live_...` 调用 `GET /v1/models` 及全云端推理端点：`/v1/chat/completions`、`/v1/responses`、`/v1/embeddings`、`/v1/rerank`、`/v1/images/generations`、`/v1/multimodal/embeddings`、`/v1/audio/speech`、`/v1/audio/transcriptions`、`/v1/ocr/parse` & `/v1/ocr`（含 Multipart 与作业查询）、`/v1/videos`（异步提交、轮询与内容下载）。
- 建议客户端携带 `X-Request-Id` 保障重试幂等。详细协议与限制见 [应用接入指南 第 6 章](docs/app-integration.md#6-统一-ai-模型网关接入v1) 与 [万流接入说明](integrations/wanliu/README.md)。

---

## 企业账户、席位与多层分组

- **账户与成员**：使用 `POST /api/accounts/enterprises` 创建企业，`POST /api/session/account` 切换付款账户。企业所有者/管理员通过 `GET /api/accounts/:accountId/members`、`PUT/DELETE /api/accounts/:accountId/members/:userId` 管理成员角色（`owner` / `admin` / `member`）、充值/购买权限与 `accessTier`（`paid` / `free`）。
- **按应用席位与免费成员**：企业成员为某应用创建或使用模型 Key 均需该应用有效订阅席位（`/api/accounts/:accountId/apps/:appId/seats`）。`free` 成员不占付费席位，禁止签发或使用企业模型 Key（降级时立即释放席位并吊销 Key）；设备会话返回 `accessTier: "free"`、`usageMode: "included"`。管理员可通过 `/api/accounts/:accountId/apps/:appId/members/:userId/limit` 设定成员周期消费上限。
- **一次性邀请**：`POST /api/accounts/:accountId/invites` 生成带角色与付费类型的邀请链接，支持 `/invite/:token` 邀请人预览与认领。
- **多层分组**：企业所有者和管理员可通过 `/api/accounts/:accountId/groups`（平台运营为 `/api/admin/enterprises/:accountId/groups`）维护不限层级的树形分组与多归属成员。

---

## 测试

- **后端全量测试**：使用可创建 Schema 的专用 PostgreSQL 测试库运行：
  ```sh
  UNIHUB_TEST_DATABASE_URL=postgresql://... npm test
  ```
  测试用例自动创建并清理独立 Schema，使用本地签名 OIDC 服务覆盖登录、退出、应用交接、设备流、计费账本与对账。
- **前端构建与浏览器回归**：在 `web/` 安装依赖并执行 `npx playwright install chromium` 后，回到根目录运行：
  ```sh
  UNIHUB_TEST_DATABASE_URL=postgresql://... npm run test:admin-ui
  ```
  已有 Chromium 时可通过 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 指定路径。
