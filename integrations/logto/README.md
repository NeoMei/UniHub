# UniHub 的用户登录页

普通用户的登录、注册、验证码校验、找回密码、两步验证、错误提示、退出及账号业务界面均由 UniHub 同域提供（`/login`、`/register`、`/forgot-password`、`/auth/code/send`、`/auth/code/verify`、`/auth/code/resend`、`/login/mfa`、`/logout`）。UniHub 服务端通过独立 `CookieJar` 调用 Logto Experience API，并继续通过标准 OIDC（PKCE、`state`、`nonce`、签名校验与 `issuer + sub`）建立会话。

### 动态感知邮箱 / 手机号验证码注册与找回密码

UniHub 会自动读取 `${LOGTO_ISSUER}` 同源的 `/api/.well-known/sign-in-exp`（内存缓存 30 秒，无需重启 UniHub）：

1. 在运营入口 `https://unihub.quukk.com/auth`（Logto Console）中配置 **Email Connector**（如 SMTP / 阿里云邮件推送 / Resend）和/或 **SMS Connector**（如阿里云短信 / 腾讯云短信）。
2. 在 **Sign-in experience → Sign-up and sign-in** 中开启：
   - **Sign-up**：按需勾选 `Email`、`Phone`、`Username`，并勾选 `Verify at sign-up` 与 `Create your password`。
   - **Sign-in**：为 `Email` / `Phone` 开启 `Password` 和/或 `Verification code`（同时自动开启对应渠道的 **Forgot password** 找回密码）。
3. 配置生效后，UniHub 的 `/register`、`/login`、`/forgot-password` 将在 30 秒内自动切换并展示对应的邮箱/手机号标签页、验证码发送/重发与找回密码入口；犇马（SuperWagie）客户端也会通过 `/api/device/native/methods` 自动同步手机号注册与短信验证码登录方式。

### 阿里云短信服务（Dysmsapi `2017-05-25 / SendSms`）配置说明

Logto 1.46 内置官方 **阿里云短信服务（`@logto/connector-aliyun-sms`）** 连接器，底层直接调用阿里云 `Dysmsapi / 2017-05-25 / SendSms` 接口，无需在 UniHub 额外配置阿里云密钥：

1. **阿里云短信模板前提**：
   - 在阿里云短信控制台「国内消息」中申请已审核通过的**短信签名**（`signName`）和**验证码模板**（`templateCode`，如 `SMS_xxxxxxxxx`）。
   - 模板内容需使用 `${code}` 作为验证码占位符（例如：`您的验证码为：${code}，5分钟内有效，请勿泄露。`），Logto 发送时会自动传入 `TemplateParam={"code":"xxxxxx"}`。
   - 建议为该用途创建最小权限 RAM 子账号，仅授予 `AliyunDysmsFullAccess`（或精确到 `dysmsapi:SendSms`）权限。
2. **在 Logto 后台（`https://unihub.quukk.com/auth`）添加 SMS Connector**：
   - 进入 **Connectors → Email and SMS connectors → Add SMS connector → 阿里云短信服务（Aliyun Short Message Service）**。
   - 填入如下配置（若只申请了 1 个通用验证码模板，可将所有 `usageType` 均指向同一个 `templateCode`）：

```json
{
  "accessKeyId": "<RAM_ACCESS_KEY_ID>",
  "accessKeySecret": "<RAM_ACCESS_KEY_SECRET>",
  "signName": "<已审核通过的短信签名>",
  "templates": [
    { "usageType": "SignIn", "templateCode": "SMS_XXXXXXXXX" },
    { "usageType": "Register", "templateCode": "SMS_XXXXXXXXX" },
    { "usageType": "ForgotPassword", "templateCode": "SMS_XXXXXXXXX" },
    { "usageType": "Generic", "templateCode": "SMS_XXXXXXXXX" }
  ]
}
```

   - 使用界面内置的「发送测试短信」填入中国大陆手机号（含 `86` 前缀，如 `8613800138000`）确认下发成功并保存。
