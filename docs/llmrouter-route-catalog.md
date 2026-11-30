# LLMRouter 计量目录对接

万流计费桥提供服务端只读接口 `GET /api/internal/unihub/route-catalog`。它使用原生中继凭据查询当前可用模型，结合独立 OCR 连接器配置和桥接器支持的生产计量合同，返回本网关可计量的路由。DeepSeek 的基础价取高峰输出每千 tokens 的价格，实际结算仍按时段及输入、输出分项计费。目录拉取不调用付费模型。

## 服务端配置

在 UniHub 进程环境中指定 `LLMROUTER_ROUTE_CATALOG_URL`，值为运维核实过的只读计量目录**完整 URL**。目录需要服务鉴权时，设置 `LLMROUTER_ROUTE_CATALOG_TOKEN`，UniHub 用 `X-UniHub-Service-Token` 请求头传递。跨主机传输服务令牌应使用 HTTPS。现有 `LLMROUTER_ADMIN_URL/TOKEN` 继续供原有管理对接使用。

使用随项目提供的独立计费桥时，先部署含该接口的桥接器，再将 `LLMROUTER_ROUTE_CATALOG_URL` 设为服务器内网的完整接口地址（同机默认端口示例见 `.env.example`），`LLMROUTER_ROUTE_CATALOG_TOKEN` 使用与桥接器配对的服务令牌。两个配置均由 UniHub 服务进程读取。个人和企业可查看相同的网关基础目录，各自的应用定价版本独立发布。原生中继目录读取失败时，接口返回错误，以便运营重试。

平台管理员或应用授权运营点击“从 LLMRouter 拉取可路由模型”后，UniHub 后端向此 URL 发起 GET，附加 `appId`、`kind`（personal / enterprise）、`region` 和 `currency` 查询参数。请求超时为 5 秒，响应须直接返回 HTTP 200 和 JSON。目录负责返回相应范围内实际可路由、可计量的项目，空集合返回空数组。

## 响应字段

| 字段 | 约束与含义 |
| --- | --- |
| `region` / `currency` | 顶层字符串，必须与 UniHub 当前部署一致，使用 cn / CNY 或 us / USD |
| `unmeteredModelIds` | 可选字符串数组。列出已发现、尚无生产计量路由的模型 ID，供运营核对网关覆盖范围 |
| `routes` | 顶层数组，最多 2,000 条。每个元素表示一条路由 |
| `routeId` / `modelId` | 非空字符串，各不超过 128 字符。同一响应内 routeId 唯一，modelId 可以复用 |
| `operation` / `unit` | 非空字符串，各不超过 64 字符，表示可调用能力及一层单价对应的计量单位 |
| `meterVersion` / `routerRateVersion` | 非空字符串，各不超过 64 字符。网关更改计量或费率时应提供新的对应版本 |
| `baseAmountDecimal` | 当前账区本位币、每一 `unit` 的一层基础价。上游应提供已确认的单价 |
| `minBillableQty` | 以同一 `unit` 表示的最小单次计量数量 |

两个十进制字段必须是正值字符串，最多 12 位小数，禁止科学计数法。UniHub 以定点整数计算二层售价与最小粒度。每个应用售价版本最多启用 200 条路由。

## 验收与首版

1. 在有应用运营权限的会话中读取 `GET /api/admin/apps/{appId}/route-pricing/catalog?kind=personal`。未配置地址时应返回 503 和 `route_catalog_not_configured`。上游请求失败返回 502 和 `route_catalog_unavailable`。账区、计量字段或唯一性检查失败返回 502 和 `invalid_route_catalog`。
2. 成功拉取后，新路由默认隐藏。已有路由保留原锁版和二层售价。点“升级锁版”可在草稿中核对新计量和基础价，再发布不可变版本。同步失败时仍可编辑当前已发布版本并生成新版本。
3. 新应用可在“初始化首版定价”从有运营权限的应用及账户类型复用当前生效版本。也可将运营核实的同账区 JSON 清单粘贴到“导入计量清单”，沿用上表字段，支持 1–200 条路由。UniHub 单独校验并生成本页草稿。清单导入后检查启用范围、积分换算比例和售价系数，点击“发布不可变定价版本”后才生效。
4. 在“历史版本”查看已发布快照，对照路由锁版、基础价、`unitLedgerUnits` 和 `minLedgerUnits`。未来生效版本按其生效时刻进入线上目录。
