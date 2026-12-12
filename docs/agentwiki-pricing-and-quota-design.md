# AgentWiki（天枢）商品定价、带宽成本模型与配额校验设计

> 对应 UniHub 商业化种子定义：`src/seed/agentwiki.js`（`AGENTWIKI_APP_ID = fae72367-e7b4-433c-a26e-dad7b6a8231f`）

## 1. 定价架构与核心原则

采用 **「平台托管容量按时长订阅（三档个人 + 企业席位）+ AI Token 消耗按统一积分（月度额度 + 加量包）」** 的两段式混合定价：

1. **三档个人阶梯（Free / Plus / Pro）+ Team 企业版**：兼顾“本地 Agent/MCP 纯托管用户”与“站内 AI 重度写作用户”。
2. **全成本 200%+ 净毛利硬红线（AI + 服务器/DB + 带宽/存储 + 10% 分销返佣 + 0.6% 支付手续费）**：
   - `CN` 基准 `creditsPerCurrency = 200`（200 积分 = ¥1.00 上游裸 AI 成本上限）；`US` 基准 `creditsPerCurrency = 1500`（1,500 积分 = \$1.00）。
   - 所有会员档位（含连续包年最低月均价）与所有独立积分加量包（含最低会员折后价）在扣除 **10% 分销合伙人返佣 + 0.6% 支付通道费** 后，实收净额均 **≥ 3.0×（100% 满耗上游 AI 成本 + ECS/PostgreSQL/pgvector/Redis/存储/CDN 出站带宽成本）**，即**全成本净毛利稳定在 +212.7% ~ +309.4% 以上（≥ +200% 硬红线）**，彻底杜绝极端满耗与分销叠加下的毛利侵蚀或倒挂。
3. **文章数不破坏知识图谱**：Free/Plus 设合理防滥用上限，Pro 及以上不限总文章数（仅保留单 Space 公平使用上限），避免用户拆分项目破坏双链与 `local-sync`。
4. **带宽与存储显式分档**：AgentWiki 附件目前默认按本地磁盘直出（`attachment.config.ts` 默认 10 MB/文件、500 MB/Space），国内云直出公网流量约 ¥0.80/GB，必须将附件存储与月度流量纳入 `entitlementKeys` 分级管控。

---

## 2. 商品定价矩阵（CN / US 双区）

### 2.1 订阅会员（时长 + Space + 文章 + 存储/带宽 + 月度积分）

| 档位 (`tierId`) | CN 价格（月/连包月 · 年/连包年） | US 价格（月/连包月 · 年/连包年） | Space | 文章数 | 附件存储 / 单文件 | 月度出站流量 | 每月积分（基础+赠送） | Agent 凭据 / 版本历史 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Free**（默认无订阅） | ¥0 | \$0 | 2 | 单 Space ≤ 100<br>总计 ≤ 200 | 100 MB / 5 MB | 1 GB/月 | 注册赠 200（一次性） | 1 个 / 7 天 |
| **Plus** (`plus_monthly` / `plus_yearly`) | ¥39 / ¥32<br>¥339 / ¥319 | \$6.99 / \$5.99<br>\$59.99 / \$53.99 | 8 | 单 Space ≤ 1,000<br>总计 ≤ 4,000 | 1 GB / 10 MB | 10 GB/月 | **800**（640+160） | 5 个 / 90 天 |
| **Pro** (`pro_monthly` / `pro_yearly`) | ¥89 / ¥75<br>¥799 / ¥749 | \$14.99 / \$12.99<br>\$129.99 / \$119.99 | 30 | 不限总篇数<br>单 Space ≤ 5,000 | 5 GB / 25 MB | 30 GB/月 | **1,900**（1,500+400） | 20 个 / 永久 |
| **Team** (`ent_seat_monthly` / `ent_seat_yearly`) | ¥129/席/月<br>¥1,290/席/年 | \$21.99/席/月<br>\$219.90/席/年 | 不限 | 不限 | 10 GB/席（共享池）<br>单文件 50 MB | 50 GB/席/月（共享池） | **3,200**/席（2,500+700 共享池） | 不限 / 永久 + 审核队列 + 审计日志 |

