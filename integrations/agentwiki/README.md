# AgentWiki 统一登录

在 UniHub 登记 AgentWiki 并填写回调 `/api/auth/unihub/callback`。将应用 ID、客户端密钥、UniHub 地址及完整回调配置在 AgentWiki 服务端。AgentWiki 的新开关为 `UNIHUB_APP_LOGIN_ENABLED`，旧协议开关 `UNIHUB_IDENTITY_ENABLED` 保持关闭。

首次登录先走 UniHub 原有的邮箱密码登录。对于没有中央账户的老用户，UniHub 核验原 AgentWiki 密码，并在 Logto 的注册交互中设置相同密码。用户收到并通过一次邮箱验证码后，UniHub 校验 OIDC 主体、已验证的邮箱以及原账号状态，关联原用户 ID。显示名沿用原名。后续使用中央账户直接登录或复用 UniHub 会话。已有账号发生邮箱冲突时按原有身份验证与绑定流程处理。生产配置需要开启邮件注册验证及邮箱密码登录。旧密码不符合 Logto 注册策略时，验证页会提示设置 UniHub 密码。

## 部署

1. 在 AgentWiki PostgreSQL 创建专用普通登录角色，授予连接权限。以数据库管理员执行 `psql -X -v ON_ERROR_STOP=1 -v login_role=角色名 -d agentwiki -f password-proof.sql`。首次安装时间确定老用户范围。角色只需执行原密码验证和账号状态检查两个函数。
2. 在 UniHub 配置 `AGENTWIKI_LOGIN_ENABLED=true`、`AGENTWIKI_APP_ID`、`AGENTWIKI_PG_SOCKET`（默认使用同机 127.0.0.1，也可指定 Unix socket 目录）、`AGENTWIKI_PG_PORT`、`AGENTWIKI_PG_DATABASE`、`AGENTWIKI_PG_USER` 及本机认证所需的 `AGENTWIKI_PG_PASSWORD`。建号使用 Logto 的邮箱注册流程。
3. 使用隔离测试用户验证首次邮件验证、再次登录与回调，再启用 AgentWiki 开关。关闭 AgentWiki 开关可恢复原登录入口。保留已创建的身份和绑定。
