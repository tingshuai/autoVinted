# Vinted 自动化项目

当前项目处于自动化方案梳理阶段。目标是评估如何把手机 App、网页、账号验证和文档操作编排成可复用的自动化任务；具体业务流程尚未确认，也尚未开始实现。

## 默认可用电脑

- **问题解决约定：**用户委托的目标未完成时，Codex 持续自主排查、切换已授权方案、修复和验证，直到结果完成；不得因单一路径失败就停止。仅在所有合理且已授权路径均实际尝试后，仍有必须由用户亲自处理的具体阻塞时，才请求最小必要动作。
- 当前本机即项目约定中的 `macdeMacBook-Pro.local`。涉及 iPhone、Xcode 或 WDA 的任务直接在本机执行；不要把“远程 Mac”当成另一台需要重新连接的设备。
- **执行原则：**真机和账号相关任务默认由 Codex 在已授权的远程 Mac/设备通道端到端处理。除非确实需要设备持有人完成系统级安全确认、身份验证，或所有已授权工具入口均无法触达目标，否则不要要求用户代操作；先查找已授权的安全凭据来源、尝试其他执行通道并完成诊断。凭据不写入仓库或普通文档。
- Windows 与 Mac 的项目文件各自在本机保存，不会因设备连接而自动同步。Mac 任务应选择 Mac 上的本地项目；不需要为了 WDA 准备而复制整个 Vinted 项目。
- 当前已在 Windows 上检测到一台 iPhone 11（iOS 18.5）。其是否也通过 USB 连接到 Mac，尚未验证。

## 项目文档

- [自动化范围与执行环境](docs/automation-plan.md)：已提到的候选操作、当前电脑检查结果、候选技术路线和待确认事项。
- [本地测试数据库](docs/test-database.md)：本地 SQLite 测试记录结构、服务及数据约定。
- [自优化闭环](docs/self-optimizing-loop.md)：从测试结果、路线选择、动作脚本到成熟冻结和回归解冻的闭环规则。

## 当前工作区状态

可复用动作脚本与首版优化闭环位于 `vinted_automation/`。完整业务流程等待用户给出具体步骤后再编排。

```sh
python3 -m vinted_automation --help
python3 -m vinted_automation loop --once --wda-url "$VINTED_WDA_URL" \
  --udid "$VINTED_XCODE_UDID" --device-id "$VINTED_COREDEVICE_ID"
```
