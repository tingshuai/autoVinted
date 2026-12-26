# AutoVinted 下载站

静态站点入口为 `index.html`。页面及资源可直接打开，也可发布到静态站点。工作台示意只使用虚构数据。

AutoVinted 是产品系列名。当前下载的 `AutoVinted-bit` 适用于 Windows 上的比特浏览器环境。iOS 版计划推出，发布前只展示版本信息。后续发布各平台版本时单独配置对应下载入口。

## 准备分发目录

将本目录的 `index.html`、`styles.css` 和 `assets/` 放入分发目录。在同一目录下创建 `downloads/`，放入以下安装包。页面的两个下载按钮共用这个文件。

| 文件名 | 平台 | 字节数 |
| --- | --- | ---: |
| `AutoVinted-bit-Setup-0.0.0.exe` | Windows x64 | 131429156 |

当前 AutoVinted-bit 预览使用本机已有的 `D:/CodexData/CodexDownloads/autovinted-desktop-release/AutoVinted Setup 0.0.0.exe`。该文件的 SHA-256 为 `A61FD8320DBDF3F62B95B76A7D0641AB746A8A2AD7C4604FC387B82A2BB0599D`。

更换安装包时，同时更新 `index.html` 中的文件名、版本及大小，并从部署地址实测下载。若文件存储在独立下载服务，将两个按钮的链接替换为同一 HTTPS 地址。

## 当前 VPS 部署

- SSH 别名：`company-vps`（`43.139.54.101`）。ChatGPT 桌面端的 SSH 别名只接受英文、数字、下划线和连字符。
- 当前对外可访问地址：`http://43.139.54.101/`，尚未绑定域名。部分应用内浏览器会自动改用 HTTPS，需在普通浏览器中明确输入 `http://`。
- Nginx 配置：`/etc/nginx/conf.d/autovinted.conf`，站点根目录为 `/var/www/autovinted/current`，当前指向 `/var/www/autovinted/releases/20261226-01`。服务器已监听 443，Let's Encrypt IP 证书和自动续期均已验证，但云侧外网 443 连接超时，故 HTTPS 暂不可从公网访问；需在云服务器安全组放行 TCP 443 后重新验收。
- 当前下载文件为上述 v0.0.0 预览安装包，发布前后用 SHA-256 核对原件，并从公开地址核对页面、资源、下载响应和分段下载。
- 后续更新时新建独立发布目录，先传输并核对全部文件，再切换 `current` 链接，执行 `nginx -t` 和重载，最后从公开地址验收。
