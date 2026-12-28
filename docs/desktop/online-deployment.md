# AutoVinted-bit 线上数据上线记录

发放支持跨设备占用状态的新客户端前，对目标线上库执行 `online_service/migrations/004_network_window_observation.sql`。该迁移为占用记录增加窗口核实信息。跨库同步或恢复时，旧窗口占用须由所属设备重新核实。两台 Windows 用同一隔离线上库核对关窗、手动保留、断线重连及并发分配。

## v0.1.4 候选与线上增量（2026-12-28）

- v0.1.4 候选安装包已暂存到官网候选地址 `http://43.139.54.101/downloads/candidate-ab25ad8c9bae-AutoVinted-bit-Setup.exe`，大小 150285625 字节，SHA-256 为 `AB25AD8C9BAE8B197DF06A39E28216F7BDCE7D3FFFFE1207A33D78C77FDA3E4B`。固定下载地址仍为 v0.1.3；候选尚须完成华为笔记本真实队列观察和无预装 Python 的干净 Windows 同包验收，验收前不切换正式下载。
- 对比原本机库与线上库：原本机 88 个账号、15 个批次均已在线上；线上现有 93 个账号、19 个批次。15 个账号的公开复查及备注在线上更新较新，未用本机旧值覆盖。原本机账号 130、157 在 2026-12-28 新增明确注册、封禁和申诉记录，线上原记录仍为未注册。核对国家、来源批次、原文件摘要、邮箱摘要、两对网络配置和本机设备归属后，仅将这两个账号的注册事实、窗口绑定、已完成申诉和待执行复查同步上线。原本机数据保留；线上备份为 `/var/backups/autovinted/autovinted-before-v014-local-sync-20261228T030621Z.dump`，本机备份为 `D:/CodexData/CodexDownloads/autovinted-release-0.1.4/backups/autovinted-local-before-v014-sync-20261228.dump`。线上读回两账号均为「已申诉」、注册事实为 true，申诉及复查记录各两条；候选安装版登录、读回、保存配置及重启读回通过。同步没有导入截图中的 TXT 文件。
- 桌面构建、77 项单元测试、线上服务 4 项测试和独立工作台队列夹具通过。夹具验证入队、停止派发、继续执行及收尾，不代表华为笔记本的真实队列测试。

## 官网发布验收

涉及 Recorder 的安装包先在原故障设备复现旧包报错并检验候选包，再在无预装 Python 的干净 Windows 上验收同一个 SHA-256 的官网候选包。两轮用隔离账号。确认工作台能分别读取 Worker、Recorder 和线上 API 状态。锁定证据库验证启动在占用配置、刷新 IP 及开窗之前停止，释放后验证两账号并行、运行中证据失败时业务结果仍可线上读回、窗口按实际情况收尾。重启 Recorder 和应用后分别检查证据和线上业务数据。安装目录和业务测试使用专用目录和隔离线上库。

在没有预装 Python 和开发环境的 Windows 上从官网候选地址下载安装包。将心蓝和比特浏览器放在自定义目录，核对自动发现及「本机客户端」手动选择。用有 HTTP API 插件权限的心蓝测试账号和授权的测试邮箱，从「导入 TXT」执行完整导入。核对线上账号与批次、心蓝 API 和桌面分组，退出并重新登录验证数据保留。原名和改名的相同文件均应复用首次导入的批次。

可由 `desktop_app/scripts/packaged-online-import.mjs` 驱动实际界面。提供已安装的 `AUTOVINTED_PACKAGED_EXE`、受保护的 `AUTOVINTED_OPERATOR_PASSWORD_FILE`、专用的 `AUTOVINTED_ONLINE_IMPORT_PROFILE`、`AUTOVINTED_ONLINE_IMPORT_FILE` 和 `AUTOVINTED_ONLINE_EVIDENCE_DIR`。首次连接验收设置 `AUTOVINTED_ONLINE_CONNECT_XINLAN=1`，使用全新用户数据目录和已登录且有 HTTP API 授权的心蓝。分别核对 MS 邮箱辅助插件总开关原来关闭和原来启用时的回执。提供另一份新的 `AUTOVINTED_ONLINE_SECOND_IMPORT_FILE` 验证重启后复用。记录 Windows 测试环境、官网候选包 SHA-256 和实际导入结果。完成后切换官网固定地址，重新下载并核对 SHA-256 和分段响应。

## v0.1.3 更新（2026-12-27）

- 官网两个下载按钮均指向 `/downloads/AutoVinted-bit-Setup.exe`，显示 v0.1.3 / 150.4 MB。公开文件完整下载为 150368534 字节，SHA-256 为 `CDD949A3528B1315267FDD1F00D1CC82738859584D9EB8F3594771D09FBB1F01`。已验证分段响应 `206`、`Cache-Control: no-store` 和线上 API 健康状态。
- 华为 BOHB-WAX9 和没有系统 Python 的 Windows 10 LTSC 19044 验证同一安装包。锁定 Recorder 证据库时，队列在分配网络、刷新 IP 和开窗前停止。运行期间故障测试中，两个窗口均正常关闭并释放占用，隔离业务结果保留。Recorder 自动重启和应用重启后分别读回本机证据及线上业务结果。
- 官网候选包实际安装到干净 Windows 的自定义目录。心蓝总开关关闭及开启两种初始状态均通过真实 TXT 导入、官方 API 归组和桌面核对。重启后原文件和改名文件复用原批次，新增账号及批次均为 0。复用保存的授权继续导入一份新样本，隔离线上库核实总共新增 3 个样本账号与 3 个批次。验收汇总 Recorder `dec7cb31-35a0-4141-b9ad-6714e8caa7de`。
- 验收修复覆盖线上刷新时间的 ISO UTC 编码、英文 WinForms 工具栏折叠菜单、经实测的心蓝 198×286 分组菜单和公告遮挡保存按钮时的定向操作。切换前备份业务库并应用 `004_network_window_observation.sql` 对应的可空列。生产账号 183、184 逐行摘要一致。发布 Recorder `71f9adab-65da-4df3-ae4f-6d63988d80a7`，备份 `/var/backups/autovinted/autovinted-before-recorder-v013-20261227T135647Z.dump`。

