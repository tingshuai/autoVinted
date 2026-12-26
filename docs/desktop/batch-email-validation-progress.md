# 指定分组邮箱验证实测

目标：英国 `[GB] 邮箱批次01_20条.txt`（批次 42，账号 98–117），逐个验证窗口准备、注册及心蓝数字验证码完整验证。没有进入邮箱验证的账号保留真实终态，继续下一账号；不得重复已接受或结果不确定的注册。达到邮箱验证真实通过并完成代码固化、回归及运行实例加载核验后停止，不消耗其余账号。

验收：邮箱、官方发件人、收件人、本次请求后的接收时间匹配；填写回读一致且仅提交一次；受保护账号设置确认归属和邮箱已验证，保存后续待验证状态。所有测试通过 Recorder 记录；构建后重启桌面和 Worker 并核验实际生效。

当前：账号 98（窗口 2398）提交后复核为已封禁；账号 99（窗口 2399）提交时安全验证层遮挡隐私弹窗，首次结果未知，正式「打开」核实待验证邮箱；随后进入验证码页被返回首页，新请求复核已封禁，未取码或提交验证码。两者均不重复注册。账号 100（窗口 2400）表单明确提示邮箱已注册，已保存注册事实和拒绝本次候选的标记；不把新密码写入已有账号。账号 101 正在实测。测试入口 `scripts/batch-email-live.mjs`，必须用 `scripts/record-command.py` 包装。本批次当时按旧版本独立调用准备和注册，没有到达邮箱验证的账号正常终止，未执行申诉。这是历史测试范围；2026-12-24 用户随后确认的默认规则已改为各入口每次确认封禁且尚未申诉时自动安排申诉，详见[检测封禁后自动申诉](first-ban-appeal.md)。

证据目录：`D:/CodexData/CodexDownloads/vinted-test-evidence/batch-email/`。

已知诊断：首版验收脚本把 IPC 返回的国家误当成顶层字段；实际为 `fields.country.value`，已修正，失败记录保留。启动前无业务操作。仓库已有大量未提交变更，必须保留。

已修复：取码绑定本次请求时间并记录完整回执归属；验证码提交后受保护设置复核；安全验证层出现时在原观察时限内被动等待，不点击穿透或重复提交；正式「打开」确认历史提交接受后，仅从该次已保存候选恢复缺失店铺密码，不覆盖已有密码。

验证：49 项单元测试通过（12042cdf-6ca2-4b07-b4db-91708572369c）；邮箱浏览器回归通过（95a1205c-7b56-482e-8204-8a1a1d865fab），注册七场景及恢复通过（57e81d2c-b259-4919-8756-293b51bdf79f）。构建通过；生产重启 PID 37252（2fe8f494-7355-4aaa-9fe9-c5c50777295b）。尚未通过真实完整邮箱验证，不能报告完成。

后续：已注册邮箱分支及候选保护 10 项针对性测试通过（6234acee-958d-4ab2-aa06-a44ba47a318d）；实际账号 98/99 候选恢复、100 注册事实保存读回通过（662c64a3-b622-438e-a156-6a168bc4d024）。当时生产 PID 44132（df7efc6b-7b13-4401-a551-1fa97a46a8cb）。实际网页 DOM 不受浏览器保存密码提示影响；当前规则仍要求提示出现时点击 Never。

## 续测状态（从这里继续）

- 98、99、101、103：最终已封禁，均保留注册事实和该次接受的密码，未完成邮箱验证。
- 100：平台明确邮箱已注册，已保存注册事实；本次候选被拒绝，不能当作已有店铺密码。
- 102：迟到隐私弹窗阻挡提交点击，保留未知和原证据，未重复提交；新增保存后重新检查隐私弹窗和「指针/点击/同站 POST 全部为零才重试等待」保护。
- 104 正在测试；105–117 尚未运行。完整邮箱验证尚未实测通过。
- 新增保护已通过针对性浏览器回归（3d3d710d-c018-45db-b615-1c31ed370f75），完整单元测试 50/50 通过（afec4032-e6cb-4024-90df-0403b0f016db）。
- 用户要求所有场景记录及完整截图，已写 AGENTS.md。场景目录 `batch-email-scenarios.json`；运行 `python desktop_app/scripts/export-batch-email-scenarios.py` 导出含 Recorder 原始步骤的 `D:/CodexData/CodexDownloads/vinted-test-evidence/batch-email/scenarios.json` 及 `scenario-gallery.md`。
- 自动截图在 `registration-evidence.ts`，按场景去重，完整页面，不读取输入值和 URL query；真实图库 `.../registration-scenarios`，模拟截图独立到 fixture 临时目录。已留封禁、邮箱已注册、隐私弹窗、安全验证层、未确认提交及用户提供的浏览器保存密码提示截图。旧现场缺图明确注明，禁止用模拟补造。
- 截图实现曾在隐藏 Electron 夹具中等待渲染表面而挂起，已给捕获加 4 秒上限、夹具使用可见窗口，复测通过（b9c03dc4-f5b7-4d4e-b4b7-67b016d234a2）。构建曾遇 Windows 瞬时 mapped-file 锁，等待测试进程退出后重建通过（5d07db9b-5993-460b-9ea4-0d3e4c26f4b8）。失败均保留 Recorder。
- 若本轮未确认提交，使用 `batch-email-open.mjs <id> --verify` 正式打开复核后仅在待验证邮箱时接续独立验证；绝不再次注册。最终需审阅真实 Worker 场景和邮件回执、更新文档及图库、核实运行模块哈希和 UI，才能完成 goal。

