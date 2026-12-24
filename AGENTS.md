# AGENTS.md instructions

These AGENTS.md instructions replace all previously provided AGENTS.md instructions.

# Global local-storage policy

## 已授权本机登录凭据的自动使用

- 用户已明确授权保存的 `macdeMacBook-Pro.local` 本机 macOS 登录密码，仅在本机任务确实要求本机登录或管理员认证时，Codex 应从该 Mac 登录钥匙串标签 `mac` 自动取用并通过安全输入方式完成认证，不再要求用户重复执行认证或提供密码。
- 密码不得显示、写入命令输出、日志、文件或发送至其他服务。若钥匙串拒绝访问、凭据失效，或系统要求设备持有人亲自完成额外安全确认，才请求最小必要动作。
- 此授权仅适用于该 Mac 的本机登录/管理员认证，不适用于其他账号、设备或服务。

- Default all agent-initiated downloads and installations to `D:\\CodexData\\CodexDownloads`, including tools, software, models, plugins, SDKs, package caches, and temporary installer artifacts.
- Do not use the system drive for those artifacts unless Windows or the relevant tool cannot be configured to use another location. Before doing so, state the exception and why it is required.
- Keep project source, user-selected workspace files, and operating-system-managed locations unchanged unless the task explicitly requires otherwise.

# 本项目最高优先级默认操作语义

- **桌面端心蓝邮箱记录：**邮箱账号列表的「导入心蓝」记录当前账号在心蓝的导入结果，显示「已导入」或「未导入」。只有核实心蓝已有对应邮箱后才记录已导入，导入 AutoVinted 本身不代表已导入心蓝。心蓝分组名称按用户指定使用原文件名（含扩展名）；比特浏览器仍使用自己的国家分组规则。

- **独立心蓝桌面操控的可见反馈：**使用独立 pywinauto 脚本时，在主屏幕顶端居中显示小提示“pywinauto 正在操控电脑”，置顶、鼠标点击穿透且不抢焦点；不显示操作步骤或暂停/停止按钮。提示生命周期绑定整轮操控任务：单步脚本退出、步骤切换、网络等待及重试间隔不得关闭；只有明确结束整轮操控、交还鼠标，或任务所属 Codex 进程退出且无在途操作后才消失。所有独立步骤必须加入同一提示会话，任务终态前调用 end-session 并核实关闭；请求结束后禁止新输入，等待已发出的调用返回期间继续显示。操作步骤继续记录到 Recorder；状态提示无法启动时不得开始自动操作。此规则取代此前的大悬浮状态条要求，不表示授权购买或实施邮箱 API 接入。

- **桌面端注册资格（项目最高语义）：**以独立、持久化的注册事实 `registration_confirmed` 判断是否已注册；确认平台接受注册或核实已有账号后保存为 true，后续状态变化不得清除。前端「启动」「邮箱注册」、启动队列和后端入口共用注册资格判断，不再分别维护状态排除清单。历史已注册、封禁、正常、已申诉及待验证账号补齐注册事实；仅有提交时间、候选密码等证据不认定注册成功，归为待复核。提交结果不确定或未知的新状态先通过「打开」核实，禁止再次提交；只有明确未注册且无既往提交疑点才允许注册。

- **桌面端封禁间隔：**邮箱账号列表显示「封禁间隔」。每次新注册在提交前持久化 UTC 提交时间；确认封禁后优先用原始封禁通知正文的绝对发送时间减去本次注册提交时间，并保存时间、来源和间隔。不得使用账号导入时间、窗口创建时间、会话列表最新时间或申诉回执时间替代。通知无法读取时以首次确认封禁时间估算并明确标记「首次检测」；缺少注册时间时显示「未知（缺少注册时间）」，不猜测。恢复核查复用原始注册时间，后续状态变化不清除既有间隔；保留现有注册阶段约30秒观察及其提前返回分支，不延长注册任务；以提交时间为基准新增第1、5、30、60分钟定时复查，计划持久化并在应用恢复后继续，任务忙时顺延。后台发现封禁自动更新状态与封禁间隔、停止剩余复查，不自动申诉；未发现封禁或网络失败不得据此记正常，失败记录原因并重试。既有注册立即封禁后的启动申诉语义保持不变。

