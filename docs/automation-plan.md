# 自动化范围与执行环境

**状态：方案梳理中。** 本文供后续项目对话参考，记录用户提到的操作类型和候选执行环境。它不是已确认的操作流程、实施计划或具体任务授权。开始实现前，需要先与用户确认目标设备、具体步骤和成功条件。

## 已确认的执行约定

- 当前本机就是项目约定中的 `macdeMacBook-Pro.local`。用户委托具体真机或账号任务后，Codex 应直接在本机和已授权设备通道上自主完成构建、登录、操作与验证。常规步骤不要交由用户代操作。
- 先查找并使用用户已授权、已安全保存的凭据来源，不重复索取凭据；密码、验证码、恢复码和密钥不得记录在仓库、普通文档或日志中。
- 只有在 Codex 确认现有工具无法触达、凭据不可用/失效，或系统明确要求设备持有人亲自完成安全确认/身份验证时，才请求用户采取必要动作。请求前先完成独立可做的步骤并说明具体阻塞。
- 单一入口失败不代表目标设备不可用。尤其本地 iPhone 镜像的 iCloud 提示，应促使 Codex 检查本机命令行、USB/WDA 和钥匙串凭据，而非立即中止任务。
- 项目此前已记录 Xcode Apple 账户 `laozanm311@163.com`；密码由用户授权保存在本机钥匙串 `com.vinted.xcode.apple-account`。使用时只从钥匙串取用，不写入文档、日志或输出；不要再次向用户索要。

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
- 不把密码、2FA 秘钥、恢复码或转换源数据写入项目文档、日志或源码。若未来需要保存登录状态或机密，应另行选择本机安全存储方式。
- 用户确认前，不解锁设备、不登录账号、不安装手机端组件，也不提交会改变外部状态的操作。

## 技术参考

- [Playwright 定位器](https://playwright.dev/docs/api/class-locator)
- [Appium XCUITest 系统要求](https://appium.github.io/appium-xcuitest-driver/latest/installation/requirements/)
- [Appium iOS 真机准备](https://appium.github.io/appium-xcuitest-driver/latest/device-preparation/)
- [Appium 非 macOS 主机说明](https://appium.github.io/appium-xcuitest-driver/latest/guides/non-macos-hosts/)
- [Apple 快捷指令自动化](https://support.apple.com/guide/shortcuts/add-automations-apdfbdbd7123/ios)
- [scrcpy 官方项目](https://github.com/Genymobile/scrcpy)
- [Microsoft Power Automate 桌面自动化](https://learn.microsoft.com/en-us/power-automate/desktop-flows/desktop-automation)
