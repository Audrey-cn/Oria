# 为 Oria 桌面版启用账号登录

本页供发行维护者使用。用户操作见[本机连接指南](local-connections.md)。Google、Microsoft、GitHub、X 可以分开启用。飞书个人文档走动态注册，不需要构建输入。个人伙伴设置、聊天和用户端环境文件都无需填写发行方凭据。

## 发行前配置

仅在本地开发进程或执行 Electron 构建的进程中提供下列公开标识。未配置的平台沿用现有入口。发布构建遇到非空但格式错误的标识会停止。不要传入 Web 客户端密钥、授权文件、访问令牌或其它产品的应用标识。唯一例外是下表中可选的 Google 桌面应用密钥。切换构建后应重启应用及其后台进程，避免沿用旧进程的配置。

| 构建输入                            | 需要注册的应用                                                                                | 回调和权限                                                                                                                                                                    |
| ----------------------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ORIA_GOOGLE_DESKTOP_CLIENT_ID`     | Google Cloud 中 Oria 专用的桌面应用，启用 Workspace MCP、相应 API 和 AI 代理用途              | 本机 `http://127.0.0.1:27891/callback`，仅为选中的服务申请只读范围                                                                                                            |
| `ORIA_GOOGLE_DESKTOP_CLIENT_SECRET` | 可选。上述 Google 桌面应用自动生成的密钥，格式为 `GOCSPX-` 加 28 位字母、数字、下划线或连字符 | 仅在令牌请求中随 PKCE 一并发送。必须与 `ORIA_GOOGLE_DESKTOP_CLIENT_ID` 同时提供                                                                                               |
| `ORIA_MICROSOFT_DESKTOP_CLIENT_ID`  | Microsoft Entra 中支持组织及个人账号的公共原生应用，使用应用程序 ID                           | 在应用清单中按桌面平台登记 `http://127.0.0.1:27892/callback`。邮件和日历申请 `Mail.ReadBasic`、`Calendars.ReadBasic`，云盘申请 `Files.Read`，分别申请 `offline_access` 以续期 |
| `ORIA_GITHUB_DESKTOP_CLIENT_ID`     | Oria 专用 GitHub OAuth App，开启 Device Flow                                                  | 设备短码，无本机回调，申请 `read:user`，走只读服务。不要提供 GitHub App ID 或应用密钥                                                                                         |
| `ORIA_X_DESKTOP_CLIENT_ID`          | Oria 专用 OAuth 2.0 Native App，启用 PKCE，评估发布和计费条件                                 | 精确登记 `http://127.0.0.1:27891/callback`，申请 `tweet.read users.read offline.access`                                                                                       |

