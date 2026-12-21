# 自动化范围与执行环境

## Windows iOS 控制改造

当前分支 `codex/windows-ios-automation` 已安装 Appium/XCUITest、增加预装 WDA 会话桥接和 Task 1 的 Appium 应用清单/卸载实现。USB 已发现 iPhone 11，iOS 18.5；真机 WDA 仍需 Windows 管理员启动 RemoteXPC 隧道后验收。详细状态见 [Windows iOS 控制改造](windows-ios-control.md)。

**状态：独立动作脚本与闭环基础实现中。** 用户明确要求每项任务分别命名、单独调用，不相互自动触发。不得建立端到端总控任务或把独立任务串成一次运行；具体任务边界以根目录 [AGENTS.md](../AGENTS.md) 为准。

## 已确认的执行约定

- **iOS 系统更新禁止项：**任何任务只读记录开始时的设备 iOS 版本，并在结束时读回比对；任务不进入或触发“软件更新”，不下载或安装 iOS 更新。若系统更新提示遮挡任务且无法安全绕开，停止在当前状态并报告。Task 1 的 Vinted App Store 安装不包含 iOS 系统升级授权。此规则也必须由每次 Recorder 任务的运行时前置/后置检查执行，不能只依赖操作说明。

- 任务目标未实际完成时，Codex 应持续自主排障并尝试所有合理且已授权的执行方式，修复通道、切换方案并验证结果；不得因一次失败就停止。只有穷尽已授权路径后仍存在必须由用户亲自处理的具体阻塞，才请求最小必要动作。
- 当前本机就是项目约定中的 `macdeMacBook-Pro.local`。用户委托具体真机或账号任务后，Codex 应直接在本机和已授权设备通道上自主完成构建、登录、操作与验证。常规步骤不要交由用户代操作。
- 先查找并使用用户已授权、已安全保存的凭据来源，不重复索取凭据。项目测试账号密码和验证码可按根目录 `AGENTS.md` 的授权记录在本机 Recorder 与原始诊断截图中；Mac、Apple 等本机/设备账号凭据仍按各自规则保护。
- 只有在 Codex 确认现有工具无法触达、凭据不可用/失效，或系统明确要求设备持有人亲自完成安全确认/身份验证时，才请求用户采取必要动作。请求前先完成独立可做的步骤并说明具体阻塞。
- 单一入口失败不代表目标设备不可用。尤其本地 iPhone 镜像的 iCloud 提示，应促使 Codex 检查本机命令行、USB/WDA 和钥匙串凭据，而非立即中止任务。
- 项目此前已记录 Xcode Apple 账户 `laozanm311@163.com`；密码由用户授权保存在本机钥匙串 `com.vinted.xcode.apple-account`。使用时只从钥匙串取用，不写入文档、日志或输出；不要再次向用户索要。
- 用户已授权保存 `macdeMacBook-Pro.local` 本机 macOS 账户的登录凭据；保存在该 Mac 的“登录”钥匙串条目标签 `mac`。只用于这台 Mac 上确有需要的本机登录/解锁认证，不在项目文档中记录密码，也不用于其他服务。
- **初步测试 Google 账号：**`ceshi9747@gmail.com`，仅供初步测试使用；后续流程测试的账号信息由用户进一步提供。密码存放在当前 Mac 的钥匙串，服务名称为 `初步测试Google账号`。不要将密码写入项目文档、源码或日志。
- **注册与测试取证授权（2026-12-16）：**用户明确授权本项目测试账号密码和验证码可在本机 Recorder 记录；诊断截图保留原始画面。店铺密码维护归 Task 4；Task 3 只注册并回写建议用户名。Mac、Apple 等本机/设备凭据按各自规则保护。

## iPhone 真机 WDA 故障排查记录（2026-12-11）

### 已验证设备与环境

- Mac `macdeMacBook-Pro.local` 通过 USB 连接到 iPhone 11（iPhone12,1），iOS 18.5；设备已配对、开发者模式开启且已解锁。
- Mac 使用 Xcode 16.4。Appium 3.9.1、XCUITest driver 12.22.8 已放在 CodexDownloads 下的独立工具目录；`appium driver doctor xcuitest` 将 RemoteXPC 列为可选依赖，但 iOS 18+ 真机常需要它处理隧道。
- 手机上原有的 WDA Runner bundle ID 是 `com.vinted.qa.FG3WQSHC46.WebDriverAgentRunner.xctrunner`。Mac Xcode 中的开发团队和有效 provisioning profile 对应 Personal Team `FG3WQSHC46`。

### 现象与根因

1. **iPhone 镜像显示 iCloud 退出登录**：这是镜像入口状态，不代表 USB/WDA 不可用。后续先检查 `devicectl`、Xcode 设备状态和 WDA；不要把镜像当成唯一控制通道。
2. **`devicectl device process launch` 返回成功但 Runner 没有持续运行**：Runner 是 XCTest Runner，单独用 devicectl launch 会很快退出。要由 `xcodebuild test-without-building`/Appium 的 XCTest 会话启动并持有。
3. **首次 WDA 构建提示 Team 无账户或无 provisioning profile**：不能用 XCUITest 样板默认的 `com.facebook.WebDriverAgentRunner.xctrunner` 和默认团队。必须从设备当前已安装 Runner、Xcode 签名账户及 provisioning profile 核对 bundle ID 与团队后再构建。此次有效 profile 归属 `FG3WQSHC46`。
4. **Appium RemoteXPC 可选依赖安装失败**：本机执行 Node 来自 ChatGPT，架构为 x86_64；缺少 `/opt/homebrew/opt/openssl@3` 导致 `appium-ios-tuntap` 原生扩展源码构建失败。使用 `--ignore-scripts` 安装后，预编译原生模块又受到宿主 Node 的 Hardened Runtime Team ID 限制。不要通过关闭 SIP/安全策略解决这类问题，也不要随意重签执行器依赖。
5. **`build-wda` 辅助脚本异常慢**：它默认对大量 Objective-C 目标执行深度静态分析。改为对真机目标直接调用 `xcodebuild`，设 `CLANG_STATIC_ANALYZER_MODE=shallow`，可明显降低编译耗时。

