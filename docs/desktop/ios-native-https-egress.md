# 手机原生 HTTPS 出口、单次刷新及取码保活

本轮已完成实现、两台真机独立网络周期及无账号会话专项。分支为 `feature/unified-registration-start`；没有合并任何主分支，没有发布官网安装包或部署线上服务。账号 320、324、326、328、331、332 及其他业务账号均未执行；没有注册、请求/提交验证码、申诉或调用心蓝。

## 实际行为

出口由现有 WDA Runner 中的 `NSURLSession` 发出 HTTPS，沿手机当前系统/VPN 网络路径，不另设 SOCKS5。通过该手机的 USB 转发端口返回 JSON；不打开 Safari，不用网页、截图、AX、OCR 或电脑经 SOCKS5 请求的结果读取出口。

`POST /wda/autovinted/egress` 立即返回受理结果，后台执行请求；`GET /wda/autovinted/egress/:nonce` 读取结果，DELETE 取消。单手机只允许一个在途探测，忙时拒绝，设备命令共用串行锁。单站 15 秒、整轮 55 秒、响应上限 64 KiB；禁缓存、cookie、重定向，保留默认 TLS 校验。关联 UDID、手机实际 ProductType/iOS、任务、配置、Recorder、阶段、nonce、手机时间、HTTP、网络阶段与完整错误。UDID 来自核实后的 USB lease，不冒充手机系统自报字段。

固定 IPinfo → ipwho.is → ipapi.is，首个有效结果停止；首次主站采用 IPv6 端点，后续沿用实际地址族提示。只对失败观测切站，不借未换 IP 或国家/城市差异挑选其他结果。429/403 和明确额度错误保留原因与 Retry-After，按手机/服务持久退避；无期限时保守退避 24 小时。

固定三个检查点：刷新前 → 单次供应商刷新 → 刷新后 → 单次 AMG → 恢复核对代理 → AMG 后。IP 规范化后，同族已变继续、同族未变停止；跨族继续但明确「跨地址族，无法比较」，不确认换 IP。任一检查点三站失败或整轮超时均停止。AMG 后变化或不变均只记录，不新增阻断。未到阶段记 `not_executed`。失败也须保存证据、履行保留期及核实断开；失联或断开不明不释放占用。

刷新调用前原子保存唯一尝试及保留期；分别记录 success/failed/unknown、连接阶段、耗时、HTTP、脱敏完整异常。ECONNRESET 记 unknown，不盲重发；仍用原定刷新后观测，不重复基准。供应商明确失败或无法核实仍停止，出口变化不替代成功回执。当前没有已核实的供应商只读查询或幂等机制，因此没有自动重试。前端状态更新不调用刷新。

Appium 空闲上限为 1800 秒，邮件等待预算不变；等待线程每 45 秒向原 session 发 `GET /session/:id/window/rect`，与其他命令串行。停止、退出、结束取消保活；保存 HTTP、协议、stacktrace 和底层异常。收码后核实原账号、设备、网络、页面和本轮有效邮件，沿用逐字填写、回读、单次提交。无法核实不填码，不自动重建、不刷新、不 AMG、不重装、不重新注册，不重复结果不明的提交。

## 服务与地址族核对

| 服务 | 当前响应字段 | 匿名额度 | 本轮两台手机的实际请求出口 |
| --- | --- | --- | --- |
| IPinfo | ip / country / city | 来源 IP 共享 1000 次/日 | 标准端点 IPv4；v6 端点 IPv6 |
| ipwho.is | ip / success / country_code / city | 来源 IP 共享 1000 次/日，限流退避 | 两台均观察到 IPv6 |
| ipapi.is | 匿名为扁平 ip / country（全名）/ city；有 key 为 location.* | 无 key 30 次/日；免费账号 key 1000 次/日 | 两台均观察到 IPv4；没有 IPv6 请求成功证据 |

