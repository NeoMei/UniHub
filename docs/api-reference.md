# UniHub HTTP API 参考手册

本文档按功能域汇总 UniHub 控制面后端及配套模型网关的全部 HTTP 接口、鉴权方式与核心语义。如需按场景逐步完成业务集成，请先阅读 [UniHub 应用接入指南](app-integration.md)。

---

## 1. 鉴权方式速查

| 标记 | 鉴权方式 | 说明 |
| --- | --- | --- |
| `Public` | 无需认证 | 公开只读或回调入口 |
| `Session` | 门户 Session Cookie | 通过 `/login` 登录后由 UniHub 下发的加密 HttpOnly Cookie |
| `Session + CSRF` | 门户 Session Cookie + `X-CSRF-Token` | 门户写入接口均需在请求头携带 `GET /api/session` 返回的 `csrf`（原生 HTML 表单使用 `csrf` 字段） |
| `Basic (App)` | `Authorization: Basic base64(appId:clientSecret)` | 接入应用后端凭据 |
| `Device Bearer` | `Authorization: Bearer <43位设备令牌>` | 原生设备认证或设备码流签发的短期令牌（最长 8 小时，无 Cookie、无 CSRF） |
| `Model Key` | `Authorization: Bearer uh_live_<key>` | 面向模型网关 `/v1/*` 的统一 API Key |
| `Platform Op` | `Session`（写操作需 `+ CSRF`）且主体在 `UNIHUB_OPERATOR_SUBJECTS` 中 | 平台级运营管理员 |
| `App Op` | `Platform Op` 或已被授权为该应用 `app_operators` 的用户 | 单应用运营人员 |
| `Gateway Token` | `X-UniHub-Service-Token`（或 `Bearer`）+ `X-Gateway-Version` | 网关与 UniHub 间的内网计费服务凭据 |

---

## 2. 公开与基础信息接口

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/health` | `Public` | 服务健康检查，返回 `{ status: "ok", region, currency }` |
| `GET` | `/api/apps/public` | `Public` | 返回当前已启用的公开应用列表（不含密钥与回调白名单）及 `region`、`currency` |
| `GET` | `/api/public/gateway-endpoint` | `Public` | 返回当前对外展示的模型网关根地址 `{ origin }`（`Cache-Control: no-store`） |
| `GET` | `/api/handoff` | `Public` | 校验并解析 `/handoff` 参数，返回交接详情及 `returnUrl` |
| `GET` | `/api/invites/:token` | `Public` | 预览企业邀请信息（企业名、邀请人名称、状态、角色与付费类型） |
| `GET` | `/api/invites/:token/inviter-avatar` | `Public` | 读取企业邀请人的头像图片 |

---

## 3. 浏览器页面、登录交接与 Handoff 路由

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/r/:code` | 分销推广短链入口（可选 `?app=<appId>` 指定推广目标应用），种下 30 天签名 `unihub_ref` Cookie 并 303 跳转至 `/register?ref=<CODE>[&product=<appId>]` |
| `GET` / `POST` | `/login` | 门户登录与 Web 应用登录交接入口（支持 `app_id`、`redirect_uri`、`state`、`return_to`、`portal`、`method`、`ref`） |
| `GET` / `POST` | `/register` | 门户注册与 Web 应用注册交接入口（参数同 `/login`，额外支持 `ref` 预填分销码与 `product` 展示目标产品） |
| `GET` | `/forgot-password` | 同域找回密码入口（动态感知 Logto 邮箱/短信配置） |
| `POST` | `/auth/code/send` | 门户表单发送邮箱/短信验证码 |
| `POST` | `/auth/code/resend` | 门户表单重发验证码（60 秒冷却） |
| `POST` | `/auth/code/verify` | 门户表单校验验证码（登录/注册/重置密码；若同时启用邮箱与手机注册，主方式校验后进入第 3 步可选绑定） |
| `POST` | `/register/bind/send`、`/resend`、`/change`、`/confirm`、`/skip`（兼容别名 `/auth/register/bind/*`） | 注册第 3 步可选互绑（手机注册可绑邮箱、邮箱注册可绑手机；发送/重发/更换/验证绑定或跳过后原子建号，冲突拦截不建重复账号） |
| `POST` | `/login/mfa` | 门户表单提交两步验证（`Totp` / `BackupCode`） |
| `GET` | `/auth/callback` | UniHub 自身 Logto OIDC 回调地址 |
| `POST` | `/logout` | 退出门户会话（同时失效关联设备授权） |
| `GET` | `/handoff` | Web 应用业务交接入口（`action`: `checkout` / `recharge` / `issue_key`，未登录自动衔接 `/login`） |
| `GET` / `POST` | `/device/verify/:id` | 传统设备码浏览器核对与确认授权页 |
| `GET` | `/`, `/docs`, `/about`, `/brand`, `/partner`, `/invite/:token`, `/console/*`（含 `/console/partner`）, `/admin/*`（含 `/admin/affiliates`） | UniHub SPA（带首屏 SSR 注水与严格 CSP） |

