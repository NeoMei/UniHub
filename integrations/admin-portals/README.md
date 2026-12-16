# UniHub 管理后台入口

平台管理员登录 UniHub 后，在 `/admin/integrations/subsystems` 进入统一用户目录、模型路由与售价、Lago 组织账单。用户目录显示已登录过 UniHub 的身份和应用运营授权。组织账单通过服务端 REST 接口读取组织与发票，可进入对账页处理 UniHub 出账队列。

默认账单组织沿用部署的 `LAGO_API_URL` 与 `LAGO_API_KEY`。同一 Lago 实例的其他组织可将组织 UUID 和具备组织及发票读取权限的 API Key 配置到服务端 `LAGO_OPERATIONS_ORG_KEYS_JSON`（JSON 对象）。变更后重启 UniHub。每个凭据通过 `GET /organizations` 核对归属，再读取该组织的发票。新增的读取凭据仅供管理页查询，异步出账继续使用部署的默认组织。平台权限沿用 OIDC 签发方和主体配置。

以下是「原生后台」里的高级运维入口。

| UniHub 路径 | 浏览器打开的后台 |
| --- | --- |
| `/llmrouter` | 平台管理员经万流的 `/operator-console` 入口打开原生控制台。已登录万流的浏览器直接进入控制台。首次进入时，可在万流登录页选择已配置的统一身份提供方，完成认证后返回万流。 |
| `/auth` | Logto 管理租户的控制台。UniHub 自身的 OIDC 客户端保留精确回调路径 `/auth/callback`。 |
| `/paylab` | Lago 原生中文账单后台。当前单点登录进入已关联的组织，浏览器通过同域子路径访问账单 API。实例级超管尚待实现。 |

UniHub 运营管理后台的「对账与运维配置」提供这三个入口。访问者先以列入 `UNIHUB_OPERATOR_SUBJECTS` 的身份登录 UniHub，然后使用对应后台的原生账号。浏览器直接打开入口时，未登录的访问者在当前标签页进入 UniHub 登录页，成功后返回原后台入口。未登录的接口请求返回 401。已登录的普通用户收到 403。

将 `common.conf` 与两个后台各自的 location 片段包含在 UniHub 的 **HTTPS server** 内。该 server 需继续拒绝来自公网的 `/internal/` 请求。Nginx 通过内部子请求核验 UniHub 会话。OIDC 回调 `/auth/callback`、验证码表单 `/auth/code/{send,resend,verify}` 及兼容的注册互绑表单 `/auth/register/bind/{send,resend,change,confirm,skip}`（新表单默认已使用 `/register/bind/*`）精确转发到 UniHub。部署前运行 `nginx -t`。

验收时应分别检查匿名浏览器打开三个地址、未登录的 API 调用、普通账号与平台管理员。管理员登录后，在万流打开渠道列表，在 Logto 打开用户列表，在 Lago 打开发票列表。核对浏览器地址和请求来源，同时确认普通用户的 Logto issuer 仍返回原 discovery 文档。

## Logto 的独立管理实例

在运行 Logto 的主机上，`logto.Dockerfile` 将通过 SHA-256 校验的构建包安装到固定摘要的 1.46.0 镜像中。构建上下文只需包含 Dockerfile 和 overlay 压缩包。

```sh
sha256sum -c SHA256SUMS
export LOGTO_PORTAL_IMAGE="unihub-local/logto-console:1.46.0-$(cut -c1-12 SHA256SUMS)"
docker build --network none -f /opt/unihub/v2/integrations/admin-portals/logto.Dockerfile -t "$LOGTO_PORTAL_IMAGE" .
docker compose --env-file /opt/logto/.env -f /opt/unihub/v2/integrations/admin-portals/logto-sidecar.yml up -d
```

独立 Compose 项目从现有 Logto 配置继承数据库连接与加密设置，并接入现有的 Docker 网络。管理租户仅监听主机回环端口 13003，默认租户的管理 API 经 13004 提供。现有 Logto 容器继续负责公共身份认证。Nginx 的 http 层加载 `logto/cookies.http.conf`，UniHub 的 TLS server 加载 `logto/locations.conf`。后者通过相对 Nginx 配置目录的 `logto/` 引入两个请求头配置片段。
