# UniHub 的 Lago 管理入口

原生 Lago v1.57.0 中文管理界面挂在 `https://unihub.quukk.com/paylab/`。发布物是 `stage/` 的内容，含 HTML、图标、字体、WASM 和按需加载的页面。此目录仅本地暂存，由 Git 忽略。

## 主机接入

1. 将 `stage/` 的内容部署为主机 Nginx 可读的 `/srv/unihub-admin-portals/paylab/`，使 `/srv/unihub-admin-portals/paylab/index.html` 直接存在。主机使用标准 MIME 配置。
2. 在 `unihub.quukk.com` 的 TLS server 内与父项目的 `../common.conf` 一同 include 本目录的 `locations.conf` 和 `document-download.conf`。所有外部私有入口先走运营员鉴权。SPA 和静态资源均由主机读取。原前端容器仅提供 `/paylab/env-config.js` 的公开运行时设置。
3. 按父项目流程执行主机配置检查和切换。此交付只做了本地切换模拟。

| 公开路径 | 处理方式 |
| --- | --- |
| `/paylab` | 鉴权后 308 到带斜线的路径，保留查询字符串 |
| `/paylab/...` | 由 React Router 处理组织、客户、账单和登录等路由 |
| `/paylab/assets/...`、生产 favicon | 精确读取文件，缺失返回 404 |
| `/paylab/env-config.js` | 读取 127.0.0.1:18780 的原生配置 |
| `/paylab/api/graphql` | 同源 POST，转给 127.0.0.1:18781/graphql |
| `/paylab/api/cable` | 同源 WebSocket，转给 127.0.0.1:18781/cable |
| 其他 `/paylab/api/...` | 鉴权后返回 404 |

Lago 使用独立的管理员登录令牌和组织 ID。上游请求头采用白名单，Cookie 被清空，后台 401 原样返回。ActionCable 使用 Lago 自己的协商子协议。静态响应禁止嵌入和共享缓存。源站的原生根站、对外 REST API 及 Webhook 配置保持独立。

### 自建实例超管