> 升级排序 (`tierRank`)：`plus_monthly (40) < plus_yearly (45) < pro_monthly (50) < pro_yearly (60)`，与 UniHub `upgrade.js` 的 `assertPersonalUpgradeEligible` 完全兼容。

### 2.2 独立积分加量包（解耦突发 AI Token 消耗）

| 档位 (`tierId`) | 积分量 | 有效期 | 购买资格 | CN（标准 / 会员价） | US（标准 / 会员价） | CN 上游裸 AI + 网关分摊 | 全成本净毛利（扣 10.6% 分销与通道费） |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `pack_1000` | 1,000 | 30 天 | `any_user` | ¥25 / **¥20** | \$3.99 / **\$3.19** | ¥5.20（¥5.00 + ¥0.20） | **+243.8%** |
| `pack_5000` | 5,000 | 90 天 | `any_user` | ¥118 / **¥96** | \$18.99 / **\$14.99** | ¥25.80（¥25.00 + ¥0.80） | **+232.7%** |
| `pack_20000` | 20,000 | 365 天 | `any_user` | ¥448 / **¥368** | \$69.99 / **\$55.99** | ¥103.00（¥100.00 + ¥3.00） | **+219.4%** |
| `ent_pack_30000` | 30,000 | 180 天 | `active_member`（企业） | **¥548** | **\$82.99** | ¥154.50（¥150.00 + ¥4.50） | **+252.6%**（企业免个人分销；含分销 **+217.1%**） |

---

## 3. CN 全成本单元测试（按最严苛的「连包年最低月均价 + 100% 满额消耗 + 10% 分销佣金 + 0.6% 支付费」核算）

| 档位 | 最低月均收入 | 扣分销与通道后净收入 (`89.4%`) | 上游 AI 满耗上限 | 服务器/DB/存储 + CDN 流量成本 | 履约总成本 | 全成本净毛利（净赚 ÷ 履约成本） |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Plus 连包年** | ¥26.58 | ¥23.77 | ¥4.00 | ¥3.60（¥2.10 + ¥1.50） | ¥7.60 | **+¥16.17/月（+212.7%）**（连包月 **+276.4%**） |
| **Pro 连包年** | ¥62.42 | ¥55.80 | ¥9.50 | ¥8.00（¥3.50 + ¥4.50） | ¥17.50 | **+¥38.30/月（+218.9%）**（连包月 **+283.1%**） |
| **Team 年付/席** | ¥107.50 | ¥106.86（企业 `99.4%`） | ¥16.00 | ¥13.50（¥6.00 + ¥7.50） | ¥29.50 | **+¥77.36/席/月（+262.2%）**（按 10.6% 严算仍 **+225.8%**） |

---

## 4. UniHub ↔ AgentWiki 配额契约（`entitlementKeys`）

UniHub `membership` 卡片规则已原生支持 `entitlementKeys`（格式 `key=value`，见 `src/commerce/validation.js`）。AgentWiki 从 UniHub 生效订阅读取 `entitlementKeys`，无有效订阅时回落至 `AGENTWIKI_TIER_ENTITLEMENTS.free`：

| Entitlement Key | Free | Plus | Pro | Enterprise |
| :--- | :--- | :--- | :--- | :--- |
| `tier` | `free` | `plus` | `pro` | `enterprise` |
| `quota:max_spaces` | `2` | `8` | `30` | `unlimited` |
| `quota:max_pages_per_space` | `100` | `1000` | `5000` | `unlimited` |
| `quota:max_total_pages` | `200` | `4000` | `unlimited` | `unlimited` |
| `quota:max_storage_mb` / `_per_seat` | `100` | `1024` | `5120` | `10240`（每席共享池） |
| `quota:max_file_mb` | `5` | `10` | `25` | `50` |
| `quota:max_bandwidth_gb` / `_per_seat` | `1` | `10` | `30` | `50`（每席共享池） |
| `quota:max_agents` | `1` | `5` | `20` | `unlimited` |
| `quota:history_days` | `7` | `90` | `unlimited` | `unlimited` |
| `feature:review_queue` / `feature:audit_log` | — | — | — | `true` |