3. **在 Sign-in experience → Sign-up and sign-in 中启用手机号**：
   - **Sign-up**：勾选 `Phone number`（可与 `Email` 共存），勾选 `Verify at sign-up`；按需决定是否开启 `Create your password`（关闭则支持纯短信验证码免密注册，开启则验证码校验后设置密码）。
   - **Sign-in**：为 `Phone number` 开启 `Verification code`（同时自动启用短信验证码找回密码 `forgotPassword.phone`）。
4. **开启同一账号邮箱与手机号互绑（Account API）**：
   - 在 Logto 后台进入 **Sign-in & account → Account center**，开启 **Enable Account API**，并将 **Primary email** 与 **Primary phone** 均设为 **`Edit`**（**Password** 设为 `ReadOnly` 或 `Edit`，用于探测无密码纯短信用户以自动切换为验证码核验；通过后台界面保存会立即刷新 Logto 缓存，若通过下方 `unihub-login.sql` 直接写库则需重启一次 Logto 容器刷新 `account-center` 缓存）。
   - 若阿里云短信需要区分身份核验与换绑模板，可在 SMS Connector `templates` 中额外补充 `UserPermissionValidation` 与 `BindNewIdentifier`（未单独配置时，Logto 会自动回退使用 `Generic` 模板）。
   - 开启后，已登录用户可在 UniHub 门户「个人资料」（`/console/profile`）或接入设备端（`/api/device/profile/contact/*`）先校验当前账号身份（密码或原邮箱/手机验证码），再校验新邮箱/手机号验证码完成补绑或换绑；绑定完成后邮箱与手机号均可登录同一账号，已被其他账号占用的号码会被自动拦截（`409 identifier_already_in_use`）。
5. **生效核验**：
   - 检查 `GET https://auth.quukk.com/api/.well-known/sign-in-exp` 与 `GET https://auth.quukk.com/api/.well-known/account-center`，确认 `signUp.identifiers` 含 `"phone"`、`signIn.methods` 含 `phone + verificationCode: true`、`forgotPassword.phone` 为 `true`，且 `account-center` 的 `enabled: true`、`fields.email` 与 `fields.phone` 均为 `"Edit"`。
   - 30 秒缓存刷新后，打开 `https://unihub.quukk.com/register`、`https://unihub.quukk.com/login`、`/console/profile` 及犇马客户端即可使用手机号短信注册、登录以及同账号邮箱/手机号绑定。
   - 纯手机号注册用户在 UniHub 的默认显示名称会自动脱敏为 `138****8000`，规范化手机号存储在 `users.phone` 字段中。

`auth.quukk.com` 继续承担 OIDC、Experience API、Account API、Management API 及开发 Demo 入口。`unihub-login.sql` 配置 CN 部署的 Logto 1.46 默认租户，更新品牌字段、主色、缺失会话的返回地址、两个中文标题及 Account API 的邮箱/手机号编辑权限；`customer-pages.conf` 在 `auth.quukk.com` 的 TLS server 中将直接访问 `/account`、`/unknown-session` 等页面路径的访客送回 UniHub。执行前在 Logto 后台核对租户和应用范围，保存现有品牌、返回地址和中文标题。以具有默认租户配置权限的数据库连接执行：

```sh
psql --no-psqlrc -f unihub-login.sql
```

可在 Logto 自带的 Sign-in experience、Account center 和 Languages 设置中维护这些字段。上线时应同时验证 UniHub 同域登录/注册/错误重试/退出、首次登录最小范围 `/consent` 授权、个人资料页同账号邮箱/手机号补绑与换绑、直接打开 `auth.quukk.com` 客户页面的返回目标、公开 discovery 的 issuer，以及运营方 `/auth` 入口。

在 `auth.quukk.com` 的 TLS server 中引入 `customer-pages.conf`。该部署已屏蔽客户租户的预置 `/account` Web 页面，旧账号页面链接统一打开 UniHub「授权安全」，账号绑定与资料修改均由 UniHub 服务端调用 Account API 完成。开发用 Demo、OIDC 端点、Management API 以及 UniHub 运营方的 `/auth/account` 继续由各自原生路由提供。
