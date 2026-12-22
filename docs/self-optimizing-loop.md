# Vinted 动作自优化闭环

## 名称与入口

闭环名称：**Vinted 动作自优化闭环**。

用户说“启动这个循环”或“启动 Vinted 动作自优化闭环”时，按本文件启动一次优化轮次。优化器每轮只选择并运行一个独立任务，不将任务串联成端到端流程；任务边界以根目录 `AGENTS.md` 为准。

## 目标闭环

```text
历史测试记录
      ↓
按环境归一化并评估候选路线
      ↓
选择最佳已验证路线或最有价值的安全探索路线
      ↓
运行版本化的动作脚本并断言后置条件
      ↓
Recorder 写回运行、步骤、耗时和脱敏结果
      ↓
比较成功率、失败原因和耗时，保留或回滚候选改动
      ↓
连续稳定的动作冻结；环境变化或回归时解冻
```

数据库现有 `/metrics` 汇总计数和耗时，但不能独自完成路线选择。闭环还需用明确的 `action_id`、`strategy_id`、脚本版本、运行环境、样本数、连续成功数和失败类别关联记录。旧记录缺少路线标识时，只作为弱基线，不假装能从中区分多个实现。

## 路线选择

每个动作的候选路线都必须记录：前置条件、操作、后置条件、脚本版本、设备/系统/驱动范围、风险级别和是否可回滚。候选路线依次按以下规则选择：

1. 排除违反安全约束、前置条件不满足或未在当前环境验证的路线。
2. 优先选择在相同设备和系统组合中成功率更高、没有未解决回归的路线。
3. 成功率相当时，选择中位耗时更低、重试更少的路线；平均耗时不能掩盖离群值。
4. 样本不足时保留当前最佳已知路线，并选择影响最小、信息增益最高的探索动作；不把不确定性表述为已优化。
5. 任何候选脚本修改都要经对应动作验证。验证未通过或安全不变量退化时，自动回退到上一个已知版本。

## 成熟与冻结

同一设备型号、iOS 主版本、目标 App 和驱动组合下，默认连续 5 次成功、无回归、无未解决阻塞，才将动作标记为 `mature/frozen`。成熟动作不参与常规探索，仍执行必要的前置和后置断言。以下情况自动解冻：设备/系统/App/驱动升级、脚本或定位策略变化、连续失败、结果与预期不一致，或用户要求重新优化。成熟状态和解冻原因进入数据库记录与本机状态文件。

## 当前动作注册表

| 动作 | 当前最佳已知路线 | 当前状态 | 成熟条件 |
| --- | --- | --- | --- |
| WLAN 关闭并重新开启 | `wda-settings-accessibility-v2`（优先）；`wda-settings-xpath-v1`（候选） | provisional；自优化闭环已实际执行 AX 路线 1 次通过，XPath 路线尚未实测 | 同一环境连续 5 次完整通过 |
| `environment.refresh` | `wda-chrome-amg-v1`：精确 host/path 复用现有授权标签；控制台显示 token 绑定的 IP 页面核验面板，WDA 执行 Shadowrocket 与 AMG 操作 | 因回执链路变更转为 provisional；新版本尚无匹配样本 | 新版本同环境连续 5 次完整通过后再冻结 |
| 卸载并安装 Vinted | `devicectl-appstore-v10`：Wi-Fi 连接检查 → 关闭 Shadowrocket 代理 → 全量清单核对 → 卸载 → 官方 App Store 页面下载 → 全量清单核验 → 关闭 Wi-Fi 并复核安装状态 | provisional；2026-12-15 iPhone 11 / iOS 18.5 完整验收通过 1 次 | 同一环境连续 5 次完整通过 |
| Vinted Google 注册/登录 | Vinted 内 Google OAuth 官方流程，明确记录登录/注册选择及验证分支 | blocked/provisional；首次测试到 Google 账号所有权检查 | 只在授权验证方式可用后累计成功；不绕过验证 |
| `vinted.safari_register`（任务 3.1） | Safari 隐身模式注册；滑块优先、音频兜底见 [Vinted验证](Vinted验证.md) | provisional；脚本已落地，真机端到端尚未验收 | 同环境连续 5 次完整通过；验证失败时停在原页 |

