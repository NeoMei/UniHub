# 网站可用性

把 web/sites.json 中每个独立应用的主站作为一个 Web 探测点，每 5 分钟检查一次 HTTPS 首页。版本 1.0.0-probe 代表外部检查器。它只检查 HTTP 状态、TLS 和 HTML 类型，无法表明访客在线、登录正常或后端全功能正常。统计设备数量时应单独区分这一版本。检查不执行页面脚本，浏览量不受影响。

在同机部署的 UniHub 上，确认站点清单、Node 24 路径、systemd 版本不低于 249 及运行监测策略。把当前目录的两个 service 和一个 timer 安装到 /etc/systemd/system，执行 daemon-reload，启用并启动 unihub-probes-check.timer。检查进程无密钥，通过临时文件只传递固定错误码。独立上报进程限制回环访问，一轮读取一次授权摘要，签发短效上报凭据，使用 /var/lib/unihub-site-reports 下的随机安装标识。不要将此目录发布到 Web。禁用定时器并停止这两个服务即可回退。迁移时保留安装标识和回环代理。

### 文件权限

检查进程使用无登录权限的独立系统用户 unihub-site-checker。安装前用 `useradd -r -s /usr/sbin/nologin -M unihub-site-checker` 创建。RuntimeDirectoryPreserve 配合动态用户会把结果移到 /run/private，导致上报进程无法读取。因此只有上报单元使用动态用户。

将已审核版本的 package.json、src/monitoring/protocol.js、integrations/monitoring/health/health.js 和 integrations/monitoring/web/sites.json 按相同目录结构部署在 /opt/unihub/probes/版本号。目录由 root 持有，权限 0755，文件 0644。让 /opt/unihub/probes/current 指向该版本，再安装单元。私有配置保持原权限。先运行一次 unihub-probes-check.service，确认它与后续的上报单元均成功，并在监测页核对最近时间。