官方资料：[IPinfo 匿名额度](https://support.ipinfo.io/hc/en-us/articles/30792479436562-What-Is-the-Difference-Between-Using-the-Authenticated-Free-Plan-and-the-Public-API-With-No-Account)、[IPinfo IPv6](https://support.ipinfo.io/hc/en-us/articles/30792495690642-Does-IPinfo-Support-IPv6)、[ipwho.is 文档](https://ipwhois.io/documentation)、[ipapi.is 文档](https://ipapi.is/developers.html)、[ipapi.is 匿名响应](https://ipapi.is/free-tier.html)。本次重新核对日期为 2026-12-31。

独立 DNS 资料在 `native-https-specialty/provider-dns.json`：当次 ipinfo 标准端点只有 A、v6 端点只有 AAAA、ipwho.is 有 A/AAAA、ipapi.is 只有 A。这只是端点研究，不代替手机证据，也不能把查询指定 IPv6 资料视为请求本身使用 IPv6。

实测发现 ipapi.is 匿名响应与完整文档示例不同。已修正扁平结构解析，保留 `country_name` 与城市；没有 ISO 国家码时如实记未知，不能虚写国家不匹配。以原始手机 JSON 回放验证，没有额外请求服务或重跑网络周期。原始记录中的空地理字段、异常标记未改写。AMG 后原始通用比较记录曾出现 `continue=false`，实际流程始终只观察、两台都正常继续收尾；已将记录改为明确的 `amg-observation-only`，回放及定向模拟通过。该记录修正后没有再次运行真实刷新/AMG。

## 真机证据

证据根目录为 `D:/CodexData/CodexDownloads/ios-network-evidence/`；独立 Recorder 数据库为 `native-https-specialty/evidence.sqlite3`。完整原始 IP、网络响应及现场保留在本机，不写入本仓库。

完整周期原始收据：`parallel-network-1798680138610.json`，2026-12-31 01:22:18Z 开始、01:29:20Z 结束，退出码 0；两任务 `account_id=null`。

| 项目 | iPhone 11 | iPhone 12 |
| --- | --- | --- |
| USB UDID | 00008030-00192D4402D9802E | 00008101-000A4D4C116A001E |
| 实际型号/系统 | iPhone12,1 / 18.5 | iPhone13,2 / 16.6 |
| 独立任务 | f514f81d-39cc-4fda-8e6b-1c8a144ba9e1 | ca303a3b-e04f-4c4a-9458-cfa44fa5b8c6 |
| 网络 Recorder | b6aca161-ea8a-48a6-9e3d-6e9fd3bfeddc | 559dd5b8-cbe3-4923-a167-2f58e34ded8c |
| 三检查点 | 均成功；刷新后同族 IPv6 已改变；AMG 后保持刷新后出口 | 均成功；刷新后同族 IPv6 已改变；AMG 后保持刷新后出口 |
| 地理观测 | 主站三次 GB / Bristol；备用一 GB / Swansea | 主站 GB / Bristol → Plymouth → Plymouth；备用一 GB / Newport |
| 单独服务可达性 | IPinfo4、IPinfo6、ipwho.is、ipapi.is 全部成功 | IPinfo4、IPinfo6、ipwho.is、ipapi.is 全部成功 |
| 刷新尝试 | 525e10b3-3455-471d-b21b-67d6cd358c5d；HTTP 200；重试 0 | 71435015-f3cf-45c6-aab7-ff870f25a2d8；HTTP 200；重试 0 |
| AMG | 一次触发，新备份核实 | 一次触发，新备份核实 |
| 保留期届满 UTC | 01:28:57.626Z | 01:28:40.803Z |
| 实际断开 Recorder | 2cbd22bf-a2cd-40b4-b69b-70a702d734b0 | fbb28f50-ec22-4282-a992-7cfa3c7510d5 |
| 断开核实 UTC | 01:29:19.396Z，代理开关关闭 | 01:28:58.610Z，代理开关关闭 |
| 最终占用 | released | released |
| 无账号会话 Recorder | 4cfc881d-983a-44e7-a6ca-b40e610bc1cf | 07f15ba3-228d-4ddf-87b7-75e4aa1aca6b |
| 长等待 | 960.7566 秒、23 次保活 | 961.0582 秒、23 次保活 |

网络 Recorder 的步骤 8/14/19 是三次原生出口；步骤 9–12 是额外授权的服务只读验证；步骤 13 是唯一供应商调用；步骤 16 是唯一 AMG 触发。各响应包含对应真实硬件/系统、WDA PID、独立 context/nonce/time、禁缓存及 `NSURLSessionTaskMetrics.proxyConnection=true`，系统代理地址为手机回环地址。结合所属设备代理配置、Connectivity Test、USB lease 和原生实现证明请求来自该手机当前代理路径；没有电脑 SOCKS5 出口替代。

最终线上资源只读收据 `parallel-network-1798680138610-final-state.json` 显示两任务均 `passed/finished/released`、账号为空。长等待使用 Settings 独立会话，两台结束后明确注入删除旧 session，取得并保存 `invalid session id` 完整错误，保活取消、关闭无额外错误。会话文件分别为 `session-keepalive-53b8a8bc-d0fb-469f-9e57-0f64f5381eaa.json`、`session-keepalive-44c130ff-df6d-44b4-a461-fc91e83ef110.json`。

## 模拟、回放与已保留的失败

- 出口判定及故障切换初始 17 项/设备标识通过：Recorder `e59d31e3-6f09-4b70-9aad-2f617b7e2650`、`46088158-34d1-4f29-aa69-0ed8b92e0898`；文件 `native-egress-simulated-af956f42-d9e1-435f-85e5-0d6d97529a3e.json`。覆盖同族变/不变、IPv6 缩写、跨族不确认变化、固定顺序切站、首次有效即停、三站失败、整轮超时/取消及串机/nonce 拒绝。
- 限流补充 2 项/设备标识通过：Recorder `7195e062-8e21-416e-86b1-6b83da3f8b30`、`da478c84-7e88-4436-ae42-5d09d02a40d6`；文件 `native-egress-simulated-2e147533-8672-49c1-8faf-6ebf891aa8ba.json`。
- 收尾定向模拟 4 项/设备标识通过（AMG 变/跨族/不变均只记录、未知国家不冒充不匹配）：Recorder `1b9155ee-6ccc-4d5c-81e0-c6da9084b19f`、`7419b889-15b1-4594-8c6b-c1e2c597381a`；文件 `native-egress-simulated-72205f0b-ae47-4b34-8ed5-a5c531a3da00.json`。累计执行 23 项/设备标识，含 3 项修正后的重复定向验证，合计 20 个不同场景。
- 原始手机 JSON 解析回放均通过：Recorder `3420ddb4-0eb8-45fd-9e30-672184a13d92`、`c82249aa-4bf0-41cb-9b5a-d996848226de`；文件 `parallel-network-1798680138610-parser-replay.json`。只回放，不修改原始证据，不接触手机或外部服务。
- 本机模拟刷新接口四项通过、每项只有一次请求：Recorder `a218de98-07a5-4c14-9c2c-7ea09aa9b9fc`，文件 `native-https-specialty/refresh-faults-a218de98-07a5-4c14-9c2c-7ea09aa9b9fc.json`。覆盖成功、连接重置、明确拒绝、结果不明。没有请求真实供应商。

上述故障、跨族及限流是明确标注的模拟；真实周期没有发生 ECONNRESET、三站全失败或跨族切换，不冒充实际故障复现。国家/城市存在服务差异及刷新前后变化，均如实记录，无新增阻断。

更新前的 WDA 能力读取曾失败：iPhone 11 Recorder `f964a00f-cc70-4e9b-9128-e72014edc7a5`、iPhone 12 `454d41b5-ee68-43b4-a57f-6a316a209c97`，均 HTTP 404/unknown command，原始错误保留。这说明旧 WDA 缺少端点，不是“两台签名均过期”的证据。安装扩展后能力读取通过：`24b75278-76ad-41d5-9b81-520049786032`、`ee8ba4e0-c056-4795-8c9d-a0a5e8e37bcf`。

过程中的 Recorder 未启动、初次运行文件缺失、TypeScript 工具 API 变化、Node 相对 sourceURL 和 Electron 加载时机失败均已保留。按实际报错修正；网络专项启动失败发生在资源占用及手机网络操作前，没有因此重复刷新或 AMG。Chrome 配对入口没有列出现有 Mac，已停止该方向；改用既有 Codex 设备连接。工具的 pending composer 状态没有证明用户输入了真实草稿，也未证明由 Tab 建议造成。

## Mac 签名与执行入口

使用已有 `remote-control:env_e_6b1aa27a51e88324b6bf43be7dfed72c`，本轮独立聊天 `01a2c9a2-6caa-7770-bd0e-556f664ebeb7`。先核实真实主机 `macdeMacBook-Pro.local`、仓库 `/Users/mac/Documents/Vinted`、分支 `vinted-ios-script` 及干净状态。用户明确授权本轮独立 WDA 工具制作无需依赖 Mac 应用仓库，故只在工具副本工作，没有改该仓库或分支，也没有向旧聊天发送任务。

可复用入口：列出目标 host 的历史定位，先导航至该 host，再 fork same-directory 为新聊天 ID；向新 ID 首先核实真实主机/仓库/分支。直接在本机窗口 fork 会误查本机；不要因本机项目清单未列出远端而判定设备不存在。

工具目录 `/Users/mac/CodexData/CodexDownloads/wda-native-https-20261231/`。WDA 16.17.7、Xcode 16.4（16F6）、SDK 18.5、arm64、deployment 16.6；Team `FG3WQSHC46`，Runner `com.vinted.qa.FG3WQSHC46.WebDriverAgentRunner.xctrunner`。必要编译签名成功，构建 Recorder `3f3bb5f0-27c1-4e30-863f-2777a6bdb852`、打包 Recorder `054cc587-4c46-4332-a8ae-00af2b3a5bec`。Mac 没有运行通用检查或手机验收。

取回的 IPA 与构建日志在 `native-https-specialty/mac-runtime/`。传输为单 Windows IP/任务口令限定的临时内网 HTTPS；只在该次 SSLContext 信任公开证书并保持 IP/证书校验。服务已停止、临时 TLS 私钥已删除；没有更改系统信任、SSH、防火墙，没有回显或传输 Mac/Apple 密码或签名私钥。

只更新两台 WDA，安装 Recorder 分别 `b58d0aac-0aeb-4865-8ff1-e88b021d2171`、`041cfc68-6678-4833-895e-c118deb69eb7`。没有重装业务 App。必要执行产物由 `prepare-ios-network-runtime.mjs` 仅移除 TypeScript 类型生成；没有生成官网安装包。

专项脚本包括 `ios-network-parallel-live.mjs`、`ios-session-keepalive-live.py`、`ios-native-egress-simulated.py`、`ios-refresh-faults-recorded.py`、`ios-install-wda-recorded.py`、`ios-egress-evidence-replay.py`。未运行通用测试套件、lint、类型检查、代码审查或发布验收；提交推送跳过本地 hooks。

仍未确定历史 Safari/WDA 导航卡顿的底层原因、供应商 ECONNRESET 的实际来源；缺少的历史原始日志没有补造。真实业务账号和真实收码/提交未验收，遵守本次禁止事项；实际验证范围限于本轮授权专项。
