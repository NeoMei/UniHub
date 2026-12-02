# UniHub

面向终端用户和接入应用的统一账户和计费门户。当前版本提供 Logto 登录、应用登记及个人和企业账户管理。

## 本地运行

1. 使用 Node.js 24 或更新版本运行 `npm ci`。准备一个 PostgreSQL 数据库及有权建表的部署账户。
2. 在 Logto 创建传统 Web 应用，登记 `http://127.0.0.1:14000/auth/callback` 为回调地址，登记 `http://127.0.0.1:14000/` 为退出返回地址。
3. 将 `.env.example` 复制为 `.env`，填写 Logto 应用凭据和 `DATABASE_URL`。运行 `node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('base64url'))"` 生成 `UNIHUB_SESSION_KEY`。
4. 为数据库选择 `cn/CNY` 或 `us/USD`。首次启动写入账区绑定，后续启动校验配置。国内和美区分别使用独立数据库。
5. 保证 `LOGTO_ISSUER` 可达，运行 `npm start`，打开 `http://127.0.0.1:14000`。默认监听回环地址。部署时为 UniHub 和 Logto 配置 HTTPS。

平台管理员由 `UNIHUB_OPERATOR_SUBJECTS` 指定。这是包含当前 Logto 签发主体 `sub` 的 JSON 字符串数组，例如 `["实际的Logto用户ID"]`。登录后，`GET /api/session` 返回 UniHub 内部用户 ID、可选账户、当前付款账户和 CSRF 令牌。门户内可创建企业账户并切换付款账户。以下使用门户 Cookie 的写入 API 接受 `X-CSRF-Token` 请求头。门户原生表单使用 `csrf` 字段。

## 接入应用

- 平台管理员通过 `POST /api/admin/apps` 提交 `name`、`redirectUris` 和可选 `enabled`。响应返回应用 ID 与一次可见的 `clientSecret`，由应用后端保存。
- 平台管理员通过 `PUT /api/admin/apps/:appId` 提交完整的 `name`、`redirectUris` 和 `enabled`。使用 `PUT` 或 `DELETE /api/admin/apps/:appId/operators/:userId` 管理单个应用的运营权限。平台管理员及指定运营人员可读取 `GET /api/admin/apps/:appId`。应用登记和运营授权当前通过 API 管理。
- 应用生成随机 `state` 并与浏览器登录事务绑定，然后导航至 `GET /login`，传入 `app_id`、`redirect_uri` 和 `state`。回调必须逐字匹配登记值，可用 HTTPS 或回环 HTTP。回调地址禁止用户名、密码、片段和预设的 `code`、`state` 参数。
- 应用回调收到 `code` 和 `state` 后先核验自己的 `state`。应用后端用 HTTP Basic（应用 ID 和客户端密钥）向 `POST /api/apps/login/exchange` 提交 JSON `{ "code": "...", "redirectUri": "..." }`。两分钟内可兑换一次，返回 UniHub `userId`。接入应用用它建立自己的会话。

## 犇马设备登录与注册

服务端通过 `UNIHUB_DEVICE_APP_ID` 指定可使用设备授权的犇马应用。默认值为中国区应用 `909e1319-20f9-492c-a659-5d3d24bdcf9a`。其他账区及私有部署应设为本库已启用的犇马应用 UUID。设备客户端通过 `OPENCHAMBER_UNIHUB_APP_ID` 使用相同的 UUID，本地联调时将犇马的 `OPENCHAMBER_UNIHUB_API_URL` 指向本地 UniHub。此流程只需要公开的应用 ID。

新版犇马在自己的登录窗口中调用原生 JSON API。每个请求都提交并校验上述 pinned `appId`，认证仍在服务端完成 Logto Experience、OIDC 授权码、PKCE、state、nonce 和 ID Token 校验。响应不设置门户 Cookie，原生授权也不需要 CSRF。