Task 2 的旧版 `556eb9bba11cbe9f` 曾达到连续 6 次通过；后续脚本修改产生新摘要后，旧样本不能用于证明新版本成熟。最新 `d1acf08102d87f31` 已取得同设备、同系统和同驱动下的 5 次连续网页端完整成功，并按门槛冻结；其他动作状态见上表。也没有足够备选路线支持“最快”结论。

## 2026-12-17 Task 2 修复与冻结

- `environment.refresh` 的原始失败和修复过程、运行证据及最终脚本版本见 [Task 2 真机验收记录](environment-refresh-acceptance-2026-12-15.md)。
- 同一环境与脚本摘要下，连续 6 次完整真机运行均为 8/8 步通过：`a356ad58-1eb1-42d4-a02e-3f79c64767b0`、`28c20d9c-278c-4a36-a6c3-919e2381e5e3`、`4d0978ea-20d8-44ef-9593-24b0ede3aa88`、`77acb2ad-9478-4d47-85bc-823a47607402`、`2cc7a7ae-4524-4c9c-af7a-f3b6f783e3c8`、`37ccaaa1-6b50-4d2a-860a-4e9ff7852419`。最后一次由控制台 UI 启动，实际页面显示 `运行结束：成功`。
- Recorder 审计 `0c6f8018-949f-4737-b6e9-23b7ef83359f` 确认该路线 6 次通过、0 次失败/阻塞，按本文件默认门槛标记为 `mature/frozen`，并将状态写入本机优化器状态文件。脚本、定位策略或环境变化后需解冻复测。

## 2026-12-18 Task 2 再次回归与版本解冻

- 控制台旧版本 `556eb9bba11cbe9f` 的 3 次失败（`af641e74-cf89-4ee1-b2a9-c9efd4d72c36`、`22f84b0d-a74c-41a2-b66b-6208163d3329`、`c4b51f20-7342-4c86-bce8-c2bd8c8eec86`）都在 Chrome 页面的 AX 读取阶段中止，代理检查成功、AMG 未触发。错误是 `authorized_page_not_accessible`；调查发现静态读取紧跟在标签激活之后，遗漏 macOS AX 窗口/网页区域异步出现的时间窗口。
- 针对性 Recorder 验证 `49324ad9-4916-47ce-9c8c-dfd7bf8ccefe`：13 项回归、Swift AX 辅助程序及差异空白检查通过。部署版本 `5f54e087440767e3` 的两次 iPhone 11 真机运行 `c81f2ebd-1a03-4740-afdb-95d8659810e7`、`e4ca6df3-a59c-4cf7-ac7d-f4cde5d46e7b` 均 8/8 步通过。第二次按页面冷却指示安全等待 246 秒，没有重复发刷新请求。
- 更改版本后将 Task 2 从 `mature/frozen` 解冻为 `provisional`。当前版本只有两个匹配样本，状态文件同步为 2 次通过、0 次失败/阻塞；还需 3 次同环境完整成功才可冻结。

## 2026-12-18 Task 2 网页端验收与冻结

