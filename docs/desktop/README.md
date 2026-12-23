# 桌面端文档

本目录只收录 Windows Electron 桌面端相关流程和实现文档。项目默认任务范围为 `desktop_app/`；除非用户明确要求 iOS 工作，不查看 `docs/ios/`。

## 文档

- [国家隔离](country-isolation.md) — 国家归属、数据迁移、任务上下文和验收标准。
- [单账号启动实测](launch-live-acceptance.md)：真实启动入口、故障修复和验收记录。
- [注册验证与支付方式验收](registration-verification-wallet.md)：邮箱自动验证、待验手机、支付方式采集与随机店铺密码的当前规则及验收结果。

- [比特浏览器 Vinted 桌面流程](bitbrowser-vinted-workflow.md)：桌面端队列、TXT 导入、窗口与邮箱绑定、执行状态及验收计划。
- [桌面应用说明](../../desktop_app/README.md)：Electron 应用结构、运行方式、配置及当前流程边界。
- [测试数据库说明](../../docs/test-database.md)：Recorder 数据库和运行记录约定（跨端共用）。

邮箱账号列表「启动」依次准备窗口和执行注册，英国站确认立即封禁时自动申诉。完成窗口准备后也可单独点击「邮箱注册」。详见[比特浏览器 Vinted 桌面流程中的注册阶段](bitbrowser-vinted-workflow.md#注册)。

- [注册验证与支付方式验收](registration-verification-wallet.md)：邮箱自动验证、待验手机、支付方式与独立店铺密码。