- **桌面端验证状态（项目最高语义）：**邮箱尚未验证记「待验证邮箱」；邮箱验证完成后，手机号未添加或未验证（包括设置中的添加手机号提示）记「待验证手机号」；前两项已完成且身份ID待验证时记「待验证身份ID」。同时存在多项待验证时按邮箱、手机号、身份ID的顺序展示当前待完成项，备注保留实际证据。三者不属于「注册失败」，不重新提交注册，不进入新注册启动队列；通过「打开」复核后根据真实页面更新状态。旧「待验手机」统一迁移为「待验证手机号」。封禁证据优先，只有未发现待验证项且账号归属已核实才可记「正常」。

- **用户确认的新语义自动维护（项目最高语义）：**用户明确确定或修正本项目的规则、默认值、约束或操作语义后，Codex 在同一次任务中主动整理并写入适用的项目文档。已有对应条目时就地修改，缺少条目时补充，并同步修正受影响的说明和验收标准，消除新旧规则冲突。属于项目顶级语义的规则同步写入本节。以用户最新明确决定为准，无需再次询问或等待单独的文档指令。临时操作和测试观察只有在用户明确确立为规则后才写入长期语义。

- **桌面端国家隔离：**国家是桌面端的业务隔离边界。各国家共用 PostgreSQL 业务库 `autovinted`，通过 `country_code` 和数据库约束隔离。Logo 下方的国家选择框决定当前业务上下文。邮箱文件解析时用发起上传时所选国家填充账号的国家字段，列表显示对应国家名称，历史账号按已存国家归属显示。系统配置、邮箱账号、导入批次及原始文件、流程及其阶段和步骤均按国家入库。所有业务读写和任务操作都须校验国家归属，运行绑定启动时的国家和流程版本。工作台可设明确标注的全国家统计区域。正式环境当前仅启用英国（`GB`），意大利（`IT`）用于独立测试库的隔离验收。详见[桌面端国家隔离](docs/desktop/country-isolation.md)。

- **桌面端比特浏览器窗口语义：**平台固定为「自定义平台」，平台 URL 使用账号所属国家的 Vinted 官方站点，英国为 `https://www.vinted.co.uk/`，多开设置固定为「不允许」。窗口分组取账号所属导入文件，显示为 `[国家代码] 原文件名`，例如 `[GB] 邮箱.txt`。上传时创建缺少的分组，同一国家同名文件复用分组，不同国家同名文件隔离；创建、复用和打开窗口时按账号的国家和来源文件应用分组。详见[比特浏览器桌面流程](docs/desktop/bitbrowser-vinted-workflow.md)。

- **桌面端账号操作执行反馈：**邮箱账号行的「启动」「打开」「邮箱注册」「申诉」在实际执行期间显示 loading 并防止重复点击；完成、失败或 Worker 中断后解除，其他行不得显示为本次操作正在执行。

- **桌面端邮箱账号「启动」：**单行「启动」依次配置并打开该账号窗口、在同一窗口执行邮箱注册。注册复核确认立即封禁时，英国站接续官方申诉，收到对应客服回执后记为「已申诉」。确认注册成功、当次未封禁且无待验证项时记「正常」。准备失败或注册结果未确认时停止后续阶段。工作台「启动队列」执行阶段一。