- macOS TCC 未向 LaunchAgent 启动的 Chrome 验证进程授予辅助功能读取权限（错误码 `-25211`），导致网页控制台 Task 2 在 Chrome 页面检查处失败。网页端改用 token 绑定的本机 Computer Use 回执：只有在刷新前页面明确可刷新、刷新后页面满足成功条件时，动作脚本才继续进入 AMG。回执不包含授权 URL 或 IPv6 原值；IP 步骤单独记录刷新前的就绪核验与刷新后的页面状态。
- iPhone 11 连接恢复后，最终版本 `d1acf08102d87f31` 连续 5 次由网页控制台按钮启动的完整真机 Task 2 均为 8/8 步通过：`1e78bff6-aeca-428d-acbf-547cbcc1f143`、`b238de33-15e8-4725-b5c8-4340e0acc13c`、`182b2e1a-c188-4697-899f-108341f5f243`、`62053537-c1de-4e6e-b895-0fb578dd5ca8`、`7954adf2-dec0-4ad7-aec1-a3eebb5b08c4`。五次均确认链接有效、IP 已更换、恰好两个不同 IPv6、AMG 控件唯一、只触发一次且当前备份身份改变，最终代理保持开启。
- 验收审计 Recorder `6cd78c70-df12-4611-b98a-37c0430d93db` 验证了五条运行的版本、环境指纹、步骤及后置条件；结果为 5 次通过、0 次失败、0 次阻塞，中位总耗时 91,687 ms。优化器本机状态已更新为 `mature/frozen`。
- 先前网页运行 `992dfe2c-46b9-4ac1-be07-bfb45b821197` 因 USB/CoreDevice 将 iPhone 11 标记为 `unavailable`，在设备发现阶段阻断；未刷新 IP、未执行 AMG，也未纳入最终连续五次序列。重新连接后已从最终版本重新开始并通过五次。
- 最终动作摘要 `d1acf08102d87f31` 已同步至 `~/CodexData/vinted-webconsole/app`，源代码与部署副本一致；`127.0.0.1:8766/health` 返回正常。

## 第一轮闭环结果

- 2026-12-12 完成一轮实际闭环，父级运行 ID：`01a0ff06-04d6-4b02-9fc9-080427e59acc`。
- 根据历史 WLAN 失败/重连数据、Google 挑战阻塞和卸载风险，选择了影响较低的 WLAN 脚本作为探索动作。
- 实际执行 iOS 设置页关闭 WLAN、确认开关为关闭、重新开启并确认开关恢复；返回设置总览后确认网络已连接。动作结果为 `passed`，同环境显式样本 1 次，耗时约 26.9 秒。
- 该动作仍是 provisional；尚未达到连续 5 次通过，也没有动作达到成熟冻结。
- 第一版脚本中的 WDA `launch` 路由收到 404。根据失败步骤将启动方式改为在 WDA session 中指定目标 App，并用同一设备复测通过；失败和修复后的结果都保留在 Recorder 数据中。

## 动作脚本与命令

每项任务都有稳定名称，并独立调用、版本化、验证和记录。编号只用于区分任务，不表示运行顺序或依赖；某项任务完成、失败或重试，不会自动改变其他任务状态。跨任务结果必须作为显式输入提供。

| 任务名 | 独立目标 |
| --- | --- |
| `vinted.reinstall` | 开启并连接 Wi-Fi、关闭代理，从官方商店重装 Vinted，完成后关闭 Wi-Fi |
| `environment.refresh` | 开启代理、刷新 IP，并在 AMG 执行“一键新机” |
| `vinted.google_register` | 按本次显式输入完成 Google/Vinted 注册 |
| `vinted.password_number` | 对显式指定账号维护 Vinted 密码，将上一条有效 AD/手机编号末尾自增 1 写入本行，并将 AMG 当前唯一核验的选中备份重命名为该编号 |

