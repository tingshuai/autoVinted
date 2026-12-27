# AutoVinted 下载站

AutoVinted-bit v0.1.3 通过线上数据服务保存桌面业务数据。安装后须使用已授权的线上账号登录，安装包不包含数据库凭据。官网静态下载通过 HTTP 提供，业务 API 经同一公网 80 端口上的 TLS 加密连接访问。

静态站点入口为 `index.html`。用 HTTP 服务从站点根目录预览页面和下载链接。工作台示意只使用虚构数据。

AutoVinted 是产品系列名。当前下载的 `AutoVinted-bit` 适用于 Windows 上的比特浏览器环境。iOS 版计划推出，发布前只展示版本信息。后续发布各平台版本时单独配置对应下载入口。

## 准备分发目录

将本目录的 `index.html`、`styles.css` 和 `assets/` 放入分发目录。在同一目录下创建 `downloads/`，放入以下安装包。页面的两个下载按钮始终指向固定地址 `/downloads/AutoVinted-bit-Setup.exe`。

| 文件名 | 平台 | 字节数 |
| --- | --- | ---: |
| `AutoVinted-bit-Setup.exe` | Windows x64 | 150368534 |

当前 AutoVinted-bit v0.1.3 使用 `D:/CodexData/CodexDownloads/autovinted-recorder-release-0.1.3/save-final-build/AutoVinted Setup 0.1.3.exe`。该文件的 SHA-256 为 `CDD949A3528B1315267FDD1F00D1CC82738859584D9EB8F3594771D09FBB1F01`。

更换安装包时，保持上述下载地址不变。在新发布目录中放入新版安装包，命名为 `downloads/AutoVinted-bit-Setup.exe`，核对 SHA-256 后切换 `current`。同时更新 `index.html` 中两处版本和大小，安装指南中的文件名保持固定。切换后从公开地址实测文件大小、哈希及分段下载。下载响应配置 `Cache-Control: no-store`，避免固定地址被浏览器或中间缓存留存旧版。若改用独立下载服务，也应保持一个稳定的 HTTPS 下载地址并设置相同的缓存策略。

## 配套软件

- 心蓝邮箱助手链接使用[官方产品页](https://www.bhdata.com/soft/22372356.html)的「免费下载」入口，当前跳转到官方 `BHMailerSetup.zip`。
- 比特浏览器链接指向[官方下载页](https://www.bitbrowser.cn/download)。选择 Windows（64 位）并按官方页面提示完成验证，官网会提供该次下载地址。
- 官网说明以当前公开安装包为准。只更新页面时，沿用已发布的安装包，并核对公开下载的文件大小和分段响应。

## 当前 VPS 部署

- SSH 别名：`company-vps`（`43.139.54.101`）。ChatGPT 桌面端的 SSH 别名只接受英文、数字、下划线和连字符。
- 当前对外可访问地址：官网为 `http://43.139.54.101/`，同一公网 80 端口的 TLS 地址为 `https://43.139.54.101:80/`，尚未绑定域名。应用内浏览器可能自动将官网 HTTP 改用默认 443 端口；访问官网时应明确输入 `http://`。
- Nginx 通过 `/etc/nginx/stream.d/autovinted.conf` 的 `ssl_preread` 在公网 80 端口区分明文 HTTP 与 TLS，使用 PROXY protocol 向仅监听本机的 `127.0.0.1:18081`（HTTP）和 `127.0.0.1:18443`（TLS）转发并保留真实客户端 IP。原有本机 `8080` 和 `443` 监听仍可用。站点配置为 `/etc/nginx/conf.d/autovinted.conf`，站点根目录为 `/var/www/autovinted/current`。Let's Encrypt IP 证书由 Nginx 终止 TLS，证书不依赖端口；80 端口的 HTTP-01 续期路线仍可用。公网默认 443 端口仍被上游网络阻断。
- 站点配置分开处理明文与 TLS：明文 `/api/` 返回 426；TLS `/api/v1/` 反向代理到本机 `127.0.0.1:17875`，传递真实客户端 IP、`X-Forwarded-Proto: https`，限制请求体 16 MiB，响应禁用缓存。公网 `https://43.139.54.101:80/api/v1/health` 返回 200，明文同路径返回 426。
- 切换前已备份 `/etc/nginx/nginx.conf`、站点配置和默认站点配置为同目录的 `.autovinted-pre-stream-20261226` 文件；后续 PROXY 与 API 改动也在同目录保留 `.pre-proxy-20261226` 和 `.pre-api-20261226` 备份。切换后公网 HTTP 官网、HTTP 安装包和 `https://43.139.54.101:80/` 均返回 200；API 接入后 `certbot renew --dry-run` 再次通过。
- 当前下载文件为上述 v0.1.3 线上数据版，固定地址为 `/downloads/AutoVinted-bit-Setup.exe`。旧安装包在各自发布目录保留。公开下载须核对大小、SHA-256、`Cache-Control: no-store`、分段下载，以及从公开安装包启动后的线上写入和读回。
- 后续更新时新建独立发布目录，先传输并核对全部文件，再切换 `current` 链接，执行 `nginx -t` 和重载，最后从公开地址验收。