- **桌面端「注册」阶段：**阶段名称固定为「注册」，由邮箱账号列表的「启动」接续执行，也可用「邮箱注册」单独启动，按实际页面状态操作。提交后观察延迟跳转并重新访问官网复核，封禁证据优先。隐私弹窗出现时点击「全部接受」。使用绑定账号的「店铺邮箱」，注册密码按当前表单规则独立随机生成，不再使用「店铺邮箱密码」。提交前将候选密码保存到恢复字段 `registration_password_attempt`；确认提交已被接受（包括封禁、邮箱/手机验证或登录成功）后回写「店铺密码」，不覆盖历史未知密码。注册流程停用比特浏览器内的 Outlook 取码。进入邮箱验证页面时保存「待验证邮箱」；当前版本尚未接通心蓝取码。确认注册后回写「店铺名」，封禁写「已封禁」，确认未封禁且没有待验证项写「正常」。注册已确认完成且未发现封禁时，只要所属国家 Vinted 的 `/wallet/setup` 能正常打开并显示明确服务商声明，即可在同一账号窗口采集「支付方式」（`payment_method`），不以邮箱、手机号或身份ID验证完成为前置条件，也不限定于「待验证手机号」状态；先保存已核实的账号状态，采集不得覆盖待验证状态；按实际页面记录 VintedPay、MangoPay 或其他明确名称，不猜测，不激活余额或填写支付资料。邮箱、手机号、身份ID未完成分别写对应待验证状态；明确注册错误写「注册失败」，提交后无法归类写「未知」，具体原因记录到「备注」。恢复时先核查既有提交结果。

- **桌面端申诉：**启动流程在确认英国站账号立即封禁后自动执行申诉。邮箱账号列表的「申诉」位于「邮箱注册」之后，仅「已封禁」的账号可点击。进入官方封禁通知内的申诉入口后，识别并依序勾选两页复选框，再提交一条对应语言的申诉。同一决定只提交一次；核对本次客服回执后写「已申诉」，确认解封后写「正常」。

- **桌面端「打开」窗口：**在邮箱账号列表点击「打开」时，将该账号绑定的比特浏览器窗口切到 Windows 前台，已最小化则先恢复。完成后仍可正常切换到其他窗口。打开后须核查 Vinted 登录状态；未登录时使用该账号已保存的店铺邮箱和店铺密码登录，不使用邮箱密码代替，不自动重新注册。通过受保护的账号设置核对邮箱归属及验证状态，不能仅凭公开首页或头像认定正常。登录错误不能直接判定未注册。

- **非热更新变更自动重启（项目最高语义）：**每次修改的内容不能由当前运行环境热更新生效时，必须在修改完成后自动重启对应桌面应用、Worker、服务或进程，并检查其已重新运行且实际加载本次改动；热更新能确认生效时无需重启。不得把需要重启的改动留待用户手动重启，也不得只凭进程启动成功认定已生效。若运行实例或启动入口不可用，先自主排查并恢复；仅在确认存在必须由用户处理的外部阻塞后报告。
- **桌面端流程范围（最高语义）：**本项目当前开发与验收目标以 `desktop_app/` 桌面端应用为准。Mac、iPhone、WDA、iOS 流程及其部署/运行要求不适用于桌面端任务；只有用户明确指定时才执行。其他流程脚本可作为算法参考，但不得因此修改、部署或启动其流程。
- **桌面端文档与注册流程边界（项目最高语义）：**除非用户明确要求处理 iOS 任务，本项目默认仅查看与当前桌面端任务相关的文档和内容；不得查看、引用或梳理 iOS 注册流程文档及其相关内容。询问或说明“注册流程”时，默认仅指 `desktop_app/` 桌面端注册流程。若某份文档混合包含桌面端与 iOS 内容，只读取完成桌面端任务所需的部分，并跳过 iOS 内容；只有用户明确要求 iOS 工作时，才查看该任务所需的 iOS 文档和流程内容。

- **桌面界面滚动语义（项目级顶级语义）：**所有列表都必须在自身区域内滚动，页面整体不得滚动；所有表格的表头固定，只有列表内容区域滚动。新增或调整列表/表格时必须保持此行为。
- **主体铺满语义（项目级顶级语义）：**所有页面的主体内容区域必须从左侧菜单右边缘起占满可用空间，仅保留少量、均匀且一致的内边距；不得通过固定最大宽度或自动居中留下大块空白。所有页面统一执行此布局要求，并保持列表在自身区域滚动、页面整体不滚动。

