# Windows iOS 控制改造

## 2026-12-23 Task 3 状态更新

用户明确要求执行已有滑块逻辑后，Windows 已复用该逻辑，真机一次拖动通过；此前本文关于 Windows 一律手动完成滑块的描述由此更新替代。音频工具尚未完成 Windows 迁移。已修复检查点文件 API、POSIX 权限判断和诊断树编码问题。用户随后确认本次邮箱已注册并要求停止，未宣称完整注册及写回成功。具体流程、运行 ID、验证和停止状态见 [Task 3 排障记录](task3-windows-recovery-2026-12-23.md)。

## 目标与边界

在 `codex/windows-ios-automation` 分支将各具名 iPhone 任务改为可在 Windows 独立运行；任务之间仍互不串联。控制通道计划使用 Windows Appium/XCUITest、RemoteXPC 与设备上已由 Xcode 签名安装的 WDA。Windows 不使用 Xcode。所有真机步骤都必须在开始与结束时只读核对 iOS 版本；不能打开或触发 iOS“软件更新”。

## 当前执行环境

- Windows 11 x64，Node 22.18.0，Python 3.12.10。
- Appium 3.9.1、XCUITest Driver 12.22.8 和 RemoteXPC 依赖安装在 `D:\CodexData\CodexDownloads\vinted-windows\`；`APPIUM_HOME` 指向其下 `appium-home`。
- Apple Mobile Device Service 正在运行。Appium USBMUX 已发现一台通过 USB 连接且已配对的 iPhone 11；只读 Lockdown 查询确认当前系统为 iOS 18.5。
- 不需要把 Windows/Mac 项目目录互相同步来控制手机。该运行工作区是 Windows 分支工作区。

## RemoteXPC 隧道生命周期

### Windows 任务计划程序

首次部署时，在该 Windows 用户的管理员 PowerShell 运行 `scripts/install-windows-remotexpc-task.ps1`。脚本绑定当前唯一配对的 USB iPhone，将 Appium 隧道运行文件复制到标准用户只读的 `D:\Program Files\AutoVinted-RemoteXPC`，注册固定任务 `AutoVinted-RemoteXPC`，接管旧隧道并等待设备注册。受保护的运行副本用于避免高权限任务从可写的下载目录加载代码。控制台从普通权限启动。

部署后，各独立任务从 Windows WDA 设备锁内重启该计划任务，并等待当前 iPhone 在 43000 注册。同一台电脑上的其他进程占用端口时，运行器保留该进程并报告冲突。计划任务以注册时的 Windows 用户运行，要求该用户保持登录。

- 每次启动 Windows iOS 真机任务前，只读核验 iPhone/iOS、RemoteXPC 注册表和隧道进程。若此前启动过隧道且没有 Recorder 真机任务正在运行，先关闭旧隧道窗口及其子进程，再通过提升权限的 PowerShell 重新运行 `D:\CodexData\CodexDownloads\vinted-windows\start-ios-tunnel.ps1`；从未启动过才直接启动。任务运行期间保持隧道，禁止重启。
- 这是用户在 2026-12-21 明确授权的常规恢复步骤。复用可用的提升权限入口自动完成；只有必须由持有人通过 UAC 确认且没有可用授权入口时才请求该确认，不再让用户重复运行一个已成功执行的脚本。
- 隧道故障由 Codex 自主处理。遇到端口占用或设备注册失败时，先确认占用进程归属并检查 Recorder 是否有进行中的真机任务，再在授权范围内恢复隧道。恢复后核验目标 iPhone 已在 RemoteXPC 注册表中重新注册，保持隧道运行，再继续原任务。
- 对重复出现且可安全判定的故障，可将检查、恢复和验证写入启动或恢复脚本。脚本只处理已确认归属的隧道进程，并保留对运行中真机任务的保护。确需人工授权时，只请求持有人完成无法代办的那一步。

## 验证记录

- Appium Driver Doctor 确认 RemoteXPC 可导入；Windows 不提供 Xcode、`xcodebuild` 或模拟器能力，这是预期限制。
- WDA 会话探测使用 `usePreinstalledWDA=true`，未请求构建、安装、更新或重签 WDA，也未启动任何 iOS 系统更新。管理员 RemoteXPC 隧道现已在 43000 正常响应：按设备查询返回隧道地址、RSD 端口和服务目录；Appium 3.9.1 在 4723 健康。
- 最新 Recorder 真机 smoke 已成功连接 RemoteXPC 并由设备进程控制报告启动预装 XCTest runner，但 runner 随即退出，8100 没有 WDA HTTP 服务；Appium 最终报告无法启动预装 WDA。该次失败发生在 WDA 启动阶段，未创建控制会话或操作 Vinted。`lsof` 缺失只是主机端清理旧监听进程的诊断警告，不是隧道故障；日志没有暴露 runner 退出原因。尚不能确认预装 WDA runner 与当前设备/XCTest 环境兼容或可启动。
- 用户确认手机已解锁并停留在主屏幕后，已再次执行 Recorder WDA smoke；结果相同：RemoteXPC 与 Appium 可用，runner 被报告启动但设备 8100 仍拒绝连接，45 秒后客户端超时。手机解锁状态因此不是充分条件；当前证据指向 runner 启动后退出或其包/运行配置不匹配，但 Windows 端日志不足以区分两者。
- 最新真机 Recorder `run` 状态为 failed，并记录了隧道连接和 WDA 启动失败两步。后置只读检查另建 Recorder，确认设备仍为 iPhone 11 / iOS 18.5；iOS 更新操作计数为 0。
- 已增加 Windows Appium 会话桥接：任务继续使用相同动作接口，由 Appium 管理预装 WDA 会话；受影响的应用启动、设备信息、点击和密码键入命令映射到 Appium/XCUITest 命令。桥接单元测试通过，真机请求尚待隧道后验证。
- Task 1 的应用清单与卸载分支已支持 Appium：`mobile: listApps` 以空 `applicationType` 请求系统和用户 App，再验证 Vinted bundle ID；卸载通过 `mobile: removeApp` 后再次核验完整清单。该逻辑的 2 项模拟测试通过，尚未对真机卸载 App。
- 加入 Windows iOS 版本只读基线与后置核验，并设置 Windows 默认浏览器辅助模式为 CUA；默认工作簿、运行记录、截图与 OCR 路径改为 `D:\CodexData` 下的可配置位置。
- Tesseract 5.4.0 已解包部署到 `D:\CodexData\CodexDownloads\vinted-ocr\env`，25 个 `tessdata_fast` 语言模型固定到仓库记录的模型提交。NSIS 安装器会忽略目标目录并写入 C 盘；该临时安装已卸载。最终只保留 D 盘副本，版本、语言清单和合成 App Store OCR smoke test 已核验通过。
- Task 3/3.1 在 Windows 检测到 Vinted 人机验证时会记录并暂停，要求人在 iPhone 上完成后再恢复注册；Windows 不自动处理滑块或语音挑战。恢复时，已接入心蓝 BHMailer HTTP API 的可选自动取码：只按当前工作簿行邮箱调用 `mailFind`，默认要求主题含 `Vinted`、提取 6 位数字验证码，并拒绝超出新鲜度窗口的结果；只在确认 iPhone 正处于 Vinted 邮箱验证页时提交。若验证码格式不同，可通过 `VINTED_BHMAILER_FIELDS` 指定提取表达式。若 API 未配置，仍可从邮箱客户端复制验证码传入 `--mailbox-code` 或 `VINTED_MAILBOX_CODE`。
- 自动取码的实现依据 BHMailer 官方 API 文档；该 API 插件需另行购买/启用。配置项为 `VINTED_BHMAILER_BASE_URL`、`VINTED_BHMAILER_UID`、`VINTED_BHMAILER_SIGN`，可选 `VINTED_BHMAILER_TITLE`、`VINTED_BHMAILER_FROM`、`VINTED_BHMAILER_RULE`、`VINTED_BHMAILER_FIELDS` 和 `VINTED_BHMAILER_MAX_AGE_MINUTES`。授权 ID / API Key 不写入工作簿、源码、Recorder 或日志。尚未对真实 API 做连通验证，因为当前运行环境未配置该插件凭据。
- Google 认证页的 Windows 截图分类使用本地 Tesseract 文本线索；没有凭 OCR 文本推断点击坐标。对必须精确选择的 Google 安全验证选项，AX/OCR 无法唯一定位时仍会安全停止。该分支新增单元覆盖。
- Task 1 若出现 Apple App Store 密码页，Windows 会暂停并要求在 iPhone 上完成账号验证；Mac Keychain 密码不会传到 Windows，也不会由 Windows 调用 macOS Keychain 命令。
- Recorder 运行 `0274f689-582a-4305-adf1-731c5113a818` 已核实 9 项桥接、设备清单/卸载逻辑和 iOS 版本保护测试通过；运行状态为 passed，含 1 个步骤记录。
- RemoteXPC 隧道已通过 HTTP API 验证；目前无法验证 WDA 会话、控件树、截图/触控或任何 Vinted 任务，原因是设备上的预装 XCTest runner 启动后没有开放 WDA 8100 端口。

Windows 分支的运行器固定检查回环隧道注册表 `127.0.0.1:43000`。D 盘 `start-ios-tunnel.ps1` 先只读识别唯一已配对 iPhone 及 iOS 版本，再将 `--udid` 传给 Appium，跳过本项目不用的 Apple TV 无线发现。脚本修正参数分隔符后，HTTP Registry 查询已验证可用。

```powershell
# 先在当前运行旧隧道命令的管理员 PowerShell 按 Ctrl+C，再执行：
& 'D:\CodexData\CodexDownloads\vinted-windows\start-ios-tunnel.ps1'
```

## iOS 更新保护

- `AGENTS.md` 定义项目最高优先级的 iOS 系统更新禁止项。
- `vinted_automation/ios_version_guard.py` 只读查询连接设备的 iOS 版本，并在版本发生变化时停止流程。
- `runner.py` 在标准任务成功、认证阻塞和设备错误路径中核验任务前后 iOS 版本。
- 本轮当前设备版本读回为 iOS 18.5。已执行的 Windows 安装仅涉及 Appium 主机软件；没有调用任何手机系统更新命令或更新界面。

## 尚未完成

- WDA runner 启动问题已修复并通过 Windows XCTest 会话、Appium 接入和 WDA 交互 smoke；需在后续真机任务运行中持续监测 runner 生命周期。
- 处理仅存在于 Mac 的 Apple Keychain 凭据依赖，不能把 Mac 凭据复制进 Windows。
- 取得可用的 BHMailer HTTP API 插件并配置授权 ID / API Key 后，验证自动取码；完成任务二和任务四的 Chrome/AMG 真机回归。
- 分别执行各任务的 Windows 真机验收；WDA 只读会话现已在 Windows 通过，尚未逐项执行 Vinted 任务。
- 对每项任务分别核验 Recorder 运行和步骤记录；不以单个 WDA 会话通过宣称全部任务已移植。

## 会话接续点（2026-12-21）

- Git 分支：`codex/windows-ios-automation`；改造代码、测试和本报告仍在工作区，尚未提交。
- 早期失败复测 Recorder：`f11c5a04-9a60-484f-8de5-f7f17e166f1d`；其后置 iOS 版本核验为 `c25e2429-e254-4d5e-934b-1b9657a09c57`。失败原因现由下方 crash 与 syslog 取证明确。
- 主机准备物料都放在 `D:\CodexData\CodexDownloads\vinted-windows\`。当前辅助脚本 `wda_readonly_smoke.py` 和 `start-ios-tunnel.ps1` 位于此目录；Appium 日志在该目录的 `appium-debug.stdout.log`。日志可能含设备标识，查看/摘录时需脱敏。
- 新窗口先检查本文件、根 `AGENTS.md` 和本报告，再确认管理员隧道注册表 43000 与 Appium 4723 健康。若本机进程仍在就复用；若重启过，重新运行隧道脚本并启动 Appium，然后用 `PYTHONPATH=D:\work\workspace\autoVinted;D:\CodexData\CodexDownloads\vinted-python-testdeps` 执行 `D:\CodexData\CodexDownloads\vinted-windows\wda_readonly_smoke.py`。每次真实验证都必须新建 Recorder，并复核 iOS 版本不变。
- 下一项工作是分别执行各具名任务的 Windows 真机验收；Windows runner 启动故障已有无需安装或重签的修复。
- 最近完整控制通道 smoke Recorder：`d8a0b6e9-7d90-4d43-b71c-98068d37078c`，5 个步骤通过，覆盖 XCTest-managed WDA 启动、Settings 无障碍树、PNG 截图、点按搜索框、Home 键与重开 Settings、结束时 iOS 18.5 后置核验。完整 Vinted 任务真机验收尚未完成。

## 2026-12-21 runner 退出取证续记

- 诊断运行 `dd14d376-4eb4-4b58-8e65-3bf20410565a` 通过 RemoteXPC CrashReportsService 读回设备 `.ips`。发现 9 份 runner 崩溃报告，今天的多份记录都为 `EXC_CRASH / SIGABRT`；最近崩溃的 `lastExceptionBacktrace` 落在 `+[XCTRunnerDaemonSession sharedSession]` → `XCUIDevice.localDevice`。设备 iOS 前后均为 18.5。
- Recorder `6aed01e5-1af3-4171-aa81-8546828b9144` 的实时 syslog 给出了明确异常：`NSInternalInconsistencyException`，`Failed to initiate daemon session`；连接 `com.apple.testmanagerd` 时返回 `No such process`。这说明 WDA runner 是因没有可用的 XCTest `testmanagerd` 会话而 abort，不是 8100 转发自身拒绝、屏幕锁定或普通 HTTP 启动延迟。
- 已安装包的只读清单（Recorder `28d244d2-0eeb-4682-a65b-2260de46a76d`）确认存在已签名的 `WebDriverAgentRunner.xctrunner` 和 `TrustCheck`；没有执行安装、重签或更新。
- 对照 Appium XCUITest Driver 12.22.8 的本地实现，`usePreinstalledWDA` 的 Windows 启动路径在 `wda-host-ops.js` 里只通过 DVT `ProcessControl.launch` 直接启动 runner，并设置 WDA 端口环境变量；这条路径没有建立 XCTest control/exec 会话或下发 `XCTestConfiguration`。与设备报告的缺失 daemon session 相符，当前首要根因是 runner 以普通进程方式启动，缺少 XCTest 测试会话启动上下文。
- 为验证修复方向，已用 RemoteXPC 包自带的 `XCTestRunner` 做了两次只读包状态下的启动实验（`23ad39fc-7206-4f24-851e-5655e501c211`、`60959c58-de8a-4912-859c-7944d31d6f6d`）。它们成功依次进入 `start_services`、`init_exec`、`launch_runner` 和 `authorize`，证明该 API 能启动 `testmanagerd` 并授权 runner；但到 `start_plan` 时 RemoteXPC socket 被关闭，WDA 仍未开放 8100。第二次的 syslog 显示 `testmanagerd` 跟踪到 runner PID 后，控制会话约一秒内断开并清理，尚未定位触发断开的具体 XCTest 配置/协议问题。
- 两次 RemoteXPC XCTestRunner 实验起初仍在 `start_plan` 失败。根因是传入的 `xctestBundleId` 后缀错误：该 RemoteXPC API 从 bundle ID 最后一段生成 `PlugIns/<name>.xctest` 路径，传 `.xctest` 会错误地查找 `PlugIns/xctest.xctest`。改成产品 bundle ID `com.vinted.qa.FG3WQSHC46.WebDriverAgentRunner` 后，Recorder `bd987328-a5d7-4aa9-8f8d-cbf1b2b763a0` 通过：完整 XCTest 会话进入 `start_plan`，WDA `/status` 就绪，成功创建 WDA 会话并读回 42,131 字节无障碍树。iOS 前后均为 18.5。
- 已将 Windows WDA host 改为由 `vinted_automation/windows_wda_host.mjs` 通过 RemoteXPC `XCTestRunner` 正式建立 XCTest control/exec 会话，保持已签名 runner 运行并转发设备 8100；Appium 随后通过 `webDriverAgentUrl=http://127.0.0.1:8100` 接入现有 WDA。代码路径在 `wda_bootstrap.py` 与 `wda.py`。没有使用 Xcode，也没有安装、重签或更新 WDA。
- 修复后的正式只读 smoke Recorder 已通过：确认设备仍为 iPhone 11 / iOS 18.5，Appium session 成功创建并读取非空 Settings 无障碍树；结束时 helper 正常关闭，iOS 版本保持不变，未触发系统更新。该通过只验收 WDA 控制通道，不代表四个 Vinted 任务已完成真机验收。