已确认的设备与界面资源由 `vinted_automation/workflow_config.py` 集中提供。Task 3 默认以本地副本 `~/CodexData/CodexDownloads/YT-UK-隐身器-task3-local.xlsx` 的“工作表1”为目标；路径可用 `VINTED_TENCENT_XLSX_PATH` 覆盖。Task 3 不应自动读写当前打开的腾讯文档云端副本。`VINTED_TENCENT_DOC_NAME` 只用于其他仍需腾讯文档 UI 的任务。IP 刷新入口按浏览器标签 host/path 匹配并复用，不存储带授权 query 的 URL。所有定位都优先无障碍语义，WDA 点位只用于已核验的同屏布局参考。AMG 当前备份按用户确认以“一键新机后处于选中态的新记录”识别；当前 UI 无障碍树未暴露选中态，程序未能核实时必须暂停改名。腾讯文档 C2=`AD/手机编号`，用于 Task 4 自增及后续 AMG 备份改名；截图中“AP”是笔误。

动作实现位于 `vinted_automation/actions/`，通过共享的 WDA 客户端操作 iPhone；路线选择与报告位于 `vinted_automation/optimizer.py`。每个动作自建独立 Recorder 运行记录，优化轮次另建父级记录并通过 `cycle:<run-id>` 关联单个所选动作运行；不得在一轮中串行启动多个任务。AMG 当前备份重命名已并入 `vinted.password_number`，不再有独立任务入口。

- `python3 -m vinted_automation loop --once --wda-url <CoreDevice-tunnel-url> --udid <Xcode-device-UDID> --device-id <CoreDevice-ID>`：分析历史记录，选择一个尚未成熟且影响较小的动作，执行并写回本轮指标。
- `python3 -m vinted_automation action wlan.toggle ...`：只运行 WLAN 独立动作。
- `python3 -m vinted_automation action vinted.reinstall ...`：运行卸载重装动作；清除 Vinted App 本地数据是此动作的预期目的，不做备份或保留。该动作不会删除 Vinted 云端账号或云端数据。
- `python3 -m vinted_automation action vinted.google_signup ... --account-index 1`：使用本机 0600 临时账号文件中指定的测试账号，仅走官方 OAuth 和已授权恢复方式。

WDA 会话由脚本创建并在结束时删除；WDA Runner 与 CoreDevice 隧道必须在运行命令前处于 ready 状态。每轮报告和成熟状态文件存放于 `~/CodexData/vinted-automation/`，权限为 `0600`，不提交到 Git。

## 无人值守与恢复

无人值守是最终目标。系统必须先主动检查设备连接、已授权钥匙串/密钥库凭据、同一账号已授权的恢复方式、网络状态和官方恢复页面；能通过既有授权方式完成时继续执行。服务要求账号持有人提供未授权信息或完成设备确认时，才暂停在准确页面，保留运行 ID、步骤位置和非秘密上下文，之后支持从检查点恢复。

不得猜测验证码、恢复邮箱/电话号码或恢复码，不得伪造身份、滥用恢复流程或绕过 Google、Apple、Vinted 的身份验证和安全检查。登录挑战不是自动修改登录状态的借口，绕过安全控制不作为候选路线。

用户于 2026-12-15 明确授权本项目 Vinted 流程遇到服务条款、合同或其他具法律约束力的勾选项时直接勾选并继续，无需再次询问。此授权仅适用于本项目这套流程。

## 凭据处理

用户于 2026-12-16 授权本项目测试账号密码和验证码可写入本机 Recorder，诊断截图可保留原始画面。该授权不涵盖 Mac、Apple 等设备账户、Cookie、令牌、恢复码、OTP 秘钥或完整 OAuth URL；这些仍按其独立规则保护。临时账号文件按专门规则处理，到期后删除。

## 第一轮运行报告模板

- 闭环名称和轮次 ID
- 输入数据范围、设备/OS/App/驱动范围及数据样本量
- 每个动作的候选路线、选中路线、通过/失败/阻塞数、中位耗时及置信状态
- 本轮脚本版本变化、验证结果和回滚情况
- 成熟冻结或回归解冻动作
- 需要持有人处理的具体阻塞；不要在报告中包含秘密

## 2026-12-12 等待策略优化与独立测试

