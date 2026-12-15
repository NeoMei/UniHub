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

万流 rc.52 的控制台使用 `router-rc52-chat-module-visibility.patch`。在匹配的网关源码应用该补丁并重建 `web/dist` 后再编译网关。在「系统设置 → 侧边栏模块」关闭聊天区域、游乐场和聊天，概览引导、密钥菜单及旧页面地址会一并生效。

万流 rc.52 作为独立 Token 服务应用对外开放公开门户时，叠加应用 `router-rc52-unihub-token-app.patch` 并重建 `web/dist`（配合 `integrations/admin-portals/wanliu/` 的公网 Nginx 导航规则）：公开首页（`/`）、接入文档（`/docs`）与关于页保留直出，顶栏、首屏、底部行动区与文档中的「开始使用 / 登录 / 获取 API Key / 定价 / 模型目录」统一交接至锁定 `LLMRouter` 应用（`b4e9c210-6f3a-4d8e-9a12-7c5f80e319ab`）的 UniHub Handoff，支持 `?ref=` 推广码跨页保留透传，终端示例统一展示 `uh_live_••••` 与已核验统一模型 ID，不向终端用户暴露原生 `sk-` 账户体系。

万流 rc.52 的同型号多渠道汇聚使用 `router-rc52-shared-model-endpoints.patch`。按调用方可用分组，对同一模型所有启用渠道的协议取交集。模型广场、原生 Key 的模型清单和标准推理协议选择使用这组能力。模型资料可以描述已有协议的路径。

万流 rc.52 的模型管理使用 `router-rc52-flash-catalog-aliases.patch` 把渠道发现的 DeepSeek V4.1 Flash 名称（含 Economy）归入一条模型资料。应用补丁并重建前端和网关后，运营员可以在 `deepseek-flash` 行展开兼容调用 ID，也可以使用旧名搜索。搜索 Economy 的旧 ID 或旧展示名会返回同一条 Flash 资料。已有独立元数据的别名仍可直接管理。

在此基础上应用 `router-rc52-managed-catalog.patch`。计费桥使用中继 Key 请求 `/v1/models?view=model_catalog`，UniHub「模型路由与售价」按该 Key 可用的统一模型、展示名称和兼容 ID 展示。独立 OCR 服务在 UniHub 单列，可继续沿用已发布的计量合同。

随后在原生网关应用 `router-rc52-verified-families.patch`。模型管理和 UniHub 共用以下展示归并。调用旧 ID 时保留其原始渠道、速度、快照和计费合同。

| 统一调用 ID | 新归入的兼容 ID |
| --- | --- |
| `kimi-k3.1-pro` | `k3.1-pro`、`kimi-k3-1-pro-261024`、`kimi/kimi-k3.1-pro` |
| `kimi-k2.7-code` | `kimi/kimi-k2.7-code` |
| `glm-5.3-flash` | `ZHIPU/GLM-5.3-Flash`、`glm-5-3-flash-260828` |
| `deepseek-v4-pro` | `vanchin/deepseek-v4-pro` |
| `qwen3.8-max` | `qwen3.8-max-0902`（固定快照） |