---

## 5. AgentWiki 服务端配额与带宽治理落地清单

### 5.1 关键拦截点（均在事务内校验，避免并发超限）

1. **创建 Space**（`core/space/space.service.ts` → `SpaceService.create`）
   - 统计用户作为 Owner 的未删除 Space 数（`deletedAt: null`），对比 `quota:max_spaces`；超限时返回 `403` + 标准化错误码 `QUOTA_SPACE_LIMIT_EXCEEDED`（附当前用量、上限与升级跳转路径）。
2. **创建页面 & `local-sync` 批量写入**（`core/page/page.service.ts` → `PageService.create`、`core/sync/space-revision-writer.service.ts`、`core/sync/sync-v3-revision-writer.service.ts`）
   - 校验目标 Space 的 `quota:max_pages_per_space` 及 Space Owner 账户的 `quota:max_total_pages`。
   - **`local-sync` 预检**：在接收同步包创建新页面前计算净新增页面数（`newPagesCount`），一次性预检通过再写入，避免同步到一半报错。
   - **归属原则**：页面配额按 **Space 所有者（个人 Owner 或企业账户）** 的订阅权益核算，协作者在付费 Space 内编辑不受协作者自身 Free 档限制。
3. **创建 Agent 凭据**（`core/agent/agent.service.ts` → `AgentService.create`）
   - 统计有效 Agent 凭据数，对比 `quota:max_agents`。
4. **附件上传与存储上限**（`attachments/attachment.service.ts` + `attachments/attachment.config.ts`）
   - 将当前全局写死的 `maxFileBytes`（10 MB）和 `maxSpaceBytes`（500 MB）升级为 **账户级动态配额**：`min(env硬上限, entitlement[quota:max_file_mb])` 与账户/企业累计有效附件体积 ≤ `quota:max_storage_mb`。
5. **版本历史裁剪/可见期**（`core/sync/revision-retention.service.ts`）
   - 读取 `quota:history_days` 控制历史版本可回溯窗口（7 天 / 90 天 / 永久）。

### 5.2 到期降级与超限保护（“只读不删数”原则）

- 订阅过期退回 Free 后，若现有 Space、文章或附件已超过 Free 上限：
  - **允许**：查看、搜索、导出、编辑已有页面内容、删除/归档超限内容。
  - **禁止**：新建 Space、新建页面、上传新附件、新增 Agent 凭据，直到续费或清理至配额以内。

### 5.3 降低实际服务器带宽支出的 3 项架构优化（强烈建议随商业化同步实施）

1. **附件流量 CDN 化**：将 `local-attachment.storage.ts` 扩展为支持 **对象存储（OSS/COS）+ 私有短时效签名 URL + CDN 回源**，将附件下行成本从 ECS 直出 ~¥0.80/GB 降到 CDN ~¥0.15~0.24/GB（**立省 70% 带宽费**），并释放应用服务器出口带宽。
2. **文本与同步包压缩 + 缓存**：对页面 Markdown API、知识图谱 JSON、MCP 响应与 `local-sync` 增量同步强制启用 Brotli/Gzip + `ETag`/`304`，减少 70%~80% 的 API 文本流量。
3. **月度流量统计与柔性限速**：在附件下载路由（`GET /attachments/:id/content`）或 CDN 日志回调按月累计账户出站字节数；超过 `quota:max_bandwidth_gb` 后不直接 403 断服，而是**降速至 200 KB/s 并推送站内升级提示**，既防盗链刷流量又不伤害正常用户口碑。
