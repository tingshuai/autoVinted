# AutoVinted-iOS Windows 桌面端

## 范围

本应用由 `autoVinted` 的 `codex/windows-ios-automation` 分支维护。AutoVinted-bit 的工作台概念、三列导入、邮箱服务与公开会员复查作为参照。产品标识使用原 VT 标志及 iOS 字样，桌面窗口、安装包、托盘与网页资源使用 `desktop_app/public/VT-ios`。

安装包使用独立 ID `com.vinted.ios.desktop`。Windows 本机数据默认位于 `D:\CodexData\autovinted-ios`，业务库为 `business.sqlite3`，运行记录为 `recorder.sqlite3`。连接密钥、账号秘密字段和归档原件使用 Windows 用户保护；页面只接收显示所需字段。可通过 `AUTOVINTED_IOS_DATA` 为验收选用独立目录。开发机可用 `AUTOVINTED_IOS_PYTHON` 指定 Python。旧版 XLSX 和旧应用数据库不参与桌面任务的正常读写。原命令行仍支持其原有 XLSX 工作流。

## 本机工作流

1. 按国家导入原应用兼容的 UTF-8 TXT、CSV 或 LOG。按原件摘要和国家内邮箱身份去重，账号、批次及原件一起保存。
2. 使用心蓝官方插件授权连接指定区域，读取清单，写入缺少的账号并读回。使用 `[iOS][国家] 文件名` 根分组，归组时保留旧组。缺少该根组时保留已验证的邮箱同步结果，可建立分组后重试。邮箱验证码与本次任务绑定，核对发件人、收件人和接收时间。
3. 在系统配置读取打开的授权 Chrome 标签，配置名称、对应 iPhone 和冷却时间。业务库仅保存链接选择标识和状态，不保存授权查询值。配置的 Shadowrocket 出口与链接对应关系由部署验收核实。
4. 各任务从工作台或邮箱列表分别加入队列，每个账号、设备和刷新入口独占。环境刷新和两项注册按手机与链接的匹配关系分配；只有环境刷新任务发起刷新。密码编号由单个任务分配，编号仍须从前一有效值递增。注册被提交但结果不明时标记待复核。
5. 注册确认后保存公开复查计划，使用对应国家官网的公开会员搜索。公开未找到只保存为复查信息，封禁状态仍需账号侧证据。公开复查不开启手机任务。

## 可验证的里程碑

| 环节 | 验收要求 |
| --- | --- |
| 桌面与数据 | Windows 安装载荷可启动；真实页面通过同格式导入、防重、国家切换、队列操作；业务和 Recorder 数据库均在 iOS 独立目录 |
| 单机控制 | 对明确指定的 USB 设备建立 WDA 会话，读取设置页面、可逆点击并退出；前后 iOS 版本一致 |
| 双机与刷新 | 双机双链接同时运行，双机单链接等待；拔掉一台后另一台和它的 Appium 实例继续运行；核对链接归属、冷却与释放 |
| 移动端业务 | 按原任务分别核对 App Store、Chrome/Shadowrocket/AMG、App 注册、Safari 注册和密码编号；分别读回账户结果和 Recorder |
| 高级账号 | 登录后复查各待验证状态、支付方式、封禁证据及官方申诉回执，在每个受支持国家和 App 版本单独验收 |
| 线上阶段 | 使用 AutoVinted-iOS 独立服务和数据库，通过服务端时间、资源所有者和本次运行 ID 同步可用、冷却、占用及待核实状态 |

桌面首阶段采用本机 SQLite，使两进程可以共享事务状态，并允许账号导入和队列离线使用。正式上线时使用独立 PostgreSQL 和服务端租约，须另做数据迁移、双客户端断网重连及防止旧回报覆盖新任务的验收。应用尚未把本机状态推送到原应用的线上接口。

## 当前续接

已实现桌面工作台、品牌资源组、本机账号与 Recorder 隔离、导入和公开复查入口、设备与链接队列、心蓝连接和归组 API。Windows RemoteXPC 桌面会话按连接设备建立 Appium 进程。共享隧道配置脚本支持显式选择多台符合已验证 iOS 基线的设备，须由已授权管理员会话执行。

真实设备报告应区分 Windows USB 硬件、USBMUX 枚举、RemoteXPC 注册、WDA 会话和页面控制。iOS 16.6 的现有签名安装与旧版 XCTest 启动需要继续核实，不通过升级 iOS 解决。App 注册阶段任务级成功条件仍是注册完成及店铺名写回，支付方式和账号侧封禁、申诉路径待真实移动页面核实。

2026-12-27 本机验收 `10c4fcc4-16b8-4b2e-9ecb-f044db75890f` 已读回通过。97 项 Python 回归和 2 项原格式导入测试通过。打包载荷启动后通过真实桌面界面核对品牌、导入、防重、任务入队和取消、国家隔离、独立业务库与 Recorder。双手机分别以 iOS 18.5 和 16.6 出现在 USBMUX。18.5 的已授权计划任务运行后未建立该设备的隧道注册，真机验收 `b1c0f9e1-eab3-4ee0-850e-4a007dbf2bfd` 受阻。16.6 通过已安装 WDA 的只读核查，但旧版 USB XCTest 的进程启动失败。两台手机的 iOS 版本读回不变。

## 构建与本地测试

`desktop_app` 下执行 `npm run build`、`npm test`。从已有测试 Python 环境运行 `python -B -m unittest discover -s tests`。独立的 Electron 界面用例位于 `desktop_app/tests/windows-smoke.mjs`，可指定已安装的 Playwright、独立 iOS 数据目录和打包载荷路径。行为测试记录在项目 Recorder。

构建 NSIS 时设置 `AUTOVINTED_IOS_PYTHON_RUNTIME` 为含 Pillow 的 Windows x64 嵌入版 Python 目录，然后执行 `npm run package:windows`。安装包用于 Windows 桌面；Apple Mobile Device Service、Node、Appium/XCUITest、现有签名 WDA 和授权 RemoteXPC 工具仍按本项目真机部署要求准备。
