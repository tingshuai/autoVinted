# 桌面端文档

本目录只收录 Windows Electron 桌面端相关流程和实现文档。项目默认任务范围为 `desktop_app/`；除非用户明确要求 iOS 工作，不查看 `docs/ios/`。

## 文档

- [v0.1.20 与 MCP 第一版发布](release-0.1.20.md)：安装包、云端迁移、OAuth 与私有 ChatGPT 接入操作记录。

- [ChatGPT MCP 第一版连接](mcp-connection.md)：私有 OAuth、官方 HTTPS 入口、数据库迁移和连接配置。
- [远程任务控制契约](remote-control-contract.md)：云端批次、本机执行器、单次启动授权、暂停和断线恢复。
- [第一版源码交付记录](mcp-v1-delivery.md)：实施范围、模块、客户端开关与未执行事项。

- [Session blocked 与明确未注册后的窗口清理](session-blocked.md)：注册拒绝证据、删窗解绑、备注语义、失败恢复与真实验收。

- [比特浏览器分页与基准检查](bitbrowser-pagination.md)：完整读取窗口列表，在刷新 IP 前核实基准，以及回归和重启生效证据。

- [页面等待整改](page-wait-remediation.md)：统一桌面端页面加载、独立提交与服务预算，以及长加载回归和部署验收证据。

- [注册入口跳转容错](registration-navigation.md)：账号 190 的文档替换异常、真实站点入口验收与不重复注册提交回归。

- [比特与 iOS 共用账号和设备列表](ios-integration.md) 记录集成分支的路线归属、工作台、设备展示和验收口径。

- [共享心蓝服务](xinlan-shared-service.md) 说明共享配置、独立导入、任务前邮箱准备、严格取码与换机验收。
- [心蓝邮箱 API 历史接入与验收](xinlan-integration-assessment.md) 保留旧本机同步、分组和邮件投递现场；旧分组要求不再适用。

- [封禁间隔与识别等待报告](ban-timing.md)：统计规则、等待与提前结束分支、历史账号回填及验收。

- [国家隔离](country-isolation.md) — 国家归属、数据迁移、任务上下文和验收标准。
- [单账号启动实测](launch-live-acceptance.md)：真实启动入口、故障修复和验收记录。
- [注册验证与支付方式验收](registration-verification-wallet.md)：邮箱自动验证、待验证手机号、支付方式采集与随机店铺密码的当前规则及验收结果。

- [比特浏览器 Vinted 桌面流程](bitbrowser-vinted-workflow.md)：桌面端队列、TXT 导入、窗口与邮箱绑定、执行状态及验收计划。
- [桌面应用说明](../../desktop_app/README.md)：Electron 应用结构、运行方式、配置及当前流程边界。
- [测试数据库说明](../../docs/test-database.md)：Recorder 数据库和运行记录约定（跨端共用）。

邮箱账号列表「启动」依次准备窗口和执行注册，各入口每次确认英国站封禁且尚未申诉时自动安排申诉。完成窗口准备后也可单独点击「邮箱注册」。详见[比特浏览器 Vinted 桌面流程中的注册阶段](bitbrowser-vinted-workflow.md#注册)。

- [注册验证与支付方式验收](registration-verification-wallet.md)：邮箱自动验证、待验证手机号、支付方式与独立店铺密码。

- [账号操作与启动流程验收](action-launch-acceptance.md)：按钮 loading、CDP 重连、原通知申诉回执和多账号实测。

- [打开窗口登录与状态复核验收](open-login-acceptance.md)：自动登录、账号归属核对及窗口 2251 的邮箱未验证误判修复。

- [待验证状态语义与验收](verification-status.md)：待验证邮箱、手机号、身份ID及第 9 条账号状态更新。

- [检测封禁后自动申诉](first-ban-appeal.md)：统一检测入口、持久化排队、防重复提交与按钮忙碌提示。

- [账号任务隔离](account-task-isolation.md)：不同账号并行、同账号/窗口互斥、独立 Worker、每次检测的自动申诉及验收。

- [刷新链接对的分配选择](network-pair-selection.md)：右侧勾选状态、线上持久化、比特与 iOS 分配限制及验收。