---

## 4. 接入应用后端接口

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| `POST` | `/api/apps/login/exchange` | `Basic (App)` | 用 `{ code, redirectUri }` 兑换 UniHub `userId`（及可选 `localUserId`、`registrationEmail`），2 分钟有效、一次性消费 |

---

## 5. 原生设备与客户端接口（`/api/device/*`）

### 5.1 原生 JSON 认证流

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/api/device/native/methods` | `Public`（校验 pinned `appId`） | 探测当前启用的登录/注册标识、验证码、找回密码 URL、密码策略与 `secondaryContactBinding`（注册时可选互绑能力） |
| `POST` | `/api/device/native/login` | `Public`（限流 30/分） | 邮箱/手机/用户名密码登录，返回 `issued`、`account_required` 或 `mfa_required` |
| `POST` | `/api/device/native/code/send` | `Public`（限流 30/分） | 发送邮箱或短信验证码（`intent`: `login` \| `register` \| `forgot_password`；`register` 时支持可选 `referralCode` 与 `allowSecondaryBinding: true`，返回 `verificationId` 及 `secondaryBindingType`） |
| `POST` | `/api/device/native/code/resend` | `Public`（限流 30/分 + 60s 冷却） | 重发验证码 |
| `POST` | `/api/device/native/code/verify` | `Public` | 核验验证码（注册需密码时一并提交 `password`，支持可选 `referralCode` 与 `allowSecondaryBinding: true`）；未启用可选互绑时直接返回 `issued` / `account_required` / `mfa_required`，启用且有另一渠道时返回 `secondary_binding_optional` 与 `bindingId`（尚未建号） |
| `POST` | `/api/device/native/register/bind/send` | `Public`（限流 30/分） | 注册可选互绑：向待绑定的另一联系方式（手机注册绑邮箱、邮箱注册绑手机）发送验证码；已占用直接返回 `409 identifier_already_in_use` |
| `POST` | `/api/device/native/register/bind/resend` | `Public`（限流 30/分 + 60s 冷却） | 注册可选互绑：重发补充联系方式验证码 |
| `POST` | `/api/device/native/register/bind/confirm` | `Public` | 注册可选互绑：校验验证码并将邮箱与手机号原子写入同一新账号，返回 `issued` 或 `account_required`（若另一联系方式已占用返回 `409 identifier_already_in_use` 且不产生空壳重复账号） |
| `POST` | `/api/device/native/register/bind/skip` | `Public` | 注册可选互绑：跳过补充绑定，按主联系方式完成注册并返回 `issued` 或 `account_required` |
| `POST` | `/api/device/native/mfa` | `Public` | 提交 `Totp` 或 `BackupCode`，成功后返回 `issued` 或 `account_required` |
| `POST` | `/api/device/native/authorize` | `Public` | 多账户场景确认付款 `accountId` 与 `shareProfile`，原子签发 `accessToken` |
| `POST` | `/api/device/native/register` | `Public`（限流 30/分） | 用户名+密码幂等注册（`idempotencyKey`，支持可选 `referralCode`），返回 `201 CREATED` 或 `202 UNKNOWN` |

### 5.2 传统设备码浏览器认证流

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| `POST` | `/api/device/start` | `Public`（限流 30/分，池上限 10,000） | 发起设备授权（`register` 时可选 `referralCode`），返回 `verificationUrl`、`userCode`、`deviceCode`、`interval`、`expiresIn` |
| `POST` | `/api/device/token` | `Public` | 轮询兑换 `accessToken` 与 `expiresAt`（一次性兑换） |

### 5.3 设备会话、商店、资料、Key 与活动

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/api/device/session` | `Device Bearer` | 返回 `user`、`accountId`、`accountKind`（`personal`/`enterprise`）、`accountName`、`memberRole`（`owner`/`admin`/`member` 或 `null`）、`accessTier`、`usageMode`、`provider`、`expiresAt` |
| `GET` | `/api/device/enterprise/groups` | `Device Bearer` | 读取当前设备令牌绑定企业账户的组织分组树与成员归属：`owner`/`admin`（`canManage: true`）返回全量 `groups`（含 `memberIds`）与 `members`（`{ id, name, role }`）；普通 `member`（`canManage: false`）仅返回本人已加入分组及其向上祖先链（含 `joined`，不暴露 `memberIds` 与其他成员）；个人账户返回 `403 enterprise_unavailable` |
| `POST` | `/api/device/exchange` | `Device Bearer`（跨应用限流 30/分） | 同会话换取指定 `nativeAppIds` 白名单内目标 `appId` 的独立设备令牌（若当前令牌已属于该 `appId`，原样返回且 `exchanged: false`） |
| `POST` | `/api/device/logout` | `Device Bearer` | 吊销当前设备令牌（HTTP 204） |
| `GET` | `/api/device/store` | `Device Bearer` | 拉取商品目录、钱包、积分、订阅、订单、可用扫码渠道与充值单 |
| `POST` | `/api/device/checkout` | `Device Bearer` | 购买会员/席位/积分包；`operation: "quote"` 查询个人升级报价；含 `upgrade` 执行升级 |
| `PUT` | `/api/device/subscriptions/:subscriptionId/auto-renew` | `Device Bearer` | 开关设备所属应用订阅的自动续费 |
| `POST` | `/api/device/topups` | `Device Bearer` | 发起微信/支付宝扫码充值，返回二维码 `checkoutSession` |
| `GET` | `/api/device/topups/:id` | `Device Bearer` | 查询设备充值单状态与有效二维码 |
| `GET` | `/api/device/profile` | `Device Bearer` | 读取统一用户资料与 `canEditProfile` |
| `PATCH` | `/api/device/profile` | `Device Bearer` + `shareProfile` | 修改统一用户 `displayName` |
| `GET` | `/api/device/profile/avatar` | `Device Bearer` | 读取统一用户头像二进制图 |
| `PUT` / `DELETE` | `/api/device/profile/avatar` | `Device Bearer` + `shareProfile` | 上传（≤ 512 KiB PNG/JPEG → 256×256 PNG）或删除头像 |
| `GET` | `/api/device/profile/contact/options` | `Device Bearer` | 查询当前账号已绑定邮箱/手机号与可用的本人身份核验方式 |
| `POST` | `/api/device/profile/contact/verify-identity/send-code` | `Device Bearer` + `shareProfile` | 向当前已绑定邮箱/手机发送身份核验验证码（第 1 步） |
| `POST` | `/api/device/profile/contact/verify-identity` | `Device Bearer` + `shareProfile` | 通过密码、原邮箱/手机验证码或两步验证核验当前身份，返回 `flowId` |
| `POST` | `/api/device/profile/contact/bind/send-code` | `Device Bearer` + `shareProfile` | 向待绑定/换绑的新邮箱或手机号发送验证码（第 2 步，拦截重复占用） |
| `POST` | `/api/device/profile/contact/bind/confirm` | `Device Bearer` + `shareProfile` | 校验新邮箱/手机验证码并完成同账号绑定/换绑，返回更新后资料 |
| `GET` / `POST` | `/api/device/keys` | `Device Bearer` | 列出或创建当前设备应用与付款方下的模型 API Key |
| `POST` | `/api/device/keys/:keyId/rotate` | `Device Bearer` | 轮换模型 API Key |
| `DELETE` | `/api/device/keys/:keyId` | `Device Bearer` | 吊销模型 API Key |
| `GET` | `/api/device/activity` | `Device Bearer` | 查询当前应用与付款方下本人的调用预扣/结算明细与现金汇总 |

