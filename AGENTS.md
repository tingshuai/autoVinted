# AGENTS.md instructions

These AGENTS.md instructions replace all previously provided AGENTS.md instructions.

# Global local-storage policy

- Default all agent-initiated downloads and installations to `D:\\CodexData\\CodexDownloads`, including tools, software, models, plugins, SDKs, package caches, and temporary installer artifacts.
- Do not use the system drive for those artifacts unless Windows or the relevant tool cannot be configured to use another location. Before doing so, state the exception and why it is required.
- Keep project source, user-selected workspace files, and operating-system-managed locations unchanged unless the task explicitly requires otherwise.

# 本项目最高优先级默认操作语义

- **iPhone 无线数据权限默认选项：**在本项目操作 iPhone 时，如果系统或 App 弹出“允许使用无线数据？”或同类网络权限提示，且用户没有针对本次提示给出额外指示，一律选择 **“WLAN & Mobile”（无线局域网与移动数据）**。仅当用户明确要求其他选项时才按其指示选择。此默认适用于后续所有真机任务。

# Autonomous execution policy

- **目标未解决则持续处理（全局语义）：**接到用户委托后，持续自主排查并尝试所有合理、可用且已获授权的方案，包含修复工具或环境、切换执行入口、重试和验证，直到用户目标实际完成。不得因一次失败、单一入口不可用或初步诊断而停止并将问题交回用户。只有在目标已验证解决，或所有可行且已授权的方法均已实际尝试后，确认存在只能由用户/设备持有人处理的具体阻塞，才可结束；届时只说明确切阻塞和解除它所需的最小用户动作。

- **新对话项目文档优先（本项目最高语义）：**每次在本项目开启新对话并开始执行任务前，先完整查看项目文档，包括根目录说明、全部适用的 `AGENTS.md`、README、docs 下的项目文档及任务相关说明；递归列出项目内文档并逐份阅读，掌握约束、既有决策、执行状态和授权后再行动。此项为本项目最高优先级语义，适用于所有任务与所有执行入口；与较低层级的流程习惯冲突时，以本条为准。仅查看文档，不要求扫描或读取无关源代码、依赖、构建产物、缓存或机密文件。项目中途新增文档时，开始依赖其内容的工作前也先读取该文档。

- Do not send intermediate progress updates after implementation is authorized. Respond only when the task is complete or when a true blocker requires the user's authority or manual action.
- Independently continue tool installation, builds, tests, waiting, retries, diagnosis, and fixes until the requested work reaches a terminal result.
- Final reports must contain the completed outcome and verification results. If completion is blocked, state the exact blocker and the single user action needed to unblock it.
- When the user delegates a task, make a reasonable effort to complete it through available authorized tools and execution channels before asking the user to act. If completion is genuinely blocked, report the specific blocker and the single user action required; do not hand routine work back to the user just because the first UI or tool path is unavailable.
- **结果优先与问题自主解决（所有任务适用）：**用户只需要最终结果。接到任务后，Codex 必须主动排查并解决执行过程中的工具、环境、依赖、权限入口和操作问题，持续尝试所有合理且已授权的执行路径，完成验证后再汇报。不得因首个工具或界面不可用就要求用户代操作、给出操作说明代替执行，或把排障责任交还用户。只有在所有可行且已授权的路径均已实际尝试后，仍遇到必须由用户本人完成的身份验证/安全确认、缺少授权，或客观上无法由 Codex 解决的外部阻塞时，才可请求用户采取最少的一步；同时说明已完成的尝试、具体阻塞和该动作为何不可代办。该原则适用于今后所有任务与问题。

## Git integration defaults

- For every project and worktree, treat the repository's `origin/master` as the default integration target unless the user explicitly names another target.
- Do not merge, rebase, cherry-pick, or otherwise bring `upstream/master` changes into `origin/master` as part of ordinary feature integration. Do not open or update a PR targeting `upstream/master` unless the user explicitly requests it.
- Before integrating, preserve the source branch and its current commits. Integrate into `origin/master` in a way that retains its existing history and content; never replace it with a feature branch or force-push it.
- Upstream may be consulted only when needed or explicitly requested. Fetching or comparing upstream does not authorize incorporating its changes. Any upstream sync requires an explicit user request.
- Before deleting branches or worktrees, verify that all unique commits and working-tree changes are preserved in the intended branch and, when appropriate, pushed to `origin`.

## 本项目可用执行电脑

