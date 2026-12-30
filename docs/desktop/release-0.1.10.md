# AutoVinted-bit v0.1.10 发布记录

北京时间 2026-12-30 01:12 完成官网切换，01:12:52 完成公开下载校验（UTC 为 2026-12-29 17:12:52）。官网两处版本均为 v0.1.10 / 326.0 MB；固定下载和应用内更新清单同时更新。

- 官网：[https://43.139.54.101/](https://43.139.54.101/)
- 固定安装包：[AutoVinted-bit-Setup.exe](https://43.139.54.101/downloads/AutoVinted-bit-Setup.exe)
- 版本化安装包：[AutoVinted-bit-0.1.10-Setup.exe](https://43.139.54.101/downloads/updates/AutoVinted-bit-0.1.10-Setup.exe)
- 更新清单：[latest.yml](https://43.139.54.101/downloads/updates/latest.yml)

实际安装包为 326006399 字节。SHA-256：`4ab065f53312b32246823222625f000c1190c4d2341cd3a99fff94af128bb84c`。SHA-512（清单 Base64）：`ChSMf75FyMWtEtm2X5OcZXYzwBFI1SWY31uBWKvASVZ2DBgvZEqBWaAESvDQg7urKaY+J8DH2YlP8nW/B7zEng==`。

本次发布当前工作区的编译版本，保留已有注册页面等待、入口跳转容错及明确拒绝后的自动清理逻辑。版本由源码 v0.1.9 升至 v0.1.10，保证高于线上 v0.1.6 和此前内部测试版本；官网说明同步为独立导入、共享心蓝及自带运行环境的当前用法。未修改服务端代码或数据库结构，未发起新的真实注册或验证码请求。

## 构建与实际运行

`npm run deliver:desktop` 构建并正常重启源码应用，通过实际加载回执验证 AutoVinted Local 主进程 31256、Worker 22404 和新前端资源。正式 NSIS x64 包使用项目同一隔离 Python 3.13.11 / pywinauto 0.6.9。按用户既定个人使用规则未配置 Windows 代码签名。

候选包先通过版本化公开地址完整下载，再将该下载文件真实安装到本机 D 盘独立验收目录。安装退出码为 0，Windows 文件版本为 `0.1.10.0`；实际应用版本为 `0.1.10`，原生标题为「AutoVinted」。安装后的 ASAR 与构建逐字节摘要相同，注册模块与已测试编译文件相同，默认线上地址为 HTTPS 443。

内置 Python 全目录摘要为 `cb8b822ade73853da7800af44476dc6818f860d7fb006450fa1eadd53bc53851`，与开发验收目录一致，隔离模式及原生依赖导入通过。安装包注册模块 SHA-256 为 `39d7bec3013a1a7937abc9bb9e2a0863e70534691ace72f6ec731391fa1eb264`，与此前 191/192 真实观测使用的模块一致。

## 验收结果

| 项目 | 实际结果 |
| --- | --- |
| 单元测试 | 138/138 通过 |
| 注册入口导航模拟 | 11/11 通过 |
| 注册表单与提交后页面模拟 | 16/16 通过，恢复没有新增提交，外部请求为 0 |
| 会话阻断模拟 | 14/14 通过，覆盖拒绝、可见 iframe、隐藏内容排除及迟到阻断 |
| 开发与打包 Python | 运行依赖及完整摘要一致 |
| 真实安装版登录与重启读回 | 两次启动均读回线上 203 个账号、21 个批次；Worker、Recorder、线上 API 均就绪 |
| 191/192 留存 | 两次读回仍为未注册、清理 deleted、窗口为空；未重新注册 |
| 不可达 API | 拒绝登录，不回退本地业务数据库 |
| 公开候选、固定包、版本化包 | 完整下载的大小、SHA-256 和 SHA-512 均一致 |
| 更新清单及旧版本 | latest.yml 为 v0.1.10；旧 v0.1.5 / v0.1.6 文件仍返回 200 |
| 下载及 HTTPS | no-store、0–1023 字节 206 响应通过；HTTP 官网/下载 301，API 308 |
| 官网与服务 | 两处版本、大小、固定下载链接核对通过；Nginx 配置通过，API health=ok |

安装测试使用独立用户目录和验收模式，未启动正式账号任务。此前 191/192 的真实流程终态是平台拒绝、未注册，本轮不把模拟场景通过或安装验收当作 Vinted 注册成功。未重跑完整邮箱验证、iOS 真机流程、指定设备业务写入及完整升级矩阵；此前更新器专项验收保留，详见线上部署记录。

## 发布与证据

新目录为 `/var/www/autovinted/releases/20261230-v0.1.10-4ab065f53312`。全部文件校验后原子切换 `current` 并重载 Nginx；旧目录 `/var/www/autovinted/releases/20261228-v0.1.6-e90056a3c3b0` 保留。旧版本化安装包复制保留，避免已取得旧清单的客户端下载中断。内部发布回执保存在服务器备份目录，不放入公开站点。

本机证据目录：[autovinted-release-0.1.10-20261230](D:/CodexData/CodexDownloads/autovinted-release-0.1.10-20261230/)。构建、回归和打包 Recorder 为 `484f8ef4-24f0-4e2f-849f-758acc716f4d`，七项步骤全部通过；发布汇总 Recorder `5217dedc-1b41-47a9-8140-203265bc9172` 已写入并读回 passed，库为 `release-evidence.sqlite3`。关键回执包括 `validation.json`、`install.json`、`packaged-smoke.json`、`public-candidate.json`、`activation.json`、`public-final.json`、`final-recorder.json` 和官网/安装版截图。脚本、日志、模拟截图均仅留本机，没有对外发布测试数据。

发布源分支保持 `AutoVinted-bit-ios`，HEAD 为 `de2daa1361258e0a446dd588ab4cc5ec5dce74a1`，包含已有未提交修复及此次版本/网站更新；没有创建主分支集成、提交或推送。构建前差异及发布源差异保存在证据目录，实际执行版本以安装包和模块摘要为准。

## 过程中的测试脚本修正

第一次实装核验误要求文件版本恰为三段 `0.1.10`，实际 Windows 资源为四段 `0.1.10.0`；安装已成功，修正断言后复用同一安装目录，没有重复安装。第一次界面断言误用 link 角色定位工作台，30 秒超时；改为页面实际的「工作台」无障碍标签后，两次启动读回通过。原失败 JSON 与日志另存 `packaged-smoke-first-ui-timeout.*`，没有伪称首次通过。注册模拟中预期注入的文档替换异常被恢复分支处理，最终无重复提交。

复用现有 deliver、Python 摘要及更新暂存脚本；本轮安装、公网校验、原子切换和日志归档步骤已封装到本机证据目录脚本。后续用实际应用版本配合 Windows 四段文件版本核对，优先使用已确认的控件标签，避免重复安装和重复全量探测。
