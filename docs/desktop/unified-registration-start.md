# 统一注册启动（实施记录）

分支：`feature/unified-registration-start`；基线：`ec0552c`（`AutoVinted-bit-ios`）。

目标：单行与队列、比特与 iOS 使用同一注册资格和任务归属；路线属于本次任务；取消空队列自动选账号和独立邮箱注册入口。明确失败后可在任意设备重选路线，旧窗口异步清理，旧资源保持占用，已注册及结果不明不得重复注册。

实现边界：复用现有比特、iOS、心蓝、Recorder 执行器。账号字段作为当前任务的兼容投影；任务独立保存开始快照、结束快照和 Recorder 关联，历史不删除。服务端用当前任务编号阻止旧客户端及迟到结果修改新任务。执行中任务不强行接管；失联不自动视为未提交。

验收：真实 PostgreSQL 事务和并发争抢；跨设备失败重试、两方向路线切换、旧资源未释放隔离、已注册/未知拦截、旧任务写回拒绝、旧设备清理不影响新绑定；Electron 实际账号选择、空队列行为、启动菜单、单行与队列入口；构建及相关回归测试。隔离验收不操作线上真实账号。

状态：实现及隔离验收完成，0.1.13 候选已打包；迁移 014 已在线安装并再次核实。当前分支已整合 iOS 申诉与共享心蓝额度代码，本轮不替换官网安装包、不注册或修改真实业务账号。

## 验收结果

- TypeScript 与 Vite 生产构建通过，仅有既有的 bundle 大小提示。
- 单元回归 163 项全部通过，无跳过。Recorder `c1e115f1-a788-4768-bed7-12bb4f178ea2`。
- 真实 PostgreSQL + Electron 重启验收通过：并发只允许一个当前任务；比特↔iOS 分配；外机失败窗口延后清理；旧网络继续占用；旧任务与旧客户端写回拒绝；已有账号/结果不明拦截；清理不触碰当前窗口；独立任务快照保留；DML 受限角色执行；iOS 桥接实际事务保存；重启读回。Recorder `611f55a3-a8d2-4853-84a4-8f5e24ecc189`，12 份任务快照。
- 真实 Electron 单行菜单、勾选入队、两条路线选择、旧邮箱注册按钮移除、空队列两个启动入口拒绝均通过；单行可在外机失效窗口存在时启动，受控前置失败结束任务。Recorder `d493bdc5-dda3-45bd-a1ca-57b9ecef4e5a`。
- 完整工作台通过真实 Worker 和 Chromium fixture 完成三条账号的提交、受保护设置读回、停止/恢复调度、保留期结束关窗和网络释放；空队列不自动收集。Recorder `fd89e98b-aaa9-4b46-8b0c-5c4a50886357`。
- 外机旧窗口未清理的失败账号通过工作台完整重试，旧提交归档、新提交接受且旧窗口仍在待清理。Recorder `3f799d59-39dc-4367-aaab-aeafc6e6870e`。

原始日志位于 `D:/CodexData/CodexDownloads/vinted-test-evidence/unified-registration/<Recorder编号>.log`。新验收使用各自独立的 SQLite Recorder，避免并行测试共享服务在一方退出后中断另一方。证据库：PostgreSQL/重启 `ecf8ac545a3c9e9f.sqlite3`，单行 `460e29618a2c4d71.sqlite3`，跨设备完整重试 `0b3eacc1dc174ffe.sqlite3`。

已打开核对的 fixture 截图：`D:/CodexData/CodexDownloads/registration-retry-ui-h2dL1B/retry-selection.png`、`D:/CodexData/CodexDownloads/vinted-test-evidence/workbench-fixture-OR7G5u/stopping.png`。模拟截图不进入真实场景库。

范围说明：测试实际运行产品桌面、数据库和 Worker；Vinted、比特 API、心蓝服务及手机资源为隔离 fixture，不代表真实平台注册或真机全流程验收。没有请求真实验证码或注册真实账号。

## 修复及流程经验

- 统一证据分类后，原先依赖“店铺密码/历史路线/清理完成”的测试改为验证新的统一规则；旧同步清理测试由真实 PostgreSQL 任务和延后清理测试替代。
- 完整队列旧脚本预期自动收集，已改为明确选择；其首次失败保留原始日志，没有把旧预期当成产品回归。
- 重启实测发现验收库补齐旧可选字段会触碰任务围栏；现在仅补齐没有任务记录的历史行，已重启复测。
- iOS 的点击完成时间在点击后回写，恢复必须同时检查点击前的 attempt 标记；不能只凭缺少 submitted_at 就允许重试。已覆盖点击期间中断。
- 构建曾遇到 Windows 文件映射短暂占用，重试后通过；测试输出统一 UTF-8，独立 Recorder 避免共享服务退出冲突。相关失败日志保留。

