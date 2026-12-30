# v0.1.13 华为先行更新

分支 `feature/unified-registration-start`，功能提交 `5969189`，版本元数据提交 `f0f6dc9`。用户授权仅先更新华为笔记本供手动测试。本机其他分支正在运行的应用不退出、不替换；官网默认下载和自动更新清单保持 v0.1.12。

## 构建与候选核验

安装包 `D:/CodexData/CodexDownloads/av13build/AutoVinted-bit-0.1.13-Setup.exe`，326033364 字节。
SHA-256 `5ca70c203826cdd0cdd04b86ec55f1d084468bbccf8e36ed377e5ed6db0b9bf4`。
SHA-512 Base64 `BY2eUY5kBr+xds0dFbLFxc0eKdZQnsXIDOTDMRX7PYtRcCideBJ61KyyWzbyL3h0sDaPxuE50mrL1dCj082jDA==`。

候选地址 https://43.139.54.101/downloads/updates/AutoVinted-bit-0.1.13-Setup.exe ，公网完整下载到 D:/CodexData/CodexDownloads/av13-public.exe，摘要一致。未切换 `/downloads/AutoVinted-bit-Setup.exe` 或 `latest.yml`。

Python 原生模块及 Recorder 写读通过；打包后82个Electron模块与构建逐字节一致，Python摘要 `cb8b822ade73853da7800af44476dc6818f860d7fb006450fa1eadd53bc53851`。独立用户目录实际启动安装包内应用，版本0.1.13，UI登录官方HTTPS API后读回223个英国账号，三个服务ready。没有执行注册、验证码、刷新网络或手机任务。回执 `D:/CodexData/CodexDownloads/av13qa/candidate-qa.json`；实际UI截图 `candidate-dashboard.png`。构建Recorder `08d5db5a-86d9-41b0-a0f9-3e4df7236a25`，打包版UI验收Recorder `d84c9b15-5a03-43a8-aae5-135d48a6160b`。

## 服务端迁移

业务库先用pg_dump自定义格式备份并通过pg_restore目录检查，再以事务及5秒锁等待应用014。备份 `/var/backups/autovinted/unified-registration-20261230T105302Z/before-014.dump`，381782字节。迁移SHA-256 `2f03692f2ac9e9e85064179e957f111de071178059b32a22e47827185a57396d`。事务成功，新表与受限业务角色权限读回通过，API健康正常。未结束其他设备的执行任务。

## 远程更新状态

进行中：华为已核实主机LAPTOP-NOK78BB2、仓库D:/mywork/autoVinted、origin为同一项目，旧分支AutoVinted-bit-ios/8b5571，工作树干净。尚未安装。

同步预检新聊天 `01a2c69a-97d1-7e20-819d-4cf9467ec0e5`。默认远程沙箱禁止网络和Windows凭据会话访问；同名分支尚待同步。迁移聊天工具误报有草稿，已改用新的远程预检聊天，没有复用旧调查聊天发送更新任务。

192198字节增量Git bundle，SHA-256 `194ad01ddb3db982f9b1fa2c3555160d21c0e52cc07fabd3a2e7d53d46e7ea3f`，仅含8b5571之后至f0f6dc9的项目变更。服务器原件 /var/tmp/av13-source.bundle 仅root可读。临时受认证SQL传送表因华为沙箱无法读取凭据而未使用，已删除。替代传送采用nginx secure_link单文件签名URL，10分钟失效，关闭访问日志；未签名403、过期410，完成后移除临时配置与副本。完整签名URL不记入报告。

当前平台状态：华为端提升执行的下载校验命令等待批准，命令标识 `exec-e9500de0-ecd4-4a64-90b3-efdd33b890a0`。用户批准后继续：下载校验bundle→同步同名分支→新安装聊天→核实业务空闲及保留数据→下载安装校验候选→覆盖安装→读回实际版本/ASAR/Recorder。候选安装ASAR SHA-256 `f1f4d35e5b92d7a4571a303f9ec3f8c84935b1510b34ddd58e338e936026249f`。