UniHub 的「打开 Lago 原后台」和直接打开 [Lago 原生登录页](https://unihub.quukk.com/paylab/login) 均可选择「使用 UniHub 登录」。获得实例授权的账号通过原生组织选择器切换组织。创建新组织后刷新选择器即可进入。技术成员记录用于把账务操作归属到实际操作者和目标组织，其租户角色列表为空。

实例所有者在 Lago API 主机上操作。先用本目录的 Dockerfile 和两份 API 补丁构建镜像，在启用该镜像前依次执行迁移 `20261201010000` 至 `20261201010003`。每次授权或撤销均以配置签发方下已核实的 OIDC subject 为输入。命令复用正常 UniHub 门户和 Logto 客户端的身份验证。

```sh
docker compose exec -e UNIHUB_SUBJECT="$subject" api bin/rails unihub:instance_admin:grant
docker compose exec -e UNIHUB_SUBJECT="$subject" api bin/rails unihub:instance_admin:revoke
```

重复授权保留当前授权编号。撤销立即使该编号签发的会话失效，之后重新授权会生成新编号。将命令输出纳入主机审计日志，可通过日志中的 Lago 用户 ID 和授权编号关联 GraphQL 操作、目标组织、请求编号及结果。撤回应用版本前先撤销已发放的实例角色，以免后续升级时恢复旧授权。

### 关联现有 Lago 组织管理员

此流程对应单个组织。Quukk 管理员的账号及其密码找回流程仅用于管理 Quukk。平台超管需要独立的实例级授权，交付范围及验收条件见[架构设计](../../../docs/architecture.md#lago-实例级超管)。

从 UniHub 打开 Lago 原后台，首次进入选择「登录已有 Lago 管理员账号」。返回后选择「将当前 Lago 管理员账号与 UniHub 关联」。后续选择「使用 UniHub 登录」即可进入原组织。关联使用 OIDC 授权码、PKCE 和专用 API audience。Lago 同时核对签名令牌的主体、UniHub 网关验证的运营员主体和预登记的组织成员。首次关联还需该成员的原生登录会话。

安装时使用 `unihub-api.Dockerfile` 和相邻的 `unihub-api.patch` 构建原生 API 镜像，执行迁移 `20261201000000`。给 API 容器挂载仅本机可读的随机网关密钥文件，通过 `UNIHUB_LAGO_PROXY_KEY_FILE` 指定其路径。Nginx 的 `/etc/nginx/unihub-lago-portal-key.inc` 仅在会话交换 location 中设置同一密钥的 `X-UniHub-Portal-Key` 请求头。Nginx 自行设置运营员主体并丢弃客户端提供的代理头。

在 Logto 数据库演练 `unihub-client.sql` 后，以 `psql -X -v ON_ERROR_STOP=1 -v apply=1` 部署公开 SPA 和五分钟有效的 API audience。核实 UniHub 的 issuer、subject 及 Lago 的具体组织成员后，在 `unihub_identity_links` 建立待关联记录。`verified_at` 必须为空，由用户在两个系统的真实会话完成关联。撤销关联时删除该记录。原生密码和组织角色继续由 Lago 管理。

隔离验收使用临时 PostgreSQL、Redis 和测试签发密钥。通过 `bin/rails runner --skip-executor test-unihub-session.rb` 验证首次关联、真实 Lago 登录、发票 GraphQL 查询、组织范围及撤销。须显式设置 `UNIHUB_FEDERATION_FIXTURE=1` 并按脚本要求使用隔离测试主机。

## 重建

在本目录执行。需要 Git、Node 24、Corepack 和 ripgrep。脚本在独立临时 clone 中使用锁定的 pnpm，并要求输出目录尚不存在。

```sh
./build.sh "$LAGO_CHINESE_CHECKOUT"
```

`LAGO_CHINESE_CHECKOUT` 指向含下述两个提交的本地 Git checkout。默认输出到本目录的 `stage/`。可通过第二个参数更换目标目录，通过 `LAGO_RELEASE_DEPS` 复用锁文件一致的已安装依赖。

构建起点为前端 v1.57.0 的 `1929e99148849758d9f8bfd60fc2cc94c1ab95cc`。两个 `v1.57-chinese-*.patch` 从该版本与中文提交 `be954532ff3cbbd37ed68578ea4a8fc49587b757` 重建实际发布的移植版本。源站原生首页和中文资源与留存的发布物分别逐字节匹配。仅 `paylab.patch` 实现本次子路径适配。设置 `LAGO_FRONT_BASE_PATH=/paylab/` 启用它，默认构建继续使用根路径。

## 验收

`smoke.cjs` 加载本目录 Nginx 片段及父项目的 common.conf，再用回环端口替换外部依赖。Chromium 将正式主机名仅解析到本地 TLS 监听端口。运行需支持 SSL 和 auth_request 的 Nginx、OpenSSL、Playwright 和 graphql。使用独立临时目录安装测试依赖。

```sh
deps=$(mktemp -d)
npm install --prefix "$deps" playwright graphql@16
"$deps/node_modules/.bin/playwright" install chromium
NODE_PATH="$deps/node_modules" node smoke.cjs
```

可通过 NGINX_BIN 和 CHROME 指定可执行文件，通过 LAGO_ROOT_DIST 增测原有根路径产物。模拟服务只接受登录以及读取测试数据的操作。已验证中文密码登录、客户和账单数据显示、登录后恢复带查询参数和哈希的深链接、刷新、忘记密码页、404 页硬跳转、WebSocket 握手、缺失资源、越权拒绝、后台 401 和上游 Cookie 隔离。默认根构建也通过登录页及忘记密码页刷新检查。桌面 1440×900，另检查了 390×844 登录页。浏览器保留该原生版本的 Apollo 弃用提示和重复 ActivityLogDetails fragment 提示。

暂存包有 790 个文件，共 23,953,462 字节。两次独立构建的 790 个交付文件完全相同。首页 SHA-256 为 `fb88179be2d5d2e8e186eb5ba497484676a6b6bffec582e5209303de213984a2`。

源站只读探测验证了预期 Origin 下 GraphQL 的 Query 响应和 ActionCable 的 HTTP 101。公网新路径、真实用户登录、第三方 SSO、邮件送达、文件导出下载与财务写操作未做端到端验收。当前 API 的 LAGO_FRONT_URL 为 `http://127.0.0.1:18780`，密码重置邮件使用此值拼接链接；生产邮件链接和第三方回跳地址需单独对接。

## UniHub 一次性账单模式

在仅由 UniHub 推送已付款订单的部署中，先核对现有套餐、订阅、钱包、收款渠道及其他计费业务均未使用。将本目录下两个 Ruby 文件放在 Compose 主机的 `./invoice-mode/`。在现有 `api.volumes` 追加初始化文件的挂载，并为 `api-clock` 设置下列命令及挂载。保留生产已有的镜像、其他挂载和网络配置。

```yaml
services:
  api:
    volumes:
      - ./invoice-mode/invoice-only.rb:/app/config/initializers/unihub_invoice_only.rb:ro
  api-clock:
    command: ["bundle", "exec", "clockwork", "./invoice-clock.rb"]
    volumes:
      - ./invoice-mode/invoice-clock.rb:/app/invoice-clock.rb:ro
```

运行 `docker compose config -q`，再执行 `docker compose up -d --no-deps api api-clock`。按上文流程同时发布当前版本的前端。运营员从组织首页进入账单。客户、发票项目、贷项通知单、账单模板、税务设置、Webhook、组织管理及审计沿用 Lago 原有权限。后台按成员的实际权限过滤可用业务模块，REST 和 GraphQL 也限制停用模块的写入。定时器复用上游的账单、税务检查与维护任务。API worker 与 PDF 服务继续处理账单工作。这个模式独立于 UniHub 的异步出账开关。

回滚时恢复先前前端、移除这两处挂载和定时器命令，再按相同的 Compose 命令重建两个服务。两个方向均无需数据迁移。隔离验收脚本为 `test-invoice-only.rb`，在空的测试数据库中运行 `bin/rails runner --skip-executor /app/test-invoice-only.rb`，需显式设置 `UNIHUB_INVOICE_FIXTURE=1`。

运营员在账单列表、客户账单或账单详情选择「下载发票」时，浏览器通过同源的 `/paylab/files/` 下载 PDF。入口仅转发 Lago 签名文档和 Active Storage 签名磁盘文件的 GET/HEAD，两步均使用 UniHub 运营员鉴权。签名与有效期由 Lago 校验。回环 API 地址继续供服务端调用。
