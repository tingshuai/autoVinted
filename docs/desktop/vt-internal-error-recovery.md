# vt 内部错误恢复及账号 346–354 重新派发

## 已观察到的故障

2026-12-31，vt 的只读账号与执行电脑查询返回 MCP `-32603 Internal error`。

1. 专用域名请求返回 Cloudflare `403 / 1010 browser_signature_banned`，未到达 Nginx。对同一源站 IP 的未认证请求可以返回 `401 invalid_token`。
2. 对机器接口关闭 Browser Integrity Check 后，继续出现 `525 ssl_handshake_failed`。同一证书及域名在 VPS 回环连接上完成 TLS 1.3 与证书验证；公网连接携带域名 SNI 时提前断开，而 IP 连接可以完成 TLS。没有收到供应商明确的备案拒绝提示，不能把该现象定性为备案原因。
3. 既有连接已经授予 `autovinted:read` 和 `autovinted:control`。隧道接通后，平台令牌刷新到达源站并返回 200。
4. 分阶段日志另外记录过请求使用 `2026-07-28` 协议版本而被 SDK 拒绝。保留标准版本协商，不篡改请求版本或绕过认证。随后实际执行电脑、账号查询、计划创建及批次启动均返回业务结果。

## 已部署的最小范围配置

- 仅在 `autovinted.go2base.com` 的 MCP、OAuth 机器接口和发现路径设置 `bic=false`。浏览器授权页、其他主机和原有严格源站 TLS 规则保留。配置原件位于 `online_service/deploy/autovinted-mcp-machine-clients-rule.json`。
- 在原 `company-vps` 上安装官方 `cloudflared` 2026.12.2，创建远程管理隧道 `b2735157-0051-4685-a1ba-2a429d79e636`，名称 `autovinted-mcp-company-vps`。
- 隧道仅路由现有 MCP、OAuth 和发现路径到 `https://127.0.0.1:443`；其他路径返回 404。固定源站 Host 与证书名称为 `autovinted.go2base.com`，使用官方 Origin CA 根证书，`noTLSVerify=false`。未开放新的源站入站端口，官网、下载及桌面 API 的 IP 地址保持原样。
- 原 DNS 记录 `be3fe0b55459677b5e461c4157815092` 从代理 A 记录 `43.139.54.101` 改为代理 CNAME，指向该隧道的 `cfargotunnel.com` 地址。
- 服务单元原件位于 `online_service/deploy/cloudflared-autovinted-mcp.service`，服务名 `cloudflared-autovinted-mcp.service`。令牌仅保存在 VPS 的 root-only 文件，通过 systemd `LoadCredential` 提供给服务；不在命令行传入令牌，不提交秘密。Windows 临时凭据文件在上传后删除。
- 上游 SDK 与网关新增固定分类的协议错误日志，只记录阶段、标准方法类别、协议版本、HTTP 状态和固定错误码；不记录请求参数、认证头、Cookie、令牌、授权码或完整请求正文。

GitHub 安装包下载实际超时，改用 Cloudflare 官方签名 APT 仓库完成安装。未为安装失败扩大到其他设备或运行任何业务替代流程。

## 原执行电脑与任务

原执行电脑为 `MS-mini`，deviceId `b3932b96-7f79-4e10-bffd-c55bc9ba845d`。

本机原先仍运行未包含 `79dd8d3` 设备准入的运行文件。本轮只把该提交的准入改动同步到所需 Electron 运行模块并正常关闭旧客户端。第一次隐藏启动未提供可用窗口，尚未接收本次批次；停止该次新建进程树后，以原客户端正常窗口启动。客户端使用其既有开发模式登录流程读取原系统凭据，助手未读取密码。

远程能力摘要现在保留独立的连接状态及自动注册资格：iPhone12,1 / 18.5、iPhone13,2 / 16.6 为 `production`；iPhone12,1 / 18.1.1 为 `adapting`，自动注册资格为 false。原账号继续验证、已有任务收尾和指定 UDID 适配入口保留。

用户授权的英国账号 346–354 共 9 个均通过服务端资格判断，拒绝项为空；账号 345 不在本轮选择中。

- 计划：`36c87e42-4e2a-4683-8c0c-1b7da8fd3205`
- 批次：`ab0410dd-c489-4beb-957a-74ddf8260f5b`
- 路线：iOS；并发上限：2；原执行电脑不变。
- 启动响应：`dispatching`；不据此认定注册成功或资源已释放。后续查询使用原批次，不因传输异常创建替代注册尝试。

本机实例切换后，服务端原有实例保护将批次暂停；读回确认 9 项均为 pending、无授权或执行业务记录。新实例重新在线后，仅对上述原批次执行 `resume_batch`，没有另建计划、批次或注册尝试。

## 操作边界与回退

本轮没有运行测试套件、lint、类型检查、构建检查或额外发布验收。故障定位使用实际错误、针对失败路径的诊断及既有日志；实际账号查询和批次操作属于用户已授权业务任务。没有发布新安装包或等待 CI。

如需回退隧道路由，使用原 DNS 记录 ID 改回代理 A 记录 `43.139.54.101`，再停止专用隧道服务；此举只恢复旧路由，并不证明旧的回源握手问题已解决。OAuth 令牌、用户权限、业务账号、批次和证据均保留。

经验：MCP 的通用错误需要按平台、Cloudflare、源站和协议分层定位；只读工具恢复后再创建唯一计划。连接就绪与生产准入必须同时在客户端和远程摘要中表达，避免适配中的手机进入正式自动派发。

参考：[Cloudflare 1010](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-1xxx-errors/error-1010/)、[Cloudflare 525](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-5xx-errors/error-525/)、[隧道运行参数](https://developers.cloudflare.com/tunnel/reference/run-parameters/)。