---

## 6. 门户用户、账户、企业成员与分组接口

### 6.1 会话、资料与授权安全

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/api/session` | `Session` | 返回 `user`、可用账户列表、`activeAccount`、`csrf`、`region`、`currency`、运营权限 |
| `POST` | `/api/session/account` | `Session + CSRF` | 切换门户当前付款账户（`{ accountId }`） |
| `GET` / `PATCH` | `/api/me/profile` | `Session` / `+ CSRF` | 读取或修改统一用户 `displayName` |
| `GET` / `PUT` / `DELETE` | `/api/me/avatar` | `Session` / `+ CSRF` | 读取、上传或删除统一用户头像 |
| `GET` | `/api/me/contact/options` | `Session` | 查询当前账号已绑定邮箱/手机号与可用的本人身份核验方式 |
| `POST` | `/api/me/contact/verify-identity/send-code` | `Session + CSRF` | 向当前已绑定邮箱/手机号发送本人身份核验验证码 |
| `POST` | `/api/me/contact/verify-identity` | `Session + CSRF` | 通过当前登录密码、原邮箱/手机验证码或 MFA 核验本人身份，签发 `flowId` |
| `POST` | `/api/me/contact/bind/send-code` | `Session + CSRF` | 向待绑定/换绑的新邮箱或手机号发送验证码（已占用返回 `409 identifier_already_in_use`） |
| `POST` | `/api/me/contact/bind/confirm` | `Session + CSRF` | 核验新邮箱/手机验证码并在同一账号上完成绑定/换绑 |
| `GET` | `/api/me/authorized-apps` | `Session` | 列出当前用户已授权的应用 |
| `DELETE` | `/api/me/authorized-apps/:appId` | `Session + CSRF` | 撤销指定应用授权（同时清除未兑换授权码与设备资料授权） |

### 6.2 企业账户、成员、席位、邀请与多层分组

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| `POST` | `/api/accounts/enterprises` | `Session + CSRF` | 创建企业账户，当前用户成为 `owner` |
| `GET` | `/api/active-account/permissions/:action` | `Session` | 校验当前付款账户权限（`recharge` / `purchase` / `issue-key`） |
| `GET` | `/api/accounts/:accountId/members` | `Session`（企业 owner/admin） | 查询企业成员及角色、权限、席位与 `accessTier` |
| `PUT` / `DELETE` | `/api/accounts/:accountId/members/:userId` | `Session + CSRF`（企业 owner/admin） | 新增/更新成员权限与免费/付费类型，或移除成员（降为 `free` 立即释放席位并吊销 Key） |
| `GET` / `POST` | `/api/accounts/:accountId/apps/:appId/seats` | `Session` / `+ CSRF` | 查询或按订阅分配企业应用席位 |
| `DELETE` | `/api/accounts/:accountId/apps/:appId/seats/:userId` | `Session + CSRF` | 撤销成员在指定应用的席位 |
| `PUT` | `/api/accounts/:accountId/apps/:appId/members/:userId/limit` | `Session + CSRF` | 设置企业成员在指定应用的周期积分消费上限（`cycleLimitUnits`） |
| `POST` | `/api/accounts/:accountId/invites` | `Session + CSRF` | 生成一次性企业邀请链接（指定 `role`、`accessTier`、`expiresAt`） |
| `POST` | `/api/invites/:token/claim` | `Session + CSRF` | 当前登录用户认领企业邀请 |
| `GET` / `POST` | `/api/accounts/:accountId/groups` | `Session` / `+ CSRF` | 查询可见分组树或创建企业分组（支持 `parentId`） |
| `PUT` / `DELETE` | `/api/accounts/:accountId/groups/:groupId` | `Session + CSRF` | 重命名/移动分组，或删除叶子分组 |
| `PUT` / `DELETE` | `/api/accounts/:accountId/groups/:groupId/members/:userId` | `Session + CSRF` | 将企业成员加入或移出分组 |

---

## 7. 商店、钱包、支付、订阅与门户 Key 接口

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/api/storefront/products` | `Session` | 按当前付款账户类型、地区与时刻解析已上架商品卡（可选 `appId`、`at`） |
| `GET` | `/api/catalog/models` | `Session` | 查询指定 `appId` 对当前付款账户可见的模型目录与售价（与网关同源） |
| `GET` | `/api/wallet`（兼容 `/api/billing/wallet`） | `Session` | 查询当前账户钱包余额、冻结状态及可用支付渠道 |
| `GET` | `/api/wallet/payment-orders` | `Session` | 列出充值支付单 |
| `GET` | `/api/wallet/payment-orders/:paymentOrderId` | `Session` | 查询单笔充值支付单（兼容 `/api/billing/payment-orders/:id`） |
| `POST` | `/api/wallet/recharges` | `Session + CSRF` | 发起钱包充值并创建第三方收银台/二维码会话（兼容 `/api/billing/recharges`） |
| `POST` | `/api/wallet/payment-orders/:paymentOrderId/sandbox-settle` | `Session + CSRF` | 仅隔离测试环境（`UNIHUB_ALLOW_SANDBOX_SETTLE=true`）模拟到账 |
| `DELETE` | `/api/wallet/payment-orders/:paymentOrderId/pending-checkout` | `Session + CSRF` | 清除充值单绑定的待恢复结账上下文 |
| `GET` | `/api/wallet/ledger` | `Session` | 查询现金账本流水 |
| `POST` | `/api/webhooks/payments/:provider` | `Public`（渠道验签） | 微信（V3）、支付宝（RSA2）、Stripe 支付回调入账 |
| `GET` | `/api/billing/overview` | `Session` | 钱包余额与各应用积分池总览 |
| `POST` | `/api/billing/checkout` | `Session + CSRF` | 钱包余额结账。余额不足时返回 402 和待恢复充值单。到账后提交原待购参数及 `resumePaymentOrderId`，仅原发起人可恢复一次，付款单与商品不符时返回 409 |
| `GET` | `/api/billing/orders` / `/api/billing/orders/:orderId` | `Session` | 查询商品订单与历史快照 |
| `GET` | `/api/billing/subscriptions` | `Session` | 查询当前付款账户全部应用订阅。站内提醒 `renewalNotice` 同步至设备商店的 `memberships`，`upcoming_auto_renew_3d` 表示 3 天内自动续费，`price_increased_reauth_required` 表示涨价停扣 |
| `POST` | `/api/billing/upgrades/quote` / `/api/billing/upgrades` | `Session + CSRF` | 个人套餐升级折算报价与执行。补款后执行升级时同时传入 `resumePaymentOrderId` 锁定原付款单 |
| `POST` | `/api/billing/subscriptions/:subscriptionId/seats/expand-quote` / `expand` | `Session + CSRF` | 企业订阅加席位按剩余周期折算报价与执行 |
| `PUT` / `DELETE` | `/api/billing/subscriptions/:subscriptionId/scheduled-change` | `Session + CSRF` | 预约或取消下周期变更。可传 expectedUnitPriceMinor 核对展示单价，报价变化返回 409。预约按目标单价封顶，涨价或计费周期变更停扣。未开自动续费时仅预约扣款一次，关闭已开启的自动续费会一并取消预约 |
| `PUT` | `/api/billing/subscriptions/:subscriptionId/auto-renew` | `Session + CSRF` | 开关自动续费及更新授权价格上限 |
| `GET` | `/api/billing/credits` / `/api/billing/credits/ledger` | `Session` | 查询应用积分余额与积分流水 |
| `POST` | `/api/billing/credits/holds` / `/:holdId/settle` / `/:holdId/release` | `Session + CSRF` | 门户调试/测试用积分预扣、结算与释放 |
| `GET` / `POST` | `/api/keys` | `Session` / `+ CSRF` | 列出或创建模型 API Key（`uh_live_...`） |
| `POST` | `/api/keys/:keyId/rotate` | `Session + CSRF` | 轮换模型 API Key |
| `DELETE` | `/api/keys/:keyId` | `Session + CSRF` | 吊销模型 API Key |