Kimi 高速档在两个目录中独立列出。Kimi K3.1 Pro Highspeed 使用 `k3.1-pro-highspeed`，Kimi K2.7 Code Highspeed 使用 `kimi-for-coding-highspeed`。型号归属见 [Kimi Code 模型配置](https://www.kimi.com/code/docs/kimi-code/models.html)。Qwen 0902 的快照定义见[百炼模型说明](https://help.aliyun.com/zh/model-studio/qwen3-8-max)。

中国区使用 `deepseek-flash`、`deepseek-v4-pro`、`glm-5.3-flash`、`kimi-k2.7-code` 和 `kimi-k3.1-pro` 作为已核对型号的统一调用名。供应商的旧 ID 保留原渠道映射。部署新网关时，在万流原生 PostgreSQL 执行 `router-rc52-unify-kimi-channel.sql`，为 Kimi Coding Plan 增加 `kimi-k3.1-pro → k3.1-pro`，随后刷新渠道缓存或重启原生网关。火山和百炼已有该统一 ID。部署本次模型归并时，同库执行 `router-rc52-unify-kimi-code-channel.sql`，让 `kimi-k2.7-code` 同时可调度百炼和 Kimi Coding Plan（上游 `kimi-for-coding-highspeed`），并执行 `router-rc52-unify-deepseek-flash-channel.sql` 将 `deepseek-flash` 映射到 DeepSeek V4.1 Flash 1214（`deepseek-v4.1-flash-1214` / `deepseek-v4-1-flash-261214` / `vanchin/deepseek-v4.1-flash-1214`），再重启网关以载入配置。后续模型发布新快照时，只需在万流调整渠道映射与 `CatalogFamilies` 选项即可热生效，无需重新编译网关或计费桥。

rc.28 保留已有的私有管理、原生渠道、前端和数据存储。启动时用该版本支持的 `SERVER_BIND_ADDRESS=127.0.0.1` 指定监听接口。rc.51 使用 `HOST=127.0.0.1`。原生实例、数据库和前端构建步骤沿用各自的发布流程。

## 生产设置

| 配置 | 值 |
| --- | --- |
| `UNIHUB_V2_BILLING_ENABLED` | `true` |
| `UNIHUB_UPSTREAM_SIMULATOR` | `false` |
| `UNIHUB_REGION`、`UNIHUB_CURRENCY` | `cn`、`CNY` |
| `UNIHUB_INTERNAL_URL` | UniHub 私有入口，根地址 |
| `UNIHUB_GATEWAY_SERVICE_TOKEN` | 与 UniHub 配对的计费服务凭据 |
| `UNIHUB_NATIVE_USAGE_TOKEN` | **生产必配**（写入 `/etc/unihub-models/native.env`）。同一原生账户的 `usage:read` 令牌，用于通过 `GET /api/log/self?type=2&request_id=...` 定向查询回执。未配置时会回退到受 `CriticalRateLimit`（20 次 / 20 分钟）限制的 `/api/log/token`，高并发下会触发 `HTTP 429 gateway_receipt_rate_limited` |
| `UNIHUB_DEEPSEEK_FLASH_UPSTREAM_MODEL` | 可选。显式覆盖 `deepseek-flash` 转发给原生网关的上游模型名（如 `deepseek-v4.1-flash-1214`）；默认保持 `deepseek-flash` 由原生渠道 `model_mapping` 分发到各 4.1 Flash 1214 渠道 |
| `UNIHUB_DEEPSEEK_FLASH_RESPONSE_MODELS`、`UNIHUB_DEEPSEEK_PRO_RESPONSE_MODELS` | 可选。逗号分隔的附加响应模型名白名单。默认情况下，计费桥每 60 秒自动从万流 `/v1/models?view=model_catalog` 同步 `CatalogFamilies` 的 `compatibilityIds`，升级新快照时只需在万流配置渠道与 `CatalogFamilies` 选项即可热生效，无需重编计费桥 |
| `UNIHUB_RECEIPT_STATE_DIR` | 计费桥专用的持久回执目录，随附 systemd 单元自动创建。已提交的请求在重启后继续核对 |
| `UNIHUB_VIDEO_SPOOL_DIR` | 异步视频专用的持久目录，使用绝对路径，由网关账户独占（权限 0700）。随附 systemd 单元配置为 `/var/lib/unihub-billing-bridge/videos` |
| `UNIHUB_EXECUTOR_ID` | 当前实例标识 |
| `UNIHUB_UPSTREAM_BASE_URL` | 万流原生根地址，可使用本进程回环地址 |
| `UNIHUB_UPSTREAM_API_KEY` | 专用原生中继 Key，其可调用的模型构成网关目录 |
| `UNIHUB_OCR_UPSTREAM_BASE_URL`、`UNIHUB_OCR_UPSTREAM_API_KEY` | OCR 独立 provider 根地址与凭据，不复用同进程原生中继 Key |
| `UNIHUB_OCR_UPSTREAM_PATH` | OCR provider 协议路径，默认 `/v1/ocr/parse` |
| `UNIHUB_OCR_MAX_PAGES` | 单次 OCR 页数上界，默认 100；请求必须显式提供不超过此值的 `pages` |
| UniHub 的 `LLMROUTER_ADMIN_URL`、`LLMROUTER_ADMIN_TOKEN` | 指向万流私有入口，用计费服务凭据同步 Key 变更 |
| UniHub 的 `LLMROUTER_STATUS_BASE_URL` | 运维后台从此根地址读取原生网关的 `/api/status`。分机部署时设为实际网关（如 `https://llmrouter.quukk.com`）。同址部署可省略，默认使用 `LLMROUTER_ADMIN_URL`。 |

在目标应用的国内定价版本中追加 Pro 路由，并保留现有路由。定义见 `src/commerce/deepseek-pricing.js`。目录显示高峰和空闲分项价。网关以高峰价预扣输入上界与输出限额，再用供应商实际回报的缓存命中、未命中和输出 tokens 按适用时段结算。默认日历覆盖 2026–2027 年。传输结果或用量无法确认时，保留 hold 供 UniHub 对账。可按返回的 hold ID 和原生请求号检查两侧日志。客户端重试同一逻辑请求须复用 `X-Request-Id`。

生产请求必须先得到可调度的预扣上界。文本按 UTF-8 输入字节及协议控制 tokens 计算，rerank 对每个 query/document 对分别计算。生图 `n` 限制为 1–8，不支持未确定数量上限的 sequential generation。多模态仅接受本地可解码的 PNG/JPEG/GIF data URL，单图 64–2048 像素且总像素受限，视频和无法确定规格的远程 URL 在预扣前拒绝。图片响应可按去重后的有效 URL/Base64 产物数结算，其他路由缺少官方 usage 时保留 hold。

## 异步视频

独立计费桥和内嵌网关均由 `StartGateway` 启动视频任务恢复。后台用原生中继 Key 探测 `/api/log/token`。目录仅列出中继 Key 可调度、具有可验证费率且视频回执可读的模型，应用发布后才出现在对应 Key 的 `GET /v1/models` 中。目录支持 `wan3.0-video`、`wan3.0-video-prime`、`doubao-seedance-2-5-260628`、`doubao-seedance-2-5-flash-261115`。视频目录配置错误时网关继续启动。回执暂时不可读时，后台重试，恢复后视频路由自动可用。

在 UniHub HTTPS 入口提交 `POST /v1/videos`。JSON 传入 `model` 和文本 `prompt`，可指定 `seconds`（4–30 秒）及 `size`（480p、720p 或支持的 1080p）。重试时复用同一 `X-Request-Id`。收到 HTTP 202 后，用提交时的 UniHub Key 查询 `GET /v1/videos/{id}`，完成后按响应中的 `content_url` 读取视频。

UniHub 账本须先支持视频预扣的 `nativeReceiptRecovery` 标记。账本未确认保护时，提交返回 HTTP 503。计费桥持久保存任务归属、预扣和费率，由后台核对原生提交记录与终态额度并结算，客户端可在提交后断开。缺少调账记录时，仅在供应商终态用量与原生提交费率能证明最终金额时结算。桥恢复后按落盘的终态凭证重试结算，即使停机超过七天。

提交结果不明确时，桥按已有标识继续查证，不重复提交。两个关联标识均缺失，或原生拒绝且回执查询成功但未找到扣费记录时，桥在预扣对账截止时间（一小时）后申请释放。已确认终态的视频缺少提交或最终调账凭证时，对账截止后再保留 24 小时。任务或回执查询暂时不可用时继续重试。UniHub 确认释放后，响应包含 `billing_reason` 和零结算额，账本按派发编号记录 `reconcile_timeout`。已核实成功的任务返回 `completed` 和仅供原 Key 读取的 `content_url`，其他释放的任务返回 `failed`。未获得派发权的预扣按普通预扣到期释放。

## 验收

安装 UniHub npm 依赖，准备 PostgreSQL 的 `initdb`、`postgres` 和本机可执行的候选网关。设置 `PG_BINDIR`，将 `WANLIU_GATEWAY_BIN` 指向原生网关，`WANLIU_BRIDGE_BIN` 指向独立计费桥。旧版一体化网关可省略后者。执行 `node integrations/wanliu/smoke.mjs --mock`。使用 `--real` 时设置原生入口和 QA 中继 Key。详见 `--help`。两种模式均创建一次性数据库和付款账户。真实模式发起一笔最多 8 个输出 tokens 的请求，报告返回的原生请求号、hold、预扣、结算、释放与前后余额。

`node integrations/wanliu/smoke-native-quota.mjs` 需要同时设置两个二进制路径，验证原生网关与独立计费桥的模型可见性、用量回执和预扣结算。供应商在本地模拟。

`node integrations/wanliu/smoke-routes.mjs` 使用相同环境变量启动真实原生 relay 与桥接进程，通过 setup/login API 创建一次性原生 token 和 Ali/Volc 渠道，验证五类外部路由、实际结算数量以及五类无上界请求的调度前拒绝。供应商与 OCR provider 均为本地一次性 HTTP 夹具，不发起付费调用。


## 模型版本

中国区聊天使用 `deepseek-flash`（DeepSeek-V4.1-Flash-1214），按缓存命中输入、未命中输入和输出分别计量。原有 Pro 使用独立费率。生图使用 `doubao-seedream-5-5-261028`，OCR 使用 `PaddleOCR-VL-1.8`。既有独立 OCR 服务仍可使用同步解析协议。

百度 AI Studio 可直接配置 `UNIHUB_OCR_UPSTREAM_BASE_URL=https://paddleocr.aistudio-app.com`、`UNIHUB_OCR_UPSTREAM_PATH=/api/v2/ocr/jobs` 和独立服务密钥。客户端调用 `POST /v1/ocr/parse`，JSON 的 `document` 使用 PDF、PNG 或 JPEG 的 Base64 data URL，`pages` 填实际页数，请求体上限 4 MiB。网关校验输入，上传文件，轮询作业，并在提取页数与结果文件一致后按页结算。响应包含 `pages`、`markdown` 和 `usage.pages`。

原生网关单独发布时，可在相同版本 New API 源码中复制 `service/wanliubilling` 和 `cmd/billing-bridge`，运行 `go build ./cmd/billing-bridge`。独立进程监听回环端口 14151（`UNIHUB_BRIDGE_PORT` 可覆盖），使用相同的生产计费配置。入口只转发 UniHub Key 的推理路径，服务同步接口仅走回环。独立配置 OCR 时也可单独提供 OCR 服务。

已部署的实例可在 UniHub 工作目录运行 `node --env-file=.env src/seed/upgrade-model-routes.js` 发布新的个人和企业定价快照。该命令针对 SuperWagie 和 DocFlow AI 的当前版本，保留历史快照及独立应用的设置。网关按实际中继渠道和 OCR 服务配置提供模型。

分机部署参考 `billing-bridge.service` 和 `bridge-location.conf`。在万流 HTTPS 入口，只将上述路径中使用 `Bearer uh_live_` 的请求通过受验证的 TLS 转给 UniHub 的该 location。万流原生 Key 继续使用原生入口。UniHub 的 `LLMROUTER_ADMIN_URL` 可设置为 `http://127.0.0.1:14151`。用 `--dry-run` 可预览目录升级影响的账户类型和模型。

### 从网关目录发布模型

在 UniHub 的「模型路由与售价」中选择应用及个人版或企业版。在「待加入对外服务的路由」中将目标路由加入草稿，填写售价系数并发布。生效后，该范围的客户门户和 API Key 的 `GET /v1/models` 使用同一版本。

按网关实扣计价的路由先按请求上限预扣。计费桥用网关返回的请求 ID 查询该次消费，按 `实扣额度 × 每额度本位币金额 × 应用售价系数 × 积分换算比例` 结算。CNY 账区每额度的金额来自网关的 `usd_exchange_rate / quota_per_unit`。网关延迟提供回执时保留预扣，计费桥后台继续查询。网关限制回执查询频率时，新调用返回 HTTP 429 和重试时间。运营员可以在目录中查看计费连接状态。

启用回执目录后，计费桥先记下预扣和派发编号，再提交派发。UniHub 在预扣快照保存 `nativeReceiptRecovery`。桥或回执接口中断期间，后台清理任务保留已提交的预扣。桥核实实扣后将最终额度写入本地日志，直到 UniHub 确认结算。核实为零的回执按零结算并释放预扣。

缺少原生请求 ID，或上游拒绝请求且回执查询成功、多次未查到扣费时，桥可在原对账截止时间（默认一小时）后申请释放。对成功请求缺失的回执、冲突的消费记录和缺乏最终计费凭证的失败任务，UniHub 在截止后再留 24 小时用于恢复。释放时记录 `reconcile_timeout` 平台差异、派发编号和原因，供运营复核。查询限流、网络故障和仍在运行的任务继续重试。桥恢复时需挂载原持久目录。若目录永久丢失，运营须按待对账预扣逐笔核查上游记录。
