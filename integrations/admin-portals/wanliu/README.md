# 万流公网的用户入口

浏览器直接打开万流的登录页或其他产品页面时，Nginx 将其引导至 UniHub。钱包进入 `/console/wallet`，仪表盘与用量页面进入 `/console`。目标 URL 使用固定路径并清空来源片段。来源查询参数不会传给 UniHub。

平台管理员从 UniHub 的 `/llmrouter` 进入万流的 `/operator-console`。此入口设置仅限万流域名的会话 Cookie 并打开 `/dashboard`。在该浏览器会话中，刷新后台页面和通过 Logto 登录均使用万流原生页面。Cookie 只记录导航偏好。万流独立验证登录会话、API Key 和角色权限。

## 部署

在 `llmrouter.quukk.com` 的 Nginx 配置中，将 `navigation.http.conf` 引入 `http` 层，将 `navigation.server.conf` 和 `headers.inc` 引入该域名的 HTTPS server。保留已有反向代理、连接升级和响应头配置。如果上游的 location 自行声明了 add_header，需要在那里同时引入 `headers.inc`。对照生效配置执行 `nginx -t` 后重载 Nginx。回滚时移除三个 include，再检查并重载。

规则只处理可识别的顶层 HTML 导航。iframe、SDK 请求和协议回调按原路径发送到网关。旧客户端缺少 Fetch Metadata 时，用明确的 HTML Accept 判断页面导航。自定义插件如果注册了新的浏览器协议回调前缀，需要将其添加到协议例外中。

## 本地验收

```sh
WANLIU_GATEWAY_BIN=/path/to/wanliu-rc52 NGINX_BIN=/path/to/nginx python3 test-nginx.py
```

测试启动临时 SQLite 网关、Nginx 和回环模型服务，覆盖页面跳转、iframe、API Key 推理、原生登录、已有会话、角色权限及 WebSocket 升级。
