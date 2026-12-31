# WDA 只读共享及本机自动同步配置记录

2026-12-31 按用户授权完成公司 Mac 与当前 Windows 的配置操作，并替换本机安装版的客户端文件。本次未发布官网安装包，未重签或安装手机 WDA，未执行测试、类型检查、lint、读写探测或发布验收。

## 公司 Mac

- 真实主机：`macdeMacBook-Pro.local`；仓库为 `tingshuai/autoVinted`。
- 在新隔离工作区 `/Users/mac/.codex/worktrees/6c36/Vinted` 准备 `feature/wda-share-sync`，核实后另建正式配置聊天 `01a2cadb-3411-7b91-9e35-23072ebdd52a`。旧 `vinted-ios-script` 工作区保留。
- 只共享 `/Users/mac/CodexData/wda-renewal/distribution`，SMB 名称为 `AutoVinted-WDA`，只读、禁用访客、要求 SMB3 加密。
- 专用账户 `avwda` 无管理员权限，不提供交互 shell。Mac 登录凭据只用于 Mac 本地管理员认证；共享使用独立随机密码。
- 设置读取 ACL 及继承权限，续签入口使用 `umask 022`，使后续 IPA 与清单可读。
- 启用 SMB 前保存原公共文件夹共享配置并关闭其 SMB 发布，未删除公共文件。
- 配置脚本：`~/CodexData/wda-renewal/configure-readonly-smb.py`。系统账户工具首次配置认证时异常退出，按实际错误修复后，最终配置命令退出码为 0。

## 当前 Windows

- 共享源：`\\macdeMacBook-Pro.local\AutoVinted-WDA`。
- 同步缓存：`D:\CodexData\CodexDownloads\wda-renewal\distribution`。
- 专用 SMB 凭据保存在当前 Windows 用户的系统凭据管理器。跨设备交接只传标准 RSA-OAEP-SHA256 密文，明文及临时私钥未写入普通文件或输出。
- SMB 连接命令成功；首批 IPA 和清单已复制，随后保存自动同步源并发出客户端重启命令。没有另作文件摘要或读回验收。
- 客户端启动后及每分钟自动同步，安装前再次同步；Mac 离线时保留缓存并显示失败原因。Mac 需开机并与 Windows 网络互通。
- 本机安装版路径：`D:\CodexData\CodexDownloads\av15installed\AutoVinted.exe`。发布文件通过关闭类型检查的编译及 Vite 构建生成，替换本机 `app.asar` 和对应原生文件后发出启动命令。
- 恢复已持久保存的尾号 `802E` 的历史 USB 核实记录，核实时间为 `2026-12-31T04:44:31.658747+00:00`，到期时间为 `2027-01-06T08:54:50Z`。未把该历史记录作为本次新核实，也未为尾号 `001E` 推定已安装版本的有效期。
- 卡片持续显示剩余天数、到期日期及上次核实时间；断开 USB、重启及更新失败不清除成功记录。待安装包有效期单独显示，未核实的设备保持未知。
- 操作产物及回退原件：`D:\CodexData\CodexDownloads\wda-client-update-20261231`。原安装版归档及原 WDA 配置保存在其 `backup` 子目录。

## 后续使用及边界

在 Mac 双击「续签到期设备.command」生成新包后，Windows 自动同步。手机安装仍由「更新本机到期设备」触发。同步和客户端更新本身不会延长手机签名；真正续期要求描述文件到期时间延长，并完成手机安装。

本次结果依据配置、复制、文件替换和启动命令的实际返回值记录，未将命令成功描述为已通过客户端界面、手机或线上验收。

本轮远程迁移先后遇到草稿阻挡和目标未保存匹配项目。通过新远程隔离工作区准备同名任务分支，再新建配置聊天完成，不复用旧分支聊天。后续同类任务优先使用已支持的远程入口准备分支，避免反复尝试不可用的迁移路径。
