# AutoVinted-bit 线上数据上线记录

## HTTPS 访问（2026-12-28）

官网、固定安装包地址及线上业务 API 的标准入口分别为 `https://43.139.54.101/`、`https://43.139.54.101/downloads/AutoVinted-bit-Setup.exe` 和 `https://43.139.54.101/api/v1/`。明文官网及下载请求以 301 跳转到 HTTPS；明文 `/api/` 以保留请求方法的 308 跳转；不保留 HTTPS 80 端口。Let's Encrypt 免费 IP 证书由服务器定时任务自动续期，deploy hook 在续期后重载 Nginx。新安装包和未来应用内更新清单统一使用标准 443 端口；旧安装版需要从官网下载覆盖安装一次以获得应用内更新入口。

Nginx 已改为 80 端口只接收明文 HTTP，443 端口处理 HTTPS；旧 TLS 80 请求已无法握手。公网实测 HTTP 官网 301、明文 API 308、HTTPS 官网与 API 200；证书校验和续期模拟均通过。桌面端 v0.1.5 未签名安装包内部的 API 与更新源均指向 443，SHA-256 为 `BF8BBF1091C2C3B6B6D7E11D649E22008AC2D89E05D7202EEE64EAEC9B279589`，大小 154905530 字节。发布前已从公网候选地址完整下载并核对 TLS、大小、摘要、`Cache-Control: no-store` 及 206 分段响应。同一下载文件已在无系统 Python 的 Windows 10 安装到自定义目录，启动后显示「当前版本 v0.1.5」，安装目录包含隔离 Python，更新源指向 HTTPS 443。构建和 79 项单元测试通过。用户取消了发布前在指定设备进行完整心蓝导入和线上数据验收的要求；这些业务场景没有在本次正式包上实测。2026-12-28 已切换官网固定地址，公网重新下载的安装包摘要与候选包一致。

发放支持跨设备占用状态的新客户端前，对目标线上库执行 `online_service/migrations/004_network_window_observation.sql`。该迁移为占用记录增加窗口核实信息。跨库同步或恢复时，旧窗口占用须由所属设备重新核实。两台 Windows 用同一隔离线上库核对关窗、手动保留、断线重连及并发分配。

## 应用内更新候选验收（2026-12-28）

