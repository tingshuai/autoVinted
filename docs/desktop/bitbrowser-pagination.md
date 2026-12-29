# 比特浏览器分页与基准配置前置检查

2026-12-29，源码分支 `AutoVinted-bit-ios`。

## 故障与修复

英国账号 293、294 在准备窗口时显示 `BitBrowser baseline profile is missing`，窗口尚未创建，注册尚未开始。真实 Local API 有 102 个窗口，而原 `BitBrowserApi.list()` 固定只读第 0 页的 100 条；`VintedDesktop-Profile-001` 实际位于第 1 页，序号 2086。原流程在刷新 IP 后才检查基准，因此界面同时出现刷新成功与任务失败。

`BitBrowserApi.list()` 现在读取完整分页，按窗口 ID 去重，依据 `totalNum` 或无总数时的末页结束。后续分页读取失败、响应缺失、无效总数、缺少窗口 ID、重复页或清单提前结束均报实际错误，不返回部分清单冒充完整结果。

Worker 在刷新 IP 前确定本账号已绑定/同来源分组的既有窗口，或新建窗口所需的基准配置。创建阶段使用该检查得到的窗口 ID；基准确实不存在时明确提示并停止，不请求刷新 IP、不创建窗口。已有账号窗口不额外要求基准配置存在。

## 验收

执行：`desktop_app/runtime/python/python.exe -B desktop_app/scripts/bitbrowser-pagination-acceptance.py`。

- 构建成功，132 项 Node 测试全部通过，其中新增 11 项分页与窗口来源回归。
- 真实 Worker 隔离测试：102 条清单没有基准时，前置检查失败，刷新请求为 0；基准位于第二页时，检查通过后才发出刷新请求。后一场景在刷新边界由夹具结束，实际 IP 刷新、窗口变更和注册提交均为 0。
- 真实 Local API 只读核验：完整读回 102 条，第一页 100 条；2086 号基准不在第一页，完整列表和详情读回均正确。
- 正式源码交付脚本完成构建和正常重启：主进程 `33576 → 33708`，新 Worker `32088`。渲染入口加载通过，应用自身 Recorder 的 Worker 启动记录 `801a56b8-baf1-44cf-9df6-42bb17fc145f` 中 `adapters.js`、`worker.js` 摘要与构建文件一致。
- 重启后 Worker、Recorder 均就绪，应用停在正常登录页；线上数据状态提示先登录。没有重跑账号 293、294 的真实注册，不能将本轮验收描述为注册成功。

验收 Recorder：`b5806edd-0d32-45e8-9211-296ada12328e`。证据目录：`D:/CodexData/CodexDownloads/vinted-test-evidence/bitbrowser-pagination-34d74e0d-47c9-41de-9a53-9f4a2c1cfd58/`，内含独立证据数据库、逐阶段日志、验收回执及用户提供的原始报错截图。重启回执：`D:/CodexData/CodexDownloads/vinted-test-evidence/production-restart.json`。

## 固化经验

“未找到”只能由完整清单支持；窗口数跨越 100 条的边界必须纳入回归。先检查确定性前置条件，再执行 IP 刷新。重复的构建、隔离 Worker、只读实机、重启与加载摘要核验已封装到验收脚本，避免手工重复执行和遗漏 Recorder。验收脚本与现有交付脚本各构建一次，后续若优化构建复用，应继续验证源码和产物摘要一致。