### 本次成功路径

这次最终绕开 RemoteXPC 原生模块：使用 Xcode 直接构建 WDA，并启动 XCTest Runner，再通过 CoreDevice 隧道访问 WDA HTTP 端口。

1. 枚举目标设备并核实连接/锁定状态：

   ```sh
   xcrun devicectl list devices
   xcrun devicectl device info details --device <CoreDevice-ID>
   xcrun devicectl device info lockState --device <CoreDevice-ID>
   xcrun xctrace list devices
   ```

2. 找到 Appium XCUITest driver 自带的 `appium-webdriveragent/WebDriverAgent.xcodeproj`，用已匹配设备的 Personal Team 和 Runner bundle ID 构建。工具目录示例：`~/CodexData/CodexDownloads/vinted-ios/appium-home/node_modules/appium-xcuitest-driver/node_modules/appium-webdriveragent`。

   ```sh
   xcodebuild -project <WebDriverAgent.xcodeproj> \
     -scheme WebDriverAgentRunner \
     -destination 'id=<iPhone-UDID>' \
     DEVELOPMENT_TEAM=<现有Profile的TeamID> \
     CODE_SIGN_STYLE=Automatic \
     PRODUCT_BUNDLE_IDENTIFIER=<已安装Runner的bundle ID去掉.xctrunner后缀> \
     -derivedDataPath <CodexDownloads下的独立派生目录> \
     CODE_SIGNING_REQUIRED=YES CODE_SIGNING_ALLOWED=YES \
     CLANG_STATIC_ANALYZER_MODE=shallow build-for-testing -quiet
   ```

3. 用相同签名与构建目录启动 Runner 测试会话：

   ```sh
   xcodebuild -project <WebDriverAgent.xcodeproj> \
     -scheme WebDriverAgentRunner \
     -destination 'id=<iPhone-UDID>' \
     DEVELOPMENT_TEAM=<TeamID> CODE_SIGN_STYLE=Automatic \
     PRODUCT_BUNDLE_IDENTIFIER=<Runner bundle ID> \
     -derivedDataPath <同一派生目录> \
     CODE_SIGNING_REQUIRED=YES CODE_SIGNING_ALLOWED=YES \
     CLANG_STATIC_ANALYZER_MODE=shallow test-without-building -quiet
   ```

4. 从 `devicectl device info details` 的 CoreDevice 隧道地址访问 WDA（本次端口 8100）：

   ```sh
   curl -g 'http://[<tunnelIPv6>]:8100/status'
   ```

   必须看到 `ready: true`。随后向 `/session` POST W3C capabilities（平台 iOS、automationName XCUITest、目标 UDID、bundleId、`noReset: true`），再读取 `/session/<id>/source`。这次已成功返回 session，并在树中确认前台 App 为 Shadowrocket，读到 `Add`、`Config`、`Settings` 等控件。

5. 结束自动化后对 `/session/<id>` 发 DELETE 关闭会话。`test-without-building` 进程需保持运行；若运行入口会话被终止，WDA 会随 XCTest Runner 退出。

### 后续遇到类似问题的建议顺序

1. 先查 Mac USB 设备是否出现、配对状态、开发者模式和 `lockState`，而不是先依赖 iPhone 镜像。
2. 查设备上的 Runner bundle ID、Mac 的有效签名身份及 profile 的 TeamID / application identifier；签名必须彼此匹配。
3. 检查 Appium server `/status` 与 XCUITest 驱动安装状态；区分 Appium HTTP 服务正常和真机 WDA 会话已建立这两件事。
4. 对 iOS 18+ 检查 RemoteXPC 依赖和隧道；若原生模块因宿主架构或 Team ID 限制不可加载，可使用本次验证过的 Xcode `build-for-testing` + `test-without-building` + CoreDevice 隧道路径。
5. 不以 `devicectl launch` 成功作为 WDA 可用证据。实际验证以 WDA `/status` 的 `ready: true`、成功创建 session、读取到目标 App 的 source/截图为准。
6. 完成后删除 WDA 会话，保持设备和项目凭据安全。测试账号密码和验证码按项目授权可保存在本机 Recorder；订阅 URL/节点内容或完整设备敏感标识仍不得记录。

### WDA 真机签名过期时的处理约定

- 后续真机任务若发现 WDA Runner 的签名或 provisioning profile 已过期、无法启动，Codex 应在已授权的 Mac 和已配对设备上自动重新签名并安装/启动 WDA，然后继续原任务，无需再次询问用户。
- 重新签名前重新核对设备 UDID、已安装 Runner 的 bundle ID、Xcode 登录团队及当前有效 provisioning profile；使用匹配的 Personal Team、Runner bundle ID 和签名方式执行 `build-for-testing`，再以同一派生目录和签名参数执行 `test-without-building`。
- 启动后通过 CoreDevice 隧道检查 WDA `/status` 的 `ready: true`，创建自动化会话并读取目标界面，确认控制能力恢复后再继续任务；完成后删除 WDA 会话。
- 签名/安装或启动需要新的设备持有人确认、凭据不可用，或当前签名账户无法生成有效 profile 时，先完成可自主执行的诊断，再仅请求解除该具体阻塞所需的最小操作。
- 不在仓库、普通文档或日志中保存密码、验证码、profile 私钥或敏感设备标识。Personal Team provisioning profile 通常有时效限制；以设备和 Xcode 当前状态为准，过期时按上述流程自动更新。

本次验证日期为 2026-12-11。Xcode/Appium 版本、CoreDevice 隧道地址、端口和签名材料会因设备与环境变化，复用时应重新探测，不要硬编码本次设备标识或隧道地址。

## 项目目标

