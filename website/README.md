# AutoVinted 下载站

AutoVinted-bit 通过线上数据服务保存桌面业务数据。安装后须使用已授权的线上账号登录，安装包不包含数据库凭据。官网、安装包下载和业务 API 使用标准 HTTPS 443 端口；HTTP 官网及下载请求跳转至 HTTPS。

静态站点入口为 `index.html`。从站点根目录预览页面和下载链接。工作台示意只使用虚构数据。

AutoVinted 是产品系列名。当前下载的 `AutoVinted-bit` 适用于 Windows 上的比特浏览器环境。iOS 版计划推出，发布前只展示版本信息。后续发布各平台版本时单独配置对应下载入口。

## 准备分发目录

支持一键更新的 Windows 版本从同一份已验收构建生成官网下载文件和应用更新目录。运行 `desktop_app` 的 `npm run stage:update -- <构建输出> <新目录>`，将生成的 `downloads/` 随站点发布。更新清单设为禁用缓存，保留已发布的版本化安装包供正在下载的客户端继续使用。先在隔离候选源完成实际安装升级，正式切换后分别从官网固定地址和应用的 HTTPS 更新地址核实版本和文件摘要。首次引入更新器时，现有用户从官网下载覆盖安装一次。

将本目录的 `index.html`、`styles.css` 和 `assets/` 放入分发目录。在同一目录下创建 `downloads/`，放入以下安装包。页面的两个下载按钮始终指向固定地址 `/downloads/AutoVinted-bit-Setup.exe`。

| 文件名 | 平台 | 字节数 |
| --- | --- | ---: |
| `AutoVinted-bit-Setup.exe` | Windows x64 | 326006399 |

当前正式发布的 AutoVinted-bit v0.1.10 使用 `D:/CodexData/CodexDownloads/autovinted-release-0.1.10-20261230/stage/downloads/AutoVinted-bit-Setup.exe`。该文件的 SHA-256 为 `4ab065f53312b32246823222625f000c1190c4d2341cd3a99fff94af128bb84c`。完整发布及实装证据见 [v0.1.10 发布记录](../docs/desktop/release-0.1.10.md)。

更换安装包时，保持上述下载地址不变。在新发布目录中放入新版安装包，命名为 `downloads/AutoVinted-bit-Setup.exe`，核对 SHA-256 后切换 `current`。同时更新 `index.html` 中两处版本和大小，安装指南中的文件名保持固定。切换后从公开地址实测文件大小、哈希及分段下载。下载响应配置 `Cache-Control: no-store`，避免固定地址被浏览器或中间缓存留存旧版。若改用独立下载服务，也应保持一个稳定的 HTTPS 下载地址并设置相同的缓存策略。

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
- 2026-12-30（北京时间）已切换到发布目录 `/var/www/autovinted/releases/20261230-v0.1.10-4ab065f53312`。公网固定地址和版本化更新文件均为 326006399 字节，SHA-256 均为 `4ab065f53312b32246823222625f000c1190c4d2341cd3a99fff94af128bb84c`。原 v0.1.6 发布目录和 v0.1.5、v0.1.6 版本化更新文件保留。
- 后续更新时新建独立发布目录，先传输并核对全部文件，再切换 `current` 链接，执行 `nginx -t` 和重载，最后从公开地址验收。