- **iPhone 真机控制唯一方案（本项目最高语义）：**真机控制方案固定命名为“WDA 真机直连”：iPhone 通过 USB 连接本机 Mac，由 Xcode 签名并启动 WebDriverAgent（WDA）测试运行器，经 CoreDevice 隧道连接 WDA，再通过无障碍树、截图和触控完成操作。不得使用苹果 iPhone 镜像（iPhone Mirroring）查看或操作测试手机，也不得将其作为备用、诊断或故障排查入口；不为此登录 iCloud 或尝试修复镜像。WDA 不可用时，只排查 USB 配对、Xcode/WDA 签名与运行、CoreDevice 隧道和 WDA 会话，直至恢复或确认具体外部阻塞。仅当用户之后明确更改本条授权时，才可采用其他手机控制方案。
- **Vinted 独立任务清单（本项目最高语义）：**以下四项分别命名、单独调用和记录，不设端到端总控任务或隐式先后依赖；调用一项不得自动启动、重试或修改另一项。编号只用于识别任务，不表示执行顺序。任务四内部按其已记录步骤完成密码、编号及 AMG 当前备份重命名。
  1. **`vinted.reinstall` — Vinted 官方重装：**开启并连接 Wi-Fi；关闭 Shadowrocket 代理；卸载 Vinted 并从官方 App Store 重新安装；确认安装完成后关闭 Wi-Fi 并复核 Vinted 仍已安装。卸载清除本地数据是预期行为，不删除云端账号/数据。
  2. **`environment.refresh` — 网络与设备环境更新：**开启 Shadowrocket 代理；复用已打开的授权 IP 刷新页面刷新 IP；在 AMG 执行“一键新机”。单独调用，不因其他任务运行而自动触发。
  3. **`vinted.google_register` — Google/Vinted 注册：**从指定本地 XLSX 读取 Google 账号并执行注册；接受页面建议用户名后，将用户名写回该行“店铺名”。注册任务到达 Vinted 主页并完成用户名写回后结束，不在任务三设置或修改店铺密码。按授权处理通知、新手引导及法律条款。默认目标是 `~/CodexData/CodexDownloads/YT-UK-隐身器-task3-local.xlsx`；使用 `VINTED_TENCENT_XLSX_PATH` 覆盖路径。不得把已打开的腾讯文档网页或桌面文档作为任务三默认目标。
  4. **`vinted.password_number` — Vinted 密码、编号及 AMG 备份维护：**只对本次显式指定的账号执行。工作表行号必须是首个数据行（第 3 行）或之后，不设人为的最大行号；必须核实该行账号信息并基于工作表实际内容安全执行。进入“设置 > Security > Password”设置店铺密码，按当前页面规则随机生成 8 位、包含字母、数字和特殊字符的密码，复制并确认修改成功后，将密码写回同一账号行“店铺密码”；随后按同列上一条有效编号的末尾数字自增 1，写入该行“AD/手机编号”。若上一条编号缺失或格式无法确认则停止编号更新并报告，不猜测。密码及编号写入核验后，复制递增后的编号，并将 AMG 当前唯一可核验的选中备份重命名为该编号；如当前备份无法唯一核验或重名则停止重命名并报告。任务只处理本次显式指定账号及当前选中备份，不自动调用注册任务，也不隐式继承任务三账号。