评估能否用脚本编排手机 App、网页和文档中的重复操作。期望的操作可能包括切换 App、点击、输入、复制粘贴、刷新网页、完成网页转换后复制结果，以及向文档输入内容。实际任务的对象、顺序和触发方式尚未提供。

## 候选操作清单

以下都是对话中提到的操作类型，不代表已经确认要执行：

| 区域 | 用户提到的操作 | 尚未明确的部分 |
| --- | --- | --- |
| 手机 App | 打开或切换 App、点击界面、输入文本、在 App 间复制粘贴 | 手机系统和型号、目标 App、页面与元素、具体顺序 |
| 网页 | 刷新、点击、等待页面处理、复制内容、点击确认 | 网页地址、页面状态标志、确认操作的含义与结果 |
| Google 登录与 2FA | 登录时输入账号信息；用户有对应的 2FA 网页转换流程，希望转换完成后复制结果并填入验证页面 | 登录发生在手机 App、手机浏览器还是电脑浏览器；转换页地址、操作方法、结果读取方式和目标输入框 |
| 文档 | 在文档中输入或粘贴内容 | 文档类型、编辑器、文件位置、内容来源与保存要求 |
| 整体流程 | 将多个上述步骤串接，并判断是否完成 | 一次性还是重复运行、失败后的暂停和恢复方式、哪些确认步骤可自动提交 |

## 候选执行架构

先根据实际目标位置选择驱动，再由一段 Python 或 Node.js 总控脚本编排；不要先假设所有步骤都要通过远控Pro完成。

| 执行位置 | 候选工具 | 适用范围和条件 |
| --- | --- | --- |
| 电脑浏览器 | Playwright | 适合按页面元素执行刷新、点击、等待、读取和填入文本。可用于 2FA 转换网页；应等待页面明确显示转换完成后再读取结果。若 Google 登录页也在电脑浏览器，可评估在同一网页流程中粘贴和提交。 |
| iPhone 原生 App | Appium + XCUITest + WebDriverAgent | 可编写脚本操作真机 App。标准真机环境通常需要 Mac、Xcode、Appium，并完成设备信任和 WebDriverAgent 配置。Windows 非 macOS 主机方案有限，不能按普通 Windows 脚本直接控制 iPhone。 |
| iPhone 快捷动作 | Apple「快捷指令」 | 适合 App 已暴露的快捷指令动作、系统操作和可用自动化触发器；不能当作跨所有 App 的通用点击脚本。 |
| Android 原生 App（仅在设备确认是 Android 后） | ADB、Appium UiAutomator2、scrcpy | ADB/Appium 可用于自动化交互，scrcpy 可用于镜像、电脑端操作和复制粘贴；手机需要授权连接。当前尚未确认连接设备是 Android。 |
| Windows 桌面应用 | Power Automate Desktop 或应用/文档接口 | 可用于 Windows 界面控件操作；若目标文档有稳定接口，优先评估直接写文档而非模拟鼠标输入。 |
| 任务编排 | Python 或 Node.js | 负责按确认后的步骤调用网页、手机和桌面驱动，并检查每步结果。对页面定位优先使用可访问名称、标签或 DOM 元素；坐标点击只作必要的后备方式。 |

## 当前电脑检查结果

- 工作目录为 `D:\work\workspace\Vinted`，当前工作区尚未发现业务代码。
- 当前执行主机就是 `macdeMacBook-Pro.local`；iPhone、Xcode、WDA 任务直接使用本机环境，无需切换远程项目。
- 此前在 Windows 上检测到一台 iPhone 11（iOS 18.5）并通过 USB 读取设备信息；该手机是否连接到 Mac 尚未确认。
- Windows 上发现远控Pro 3.15.6。检查时应用列出两台设备，但都显示“设备已锁定”，因此没有验证手机画面、App 切换或点击是否可用。
- 当前 Windows 已安装 Apple Mobile Device 驱动、Appium 3 和 XCUITest 驱动；但 iPhone 上尚未检测到 WDA，因此尚未验证实际 UI 点击或 App 切换。
- Windows 上两次尝试为 iOS 18.5 设备建立 Appium RemoteXPC 通道均未成功；一次停在 IPv6 `Tentative`，另一次因 `ENETUNREACH` 退出。Mac 侧设备连接与 WDA 状态尚未检查。
- 尚未确认远控Pro是否提供自动化 API、命令行接口，或是否只支持应用界面中的人工控制。

## 实施前需确认

1. 要使用哪一台手机；它是 iPhone 还是 Android，型号和系统版本是什么？
2. Google 登录和 2FA 验证最终是在手机 App、手机浏览器还是电脑浏览器中完成？
3. 2FA 转换流程具体在哪个网页运行？转换完成时页面会出现什么可识别结果？
4. 需要操作哪些 App、网站和文档？各步骤的期望结果是什么？
5. 哪些“确认”按钮只是继续页面流程，哪些会提交内容、发送消息或改变外部状态？
6. 流程是手动启动一次，还是需要重复或定时运行？失败时要暂停在哪里？
7. 若目标是 iPhone 原生 App，先使用已连接的 Mac 执行机准备 WDA；确认测试 iPhone 是否也连接到 Mac，或确定由哪台主机负责安装和运行 WDA。

## 后续实现准则

- 用户确认具体流程之前，只维护候选操作清单，不按假设执行完整任务。
- 先分别验证网页驱动和手机驱动，再组合流程；每步需要有明确的成功判断和失败暂停方式。
- 用户的 2FA 网页转换结果应只在转换完成后读取并传递到用户指定的验证输入框。转换页、取值方式和提交条件待确认。
- 项目测试账号密码和验证码按根目录 `AGENTS.md` 的授权可写入本机测试记录；Mac、Apple 等本机/设备账号凭据以及 2FA 秘钥、恢复码和转换源数据按各自规则处理。
- 用户确认前，不解锁设备、不登录账号、不安装手机端组件，也不提交会改变外部状态的操作。

## 测试记录自动入库