## 2026-12-21 Task 1 Windows live attempt

- 用户已在管理员环境执行隧道脚本后，RemoteXPC 注册表可用；Recorder `a048a019-f1b4-4ab8-8349-2b5b8c619afc` 记录 iPhone 11 / iOS 18.5、Wi-Fi 已连接、Shadowrocket 代理关闭、Vinted 未安装，以及官方发布者 Vinted Limited 的 App Store 页面通过核验。
- 安装流程先显示官方 App Store 的 Vinted Install 确认面板，点击后系统要求输入 Apple Account 密码。Windows 端不能读取 Mac Keychain 凭据，且本机 OCR 初版未识别这两个系统面板，最终等到应用清单超时。任务记录为失败，Vinted 安装状态未确认。原始截图保存在 `D:\CodexData\vinted-automation\evidence\blocked-a048a019-f1b4-4ab8-8349-2b5b8c619afc.png`。
- 已修复 Tesseract 在遮罩背景下漏掉底部 Install 按钮的问题：要求整页 OCR 同时确认 App Store 与 Vinted、且没有密码提示，再只 OCR 底部中央区域中的唯一高置信度 Install 文案。并加入 `Sign in to Apple Account` + 密码 + 交易授权文案的安全分类。密码页在 Windows 只会转成持有人处理状态；不会把 Mac Keychain 密码传入 Windows。
- 独立 Windows helper 脚本从工作区外运行时，仍需将工作区和 `D:\CodexData\CodexDownloads\vinted-python-testdeps` 都放入 `PYTHONPATH`。控制台启动的 action worker 从工作区运行；`offline_ocr` 现在会在 Windows 上加入既有依赖目录，因此缺少继承的 `PYTHONPATH` 不会再让 Task 1 在创建 Recorder 前退出。
- 使用本次原始截图进行的 OCR 实测分别识别出 `install` 与 `authorized_password`，且密码提示不会被当作可点击安装按钮。此项分类验证不代表 Vinted 已安装；完整 Task 1 仍需持有人完成 Apple Account 密码验证，再完成全量清单及 Wi-Fi 关闭后的后置核验。

