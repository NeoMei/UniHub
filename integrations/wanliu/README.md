# 万流接入 UniHub v2

万流在同一进程内处理两类凭据。原生 Key 走已有的 New API 路由，UniHub Key 先向 UniHub 查询目录和预扣，再携带专用的原生中继 Key 调用模型。`deepseek:deepseek-v4-pro` 保留普通和流式 chat completions 专用路径；embedding、rerank、生图、多模态 embedding 和 OCR 使用严格响应证据结算。多模态外部路径映射到原生 `/v1/embeddings`，由 Ali adaptor 选择供应商协议。

## 应用到源码并构建

准备与目标实例一致的源码和前端资源，在 UniHub 仓库根目录运行以下命令。已集成 Antigravity Stage 3 的万流 rc.28 使用 `router-rc28.patch`。上游 New API v1.0.0-rc.51（c9c6da278）使用 `router-rc51.patch`。

```sh
integration="$(pwd)/integrations/wanliu"
cd "$WANLIU_SOURCE_DIR"
git apply --check "$integration/$WANLIU_ROUTER_PATCH"
cp -R "$integration/service/wanliubilling" service/
git apply "$integration/$WANLIU_ROUTER_PATCH"
go test ./service/wanliubilling
go build -o new-api .
```

rc.28 保留已有的私有管理、原生渠道、前端和数据存储。启动时用该版本支持的 `SERVER_BIND_ADDRESS=127.0.0.1` 指定监听接口。rc.51 使用 `HOST=127.0.0.1`。原生实例、数据库和前端构建步骤沿用各自的发布流程。

## 生产设置

| 配置 | 值 |
| --- | --- |
| `UNIHUB_V2_BILLING_ENABLED` | `true` |
| `UNIHUB_UPSTREAM_SIMULATOR` | `false` |
| `UNIHUB_REGION`、`UNIHUB_CURRENCY` | `cn`、`CNY` |
| `UNIHUB_INTERNAL_URL` | UniHub 私有入口，根地址 |
| `UNIHUB_GATEWAY_SERVICE_TOKEN` | 与 UniHub 配对的计费服务凭据 |
| `UNIHUB_EXECUTOR_ID` | 当前实例标识 |
| `UNIHUB_UPSTREAM_BASE_URL` | 万流原生根地址，可使用本进程回环地址 |
| `UNIHUB_UPSTREAM_API_KEY` | 专用原生中继 Key，授权 DeepSeek Pro、限制来源与额度 |
| `UNIHUB_OCR_UPSTREAM_BASE_URL`、`UNIHUB_OCR_UPSTREAM_API_KEY` | OCR 独立 provider 根地址与凭据，不复用同进程原生中继 Key |
| `UNIHUB_OCR_UPSTREAM_PATH` | OCR provider 协议路径，默认 `/v1/ocr/parse` |
| `UNIHUB_OCR_MAX_PAGES` | 单次 OCR 页数上界，默认 100；请求必须显式提供不超过此值的 `pages` |
| UniHub 的 `LLMROUTER_ADMIN_URL`、`LLMROUTER_ADMIN_TOKEN` | 指向万流私有入口，用计费服务凭据同步 Key 变更 |

在目标应用的国内定价版本中追加 Pro 路由，并保留现有路由。定义见 `src/commerce/deepseek-pricing.js`。目录显示高峰和空闲分项价。网关以高峰价预扣输入上界与输出限额，再用供应商实际回报的缓存命中、未命中和输出 tokens 按适用时段结算。默认日历覆盖 2026–2027 年。传输结果或用量无法确认时，保留 hold 供 UniHub 对账。可按返回的 hold ID 和原生请求号检查两侧日志。客户端重试同一逻辑请求须复用 `X-Request-Id`。

生产请求必须先得到可调度的预扣上界。文本按 UTF-8 输入字节及协议控制 tokens 计算，rerank 对每个 query/document 对分别计算。生图 `n` 限制为 1–8，不支持未确定数量上限的 sequential generation。多模态仅接受本地可解码的 PNG/JPEG/GIF data URL，单图 64–2048 像素且总像素受限，视频和无法确定规格的远程 URL 在预扣前拒绝。图片响应可按去重后的有效 URL/Base64 产物数结算，其他路由缺少官方 usage 时保留 hold。

## 验收

安装 UniHub npm 依赖，准备 PostgreSQL 的 `initdb`、`postgres` 和本机可执行的候选网关。设置 `PG_BINDIR` 和 `WANLIU_GATEWAY_BIN` 后执行 `node integrations/wanliu/smoke.mjs --mock`。使用 `--real` 时设置原生入口和 QA 中继 Key。详见 `--help`。两种模式均创建一次性数据库和付款账户。真实模式发起一笔最多 8 个输出 tokens 的请求，报告返回的原生请求号、hold、预扣、结算、释放与前后余额。

`node integrations/wanliu/smoke-routes.mjs` 使用相同环境变量启动真实 rc.52 原生 relay 与桥接进程，通过 setup/login API 创建一次性原生 token 和 Ali/Volc 渠道，验证五类外部路由、实际结算数量以及五类无上界请求的调度前拒绝。供应商与 OCR provider 均为本地一次性 HTTP 夹具，不发起付费调用。