- WLAN 切换改为轮询开关和连接状态，满足后置条件后立即继续；仍保留超时并断言连接状态。
- Vinted 官方商店重装路线为 `devicectl-appstore-v10`：先确保 Wi-Fi 开启，并在未连接时只尝试重连设备已保存的网络；若没有保存网络可连，不再卸载 Vinted。随后关闭 Shadowrocket 代理、核对完整应用清单、使用固定官方产品链接打开 Vinted 页面，并等待唯一、可见的商店动作按钮加载后再继续。若系统在页面状态切换期间自行完成安装，以全量应用清单确认后置条件；Apple 账户验证后保留系统管理的下载并继续按全量清单等待。系统确认界面不在 WDA 的应用无障碍树中时，仅在页面停滞后使用本机视觉识别确认官方 Vinted 安装按钮或已授权 Apple 账号密码页；图像与识别出的文字不写入文件或日志。账号密码只在内存中取用，保留商店密码保护。安装完成后通过 Settings 关闭 WLAN 并确认开关关闭，再用完整 App 清单核验 Vinted 仍已安装。历史 v9 运行 `8608cc2d-f44b-4caf-b76d-fe6dedaadd1d` 保留为旧路线记录；新 v10 的验收结果见下文。
- Google 动作现选择已有账号登录，检查首次无线数据权限、校验账号字段和显示密码后的输入值，并识别认证结果；仅在可信后置状态才报告登录成功。自动化已进入 Google 所有权验证及恢复邮箱页面，但完整 Vinted 登录尚未证明成功。不得把错误或识别不到的页面当作登录成功。
- 动作运行记录的 `flow_version` 包含动作脚本及共享驱动、视觉识别等依赖的摘要；路线成熟判断只计当前摘要与当前环境匹配的显式运行，旧版记录仅作历史参考。

## 2026-12-15 Task 1 脚本验收

- `vinted_automation/actions/reinstall.py` 的 `devicectl-appstore-v9` 完成真机端到端验收，父级验收运行 `56f32396-6c22-4800-bd71-2c3980b32233`，动作运行 `c4f684f1-c86f-4975-ab53-6a90095da243`；数据库核对 26 个动作步骤全部通过。
- 验收从 Vinted 已安装状态开始：Wi-Fi 连接已确认、Shadowrocket 代理关闭、全量清单确认原安装、卸载成功、通过固定官方产品链接确认 Vinted Limited 页面、按 App Store 系统流程完成安装并由全量清单确认 Vinted 26.49.0 已安装。全程没有进入 Vinted 登录或注册。

## 2026-12-15 Task 1 v10 验收

- `devicectl-appstore-v10` 已在 iPhone 11 / iOS 18.5 完成真机端到端验收。运行 ID：`c2e52dd1-e8c5-4a8c-b48a-9bf8553c6d95`；30 个步骤全部通过。
- 验收覆盖 App Store 下载完成、切换到 iOS Settings、进入 WLAN 设置、关闭 Wi-Fi、确认开关关闭，以及在 Wi-Fi 关闭后用完整 App 清单核验 Vinted 仍已安装。最终 Recorder 证据确认 `wifi_disabled_verified=true`、`installed_in_full_inventory=true`。

## 2026-12-22 Task 1 Windows Apple Account prompt recognition

