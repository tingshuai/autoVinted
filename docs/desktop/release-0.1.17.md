# AutoVinted v0.1.17 直接发布

用户授权将当前 `feature/unified-registration-start` 分支发布到既定生产目标。本次代码基于 `f43b1e5`，包含 XCUITest 打包路径及 iOS 收尾重试修复；客户端版本从 0.1.16 升为 0.1.17。未合并或推送任何主分支。

## 发布操作结果

- 发布脚本返回 `published`，UTC 时间为 `2026-12-30T16:09:30.046947+00:00`。
- 官网目录由 `/var/www/autovinted/releases/20261230-v0.1.16-update-location` 原子切换为 `/var/www/autovinted/releases/20261230T160910Z-v0.1.17-f43b1e5`。
- Nginx 重载命令完成。既有发布目录及旧版本化下载文件保留。
- 官网两个下载按钮继续使用 `/downloads/AutoVinted-bit-Setup.exe`，应用更新清单位于 `/downloads/updates/latest.yml`。
- 本次安装包为 `332507778` 字节，官网展示 `332.5 MB`；版本化附件为 `AutoVinted-bit-0.1.17-Setup.exe`。
- 本轮拉取的变更集中在桌面客户端；没有部署后端代码、执行数据库迁移或重启线上 API 服务。

## 直接发布方式和边界

按用户明确规则，构建只生成发布产物：Electron TypeScript 使用 `--noCheck` 输出 JS，Vite 生成渲染资源，electron-builder 生成 NSIS 安装包。打包覆盖参数使用 `--config.afterPack=scripts/bundle-windows-resources.cjs`，该入口复制所需 Python、Appium、go-ios、OCR 及连接资源，并生成相对路径的 XCUITest 配置，不运行发布校验命令。

本次没有运行测试、lint、类型检查、代码审查、预检、冒烟、接口或页面验收、实机验收、业务读写核对、摘要比较或公开下载一致性检查，也没有等待 CI。更新清单使用打包器生成的元数据。发布成功仅指发布操作正常结束，不代表已验证线上可用。

发布文件和操作回执保存在 `D:/CodexData/CodexDownloads/autovinted-publish-0.1.17/`；服务端上传目录为 `/var/www/autovinted/incoming-20261230T160910Z-v0.1.17-f43b1e5`。提交和推送只针对 `origin/feature/unified-registration-start`，并跳过本地 Git hooks。

## 本轮复用经验

直接发布使用资源生成入口，避免复用含验证动作的旧 afterPack 和 stage 脚本。新建发布目录并用新文件替换硬链接副本，再原子切换 `current`，保留旧安装包和更新附件。
