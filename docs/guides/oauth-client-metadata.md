# Oria 的 OAuth 客户端身份文档（CIMD）

本页供发行维护者使用。MCP 规范 2025-11-25 推荐 Client ID Metadata Document（CIMD）：`client_id` 是一个 HTTPS 地址，授权服务器会访问它，读取应用名称和回调地址。Oria 默认仍沿用上游 Hermes Agent 的身份文档，连接器可正常使用。发布 Oria 自己的文档后，授权页会显示“Oria”。

## 文件

仓库内的 `docs/oauth/client-metadata.json` 就是要对外发布的文档。其中 `redirect_uris` 必须与引擎实际使用的本机回调完全一致：`127.0.0.1` 和 `localhost` 两个主机名，端口 27890 至 27894，路径 `/callback`。测试 `test_oria_client_metadata_document_matches_code` 会在两者不一致时失败。修改引擎的固定端口或路径时，必须同步修改此文件。

## 发布要求

- 文档必须放在稳定的 HTTPS 地址，路径不能是根路径，不能包含用户信息、查询、片段或 `.`、`..` 段。
- 文档里的 `client_id` 必须与托管地址逐字相同，包括大小写和结尾。
- 授权服务器抓取文档时不得跟随重定向，因此要使用最终地址，不能使用会 301 的别名域名。
- 文档不得包含任何密钥。

建议方案（需发布者确认）：用 GitHub Pages 从 `main` 分支的 `/docs` 目录发布，地址为 `https://audrey-cn.github.io/Oria/oauth/client-metadata.json`。仓库默认不会开启 Pages，需发布者手动开启。若改用其它地址，需同时修改 JSON 里的 `client_id`。

## 启用步骤

1. 在仓库设置里开启 GitHub Pages（来源 `main`，目录 `/docs`），等待部署完成。
2. 在浏览器打开托管地址，确认内容与仓库文件一致，且没有重定向。
3. 构建或启动时提供 `ORIA_OAUTH_CLIENT_METADATA_URL=<托管地址>`（与 `desktop-connector-login.md` 中的其它构建输入同样处理，仅主进程可见，不写入用户配置）。格式错误的值会被忽略，并回退到上游身份。
4. 重启应用及其后台进程。

未提供该输入时，引擎在日志中记录一次“使用上游身份”，行为与之前相同。

## 切换对已有连接的影响

已连接的服务保存着当时的客户端注册（`client_id` 为旧地址）。存在注册时引擎不会再出示新文档，令牌继续沿用旧身份刷新，因此不会中断。仅当刷新因 `invalid_client` 失败时，引擎清除失效的注册，下一次授权才会使用新的 Oria 文档，用户需重新授权一次。上游文档下线时同样走这条路径。单个服务可用 `cimd: false` 改走动态注册。