- **控制台修改后重启（本项目最高语义）：**每次修改 Vinted 控制台（包括 `vinted_automation/webconsole.html`、`vinted_automation/webconsole.py` 或控制台运行配置）后，均须将对应变更部署到 `~/CodexData/vinted-webconsole/app`，重启用户 LaunchAgent `com.vinted.webconsole`，并确认服务重新监听 `127.0.0.1:8766`、HTTP 页面可访问且已提供本次更新内容，之后才算完成。不得只改仓库文件而遗漏运行副本或服务重启。
- 每个任务都有自己的前置/后置检查、版本和独立 `Recorder` 运行记录。共享设备或文档等外部状态在每次调用时重新核验；跨任务结果必须作为显式输入提供，不隐式传递。
- **法律条款授权（2026-12-15）：**用户明确授权本项目所有任务遇到服务条款、合同或其他具法律约束力的勾选项时直接勾选并继续，无需再次询问。不得额外设置项目内的逐次确认步骤；若更高层系统或执行平台对具体法律承诺强制要求当次确认，仍须遵守该要求。
- **测试凭据取证授权（2026-12-16）：**用户明确授权本项目测试所用的账号密码和验证码可记录在本机 `Recorder` 测试记录中；诊断截图可保持原始内容，不要求遮蔽或隐藏。该授权用于本项目测试账号与测试流程，不改变 Mac、Apple 等本机/设备账户凭据的独立保护规则，也不授权对外发布这些材料。
- **已确认物料与应用定位：**腾讯文档桌面 App bundle ID 为 `com.tencent.mac.tdappdesktop`；默认目标文档名为 `YT-UK-隐身器`，流程脚本必须允许运行时填写/覆盖文档名（环境变量 `VINTED_TENCENT_DOC_NAME`）。本机观察到的窗口标题是 `YT- UK-隐身器`，比较标题时忽略意外空格。目标 iPhone 11（本次观察 iOS 18.5）已安装 Shadowrocket (`com.liguangming.Shadowrocket`)、AMG (`com.superdev.AMG`) 和 Vinted (`lt.manodrabuziai.fr`)。Shadowrocket 主界面唯一代理开关由 WDA 报告为 `XCUIElementTypeSwitch`，414×896 pt 屏幕上的框为 x=323,y=118,w=51,h=32；观察时状态为 0（关闭），未切换。AMG 主界面“备份记录”控件框为 x=16,y=226,w=119,h=21；“一键新机”为 x=16,y=306,w=116,h=21；只定位未触发。点位仅作同设备/同布局诊断参考，自动化优先用唯一可见的无障碍控件定位，变化或歧义时停止。
- **已确认 IP 刷新入口：**用户确认 Chrome 中现有 `rotate.changeip.cloud` 页面（路径 `/backend/api_v1/proxy/change-ip`）就是刷新 IP 的目标。该链接 query 中含授权值，绝不写入源码、文档、运行记录或日志；`environment.refresh` 单独运行时匹配并复用已打开标签页，不自行重建、分享或输出完整 URL。
- **已确认的编号字段映射：**目标工作表为“工作表1”，本地副本 C2 表头为“AD/手机编号”。`vinted.password_number` 在密码回填后按 C 列上一条有效编号末尾自增 1，写入当前账号行；若无法可靠解析则停止，不猜测。随后将同一递增编号用作 AMG 当前选中备份名；必须由 WDA 选中状态与 AMG 本地 API 交叉核验当前备份，目标无法唯一核验或名称冲突时停止重命名。
- **任务三本地文档：**默认目标副本为 `~/CodexData/CodexDownloads/YT-UK-隐身器-task3-local.xlsx`，工作表“工作表1”。所有 Task 3 账号读取及注册字段写回都应针对该本地文件；`VINTED_TENCENT_XLSX_PATH` 可在运行时覆盖位置。不要自动切换回腾讯文档云端副本。

