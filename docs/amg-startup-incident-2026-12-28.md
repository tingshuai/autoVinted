# AMG 8.3 重启后无法启动：排查记录

## 状态与适用范围

- 目标设备：iPhone 11（`iPhone12,1`），iOS 18.5（`22F76`）；应用为 `com.superdev.AMG` 8.3、构建 1。
- **2026-12-28 用户报告已由第三方人工解决，但本人不知道具体操作。**本记录中的启动失败与签名尝试证据均采集于人工修复之前。修复后的 AMG 界面验收尚未记录，因此不把下述尝试写成修复成功的步骤，也不据此认定故障根因已确定。
- 本轮文档整理开始与结束时只读核验目标设备均为 iOS 18.5（`22F76`），Recorder：`410b3934-0acf-48cf-b410-078409b8bf36`、`376f475c-b1ca-4c11-8bc4-919044d20fc6`。没有执行 iOS 系统更新。
- 第三方处理后的**只读全量应用清单**（258 个条目）仍显示 AMG 8.3／构建 1 与 Sileo 2.5.1-15，但两者登记路径的 `.jbroot` 标识已由故障时的 `CA6F536C0B8BEEF4` 变为 `89240505DD2F87D8`；未见单独登记的 Dopamine／RootHide／Bootstrap／TrollStore 管理器。Recorder：`63870e11-8d00-46bc-ab55-78e899248107`。这只是修复后的安装登记差异，**不能反推出第三方做过什么，也不能仅凭清单证明 AMG 现已可操作**。

## 当时已确认的事实

| 时间（北京时间） | 证据与结论 |
| --- | --- |
| 12 月 10 日、16 日 | 两份原始 AMG 报告均为 8.3／构建 1，主程序 UUID 相同；进程曾加载 RootHide、ElleKit 和 `amg.dylib`。这证明 AMG **曾在 RootHide 环境运行**，但不能证明首次安装来源。 |
| 12 月 22 日 | Appium 启动 AMG 已返回错误 85；故障并非只在 12 月 23 日成功运行之后才第一次出现。 |
| 12 月 23 日 | 11:56 的报告已指向当前登记的 `.jbroot` 路径；15:19、15:34、20:51 的 Recorder 又确认 AMG 可操作并可读回新备份。目录变化本身无法解释后来的启动失败。 |
| 12 月 28 日 | 全量应用清单仍能找到 AMG 8.3／构建 1，但启动失败。iOS 内核日志指出主程序为 ad hoc 签名、签名被拒，且 `dynamic-codesigning` 不允许用于该非平台进程；Appium 返回错误 85。此证据定位到**系统拒绝进程启动**，不能单凭日志确定重启后究竟缺失哪项运行条件。 |

启动日志中的关键片段为 `is adhoc signed`、`rejecting signature`、`code signature validation failed` 和 `dynamic-codesigning disallowed on non-platform process`。原始证据在 `D:\CodexData\CodexDownloads\vinted-test-db\desktop-ios-amg-reboot-diagnosis.sqlite3`，Recorder `5ea39874-88e9-46d3-8f3f-bec37d0ee806`；安装环境摘要在 `D:\CodexData\CodexDownloads\amg-recovery\evidence\installation-e52bab96-3ce3-46ef-973e-6b03f86585f7\installation-identity-summary.json`。

## 已尝试、未奏效的路径

