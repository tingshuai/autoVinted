# 手机原生 HTTPS 出口、单次刷新及取码保活

本轮范围：分支 `feature/unified-registration-start`；不合并主分支、不发布官网安装包、不部署线上服务。不重跑账号 320、324、326、328、331、332 或其他业务账号，不注册、不请求或提交验证码、不申诉、不调用心蓝。实机仅允许独立网络周期与无账号会话专项。

## 固定流程与证据

手机出口由现有 WDA Runner 内的 `NSURLSession` 发 HTTPS，经当前系统/VPN 网络路径访问；不指定 SOCKS5，不打开 Safari，不用网页、截图、AX、OCR 或电脑 SOCKS5 结果读取出口。

`POST /wda/autovinted/egress` 立即返回受理结果；手机后台执行，`GET /wda/autovinted/egress/:nonce` 经该手机的 USB 转发端口返回 JSON。单手机只允许一个在途探测，重复同 nonce 只读原进度，忙时拒绝新探测。客户端与会话命令共用设备锁。控制通道超时停止整轮，取消原请求，不堆积命令。单站 15 秒、整轮 55 秒；最大响应 64 KiB；禁用 URLCache、cookie、重定向及本地/远端缓存，URL 加唯一随机数。默认原生 TLS 证书校验保留。

每次保存 UDID、实际 ProductType/iOS、任务、配置对、Recorder 运行、阶段、nonce、手机起止时间、HTTP 状态、NSURLSession 网络阶段/地址族线索、错误域/码/原始原因。UDID 由已核实的 USB lease 绑定，手机实际硬件/系统另行核对；不把客户端回传的 UDID 当作手机系统自报 UDID。国家/城市缺失或与配置不同只记录异常，不借切站筛选结果。

固定顺序为 IPinfo → ipwho.is → ipapi.is；首个有效结果立即停止。主站根据地址族提示选择 `ipinfo.io/json` 或 `v6.ipinfo.io/json`，首次默认 IPv6，后续沿用上次实际地址族提示，提示只选端点、不限制返回结果。限流/拒绝保留 HTTP、Retry-After 和错误；429/403 在当前手机/服务持久退避，不立即重复请求。没有 Retry-After 时保守退避 24 小时；不同手机的记录分开。

三个检查点固定为：刷新前 → **单次供应商刷新** → 刷新后 → **单次 AMG** → 恢复核对代理 → AMG 后。前后 IP 先规范化：同族改变继续，同族未变停止；跨族继续，但记录「跨地址族，无法比较」，`ipChangedConfirmed=false`。任一检查点全部服务失败或整轮超时均停止。AMG 后 IP/地址族变化仅记录，既不要求再次变化，也不要求与刷新后相同。未到阶段记 `not_executed`。

供应商调用前，原子保存唯一尝试 ID 及保留期，防止进程重启或重复 RPC 再次刷新。每个任务至多一次实际刷新，无自动重试、重定向或刷新接口状态轮询。分别保存 pending/success/failed/unknown、连接阶段、耗时、HTTP 和完整脱敏异常链；不能取得的信息记 unknown/null。ECONNRESET 属于结果不明，仍执行原定的刷新后手机观测，但不会重复基准或发第二次刷新。供应商明确失败或仍不明即停止，出口变化不能替代供应商成功回执。现有供应商未找到可靠的只读结果查询或幂等文档，因此没有配置假冒的状态查询。刷新 URL 的 query 和 `/r/` 授权段不进入证据。

成功、失败或未知均沿用原网络保留期与手机实际断开收尾。失联/断开未核实保留占用；不因超时或任务结束直接释放。

## 服务文档及地址族核对（2026-12-31）

| 服务 | 字段 | 当前匿名额度 | 连接地址族研究 |
| --- | --- | --- | --- |
| IPinfo | ip / country / city | 来源 IP 共享 1000 次/日 | 标准域名 A；v6 子域名 AAAA |
| ipwho.is | ip / success / country_code / city | 来源 IP 共享 1000 次/日，429 附 Retry-After | A 与 AAAA 均存在 |
| ipapi.is | ip / location.country_code / location.city | 无 key 30 次/日；免费账号 key 为 1000 次/日 | 当前主端点只有 A，未发现 AAAA |