## 2026-12-22 Task 1 console worker recovery

- The console's first retry after the Windows environment restart failed before creating a Recorder row because its child Python process did not inherit `PYTHONPATH` and could not import Pillow. `offline_ocr` now adds the already installed `D:\CodexData\CodexDownloads\vinted-python-testdeps` directory on Windows. With no `PYTHONPATH`, `python -m vinted_automation --help` and OCR module import both succeed.
- Re-running Task 1 from the console created Recorder run `d129cf67-fc03-476f-b1ab-5f54121bbdcf`. The run passed WDA discovery, iOS 18.5 baseline, Wi-Fi, proxy-off, full app inventory, uninstall and official listing checks. Tesseract identified the install sheet and Apple Account password sheet; the workflow safely stopped with `holder_action_required` because this Windows host cannot read the authorized credential from the Mac Keychain. The end-of-run iOS check confirms version 18.5 unchanged. The reinstall remains unfinished pending Apple Account authentication, then the task can resume and verify installation and Wi-Fi-off postconditions.

## 2026-12-22 Task 1 credential and postcondition recovery

- The test iPhone 11 App Store credential is stored in Windows Credential Manager under service `autoVinted/iphone11/app-store`. Recorder secret reference `4281ae4c-372b-4b30-a8a2-58aca0ccedf6` identifies that protected item for this device. The password is not written to project files or command output. Windows Task 1 now reads this reference automatically when no one-run environment credential is supplied.
- Task 1 Recorder `42891a96-9735-430a-9e84-02d6800b1676` entered the protected App Store password, completed the official Vinted install flow, and verified Vinted in the full app inventory. The run then failed at the Wi-Fi-off step because a Settings switch element ID became stale after navigation; the iOS baseline and end check both recorded 18.5.
- The stale element issue is fixed by reading the unique WLAN switch value and frame from one live accessibility tree, then tapping its frame. Recorder `f12277a2-8e29-414c-b053-282e63250a75` passed final Task 1 postconditions: Vinted present in the full app inventory, Wi-Fi off, and iOS 18.5 unchanged by read-only USB probes. This supersedes the earlier pending-authentication status above.
- Focused regression checks passed: `tests.test_localization` and `tests.test_windows_ocr_runtime` (23 tests total), `compileall`, and `git diff --check`.