### 7.2 分销合伙人门户接口（`/api/partner/*`）

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/api/partner/overview` | `Session` | 查询当前登录用户的合伙人入驻状态、8 位分销码、推广链接、收益/冻结/可提现/欠款余额、收款方式及邀请统计 |
| `POST` | `/api/partner/payout-methods` | `Session + CSRF` | 首次入驻或更新收款方式（仅支持 `wechat` / `alipay`；微信必传收款二维码图片，服务端用 `sharp` 归一化校验为 PNG） |
| `PUT` | `/api/partner/default-channel` | `Session + CSRF` | 切换默认提现收款渠道（`wechat` \| `alipay`） |
| `GET` | `/api/partner/payout-methods/:channel/qr` | `Session` | 读取本人已登记的微信/支付宝收款二维码图片（`image/png`） |
| `GET` | `/api/partner/commissions` | `Session` | 查询分销返佣账单明细（含来源产品 `sourceAppName`、脱敏用户、实付/退费基数、7 天解冻时间与状态） |
| `GET` | `/api/partner/withdrawals` | `Session` | 查询本人提现申请与打款记录 |
| `POST` | `/api/partner/withdrawals` | `Session + CSRF` | 发起提现申请（门槛 `>= ¥50.00`、无退费欠款且最多 1 笔 `pending`，自动锁定收款信息与收款码快照） |

---

## 8. 统一 AI 模型网关公开接口（`/v1/*`）

以下接口由模型网关（LLMRouter / 万流计费桥）对外暴露，全部使用 `Authorization: Bearer uh_live_<key>` 鉴权，建议携带 `X-Request-Id` 实现幂等：

| 方法 | 路径 | 能力 |
| --- | --- | --- |
| `GET` | `/v1/models` | 获取当前 API Key 绑定应用与账户可见的模型清单与定价 |
| `POST` | `/v1/chat/completions`、`/v1/completions`、`/v1/responses` | 对话与文本补全（支持流式 SSE） |
| `POST` | `/v1/embeddings`、`/compatible-mode/v1/embeddings` | 文本向量化 |
| `POST` | `/v1/rerank`、`/api/v1/services/rerank/text-rerank/text-rerank` | 语义重排序 |
| `POST` | `/v1/images/generations` | 图像生成（`n` 1–8） |
| `POST` | `/v1/multimodal/embeddings`、`/api/v1/services/embeddings/multimodal-embedding/multimodal-embedding` | 多模态向量化 |
| `POST` | `/v1/audio/speech`、`/v1/native/bailian/audio/speech` | 语音合成（TTS） |
| `POST` | `/v1/audio/transcriptions` | 语音识别（ASR，multipart） |
| `POST` | `/v1/ocr/parse`、`/v1/ocr`；`GET /v1/ocr/{taskId}` | 文档解析（JSON Base64 / Multipart）与作业结果查询 |
| `POST` | `/v1/videos`；`GET /v1/videos/{id}`；`GET /v1/videos/{id}/content` | 异步视频生成提交、状态轮询与视频下载 |

---

## 9. 运营管理后台接口（`/api/admin/*`）

### 9.1 应用、商品卡与模型定价

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/api/admin/apps` | `App Op` | 列出有权限管理的应用 |
| `POST` | `/api/admin/apps` | `Platform Op` | 登记新应用（返回一次性 `clientSecret`） |
| `GET` | `/api/admin/apps/:appId` | `App Op` | 读取应用详情（平台管理员额外返回 `canDelete` 与 `deleteBlockReasons`） |
| `PUT` | `/api/admin/apps/:appId` | `Platform Op` | 更新应用名称、描述、回调白名单与启用状态 |
| `DELETE` | `/api/admin/apps/:appId` | `Platform Op` | 删除空白测试应用，或已停用且无历史订单、订阅、企业席位与积分账本记录的应用（一并清理配置草稿、未关联订单的版本快照、API Key 与登录授权；有账务记录或未停用返回 `409 app_in_use`） |
| `POST` | `/api/admin/apps/:appId/rotate-secret` | `Platform Op` | 轮换应用 `clientSecret` |
| `GET` / `POST` | `/api/admin/apps/:appId/operators` | `Platform Op` | 列出或按邮箱添加应用运营人员 |
| `PUT` / `DELETE` | `/api/admin/apps/:appId/operators/:userId` | `Platform Op` | 按 `userId` 授予或移除应用运营权限 |
| `GET` / `POST` | `/api/admin/apps/:appId/product-drafts` | `App Op` | 查询或新增商品卡草稿 |
| `PUT` / `DELETE` | `/api/admin/apps/:appId/product-drafts/:cardId` | `App Op` | 修改或删除商品卡草稿 |
| `POST` | `/api/admin/apps/:appId/product-drafts/:cardId/publish`（或 `unpublish`） | `App Op` | 单卡发布或下架，生成不可变 `commerce_versions` 快照 |
| `GET` | `/api/admin/apps/:appId/route-pricing/catalog` | `App Op` | 拉取当前网关可计量路由清单 |
| `POST` | `/api/admin/apps/:appId/route-pricing/validate-catalog` | `App Op` | 离线校验导入的计量清单 JSON |
| `GET` | `/api/admin/apps/:appId/route-pricing` | `App Op` | 查询当前生效的模型路由售价版本 |
| `POST` | `/api/admin/apps/:appId/route-pricing/publish` | `App Op` | 发布不可变 `route_pricing_versions` 快照 |
| `GET` | `/api/admin/apps/:appId/versions` | `App Op` | 列出历史商品与定价版本 |
| `GET` | `/api/commerce/versions/:versionId` / `/api/pricing/versions/:versionId` | `App Op` | 按版本 ID 回读不可变商品或定价快照 |

### 9.2 平台运维、用户、企业、支付与对账

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/api/admin/overview` | `Platform Op` | 平台运营总览指标 |
| `GET` | `/api/admin/operations/users` | `Platform Op` | 统一用户目录分页搜索（姓名、邮箱、手机号、UUID） |
| `GET` / `POST` | `/api/admin/enterprises` | `Platform Op` | 企业目录搜索与代建企业 |
| `GET` / `PATCH` | `/api/admin/enterprises/:id` | `Platform Op` | 查看企业成员与修改企业名称 |
| `GET` / `POST` / `PUT` / `DELETE` | `/api/admin/enterprises/:accountId/groups...` | `Platform Op` | 平台代管企业多层分组与成员归属 |
| `POST` | `/api/admin/payment-channels/:provider` | `Platform Op` | 启停支付渠道（`wechat` / `alipay` / `stripe`） |
| `POST` | `/api/admin/billing/payments/:paymentOrderId/refund` | `Platform Op` | 发起原路退款 |
| `POST` | `/api/admin/billing/payments/:paymentOrderId/chargeback` | `Platform Op` | 记录拒付冲正与欠款冻结 |
| `GET` | `/api/admin/billing/reconciliation` | `Platform Op` | 复核钱包、积分批次与分佣账本。orderMismatches 逐笔核对商品扣款、充值入账与原始订单，退款与补返另记流水。金额按现金流方向带符号，expectedMinor 为空代表流水缺少对应订单 |
| `GET` | `/api/admin/reconciling-holds` / `/api/admin/holds/:holdId/evidence` | `Platform Op` | 查看待核查预扣与证据详情 |
| `GET` / `POST` | `/api/admin/platform-differences` / `/:id/route-limit-review` | `Platform Op` | 审查平台成本差异并标记路由上限复核 |
| `GET` / `POST` | `/api/admin/lago/queue` / `failed` / `retry/:orderId` | `Platform Op` | 管理 Lago 异步出账队列 |
| `GET` | `/api/admin/operations/lago/organizations` / `/:orgId/invoices` | `Platform Op` | 只读查询已配置 Lago 组织及发票 |
| `GET` / `PUT` | `/api/admin/runtime-controls`（`lago` / `proxy` / `lago/sample`） | `Platform Op` | 动态切换 Lago 同步开关与对外网关展示域名 |
| `GET` / `PUT` | `/api/admin/settings`、`/api/admin/integrations/health`、`status` | `Platform Op` | 平台集成设置与子系统健康探测 |
| `POST` | `/api/internal/billing/outbox/process`、`renewals/process`、`holds/reconcile` | `Platform Op` | 手动触发 Outbox 发放、续费周期或过期预扣巡检 |

#### 人工入账

平台管理员从「账务与对账 → 人工入账」进入 `/admin/manual-entries`。仅允许本部署的个人和企业钱包，冻结或欠款时禁止写入。写请求沿用管理会话与 CSRF 校验。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/admin/billing/manual-entries/accounts?q=...&page=1` | 用名称、手机号、邮箱、账户或所有者完整 ID 搜索，核对类型、所有者及可用余额 |
| GET | `/api/admin/billing/manual-entries?accountId=...&page=1` | 按账户查看记录及分类净入账，省略账户则汇总全部。净入账扣除冲正，不扣消费。每页 20 条，`hasNext` 标记下一页 |
| POST | `/api/admin/billing/manual-entries` | 提交 `accountId`、`kind`、`amountMinor`、`expectedBalanceMinor`、`reason`、`reference` 和 `idempotencyKey` |
| POST | `/api/admin/billing/manual-entries/:id/reverse` | 提交 `accountId`、`expectedBalanceMinor`、`reason` 和新的 `idempotencyKey`，由服务端按原记录全额反记，不发起外部退款 |

- 金额以币种最小单位的十进制整数表示。入账金额必须为正，原因必填（最多 300 字），凭证号最多 100 字。`offline` 为线下实收，必须核实收款并提供唯一凭证号（去除首尾空格、不区分大小写，冲正后仍保留）。`gift` 为赠送，`compensation` 为补偿，均可选填关联单号。
- 复核时传入所见可用余额和一次性 UUID。余额变动返回 `409 wallet_changed`。响应丢失时保持请求原样重试，已入账返回原记录和 `duplicate: true`。冲正仅限原笔余额完整且尚未冲正的入账，另记流水，不覆盖历史。
- 入账不生成支付订单、分佣或渠道可退额度。`/api/wallet` 的 `availableMinor` 包含 `giftMinor`、`compensationMinor`、`offlineMinor` 三类剩余金额。用户流水只显示类型、金额、余额及时间，内部凭证和原因仅供管理员核查。
- 消费先使用赠送和补偿（按入账顺序），再使用线下实收、其他余额。升级返还按原订单的资金来源恢复，赠送与补偿优先返还。商品订单 `paidMinor` 保留钱包扣款总额，`promotionalMinor` 是其中赠送和补偿抵扣额。Lago 只同步扣除抵扣额后的实付，金额为零时不创建发票。

### 9.3 分销与提现运营管理接口（`/api/admin/affiliates/*`）

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| `GET` | `/api/admin/affiliates/summary` | `Platform Op` | 查询分销全局汇总指标（合伙人数、累计绑定新客、待处理提现笔数/金额、冻结/可提现/累计已打款/退费欠款总额） |
| `GET` | `/api/admin/affiliates/withdrawals` | `Platform Op` | 查询提现申请列表（支持 `status=pending\|paid\|rejected\|all`，含退费欠款预警 `hasArrearsAlert`） |
| `GET` | `/api/admin/affiliates/withdrawals/:id/qr` | `Platform Op` | 读取提现单锁定的微信/支付宝收款二维码快照图片（`image/png`） |
| `POST` | `/api/admin/affiliates/withdrawals/:id/mark-paid` | `Platform Op + CSRF` | 管理员线下扫码/转账后登记打款完成（记录转账单号 `payoutReference` 与备注；若合伙人存在未清退费欠款则自动 409 拦截） |
| `POST` | `/api/admin/affiliates/withdrawals/:id/reject` | `Platform Op + CSRF` | 驳回提现申请（必填原因 `adminNote`，锁定金额自动优先冲抵合伙人退费欠款后退回净可提现余额） |
| `GET` | `/api/admin/affiliates/partners` | `Platform Op` | 查询全部合伙人列表、提成比例（`commissionRateBps`）、绑定人数、净充值业绩与账本余额 |
| `PATCH` | `/api/admin/affiliates/partners/:id` | `Platform Op + CSRF` | 按单个代理商调整提成比例（`commissionRateBps`，`0`~`10000` 基点，默认统一 `1000` 即 `10%`）或冻结（`suspended`）/恢复（`active`）资格 |
| `POST` | `/api/admin/affiliates/partners/batch-rate` | `Platform Op + CSRF` | 批量统一设置当前账区全部已开通代理商的提成比例（`commissionRateBps`） |
| `GET` | `/api/admin/affiliates/commissions` | `Platform Op` | 查询全平台分销佣金流水（含来源产品 `sourceAppName`、渠道单号、退费冲正金额与解冻状态） |

---

## 10. 内网计费协议与运营反代接口（仅内网访问）

> 生产环境 Nginx 必须阻止公网直接访问 `/internal/*`。

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| `POST` | `/internal/billing/v1/catalog` | `Gateway Token` | 网关按 `apiKey` 请求 UniHub 过滤后的可路由模型目录 |
| `POST` | `/internal/billing/v1/holds` | `Gateway Token` | 原子校验权限、席位、成员周期上限并预扣积分（按 `requestId` 幂等） |
| `POST` | `/internal/billing/v1/holds/:holdId/commit` | `Gateway Token` | 网关取得唯一派发提交权（推进到 `dispatching` / `in_flight`） |
| `POST` | `/internal/billing/v1/holds/:holdId/extend` | `Gateway Token` | 在途请求追加预扣预算（重新校验实时权限与额度） |
| `POST` | `/internal/billing/v1/holds/:holdId/settle` | `Gateway Token` | 按实耗结算并释放多余预扣（超额按授权上限封顶并记平台差异） |
| `POST` | `/internal/billing/v1/holds/:holdId/release` | `Gateway Token` | 确认无应扣用量时幂等释放预扣 |
| `POST` | `/internal/billing/v1/holds/:holdId/native-receipt-timeout` | `Gateway Token` | 计费桥在达到证据截止时间后移交超时释放与审计差异 |
| `GET` | `/internal/billing/v1/holds/:holdId` | `Gateway Token` | 查询预扣当前状态与定价快照 |
| `GET` | `/internal/portals/operator` / `/internal/portals/login` | `Session`（Nginx `auth_request`） | 供反代统一保护 `/auth`、`/paylab`、`/llmrouter` 原生运维后台 |