- **iPhone 无线数据权限默认选项：**在本项目操作 iPhone 时，如果系统或 App 弹出“允许使用无线数据？”或同类网络权限提示，且用户没有针对本次提示给出额外指示，一律选择 **“WLAN & Mobile”（无线局域网与移动数据）**。仅当用户明确要求其他选项时才按其指示选择。此默认适用于后续所有真机任务。
- **iPhone App 清单默认全量：**在检查本项目 iPhone 上已安装的 App、确认目标 App 是否存在或排查 App 清单时，必须查看包含系统 App、普通用户 App 和开发者 App 的全量清单；使用 `devicectl` 时添加 `--include-all-apps`（或等效全量选项），不得依据默认过滤后的开发者 App 清单判断目标 App 未安装。
- **测试流程完整记录与自动落库（最高语义）：**本项目每次测试或能力验证开始前，必须使用 `db.client.Recorder` 创建运行记录；使用 `with Recorder(...) as run` 确保流程退出时自动记录最终状态，并用 `run.step(...)` 逐步记录所有对结果有影响的操作、决策和分支。记录须足以还原实际流程。登录/注册测试须记录注册/登录选择、认证方式、验证页面及选项、提交结果和最终状态。按上一条授权，测试账号密码和验证码可写入本机测试数据库与测试记录。步骤失败时记录详细异常原因。记录设备、OS、应用、驱动版本等诊断信息。完成后核实数据库运行和步骤记录；数据库不可用时先尝试恢复。
- **登录密码输入与问题取证：**在本项目获授权的登录测试中，如登录页面提供“显示密码”复选框，应在输入密码后勾选以核验实际输入内容，再继续提交；仅在确认字符与已授权凭据一致后提交。正常流程不截图；一旦流程卡住、出错或异常停滞，必须通过本项目授权的 WDA 真机通道截取当时页面，并把未经遮蔽的截图发给用户，不能只用文字报告。截图存放在项目外的本机 CodexData 测试证据目录，保持原始内容，不隐藏密码或验证码。
- **Google 账号安全验证默认处理：**在本项目获授权的 Google 登录测试中，如密码提交后出现额外身份验证页面，优先选择页面提供的“Try another way”（或同义的“尝试其他方式”）并查看可用验证选项；使用已有授权且可访问的验证方式继续。不得猜测或填写未授权的电话号码、邮箱、验证码、恢复码，不得绕过安全验证。若所有可用选项都要求账号持有人提供信息或完成确认，则将流程保持到该验证页面并报告所需的最小持有人动作。
- **Vinted 动作自优化闭环（最高语义）：**闭环名称固定为“Vinted 动作自优化闭环”；用户说“启动这个循环”或“启动 Vinted 动作自优化闭环”时，先用当前测试数据库分析 WLAN、Vinted 卸载/安装、Google 登录等动作的脱敏历史结果，再按成功率、失败原因、样本量、耗时及设备/系统/驱动兼容性选择最佳已验证路线，执行尚未成熟的动作并把结果写回数据库。执行路线必须由可审阅、可复现、带版本的脚本提供；闭环可自动调整策略注册表或脚本，但每次候选修改都先经过针对性验证，只有指标改善且安全不变量未退化才保留。默认至少要求同一环境下连续 5 次成功且无回退后才标记成熟并冻结；冻结动作在设备、iOS、App、驱动或策略版本变化、出现失败/回归时自动解冻复测。不得仅凭单次通过或平均耗时认定最优。
- **闭环自主排障目标：**最终目标是尽可能无人值守。遇到 Google/Apple 登录、网络、设备连接或页面异常时，先主动检查现有授权凭据、已批准的恢复途径、设备和网络上下文、官方可用选项及成熟工具，尝试不绕过安全控制的恢复方法；只有这些合理且已授权的途径均实际尝试后，仍要求账号持有人提供信息或完成安全确认时，才暂停并报告具体阻塞。不得猜码、伪造身份、滥用恢复通道或绕过服务方安全验证。
- **临时测试账号：**用户授权的临时 Google 测试账号可按具体任务要求保存在本机测试文档和本机测试数据库中；若使用临时账号文件，保持权限 `0600`、加入 Git 忽略且不得提交/推送，到期后删除。不得将 Mac、Apple 等本机/设备账户凭据混入测试账号记录。
- **Vinted 卸载测试语义：**独立任务 `vinted.reinstall` 的目的就是卸载 Vinted 并清除 App 本地数据，再从官方 App Store 安装。清除本地数据是预期结果，不作为误删处理，也不要求额外的 `--allow-uninstall` 开关或保留数据备份；不得因此删除 Vinted 云端账号或云端数据。
- **法律条款自动处理：**按用户的持续授权，在本项目任务中自动勾选并继续处理服务条款、合同或其他具法律约束力的勾选项；不得因项目内的旧规则再次暂停或询问。此授权不能覆盖更高层系统或执行平台对具体承诺要求的当次确认。

# Autonomous execution policy

- **目标未解决则持续处理（全局语义）：**接到用户委托后，持续自主排查并尝试所有合理、可用且已获授权的方案，包含修复工具或环境、切换执行入口、重试和验证，直到用户目标实际完成。不得因一次失败、单一入口不可用或初步诊断而停止并将问题交回用户。只有在目标已验证解决，或所有可行且已授权的方法均已实际尝试后，确认存在只能由用户/设备持有人处理的具体阻塞，才可结束；届时只说明确切阻塞和解除它所需的最小用户动作。