## 2026-12-22 Task 1 console port collision

- An orphaned Windows WDA helper occupied host port 8100 after its parent exited. Each helper now binds an OS-assigned loopback port and reports that port to the action worker, which passes it to Appium. The device still serves WDA on port 8100. The helper closes its XCTest session and listener when the parent closes stdin.
- After toggling WLAN, Settings can briefly omit the switch from its accessibility tree. The task waits for a uniquely identified switch and the requested value before proceeding. When returning from a Settings subpage, it checks again whether it has reached the WLAN page before navigating further.
- A Windows device lease holds an OS file lock across the XCTest/Appium session. A second worker receives a device-busy error before it can launch another runner against the same USB iPhone.
- Console run `883d0394-d15c-46d1-9873-fbb0e381a8eb` verified the official App Store install. A concurrent session restarted RemoteXPC during Wi-Fi shutdown, causing WDA's connection to close before the final inventory check. iOS 18.5 was verified before and after the run.
- After password entry, the Windows OCR route checks fresh screenshots for Sign In as the transaction sheet settles. After final Install authentication it waits for the same transaction to finish instead of reopening Get and triggering another password prompt.
- Console run `173f9c48-afb7-4f86-8a78-85b965689dc5` passed all 33 Recorder steps on the USB iPhone 11. It verified Vinted was installed at the start, uninstalled it, downloaded it from Vinted Limited's App Store listing, turned Wi-Fi off, and confirmed Vinted remained installed in the full inventory. The USB version reads both reported iOS 18.5. All 77 unit tests passed, as did a host-side check with port 8100 already occupied.

