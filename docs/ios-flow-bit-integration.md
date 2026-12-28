# iOS流程：供 AutoVinted-bit 集成的交接说明

本文件是 bit 版项目窗口的集成入口。**iOS流程** 是 `vinted_automation/ios_flow.py` 中的稳定名称，不是一个会自动串行运行的总任务。三个已验收的动作仍须由用户分别启动：`vinted.reinstall`、`environment.refresh`、`vinted.google_register`。本仓库的 `codex/windows-ios-automation` 是实现和真机验证来源；bit 仓库在本次整理中保持只读。

## 已验证范围

- Windows、单台 USB 配对的 iPhone 11、iOS 18.5、已签名安装的 WDA、Appium/XCUITest 与 RemoteXPC。
- 英国站 Outlook/Hotmail 的 Vinted App 邮箱注册：提交表单、完成滑块、等待原生邮箱页、读取本次请求后的心蓝验证码、填码、等待“添加手机号”页、写回店铺名与“待验证手机号”。
- 账号 13 从三项独立任务顺序实测通过。任务三 Recorder `9f6a550b-4ae8-41d0-9e9b-a1c8bde81e50` 的 21 步全部通过；账号 `registration_state=confirmed`、`shop_status=待验证手机号`，店铺名及邮箱验证时间均有值。源码基线为提交 `8415e00`，桌面包 0.1.44。其他语言虽有识别规则，未逐一真机验收。
- 首次取不到码的重发分支已在 iOS 代码中实现并做单元测试；本轮新账号的完整成功路径走的是首次自动取码。账号 11 未收到新邮件，仍为“待复核”，不能作为重发成功的验收证据。

## bit 版现有所有者

| 能力 | bit 仓库中的现有入口 | 集成决定 |
| --- | --- | --- |
| TXT/CSV/LOG 导入、账号 ID、凭据和来源分组 | `desktop_app/src-electron/email-import.ts`、`shared.ts`、`main.ts` | 保留 bit 的导入和 PostgreSQL `email_accounts`，不迁入 iOS 的 SQLite 账号库。 |
| 心蓝连接、账号同步、取码 | `bhmailer-api.ts`、`adapters.ts` 的 `XinlanMailbox`、`email-verification.ts` | 保留 bit 的心蓝连接和凭据；iOS 执行器请求验证码时由 bit 的取码服务响应。传入本次验证码请求时间，仍核对邮箱、发件人、收件人和邮件时间。 |
| 网络配置、刷新冷却、占用 | `network-config.ts`、`ip-refresh.ts`、`account-locks.ts`、`main.ts` | 由 bit 分配与 iPhone 代理相符的配置，并与已有任务共用账号、配置占用规则。iOS 任务二仅执行手机代理及 AMG 动作，并接收 bit 后台刷新回执。 |
| 状态与 Recorder | `registration-result.ts`、`registration-eligibility.ts`、`recorder-service.ts` | bit 负责最终事务写回及队列收尾；iOS 子进程上报真机步骤和证据。不能同时向 bit 与 iOS 两套业务库写同一账号。 |

bit 仓库位于 `D:\work\workspace\VintedDesktop`。上述文件路径均相对于该仓库；本说明中的其余路径相对于本仓库。

## iOS流程需要带入的执行层

| 用途 | 本仓库源码 |
| --- | --- |
| 独立动作调度与 Recorder | `vinted_automation/runner.py`、`ios_flow.py`、`versioning.py` |
| 真机连接、会话和系统版本保护 | `wda_bootstrap.py`、`windows_wda_host.mjs`、`windows_usb_inventory.cjs`、`wda.py`、`ios_version_guard.py` |
| Vinted 重装、环境更新、注册 | `actions/reinstall.py`、`actions/environment_refresh.py`、`actions/google_signup.py` |
| 滑块、邮箱页、手机号页 | `actions/human_verification.py`、`actions/mailbox_verification.py`、`actions/mailbox_code_provider.py` 及其调用的本机 OCR 模块 |
| 当前独立桌面端的绑定实现，仅供改造参考 | `desktop_account.py`、`desktop_mail.py`、`desktop_bridge.py`、`desktop_store.py` |

打包时应携带这些模块的递归 Python 依赖、`db/client.py`、本机 OCR/设备工具与 Windows 嵌入 Python。以 iOS 版 `desktop_app/package.json` 和 `scripts/bundle-python.cjs` 为依赖清单参考；bit 版 `scripts/bundle-windows-python.cjs` 需要扩展，而不能仅复制一个注册脚本。**不要**把 iOS 版 Electron 窗口、`business.sqlite3`、`xinlan.dat`、本机测试账号或密钥复制进 bit 安装包。

## 建议的进程边界

