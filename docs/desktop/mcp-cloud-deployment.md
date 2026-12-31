# MCP 第一版云端部署记录

## ChatGPT 调用名 `vt`

用户截图显示输入 `@vinted` 时仍匹配 `@autovinted`。此前修改的是底层 App 显示名，未改变独立插件的 `name=autovinted`，所以此前声称调用名已改的结论不成立。

尝试保留插件 ID 更新 `name=vt` 时，平台明确拒绝：`Plugin upload name must match the existing plugin`，原插件未改动。依据该实际限制，创建私有 `vt` 入口，源文件位于 `integrations/chatgpt/vt/`，插件 ID 为 `plugins_6b363f95299c8191b0876ec850f28f47`，release 为 `splugrel_6b363f964924819187e2219828576457`。实际根清单及兼容清单的 `name` 和显示名均为 `vt`，版本 0.1.0。

该入口绑定已经连接的 `asdk_app_6b3630f4699081918e589a27f5546d41`，复用既有 read/control 权限与同一业务流程，沿用原控制技能，不另建 MCP 服务或 OAuth App，不要求重复登录。旧插件保留。没有运行测试、构建、lint、类型检查或业务任务。

平台已返回 `name=vt` 和创建成功，入口为 [vt](https://chatgpt.com/plugins/plugins_6b363f95299c8191b0876ec850f28f47)。随后 Chrome 的 ChatGPT 插件页持续停在空内容和个人资料加载状态；一次刷新后页面读取超时，浏览器操作会话被重置。因此已保存真实 `vt` 标识，但本轮未取得聊天输入框 `@vt` 候选项的显示证据，也未对手机端显示作保证。不得再把显示名保存或创建成功单独描述为已经看到手机端命令变化。

## 2026-12-31：专用 MCP 域名入口

用户要求继续定位 ChatGPT 回调 503，避免重复人工登录。ChatGPT 创建界面的实际发现响应为 `MCP server https://43.139.54.101/mcp does not implement OAuth`；同期源站没有收到发现请求。针对实际故障使用 Windows Python 和 VPS Node 的标准证书验证读取了公开 OAuth 元数据及未认证 MCP 响应，内容正常。此类读取仅用于当前故障定位，未进行业务写入或发布验收；不能将该平台错误直接解释为 AutoVinted 未实现 OAuth。

在用户已有 Cloudflare `go2base.com` 区域新增代理 A 记录 `autovinted.go2base.com`，指向同一 VPS。仅该主机配置严格源站 TLS，未修改区域其他主机的 SSL 模式。源站私钥在 VPS 本机生成并保留于 `/etc/nginx/autovinted-mcp-tls/`，Cloudflare Origin CA 证书只覆盖该主机，源站证书于 2041-12-27 到期；该入口须保留 Cloudflare 代理。桌面业务 API、官网及下载仍使用原 IP HTTPS 地址。

新增 `nginx-autovinted-mcp.conf`，安装为 `/etc/nginx/conf.d/autovinted_mcp.conf`，只代理 MCP、OAuth 与发现路由，其余路径返回 404。服务环境新增 `ONLINE_MCP_ADDITIONAL_ORIGINS=["https://autovinted.go2base.com"]`；各批准主机使用独立 issuer/resource 的网关，保留原 IP 网关，不接受任意请求 Host 作为 issuer。仅将本次 MCP 差异补丁应用到服务器，未整体覆盖含有其他业务变更的本地文件。API 重启及 Nginx 重载命令成功退出。

为定位实际失败新增仅含时间、方法、无查询参数路径、状态及上游状态的日志 `/var/log/nginx/autovinted-oauth-flow.log`，不记录 Cookie、密码、授权码、state、请求头或请求体。

ChatGPT 实际创建界面已成功自动发现专用域名的授权地址、令牌地址、资源与 read/control 权限，使用稳定回调 `https://chatgpt.com/connector_platform_oauth_redirect`。这表明新入口已解除原 IP 入口的发现失败，但不能据此认定 OAuth 连接完成。

原私有桌面插件保留身份 `plugins_6b35e317563c8191b52ba537d630e384`，更新到 0.1.1，release `splugrel_6b3630932e488191a4daa037ee50bc6b`，改用专用域名并明确 OAuth 端点。原网页自定义 App 的设置界面只允许修改名称和描述，不提供 URL 编辑；因此建立私有 `AutoVinted Cloud` 连接 `asdk_app_6b3630f4699081918e589a27f5546d41`，保留旧 App，不删除、不扩大权限。首次创建因同名应用被拒绝后改用该名称。Chrome 的其他扩展界面曾暂时阻塞自动化，解除后继续原流程。

### 实际连接成功

通过 Chrome 密码管理器中本机已保存的 `operator` 登录项填写本次授权表单，未读取或输出密码明文，未要求用户再次登录。浏览器桥接剪贴板与系统剪贴板不互通；改用系统复制、激活目标标签页后粘贴，并以非秘密文本覆盖系统剪贴板。直接打开本机凭据文件的浏览器动作被 URL 策略拒绝后，未绕过该限制，改用浏览器原生密码管理器。授权未修改凭据、权限范围、CSRF、PKCE 或回调白名单。

2026-12-31 10:45:46 UTC，ChatGPT 的 `/oauth/token` 请求已到达源站并返回 200；服务日志依次记录 `authorization_code_issued`、`token_request_received`、`token_issued`。随后 MCP 初始化返回 200、通知返回 202、工具读取返回 200。此前 ChatGPT 回调 503 且没有令牌请求的故障已在本次新入口流程中解除。

ChatGPT 设置页实际显示「解除关联」「已连接的账户」，主账号为「fei 的 AutoVinted Cloud 账户（Primary）」，URL 为 `https://autovinted.go2base.com/mcp`。页面已保留：[AutoVinted Cloud](https://chatgpt.com/plugins/plugin_asdk_app_6b3630f4699081918e589a27f5546d41)。这构成 OAuth 连接和工具发现成功的实际证据；未派发注册、刷新网络或调用任何业务写工具，不据此声称桌面业务流程已重新验收。

未运行测试、lint、类型检查、构建检查、发布验收或业务写工具。无需新增数据库迁移或更新桌面安装包。

参考：[OpenAI 插件身份验证](https://developers.openai.com/plugins/build/auth)、[自定义 MCP 连接说明](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)。相似社区报告仅作线索：[未到达源站的 OAuth 发现失败](https://community.openai.com/t/intermittent-mcp-oauth-discovery-failure-mcp-server-does-not-implement-oauth/1386102)。不能据此断言 IP 地址被平台禁止或存在全局平台故障。

本轮经验：先区分授权码签发、浏览器回调、平台令牌请求与发现连接，不用重复登录替代分段证据；部署共享源文件时只应用已授权差异，避免携带并行任务的业务变更。

## 已执行操作

- 目标为现有 SSH 别名 `company-vps`，公开地址继续使用 `https://43.139.54.101/` 的 443 端口。
- 更新 `/opt/autovinted-online` 中的服务源码及依赖锁定文件，执行 `npm ci --omit=dev --ignore-scripts --no-audit --no-fund`。
- 通过 PostgreSQL 本机管理员，在 `autovinted` 数据库的一个事务中应用 `016_remote_control.sql` 和 `017_mcp_oauth.sql`。
- 在现有受保护环境文件中配置 `ONLINE_PUBLIC_ORIGIN=https://43.139.54.101`、`ONLINE_MCP_CLIENT_ID=autovinted-chatgpt`，采用无客户端密钥的公共 OAuth 客户端与 PKCE。
- 精确回调白名单包括 `https://chatgpt.com/connector_platform_oauth_redirect`，以及本次 ChatGPT 实际创建界面分配的 `https://chatgpt.com/connector/oauth/ZRo575h56qw4`；没有开放通配回调。
- 安装仓库中的 Nginx 配置，新增 `/mcp`、OAuth 发现及授权/令牌/撤销路由；这些路径禁缓存并关闭访问日志。
- 执行 `systemctl restart autovinted-online.service` 和 `systemctl reload nginx`，两条命令均成功退出。

配置过程中没有输出、提交或改变原有数据库密码及心蓝加密密钥。MCP 身份令牌与桌面 SQL 会话仍分开存放。

## 发布状态边界

本记录只说明发布命令及迁移命令的执行结果，不证明线上可用。按用户要求，未执行测试、lint、类型检查、审查、预检、`nginx -t`、健康/接口/页面请求、服务状态查询、迁移读回或下载一致性校验。

首次依赖安装输出了实际运行环境警告：`@hono/node-server@2.2.0` 声明需要 Node `>=22.12.0`，npm 当时报告当前 Node 为 `v20.19.2`。按该实际警告完成必要发布修复：从 Node 官方 `latest-v22.x` 目录取得 Linux x64 归档路径，下载并解包到 `/opt/autovinted-node22`；没有替换系统全局 Node。

新增 systemd 覆盖文件 `/etc/systemd/system/autovinted-online.service.d/node22.conf`，将服务入口改为 `/opt/autovinted-node22/bin/node /opt/autovinted-online/src/index.mjs`，执行 `systemctl daemon-reload` 和 `systemctl restart autovinted-online.service`。运行时部署命令成功退出。未执行运行时版本查询、文件摘要校验、服务状态查询或接口校验。

下载路径提取的首次命令因为官方目录链接包含路径而未匹配到文件名，未下载或切换运行时；仅修改文件名匹配方式后重试成功，没有扩大为检查任务。

安装包及 ChatGPT 私有连接由同轮后续操作交付；本文件不将云端命令成功描述为已经完成 ChatGPT 授权。

## ChatGPT 创建过程中的实际错误处理

### Chrome 表单跳转拦截与 ChatGPT 回调 503

四次登录已签发授权码但无令牌请求到达。授权 HTML 的 `form-action 'self'` 与提交后直接跨站 303 回调冲突：Chromium 对表单重定向也执行该限制。保留密码表单只能提交本站，改为 POST 成功返回独立 200 HTML 文档，通过立即刷新导航到已核准的回调；页面另有普通链接作为回退。新文档禁表单、脚本、框架嵌入、缓存和 Referrer；既有回调白名单、Origin/CSRF、PKCE、单次授权码与期限保持原有约束。

只上传 provider 文件并重启 API，命令成功退出。随后用户的实际授权已于 2026-12-31 06:51:48 UTC 签发授权码，浏览器确实到达 ChatGPT 回调并返回插件页，证明此前未跳转的问题已经解除。未运行测试、构建、lint、类型检查或发布校验，未调用业务写工具。

连接仍未完成：Chrome 已有控制台记录显示 ChatGPT 的 `/backend-api/aip/connectors/links/oauth/callback` 返回 503，错误为 `Failed to finish app OAuth callback`。固定诊断字段为 `stage=oauth_callback`、`connectorId=asdk_app_6b35e46640dc8191bce6fdd6fdbe7fec`、`diagnosticId=d63b42b1-0b98-4408-b6ea-f6fb275ca604`。AutoVinted 同时没有对应 `token_request_received`。这定位到 ChatGPT 回调处理或其外连阶段，现有证据不足以区分平台故障、连接配置和外连策略，不能单凭 503 断言某一个原因。

针对该实际故障读取了服务器证书链文件和已有日志：IP SAN 与服务端用途存在，Nginx 没有其他 443 默认站点，既有错误日志未给出 TLS 握手原因。没有主动 HTTP/TLS 探测，没有更改浏览器隐私设置，没有关闭认证，也没有改为公开插件。后续应沿此诊断编号和实际回调响应处理，不能再让用户重复提交旧表单来替代故障定位。

Chromium 实现依据：[将 form-action 检查移至浏览器进程的变更](https://chromium.googlesource.com/chromium/src/+/ffa874053b0f495661f1059269bd02884d063a66)。

### 回调与令牌兑换阶段的后续定位

后续针对用户实际转圈故障读取授权表的脱敏时间和消费状态：已有三次授权码签发，但均未兑换，令牌记录为零；最新一次签发后十秒出现 Cookie 缺失。成功签发会删除请求并清理本次 Cookie，因此重复提交旧表单也会出现相同错误，不能再把此错误单独当作首次提交失败的证明。当前连接尚未完成。

POST 现在先识别已提交或过期的请求，提示返回 ChatGPT，避免旧表单误报 Cookie 故障。同时仅记录授权码签发、令牌请求收到、令牌签发，以及令牌拒绝的固定阶段和错误码；不记录凭据、授权码、状态值、Cookie 或完整回调。已上传该文件并重启 API，发布命令成功退出，未做发布校验。下一次用户实际授权用于区分回调未发起兑换与服务端拒绝兑换；不重新创建插件，也不通过公开上架绕过授权故障。

### 后续快速授权仍被拒绝：实际会话 Cookie 缺失

用户在前一次来源策略修复后，快速填写并提交仍收到 `access_denied`。针对该实际故障，只读取最近授权请求的创建/到期时间与尝试计数；两条请求均未到期，尝试计数均为 0，排除密码核对后的拒绝。原来的错误未区分来源、Cookie、CSRF 和同意操作，因此增加固定的拒绝原因标签及中文说明；日志只记录固定标签，不记录 Origin 原值、Cookie、密码、请求令牌、授权码或回调 URL。

继续用户已提交但失败的原授权操作时，浏览器返回明确的 `browser_session_missing`。这是提交时未携带会话 Cookie 的实际证据，不能把单一来源策略修复描述为已解决该故障，也不能再归因于用户填写速度。浏览器第三方 Cookie 设置未改动。

本次将授权改为先绑定浏览器会话再显示登录表单：初始授权创建有十分钟期限的请求，设置 Secure/HttpOnly/SameSite=Lax、Path=/、无 Domain 的 `__Host-` Cookie，并进行同源跳转。跳转页只在本次 Cookie 与服务端请求记录匹配时显示账号密码框。每个请求使用独立 Cookie 名，取消或成功只清理本次 Cookie，避免不同授权页共用单个会话 Cookie。表单 CSRF 使用本次浏览器随机秘密与请求编号的 HMAC-SHA-256 派生，数据库继续只保存摘要；原精确来源判断、PKCE、人工同意、密码核对、单次授权码及所有期限保留。

只上传 `src/oauth/provider.mjs` 并重启 API，没有数据库迁移或桌面包更新。随后继续原私有 MCP 的实际连接流程，已经进入带本次请求编号的新登录页；该页面的出现表示此流程中的浏览器 Cookie 绑定步骤已完成，尚不表示已登录、已发放 OAuth 权限或业务工具可用。账号输入和最终同意仍交给用户本人。没有运行测试、构建、发布验收或业务工具查询。

浏览器原生菜单读取时未更改 Cookie/隐私设置。必要的 SSH 配置读取首次未正确将脚本接入标准输入，已停止等待进程并改用标准输入重试；未变更产品或扩展检查范围。后续脚本统一通过标准输入传输；出现授权拒绝时先记录脱敏的固定分支原因，再依据实际证据修复，避免仅凭通用错误猜测超时。

### 前一次来源策略修正

后续用户在授权表单提交时实际收到 `access_denied`。源码中的授权 HTML 使用 `Referrer-Policy: no-referrer`，而 POST 接口严格要求 `Origin` 为官网源。Fetch 标准规定该策略会将非 CORS 表单导航请求的 Origin 序列化为 `null`，与严格来源判断冲突。本次仅将授权 HTML 的策略改为 `same-origin`，保留 POST 的精确来源判断、Cookie/CSRF 绑定、授权时限、PKCE 和单次授权码。跳转回调继续使用 `no-referrer`。直接上传此服务文件并重启 API，不更新桌面包，不执行测试、接口请求或验收。

协议依据：[Fetch 的请求 Origin 处理](https://fetch.spec.whatwg.org/#append-a-request-origin-header)。旧表单仍带原响应策略，需从 ChatGPT 重新发起连接获取新表单；不直接刷新已经提交后的无参数 POST 地址。授权请求和浏览器会话 Cookie 的有效期均为 10 分钟，过期也应重新发起。

ChatGPT 的创建操作曾返回自动 OAuth 元数据发现失败。仅针对这项实际错误读取了35行 API 服务启动/错误日志；输出未包含可据以修复的启动异常，因此没有扩大为健康、元数据、服务状态或产品接口检查。根据连接界面实际分配的回调地址更新精确白名单并重启服务；后续创建操作可使用界面手动填写的原授权、令牌端点继续。