## Task 2 的 Windows IP 自动核验

Windows 控制台和命令行默认使用 Chrome 的 Windows UI Automation。运行器匹配现有授权标签页，等待明确显示可刷新后只重载一次，再核验“链接有效”“IP 已更换”、两个不同的 IPv6，以及刷新前后地址结果有变化。页面缺失、服务报错或结果不明确时停止。授权查询值与 IP 地址只在本机浏览器辅助进程内读取，Recorder 仅保存核验状态、计数及等待时间。

## 2026-12-23 Task 1 WLAN 重连修复与控制台验收

- 用户截图对应 `18d80195-340c-4cb5-bf83-0c696f80d579`：Wi-Fi 开关已开启，但返回 Settings 总览后的连接检查失败。真机诊断确认 WLAN 页具有唯一选中网络和 `checkmark`，且 Settings 导航树可能保留隐藏页面。连接检查现在忽略隐藏节点；在 WLAN 页同时要求唯一开启开关、唯一选中网络及勾选标记。开启后直接在 WLAN 页等待连接，避免返回总览产生的异步识别窗口；已连接时不再重复切换。
- 诊断还发现原网络被设备报告为无互联网连接。初次复测 `9bc55999-2d03-45dd-8965-58c5767e8cfc` 在应用清单请求时遇到 RemoteXPC/WDA 中断；`2ff82b7a-88ab-4117-9edd-8004322414c7` 的 Apple 认证请求持续转圈，未完成安装。一次后续启动 `a7890563-f470-4e93-ba40-f6cf08685df7` 因计划任务未注册设备而失败。保留这些失败记录，不计为成功样本。
- 用户手动切换网络后，由实际控制台按钮启动 `d8232685-e93a-4a1f-bf7e-18473802f81b`，33/33 步通过，页面显示“运行结束：成功”。已完成官方商店安装、关闭 Wi-Fi 和全量清单确认 Vinted 仍安装；iOS 前后只读核验均为 18.5。本次开始时 Vinted 已因前一失败运行卸载，因此随后另从已安装、Wi-Fi 关闭的状态复测完整路径。
- 回归 Recorder `9d4d4b44-ce3a-46e3-a37b-8bec6d7fa897`：85 项测试全部通过，覆盖当前 WLAN 选中网络、隐藏旧摘要、关闭开关、缺少选择和多选歧义。语法及差异检查 `f9dbc203-b338-4bb9-91c1-28d14d20207e` 通过。
- 从 Wi-Fi 关闭状态复测 `cf9d1635-ecc5-48c9-bec6-fcb1f40beef1` 暴露暂时缺少可见开关的问题。开关读取现轮询可见快照，导航也不再接受隐藏开关的 XPath 匹配。专项真机 `3797e94a-a0a7-4832-bd8b-6936c66641d3` 已实际关闭 Wi-Fi、重新开启并确认选中网络，3 个步骤通过，iOS 18.5 不变。隧道重启现等待 Task Scheduler 结束旧实例后再运行，避免 `IgnoreNew` 丢弃新启动。新增隐藏开关导航及任务停止失败的回归；最终回归 `4a7782a4-835e-4c13-afd8-6acc96031366` 的 88 项全部通过。
- 最终代码摘要 `4a869f43bc1b5357` 的控制台按钮实测 `ab8fdcf2-397e-405d-9224-5c785f83c952`：33/33 步通过，初始 Vinted 已安装，实际卸载后从官方商店重新安装，最终 Wi-Fi 关闭、Vinted 仍在全量清单、代理关闭、iOS 18.5 不变。审计 `5823bbb0-e123-4cda-94a5-197ed470c606` 核对版本与所有后置条件，通过语法及差异检查。此前同版启动 `ee14d8e2-03a5-4d83-8663-282fbfdcbb81` 仍曾遇到隧道注册超时，重试后恢复；不能据一次成功声称通道已稳定成熟。
- 本轮仅修改动作模块及测试；运行中的 Windows 控制台直接从本仓库创建动作进程，已加载本次代码，没有控制台页面、服务或运行配置改动。没有启动其他具名任务或执行 iOS 更新。未达到连续五次门槛，仍为 provisional。
- 经验：Wi-Fi 关联与互联网可用性是两个不同事实；保存网络的选中态可以证明连接，不能证明 App Store 请求可达。诊断应先区分页面识别、设备通道及实际网络问题，避免重复输入凭据或只延长等待。审计须等待运行终态，不能仅看最后一步通过；本轮提前审计曾因清理尚未退出而失败，终态后重审已通过。