来源：[IPinfo 匿名额度](https://support.ipinfo.io/hc/en-us/articles/30792479436562-What-Is-the-Difference-Between-Using-the-Authenticated-Free-Plan-and-the-Public-API-With-No-Account)、[IPinfo IPv6](https://support.ipinfo.io/hc/en-us/articles/30792495690642-Does-IPinfo-Support-IPv6)、[ipwho.is 文档](https://ipwhois.io/documentation)、[ipapi.is 文档](https://ipapi.is/developers.html)。

公开 DNS 的 A/AAAA 已另存 `native-https-specialty/provider-dns.json`。本机系统 DNS 受代理解析影响，不能用于认定真实地址族，因此另查 Google 公共 DNS。DNS 仅为端点能力研究，不证明手机 HTTPS 请求成功、实际出口或 IPv6 支持。特别是 ipapi.is 能查询指定 IPv6 资料，不表示其请求本身支持 IPv6 连接。手机的实际服务可达性仍需新签名 WDA 实测。

## 取码期间保活

Appium `newCommandTimeout=1800`；原邮件等待预算不变。stdin RPC 由只读输入线程接收，任务线程每 45 秒向原 session 发 `GET /session/:id/window/rect`；不是全局 `/status`。设备锁保证与其他设备命令串行，退出/停止取消保活。失效时保存完整 HTTP/协议/stacktrace/底层原因，停止填码并仅排空原 RPC 的迟到回执，避免后续清理误读。

收到码后，再核对原 session、业务账号、国家、设备、配置对、原邮件请求/心蓝任务、官方发件人、收件人、时间、新数字码及当前页面邮箱，然后沿用逐字输入、回读、单次提交。无法核实则停止；不自动重建会话、不重复结果不明的提交，不刷新、不 AMG、不重装、不重新注册。以后恢复仍须走既有原设备/网络归属及提交状态核实入口。

## 必要运行产物与专项入口

- Mac 先核实同一仓库及 `feature/unified-registration-start`，为本轮新建聊天；禁止复用旧分支聊天。用 `desktop_app/scripts/extend-wda-egress.py <现有 WDA 源码目录>` 将受版本控制的两个 `.inc` 嵌入 `FBCustomCommands.m`，不改 Xcode 项目文件，再生成同团队签名的 WDA 运行产物。此脚本本身不下载、构建、部署或执行检查。
- `prepare-ios-network-runtime.mjs` 只移除本次必需模块的 TypeScript 类型以生成执行文件；不运行 tsc、类型检查、lint 或通用构建。没有生成官网安装包。
- `ios-network-parallel-live.mjs` 为无账号独立网络任务；两个设备/配置/Recorder 上下文独立。启用该专项的服务单独探测，不增加刷新或 AMG；失败项保留真实状态，不抵用正常三检查点。新 WDA 能力未就绪时在修改代理前停止。
- `ios-native-egress-simulated.py` 为标注模拟的判定/故障切换专项；不接触真实手机或网络。
- `ios-refresh-faults-recorded.py` 仅连接本机模拟 HTTP 服务，覆盖连接重置等异常，不调用供应商。
- `ios-session-keepalive-live.py --udid <本轮设备> --seconds 960` 使用设置 App 的独立会话，超过十五分钟等待后，明确注入会话失效以保存真实协议错误。不使用任何业务账号或心蓝。

## 本轮执行记录

目标和边界见本文。执行证据目录：`D:/CodexData/CodexDownloads/ios-network-evidence/`；独立专项 Recorder 数据库：`native-https-specialty/evidence.sqlite3`。

- 模拟出口专项：两台标识分别 17 项通过。iPhone 11 标识 Recorder `e59d31e3-6f09-4b70-9aad-2f617b7e2650`；iPhone 12 标识 `46088158-34d1-4f29-aa69-0ed8b92e0898`。文件 `native-egress-simulated-af956f42-d9e1-435f-85e5-0d6d97529a3e.json`。这些不是实机网络证据。
- 限流补充模拟：每台再 2 项通过（Retry-After 持久退避、明确额度错误回执），Recorder 分别为 `7195e062-8e21-416e-86b1-6b83da3f8b30`、`da478c84-7e88-4436-ae42-5d09d02a40d6`；文件 `native-egress-simulated-2e147533-8672-49c1-8faf-6ebf891aa8ba.json`。合计每台标识 19 项模拟，仍不代表实机网络通过。
- 刷新接口本地模拟四项通过，每项只调用一次。Recorder `a218de98-07a5-4c14-9c2c-7ea09aa9b9fc`，文件 `native-https-specialty/refresh-faults-a218de98-07a5-4c14-9c2c-7ea09aa9b9fc.json`。未调用真实供应商。
- 长等待实机均通过：iPhone 11 / iOS 18.5 实际等待 **960.7566 秒**、23 次成功保活，Recorder `4cfc881d-983a-44e7-a6ca-b40e610bc1cf`，文件 `session-keepalive-53b8a8bc-d0fb-469f-9e57-0f64f5381eaa.json`；iPhone 12 / iOS 16.6 实际等待 **961.0582 秒**、23 次成功保活，Recorder `07f15ba3-228d-4ddf-87b7-75e4aa1aca6b`，文件 `session-keepalive-44c130ff-df6d-44b4-a461-fc91e83ef110.json`。两台在独立会话中明确注入删除后均取得 `invalid session id`，保存 HTTP/协议/stacktrace，取消保活并正常关闭，`closeError` 均为空。不使用真实取码或业务账号。
- 已安装 WDA 原生能力专项 **未通过**：iPhone 11 Recorder `f964a00f-cc70-4e9b-9128-e72014edc7a5`；iPhone 12 Recorder `454d41b5-ee68-43b4-a57f-6a316a209c97`。两台均真实返回 HTTP 404 / `unknown command` / `Unhandled endpoint`。完整错误和真实型号/系统保存在 `native-https-specialty/native-capability-<runId>.json`。没有改代理、刷新、AMG 或启动业务账号；刷新前/后/AMG 后真实网络周期、各服务在两台手机当前代理上的可达性、保留期及断开收尾均**未执行**，不以模拟结果抵用。独立会话没有申请或释放业务网络配置占用。
- Mac 阻塞：本次可用工具未提供远程主机执行/连接入口；项目列表仅返回 Windows 本机项目，桌面窗口列表也未提供 Codex 远程入口。尚未核实 Mac 仓库、分支、连接状态，不能冒称 Mac 离线；没有复用旧聊天。已请求将公司 Mac 接入本任务可用入口。原生 WDA 尚未编译签名，真实原生三阶段网络专项尚未开始。
- 用户要求重试后，已通过现有 Chrome 实际打开 `https://chatgpt.com/settings/connections` 的「控制其他设备」。页面显示「添加设备前，请先授权此浏览器」；设置弹窗说明授权的是**当前 Chrome 配置文件**，按钮为「在 chatgpt.com 上授权」。这不证明公司 Mac 未添加或离线。该动作建立持续设备控制权限，浏览器工具要求当次确认，已提交本次授权问题并保留页面；确认前不点击最终授权、不绕过该权限。设备清单及 Mac 仓库/同名分支尚待授权后读取。
- 用户随后当次授权当前 Chrome，已完成同一 ChatGPT 账号的 Codex Remote 授权，页面明确提示成功；该 Chrome 配置文件仍无配对设备，弹出 8 位 PIN 入口。用户明确要求使用已有 Codex 连接、不要网页配对后，已停止该方向，未再次配对或索取 PIN。直接设备历史查询已成功返回实际 Mac 连接 `remote-control:env_e_6b1aa27a51e88324b6bf43be7dfed72c`，包含 `/Users/mac/Documents/Vinted` 的既有记录；`durable` 是另一种旧会话归类，不应替代该真实 Mac 连接。历史记录不证明当前 Mac 仓库分支状态。
- 用户最新澄清本次 WDA 工具任务无需 Mac 应用仓库代码，必要时也允许切到本次分支、在项目新窗口执行。已准备本轮全新窗口 `01a2c994-b469-76f2-aead-42c795c4957e`，其余多余等待窗口已归档，未复用 Mac 的 ssn 或 Vinted 旧聊天。实际迁移工具连续返回 `has pending composer state. Send or remove it before handing the thread off.`；发送等待消息未清除草稿，直接分叉也继承此阻塞。无项目上下文的独立工具聊天则被工具拒绝：`Only project-scoped Git repository chats can be handed off.`。当前新窗口已打开，已请求仅清空其未发送输入一次，待迁移后执行最小 Mac 主机/工具核实及 WDA 签名；尚未在 Mac 执行命令、切分支或构建。
- 过程中的真实失败：独立 Recorder 初次尚未启动，运行记录创建被拒绝；随后在 D 盘启动独立 Recorder 并重新开始，会话此前没有操作手机。运行产物生成首次遇到 TypeScript 7 API 变化；改用 Node 自带类型移除生成，仅为专项执行文件。首个刷新模拟因产物未生成而失败，保留原失败记录；更正后上述四项通过。没有扩大为通用检查、测试套件、lint、类型检查或代码审查。

仍未确定：历史 WDA 导航卡顿的底层原因、供应商 ECONNRESET 来源，以及新原生接口的编译/签名和手机实际 HTTPS 网络表现。本轮增加防护与诊断，不将其描述为这些历史根因已全部查明。
