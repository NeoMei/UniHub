# 网站访问探针

只部署在 sites.json 列出的自有站点。应用升级不会替换独立的站点配置。应用已有行为采集时先核对目的地，避免同一项目重复上报。用户在当前站点同意后才启动，拒绝或撤回时清空本地标识和待发队列。浏览器的 GPC 或 DNT 信号、内嵌页面和非 HTTPS 页面直接跳过。站点当前语言为中文或英文。停用策略会让采集器拒收数据，完全移除页面控件还要撤销注入。

1. 在 UniHub 主机用 Node 24 加载现有 bridge.env，执行 `node integrations/monitoring/web/build.js <新目录>`。每个文件仅含当前站点的公开写入码和 SDK。禁止向网站分发环境文件。定期轮换密钥后重新生成。
2. 在对应站点增加精确匹配的静态路径 `location = /_unihub/visits-v1.js { alias /专用目录/该站域名.js; default_type text/javascript; expires 5m; access_log off; }`。仅在 HTML 页面 location 引入 filter.inc。若已使用 sub_filter，保留原有规则并在同一层追加。对代理 HTML 请求清空上游 Accept-Encoding，保留资源和 API 的原配置。使用 nginx -t 验证后平滑重载。
3. 扒带猫 CSP 仅允许同源请求，额外在该站点引入 same-origin.inc，经验证证书的 HTTPS 将固定接口转至采集入口。其他应用直连 UniHub 域名下的独立采集器。无业务 Cookie、授权头和引用地址。部署前核对源站地址、CA 路径及同名路由冲突。
4. 在各应用监测页开启行为分析及以下许可事件，保持录制关闭。验证拒绝时零上报、允许后首屏与路由切换分别计数、撤销后停止、页面原有脚本及 CSP 正常。回滚时还原对应站点配置、校验重载、关闭对应分析策略。

`page_viewed` 计首屏及路径变化，忽略查询参数与普通页内锚点。首页、文档、定价、下载、控制台和工作区分别附加 home_viewed、docs_viewed、pricing_viewed、download_viewed、console_viewed、workspace_viewed。首个脚本错误或未处理的拒绝仅计一次 page_error，不含错误详情。页面离开时按可见时间记录 visit_under_10s、visit_10_to_60s 或 visit_over_60s，关闭进程可能丢失离开事件。版本号 1.0.0-web 标识网页探针，后台版本独立管理。网页行为不证明终端在线。