1. `POST /api/device/native/login` 接受 `{appId,username,password}`。只有一个可用付款账户时返回 `{status:"issued",accessToken,expiresAt}`，并允许该设备按现有资料接口共享头像和显示名。多账户时返回 `{status:"account_required",authorizationId,user,accounts}`，`accounts` 仅含可选账户的 `id`、`name`、`kind`。需要两步验证时返回 `{status:"mfa_required",authorizationId,factors}`。
2. `POST /api/device/native/authorize` 接受 `{appId,authorizationId,accountId,shareProfile}`。服务端重新检查会话、用户、应用和付款账户成员资格，然后返回 `issued`。`shareProfile` 只影响本次设备的写入权限，不撤销其他设备已有的资料授权。
3. `POST /api/device/native/mfa` 接受 `{appId,authorizationId,factor,code}`，支持 `Totp` 和 `BackupCode`。成功后按付款账户数量返回 `issued` 或 `account_required`。验证码错误可重试，成功、过期或已经消费的交互必须重新登录。
4. `POST /api/device/native/register` 接受 `{appId,username,password,email?,displayName?,idempotencyKey}`。`email` 和 `displayName` 分别写入 Logto 的 `primaryEmail` 和 `name` 资料。成功返回 HTTP 201 和 `{registrationId,status:"CREATED",loginRequired:true}`，客户端随后调用原生登录。结果无法确定时返回 HTTP 202 和 `{registrationId,status:"UNKNOWN",loginRequired:false}`。

`authorizationId` 是 10 分钟有效的一次性随机值，服务端只保存其散列。MFA 的 Logto 交互状态使用部署会话密钥加密保存。设备 bearer 最长有效 8 小时，同时受服务端门户会话期限约束，可调用现有 `session`、`store`、`checkout`、`profile`、`activity`、`keys` 和 `logout` 设备接口。

密码登录和注册按真实 socket 来源与应用进行每分钟 30 次限额，来源只以会话密钥 HMAC 保存到 `native_device_requests`。限额检查同时清理过期的短期授权记录。注册幂等记录继续保留，不随短期授权过期删除。

注册幂等键按应用隔离，数据库 advisory lock 串行处理同一键。`native_device_registrations` 保存注册 ID、请求 HMAC、HTTP 状态和最终 JSON 响应，密码仅参与 keyed HMAC 计算。相同键和相同请求返回原状态及响应，相同键和不同请求返回 HTTP 409 `{error:"idempotency_conflict"}`。进程中断留下的未完成记录按 `UNKNOWN` 终结，后续重放不会再次创建账号。

资料与密码分别计算 HMAC。已有幂等记录可用原键免密查询结果，资料不一致时仍返回冲突，新注册则必须提供密码。

原生错误统一使用 JSON `error`。密码策略失败返回 HTTP 422 `{error:"invalid_password",password_issues:[...]}`，登录或 MFA 凭据错误为 `invalid_credentials`，账号冲突为 `registration_conflict`。其他错误包括 `invalid_request`、`platform_registration_password_required`、`idempotency_conflict`、`interaction_required` 和 `rate_limited`。限流响应包含正整数 `retry_after` 秒数及匹配的 `Retry-After` 响应头。

旧客户端继续使用以下设备码网页流程，原有 `/api/device/start`、`/api/device/token` 和网页授权行为保持不变。

犇马设备登录、注册、两步验证、找回密码和授权确认使用犇马品牌。服务端根据设备请求记录、启用状态和配置的应用 UUID 识别此流程。用户核对实际应用、设备码和付款账户后才能授权。商品与结算页面由犇马客户端通过设备 API 渲染。

设备登录的 OIDC `state` 含有服务端签发的用途标记。登录事务过期、Cookie 丢失或同一回调重复打开时，仍可据此显示犇马失败页。此标记仅用于选择页面；登录仍须通过原事务的状态、PKCE 和 nonce 校验。如果事务和有效标记同时缺失，回调沿用门户失败入口 `/?login=failed`。