工作区客户端版本为 v0.1.5。先前使用独立应用标识、临时测试签名和隔离的 HTTPS 更新源验证队列收尾。用户随后确认个人使用版本不要求代码签名。再次使用独立应用标识和隔离 HTTPS 更新源，以实际未签名 NSIS 安装包完成 v0.1.5 → v0.1.6 下载、SHA-512 校验、覆盖安装、自动重开；再次启动后版本栏显示 v0.1.6 且无更新按钮。发布前已备份业务库并执行 `online_service/migrations/005_update_pending_queue.sql`，核对业务角色权限。官网固定下载文件和版本化更新文件使用同一份安装包；公网下载两份文件的 SHA-256 和更新清单的 SHA-512 均一致。发布步骤见 [Windows 应用内更新](../../desktop_app/README.md#windows-应用内更新)。

本次数据库备份为 `/var/backups/autovinted/autovinted-before-v015-publish-20261228T073332Z.dump`，已通过 `pg_restore -l` 核对。线上 `desktop_update_queues` 表已创建，业务角色具备读写权限，发布后 `/api/v1/health` 返回正常。发布目录为 `/var/www/autovinted/releases/20261228-v0.1.5-bf8bbf1091c2`；公网安装包为 154905530 字节、SHA-256 `BF8BBF1091C2C3B6B6D7E11D649E22008AC2D89E05D7202EEE64EAEC9B279589`，版本化更新包的 SHA-512 与公开 `latest.yml` 一致。固定下载地址和更新清单均返回 `Cache-Control: no-store`，安装包分段请求返回 206。

在无系统 Python 的 Windows 10 Enterprise LTSC 19044 上，首次将 NSIS 安装包安装到自定义路径。隔离账号 #902 的业务数据经过 HTTPS 和项目的线上服务读写，服务连接独立 PostgreSQL 测试库。

- 更新服务返回 HTTP 503 时，登录页仍显示本机版本。服务恢复后，点击「重试」发现新版，工作台和邮箱页均可发起更新。
- 下载完成时，正在等待连接心蓝的 TXT 导入继续保留，更新器显示「导入邮箱」并阻止清空待执行队列。选择「稍后安装」恢复操作，取消本次导入后可继续安装。
- 通过数据库触发器延迟测试账号的状态写入 12 秒。继续安装时更新器等写入完成，再保存队列并覆盖安装。系统观测到新版进程在原路径自动打开。登录后客户端读回队列中的 #902 及写入后的账号状态。
- 清空测试队列后再次点击更新，在空闲状态完成覆盖安装与自动重开。新版本检查同版本清单后隐藏「更新」按钮。
- 窄侧栏首次实装曾截断版本尾数。调整水平间距后再次安装，149px 版本栏内完整显示版本号和按钮，13px 正文的实际内容宽和可见宽均为 98px。
- 测试清单返回错误 SHA-512 时，v0.1.8 明确报告「下载的安装包校验失败」，继续运行旧版。恢复正确清单后点击「重试」，实际安装并自动打开 v0.1.9。登录读回隔离账号 #902 状态，并从原用户目录的 Recorder SQLite 读回升级前同一条隔离证据。

安装包大小、SHA-256、界面截图、进程版本和执行时间记录在本次验收机的 `D:/CodexData/CodexDownloads/autovinted-update-acceptance-20261228/results/`。这些记录对应隔离测试数据。未签名升级的独立测试结果位于 `D:/CodexData/CodexDownloads/autovinted-unsigned-update-qa/results/`。

## v0.1.4 候选与线上增量（2026-12-28）

- v0.1.4 候选安装包当时暂存到官网候选地址 `http://43.139.54.101/downloads/candidate-ab25ad8c9bae-AutoVinted-bit-Setup.exe`，大小 150285625 字节，SHA-256 为 `AB25AD8C9BAE8B197DF06A39E28216F7BDCE7D3FFFFE1207A33D78C77FDA3E4B`。当时固定下载地址仍为 v0.1.3；此前设定的华为笔记本同包验收发布门槛已由用户取消。
- 对比原本机库与线上库：原本机 88 个账号、15 个批次均已在线上；线上现有 93 个账号、19 个批次。15 个账号的公开复查及备注在线上更新较新，未用本机旧值覆盖。原本机账号 130、157 在 2026-12-28 新增明确注册、封禁和申诉记录，线上原记录仍为未注册。核对国家、来源批次、原文件摘要、邮箱摘要、两对网络配置和本机设备归属后，仅将这两个账号的注册事实、窗口绑定、已完成申诉和待执行复查同步上线。原本机数据保留；线上备份为 `/var/backups/autovinted/autovinted-before-v014-local-sync-20261228T030621Z.dump`，本机备份为 `D:/CodexData/CodexDownloads/autovinted-release-0.1.4/backups/autovinted-local-before-v014-sync-20261228.dump`。线上读回两账号均为「已申诉」、注册事实为 true，申诉及复查记录各两条；候选安装版登录、读回、保存配置及重启读回通过。同步没有导入截图中的 TXT 文件。
- 桌面构建、77 项单元测试、线上服务 4 项测试和独立工作台队列夹具通过。夹具验证入队、停止派发、继续执行及收尾，不代表华为笔记本的真实队列测试。

## 可选业务验收

需要专项回归 Recorder 时，可在原故障设备和无预装 Python 的 Windows 上用隔离账号及同一安装包执行测试。核对 Worker、Recorder、线上 API 状态、证据库故障时的队列拦截、恢复后并行运行、业务结果和窗口收尾，并记录实际结果。此项不再是官网发布前置条件。

需要专项回归邮箱导入时，可在无开发环境的 Windows 上使用已授权的测试邮箱，从「导入 TXT」执行格式校验、国家查重、线上存档及应用读回，检查全心蓝离线、重启保留及重复导入。心蓝连接、API 同步和桌面分组不再属于导入验收。此项不再是官网发布前置条件。

以下为旧版导入验收脚本说明，只用于回溯历史，不能直接作为当前共享流程的执行指令；新验收范围见[共享心蓝服务](xinlan-shared-service.md)。

旧版可由 `desktop_app/scripts/packaged-online-import.mjs` 驱动实际界面。提供已安装的 `AUTOVINTED_PACKAGED_EXE`、受保护的 `AUTOVINTED_OPERATOR_PASSWORD_FILE`、专用的 `AUTOVINTED_ONLINE_IMPORT_PROFILE`、`AUTOVINTED_ONLINE_IMPORT_FILE` 和 `AUTOVINTED_ONLINE_EVIDENCE_DIR`。首次连接测试设置 `AUTOVINTED_ONLINE_CONNECT_XINLAN=1`，使用全新用户数据目录和已登录且有 HTTP API 授权的心蓝。分别核对 MS 邮箱辅助插件总开关原来关闭和原来启用时的回执。提供另一份新的 `AUTOVINTED_ONLINE_SECOND_IMPORT_FILE` 验证重启后复用。记录 Windows 测试环境、安装包 SHA-256 和实际导入结果。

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

- 原公网 443 阻断已解除。当前 HTTPS 443 候选包还需完成上述实机验收并替换官网固定下载；在此之前固定地址仍分发旧版，安装后无法连接线上业务服务。
- 当前为一个授权操作员共享一套业务库，没有自助注册或多租户隔离。安装包未配置 Windows 代码签名证书。