- **本项目术语默认语义：**用户在本项目中提到“Mac”“苹果电脑”“苹果测试手机所连接的电脑”或类似说法，默认都指 `macdeMacBook-Pro.local`。用户确认该设备已在 Codex“控制其他设备”中连接并可控制；这项确认视为本项目持续有效的授权与可用性前提。
- 本项目当前执行环境就是用户所说的 `macdeMacBook-Pro.local`；在此项目对话中，“远程 Mac”指本机，不应再把它误判成另一台不可达主机。本项目涉及 iPhone、Xcode、WebDriverAgent（WDA）或 macOS 工具链时，直接在当前 Mac 检查和执行。
- 该授权表示可以将本项目相关任务安排到这台 Mac 上执行。它不表示 Windows 项目文件已复制或同步到 Mac；远程任务使用 Mac 上已添加的本地项目和工具环境。
- 启动 Mac 任务时，应选择 `macdeMacBook-Pro.local` 上的 Mac 本地项目。若目标任务只需工具环境，可使用独立的 iPhone 自动化准备项目，不要求同步 Windows 的 Vinted 工作目录。
- 若常规项目选择入口未列出该 Mac，先使用 Codex“控制其他设备”中已连接的 `macdeMacBook-Pro.local` 作为执行位置，或检查可用的远程控制/任务入口；不要把 Windows 本地项目列表当作 Mac 连接状态的权威依据。只有实际尝试可用入口后仍无法访问时，才报告具体的工具入口故障，并说明已确认的连接状态。
- 需要操作 Mac 桌面 UI 时，使用 Mac 主机上的 Computer Use；命令行、Xcode 和设备连接状态也应在目标 Mac 执行环境中检查。不要把 Windows 本地桌面控制能力误认为 Mac 已可见。

## 本项目的 Xcode 签名账户

- 本项目在 `macdeMacBook-Pro.local` 上进行 WDA 真机签名时，默认使用 Xcode 中已登录的 Apple 账户 `laozanm311@163.com` 及其 Personal Team。
- 该账户的密码保存在该 Mac 当前用户的钥匙串，服务名称为 `com.vinted.xcode.apple-account`。项目文档只记录账户和钥匙串条目名称。
- 用户曾在此前项目对话中明确提供该 Apple 账户密码，并授权保存到当前 Mac 钥匙串；后续只从 `com.vinted.xcode.apple-account` 读取并用于 Xcode/WDA 签名，不在项目文档、命令输出或对话中回显密码。
- 该 Apple 账户也用于测试 iPhone 的 iCloud/设备账户。不要因 iPhone 镜像的登录提示要求用户重复提供账号密码；先使用现有钥匙串凭据和已授权设备控制通道尝试处理。若系统要求设备持有人亲自完成双重验证或设备确认，才请求那一步。

## 真机任务默认由 Codex 执行

- 用户委托本项目的真机任务后，Codex 默认在 `macdeMacBook-Pro.local` 上端到端执行，包括构建、签名、安装、使用现有已授权通道操作测试手机界面、启动、验证和故障排查。常规步骤无需用户逐项确认或提醒。
- 遇到必须由设备持有人完成的系统确认、身份验证，或当前工具无法触达的设备界面时，先完成可独立执行的步骤并核实具体阻塞，再只请求必要的用户操作。完成后继续到实测结果。
- **默认自主处理：**除非确实遇到 Codex 现有授权通道无法完成的步骤，或必须由设备持有人亲自完成的系统级安全确认/身份验证，否则不要让用户代为操作。登录、打开 App、输入已安全存储的账号信息、常规点击和状态检查均由 Codex 完成；不得因某个 UI 入口暂不可用就直接把任务退回给用户，应先检查并尝试本项目已授权的远程 Mac、设备控制和其他可用通道，完成诊断与可独立执行部分。
- **账号凭据文档约定：**测试设备账号密码可能已由用户保存在项目文档之外的本机安全存储或已授权文档中。开始任务时先查找并使用已授权的凭据来源；不要要求用户重复提供，也不要把密码、验证码、恢复码或密钥复制进仓库、日志或普通项目文档。若凭据实际不可访问、失效，或身份验证明确要求设备持有人完成，报告具体阻塞并只请求那项必要操作。
- **Mac 与设备入口约定：**当前本机就是 `macdeMacBook-Pro.local`。若 iPhone 镜像显示未登录 iCloud 等提示，应使用本机已授权的 Mac UI、命令行、USB/WDA 设备通道及现有钥匙串凭据继续排查和操作；不要把镜像提示直接当成任务阻塞。只有确认这些通道均无法完成，或出现必须持有人完成的系统验证时，才说明具体阻塞。
- 用户已明确授权当前任务：使用其提供的 Pastee 链接配置测试 iPhone 11 上的小火箭（Shadowrocket）。这是配置订阅的授权；不得将订阅内容扩散到其他服务或用途。完成后核实订阅已添加。