最新：104 也已由正式打开复核为已封禁（61d28fe5-8812-44de-b361-a6f41c4da099），未到邮箱验证；105 起正在 `python desktop_app/scripts/batch-email-series.py 105` 顺序续测，首次完整邮箱验证通过即停止。生产 PID 41020，重启记录 bd3f422d-7517-4029-8d0b-87e10248667e。该脚本遇新技术错误会停止以便修复，正常未到达邮箱验证则继续下一条；进度文件 `batch-email/series-progress.json`。

续测至账号108：107直接确认封禁；108正式打开核对为待验证邮箱，随后独立验证遇官网导航/CDP超时，尚未取码或提交。已保存原生完整窗口并点从不关闭密码提示，因连接仍异常，关闭108浏览器进程并保留原配置；生产已加载最新诊断代码（PID44432，重启7ab4ef9f-c1de-4ac9-a422-ec70777ba676），正在重新打开108。109–117未启动。新增后台复查占用等待分支有真实截图及针对性测试；50/50单测通过（a4c3ff38-e47f-4c88-b952-a6c8fe8b8fe9），封禁与安全层同时出现优先封禁回归通过（9091e8a6-de10-47e8-b59f-a68ab0af17d2）。

账号108恢复连接后仍可核对待验证邮箱，但验证码地址返回首页；点击实际 Confirm email 入口后发现明确封禁。正式打开已保存已封禁并关闭窗口，保留注册事实，未取码/提交。真实设置页完整截图已保存，后台复查占用截图已保存。实际新模块与UI核验通过（bfbde4d7-ec5a-4240-b558-bd7eb86d92c0），隔离图库登录回归通过（2a8b25d6-3929-4d8a-b0de-9adc28a8aaac）。继续109–117。

最新续测：109、110复核均已封禁；111开始，112–117未启动。原生密码提示条件分支已实测（13b44cca-ccf4-45d8-9213-de6b3c5fc7cb），窗口不匹配/提示消失不点击且截图不重复（40aba4a1-dedf-43ab-a455-dbe98bb5924c）。构建通过443706eb-20a4-4fc6-88b0-f29cd220dba6，在110结束后、111开始前安全重启到PID43312（98dac804-24d0-44fc-80ff-50adfb62f062），runtime-reload.lock已解除。50/50单测通过fabda87a-df8f-40cc-a179-ec96708365a1。当前串行会话85572，父Recorder beb6bd43-a044-4de4-a550-3d715260279b。完整真实邮箱验证码验证仍未通过。

111已封禁，112继续。生产重启后的模块哈希及真实UI核验通过a809bdfb-63e7-4639-9488-80f2d85d6fba。现有导出17类情况、66次相关运行、414个有序步骤、14类截图；后续最终导出会包含剩余账号。当前没有完整数字验证码验证的真实成功样本。

112已封禁，113准备中（2026-12-24 12:01 UTC），114–117未启动。脚本会话仍为85572。新增独立浏览器测试宿主browser-fixture.cjs，模拟测试使用D盘隔离浏览器配置和图库，不再启动正式主进程/后台调度；登录、邮箱、封禁优先/迟到隐私弹窗/首页设置复核回归通过（5a2b8485-0e46-488c-abb1-8bebf3cc8546、90f6c2da-e82c-4bb4-9d02-c14e8eff2be2、95a54c95-8b66-41d4-a42c-0cdf4af80c20）。实际生产仍PID43312，无待重启代码变更；尚未完成真实邮箱验证码验证。

