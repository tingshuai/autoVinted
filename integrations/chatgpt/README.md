# AutoVinted ChatGPT 私有接入

`autovinted/` 是已保存到账号的便携插件源文件，适用于支持 MCP 包的桌面客户端。ChatGPT 网页将其显示为仅桌面端打开；网页云端接入使用同轮配置的自定义 MCP 连接。

- 私有便携插件：<https://chatgpt.com/plugins/plugins_6b35e317563c8191b52ba537d630e384>
- 网页云端连接：<https://chatgpt.com/plugins/plugin_asdk_app_6b35e46640dc8191bce6fdd6fdbe7fec>
- 共用 MCP：`https://43.139.54.101/mcp`

两者均连接原有服务器，不部署新服务、不引入另一个业务库。账号登录与 OAuth 同意只在官方 AutoVinted 授权页完成。不要在包中写入客户端密钥、账号密码、授权码或访问令牌。

本次云端配置已创建，交付时停留在账号登录授权页。尚未完成用户授权，也没有进行工具调用验收。

部署和必要配置见 [连接说明](../../docs/desktop/mcp-connection.md) 与 [v0.1.20 发布记录](../../docs/desktop/release-0.1.20.md)。