bit 主进程继续拥有账号、心蓝、网络配置、队列和 Recorder；另启一个任务级 Python 子进程运行 iOS 真机动作。通过本机进程管道传递结构化消息，禁止把邮箱密码、OAuth 令牌、心蓝签名或刷新链接放进命令行参数、日志及源码。此管道是**集成时待实现的接口**，当前 iOS 版 `desktop_bridge.py` 仍连接其独立 SQLite 业务库，不能直接指向 bit 的 PostgreSQL。

1. **开始请求**：`action`（上述独立动作之一）、bit 的 `country_code` 与账号 `id`、指定 iPhone 的稳定 ID、已分配网络配置 ID、任务 ID。注册时 bit 查出本账号邮箱及必要凭据，确认账号可注册或是同一已提交注册的续跑；禁止按 iOS 独立库的 `account_id + 2` 推导 bit 行号。
2. **执行中事件**：iOS 子进程上报 Recorder 运行 ID、步骤、滑块/邮箱/手机号页面类别、首次提交时间、重发时间、验证码读取请求及设备状态。bit 的心蓝服务按本次请求时间取码后，只向该任务子进程返回验证码；过期、邮箱不符或多码时不提交。bit 的刷新服务只向已分配配置的任务返回刷新回执。
3. **提交检查点**：Vinted 表单一经提交，bit 立即持久化 `registration_attempt`、`registration_submitted_at` 与“已提交、结果待核实”的事实，供崩溃恢复判断；同一账号不得因子进程退出而重新提交。建议用户名保存为与账号 ID 绑定的检查点。
4. **完成回执**：只有 iOS 真机同时识别手机号安全页的标题/原生视图与可见操作按钮，并持有同一账号的用户名检查点，才回传 `email_verified_phone_pending`、用户名、邮箱验证已完成及 Recorder ID。bit 在一个事务中写 `shop_name`、`shop_status=待验证手机号`、`registration_confirmed=true`、`verification_email_completed=true`。复用 `registrationFieldPatch` 的状态语义；不在任务三设置店铺密码。
5. **失败/未知**：携带实际页面类别、Recorder ID 和原始诊断截图路径。邮件无新码、页面无法归类、设备或 Recorder 中断时保留“待复核”及已提交事实；不把失败写成“未注册”，不自动重复提交。

bit 的 Recorder 服务在安装包中使用随机本机端口和访问密钥，当前 Python `db.client.Recorder` 只支持 URL。集成时必须让 iOS 子进程通过 bit 主进程的 Recorder IPC 写入，或为 Python 客户端提供受控的本机端点与访问密钥；不能直接沿用 iOS 版的 `recorder.sqlite3`。bit 的 `email_accounts.fields` 为 JSONB，iOS 独立库为 SQLite 两列状态与时间字段，以上映射需在 bit 侧事务中实现。

## 真机与队列约束

- 三个动作分别显示、调用和记录；bit 工作台不得因启动注册而隐式运行重装或环境更新。每项开始前核验 iPhone、iOS 版本、隧道与 WDA。只有所有真机任务空闲时才重启共享隧道。禁止触发 iOS 系统更新。
- 每台手机、账号、网络配置同一时刻最多运行一项任务；bit 的 BitBrowser 窗口锁和 iPhone 设备锁需要在同一调度层仲裁。iOS 任务不得创建/接管 BitBrowser 窗口或 CDP 会话。
- 目前真机验收只覆盖单台 iPhone 11 的英国站。其他设备、国家与页面语言应在明确页面分类和独立 Recorder 验收后再开放。

## bit 项目窗口的落地验收

1. 先用 bit 的既有导入和心蓝连接，核实一条**新的** Outlook/Hotmail 账号，确认来源分组与同一账号 ID；iOS 业务库不出现该账号的新副本。
2. 从 bit 工作台分别执行三项 iOS 动作，观察账号、设备、配置锁与 Recorder 均在同一外壳显示；bit 版网页流程仍可独立运行。
3. 真机任务三通过滑块后，核对自动取码来源、邮箱与请求时间，提交后在“添加手机号”页结束；bit 业务库同时写入店铺名、`待验证手机号` 和邮箱验证完成标志。
4. 断开取码、延迟页面与重启 Worker 的回归应证明不会误标完成或重复提交；用原账号的已提交检查点续跑。
5. 最后核对 bit 安装包内 Python/iOS 依赖、同一 Recorder 的运行与步骤、安装后重启读回、iOS 版本不变，并保留 bit 分支原有网页流程回归。

本次只整理 iOS 源码命名和交接边界，**尚未修改 bit 仓库或声称 bit 外壳已完成集成**。未来在 bit 项目窗口按此文件实现适配时，应从具体模块复制/导入需要的代码，不合并两个产品分支历史。