113已正式复核封禁（1036cfc6-b703-4d25-b80b-2e210f3aad60）；验证页只显示加载框架的现场已完整保存为email-code.png，不能算验证码输入页。新增分类用email-code-entry保存就绪输入页，email-code-request保存重发邮箱表单；保留历史email-code文件及记录引用。构建790c1906-6452-43e6-8672-085e86955bf2通过，针对性截图回归919031f7-2398-4a4b-a037-a8bec598f53b正在/已运行。85572串行会话因113未就绪而结束，恢复后应从114继续，严禁重提113。

邮箱输入页/加载页截图分离回归919031f7-2398-4a4b-a037-a8bec598f53b通过。生产已重启PID39072（c61570a5-b9e4-4ed8-8610-b37669493b96），当前串行会话4958从114继续，父Recorder de3bded2-c89b-49ff-b5c7-4790c9259d35；114当前准备，115–117未启动。独立验证脚本退出时有界移除自己的网络拦截器，避免诊断结束后遗留拦截。

最新纠正：用户要求完整流程验收。98–116 是此前分阶段测试，不能作为账号列表「启动」完整验收。116 已正式复核封禁；117 被维护门禁阻止，尚未执行任何账号操作。接下来从实际账号列表点击117的「启动」一次，覆盖准备、注册、验证及符合条件时的申诉；禁止重提98–116。手动账号列表「启动」和「打开」保留窗口，其余自动流程终态保存证据后关闭。

历史规则：当时由 AI 自动执行的测试在终态保存证据后关闭窗口。当前用户已取消“AI 测试必须关窗”的要求；后续测试保留窗口供复核，仅按被测产品自身流程或本次测试明确要求关窗。

最终已处理20条：17个已封禁、1个已申诉（117）、2个未知（100邮箱已注册且确认注册事实；102历史提交未确定）。98–116为此前分阶段测试；117通过真实行启动完整入口执行，注册终态未知后正常停止，再通过正式打开核实封禁并由自动申诉续接。117首次申诉客服已回复，但新文案导致旧识别器失败；修复后只恢复原回执，未二次提交，已写已申诉。所有20个测试窗口实际读回已关闭（4958cecb-6472-4ec2-ba6f-75954d6f7165），账号配置保留。真实数字验证码完整验证仍为0，指定组已无可安全重启注册的账号，不能标记目标通过。
# 2026-12-24 continuation (all-country inventory)

The production account-list UI and PostgreSQL inventory were re-read across all countries and imports. Only GB was present. Imports 44 and 43 each contained 20 records (IDs 138–157 and 118–137); batch 42 contained IDs 98–117 and was already fully attempted; batch 41 contained ID 97; batch 16 contained IDs 39–48; batch 13 was empty. Null-valued imported shop fields do not count as prior submissions. The initial eligibility function returned 41 eligible enabled accounts (ID 42 and IDs 118–157); accounts with accepted or uncertain submission facts were excluded.

The active sequential Recorder run is `dfb12a64-9f6c-4041-a681-3b5c509e052e`. It invokes the real account-list `启动` row per candidate and records per-account runs, screenshots, outcomes, and automatic window closure. Current durable checkpoint: `D:/CodexData/CodexDownloads/vinted-test-evidence/batch-email/series-progress.json`. At the last checkpoint, IDs 142, 148–154 had been visited after earlier IDs 138–141; account 155 was in progress. ID 151 failed at window preparation because IP refresh could not be confirmed. ID 148's first click failed before durable window/submit evidence and is still eligible for a later fresh eligibility check. ID 149 reached a registration error route; do not retry unless a fresh audit proves no submission facts and eligibility still permits it. Accounts 152–154 were confirmed registered via protected account settings and recorded as pending email; two recovery attempts reached `/users/verification/email_code`, while the other recheck timed out at the homepage. No numeric code was retrieved or submitted. Xinlan API business code 5 reported no matching Vinted message for ID 152. No account is counted email-verified.

The additional user-requested username semantic was tested against real accounts: accepted registration username was persisted before final ban/verification classification, and account 139's existing password no longer prevented username recovery. The code and rule documentation were updated. Production was restarted with the compiled changes; build and unit tests passed (61/61).

**Incomplete:** the 41-account candidate set has not been exhausted. Continue only from the checkpoint after re-running all-country eligibility, never resubmit accepted or uncertain accounts. The series stops only after a real single-submit numeric code flow is confirmed in protected settings, or every remaining eligible account has a recorded terminal result. No real email-code verification success is claimed.