- 项目中的每次测试/能力验证开始时，用 `db.client.Recorder` 建立一条 `test_runs` 记录；上下文退出自动写入最终状态。
- 将关键设备连接、打开目标 App、登录页面检查、结果判定等动作分别放进 `run.step(...)`，记录耗时、状态和错误详情。
- 设备/驱动/系统版本可放在环境与设备记录或 `metadata_json` 中；测试账号密码和验证码按项目授权记录，原始诊断截图不遮蔽或隐藏测试信息。
- 写脚本时，从仓库根目录导入 `from db.client import Recorder`；Mac 本机默认使用本地服务，线上端点可配置 `VINTED_TEST_DB_URL`。
- 测试完成后核实 `GET /runs/{id}` 与 `GET /steps?run_id=...` 中的运行和步骤结果。

## 自优化闭环

- 闭环名称、命令、选路规则、成熟冻结和回归解冻规则见 [自优化闭环](self-optimizing-loop.md)。
- 不把单次测试记录直接视为“学习完成”。候选路线要按设备、iOS、App 和驱动版本分组，样本不足时标为 provisional。
- WLAN、卸载/安装、Google 登录已有独立动作脚本。其余任务也应采用独立任务名；不得由编排层串联。各任务单独记录和验证，跨任务数据只作为显式输入传递。
- 完整无人值守是最终方向。系统先尝试所有已有授权且符合服务规则的恢复方法；无法通过授权恢复的身份验证必须保留现场，等待最小持有人动作并支持续跑。

## 已确认的独立任务定义（2026-12-14，2026-12-15 更新；2026-12-19 增加 3.1）

各任务的名称、边界、腾讯文档字段映射和动作细节以根目录 `AGENTS.md` 为准。以下编号只用于识别任务，不表示执行顺序或依赖：

1. `vinted.reinstall` — 确认 Wi-Fi 已连接、关闭 Shadowrocket 代理，从官方商店重装 Vinted；安装完成后关闭 Wi-Fi，并核验 Vinted 仍已安装。
2. `environment.refresh` — 开启 Shadowrocket 代理、刷新 IP，并在 AMG 执行“一键新机”。
3. `vinted.google_register` — 按本次显式输入执行 Google/Vinted 注册，并将建议用户名写回该行“店铺名”；不设置或修改店铺密码。
3.1. `vinted.safari_register` — 与任务 3 相同的本地工作簿与写回规则，唯一差异是在 Safari 隐身模式完成注册；滑块/语音验证按 [Vinted验证](Vinted验证.md) 由脚本处理。
4. `vinted.password_number` — 对本次显式指定账号设置 Vinted 店铺密码并写回同一行“店铺密码”，随后按 C 列上一条有效编号的末尾数字自增 1 写入“AD/手机编号”，复制此编号并将 AMG 当前唯一核验的选中备份重命名为此编号；任一前置条件或后置核验失败时停止。

Vinted 人机验证（滑块 / 语音）的问题记录与已定方案见 [Vinted验证](Vinted验证.md)。

每项任务独立定义结果检查、失败/阻塞状态和恢复点；执行或重试某项不会自动执行其他项。共享外部状态须在每次调用时重新核验。根据 2026-12-15 用户授权，注册任务可直接勾选承诺性条款；Vinted 店铺密码只由 Task 4 设置、写回并按授权记录，范围以根目录 `AGENTS.md` 为准。

`environment.refresh` 的独立入口为 `python3 -m vinted_automation action environment.refresh --wda-url <WDA隧道地址> --udid <iPhone-UDID> --device-id <CoreDevice-ID>`。它逐项开启并核验 Shadowrocket 唯一代理开关。网页控制台启动时，macOS TCC 不允许 LaunchAgent 子进程读取 Chrome 辅助功能树，因此第 4 步会在控制台显示本机核验面板：操作人切换到已打开的授权 IP 页面，确认刷新前页面已可刷新（若有倒计时，等归零并记录等待秒数），重载后核对“链接有效”“IP 已更换”和恰好两个不同 IPv6，再提交回执。回执经一次性任务令牌绑定，Recorder 只保存页面状态、地址数量和倒计时秒数，不保存 IP 值或授权 URL query；未收到回执会在 10 分钟后失败并说明原因。独立 CLI 的 Apple Events/AX 路线仍受本机 TCC 权限限制。通过核验后，任务等待 AMG 的精确“一键新机”语义控件成为唯一可见元素（最多 25 秒），仅在可见后点击一次；若仍不可见则记录数量、可见性、父控件和框位置并停止，不使用坐标点击。备份后置条件通过 AMG 本地官方 API 读取当前备份身份，并等待它从操作前身份发生变化；不再根据无障碍树当前暴露的可见单元格数量推断总记录数。页面未匹配、IP 后置条件不满足、控件不唯一/不可见、或当前备份身份无法读取/变化时失败停止。此动作会改变网络出口并触发 AMG 新机状态，调用前需确保是预期的独立任务。脚本验收可用 `python3 -m unittest discover -s tests -p test_environment_refresh.py -v`；mock 验收不触发真机或浏览器操作。

## 已确认执行物料与界面定位（2026-12-14）

