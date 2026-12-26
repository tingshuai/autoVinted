# AutoVinted 下载站

静态站点入口为 `index.html`。页面及资源可直接打开，也可发布到静态站点。工作台示意只使用虚构数据。

AutoVinted 是产品系列名。当前下载的 `AutoVinted-bit` 适用于 Windows 上的比特浏览器环境。iOS 版计划推出，发布前只展示版本信息。后续发布各平台版本时单独配置对应下载入口。

## 准备分发目录

将本目录的 `index.html`、`styles.css` 和 `assets/` 放入分发目录。在同一目录下创建 `downloads/`，放入以下安装包。页面的两个下载按钮始终指向固定地址 `./downloads/AutoVinted-bit-Setup.exe`。

| 文件名 | 平台 | 字节数 |
| --- | --- | ---: |
| `AutoVinted-bit-Setup.exe` | Windows x64 | 131429156 |

当前 AutoVinted-bit 预览使用本机已有的 `D:/CodexData/CodexDownloads/autovinted-desktop-release/AutoVinted Setup 0.0.0.exe`。该文件的 SHA-256 为 `A61FD8320DBDF3F62B95B76A7D0641AB746A8A2AD7C4604FC387B82A2BB0599D`。

更换安装包时，保持上述下载地址不变。在新发布目录中放入新版安装包，命名为 `downloads/AutoVinted-bit-Setup.exe`，核对 SHA-256 后切换 `current`。同时更新 `index.html` 中两处版本和大小，安装指南中的文件名保持固定。切换后从公开地址实测文件大小、哈希及分段下载。下载响应配置 `Cache-Control: no-store`，避免固定地址被浏览器或中间缓存留存旧版。若改用独立下载服务，也应保持一个稳定的 HTTPS 下载地址并设置相同的缓存策略。

## 当前 VPS 部署

- SSH 别名：`company-vps`（`43.139.54.101`）。ChatGPT 桌面端的 SSH 别名只接受英文、数字、下划线和连字符。
- 当前对外可访问地址：`http://43.139.54.101/`，尚未绑定域名。部分应用内浏览器会自动改用 HTTPS，需在普通浏览器中明确输入 `http://`。
- Nginx 配置：`/etc/nginx/conf.d/autovinted.conf`，站点根目录为 `/var/www/autovinted/current`，当前指向 `/var/www/autovinted/releases/20261226-175550`。服务器已监听 443，Let's Encrypt IP 证书和自动续期均已验证，但云侧外网 443 连接超时，故 HTTPS 暂不可从公网访问；需在云服务器安全组放行 TCP 443 后重新验收。
- 当前下载文件为上述 v0.0.0 预览安装包，固定地址为 `/downloads/AutoVinted-bit-Setup.exe`。本次发布的固定文件名是指向原版安装包的软链接，原有版本地址仍可访问。公开下载已核对大小、SHA-256、`Cache-Control: no-store` 和分段下载。
- 后续更新时新建独立发布目录，先传输并核对全部文件，再切换 `current` 链接，执行 `nginx -t` 和重载，最后从公开地址验收。
