# AutoVinted-iOS 刷新状态服务

此服务供 iOS 桌面端分享刷新链接的状态。它接收国家、不可直接还原为链接的标识、占用状态、剩余冷却时间，以及最近一次核实的结果类型和时间。账号、原始链接、授权参数、手机标识和任务编号留在本机。

## 启动

1. 创建独立的 PostgreSQL 数据库，并用迁移账号执行 `schema.sql`。如果发现原 AutoVinted-bit 的业务表，脚本会停止。运行服务使用单独的 PostgreSQL 账号，在该数据库授予 `public.ios_refresh_status` 的 SELECT、INSERT、UPDATE 权限。
2. 准备本机文件 `publishers.json`，每台电脑分配一个不同的发布端 ID 和密钥。用系统密码生成器生成至少 32 个 URL 安全字符的随机密钥，文件只允许服务账号读取。以下是结构示例，实际配置需替换示例值。

   ```json
   [{"id":"office-iphone","token":"replace_with_a_random_unique_secret"}]
   ```

3. 设置 `AUTOVINTED_IOS_STATUS_DATABASE_URL`、`AUTOVINTED_IOS_STATUS_PUBLISHERS_FILE` 及可选的 `AUTOVINTED_IOS_STATUS_PORT`。在本目录执行 `npm ci` 和 `npm start`。默认监听 `127.0.0.1:17876`。
4. 使用可信 HTTPS 反向代理转发 `/api/v1/ios-refresh-status` 至该端口。代理应覆盖上游的 `X-Forwarded-Proto`，并保持 PostgreSQL 和服务端口对公网关闭。将 HTTPS 基础地址及此电脑的密钥填入桌面端「刷新状态同步」。

旧的发布编号会被拒绝。一个发布端密钥对应一套本机数据目录，从备份恢复或换电脑时可分配新密钥。45 秒未更新时间标为过期，待核实状态仍单独显示。桌面端只读显示远端视图，刷新任务、设备占用和执行依据仍由各自的本机工作台管理。停用同步后，本机停止发布，其他电脑会看到已发布状态随时间过期。

0.1.24 起，系统配置中的刷新链接和同步列表分别显示最近一次结果。列表把结果时间和快照更新时间分别展示，所以能读回旧结果，同时看出当前状态是否过期。已核实链接状态表示从页面读回可用性或冷却时间。刷新已确认表示当次刷新结果已经核实。已有数据库可继续使用，旧客户端发布的快照仍可读取。升级服务端和发布端后，最新结果会随下一次同步发送。