## v0.1.1 更新（2026-12-26）

- 官网固定下载地址已发布 v0.1.1。Windows x64 安装包为 131917698 字节，SHA-256 为 `760555B5548A162DE9B3362D5862E91E15AF94B0B6C368FA04EEF05132A090A9`。已从公网固定地址完整下载并核对哈希、分段响应及 `Cache-Control: no-store`。原站点和安装包保留在旧发布目录。
- 以首次迁移的原始快照为基准比对本机正式库和服务器，核对已登记的 Windows 设备及两个仍打开的绑定窗口。服务器备份验证通过后执行增量合并和 `003_network_refresh_results.sql`。共同步 51 条变动，涉及 10 个邮箱账号、16 条流程运行、7 条申诉记录、12 条复查计划及 6 条网络记录。合并后核对 88 个邮箱账号、15 个导入批次和两条 IP 刷新结果。
- 生产构建、74 项单元测试和独立消息栏验收通过。公网下载的预发布安装包与正式下载文件哈希一致。实装后通过线上登录、业务数据及刷新历史读回、网络配置写入和客户端重启读回。服务器数据库确认收到配置写入，断网时安装版明确报错。
- 验收证据位于 `D:/CodexData/CodexDownloads/autovinted-release-0.1.1/`。本机源库保留，变更前服务器备份为 `/var/backups/autovinted/autovinted-20261226T151846Z.dump`。

## 上线结果（2026-12-26）

- 官网固定地址 `http://43.139.54.101/downloads/AutoVinted-bit-Setup.exe` 已替换为 v0.1.0。安装包 131576000 字节，SHA-256：`1BFD3E7A9FCDD9D9AFDE18192C342F95A749B87BA92D46E324BDA0D25F758554`；原 v0.0.0 发布目录保留。
- 官网下载的安装包需要线上账号登录，业务数据通过 `https://43.139.54.101:80/api/v1/` 写入 VPS 上只监听本机的 PostgreSQL `autovinted`。安装包不含数据库凭据；断线时登录失败，不回退本机 PostgreSQL。
- 已从本机 loopback PostgreSQL 备份并迁移 15 个导入批次、88 个邮箱账号及关联业务表。原始备份在 `D:/CodexData/CodexDownloads/autovinted-online-migration/`，原本机数据库仍保留。导入原件、账号字段、自动申诉和窗口占用四类数据在统一 UTC 时区、排除新设备标识后，源库与线上库的行数和逐表摘要相同。
- 旧窗口绑定归属已按唯一的本机 loopback 来源迁移到当前安装设备；线上窗口租约、自动申诉按设备限制，网络配置对的占用仍是全局唯一。其他设备可以查看共享数据及处理未绑定账号，不能操作本机绑定的窗口。
- `autovinted-online.service` 和 PostgreSQL 在服务器上运行；`autovinted-backup.timer` 每日 03:30 UTC 备份并用 `pg_restore -l` 校验，保留 14 天。公网明文 `/api/` 返回 426，PostgreSQL 和 API 服务端口只监听 127.0.0.1。

## 实际验收

- 桌面端生产构建及 70 项单元测试通过；设备隔离和自动申诉的独立 PostgreSQL 验收通过。线上服务 4 项测试通过。
- 官网页面两处显示 v0.1.0 / 131.6 MB；公开安装包完整下载的字节数和 SHA-256 与构建产物一致，分段下载返回 206 和准确的 0–1023 字节范围，响应包含 `Cache-Control: no-store`。
- 从公开地址下载并安装至 D 盘后，实际启动安装版、登录、读回 15 个批次和 88 个账号、保存并读回系统网络配置、重启客户端再次读回均通过。将本地 PostgreSQL 端口强制设为 9、数据库名设为不存在的值后仍通过，证明安装版不依赖本机数据库。重启线上服务后再次通过。
- 将测试安装版指向不可达的 HTTPS 端点，登录界面明确报错，未进入业务工作区。公网 HTTPS API 健康检查通过；HTTP API 被拒绝；发布后证书续期模拟通过。
- 验收界面截图保存在 `D:/CodexData/CodexDownloads/vinted-test-evidence/online-public-installed-v0.1.0/`。

## 测试中发现并修正的问题

- 首次阶段安装版测试误启动了后台自动申诉，线上阶段库的账号 167 留为待处理。检查阶段库备份发现该账号没有保存申诉提交尝试，因此不能认定发生了新的提交；当时没有留存浏览器页面截图或独立 Recorder 运行，明确记为缺图、缺记录。之后加上仅供验收使用的后台任务抑制开关，重新从最终本机源库迁移；最终线上库该账号为已申诉，源库和线上库的对应摘要一致。正式运行不启用该验收开关。
- 首次 NSIS 构建把短暂暂存文件写到 Windows 默认系统临时目录。最终构建同时将 `TEMP`、`TMP`、npm 和 Electron 缓存指向 D 盘，并重新核对发布包哈希。

## 当前限制

- 云侧默认公网 443 尚未放通，因此官网仍通过 HTTP 下载。含账号数据的 API 使用公网 80 端口上的有效 TLS 证书，地址需显式包含 `:80`；证书自动续期已验证。
- 当前为一个授权操作员共享一套业务库，没有自助注册或多租户隔离。安装包未配置 Windows 代码签名证书。