- 腾讯文档桌面端已打开工作簿 `YT-UK-隐身器`，窗口显示名称中的额外空格可归一化；bundle ID 为 `com.tencent.mac.tdappdesktop`。这些是 legacy UI 入口信息；Task 3 的目标已改为下文指定的本地 XLSX 副本。应用内查找唯一命中“店铺名”“店铺密码”（各 1/1）。本地副本 C2 表头为“AD/手机编号”，该字段末尾数字自然加一后的完整值用于 Task 4 写回及后续 AMG 当前备份重命名。
- 本次 iPhone 11 全量 App 清单（`devicectl --include-all-apps`）确认 Shadowrocket `com.liguangming.Shadowrocket`、AMG `com.superdev.AMG`、Vinted `lt.manodrabuziai.fr` 已安装；本次系统为 iOS 18.5。
- Shadowrocket 主屏只有一个 `XCUIElementTypeSwitch`，框 `(323,118,51,32)`，当前 value 为 `0`（关闭）；界面控制为唯一代理开关。AMG 主屏“备份记录”框 `(16,226,119,21)`、“一键新机”框 `(16,306,116,21)`。这些是 414×896 pt 下 WDA 参考点，后续脚本优先以语义唯一的无障碍控件定位，点位变化时不盲点。本次仅观察，未切换代理、点击“一键新机”或修改备份。
- AMG“备份记录”入口原有 8 条记录且无文字标注当前记录。用户确认“一键新机”完成后新备份会处于选中状态；按用户授权只触发一次后列表增至 9 条。无障碍树未暴露选中属性，未左滑或重命名任何备份，也未重复触发新机。正式编排把“一键新机后选中的新备份”作为当前记录判据；若脚本无法验证选中态，需暂停重命名。
- 用户确认 Chrome 当前打开的 `rotate.changeip.cloud` 标签、路径 `/backend/api_v1/proxy/change-ip` 就是 IP 刷新入口。query 参数是授权秘密，脚本不得硬编码/记录/输出完整 URL；运行时匹配并复用已打开标签，在流程明确到达 IP 刷新步骤时再触发。
- 默认值和可覆盖的文档名、应用 bundle ID、控制语义与安全规则集中于 `vinted_automation/workflow_config.py`，避免后续执行时重新猜测入口。编号字段定位为“工作表1”C2，表头“AD/手机编号”，末尾数字递增后的完整值用于 Task 4 写回及 AMG 当前备份重命名。

## 2026-12-16 Task 3 registration route v17 implementation

- `vinted_automation/actions/google_signup.py` has a distinct register intent. Registration defaults to the first eligible row in the configured local workbook, with a mailbox/password and blank `店铺名`/`店铺密码`; `--account-index` selects the nth eligible row. It reads only the selected row's mailbox password, auxiliary email, and 2FA value in memory, and maps the Vinted result back to that exact local row. Per project authorization, test account passwords and verification codes may be recorded locally.
- Google authentication follows the three authorized outcomes already specified for Task 3: (1) if Google accepts the sign-in without an extra challenge, verify the OAuth continuation and proceed; (2) if the live page offers recovery email, select that option and enter the selected local workbook row's “辅助邮箱”; if Google then sends a mailbox code, use the authorized test source; (3) if the live page offers authenticator 2FA and that row has a key/`otpauth` value, select the option, send the value to the already-open BaseToolbox 2FA page, and enter the unique current six-digit result. At an ownership checkpoint, inspect the live choices and select “Try another way” first when available. A generic Google sign-in rejection alone does not skip recovery/2FA inspection. If a route is absent from the page or its required row value is blank, record that fact and continue only with another currently offered, authorized route. Unsupported or ambiguous methods stop without guessing. Authorized test account passwords and verification codes may be recorded; OTP keys remain outside this permission.
- When Vinted presents a suggested username, preserve it and write it to `店铺名` for the selected Google account row. Task 3 ends after registration reaches the signed-in profile/home and that username writeback is verified. Task 4 independently opens the Vinted password settings, generates and copies an 8-character password containing letters, numbers and a special character, confirms the change succeeded, writes it to `店铺密码`, then increments the trailing number from the previous valid C-column value and writes `AD/手机编号` in that same row. If the previous value is absent or its suffix cannot be parsed safely, stop without guessing. Task 3 never sets or changes the shop password. Per the user's testing authorization, test account passwords and verification codes may be included in local Recorder evidence; diagnostic screenshots remain unmasked.
- Optional notification permission is declined and recognized non-legal onboarding continues. Under the user's standing project authorization, accept Vinted legal terms automatically. Identify the current terms page and acceptance control from the live UI, then adapt the locator to the observed page using semantic accessibility labels, control type/state, the localized text, and (when needed) a fresh screenshot/OCR or alternate accessibility path. Validate the chosen control against the page context before clicking, then verify the page advances. A changed layout or first locator miss must trigger diagnosis and another page-specific locator strategy instead of an immediate pause; stop only after the available authorized recognition paths have been tried and the acceptance control still cannot be distinguished safely. Record the detected page category, strategy, and outcome without storing page text or screenshots containing secrets.
- Task 3's canonical document is the local workbook copy `~/CodexData/CodexDownloads/YT-UK-隐身器-task3-local.xlsx`, worksheet “工作表1”; it is distinct from the open Tencent Docs cloud workbook. Its path is configurable at runtime through `VINTED_TENCENT_XLSX_PATH`. Task 3 account selection and registration-field writeback must use this same local file and fail closed if it is missing or invalid. The legacy Tencent Docs UI writer is not the Task 3 target.
- A live browser-page check in Chrome confirmed the row rule against the open `工作表1`: row 3 has both shop fields filled and is skipped; row 4 has both blank and has mailbox plus mailbox password, so account index 1 resolves to row 4. Only cell-presence and email-format booleans were recorded; credential contents were not retained. The visible selection was restored to the non-sensitive A2 header.
- The registration reader and writeback use the configured local `.xlsx` path by default; they read the configured worksheet with Python's standard library, validate the expected headers, and select only rows with mailbox credentials and blank shop-name/shop-password cells. Task 3 writes only the suggested username to the selected row's `店铺名` after registration and reads it back. Task 4 handles password setup separately for an explicitly selected row: generate and copy an 8-character password containing letters, numbers and a special character, verify Vinted accepted it, then write it to `店铺密码`. Immediately afterward, increment the trailing number of the previous valid C-column value and write it into this row; stop if it cannot be parsed safely. Before each write, verify the selected row and protect against conflicting values. The writer sets mode `0600` and reads back for verification. Selected credential values stay in memory except the explicitly authorized Vinted shop password. Store the workbook outside the repository with restrictive file permissions. `VINTED_TENCENT_XLSX_PATH` overrides the default local copy path; an absent or invalid target must fail closed. No Tencent Docs MCP integration is in use.
- Login tasks may still use `temporary-file` (0600 and valid only for 24 hours) or the documented preliminary-test Google account from Keychain (`--google-account-source preliminary-keychain`). Task 3 defaults to `--google-account-source local-workbook`; the older `tencent-docs` value remains a compatibility alias but resolves to the same configured local XLSX. Recorder labels the canonical source as `configured_local_workbook`. Task 3 writes the suggested username only. Task 4 handles password changes independently and writes the password after success; its configurable local workbook path is `VINTED_TENCENT_XLSX_PATH`. `VINTED_TENCENT_DOC_NAME` remains for legacy Tencent Docs UI actions outside this task's target.
- Invocation: `python3 -m vinted_automation action vinted.google_register --account-index 1 --wda-url <WDA隧道地址> --udid <iPhone-UDID> --device-id <CoreDevice-ID>`. Acceptance remains provisional until the selected row is registered, the matching cells in the configured local workbook read back correctly, and Recorder's run and steps are verified.
- Task 4 invocation: `python3 -m vinted_automation action vinted.password_number --account-row 4 --wda-url <WDA隧道地址> --udid <iPhone-UDID> --device-id <CoreDevice-ID>`. The row is explicit and independent of Task 3. The loopback task console exposes Task 3 account-index selection and Task 4 row selection; both actions keep separate Recorder runs.