- Windows Recorder run `a048a019-f1b4-4ab8-8349-2b5b8c619afc` reached the official Vinted listing and tapped Install. App Store then displayed its Apple Account transaction-password sheet. The run repeatedly classified the system overlay as unknown and ultimately failed with `Vinted did not appear in the full app inventory before timeout`; the original screenshot confirmed the Apple Account prompt.
- `offline_ocr.recognize_sheet` now tries the English Apple Account password classifier before multilingual OCR when that prompt is an allowed mode. This removes the expensive retry loop and lets the existing Windows flow stop as `holder_action_required` instead of waiting for an install timeout; Windows still does not read the Mac Keychain or enter the Apple password.
- The actual saved prompt screenshot now classifies as `authorized_password` in 0.31 seconds. The synthetic Windows OCR test covers the prompt classification, and both Windows OCR tests pass. This verifies the failure diagnosis and prompt handling; it does not claim the App Store authentication or reinstall completed.
- v10 当前同环境完整通过样本为 1 次，仍为 provisional；达到连续 5 次完整通过前不标记成熟。
- 失败步骤的 Recorder `error_message` 现在保存经秘密脱敏的异常详情，前端将详情紧跟在对应步骤后并以红色显示；终态到达时会重新读取步骤，避免最终失败仍显示为执行中。旧运行若只保存了通用脱敏占位内容，无法事后还原原始错误。
- v9 在当前设备与系统组合下只有 1 次完整通过，仍为 provisional；候选路线未达到连续 5 次成熟门槛。

## 2026-12-13 多语言与离线 OCR

- `vinted_automation/locales/eu_candidates.json` 按欧盟 24 种官方语言维护商店、登录、验证、网络权限和断网提示的**候选**文案。文案是待逐语言真机校验的候选，不能将目录覆盖率视为真实界面支持率；控件匹配严格要求唯一、可见的精确名称，不匹配或有歧义就停止。
- 优先使用原生控件和 macOS Vision；需要识别指定系统弹窗时可回退到本机 Tesseract 5.5.5，覆盖 24 种语言模型，无需联网或 AI 智能体。只允许已知操作类型，并对页面上下文、指定 Apple 账户、候选文案、位置和置信度进行检查；无法确认时返回 unknown。屏幕图像、OCR 正文及凭据不保存到日志或数据库。
- 离线环境位于 `~/CodexData/CodexDownloads/vinted-ocr/env`。`vinted_automation/native/install_offline_ocr.sh` 使用固定 micromamba 校验值与 `ocr-osx-64.lock` 重建 Intel Mac 环境；应用版本摘要包含 OCR 程序和语言模型哈希。切换 OCR 引擎、模型或候选文案会使旧样本不再用于新版本成熟判断。
- 每次自动化记录 WDA 的设备区域 locale，但它不等同于界面语言；无法识别的界面记录动作、区域和分类，并尝试用本机语言识别提供非权威提示（不保存页面文本）。实测加泰罗尼亚语可被高置信度误判为西班牙语，提示不能用于确认是否已支持或驱动点击。优化循环读取并汇总这些事件；如果本机有与真机系统版本相同的 iOS 模拟器资源，循环可自动检查 App Store 获取、安装及 Apple 媒体账号登录、始终要求密码四类标签，仅在资源覆盖增加、既有候选保留且未与其他动作冲突时原子更新候选目录，结果写入 Recorder。已从 Apple iOS 18.5 模拟器镜像只读提取相关资源并校验缓存；模拟器构建号为 22F77，不能假定与真机每个系统构建完全相同。自动更新只覆盖这四类系统资源，不会根据未知页面猜测 Google 验证或条款文案；脱敏记录也无法还原未知页面正文。
- 已使用本机 iOS 18.5 和 18.6 模拟器系统资源核对 App Store 获取与安装按钮，并以 iOS 18.5 资源核对 Apple 媒体账号登录和始终要求密码选项：20 种欧盟官方语言资源可用且相应文案均已纳入；爱沙尼亚语、爱尔兰语、拉脱维亚语、马耳他语的相应系统资源未找到，保留待验证候选。此核对不等同于各语言真机或各地区商店页面实测。
- 24 种语言的安装弹窗合成图和 48 张网络权限、Apple 账户弹窗合成图用于本机 OCR 组件验证。合成测试不证明 Apple、Google 或 Vinted 各地区真实页面文案正确，也不证明无人值守端到端流程完成。真实设备目前仅验证过英文界面；新增语言仍需该环境实测。
- 登录或系统弹窗若出现安全验证或未知界面，仍必须遵循本项目认证规则，不可因缺少语言配置而猜测或盲点。法律条款按 2026-12-15 用户授权处理，具体范围见根目录 `AGENTS.md`。