## 上线条件

生产先备份业务库，在事务中应用迁移 014，再更新参与执行的客户端。新代码登录时一次检查迁移，不在每次重试中探测旧迁移 012。旧客户端不能继续更新已被新任务接管的账号；所有清理只在资源所属设备进行。

## 分支合并核验（2026-12-30）

- 接续已开始的 `origin/AutoVinted-bit-ios`（`c7170de`）合并，保留统一注册启动规则以及 iOS 申诉、共用心蓝额度处理。入口保留当前统一任务签名，不恢复旧 `allowRetry` 参数；Electron 产物由 TypeScript 重新生成。
- 生产构建通过；桌面 Node 测试 181 项、服务端测试 35 项及相关 Python 测试 21 项通过。服务端真实 PostgreSQL 集成测试 1 项跳过，本次没有新增真机或线上业务验收。日志保存在 `D:/CodexData/CodexDownloads/vinted-test-evidence/commit-push-20261230/`。
- 合并冲突的生成文件统一从源代码重建，避免分别修改后不一致；核验日志仅输出结果摘要，完整内容保存在独立证据目录。

### 任务写回兼容与真库回归

- `ios-appeal-bridge.ts` 的可见封禁和申诉事务、`ios-mailbox-quota.ts` 的额度事务统一调用 `registrationTaskContext`。新注册要求当前且未结束的任务 ID；继续邮箱验证使用原注册任务上下文，兼容没有任务编号的历史已注册账号。迁移 014 的旧任务防写规则保持。
- 新增确定性脚本 `desktop_app/scripts/ios-task-write-pg.mjs`：在独立 PostgreSQL 库中应用真实迁移 014 和触发器，覆盖新注册、原任务已结束的邮箱恢复及历史账号恢复。额度保存、验证前封禁、单次申诉检查点、失败记录和回执保存均通过；不重复追加额度原因，不清除注册事实，不凭申诉认定邮箱完成。另验证旧客户端、错误任务和已结束任务的写回被拒绝，结束后删除测试库。Recorder `3efc7d5c-e1b5-41e7-9642-4a4d6dbfb71b`。
- 原统一启动的完整 PostgreSQL/Electron 重启验收通过，12 份快照保留，受限 DML 角色可执行流程且不能建表，Recorder `3ef9a6fc-0eb1-4f46-a2c3-78af39909319`。实际单行启动菜单、路线选择、空队列及外机旧窗口分支验收通过，Recorder `44dc28aa-e0ed-4ba1-bb93-60e86af45b19`。
- 本轮构建通过，桌面 Node 181 项、服务端 35 项、Python 21 项通过；服务端另一个独立 PostgreSQL 环境专项仍有 1 项跳过，不将其记为通过。新任务写回与统一启动的真库专项已单独执行。
- 线上只读核实：迁移 014 两张表、任务上下文校验函数及业务角色读写权限均完整；当时注册/iOS 运行任务及未释放 iOS 网络占用均为 0。不存在需要升级的数据库阻碍，未重复迁移、放宽校验或终止任务。
- 完整队列实测通过：真实 Worker 和 Chromium fixture 完成 3 条账号的提交与读回、停止/恢复调度、保留期关窗及网络释放，空队列不自动收集，最终租约为 0。Recorder `7307b920-bb9d-4409-a67f-b6e6f773e3be`；已打开核对 `workbench-fixture-qGWn0R/stopping.png`，模拟截图与真实图库独立。
- `npm run deliver:desktop` 构建和启动回执通过，Recorder `b8c40b31-fb04-4257-8380-aabd647e7ccd`。实际本工作区主进程 PID `13764`、Worker `34692`，加载 `index-DhVAqK8c.js` 与 `index-DO_eGlgs.css`；回执包含所有 Electron 模块摘要。
- `desktop_app/scripts/merge-live-readback.mjs` 在实际窗口完成已记住登录和只读验收，Recorder `15b6d5c3-0e55-4fb2-b657-362bd81b66e2`：线上账号读回 223 条，待执行队列为 0，Worker/Recorder/线上 API 均 ready，申诉、额度和统一任务模块存在于本次加载回执，无 renderer 错误，没有启动真实账号任务。截图 `D:/CodexData/CodexDownloads/vinted-unified-merge-20261230-204138/merged-desktop.png` 已打开核对。

后续修改独立事务写账号字段时，必须接入同一任务上下文，并用带迁移 014 触发器的真库测试验证；仅模拟 query 返回值无法覆盖数据库拒绝写回的情况。单独安装包候选仍对应其原构建，包含本轮合并的安装包需要重新打包验收。
