# AutoVinted v0.1.21 直接发布

- 从 `feature/unified-registration-start` 分支的 `5cc543ca675f8d00ffcb9fa9948193bd8541f3a1` 生成 Windows x64 安装包，纳入当前工作区已有的 iOS 设备连接、RemoteXPC 与 iOS 18.1.1 路线适配修改。
- 产物：`AutoVinted-bit-0.1.21-Setup.exe`，332549676 字节，官网显示 332.5 MB。本地产物及发布脚本：`D:/CodexData/CodexDownloads/autovinted-publish-0.1.21/`。
- 发布目录：`/var/www/autovinted/releases/20261231T072845Z-v0.1.21-8cbb471`；保留旧发布目录 `/var/www/autovinted/releases/20261231T051214Z-v0.1.20-961a8e6` 和旧版本更新文件。
- 发布命令于 UTC `2026-12-31T07:29:04.683690+00:00` 返回 `published`，Nginx 重载命令完成。
- 官网版本及大小、固定安装包、版本化安装包、blockmap 和 `latest.yml` 同步发布。
- 固定下载：<https://43.139.54.101/downloads/AutoVinted-bit-Setup.exe>；更新清单：<https://43.139.54.101/downloads/updates/latest.yml>。

构建只用于生成发布文件：在 D 盘隔离源码目录以 TypeScript `--noCheck` 输出 JS、Vite 生成页面资源，再由 electron-builder 和 `bundle-windows-resources.cjs` 生成安装包。沿用本机 Python 与 iOS 工具链；缓存和临时文件均指向 D 盘。没有调用会执行校验的默认 Python 打包钩子或更新暂存脚本。

按用户要求，没有执行测试、lint、类型检查、代码审查、预检、冒烟、接口／页面／实机验收、业务读回、文件／摘要／下载一致性校验，也没有等待 CI。发布命令成功不代表已经验证线上可用。没有重新部署 API 或修改数据库。

本次纳入的 iPhone 11 / iOS 18.1.1 路线仍保留此前实机阻断和未完成完整路线验收的事实，详见 [适配现场](ios-1811-adaptation-progress.md)，不因打包发布改记为通过。

源码准备首次创建 Windows 符号链接返回 WinError 1314；已改用不要求该特权的目录联接完成依赖与运行环境引用，没有变更系统权限。
