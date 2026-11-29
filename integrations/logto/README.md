# UniHub 的用户登录页

普通用户的登录、注册、错误提示、退出及账号业务界面均由 UniHub 同域提供（`/login`、`/register`、`/logout`、`POST /login`、`POST /register`）。UniHub 服务端通过独立 `CookieJar` 调用 Logto Experience API，并继续通过标准 OIDC（PKCE、`state`、`nonce`、签名校验与 `issuer + sub`）建立会话。

`auth.quukk.com` 继续承担 OIDC、Experience API、Management API 及开发 Demo 入口。`unihub-login.sql` 配置 CN 部署的 Logto 1.46 默认租户，更新品牌字段、主色、缺失会话的返回地址和两个中文标题；`customer-pages.conf` 在 `auth.quukk.com` 的 TLS server 中将直接访问 `/account`、`/unknown-session` 等页面路径的访客送回 UniHub。执行前在 Logto 后台核对租户和应用范围，保存现有品牌、返回地址和中文标题。以具有默认租户配置权限的数据库连接执行：

```sh
psql --no-psqlrc -f unihub-login.sql
```

可在 Logto 自带的 Sign-in experience 和 Languages 设置中维护这些字段。上线时应同时验证 UniHub 同域登录/注册/错误重试/退出、首次登录最小范围 `/consent` 授权、直接打开 `auth.quukk.com` 客户页面的返回目标、公开 discovery 的 issuer，以及运营方 `/auth` 入口。

在 `auth.quukk.com` 的 TLS server 中引入 `customer-pages.conf`。该部署已关闭客户租户的原生 Account Center，旧账号页面链接统一打开 UniHub「授权安全」。开发用 Demo、OIDC 端点、Management API 以及 UniHub 运营方的 `/auth/account` 继续由各自原生路由提供。