1. 全量清单包含 AMG 和同一 `.jbroot` 中的 Sileo，但没有找到可直接启动的 RootHide／Dopamine／Bootstrap／TrollStore 管理器。清单检查 Recorder：`a88433bd-9079-4f2a-9db1-ea58006e3be8`。Sileo 通过 WDA 启动也被拒绝，Recorder：`6111474d-8942-44ae-b6cd-a99102a7f094`。
2. USB 共享目录可只读访问 `/AMG`，但没有 `/AMG_tar`；`com.apple.afc2` 服务不可用，无法借此读取 `.jbroot` 的安装与签名状态。Recorder：`af5a7e38-3f59-454d-897e-fe6ff929b26d`、`c35040bc-a11d-4eee-8fcf-9a8c57ff8723`。
3. 用户授权尝试为官方 Dopamine 3.0.13 安装包签名并安装。官方 IPA 已下载、按发布资产 SHA-256 校验，存于 `D:\CodexData\CodexDownloads\amg-repair\Dopamine-3.0.13.ipa`，SHA-256 为 `3664edd737cc672af5d9036d2d1513fb1d50784f0c0cfd49cc6e651b8c665e14`。原版 PlumeImpactor 2.7.3 在 Apple `GsService2` 登录阶段收到 HTTP 503；参考 [PlumeImpactor 的兼容问题记录](https://github.com/claration/impactor/issues/305)，在 `D:\CodexData\CodexDownloads\amg-repair\impactor-source` 的源码副本中调整客户端标识并编译后，登录请求到达 Apple，但现存本机凭据收到 `-20970`（账号信息不正确）。这**只证明签名流程未完成**，不能断定密码必然错误。Recorder：`870ab80a-ab7d-4a2e-ada9-18715049d313`。Dopamine 未签名、未安装，未恢复越狱环境，也未重装 AMG。
4. 修复前最后一次 WDA／Appium 启动仍返回 `FBSOpenApplicationServiceErrorDomain` 的 `RequestDenied`／进程启动失败。Recorder：`4daf8697-ffef-46ea-8584-576f6189fd86`；原始手机截图在 `D:\CodexData\vinted-automation\evidence\blocked-4daf8697-ffef-46ea-8584-576f6189fd86.png`。截图拍在启动过渡画面，不能代替启动成功的验收。

本轮**没有**从上述 Dopamine 或 PlumeImpactor 尝试得到可重复的 AMG 修复方法。既有备份仅为部分归档：4,992 个文件已复制并校验，49 条具名记录的名称和配置可读；另有 565 个文件未取得，其中 Keychain 相关 147 个、Safari 相关 418 个。用户随后明确表示本次修复无须备份，但这不改变该归档并非完整恢复副本的事实。清单在 `D:\CodexData\CodexDownloads\amg-recovery\evidence\d1153bc1-6edd-4dd8-b739-1fcf44bf02aa\records-verification.json`。

## 下次出现同类症状时

1. 先按项目约束只读记录目标 iPhone 的型号、UDID、iOS 版本，结束时复核完全一致；**不得以更新 iOS 作为修复手段**。每次真机诊断先建 Recorder，并明确指定目标 UDID。检查全量应用清单，不要把“App 仍在清单中”等同于“可启动”。
2. 用授权的 WDA 通道启动 AMG，记录 Appium 错误与原始屏幕截图；同时取同次启动的系统日志，区分 AMFI 签名拒绝、动态库加载失败、应用内部崩溃和 UI 卡住。错误 85 是症状，不能单独作为原因。
3. 若再见到本案的 AMFI 签名拒绝，先将当前安装登记与修复后的 `.jbroot-89240505DD2F87D8` 基线比较，再核对**当前实际安装的 AMG 构建、签名及运行环境**，并取得可验证的安装物料或人工修复步骤。历史 RootHide 报告只证明此前使用过该环境；不要仅凭 `.jbroot` 路径变化重装、清除数据或断言必须使用 Dopamine。官方 Dopamine IPA 在本案并未完成安装，更未验证能运行原 RootHide 版 AMG。本次 Apple 账户用于 Dopamine 签名的授权只覆盖本次尝试，日后再次安装须重新核对授权。
4. 若需要 WDA 复测且 Windows 同时配对多部手机，`ensure_wda` 必须传目标 UDID 并使用 `desktop_device=True`；返回的租约是 Appium 入口，应使用 `lease.appium_mode` 与 `lease.appium_wda_url` 建立会话后再调用 `mobile: activateApp`。直接向 Appium URL 发送 WDA 的 `/wda/apps/launch` 会得到 `unknown command`，不能误记为 AMG 启动失败。只有界面可操作、相关功能读回符合本次任务要求时，才记为恢复。`environment.refresh` 等其他任务仍须单独调用，不因 AMG 恢复自动执行。
5. 如签名工具再次报 HTTP 503，先记录工具版本和请求阶段，再检查其客户端兼容性；本案的本地补丁只把错误推进到 Apple 返回 `-20970`，不是经验证的签名方案。不得将账号密码、令牌、代理凭据写入文档或日志。

## 待补证据

- 第三方人工修复的确切步骤、所用安装物料及签名／越狱状态；用户已说明本人不知道这些细节。
- 人工修复后 AMG 的版本、构建、能否稳定启动，以及本次业务所需的界面／备份读回结果。
- 故障前后 AMG 主程序二进制、签名和越狱运行条件的可比对证据。取得这些证据前，不能确认唯一根因，也不能把人工操作写为可复用的自动修复流程。

## 本轮工作方法复盘

曾有两条初版 WDA 验收记录把连接失败误标为启动通过；审计后已把 Recorder `1ae36844-12b3-413b-9ff3-bd815ede7219` 与 `125ab329-e8b3-4794-89ac-2a753bfe5577` 更正为 `blocked / wda_check_incomplete`。今后即使启动命令被接受，也要核对会话、进程与实际界面，异常分支必须写入终态。签名阶段多次重试 HTTP 503 没有价值；确认同一错误后应先核查工具兼容性。日志中只保留错误码与证据路径，不记录 Apple 凭据。

本次只读全量清单首次在 Windows 默认 GBK 解码下失败；明确用 UTF-8 读取 `go-ios` JSON 后才得到 258 个条目的有效结果。下次使用同一工具时直接指定 UTF-8，避免把解码错误误判为手机或应用异常。
