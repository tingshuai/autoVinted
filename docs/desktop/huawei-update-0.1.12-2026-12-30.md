# 华为笔记本 v0.1.12 更新记录

目标设备 `LAPTOP-NOK78BB2`，通过已连接设备 `remote-control:env_e_6b0149d1873883248584f72acbd05fd1` 执行。用户明确授权发送远程更新指令。远程会话 `01a2c086-3656-7b20-b28c-7ddc68e0f5ce`；预检 turn `01a2c608-39a6-7e72-991f-7e053103a283`，安装 turn `01a2c614-a22a-7b71-9547-45420e8e037f`。

升级前运行 v0.1.11，本机执行中 0、待执行 0、导入 0；Recorder 完整且没有进行中的记录。本机无占用的 Bit 窗口或 iOS 任务；另一台设备的 iOS 任务占用一组网络配置，原样保留。即时复核后正常退出旧应用，不强杀业务任务。

安装包从官方 HTTPS 版本化地址下载至 `D:/CodexData/CodexDownloads/av12tmp`，326035219 字节，SHA-256 `96cd8e5e3c68e6c1e08b6bd8459f48636f177aa1dd5744d661510701fcb66193`；与正式更新清单的 SHA-512 一致。安装器及 TEMP/TMP 均使用短 D 盘路径，原安装位置和用户数据目录保留。

本机脱敏预检回执为 `av12tmp/huawei-preflight.json`，候选包校验为 `av12tmp/huawei-candidate.json`。安装已完成，实际结果如下。

## 完成与限制

安装器退出码 0；原目录实际启动新版，界面与 ASAR 均为 `0.1.12`，文件产品版本 `0.1.12.0`。安装包 SHA-256 与正式发布值一致。

原用户目录保留，Recorder SQLite 完整性校验通过，57 份场景证据仍在。线上 API 正常，英国账号及 189–194 六条记录可独立读回。未改变其他设备的网络占用，未启动新的业务任务。

新版停在登录页，按项目规则由用户点击「登录」。因此升级后应用内队列读回尚未完成，不把独立 API 查询当作应用内登录后验收。升级前无执行中、待执行或导入任务；没有需要迁移的未开始队列。

远程脱敏回执 `D:/CodexData/CodexDownloads/av12tmp/huawei-update-result.json`。主机归档 `autovinted-release-0.1.12-20261230/huawei-remote-report.json` 标明远程执行报告来源。
