# AutoVinted 官网

官网提供同一个 Windows x64 桌面端，包含比特浏览器与 iOS 真机路线。产品展示使用 AutoVinted；兼容既有更新渠道，安装文件继续使用 AutoVinted-bit 名称。iOS 不是待推出的独立安装包，目前列出的设备组合为 iPhone 11 / iOS 18.5、iPhone 12 / iOS 16.6；其他型号和系统需先验证。

两个下载按钮固定指向 `/downloads/AutoVinted-bit-Setup.exe`。发布时同步更新两处版本及实际大小、版本化安装包、blockmap 和 `downloads/updates/latest.yml`，保留旧更新文件。安装版和公网下载核验通过后，原子切换 `current`，核实 HTTPS、摘要、206 分段响应和 `Cache-Control: no-store`。

页面、样式和 `assets/` 应同步发布；桌面及手机布局均须检查，正文和辅助文字至少 13px。导入 TXT 只包含格式校验、国家查重、线上存档和应用读回；心蓝连接与取码是独立流程。

当前发布见 [v0.1.15 发布记录](../docs/desktop/release-0.1.15.md)。当前安装包为 332506849 字节，SHA-256 `5907ffc8cdaaf0725be988323fe1e739b5020fad406dc6989e3762757f84f8a5`，官网已切换至 `/var/www/autovinted/releases/20261230-v0.1.15-5907ffc8cdaa`。iOS 检测和启用连接使用真实 Apple USB 响应，兼容 Store 新版「Apple 设备」及旧版 iTunes，不再因旧服务名不存在误报未安装。

## 配套软件

- 心蓝邮箱助手链接使用[官方产品页](https://www.bhdata.com/soft/22372356.html)的「免费下载」入口，当前跳转到官方 `BHMailerSetup.zip`。
- 比特浏览器链接指向[官方下载页](https://www.bitbrowser.cn/download)。选择 Windows（64 位）并按官方页面提示完成验证，官网会提供该次下载地址。
- 官网说明以当前公开安装包为准。只更新页面时，沿用已发布的安装包，并核对公开下载的文件大小和分段响应。

## 当前 VPS 部署

- SSH 别名：`company-vps`（`43.139.54.101`）。ChatGPT 桌面端的 SSH 别名只接受英文、数字、下划线和连字符。
- 对外入口为 `https://43.139.54.101/`，API 为 `https://43.139.54.101/api/v1/`，尚未绑定域名。不提供 HTTPS 80 端口入口。
- Nginx 在 443 终止 TLS，站点配置源文件为 [`deploy/nginx-autovinted.conf`](deploy/nginx-autovinted.conf)，服务器路径为 `/etc/nginx/conf.d/autovinted.conf`，站点根目录为 `/var/www/autovinted/current`。公网 80 端口只接收明文 HTTP。明文官网及下载请求以 301 跳转至 443，`/api/` 以保留请求方法的 308 跳转；`/.well-known/acme-challenge/` 保留 HTTP-01 验证入口。
- 免费 Let's Encrypt IP 证书存放在 `/etc/letsencrypt/live/43.139.54.101/`。`autovinted-certbot-renew.timer` 每日两次调用 `/opt/certbot/bin/certbot renew`，证书更新后的 deploy hook 重载 Nginx。可用同一路径的 `certbot renew --dry-run` 验证续期。
- TLS `/api/v1/` 反向代理到本机 `127.0.0.1:17875`，传递真实客户端 IP、`X-Forwarded-Proto: https`，限制请求体 16 MiB，响应禁用缓存。
- 2026-12-26 部署前已备份 Nginx 配置为同目录的 `.autovinted-pre-stream-20261226`、`.pre-proxy-20261226` 和 `.pre-api-20261226` 文件；当前站点配置变更也在服务器上另存备份。
- 2026-12-30（北京时间）已切换到发布目录 `/var/www/autovinted/releases/20261230-v0.1.11-10e13b89705c`。固定地址和版本化更新文件均为 326031229 字节，SHA-256 均为 `10e13b89705cabd36c42733ae38fb75734ac057166841c27cc31893e066fade3`。原 v0.1.10 发布目录及旧版版本化更新文件保留。
- 后续更新时新建独立发布目录，先传输并核对全部文件，再切换 `current` 链接，执行 `nginx -t` 和重载，最后从公开地址验收。
