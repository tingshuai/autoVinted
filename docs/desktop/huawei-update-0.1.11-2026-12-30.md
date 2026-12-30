# 华为笔记本 v0.1.11 更新记录

2026-12-30 已在 `LAPTOP-NOK78BB2` 原位安装并启动 AutoVinted v0.1.11。通过用户已连接的远程设备通道执行，设备标识 `remote-control:env_e_6b0149d1873883248584f72acbd05fd1`，会话 `01a2c086-3656-7b20-b28c-7ddc68e0f5ce`，更新 turn `01a2c57e-3ad7-72e0-859e-cb7141e0e873`。

原路径保持 `D:\CodexData\CodexDownloads\AutoVinted\AutoVinted.exe`。更新前 v0.1.10，执行中 0、待处理 0、历史失败 6，Worker、Recorder 和线上 API 就绪。保存并读回升级前回执后正常退出旧应用，确认安装目录下进程退出，再执行原目录覆盖安装；没有强杀账号任务。

安装包从官方 HTTPS 下载到 `D:\CodexData\CodexDownloads\av11tmp`，安装临时目录同样使用该 D 盘目录。326031229 字节，SHA-256 为 `10e13b89705cabd36c42733ae38fb75734ac057166841c27cc31893e066fade3`，SHA-512 与正式清单一致。没有使用旧更新器的 C 盘下载缓存。

安装退出码 0。实际运行路径未变，界面和 ASAR 版本均为 `0.1.11`，Windows 文件版本 `0.1.11.0`。内置 Recorder 已运行，原用户目录 `C:\Users\Administrator\AppData\Roaming\autovinted` 和 57 份场景证据保留。Recorder SQLite 完整性为 ok，979 个运行记录可读。

使用已有授权登录信息独立核对官方 HTTPS API：健康检查正常，登录与业务查询均为 HTTP 200，读回英国 213 个账号，189–194 六条原记录存在；检查会话随后撤销，没有输出凭据。没有启动注册、取码、刷新 IP 或其他账号任务，没有修改源码、Git 分支或心蓝。

**尚未完成：**新版停在登录页。按项目的「记住账号密码」规则，由用户点击登录；本机 computer-use 技能也不允许自动操作认证界面。因此未把独立 API 查询当作登录后应用内队列读回通过。下一步只需用户在华为笔记本点击一次「登录」，再核对工作台队列和综合服务状态。

华为本机脱敏回执：`D:\CodexData\CodexDownloads\av11tmp\huawei-update-result.json`，升级前回执为同目录 `huawei-preflight.json`。主会话发布及验证记录见 [v0.1.11 发布记录](release-0.1.11.md)。
