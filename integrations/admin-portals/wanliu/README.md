# 万流（LLMRouter）公网公开站与 UniHub Token 服务交接入口

`llmrouter.quukk.com` 作为独立接入 UniHub 的 **万流（LLMRouter）Token 服务应用**（`LLMROUTER_APP_ID = b4e9c210-6f3a-4d8e-9a12-7c5f80e319ab`）对外提供两层能力：

1. **公开门户、品牌规范与接入文档直出**：浏览器访问 `/`（首页）、`/docs`（Agent / SDK 接入文档）、`/about`、`/brand`（及 `/brand/`、`/brand.html`、`/en/brand/`）、`/privacy-policy`、`/user-agreement` 时直接展示万流公开站页面。
2. **登录、购包、充值、模型目录与 `uh_live_` API Key 管理交接至 UniHub（彻底屏蔽原生 `sk-` 账本）**：
   - 注册 `/sign-up`、`/register` → UniHub `/handoff?...&action=issue_key&state=llmrouter-signup&intent=register`
   - 登录 `/sign-in`、`/login` → UniHub `/handoff?...&action=issue_key&state=llmrouter-signin`
   - 密钥 `/keys`、`/tokens`、`/console/token` → UniHub `/handoff?...&action=issue_key&state=llmrouter-keys`
   - 套餐与积分包 `/pricing`、`/store`、`/topup`、`/subscription` → UniHub `/handoff?...&action=checkout&state=llmrouter-store`
   - 同源模型与价格 `/models`、`/rankings` → UniHub `/handoff?...&action=models&state=llmrouter-models`
   - 钱包充值 `/wallet`、`/console/topup` → UniHub `/handoff?...&action=recharge&state=llmrouter-wallet`
   - 其余原生用户后台路径（`/dashboard`、`/console`、`/usage-logs`、`/chat`、`/playground`、`/profile` 等）均交接至 UniHub `/handoff`（`action=issue_key`），不向终端用户暴露 New API 原生独立账号或 `sk-` 余额体系。
   - 目标 URL 清空来源片段并丢弃未授信查询参数；仅在 `ref` 严格匹配 `^[A-Za-z0-9]{6,16}$` 时向 UniHub 透传 `&ref=<邀请码>` 以完成分销合伙人 10% 返佣归因。

平台管理员从 UniHub 的 `/llmrouter` 进入万流的 `/operator-console`。此入口设置仅限万流域名的会话 Cookie（`wanliu_native_ui=1`）并打开 `/dashboard`。在该浏览器会话中，刷新后台页面和通过 Logto 登录均使用万流原生管理后台页面。Cookie 只记录导航偏好，万流独立验证登录会话、API Key 和角色权限。

## 部署

1. 先在对应服务区的 UniHub 执行种子发布 `LLMRouter` 独立应用、商品卡与全量模型路由：
   ```sh
   node --env-file=.env src/seed/run-llmrouter-seed.js
   ```
2. 在万流 `release/wanliu-rc52` 源码应用公开站 Handoff 补丁 `integrations/wanliu/router-rc52-unihub-token-app.patch` 并构建 `web/dist`。
3. 在 `llmrouter.quukk.com` 的 Nginx 配置中，将 `navigation.http.conf` 引入 `http` 层，将 `navigation.server.conf` 和 `headers.inc` 引入该域名的 HTTPS server。保留已有反向代理、计费桥（`Bearer uh_live_`）转发、连接升级和响应头配置。如果上游的 location 自行声明了 `add_header`，需要在那里同时引入 `headers.inc`。对照生效配置执行 `nginx -t` 后重载 Nginx。

规则只处理可识别的顶层 HTML 导航。iframe、SDK 请求（`/v1/*`）和协议回调按原路径发送到网关。旧客户端缺少 Fetch Metadata 时，用明确的 HTML `Accept` 判断页面导航。

## 本地验收

```sh
WANLIU_GATEWAY_BIN=/path/to/wanliu-rc52 NGINX_BIN=/path/to/nginx python3 test-nginx.py
```

测试启动临时 SQLite 网关、Nginx 和回环模型服务，覆盖公开站直出（`/`、`/docs`、`/about`）、UniHub Handoff 分类跳转、分销 `ref` 白名单透传与脏参数剥离、iframe、API Key 推理、运维 `/operator-console` 原生后台、角色权限及 WebSocket 升级。
