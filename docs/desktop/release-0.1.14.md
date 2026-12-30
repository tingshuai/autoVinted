# AutoVinted v0.1.14 发布记录

2026-12-30 用户授权直接发布。源码提交 `9199ccd` 位于 `feature/unified-registration-start`，已推送 origin 同名分支。

安装包为 332,501,485 字节，官网显示 332.5 MB。SHA-256 为 `9bc7722604ea599705d620d24b850c74e5a0cd3a98bdf8e29bab826c3880f615`，SHA-512 Base64 为 `E9Wj0/aXf+BRuM3GYnyg7Dp4vSAJMTCyT+84aMH9s93frA8I6JtW0TDvr2LFNxS8wF6AGNwuGE4qZZa9J08okg==`。

本版增加随包 go-ios 1.3.2、RemoteXPC 启动及计划任务配置、Apple 服务检测、官方下载入口和「重新检测」。实现及本机验收见 [iOS 连接组件](ios-connection-bundle.md)。首次启用 RemoteXPC 需要 Windows 管理员确认。

## 线上结果

UTC 2026-12-30 13:39:05 原子切换至 `/var/www/autovinted/releases/20261230-v0.1.14-9bc7722604ea`。此前 v0.1.12 目录保留，历史 v0.1.5、0.1.6、0.1.10、0.1.11、0.1.12、0.1.13 更新文件仍可下载。

- 官网两个按钮继续使用 `https://43.139.54.101/downloads/AutoVinted-bit-Setup.exe`，页面版本与大小均已更新。
- 正式更新清单 `https://43.139.54.101/downloads/updates/latest.yml` 已切换至 0.1.14，关联版本化安装包及 blockmap。
- 固定下载和版本化安装包均从公网完整下载。大小、SHA-256、SHA-512 与候选一致，`Cache-Control: no-store`、206 分段响应通过。
- 正式官网在 1400、390、320px 下通过两个固定入口、版本说明、指南展开、13px 最小字号及无横向溢出检查，完整截图保存在本机证据目录。
- 用独立用户目录实际启动安装版 0.1.13，正式更新检查返回 `available`，目标版本为 0.1.14。
- `nginx -t`、重载、API 健康检查通过。HTTP 官网及下载 301、API 308 跳转至标准 HTTPS 443。

本次发布沿用已完成的 184 项 Node、91 项 Python 测试及 iPhone 12 / 16.6 随包 WDA 实测。iPhone 11 / 18.5 首次管理员启用及全新 Windows 环境仍待实机验收。

## 真实失败与恢复

服务器首次将整个 332 MB 文件读入内存校验，被系统以 exit 137 终止，切换尚未发生。改为 1 MiB 分块读取、同时计算两种摘要后通过，随后完成原子切换。后续服务端大文件校验继续采用流式读取。

服务器发布使用已登记的 SSH 别名，诊断只输出目标主机必要信息。证据目录 `D:/CodexData/CodexDownloads/av14publish` 包含 `activation.json`、`public-final.json`、`website-published.json`、`client-update-check.json`、截图及部署脚本。
