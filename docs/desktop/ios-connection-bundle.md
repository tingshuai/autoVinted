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

### 2026-12-30 当晚连接故障修复

本节补充上面的发布时边界：已在本机实际接入 iPhone12,1 / 18.5，完成连接任务启用、通道建立及 RSD TCP 连通核验。全新 Windows 安装环境仍未实测。此次修复只在当前电脑的客户端和工作区生效，未重新发布官网安装包。

- 闪窗来自已登记的连接任务：入口加载 ESM 依赖时错误使用 `require.resolve`，任务退出码为 1。检测将所有非运行任务都当成正常停止，每约 8 秒再次启动；计划任务启动 PowerShell 时，隐藏参数仍留下约 70–100 毫秒的前台命令行窗口。修复前 25 秒内记录 4 次。
- 同时发现旧 `AutoVinted-RemoteXPC` 服务占用 43000，但通道清单为空；原日志记录 USB TLS 转发退出。核实后停止该旧服务，保留原任务和配置。新安装目录的任务独立运行。
- 修正 ESM 导入，并在打包和包体验收中实际运行 `start-remotexpc.mjs --check-tools`。新连接任务由随包 `pythonw.exe` 启动，Node 使用无控制台模式；Windows Job Object 保证任务停止时关闭所属子孙进程，并仅核对、清理同安装目录且父进程已消失的旧连接进程。
- 检测区分正常停止、启动失败和端口冲突。失败不再走自动重启分支，页面显示真实失败及重新启用入口。
- 实机还确认新包遗漏了旧工具中的 Windows 临时 TUN 适配，地址停在 `Tentative`。打包流程现使用版本化补丁保留该适配，严格限制为当前 Node 进程的 `appium-tun<PID>-<序号>` 临时接口，其他网卡不接受该操作。

最终运行实例为 `D:/CodexData/CodexDownloads/av14qa/extracted/AutoVinted.exe`，PID 19632，0.1.14；源码基于 `0e25a12` 的本次工作区修改。90 个 Electron 模块与构建逐字节匹配，连接脚本与工作区一致。当前界面显示「电脑连接通道已就绪」，Worker、Recorder、线上 API 均就绪；新连接任务为运行中，使用随包 pythonw。iPhone 11 的真实 RSD TCP 可连接，服务目录已发布 71 项。

验证通过：TypeScript/Vite 构建、6 项 Node 连接及 USB 回执测试、1 项真实 Windows 子孙进程收尾测试、iOS 设备页 UI 场景（含失败、冲突及手动重试恢复）。当前最终实例连续观察 30 秒，未发现可见命令行窗口。账号 #314 的历史网络收尾仍受阻，设备及网络占用保留；本次没有重新执行注册或强行释放占用。

证据位于 `D:/CodexData/CodexDownloads/ios-connection-diagnostic/`：`before.json`、`final.json`、`final-result.json`、`live-ready.png`、测试日志及 `diagnostic.sqlite3`。最终验收 Recorder 为 `89606991-d9d7-4cab-a502-b0e78a0e233c`；最终闪窗观察为 `384300be-8002-4ee0-bb95-55bf916684ea`；Windows 子孙进程测试为 `dbdfd65b-43a8-4a9e-bdba-b2a224989db1`。排查期间的依赖加载、临时网卡及启动器错误均保留在日志和失败运行中。

本次复用经验：安装包检查必须实际加载两条设备路线的入口，不能以另一型号的 WDA 成功代替。依赖补丁用受检查、可重复执行的脚本固化；JavaScript 替换包含 `$` 的代码片段时使用函数替换，避免替换字符串语义破坏代码。Windows 5.1 子进程清除继承的 PowerShell 7 `PSModulePath`，诊断输出统一 UTF-8；工具发现按精确命名空间过滤，减少无关输出和重复检查。

## 后续复用

### Apple Devices 服务名兼容修复（0.1.15）

旧版先检查 `Apple Mobile Device Service`，导致 Store 版 Apple Devices 已经提供 USB 连接时仍被提前拦截。现在 `ios-apple-usb.ps1` 在本机 27015 接口发送 usbmux `ListDevices`，核对响应长度、版本、协议、请求标识及 plist 设备清单。只有有效响应才确认接口就绪，空清单也能证明接口可用；单纯端口打开或错误响应不能通过。

服务名仅在接口不可用时辅助区分旧服务停止、安装缺失及检测异常；Store App 已安装但接口无响应时不会显示未安装。`ios-devices.ts` 始终尝试真实 USB 枚举，成功结果优先于服务诊断。启用连接也先检查真实接口，接口可用时不再要求旧服务名或启动旧服务。新辅助脚本与摘要校验已加入正式打包和包体验收。

验证区分真实手机现场与协议模拟。协议回归覆盖分片响应、空清单、错误请求标识、无效回复及新版接口可用但旧服务缺失的首次连接配置；设备清单回归覆盖服务诊断失败仍成功枚举和实际读取失败不误报成功。发布与真机结果见本轮发布记录，未完成的真机项不得以模拟通过代替。

`desktop_app/scripts/verify-ios-package.mjs` 接受 `AUTOVINTED_PACKAGED_EXE` 和 `AUTOVINTED_EVIDENCE_DIR`，复用包内文件摘要核对、实际启动、授权线上登录、USB 核验及 Recorder 写读。优先在压缩安装包前收齐二进制、许可证和配置文件，避免重复打包。

### 2026-12-31：未适配版本误报连接等待

用户报告 iPhone 11 手机无反应。只读 USB 枚举实际返回 `iPhone12,1 / 18.1.1`，UDID 尾号 `802E`；本机 RemoteXPC 注册服务运行中，但 `/remotexpc/tunnels` 返回空清单。连接主机仅为 `iPhone12,1 / 18.5` 创建隧道，因此该版本不会建立控制通道。旧设备清单却按全部 18.x 显示「正在连接、确认信任」，导致无限等待提示。

设备状态现在先按精确型号与系统路线判断。未适配组合明确显示 `unsupported` 及当前支持范围；型号或系统尚未读出时单独提示重新读取。WDA 更新沿用非 ready 状态的暂停逻辑，显示同一原因。未扩展 18.1.1 自动化路线、未安装或操作手机、未修改当前运行的安装版。源码及已跟踪的 Electron 模块同步修改；按本轮规则未运行测试、构建或发布校验。

复用规则：USB 能读出设备和电脑连接服务在运行，不能证明该型号与系统的控制通道受支持；应先匹配明确路线，再报告等待或就绪。