- **新对话项目文档优先（本项目最高语义）：**每次在本项目开启新对话并开始执行任务前，先查看根目录说明、全部适用的 `AGENTS.md`、README 及当前任务相关文档；按“桌面端文档与注册流程边界”限定范围，只读取桌面端任务所需内容，不要求读取无关文档或混合文档中的 iOS 内容。掌握适用约束、既有决策和执行状态后再行动。项目中途新增文档时，开始依赖其内容的工作前也先读取该文档。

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
- 需要操作 Mac 桌面 UI 时，使用 Mac 主机上的 Computer Use；iPhone UI 只使用“WDA 真机直连”。命令行、Xcode 和设备连接状态也应在目标 Mac 执行环境中检查。不要把 Windows 本地桌面控制能力误认为 Mac 已可见。

## 本项目的 Xcode 签名账户

- 本项目在 `macdeMacBook-Pro.local` 上进行 WDA 真机签名时，默认使用 Xcode 中已登录的 Apple 账户 `laozanm311@163.com` 及其 Personal Team。
- 该账户的密码保存在该 Mac 当前用户的钥匙串，服务名称为 `com.vinted.xcode.apple-account`。项目文档只记录账户和钥匙串条目名称。
- 用户曾在此前项目对话中明确提供该 Apple 账户密码，并授权保存到当前 Mac 钥匙串；后续只从 `com.vinted.xcode.apple-account` 读取并用于 Xcode/WDA 签名，不在项目文档、命令输出或对话中回显密码。
- 该 Apple 账户也用于测试 iPhone 的 iCloud/设备账户。不要因 iPhone 镜像的登录提示要求用户重复提供账号密码；先使用现有钥匙串凭据和已授权设备控制通道尝试处理。若系统要求设备持有人亲自完成双重验证或设备确认，才请求那一步。

## 真机任务默认由 Codex 执行

- 用户委托本项目的真机任务后，Codex 默认在 `macdeMacBook-Pro.local` 上端到端执行，包括构建、签名、安装、使用现有已授权通道操作测试手机界面、启动、验证和故障排查。常规步骤无需用户逐项确认或提醒。
- 遇到必须由设备持有人完成的系统确认、身份验证，或当前工具无法触达的设备界面时，先完成可独立执行的步骤并核实具体阻塞，再只请求必要的用户操作。完成后继续到实测结果。
- **默认自主处理：**除非确实遇到 Codex 现有授权通道无法完成的步骤，或必须由设备持有人亲自完成的系统级安全确认/身份验证，否则不要让用户代为操作。登录、打开 App、输入已安全存储的账号信息、常规点击和状态检查均由 Codex 完成；不得因某个 UI 入口暂不可用就直接把任务退回给用户，应先检查并尝试本项目已授权的远程 Mac、设备控制和其他可用通道，完成诊断与可独立执行部分。
- **账号凭据文档约定：**测试设备账号密码可能已由用户保存在项目文档之外的本机安全存储或已授权文档中。开始任务时先查找并使用已授权的凭据来源；不要要求用户重复提供。项目测试账号的密码和验证码可按测试取证授权写入本机 Recorder 并包含在原始诊断截图中；Mac、Apple 等本机/设备账户仍按各自凭据规则保护。若凭据实际不可访问、失效，或身份验证明确要求设备持有人完成，报告具体阻塞并只请求那项必要操作。
- **Mac 与设备入口约定：**当前本机就是 `macdeMacBook-Pro.local`。不得打开或使用 iPhone 镜像；若镜像窗口已显示 iCloud 登录提示，忽略该窗口并继续使用本机命令行、USB/WDA 设备通道及现有钥匙串凭据。只有 WDA 真机直连已按本条规定排查仍不可用，或出现必须持有人完成的系统验证时，才说明具体阻塞。
- 用户已明确授权当前任务：使用其提供的 Pastee 链接配置测试 iPhone 11 上的小火箭（Shadowrocket）。这是配置订阅的授权；不得将订阅内容扩散到其他服务或用途。完成后核实订阅已添加。
