# iOS 连接组件随包交付

2026-12-30，版本 0.1.14，分支 `feature/unified-registration-start`，基于 `d22d7ce` 的本轮工作区修改。

## 已实现

- 安装包增加 go-ios 1.3.2 可执行文件及 MIT 许可证，正式 Worker 通过安装目录的绝对路径调用。
- RemoteXPC 启动入口、固定版本 XCUITest 隧道管理代码及本机计划任务配置随包提供。首次在「iOS 设备」点击「启用 iOS 连接」，由 Windows 请求管理员确认。计划任务按 Windows 用户和安装目录隔离，使用随包 Node，后台隐藏运行。后续应用检测到连接需求时启动已登记任务。
- 隧道扫描实际 USB 设备，仅为 iPhone12,1 / 18.5 建立通道。新接入设备独立处理，既有设备通道继续使用。iPhone13,2 / 16.6 通过独立 legacy USB 路线运行。
- Apple 服务区分缺失、已安装但停止、运行及检测异常。缺失时展示 Apple 官方下载入口，装完可点击「重新检测」。未知错误保留真实原因，无法核实的检测结果不会显示为缺少服务。
- 页面控件及辅助文字最低 13px。实际派发前检查连接配置，配置不足时保持账号注册事实和原任务证据。
- 应用升级和正常退出在任务结束后停止该安装目录所属的连接任务。

## 验证记录

安装包为 `D:/CodexData/CodexDownloads/av14release/AutoVinted-bit-0.1.14-Setup.exe`，332,501,485 字节，约 332.5 MB。SHA-256 为 `9bc7722604ea599705d620d24b850c74e5a0cd3a98bdf8e29bab826c3880f615`。从此 EXE 实际解出 32,378 个文件，解包退出码 0，内容校验通过。7-Zip 提示归档尾部存在附加数据，已成功读取 NSIS 内部有效载荷。

- TypeScript、Vite 构建通过。184 项 Node 测试及 91 项 iOS Python 测试通过。
- 界面模拟覆盖缺少服务、官方下载入口、重新检测恢复、未知状态、管理员确认取消后的错误提示、重试成功。模拟截图独立保存在 `D:/CodexData/CodexDownloads/av14qa/missing-service-simulated.png`。
- PowerShell 隔离测试核对服务缺失、停止、运行、查询失败及计划任务的安装路径、用户身份、隐藏运行和按需启动参数。该测试使用模拟系统调用。
- 最终候选应用实际启动为 0.1.14，90 个 Electron 模块与构建逐字节一致，隔离 Python 摘要匹配。登录官方 API 后读回 223 个英国账号，Worker、Recorder、线上 API 均为 ready。
- 真机 USB 核验运行 `28d651dd-5cdb-45d9-b537-7373bac63e14` 通过。包内 go-ios 实际启动 iPhone13,2 / 16.6 的 WDA，`ready=true`，随后正常关闭连接。没有启动注册、刷新网络或取码。
- 包体验收 Recorder 为 `167824d1-34fa-40ab-b650-2eeceb71cee2`。回执及截图位于 `D:/CodexData/CodexDownloads/av14qa/final/`，真机连接回执位于 `D:/CodexData/CodexDownloads/av14qa/wda-result.json`。
- 对最终 EXE 解出的实际程序再次完成线上登录、服务检测、USB 核验及随包 WDA 启动。最终包体验收运行 `5b8daed5-5671-4b72-8a59-8826938e80b8`，USB 核验运行 `eafcfab5-70a9-4ab9-8c57-043e5916685d`，回执及截图位于 `D:/CodexData/CodexDownloads/av14qa/payload/`。安装包大小与完整 SHA-256、SHA-512 记录在安装包同目录的 `verification.json`。

## 实测边界

本机已安装 Apple 服务。缺服务安装后的恢复通过隔离界面场景验证。当前只接入 iPhone 12 / 16.6，iPhone 11 / 18.5 的首次管理员启用、真实新通道建立和全新 Windows 安装环境尚未实测。首次启用仍需允许 Windows 管理员确认，并在手机出现提示时确认信任。

## 后续复用

`desktop_app/scripts/verify-ios-package.mjs` 接受 `AUTOVINTED_PACKAGED_EXE` 和 `AUTOVINTED_EVIDENCE_DIR`，复用包内文件摘要核对、实际启动、授权线上登录、USB 核验及 Recorder 写读。优先在压缩安装包前收齐二进制、许可证和配置文件，避免重复打包。
