# AgentWiki 统一登录

在 UniHub 登记 AgentWiki，回调指向 AgentWiki 的 `/api/auth/unihub/callback`，将应用 ID 和一次性显示的客户端密钥配置在 AgentWiki 服务端。两侧均默认关闭。

从 AgentWiki 发起登录时，已有 UniHub 会话直接返回。首次使用原 AgentWiki 邮箱和密码时，UniHub 在同机 PostgreSQL 内验证启用接入前已存在的人类账号。验证通过后通过 Logto Management API 建号，沿用原显示名和密码，并在 UniHub 保存原邮箱登录别名。AgentWiki 旧注册流程未验证邮箱归属，Logto 的主邮箱及邮件找回需另行验证。当前租户若强制主邮箱或手机号，旧账号仅凭原密码无法完成首次接入，服务将提示完成 UniHub 的资料验证并在建号前停止。此后密码由 Logto 验证，初始迁移只执行一次。UniHub 已有主邮箱优先，关联既有账号须通过原 AgentWiki 身份验证。新建 AgentWiki 账号可通过常规 UniHub 注册和关联流程接入。

## 部署

1. 在 AgentWiki PostgreSQL 创建专用普通登录角色，仅授予连接数据库的权限。以数据库管理员执行 `psql -X -v ON_ERROR_STOP=1 -v login_role=角色名 -d agentwiki -f password-proof.sql`。首次安装时间确定旧账号范围。登录角色只能执行核验函数，无需表的读写权限。使用本地 Unix socket 并配置对应的本机认证方式。
2. 向 UniHub 服务提供客户租户的 Logto Management M2M 客户端。此客户端需要精确查找用户及新建用户。Logto OSS 客户租户的管理资源及权限范围由部署管理员核对。密钥仅放在服务端。核验接口只在原密码匹配后返回本次新生成的 bcrypt 摘要。
3. 配置下表，更新 UniHub 服务。先用独立测试应用、合成旧账号验收。确认 Logto 建号及重复登录、原工作区回跳成功后，在 AgentWiki 配置同一应用，启用 `UNIHUB_APP_LOGIN_ENABLED`。原协议开关 `UNIHUB_IDENTITY_ENABLED` 保持关闭。

| UniHub 服务设置 | 用途 |
| --- | --- |
| AGENTWIKI_LOGIN_ENABLED | 设置为 true 启用 |
| AGENTWIKI_APP_ID | 已登记的 AgentWiki 应用 UUID |
| AGENTWIKI_PG_SOCKET、AGENTWIKI_PG_PORT | AgentWiki 本地 PostgreSQL socket 目录和端口 |
| AGENTWIKI_PG_DATABASE、AGENTWIKI_PG_USER、AGENTWIKI_PG_PASSWORD | 数据库、专用角色和本机认证所需密码 |
| AGENTWIKI_LOGTO_M2M_ID、AGENTWIKI_LOGTO_M2M_SECRET | 客户租户 M2M 身份 |
| AGENTWIKI_LOGTO_RESOURCE | 客户租户 Management API 资源标识 |

回退登录入口时先关闭 AgentWiki 的新协议开关，恢复原生登录。已建立的 UniHub 账户与绑定应保留；移除 UniHub 的接入配置会同时停用迁移账号的邮箱别名解析。
