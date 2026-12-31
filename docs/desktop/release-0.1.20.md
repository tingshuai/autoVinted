# AutoVinted v0.1.20 与 MCP 第一版直接发布

## 已执行的发布操作

- 在 `feature/unified-registration-start` 分支以 `961a8e6` 的已提交源码生成 v0.1.20 Windows x64 安装包，未纳入工作区原有的 iOS 连接改动。
- 安装包为 `AutoVinted-bit-0.1.20-Setup.exe`，332545368 字节，官网显示 332.5 MB。构建产物及上传脚本位于 `D:/CodexData/CodexDownloads/autovinted-publish-0.1.20/`。
- 官网切换至 `/var/www/autovinted/releases/20261231T051214Z-v0.1.20-961a8e6`，保留原 v0.1.19 发布目录及旧版本更新文件。
- 发布命令于 UTC `2026-12-31T05:12:34.480973+00:00` 返回 `published`，Nginx 重载命令完成。
- 固定下载继续为 `https://43.139.54.101/downloads/AutoVinted-bit-Setup.exe`；更新清单继续为 `https://43.139.54.101/downloads/updates/latest.yml`。
- 云端更新源码和依赖，单事务应用数据库迁移 016、017，配置 MCP/OAuth 与 Nginx，安装独立 Node 22 运行时并重启 API。详见 [云端操作记录](mcp-cloud-deployment.md)。

构建只生成发布产物：从 Git 导出所需的 `desktop_app` 和 `db`，在 D 盘隔离目录使用 TypeScript `--noCheck` 输出 JS、Vite 生成页面资源、electron-builder 与 `bundle-windows-resources.cjs` 生成 NSIS 安装包。生成官网及更新清单后上传，替换新发布目录中的对应文件并原子切换 `current`。

## ChatGPT 接入操作

使用 Plugin Creator 创建了私有便携插件：

- 插件：`plugins_6b35e317563c8191b52ba537d630e384`，版本 `0.1.0`。
- 地址：<https://chatgpt.com/plugins/plugins_6b35e317563c8191b52ba537d630e384>。
- 源码：`integrations/chatgpt/autovinted/`，包含固定 MCP 地址、公共 OAuth 客户端配置和使用技能；不包含凭据。

ChatGPT 网页将该便携包标记为仅桌面端打开，因此继续使用其「添加自定义 MCP 服务器」完成网页云端连接配置，没有把便携包保存成功描述为已经完成网页登录授权：

- 云端连接入口：<https://chatgpt.com/plugins/plugin_asdk_app_6b35e46640dc8191bce6fdd6fdbe7fec>。
- MCP URL：`https://43.139.54.101/mcp`。
- OAuth 公共客户端：`autovinted-chatgpt`，PKCE S256，令牌端点认证方法 `none`。
- 默认查询及控制范围：`autovinted:read`、`autovinted:control`；基础范围 `autovinted:read`。
- 本次界面分配回调：`https://chatgpt.com/connector/oauth/ZRo575h56qw4`，已加入服务精确白名单。

创建过程中自动发现元数据失败，按界面提供的手动设置入口填入原有授权、令牌、issuer 和 resource 地址后，云端连接配置创建完成。浏览器已经进入官方 AutoVinted 的登录授权表单；本记录交付时仍等待用户亲自完成账号登录和授权，不记录登录密码、OAuth state、授权码或令牌。

首次授权是提供账号查询和任务调度权限所必需的连接步骤，不是业务验收。本轮没有调用任何 AutoVinted 业务工具执行查询验收、注册或其他业务任务。桌面客户端的远程执行保持默认关闭；实际派发前需要目标客户端运行新版、保持登录并明确开启远程执行。

## 未执行事项与错误处理记录

按用户要求，没有运行测试、lint、类型检查、代码审查、预检、冒烟、接口/页面/实机验收、迁移或业务写入读回、文件/版本/摘要/下载一致性校验，也没有等待 CI。发布命令成功不代表已经验证线上可用。连接配置与授权表单操作仅用于完成用户要求的接入步骤。

版本编辑首次使用 PowerShell 普通 JSON 对象处理锁文件的空键时失败；改用 `-AsHashtable`，从已提交锁文件生成新版本字段。首次全仓归档解包遇到无关根目录文件的路径错误；仅导出打包实际需要的 `desktop_app` 和 `db` 后生成产物，失败归档未用于上传。后续版本编辑固定使用哈希表处理 npm 锁文件，发布归档只包含打包所需目录。
