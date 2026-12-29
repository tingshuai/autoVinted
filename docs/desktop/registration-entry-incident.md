# 注册入口重复匹配（2026-12-29）

目标：解释账号 291/292 再次失败的真实原因，修复入口定位，并区分先前模拟验收与真实注册结果。

验收标准：真实首页同时有登录和出售入口时只选登录；兼容 fallback 和有名称无 testid 的登录入口；真正重复的登录入口仍停止；测试不填写或提交真实注册。

已核实：

- 22:25（UTC 14:25）账号 291、292 分别在 Recorder `d747d736-5dbd-40e7-a876-9c0992698270`、`28474ee9-7578-4c33-ae86-c5c19510bae3` 失败，均为「打开注册入口失败：注册页面匹配到多个可见控件，停止操作」。没有填写、注册提交或邮箱验证。
- 两个窗口的实时只读 DOM 均显示 `header--login-button`（Sign up | Log in）和 `header-upload-item-button`（Sell now）同时可见，均链接 `/member/signup/select_type`。原联合选择器 `header [data-testid="header--login-button-fallback"], header a[href*="/select_type"]` 因而返回两个元素，在按名称后备定位前即抛错。
- 当前 Worker 确实加载了整改后的注册模块，摘要 `30e609654fd6866ab452ead1803350969be5e808accf075aa2dcf3a3abce0426`，与失败运行一致。不是未加载新版，也不是之前 22 秒超时的重复。
- 先前注册模拟大多从表单开始；唯一首页入口夹具只放一个 fallback 链接，没有真实首页的 Sell now，因此漏测。单元/模拟通过不能代表这两个账号真实注册通过。

证据目录：`D:/CodexData/CodexDownloads/vinted-test-evidence/registration-entry-2026-12-29/`。`live-291.json`、`live-292.json` 为实时控件 DOM，PNG 为当前真实完整页面，不冒充失败时刻截图。原失败步骤的截图为历史同类复用图，该限制保留。

## 修复与验收

已完成：收紧 `registration.ts` 的入口选择器，优先匹配 `header--login-button` 和 `header--login-button-fallback`，缺少这些标识时沿用精确名称后备。取消对全部 `/select_type` 链接的联合匹配。真正重复的可见登录控件仍停止，不用 `.first()` 绕过歧义；输入、点击迟钝和单次提交规则保持原状。

- 新增 `scripts/registration-entry-smoke.mjs`，调用实际编译注册流程，从首页依次经过入口和邮箱选项，在填写前停止。覆盖真实结构的登录加出售、fallback 加出售、仅名称加出售、隐藏重复控件、真正可见的重复登录控件；同时核对出售按钮点击为 0、账号写入为 0、注册提交为 0。接入现有独立 Recorder 验收脚本的 `entry` 阶段。
- 旧代码在首个真实结构夹具确定性失败，保留 Recorder 与日志：`page-wait-remediation-20433a38-5926-4f99-9db1-453c4370eb4a/entry.log`。
- 修复后构建成功，现有 132 项单元测试全通过，5 个入口场景全通过。回执：`page-wait-remediation-78d67f70-9a6b-41e8-9688-75bed96e9af2/receipt.json`。
- 另跑现有 `navigation-pending-load` 首页开始的完整模拟注册，单次注册 POST、无重复提交、无外部请求，验收通过。回执：`page-wait-remediation-8e367d8a-81ac-4daa-90f9-bb38285a1d37/receipt.json`。以上目录均在 `D:/CodexData/CodexDownloads/vinted-test-evidence/` 下。
- 尝试核验原真实窗口的入口时，原窗口已按保留期流程关闭，CDP 拒绝连接；没有重开窗口、刷新 IP 或重新提交注册。该项未通过，日志和 Recorder 原样保留于 `page-wait-remediation-3f6e2a93-a3d1-432c-bdcb-31bbf9ca7f65/entry-live.log`。早先保存的两份真实 DOM 和完整截图支持定位原因，但不算修复后的真实入口通过。
- 最终构建成功，确认工作台 idle、活动任务 0、待执行队列为空后，通过应用既有接口重载空闲 Worker；没有重启主窗口，保留登录。生产 Recorder `7a06b0b4-4b2c-41f1-9091-620000d60855` 核实 Worker PID `8468` 加载的 `registration.js` 摘要为 `2170e02f93cf22833c6ede65822270901337327cc8e52435de4436f6705188fc`，与构建文件一致；Worker、Recorder、线上 API 均就绪。回执 `worker-reload.json`、`worker-loaded.json` 在本事件证据目录。

交付范围：源码版注册入口修复已交付并加载。没有打包、发布、提交或推送，没有改写两个账号的原失败结果；两个真实账号未重新注册，不宣称真实注册或邮箱验证通过。

固化经验：入口回归必须从首页开始，保留同时通往同一路径的不同业务按钮；既断言最终路径，也断言未点击出售入口。先前把“表单流程模拟通过”扩大理解为“真实首页入口兼容已通过”是本轮漏测来源。使用既有 Recorder 验收脚本完成复现、回归与日志归档，避免重复搭建测试服务；实时 DOM 只保留所需按钮信息，避免无关字段和凭据进入诊断输出。
