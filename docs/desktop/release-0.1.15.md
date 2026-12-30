# AutoVinted v0.1.15：Apple Devices 兼容修复

源码提交 `f633018` 已推送到 `origin/feature/unified-registration-start`，未合并主分支。

修复以有效的 Apple USB usbmux `ListDevices` 响应判断连接能力，旧 Windows 服务名只辅助诊断。设备枚举不再被服务名提前拦截；启用连接允许 Store 版 Apple Devices 提供的实际接口。无效响应、普通端口连通及检测异常不能记为就绪。新辅助脚本随安装包交付。

## 已通过的验收

- 195 项 Node 测试和 92 项 iOS Python 测试通过。协议测试涵盖空清单、分片、错误请求标识及非设备清单回复；首次连接配置测试模拟旧服务不存在且 USB 接口正常。
- TypeScript/Vite 构建、源码实际重启与加载回执通过，源码实例 PID 27476、Worker 9232。
- 内置 Python 摘要核验、Recorder 写读、源码真机枚举、iOS 设备页界面场景通过。
- 安装包及从该 EXE 实际解出的程序均已运行：0.1.15、91 个 Electron 模块与构建一致，运行环境摘要匹配，线上登录读回 223 个英国账号，Worker、Recorder、线上 API 就绪。新包在旧 Apple USB 环境中识别 iPhone 11 / iOS 18.5。
- 在本机安装官方 Store Apple Devices **1.1795.14600.0**。其首次启动自行移除旧 Apple Mobile Device Support，Windows Installer 回执确认成功。真实旧服务数量为 0，27015 接口由该 Store 包的 `AppleMobileDeviceProcess.exe` 提供；原 0.1.14 检测回报 missing，新源码回报 running / USB ready。此项是实际系统状态，非模拟服务名。
- 官网候选上传及服务端流式摘要、页面和清单校验通过。网站本地 1400、390、320px 的固定下载入口、13px 字号及无横向溢出检查通过。

## 新版 Apple Devices 真实手机验证

Store 首次切换后，真实 USB 接口返回有效空清单，系统 PnP 仍显示已连接且健康的 Apple USB 设备。重新启动当前用户的 Store 程序后仍为空；软件重启该 USB 设备被 Windows 拒绝访问。用户完成数据线重新插拔并保持解锁后，新源码真实读到原 iPhone 11 / iOS 18.5（UDID 尾号 802E），USB 及电脑通道均就绪。旧服务实际仍不存在，真实 USB 提供进程属于 Store 包。该验证未使用服务名模拟。

随后从最终安装包解出的实际程序再次启动 0.1.15，91 个模块及内置运行环境与源码摘要一致，在相同现代 Store USB 环境识别同一手机，设备页完整截图显示「USB 已连接」「电脑连接通道已就绪」和「空闲」。未执行注册、刷新网络、取码、AMG 或重装手机 App。

源码现代手机验收 Recorder 为 `ce28ba16-c29c-42a9-81dd-6b3a3151c1bc`；安装包现代手机验收为 `9d2f8467-8a2f-419d-9442-341eb644180e`，包内实际验收运行 `dbf43e1f-c765-4fc0-a7c5-79508faeeb42`，USB 核验运行 `e49bed95-d5e3-4361-a8b9-5215ce429c68`。证据见 `av15qa/modern-phone.json`、`modern-host.json` 和 `modern-installer-live/`。

## 官网发布

真实手机验收通过后，已原子切换到 `/var/www/autovinted/releases/20261230-v0.1.15-5907ffc8cdaa`。旧 0.1.14 发布目录和历史版本化下载保留。`nginx -t`、重载和 API 健康检查通过。

两个下载按钮继续使用 `/downloads/AutoVinted-bit-Setup.exe`；正式更新清单和版本化安装包同步切到 0.1.15。UTC 2026-12-30 15:17:53 完成原子切换。

- 从公网完整下载固定地址和版本化地址，各 332,506,849 字节，SHA-256 及 SHA-512 均与候选和正式清单一致。`Cache-Control: no-store`、206 分段响应及 Content-Range 通过。
- 正式网页在 1400、390、320px 下通过两个固定入口、版本说明、13px 最小字号及无横向溢出检查。
- 实际启动 0.1.14 安装版，官方更新检查返回 `available`，目标版本为 0.1.15。没有自动发起覆盖安装。
- 官网及下载 HTTP 301、API HTTP 308 到标准 HTTPS 443 的跳转通过；线上 API 健康。历史更新文件保留，另行核对旧 0.1.14 文件仍为 332,501,485 字节。

公网下载验收 Recorder 为 `8b31ae7c-174c-476b-a4df-38ede8951e02`，正式网页为 `6124a752-e9e8-4018-9ef5-60bf1f2310f8`，旧版更新检查为 `a7096aa4-f665-4bd6-8655-ba20557c2723`。公开下载及更新回执位于 `av15publish/public-final.json`、`client-update-check.json`，完整真实设备图位于 `av15qa/modern-installer-live/packaged-ios-connection.png`。本轮验收在 MS-MINI 执行；未声称已在华为重新安装测试。

## 正式安装包

- 文件：`D:/CodexData/CodexDownloads/av15release/AutoVinted-bit-0.1.15-Setup.exe`
- 大小：332,506,849 字节，官网显示 332.5 MB。
- SHA-256：`5907ffc8cdaaf0725be988323fe1e739b5020fad406dc6989e3762757f84f8a5`
- SHA-512 Base64：`81v/5j1ZQWy2yz/3nipAM1ux+18jTURwHgTRXjx+PZIiI+Z96rzRKmElcPQRMT7N8tkN3kzv+xO4F9nhaF+QAg==`

验收证据和 Recorder 位于 `D:/CodexData/CodexDownloads/av15qa/`，发布候选与网站检查位于 `av15publish/`。安装包原件及解包内容保留。真实现代 USB 主机验收 Recorder 为 `4619ca52-7580-4248-a9bd-7972094d72ca`，旧环境下原安装包解出程序验收为 `dc38de47-528f-4331-8a9d-7a50aca63621`，其内部包体验收运行见 `installer-live/package-result.json`。

## 实际失败与复用经验

- 远程聊天移交入口对新建及分叉聊天持续报告待发送草稿，发送草稿后仍受阻；未复用华为旧聊天。改为本机安装同类官方 Store 环境，空闲验收聊天已归档。
- 协议模拟服务端在客户端主动拒绝坏包时会收到 ECONNRESET，测试须允许该预期断开；不能把拒绝坏包视为产品失败。
- Windows Node ESM 动态或静态绝对文件导入使用 `file:///D:/...` 或 `pathToFileURL`。复杂诊断脚本写入文件后传参，避免嵌套 PowerShell/Python 引号导致执行失败。运行器和包体验收使用明确的绝对路径、所需环境变量，并记录真实失败及重跑。
- 打包前统一设置 D 盘下载缓存及 TEMP/TMP；大安装包在服务器按流计算摘要，保留原发布目录并用新 inode 替换文件，验证后原子切换链接。