## 2026-12-17 Task 3 provider-aware email registration

- Task 3 now chooses its registration provider from the selected local workbook email domain. `gmail.com` and `googlemail.com` keep the existing Google OAuth route. Other domains use Vinted's separate “Continue with email” route; this does not replace or alter the Google route. The WDA session preserves Vinted on cold start and waits up to 60 seconds for the registration screen before reporting a missing entry.
- On the email route, the script fills the selected row's mailbox address and password, generates a random username, saves that username in the existing row-bound 0600 checkpoint, checks every visible Vinted registration checkbox (including the newsletter option) as the user explicitly instructed, verifies the entered values in memory, and presses Continue. A retry/resume reuses the saved username for the same row/account instead of generating another one. Successful completion still writes the username to `店铺名`; Task 3 does not modify `店铺密码` after registration.
- Live Task 3 run `76bdc21d-f7d1-4dd3-ac16-c2b306c30fa2` used the separate email route for the selected non-Google mailbox, entered the generated username and workbook credentials, checked both visible registration boxes, and pressed Continue. Vinted then presented a human-verification slider. At the user's request, the unique “Retry the verification” control was clicked in Recorder run `edbdf79d-a1de-40a6-bedf-ccaea0b94d09`; the challenge remains visible. No CAPTCHA was solved automatically. The random username remains in its row-bound checkpoint and will be reused when the authorized challenge is completed.
- The initial Google-provider run `e2d4e72a-935b-491d-b05a-7455b4dfd4f3` showed that the non-Google mailbox was rejected by Google (“Couldn't find this account”). The route split addresses that provider mismatch. The subsequent launch race was also corrected by preserving the running Vinted app and polling for a semantic registration control instead of failing on the startup splash.
- Regression checks cover Google-domain retention, non-Google routing, and exact email-form identification in `tests/test_task3_registration_routes.py`. The current live run remains blocked only at Vinted's human-verification challenge; after the holder completes that challenge, resume Task 3 against the same explicit workbook row so the saved username is written back and verified.

### 2026-12-16 iPhone 11 live registration diagnostics

- Live run `a3d2187e-4ec3-44d8-a5bd-61b01604d7cb` confirmed the registration entry and Google handoff, then failed because the Google account chooser showed no accessible email field. The follow-up WDA run confirmed the chooser and, through offline OCR, a unique “Use another account” control. Route v7 added that page-specific fallback.
- Live run `169aebeb-ba39-4d53-bae8-041e364c9cb0` reached the authorized Google account and password submission, then exposed a Google identity check. The initial classifier mistook Google's legal footer for Vinted terms. A terms diagnostic screenshot (stored outside the repository with mode `0600`) showed the Google “Verify it’s you” page and available account verification choices; no screenshot or page text was written to Recorder.
- Route v8 added transient OCR classification for Google verification and excluded Google authentication surfaces from Vinted terms detection. Run `75dcba0a-9d13-4c37-81dd-4307a033a11e` followed the documented “Try another way” choice and exposed recovery methods, but the recovery input was not uniquely available through WDA accessibility. The run stopped at `Google identity verification`; no code was guessed or entered.
- The live runs revealed that OCR TSV `width` and `height` are word-box dimensions, not screenshot dimensions. Route v9 now derives the tap ratios from the PNG header. Route v10 also ignores hidden Google input nodes when deciding whether an email field is available and stops at the verification-method page if no visible input or unique option can be located.
- Earlier real-device route v9 resume run `d430c7dd-477b-4446-9f2a-9efd30c6b68a` confirmed a Google verification checkpoint and retained the active page in the WDA session. Subsequent WDA inspection showed the accessibility tree does not expose a unique recovery option or input.
- The route v12 update was informed by run `bfe023b6-8da6-473a-8abb-974366de2d63` and revalidation run `6761274e-4f89-4350-9260-bdf2d3039137`. The latter confirmed the configured local XLSX exists and account index 1 resolves to row 4, and detected a Google authorization surface without a classifiable challenge or unique recovery option. The v12 real-device resume run `4d860df9-7f14-4e65-8d4c-a4ab8330647e` passed WDA setup, local workbook selection, and checkpoint inspection, then stopped as `Unclassified Google authorization checkpoint`. Recorder now names the configured local workbook explicitly and stores only category/cue booleans. Postcondition run `5ac81ee7-d507-42cd-b6f7-65665248c5ae` verified both Vinted fields in row 4 remain blank because the workflow correctly stopped before registration/writeback. Regression verification run `e02a6e85-9995-4628-9301-e07234205fd4` confirms module compilation, all 11 local workbook row-selection/writeback tests, and `git diff --check` pass. Task 3 remains incomplete until the account holder clears Google's checkpoint and registration plus both local field writebacks are verified.
- Route v13 added an on-device screenshot OCR fallback using Apple Vision when both the Google WebView accessibility tree and Tesseract leave the page unclassified. Run `80d97aa8-82cc-42f9-b95c-b176f407f655` confirmed Vision executed and recognized 21 text lines, but none matched known verification or recovery cues. Route v14 identified a generic Google error page (`36be4ddc-b32f-4d6a-abfe-f899d3d42509`), prompting v15 to separate secure-browser rejection, sign-in rejection, temporary error, and retry-later categories. Run `3b7270fd-9043-4861-a5b7-aa3650c04a30` classified a Google sign-in rejection and found one “Try again” control, but its flow stopped before completing the documented alternate-method scan. v16 expanded method classification, then live run `61a8a777-2c08-407a-8cf6-f1b05e70feb7` showed that accessibility can call the page an identity checkpoint while Vision reports the Google email form. A WDA-only read of the live screen confirmed the email-form cue (`cbde2ce4-0945-4128-bf2b-f7216c819483`). v17 therefore scans the live screen for verification methods even when accessibility already recognizes a challenge, prioritizes Vision-confirmed email/password checkpoint resumption, and allows re-entry of only the already selected workbook account if Google returned to its credential form. The three authorized branches remain: direct success; selected-row recovery email; and selected-row TOTP through the open BaseToolbox converter. v17 records only availability flags and unique-control counts/positions; screenshot bytes and recognized text stay in memory. CAPTCHA remains a holder-action stop and is never solved automatically. A transient “Something went wrong” may be retried only once via one exact Vision-recognized “Try again” control.

- v17 real-device runs `91794f53-f9d2-4858-882f-09a609c3d04c`, `9c3ed9e8-0c22-4aa7-902c-270cbde9bf02`, and `bf0119c1-3aa0-4720-880b-0de47816a40a` used WDA direct and the configured local row. Each reached Google's “Try another way” branch and exposed a recovery-email cue plus an authenticator cue via the accessibility tree. The selected row has an auxiliary email but no TOTP value. Google did not expose a uniquely identifiable recovery-email input after the cue; the screen returned to a generic sign-in rejection with one “Try again” control. A single navigation retry returned to email entry without credentials, followed by another authorized credential submission; no further repeated submissions were made. v17 is not yet accepted: the app is left at Google’s rejection page, Vinted registration has not completed, and neither workbook field was changed. The live results motivated v17's stale-tree polling and unique static-text option fallback, and the follow-up guard now requires an actually selected recovery option or a visible recovery input before entering the auxiliary email.
- v18 addresses the mismatch in those live records: the accessibility tree retained hidden recovery/authenticator strings on Google's rejection page, while Vision saw no verification methods. Method availability and “Try another way” classification now use visible accessibility labels only, excluding hidden nodes and input values. A redacted WDA check `4ab1e86d-e40a-4a92-a41b-9c9bea374780` confirmed the phone was on a generic Google sign-in rejection page, with one “Try again” control and no visible email, recovery, or authenticator path. v18 live resume run `761b88d1-398a-43da-869a-4b8a63cc1267` correctly classified that page as a Google sign-in rejection without re-entering credentials. No further credential submission was made. Workbook audit `5584d058-403d-4230-a3f3-ab0e2b98919c` confirmed the same local row remains eligible, has auxiliary email, has no TOTP value, and both Vinted shop fields remain blank. The v18 synthetic visibility check plus compilation and all 11 local workbook tests passed in Recorder run `0079b6a8-b67e-4a78-9952-e153d1992afb`; Task 3 still needs Google to present a live authorized verification method before registration can continue.

## 2026-12-15 Task 3 local workbook row-selection verification

- The pre-existing Downloads workbook did not match the previously checked live-sheet row occupancy, so the currently open target document was exported as a fresh `.xlsx` copy to the user's `CodexDownloads` directory. The export is outside the repository and has mode `0600` because it contains account credentials.
- With the configured local path, the production `read_registration_account(1)` function validated the worksheet and all six headers, skipped the occupied row 3, and selected eligible row 4. The revalidation run `ede248ed-f520-46bf-9148-2e2eeb89aeb8` recorded `recovery_email_available=true` and `authenticator_secret_available=false` for that row; values were not printed or recorded. Thus this account can use the auxiliary-email route if Google offers it, but cannot use the TOTP route unless the selected row is later explicitly changed.
- The local writer targets that same configured file for later registration field updates. Selection has been verified against the real workbook; writeback behavior and conflict protection are validated with synthetic workbook fixtures only. Recorder run `14783412-ce3f-4ea5-bade-2fb297c52f58` passed the real-file row check, 11 parser/writeback tests, Python compilation, and diff validation. Earlier run `0f115616-f952-4999-a477-8886a2fff207` recorded the export and row-selection check.
- This acceptance does not claim a completed Google sign-in or Vinted registration. Full registration remains provisional until the selected account completes the authorized flow and its matching local workbook cells read back correctly.

## 技术参考

- [Playwright 定位器](https://playwright.dev/docs/api/class-locator)
- [Appium XCUITest 系统要求](https://appium.github.io/appium-xcuitest-driver/latest/installation/requirements/)
- [Appium iOS 真机准备](https://appium.github.io/appium-xcuitest-driver/latest/device-preparation/)
- [Appium 非 macOS 主机说明](https://appium.github.io/appium-xcuitest-driver/latest/guides/non-macos-hosts/)
- [Apple 快捷指令自动化](https://support.apple.com/guide/shortcuts/add-automations-apdfbdbd7123/ios)
- [scrcpy 官方项目](https://github.com/Genymobile/scrcpy)
- [Microsoft Power Automate 桌面自动化](https://learn.microsoft.com/en-us/power-automate/desktop-flows/desktop-automation)

## 2026-12-16 Task 3 live registration and resumable username writeback v31

- WDA 真机直连实测完成 Google 辅助邮箱验证、授权页继续、Vinted 建议用户名选择、两个表单选项、用户明确指示的通知允许、隐私弹窗“接受所有”及新手页关闭；随后在 Vinted 已登录主页确认注册状态。选中的账号是本地工作簿第 5 行。用户复制的建议用户名已写入 E5“店铺名”并读回核验；独立 Recorder 回填运行 `4ce95ca6-e3b8-4c37-a5c1-89fbf72d4708` 通过。工作簿权限修正为 `0600`。
- v31 在选择建议用户名后将其原样保存到本机 `~/CodexData/vinted-automation/task3-checkpoints/`，文件权限 `0600`、目录权限 `0700`；只保存工作表行号、用户名、账号邮箱的 SHA-256 绑定值和时间戳。恢复时必须显式提供同一 `--account-row`，检查账号绑定、权限与 24 小时有效期；写回并读回成功后删除检查点。该机制允许从注册已完成、Vinted 已在主页的状态继续回填，不再要求从用户名表单重新开始。由于对应行已填写店铺名，恢复命令需包含 `--resume-registration --account-row 5`。
- 目标验证 Recorder `95c0eb25-dc3c-4e6e-9246-9c9619cdf09e` 通过，4 个步骤均通过：显式加载已完成的第 5 行、检查点写入/恢复、错误账号绑定与过期检查点拒绝、`0600` 权限、缺少 `--account-row` 时 CLI 安全拒绝以及清理。随后 WDA 真机运行 `92e15aba-e1c2-483d-8945-aeda86d3872f` 以 `--resume-registration --account-row 5` 从 Vinted 主页恢复检查点、幂等回写并清除检查点，11 个步骤全部通过；验证 E5 保持一致、店铺密码仍空白、检查点已删除。该实测验证了已完成主页的恢复路径，没有重复注册或提交账号。Python 编译和 `git diff --check` 通过。

## 2026-12-16 Task 4 live password and number maintenance v5

- 用户显式指定工作表第 5 行后，预检确认该行已有店铺名、店铺密码为空，C2 表头映射正确，上一条有效编号可安全自增。WDA 直连在 Profile 页面确认显示的账号名称与第 5 行匹配。
- 实测发现旧脚本把“店铺密码”非空当作 Task 4 前置条件，无法处理 Task 3 刚注册、尚未设置店铺密码的正常账号。现允许该字段为空或已有值，仍由本次新密码写入并读回确认；未修改独立 Task 3 行选择规则。
- Vinted 无障碍树没有暴露 Profile 头像区域中的用户名。v5 现对 Profile 当前截图使用本机离线 Tesseract，要求恰好一行与所选行“店铺名”一致后才进入 Security；正常识别过程只在内存处理 OCR 正文和截图，不写入 Recorder 或文件。若发生失败，仍按项目规则保存并提供未经遮蔽的诊断截图。实测还发现 Settings 控件标签带有 `Action needed` 后缀，定位器现在仅在单个可见 Button 的标签以唯一目标名开头时允许匹配。Task 4 创建 WDA 会话时保留当前 Vinted 会话，并等待 Profile 控件最多 60 秒，覆盖启动/渲染延迟。
- `vinted.password_number-v5` 真机运行 `05657c3e-fbd7-41ca-92e0-355fe18c547a` 通过，10 个步骤全部通过：账号身份核验、密码生成并复制、Vinted 页面确认密码修改成功、密码写回第 5 行以及编号写回。独立读回确认密码符合 8 位字母/数字/特殊字符规则且剪贴板与单元格相同（未输出密码）、C5 等于上一条有效编号自增结果、XLSX 权限为 `0600`。失败诊断截图保存在 CodexData 证据目录，原图已随测试结果提供给用户。

## 2026-12-16 Task 4 AMG rename integration v6

- 用户决定取消独立任务五：Task 4 在编号写回核验后，将同一编号复制到剪贴板，打开 AMG，并把唯一核验的当前选中备份重命名为该编号。流程先核对 WDA 选中记录与 AMG 官方本地 API 返回的名称，再检查重名；改名后重新载入列表并核验当前记录名称及记录数量。
- AMG 子步骤现处于 Task 4 同一个 Recorder run；独立 `amg.backup.rename` 调用入口和优化注册项已移除。控制台显示四个任务，Task 4 明确包含 AMG 重命名。该集成版本做了编译、CLI 注册表和部署核验；没有为测试集成而再次修改已设置的店铺密码，也没有据此声称本次 Task 4+AMG 真机端到端已通过。

## 2026-12-18 Task 3 live password-field locator v35

- The reported WDA lookup failure came from the iOS password visibility toggle changing the same named password control between `XCUIElementTypeSecureTextField` and `XCUIElementTypeTextField`. An interrupted attempt can leave the password revealed, so a retry that only searched for the secure-field class failed before completing the form. Task 3 now reacquires visible named controls from the current accessibility tree with an exact XPath; it recognizes both password control classes and hides a retained revealed field before re-entry.
- The connected iPhone 11 locator verification run `6f3c1a9a-37c6-4547-a58e-ec53541edee2` passed for the username, email, and password controls without reading their values. The Task 3 regression suite, including secure/revealed password class coverage, passed in Recorder run `d37478e3-af0d-4fbf-ad20-9459a9437e6b`; syntax verification passed in `563a488f-0339-4842-a8b3-7d084a74e7aa`.
- The v35 web-console run `a03b24b8-70fc-4b37-ba85-2e75760052ab` passed form filling and submission on the iPhone, then stopped at Vinted's human-verification slider. The original diagnostic screenshot is stored outside the repository at `~/CodexData/vinted-automation/evidence/blocked-a03b24b8-70fc-4b37-ba85-2e75760052ab.png`. The selected account's username checkpoint is retained for resume; Task 3 remains incomplete until the account holder completes the challenge, registration reaches a verified Vinted home/profile, and the local workbook writeback is read back. This single partial run does not mark the action mature or frozen.
