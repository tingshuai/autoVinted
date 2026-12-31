# MCP 第一版云端部署记录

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

后续用户在授权表单提交时实际收到 `access_denied`。源码中的授权 HTML 使用 `Referrer-Policy: no-referrer`，而 POST 接口严格要求 `Origin` 为官网源。Fetch 标准规定该策略会将非 CORS 表单导航请求的 Origin 序列化为 `null`，与严格来源判断冲突。本次仅将授权 HTML 的策略改为 `same-origin`，保留 POST 的精确来源判断、Cookie/CSRF 绑定、授权时限、PKCE 和单次授权码。跳转回调继续使用 `no-referrer`。直接上传此服务文件并重启 API，不更新桌面包，不执行测试、接口请求或验收。

协议依据：[Fetch 的请求 Origin 处理](https://fetch.spec.whatwg.org/#append-a-request-origin-header)。旧表单仍带原响应策略，需从 ChatGPT 重新发起连接获取新表单；不直接刷新已经提交后的无参数 POST 地址。授权请求和浏览器会话 Cookie 的有效期均为 10 分钟，过期也应重新发起。

ChatGPT 的创建操作曾返回自动 OAuth 元数据发现失败。仅针对这项实际错误读取了35行 API 服务启动/错误日志；输出未包含可据以修复的启动异常，因此没有扩大为健康、元数据、服务状态或产品接口检查。根据连接界面实际分配的回调地址更新精确白名单并重启服务；后续创建操作可使用界面手动填写的原授权、令牌端点继续。
