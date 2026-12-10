# AgentWiki 接入指南（无感接入与兼容模式）

## 1. 推荐模式：站内无感接入（Native Device + 站内商业化 + 托管 Key）

无感模式下，用户在天枢（AgentWiki）自身界面内直接完成手机号/邮箱登录、注册、找回密码、多计费账户选择、微信/支付宝扫码充值及会员/积分包购买，全程不跳转到 `unihub.quukk.com`；同时由 AgentWiki 服务端静默签发并加密托管用户的 `uh_live_...` Key，驱动天枢 AI 编辑助手（OpenCode）统一走 UniHub 模型网关（`llmrouter`）计费。

### 部署步骤

1. **初始化天枢应用、商品卡与模型路由定价**：
   ```bash
   node src/seed/run-agentwiki-seed.js
   ```
   若库中已登记名为 `AgentWiki` 的应用，脚本会自动复用现有 `app.id` 并发布最新商品卡与路由倍率；否则默认使用 `6c4b7f5a-3e8d-4c19-9a42-7f2e8b1d5c30`（也可通过环境变量 `AGENTWIKI_APP_ID` 指定）。
2. **在 UniHub 开启原生设备认证白名单**：
   在 UniHub `.env` 的 `UNIHUB_NATIVE_APP_IDS`（逗号分隔）中加入 AgentWiki 的 `appId` 并重启 UniHub。
3. **在 AgentWiki 服务端开启无感接入**：
   ```dotenv
   UNIHUB_SEAMLESS_ENABLED=true
   UNIHUB_INTERNAL_URL=http://127.0.0.1:14000
   UNIHUB_PUBLIC_ORIGIN=https://unihub.quukk.com
   UNIHUB_APP_ID=6c4b7f5a-3e8d-4c19-9a42-7f2e8b1d5c30
   UNIHUB_MANAGED_KEY_SECRET=<32字节以上高熵密钥>
   # 可选：显式指定模型网关地址；未设置时自动从 /api/public/gateway-endpoint 获取
   # UNIHUB_GATEWAY_URL=https://llmrouter.quukk.com
   ```
   存量未绑定老用户使用原天枢邮箱与原密码登录时，AgentWiki 服务端会自动校验原密码并在同页引导一次邮箱验证码建号/绑定，完整保留原有空间、文档与 `agk_...` 本地同步凭证。

---

## 2. 传统网页跳转模式（`UNIHUB_APP_LOGIN_ENABLED` 兼容保留）

在 UniHub 登记 AgentWiki 并填写回调 `/api/auth/unihub/callback`。将应用 ID、客户端密钥、UniHub 地址及完整回调配置在 AgentWiki 服务端。开关为 `UNIHUB_APP_LOGIN_ENABLED=true`（与 `UNIHUB_SEAMLESS_ENABLED` 二选一），旧协议开关 `UNIHUB_IDENTITY_ENABLED` 保持关闭。

1. 在 AgentWiki PostgreSQL 创建专用普通登录角色，授予连接权限。以数据库管理员执行 `psql -X -v ON_ERROR_STOP=1 -v login_role=角色名 -d agentwiki -f password-proof.sql`。
2. 在 UniHub 配置 `AGENTWIKI_LOGIN_ENABLED=true`、`AGENTWIKI_APP_ID`、`AGENTWIKI_PG_SOCKET`、`AGENTWIKI_PG_PORT`、`AGENTWIKI_PG_DATABASE`、`AGENTWIKI_PG_USER` 及 `AGENTWIKI_PG_PASSWORD`。
3. 验证首次邮件验证、再次登录与回调后启用开关。