授权确认可额外允许犇马读取和修改统一用户的头像和显示名。每个设备的写入权限独立，后续授权不会提升旧设备。拒绝该项不影响设备登录和购买。`GET /api/device/profile` 返回当前用户的资料，`PATCH` 只接受 `displayName`。`PUT /api/device/profile/avatar` 接受 `contentType` 和 `dataBase64`，PNG/JPEG 输入最多 512 KiB，服务端解码、限制尺寸并规范化为 256×256 PNG。`GET /api/device/profile/avatar` 仅向当前已授权用户返回图片。写入必须有此应用的资料授权；姓名在统一用户账户保存，其他已授权应用读回同一资料，后续登录不会用旧身份来源名称覆盖它。原有设备的登录和购买不受新资料授权影响。

`GET /api/device/keys`、`POST /api/device/keys`、`POST /api/device/keys/:id/rotate` 和 `DELETE /api/device/keys/:id` 管理当前设备应用、用户和付款方下的 API 密钥。完整密钥只在创建或轮换响应返回。`GET /api/device/activity` 返回相同授权范围内的真实调用、结算和现金汇总，不把其他用户或其他应用的数据混入。设备写操作会重新校验原授权仍然有效。

1. 设备向 `POST /api/device/start` 发送 JSON `{"appId":"<uuid>","intent":"login"}`，注册时将 `intent` 设为 `register`。响应包含 `verificationUrl`、`userCode`、`deviceCode`、`interval` 和 `expiresIn`。设备向用户显示 `userCode`，在浏览器打开 `verificationUrl`，并在设备端保管 `deviceCode`。轮询间隔 `interval` 和请求有效期 `expiresIn` 均以秒计，当前分别为 5 秒和 600 秒。
2. 浏览器登录或注册后返回设备验证页。已有门户会话的用户可以继续使用当前账号，或点击“创建并使用其他 UniHub 账号”。用户输入犇马显示的设备码。有多个可用账户时，可在此页为设备选择个人或企业付款账户，默认选中门户当前账户。确认页列出付款账户名称和 UUID。用户核对应用、账号、付款账户、权限和设备码，再点击“确认授权”或“拒绝”。连续输错 5 次会终止该请求。门户的“授权安全中心”记录本次授权。
3. 设备按 `interval` 向 `POST /api/device/token` 发送 `{"appId":"<uuid>","deviceCode":"<deviceCode>"}`。成功返回 `{"accessToken":"<token>","expiresAt":"<ISO 8601 UTC>"}`。同一设备请求只能兑换一次。错误响应的 `error` 字段为 `authorization_pending` 时继续等待，`slow_down` 时至少等待 HTTP `Retry-After` 指定的秒数，`expired_token` 或 `access_denied` 时终止轮询。
4. 使用 `Authorization: Bearer <accessToken>` 调用 `GET /api/device/session`，返回 `{"user":{"id":"<uuid>","name":"…","email":"…"},"accountId":"<uuid>","expiresAt":"<ISO 8601 UTC>"}`。姓名和邮箱始终为字符串，未填写的字段返回空字符串。设备商店、购买和充值 API 使用同一授权。设备会话最长 8 小时，到期时间也受批准它的门户会话限制。门户切换付款账户后，设备继续使用批准时的账户。每次请求均检查应用状态、门户会话、应用授权和账户成员资格。
5. 使用同一 Bearer 调用 `POST /api/device/logout` 退出当前设备，成功返回 HTTP 204。退出批准授权的门户会话也会使关联设备失效。在“授权安全中心”中撤销犇马授权会使该用户已批准的犇马设备失效。失效的 Bearer 访问受保护接口时返回 HTTP 401。

设备商店使用 `GET /api/device/store` 读取已选付款账户的商品、钱包、积分和订单。`POST /api/device/checkout` 使用发布版本 `versionId`、档位 `tierId` 和 UUID `idempotencyKey` 购买。订阅或升级可显式传入 `autoRenew: true` 选择连续订阅价，省略时使用普通售价。升级先用 `operation: "quote"`、同一版本、档位及续订选择查询报价，再提交旧订阅 ID 和预计返还额。重试时须沿用幂等键及原购买条件。通过 `POST /api/device/topups` 发起充值，提交渠道、最小货币单位金额及 UUID 幂等键，使用 `GET /api/device/topups/:id` 查询该笔充值。