### 中断恢复与 WLAN 安全修复

- 从语言选择器恢复后发现，Settings 有时会保留在 WLAN 子页面。旧版流程直接查找名称为 WLAN 的控件并使用第一个开关，在该状态下可能把 WLAN 开关当成导航项，后续甚至误读其他设置开关。已改为仅通过 WLAN/Wi-Fi 明确标签识别开关；已在目标页面时跳过导航；任何中断都尝试恢复 WLAN，并只读取 WLAN 自己的连接摘要，不将其他设备的“未连接”状态混入判断。
- 已用模拟中断测试验证恢复路径，并在真机重新完成 WLAN 关闭、开启和网络重连检查。实际环境中仍有一次开关状态等待超时并成功恢复，后续重试通过；样本不足，不标记成熟。
- 中断前 iOS 18.5 下载命令进程消失，该次记录按中断关闭。Apple 系统管理的下载服务随后完成了模拟器镜像；从镜像只读核验并缓存了 App Store 资源，完成后已卸载两层只读挂载。Apple 的系统管理资产仍占用约 8.5 GiB，不能假定用户目录中的导出文件存在。

### 真机语言入口验证限制

- 真机“添加语言”页面的无障碍树约含 450 个单元格；默认 20 秒读取超时，延长至 100 秒后成功读取。探查期间没有选择或更改系统语言，结束时关闭了设置页面。
- 尝试仅对 App Store 进程传入法语启动参数以避免更改系统语言：部分图像辅助标签显示法语，但主要导航按钮仍为英语（当前英国商店环境）。因此不能把该方法视为完整法语界面验证，更不能据此宣称所有 24 种语言已经真机通过。
- 重新测试 Google 登录时，已进入 Vinted 的 Google 授权交接，但 Google 页面未暴露账号输入框；在 SafariViewService、Safari 和 SpringBoard 对应的活动应用选择下检查仍未发现输入框。此前网络恢复、公共 Google 页面可加载，但不能据此证明该 OAuth 页面或登录完成。登录及非英语真实界面仍须继续排查和验证。

### Google 页面当前诊断

- 当前真机测试中，在 Vinted 选择已有账号登录并选择 Google 后，系统授权浏览器可出现，但没有找到账号文本输入框。分别检查自动选择、`com.apple.SafariViewService`、Safari 和 SpringBoard 的控件树后，仍未看到账号输入框；不把这当成登录成功，也没有提交账号或密码。
- WLAN 已恢复开启并确认重新连接。Safari 可呈现公共 Google 页面内容，但独立 Google 登录页在观察窗口内同样未暴露账号输入框；尚不能确定是页面加载、可访问性暴露还是网络/代理路径问题。恢复连接后复测仍未找到输入框；不要反复提交凭据或把该现象直接归因于某一种原因。

## 2026-12-19 Task 2 回执面板修复

- 运行 `1047eac7-7cc1-43b6-b5fd-b587c44bd6cb` 卡在 IP 步骤并非冷却倒计时：服务创建了回执 token，但没有任何前端或服务端代码写出被动作进程轮询的 JSON 回执。修复在控制台加入回执面板及同源 POST 接口；面板要求检查刷新前就绪状态、等待并记录冷却秒数、重载并核对页面结果，然后提交一次性回执。
- macOS TCC 阻止 LaunchAgent 直接读取 Chrome 辅助功能树，因此操作人需在可见页面核验后提交确认。控制台断线可恢复待处理回执；10 分钟未提交时步骤明确失败，不再长时间无提示地保持运行。
- 新回执/倒计时路径改变动作版本，旧 `d1acf08102d87f31` 的成熟样本不能作为新版本冻结证据。新版本匹配样本重新从 0 累计。
