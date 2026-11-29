# UniHub 的用户登录页

普通用户从 UniHub 发起登录。Logto 在 `auth.quukk.com` 展示 UniHub 标志和中文登录或注册标题，并使用已有的 OIDC 交互、验证方式和回调。直接访问登录或注册页时，Logto 通过原生 `unknownSessionRedirectUrl` 将没有有效交互的访客送回 UniHub 首页。

`unihub-login.sql` 配置 CN 部署的 Logto 1.46 默认租户，更新品牌字段、主色、缺失会话的返回地址和两个中文标题。该租户的其他应用会共享登录外观。执行前在 Logto 后台核对租户和应用范围，保存现有品牌、返回地址和中文标题。以具有默认租户配置权限的数据库连接执行：

```sh
psql --no-psqlrc -f unihub-login.sql
```

可在 Logto 自带的 Sign-in experience 和 Languages 设置中维护这些字段。上线时应同时验证从 UniHub 发起的真实登录交互、直接打开登录页的返回目标、公开 discovery 的 issuer 和运营租户的原有外观。

在 `auth.quukk.com` 的 TLS server 中引入 `customer-pages.conf`。该部署已关闭客户租户的原生 Account Center，旧账号页面链接统一打开 UniHub「授权安全」。开发用 Demo、OIDC 端点、Management API 以及 UniHub 运营方的 `/auth/account` 继续由各自原生路由提供。
