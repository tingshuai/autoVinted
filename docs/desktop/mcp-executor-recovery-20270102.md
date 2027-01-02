# MS-mini 执行端恢复及账号 197–206 启动

## 原因与处理

2027-01-02，vt 可正常查询云端，但 MS-mini 返回 `online=false`、`enabled=false`。本机设备名与 `autovinted/device-id` 均确认对应执行器 `b3932b96-7f79-4e10-bffd-c55bc9ba845d`。

原 Electron 进程停在主进程启动错误：`ios-account-bridge.js` 导入 `scheduleIosBanReviews`，而旧的 `dist-electron/ban-review.js` 未导出该函数。现有 `src-electron/ban-review.ts` 已包含实现。本轮只从该现有源码生成对应运行模块，保留其他已有修改；没有修改业务判定或绕过设备准入。另将本机执行器持久设置恢复为 `enabled=true`，保留原有 9 条已结束交付记录。

关闭旧实例后，服务端在原实例最后心跳的 60 秒保护期内暂不接受新实例。客户端按原重连机制恢复后，vt 返回 `online=true`、`enabled=true`，Worker、Recorder 和线上 API 均为 `ready`。两个正式支持的型号/系统组合仍为 iPhone12,1 / 18.5、iPhone13,2 / 16.6；18.1.1 设备继续排除在自动注册之外。

运行文件及执行器设置原件备份位于 `D:/CodexData/CodexDownloads/autovinted-executor-recovery-20270102`。诊断日志也存于该目录；临时诊断端口仅绑定本机回环地址。任务运行中没有再次重启客户端。

## 本次授权批次

- 国家：GB；路线：iOS；并发：2；执行器：MS-mini。
- 账号：197、198、199、200、201、202、203、204、205、206。
- 创建计划前，10 个账号均由 vt 返回启用、未注册、未运行；计划全部接受，拒绝项为空。
- 计划：`60fa81ed-e5d2-47a3-9631-7273d436492e`。
- 批次：`549e74dc-2089-4ffa-8b29-89bbff2a4957`。
- 创建时间：2027-01-02 06:51:12 北京时间；启动返回 `dispatching`。
- 实际任务查询：197、198 均为 `running / task-one`，已有业务任务和 Recorder 关联；其余 8 项为 `pending`。
- 197：任务 `2555006e-72e0-4a2f-a639-277798eb0473`，Recorder `80167b61-3e5e-42bc-b614-75454a97cf11`。
- 198：任务 `5f9cbee4-f97d-4335-a95b-ace7b43ee20b`，Recorder `15f84bc7-6cfe-4a61-be00-fd3f2cce8f13`。

以上仅证明恢复连接、入队并开始执行，未宣称注册成功或资源已释放。后续查询使用本批次，不重新创建注册尝试。

## 操作经验

云端返回离线时，先识别实际本机与进程错误，不能直接推断整机断网。源码和运行模块不同步可造成进程存在但应用没有启动。此环境 TypeScript 7 主包不提供旧版 `transpileModule` API；单模块产物生成可沿用项目已有的 Node `stripTypeScriptTypes` 方法。Windows 窗口激活失败后没有盲点；通过本机配置、日志及已有客户端状态接口完成恢复。跨实例切换须保留服务端原有保护期。

未运行测试套件、lint、类型检查或完整构建；没有提交、推送代码或发布安装包。结果依据实际启动错误、客户端状态及 vt 的原批次/任务查询。
