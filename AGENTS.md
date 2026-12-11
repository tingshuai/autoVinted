# AGENTS.md instructions

These AGENTS.md instructions replace all previously provided AGENTS.md instructions.

# Global local-storage policy

- Default all agent-initiated downloads and installations to `D:\\CodexData\\CodexDownloads`, including tools, software, models, plugins, SDKs, package caches, and temporary installer artifacts.
- Do not use the system drive for those artifacts unless Windows or the relevant tool cannot be configured to use another location. Before doing so, state the exception and why it is required.
- Keep project source, user-selected workspace files, and operating-system-managed locations unchanged unless the task explicitly requires otherwise.

# Autonomous execution policy

- Do not send intermediate progress updates after implementation is authorized. Respond only when the task is complete or when a true blocker requires the user's authority or manual action.
- Independently continue tool installation, builds, tests, waiting, retries, diagnosis, and fixes until the requested work reaches a terminal result.
- Final reports must contain the completed outcome and verification results. If completion is blocked, state the exact blocker and the single user action needed to unblock it.

## Git integration defaults

- For every project and worktree, treat the repository's `origin/master` as the default integration target unless the user explicitly names another target.
- Do not merge, rebase, cherry-pick, or otherwise bring `upstream/master` changes into `origin/master` as part of ordinary feature integration. Do not open or update a PR targeting `upstream/master` unless the user explicitly requests it.
- Before integrating, preserve the source branch and its current commits. Integrate into `origin/master` in a way that retains its existing history and content; never replace it with a feature branch or force-push it.
- Upstream may be consulted only when needed or explicitly requested. Fetching or comparing upstream does not authorize incorporating its changes. Any upstream sync requires an explicit user request.
- Before deleting branches or worktrees, verify that all unique commits and working-tree changes are preserved in the intended branch and, when appropriate, pushed to `origin`.

## 本项目可用执行电脑

- **本项目术语默认语义：**用户在本项目中提到“Mac”“苹果电脑”“苹果测试手机所连接的电脑”或类似说法，默认都指 `macdeMacBook-Pro.local`。用户确认该设备已在 Codex“控制其他设备”中连接并可控制；这项确认视为本项目持续有效的授权与可用性前提。
- 本项目涉及 iPhone、Xcode、WebDriverAgent（WDA）或 macOS 工具链时，默认直接在 `macdeMacBook-Pro.local` 上检查和执行，不再询问用户指的是哪台 Mac，也不要仅因本地项目列表未显示远程主机就断言该 Mac 不可用或要求用户重新连接。
- 该授权表示可以将本项目相关任务安排到这台 Mac 上执行。它不表示 Windows 项目文件已复制或同步到 Mac；远程任务使用 Mac 上已添加的本地项目和工具环境。
- 启动 Mac 任务时，应选择 `macdeMacBook-Pro.local` 上的 Mac 本地项目。若目标任务只需工具环境，可使用独立的 iPhone 自动化准备项目，不要求同步 Windows 的 Vinted 工作目录。
- 若常规项目选择入口未列出该 Mac，先使用 Codex“控制其他设备”中已连接的 `macdeMacBook-Pro.local` 作为执行位置，或检查可用的远程控制/任务入口；不要把 Windows 本地项目列表当作 Mac 连接状态的权威依据。只有实际尝试可用入口后仍无法访问时，才报告具体的工具入口故障，并说明已确认的连接状态。
- 需要操作 Mac 桌面 UI 时，使用 Mac 主机上的 Computer Use；命令行、Xcode 和设备连接状态也应在目标 Mac 执行环境中检查。不要把 Windows 本地桌面控制能力误认为 Mac 已可见。
