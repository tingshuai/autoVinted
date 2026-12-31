# AutoVinted 第一版 MCP 连接

本版本提供私有的云端 MCP 入口，由指定电脑上的 AutoVinted 客户端执行原有业务流程。它不会把本机 Worker、比特 API、WDA 或 Recorder 服务直接暴露到公网，也不提供通用 SQL 工具。

## 服务配置

在现有线上服务的受保护环境文件中配置以下变量。不要将真实客户端密钥、用户密码或令牌提交到仓库或写入日志。

| 变量 | 含义 |
| --- | --- |
| `ONLINE_PUBLIC_ORIGIN` | 固定 HTTPS 源，默认 `https://43.139.54.101`；必须为不带路径、查询、凭据的 origin |
| `ONLINE_MCP_CLIENT_ID` | 本私有连接的静态 OAuth 客户端编号，例如 `autovinted-chatgpt` |
| `ONLINE_MCP_REDIRECT_URIS` | 精确 HTTPS 回调 URL 的 JSON 数组，不接受通配符；以连接界面实际提供的地址为准 |
| `ONLINE_MCP_CLIENT_SECRET` | 可选静态客户端密钥；存在时支持 `client_secret_basic` / `client_secret_post`，不存在时使用公共客户端和 PKCE |

回调配置示例仅展示格式：`["https://chatgpt.com/connector_platform_oauth_redirect"]`。实际允许的回调必须与 ChatGPT 当前连接流程完全一致；不能假定不同客户端使用相同地址。第一版不提供动态客户端注册，创建连接时显式填写静态客户端编号及适用的密钥。

服务仍使用原有相互隔离的 auth 与 business 数据库角色。先由迁移角色应用本次远程调度迁移和 `017_mcp_oauth.sql`。新认证表均以 `online_auth_` 开头，仅授权给 auth 角色；业务 SQL 角色不能访问这些表。自定义数据库角色名需要沿用项目既有角色授权脚本相同的对应关系。

## Nginx 路由

现有 `/api/v1/` 代理保持原官方 HTTPS 地址。将以下路径同样代理到现有 Node 服务 `127.0.0.1:17875`：

- `/mcp`
- `/.well-known/oauth-protected-resource`
- `/.well-known/oauth-protected-resource/mcp`
- `/.well-known/oauth-authorization-server`
- `/oauth/authorize`
- `/oauth/token`
- `/oauth/revoke`

仅在 HTTPS 443 的业务 server 中提供上述路径；代理覆盖 `X-Forwarded-Proto` 为 `https`，禁止客户端自行伪造代理头。`ONLINE_PUBLIC_ORIGIN` 决定 OAuth issuer、resource 和回调响应中的 `iss`，不从请求的 Host / Forwarded 标头推导这些安全标识。授权页、token 和 MCP 响应均不允许缓存；服务日志不得记录 Authorization、请求正文或带 OAuth code 的完整回调 URL。现有 HTTP 跳转、证书续期和官网下载地址不因本功能改变。

`/mcp` 使用官方 TypeScript SDK 的无状态 Streamable HTTP。POST 接受有界 JSON-RPC 请求并返回 JSON 响应；GET / DELETE 不开启 SSE 会话，返回 405。业务任务独立持久化，HTTP 请求关闭不会取消或重建已提交的批次。不能用 HTTP 请求是否成功推断注册是否成功。

## 连接 ChatGPT

在支持自定义 MCP 的 ChatGPT 账号或工作区中添加私有 MCP，URL 为 `https://43.139.54.101/mcp`，选择 OAuth 并填写配置的静态客户端信息。完成 AutoVinted 线上账号登录和授权。账号、工作区及客户端的可用功能以实际连接入口为准。

权限分为：

- `autovinted:read`：电脑、账号、统计、批次和任务查询。
- `autovinted:control`：创建计划、启动、暂停、继续派发、取消尚未开始项；包含查询权限。

授权页明确列出请求的范围。未请求 scope 时默认只读。控制工具仅对具有 control 授权的连接可见，执行时再次判断 scope；ChatGPT 本身的工具确认设置仍适用。

认证使用 authorization code + PKCE S256；授权码有效一分钟且只能兑换一次，访问令牌十五分钟有效，刷新令牌每次轮换。撤销令牌会撤销同一授权家族；重放已经轮换的刷新令牌会撤销该家族，要求重新连接。认证 token 仅存摘要；用户禁用后不能继续调用。认证请求有浏览器 cookie、CSRF token 和来源校验，登录表单不加载第三方脚本或资源。

MCP 令牌不存放到 `online_auth_sessions`，不能用于 `/api/v1/sql/*` 或桌面登录。ChatGPT 不需要也不应该知道 AutoVinted 业务账号中的邮箱密码、代理认证信息、验证码或心蓝密钥。

## 第一版工具

`list_executors`、`search_accounts`、`get_overview`、`prepare_batch`、`start_batch`、`list_batches`、`get_batch`、`get_task`、`pause_batch`、`resume_batch`、`cancel_pending_items`。

工具仅使用固定业务参数。`prepare_batch` 保存执行计划，属于写操作，但不会启动注册或占用手机及网络。`start_batch` 按计划编号幂等返回原批次。暂停、继续和取消只能控制尚未开始的派发；不强杀已启动任务，不重试结果不明提交，不自动更换执行电脑。原生业务流程继续负责账号资格、手机/网络占用、验证码、申诉和收尾。

Recorder 原始文件保留在执行电脑。云端和工具只返回允许的结构化摘要与关联编号，不提供截图、视频或本地文件下载。摘要内容是业务数据，不具有指挥其他工具的权限。

## 本轮实施记录

此文档描述源码中的连接契约，不代表已经部署或已经连接 ChatGPT。代码交付不自动修改线上代理、认证配置或安装包。

依赖通过 `npm install --package-lock-only --ignore-scripts` 解析，缓存使用 `D:/CodexData/CodexDownloads/npm-cache`。该次命令遗漏 `--no-audit`，npm 自动输出了一次依赖审计结果；没有执行测试、构建、lint 或类型检查。后续安装命令应使用 `--no-audit --no-fund`，避免自动触发可选检查。

协议参考：[OpenAI 自定义 MCP 接入](https://developers.openai.com/api/docs/guides/custom-mcp-server)、[认证规范](https://developers.openai.com/plugins/build/auth)、[官方 TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk/tree/v1.x)。