服务端仅保存设备码和令牌的散列。每个 TCP 对端 IP 每分钟最多发起 30 次设备请求。反向代理后的用户共用该代理 IP 的额度，变更 `Forwarded` 或 `X-Forwarded-For` 请求头不会改变计数。每次发起请求时服务端清理过期记录，全库最多允许 10,000 个尚在有效期内、等待用户确认或等待设备兑换的请求。已签发会话和已拒绝的请求均释放该额度。

## 企业账户

使用 `POST /api/accounts/enterprises` 创建企业，`POST /api/session/account` 以 `accountId` 切换付款账户。企业管理员通过 `GET /api/accounts/:accountId/members` 查询成员，通过 `PUT` 或 `DELETE /api/accounts/:accountId/members/:userId` 授权或移除。授权提交 `role`、`canRecharge`、`canPurchase` 和 `hasSeat`。企业所有者可管理管理员及普通成员。管理员可以管理普通成员，并只能授予自身持有的充值与购买权限。

`GET /api/active-account/permissions/:action` 供当前付款账户做阶段一权限检查，支持 `recharge`、`purchase`、`issue-key`。充值和购买权限分别设置。普通成员购买还需有效席位，企业所有者与获准的管理员可在无席位时为企业采购。企业成员领用 Key 需要席位。成员被移除时，原付款账户失去授权，用户可以用原会话切回个人账户。

企业成员另有免费与付费类型。所有者和管理员可在成员表中切换，或在创建邀请时选择。免费成员不占用付费应用席位，不能签发、轮换或使用企业模型 Token Key；降为免费时，已有席位立即释放，已有模型 Key 立即撤销。旧成员、未指定类型的邀请和旧版成员更新请求保持原有付费语义。企业所有者或管理员身份本身不改变免费或付费类型。

犇马设备登录后，`GET /api/device/session` 在企业身份外返回 `accessTier` 和 `usageMode`。免费成员为 `free` / `included`，客户端据此使用应用内置免费额度，无需创建模型 Key。设备授权仍使用短期访问令牌验证登录身份，该令牌不是模型 API Key。

## 测试

使用可以创建 Schema 的专用 PostgreSQL 测试数据库运行 `UNIHUB_TEST_DATABASE_URL=postgresql://… npm test`。测试用例创建并清理各自的 Schema，使用本地签名 OIDC 服务覆盖登录、退出和应用交接。

[开源集成实施方案](docs/architecture.md) · [后台 API 评估](docs/integration-api-assessment.md) · [开发任务拆分](docs/superpowers/plans/2026-11-26-unihub-rebuild.md)

运营后台的商品浏览器回归使用同一套独立 PostgreSQL 测试库。安装前端依赖后，在 `web` 目录运行 `npx playwright install chromium`，回到仓库根目录运行 `UNIHUB_TEST_DATABASE_URL=postgresql://… npm run test:admin-ui`。已有 Chromium 时，也可通过 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 指定浏览器。该用例从后台编辑两张已上架商品，只发布其中一张，并从客户货架与不可变历史快照核对结果。

### 企业内的多层分组

在控制台的企业成员页，企业所有者和管理员可创建自定义名称的分组，选择企业根目录或任一已有分组作为上级。分组没有预设类型或层数限制，同级名称唯一。移动分组会连同下级一起移动，保留已有成员归属。删除有下级的分组前，需先移动或删除下级。企业成员可直接加入任意层级的多个分组；普通成员能看到自己加入的分组及其完整路径。移除企业成员时会清理其全部归属。付款账户、角色、席位和消费权限仍由企业管理。

`GET /api/accounts/:accountId/groups` 返回可见的分组及各自的 `parentId`。向同一路径提交 `POST {name,parentId}` 创建分组；省略上级或传 `null` 表示企业根目录。对 `/:groupId` 使用 `PUT {name,parentId}` 更新，省略上级表示保留原位置，传 `null` 表示移到根目录。使用 `DELETE` 删除叶子分组。对 `/:groupId/members/:userId` 使用 `PUT` 加入或 `DELETE` 移出。平台运营使用相同操作，前缀为 `/api/admin/enterprises/:accountId/groups`，需要平台管理员身份。所有写操作均需门户会话和 CSRF。