- [Google Workspace MCP 配置](https://developers.google.com/workspace/guides/configure-mcp-servers)和[桌面 OAuth 流程](https://developers.google.com/identity/protocols/oauth2/native-app)说明了应用类型及登录要求。按服务分开申请 Gmail 只读、日历列表与事件和忙闲、云盘只读、文档只读或表格只读。个人快速设置可供自用。发行方需按目标受众完成同意屏幕、测试用户、适用审核和组织准入。
- [Microsoft 授权码与 PKCE](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow)和[本机回调限制](https://learn.microsoft.com/en-us/entra/identity-platform/reply-url)说明了公共客户端和回调注册。仅使用委托权限。两项服务使用同一应用 ID，各自授权和保存会话。不要为该应用预授其它 Graph 权限。更换 ID 前保留恢复方案，旧授权绑定原应用。独立 Outlook 工具仍走自己的配置。
- [GitHub 设备流程](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps#device-flow)通过公开 Client ID 发起授权。接受大小写敏感的 `Ov23li` 加 14 位字母数字或旧式 20 位十六进制标识。用户在 GitHub 网页确认短码。未配置时优先使用个人访问令牌，创建页[预填只读权限](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens#pre-filling-fine-grained-personal-access-token-details-using-url-parameters)。不要在构建中使用 GitHub CLI 或其他工具的身份。
- [X 官方 MCP](https://docs.x.com/tools/mcp) 不支持动态注册。构建允许 16 到 96 位大小写字母、数字、下划线和连字符。评估应用配额、计费归属以及同一用户多次授权导致其他连接失效的问题。未开启时仍能用应用令牌读取公开内容。
- [飞书个人授权](https://open.feishu.cn/document/mcp_open_tools/end-user-use-remote-mcp-server)基于[服务发现](https://mcp.feishu.cn/.well-known/oauth-protected-resource/mcp)和[授权端点](https://accounts.feishu.cn/.well-known/oauth-authorization-server/mcp)。限定中国大陆官方服务，授权申请包括云文档搜索、读取、列目录与续期。测试组织应确认官方应用已获准使用，验证拒绝、续期和工具范围。个人授权与频道扫码创建应用分别验收。
- Google 桌面应用密钥：Google 将已安装应用视为公共客户端，其[桌面密钥并非机密](https://developers.google.com/identity/protocols/oauth2/native-app)，可以随安装包分发，令牌端点却可能因缺少它而拒绝请求（如 `client_secret is missing`）。因此该值可选：未提供时仍走无密钥的 PKCE 流程，提供后令牌请求以 `client_secret_post` 附带它，PKCE 保持不变。它只写入主进程构建和引擎启动环境，不写入配置文件、日志、错误信息、预加载脚本或渲染器脚本，构建检查会核对这一点。不要把 Web 应用的客户端密钥填在这里。
- 开发态可先在构建进程的环境中设置上述标识并重启。Google 客户端格式为数字、连字符、小写字母数字串及 `.apps.googleusercontent.com` 后缀。微软要求非零 UUID。格式检查无法确认应用归属、审核状态或账号权限。
- 登录由系统浏览器确认。使用同一本机回调端口的授权请依次进行。回调端口被占用时，先结束其它授权流程再重试。取消重新授权会保留上一次成功的本地授权。移除连接会清除相应的本地授权，如需撤销平台授权还应在平台账号中操作。

## 发布工作流与离线检查

[发布工作流](../../.github/workflows/release.yml)在 macOS、Windows 和 Linux 的桌面构建步骤读取前三项同名（含可选的 Google 桌面应用密钥） [Actions 仓库变量](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-variables)。只填 Oria 自己的公开应用 ID。每个变量都可独立留空，未注册时全部留空即可。X 仅保留单独构建选项，常规发布不注入。

1. 在干净环境运行 `npm run build:release`。构建前检查格式和允许的变量，构建后检查选定的标识出现在主进程脚本中，并检查预加载脚本和渲染器脚本里没有相同值。检查器只输出平台名，不打印输入值。该命令不打包安装程序或发布。
2. 运行 `npx vitest run tests/unit/desktop-login-release.test.ts tests/unit/desktop-oauth-clients.test.ts`，检查三端接线、空值、格式错误及模拟 ID。若使用临时测试标识构建，验证后清除环境变量，重新运行无预置构建。不要分发测试构建。
3. 将来注册应用后，按上表逐项填写仓库变量，使用新构建完成下方的真实账号验收。撤回某项预置时清空对应变量并重新构建。应用是否获准访问、实际续期和用户组织策略只能通过相应平台确认。

## 可选 WhatsApp 网桥

打包阶段为 electron-builder 设置 `ORIA_BUNDLE_WHATSAPP_BRIDGE=1`，确认运行时含 `aiohttp`。默认不下载网桥依赖。启用后，打包机需能访问 npm 官方仓库。打包工具根据随附锁文件安装生产依赖，禁止安装脚本和可选原生依赖，校验固定来源及完整性，并在最终运行时摘要中纳入这些文件。当前 macOS 测试目录约增加 36 MB，压缩后大小另计。

桌面包使用随附 Electron 的 Node 模式仅运行随包网桥，扫码时不安装依赖。开发环境需要 Oria Core 管理的 Node.js 20+ 和已准备好的网桥依赖。WhatsApp Cloud 使用独立接口。本机网桥基于 Baileys，启用前应核实发布目标、平台条款和依赖许可。

## 发布验收清单

1. 用空白伙伴检查 100 张卡片。无预置时有 57 个网页授权入口。预置 Google 可增加 5 个，Microsoft 增加 2 个，GitHub 增加 1 个，三个发布变量全部预置时为 65 个。另行构建时预置 X 可再增加 1 个。保留已装服务和已保存凭据。验证切换登录方式不会把草稿令牌带入登录请求。
2. 使用授权测试账号分别实测已预置的服务与飞书文档，核对浏览器域名、账号、同意范围、重定向和首次只读调用。关闭窗口、拒绝、移除、禁用或切换伙伴后不得写入迟到的授权。重启后检查读取和续期。缺少目标应用或权限时，用原版本或账号权限排查，勿自动删除身份。
3. 在目标系统验证 Telegram 托管机器人、个人微信、WhatsApp 首次配对，飞书与 Lark 扫码建应用、钉钉、企业微信智能机器人和 QQ Bot。核对钉钉模板、企业微信短码和 QQ 来源参数是否仍兼容，检查新机器人群聊关闭，私信按返回身份或配对准入。确认飞书首次仅创建者私信可用，验证旧配置不会被替换。分别覆盖过期、取消、保存前核对、重启与允许名单。另行确认外部机器人或关联设备已按需解除。只对获准测试账号检查真实收发。
4. 运行源码校验、运行时签名和安装包完整性检查。记录操作系统、应用版本及通过情况，避免在日志和截图中保留二维码、授权地址、令牌或个人资料。
