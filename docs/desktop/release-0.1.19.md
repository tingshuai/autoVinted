# AutoVinted v0.1.19 直接发布

当前 `feature/unified-registration-start` 分支基于 `217a19a` 生成客户端安装包，版本从 0.1.18 升至 0.1.19。发布操作于 UTC `2026-12-31T04:04:43.280417+00:00` 返回 `published`，Nginx 重载命令完成。

- 新发布目录：`/var/www/autovinted/releases/20261231T040424Z-v0.1.19-217a19a`。
- 原发布目录保留：`/var/www/autovinted/releases/20261231T021216Z-v0.1.18-2f98ffa`。
- 官网固定下载：`https://43.139.54.101/downloads/AutoVinted-bit-Setup.exe`。
- 应用更新清单：`https://43.139.54.101/downloads/updates/latest.yml`。
- 安装包：`AutoVinted-bit-0.1.19-Setup.exe`，332539221 字节，官网显示 332.5 MB。
- 本地发布文件及操作回执：`D:/CodexData/CodexDownloads/autovinted-publish-0.1.19/`。

构建仅用于生成发布文件：TypeScript `--noCheck` 输出 JS、Vite 生成渲染资源、electron-builder 使用 `bundle-windows-resources.cjs` 资源入口生成 NSIS 包。上传后复制现有发布目录、替换官网和安装包及更新附件，原子切换 `current` 并重载 Nginx。没有部署后端、执行迁移或重启 API。

按用户要求，没有运行测试、lint、类型检查、代码审查、预检、冒烟、接口／页面／实机验收、业务读回、文件摘要比较或公开下载一致性校验，也没有等待 CI。发布命令成功不代表已验证线上可用。提交推送仅使用当前分支的 origin 同名分支并跳过本地 Git hooks，不合并主分支。

本轮复用既有直接发布脚本。首次启动构建时版本编辑使用了错误的相对路径，已修正到仓库根目录并中止旧构建，重新生成最终 0.1.19 产物；旧构建未上传。后续版本编辑统一使用仓库根目录。