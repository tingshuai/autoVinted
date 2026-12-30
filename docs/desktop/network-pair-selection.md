# 刷新链接对的分配选择

右侧消息栏的「刷新 IP」列表为每行配置提供复选框。现有和新建配置默认勾选，选择状态按国家保存在线上业务库，所有桌面端读到同一结果。配置行的稳定 ID 保留选择状态；调换顺序、修改刷新间隔或编辑该行内容不会重新勾选。未补全的配置可保存选择状态，但补全前不能分配。

未勾选的配置对不得派给新的比特窗口或 iOS 任务，包括手动启动、队列、独立任务二和原设备邮箱验证。已绑定原配置的账号不改用其他配置。当前占用继续按原流程运行和收尾；断开或关窗未核实时，界面仍显示占用，清理流程可以继续。勾选后再按实际占用与冷却状态分配。

线上迁移 `011_network_pair_selection.sql` 为已有配置补稳定 ID，建立选择表，并在比特和 iOS 数据库触发器里阻止旧版客户端绕过未勾选状态。选择更新与配置编辑及资源占用使用同一事务锁。迁移在 VPS 上经完整备份、恢复库演练和业务数据摘要比对后应用；备份位置 `/var/backups/autovinted/pair-selection-20261230T012806Z`。应用后核实无缺失配置 ID、无意外停用配置、业务角色具有选择表权限，既有比特占用仍在。

验收：`npm run build`、`npm test`（140 项）、`node scripts/ios-network-pg-acceptance.mjs`（15 项）和 `node scripts/network-pairs-acceptance.mjs` 均通过。后者使用隔离 PostgreSQL 和真实 Electron 界面核对默认勾选、取消、原账号不能改用其他配置、明确未注册窗口清理例外、重排、重启读回、重新勾选及保存被拒时回退；截图保存在 `D:/CodexData/CodexDownloads/vinted-test-evidence/network-pairs-QuCv8O/pair-selection.png`。本次没有发布安装包或将分支合入主分支。
