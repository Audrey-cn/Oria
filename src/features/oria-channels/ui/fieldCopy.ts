import type { AppSettings } from '../../../types';
import { sanitizeBrandDisplayText } from '../../../shared/brand';
import type { OriaCoreMessagingField } from '../model/types';

// 频道字段的 zh 本地化：后端注册表（config_defaults.py messaging 分类）只提供
// 英文 label/description，这里按"公共字段键 + 平台覆盖"两级映射翻译。键来自
// messaging_management._inventory_field_key（env 前缀剥离后的小写形式），en 环境
// 使用后端英文文案；两种语言的显示文案均通过统一品牌适配。
// 结构：zhLabels[字段键] 通用译名；zhLabelsByPlatform[平台ID][字段键] 同键不同义
// 时的平台覆盖。覆盖范围对齐 2026-08 网关清单全量（26 平台 / 83 键）；后端新增
// 字段时回退原文（与旧行为一致），不阻塞 UI。

const zhLabels: Record<string, string> = {
  access_token: '访问令牌',
  account_sid: 'Twilio Account SID',
  address: '邮箱地址',
  agent_id: '回调 Agent ID',
  agent_name: 'A2A Agent 名称',
  allowed_groups: '允许的群 ID（逗号分隔）',
  allowed_rooms: '允许的房间 ID（逗号分隔）',
  allowed_users: '允许的用户（逗号分隔）',
  app_id: 'App ID',
  app_secret: 'App Secret',
  app_token: 'App-Level Token（xapp-...）',
  auth_tag: 'NIP-OA 认证标签 JSON（可留空）',
  auth_token: 'Twilio Auth Token',
  auto_accept: '自动接受联系人请求？（true/false）',
  bearer_token: '共享 Bearer 令牌（留空仅限本机）',
  bot_id: '机器人 ID',
  bot_token: 'Bot Token',
  channel: 'IRC 频道',
  channel_access_token: '频道访问令牌',
  channel_secret: '频道密钥',
  channels: '频道 UUID（逗号分隔）',
  cli_path: 'buzz CLI 路径（可留空）',
  client_id: 'Client ID',
  client_secret: 'Client Secret',
  corp_id: '企业 ID',
  corp_secret: '企业 Secret',
  credentials_file: '凭据文件路径（可留空）',
  dashboard_host: 'Dashboard 主机',
  device_id: '设备 ID（跨重启保持稳定）',
  domain: '域名（feishu/lark）',
  enabled: '启用（true/false）',
  encoding_aes_key: 'EncodingAESKey',
  group_allowed: '允许的群 ID（逗号分隔，或 * 表示任意）',
  group_allowed_users: '允许的群 ID',
  homeserver: 'Homeserver 地址',
  host: '监听主机',
  http_events_audience: 'HTTP 事件令牌受众',
  http_events_service_account_email: 'HTTP 事件服务账号邮箱',
  http_events_url: 'HTTP 事件回调 URL',
  imap_host: 'IMAP 服务器',
  key: '认证密钥',
  markdown: '以 Markdown 渲染回复？（true/false）',
  mention_patterns: '群聊唤醒词模式',
  model_name: '模型名称',
  nickname: 'IRC 昵称',
  nickserv_password: 'NickServ 密码',
  node_bin: 'Node 可执行文件路径',
  password: '密码',
  peer_tokens: 'A2A 按对端令牌（名称:令牌，逗号分隔；可留空）',
  phone_number: '电话号码',
  poll_interval: '轮询间隔（秒）',
  port: '端口',
  private_key: 'Nostr 私钥（nsec 或 hex）',
  project_id: '项目 ID',
  project_secret: '项目密钥',
  public_url: '公网 HTTPS 基础 URL',
  publish_topic: '发布主题（可留空）',
  reactions: '启用表情回应 Tapback？（true/false）',
  recovery_key: '恢复密钥',
  relay_url: '中继地址',
  sandbox: '沙箱模式',
  secret: '密钥',
  server: 'IRC 服务器',
  server_password: 'IRC 服务器密码',
  server_url: '服务器地址',
  service_account_json: '服务账号 JSON 路径（留空用 ADC）',
  sidecar_autostart: '连接时自动启动 Sidecar？',
  sidecar_port: 'Sidecar 控制端口',
  slow_response_threshold: '慢响应阈值（秒）',
  smtp_host: 'SMTP 服务器',
  smtp_port: 'SMTP 端口',
  spectrum_host: 'Spectrum API 主机',
  subscription_name: 'Pub/Sub 订阅名称',
  telemetry: '启用 Spectrum 遥测？（true/false）',
  tenant_id: '租户 ID',
  token: '访问令牌',
  topic: '订阅主题',
  transport: '传输方式（auto/websocket/poll）',
  url: '服务地址',
  use_tls: '启用 TLS？（true/false）',
  user_id: '用户 ID',
  webhook_url: 'Webhook 地址',
  ws_url: 'WebSocket 地址',
};

// 同键不同义：label 需要平台语境时按 [平台ID][字段键] 覆盖
const zhLabelsByPlatform: Record<string, Record<string, string>> = {
  bluebubbles: {
    allowed_users: '允许的 iMessage 地址（逗号分隔）',
    server_url: 'BlueBubbles 服务器地址',
    password: 'BlueBubbles 服务器密码',
  },
  discord: {
    allowed_users: '允许的 Discord 用户 ID（逗号分隔）',
  },
  google_chat: {
    allowed_users: '允许的用户邮箱（逗号分隔）',
    project_id: 'GCP 项目 ID',
  },
  irc: {
    allowed_users: '允许的昵称（逗号分隔）',
    port: 'IRC 端口',
  },
  matrix: {
    allowed_users: '允许的 Matrix 用户 ID（逗号分隔）',
    password: 'Matrix 密码',
  },
  mattermost: {
    allowed_users: '允许的 Mattermost 用户 ID（逗号分隔）',
    token: 'Mattermost Bot Token',
    url: 'Mattermost 服务器地址',
  },
  ntfy: {
    allowed_users: '允许的主题名（逗号分隔）',
    token: 'ntfy 认证令牌（可留空）',
  },
  qqbot: {
    allowed_users: '允许的 QQ 用户',
  },
  simplex: {
    allowed_users: '允许的联系人 ID（逗号分隔）',
  },
  slack: {
    allowed_users: '允许的 Slack 成员 ID',
    bot_token: 'Bot Token（xoxb-...）',
  },
  telegram: {
    allowed_users: '允许的 Telegram 用户 ID（逗号分隔）',
  },
  a2a: {
    port: 'A2A 端口（默认 9900）',
    host: '监听主机（默认 127.0.0.1）',
  },
  api_server: {
    port: 'API server 端口',
    host: 'API server 主机',
    enabled: '启用 API server（true/false）',
  },
  line: {
    port: 'Webhook 端口',
    host: 'Webhook 主机',
  },
  teams: {
    port: 'Webhook 端口',
    host: 'Webhook 主机',
  },
  webhook: {
    port: 'Webhook 端口',
    secret: 'Webhook 密钥',
    enabled: '启用 Webhook（true/false）',
  },
  homeassistant: {
    token: 'Home Assistant 长期访问令牌',
    url: 'Home Assistant 地址',
  },
  wecom: {
    secret: '企业微信 Secret',
  },
  wecom_callback: {
    token: '回调验证令牌',
  },
  photon: {
    project_id: 'Spectrum 项目 ID',
  },
  dingtalk: {
    client_id: 'Client ID（AppKey）',
  },
  email: {
    password: '邮箱密码',
  },
  whatsapp: {
    enabled: '启用 WhatsApp（true/false）',
    mode: 'WhatsApp 模式',
    dm_policy: 'WhatsApp DM 授权策略',
  },
  signal: {
    http_url: 'Signal 网桥地址',
    account: 'Signal 账号',
    allowed_users: '允许的 Signal 用户',
  },
  feishu: {
    encrypt_key: 'Encrypt Key',
    verification_token: 'Verification Token',
  },
  weixin: {
    account_id: 'iLink Bot 账号 ID',
    token: 'iLink Bot Token',
    base_url: 'iLink API 基础地址',
  },
  raft: {
    profile: 'Raft Agent Profile',
  },
};

const zhDescriptions: Record<string, string> = {
  access_token: 'Matrix 访问令牌（优先于密码登录）',
  account_sid: 'Twilio Account SID',
  address: '邮箱账户地址',
  agent_id: '企业微信回调模式的 Agent ID（自建应用）',
  agent_name: 'Agent Card 上对外展示的名称（默认由主机名推导）',
  allowed_groups: '允许 Bot 响应的 LINE 群 ID（C 前缀，逗号分隔）',
  allowed_rooms: '允许 Bot 响应的 LINE 房间 ID（R 前缀，逗号分隔）',
  app_secret: '飞书/Lark 应用的 App Secret',
  app_token:
    'Socket Mode 所需的 Slack 应用级令牌（xapp-）。在 Basic Information → App-Level Tokens 获取，并确认事件订阅包含 message.im、message.channels、message.groups、message.mpim、app_mention',
  auth_tag: '可选：NIP-42 WebSocket 认证所用的 NIP-OA 属主证明标签 JSON',
  auth_token: 'Twilio Auth Token',
  auto_accept: '自动接受传入的联系人请求（默认 true）',
  bearer_token:
    '入站 A2A 调用的共享 Bearer 令牌（身份回退为调用方 IP）。完全未配置令牌时仅绑定 127.0.0.1（不允许远程访问）',
  bot_id: '企业微信智能机器人的 Bot ID',
  channel: '要加入的 IRC 频道（如 #oria）',
  channel_access_token:
    'LINE 频道长期访问令牌（LINE Developers Console > Messaging API > Channel access token）',
  channel_secret: 'LINE 频道密钥（用于 HMAC-SHA256 Webhook 签名校验）',
  channels: '要监听的频道 UUID（逗号分隔，默认全部已加入的频道）',
  cli_path: 'buzz CLI 可执行文件路径（默认依次查找 PATH 中的 buzz 与 ~/bin/buzz）',
  corp_id: '企业微信回调模式的企业 ID（自建应用）',
  corp_secret: '企业微信回调模式的企业 Secret',
  credentials_file: '保存 nsec 的 JSON 凭据文件（未设置 BUZZ_PRIVATE_KEY 时的回退）',
  dashboard_host: 'Photon Dashboard API 主机（默认 https://app.photon.codes）',
  device_id: '跨重启 E2EE 持久化所用的稳定 Matrix 设备 ID（如 ORIA_CORE_BOT）',
  domain: '域名：feishu（中国）或 lark（国际版）',
  encoding_aes_key: '企业微信回调消息加解密所用的 EncodingAESKey',
  group_allowed:
    '允许 Bot 参与的 SimpleX 群 ID（逗号分隔），或 * 表示任意群。留空则完全忽略群消息（更安全的默认——否则机器人在群里会处理每个成员的消息）',
  homeserver: 'Matrix homeserver 地址（如 https://matrix.example.org）',
  http_events_audience:
    'Google 签发的 HTTP 事件 Bearer 令牌的预期受众。默认取 GOOGLE_CHAT_HTTP_EVENTS_URL',
  http_events_service_account_email: 'HTTP 事件 Bearer 令牌的预期 Google 服务账号邮箱',
  http_events_url: '接收 Chat 消息事件的认证 HTTP 端点',
  imap_host: '收信轮询所用的 IMAP 服务器（如 imap.gmail.com）',
  key: 'API server 认证用的 Bearer 令牌。启用 API server 时必填，缺失则服务拒绝启动',
  mention_patterns: '群聊唤醒词正则（JSON 数组或逗号/换行分隔，默认使用运行时内置唤醒词）',
  model_name: '在 /v1/models 上展示的模型名。默认取 profile 名，多用户接入 OpenWebUI 时有用',
  nickname: 'Bot 在 IRC 的昵称',
  nickserv_password: '用于昵称认证的 NickServ 密码',
  node_bin: 'Node 可执行文件路径（默认取 shutil.which("node")）',
  peer_tokens:
    '按对端的 Bearer 令牌（格式 alice:tok1,bob:tok2）。每个远端 Agent 独立凭据，匹配的名称即用于限流、信任与审计的认证身份',
  phone_number: 'Twilio 电话号码（支持短信，E.164 格式）',
  poll_interval: '入站轮询间隔秒数（默认 4）',
  private_key: 'Agent 的 Buzz 身份 Nostr 私钥（nsec 或 hex）——唯一的 Buzz 机密',
  project_secret: '与 Spectrum 项目 ID 配对的项目密钥（由 oria-core photon setup 设置）',
  public_url:
    '用于向 LINE 提供图片/音频/视频的公网 HTTPS 基础 URL（如 https://my-tunnel.example.com）。绑定地址不可直接访问时发送媒体必需',
  publish_topic: '发布回复的主题（默认取 NTFY_TOPIC）',
  reactions:
    '以 Tapback 👀/👍/👎 展示处理状态，并把 Bot 消息上的 Tapback 转给 Agent（true/false，默认 false）',
  recovery_key:
    '设备密钥轮换后跨签名验证所用的 Matrix 恢复密钥（Element：Settings → Security → Recovery Key）',
  relay_url: 'Buzz 社区中继的基础 URL（如 https://mycommunity.communities.buzz.xyz）',
  sandbox: '开发测试用的 QQ 沙箱模式（true/false）',
  server: 'IRC 服务器主机名（如 irc.libera.chat）',
  server_password: 'IRC 服务器密码（需要时填写）',
  service_account_json:
    '服务账号 JSON 密钥路径（或内联 JSON）。留空则在 Cloud Run / GCE 上使用应用默认凭据，并回退 GOOGLE_APPLICATION_CREDENTIALS',
  sidecar_autostart: '连接时拉起 Node Sidecar（true/false，默认 true）',
  sidecar_port: 'Node Sidecar 控制+入站通道的回环端口（默认 8789）',
  slow_response_threshold: '触发慢 LLM 补送按钮前的等待秒数（默认 45；设 0 禁用并始终 Push 回退）',
  smtp_host: 'SMTP 服务器（如 smtp.gmail.com）',
  smtp_port: 'SMTP 端口（默认 587）',
  spectrum_host: 'Photon Spectrum API 主机（默认 https://spectrum.photon.codes）',
  subscription_name: '可选：拉模式入站事件的 Pub/Sub 订阅路径',
  telemetry:
    '在 Sidecar 中启用 Spectrum SDK 遥测（true/false，默认 false；可用 oria-core photon telemetry on|off 切换）',
  tenant_id: '承载 Bot 应用的 Azure AD 租户 ID',
  topic: '要订阅的主题名（如 oria-in）',
  transport: '入站传输方式：auto（WebSocket 优先、轮询回退，默认）、websocket 或 poll',
  use_tls: 'IRC 连接启用 TLS（1/true/yes 开启；端口 6697 时默认开启）',
  user_id: 'Matrix 用户 ID（如 @oriaCore:example.org）',
  webhook_url: '跨平台 / 定时投递所用的固定机器人 Webhook URL',
  ws_url: 'simplex-chat 守护进程的 WebSocket 地址（如 ws://127.0.0.1:5225）',
};

// 同键不同义：description 按 [平台ID][字段键] 覆盖
const zhDescriptionsByPlatform: Record<string, Record<string, string>> = {
  bluebubbles: {
    allowed_users: '允许使用 Bot 的 iMessage 地址（邮箱或手机号，逗号分隔）',
    server_url: '用于 iMessage 集成的 BlueBubbles 服务器地址（如 http://192.168.1.10:1234）',
    password: 'BlueBubbles 服务器密码（来自 BlueBubbles Server → Settings → API）',
  },
  buzz: {
    allowed_users: '允许与 Agent 对话的 npub 或 hex 公钥（逗号分隔）',
  },
  dingtalk: {
    allowed_users: '允许与 Bot 对话的员工/发送者 ID（逗号分隔，* 表示任意）',
    client_id: '钉钉应用 AppKey（Client ID）',
    client_secret: '钉钉应用 AppSecret（Client Secret）',
  },
  discord: {
    allowed_users: '允许使用 Bot 的 Discord 用户 ID（逗号分隔）',
    bot_token: 'Discord 开发者门户生成的 Bot Token',
  },
  email: {
    allowed_users: '允许与 Bot 对话的邮箱地址（逗号分隔）',
    password: '邮箱账户密码 / 应用专用密码',
  },
  feishu: {
    allowed_users: '允许与 Bot 对话的飞书用户 ID（逗号分隔）',
    app_id: '飞书/Lark 应用的 App ID',
    encrypt_key: '飞书/Lark 的 Encrypt Key（消息加密密钥）',
    verification_token: '飞书/Lark 的 Verification Token（回调验签令牌）',
  },
  google_chat: {
    allowed_users: '允许与 Bot 互动的用户邮箱（逗号分隔）',
    project_id: '可选 Pub/Sub 入站模式所用的 GCP 项目 ID。回退 GOOGLE_CLOUD_PROJECT',
  },
  irc: {
    allowed_users: '允许与 Bot 对话的 IRC 昵称（逗号分隔）',
    port: 'IRC 服务器端口（TLS 默认 6697，无 TLS 6667）',
  },
  line: {
    allowed_users: '允许与 Bot 私聊的 LINE 用户 ID（逗号分隔，U 前缀）',
    port: 'Webhook 监听端口（默认 8646）',
    host: 'Webhook 绑定主机（默认不设 → 双栈，所有 IPv4+IPv6 接口）',
  },
  matrix: {
    allowed_users: '允许使用 Bot 的 Matrix 用户 ID（逗号分隔，@user:server 格式）',
    password: 'Matrix 账户密码（MATRIX_ACCESS_TOKEN 的替代）',
  },
  mattermost: {
    allowed_users: '允许使用 Bot 的 Mattermost 用户 ID（逗号分隔）',
    token: 'Mattermost Bot Token 或个人访问令牌',
    url: 'Mattermost 服务器地址（如 https://mm.example.com）',
  },
  ntfy: {
    allowed_users: '允许的主题名白名单（逗号分隔）',
    token: 'Bearer 令牌或 Basic 认证的 user:pass（可选）',
    markdown: '以 X-Markdown: true 头发送回复（true/false，默认 false）',
  },
  photon: {
    allowed_users: '允许与 Bot 对话的 E.164 手机号（逗号分隔）',
    project_id: 'Spectrum 项目 ID（项目的 spectrumProjectId；由 oria-core photon setup 设置）',
    markdown:
      '以 Markdown 发送回复——iMessage 原生渲染，其他 Spectrum 平台降级为纯文本（true/false，默认 true）',
  },
  qqbot: {
    allowed_users: '允许使用 Bot 的 QQ 用户 ID（逗号分隔）',
    client_secret: 'QQ 开放平台的 Bot Client Secret',
    app_id: 'QQ 开放平台（q.qq.com）的 Bot App ID',
  },
  simplex: {
    allowed_users: '允许与 Bot 对话的 SimpleX 联系人 ID（逗号分隔）',
  },
  slack: {
    allowed_users:
      '允许使用 Oria Core 的 Slack 成员 ID（逗号分隔），如 U01ABC2DEF3。不设置时 Slack 可能连接成功但默认拒收消息',
    bot_token:
      'Slack Bot Token（xoxb-）。安装应用后在 OAuth & Permissions 页获取。所需权限：chat:write、app_mentions:read、channels:history、groups:history、im:history、im:read、im:write、mpim:history、mpim:read、users:read、files:read、files:write',
  },
  teams: {
    allowed_users: '允许与 Bot 对话的 Teams 用户 ID / UPN（逗号分隔）',
    port: 'Webhook 监听端口（Bot Framework 默认 3978）',
    host: 'Webhook 绑定主机（默认不设 → 双栈，所有 IPv4+IPv6 接口）',
    client_id: 'Azure AD 应用（Bot Framework）的 Client ID',
    client_secret: 'Azure AD 应用的 Client Secret',
  },
  telegram: {
    allowed_users:
      '立即放行的 Telegram 数字用户 ID（逗号分隔，可选）；留空时新用户通过 DM 配对审批',
    bot_token: '@BotFather 生成的完整 Telegram Bot Token（数字 Bot ID:密钥 串）',
  },
  whatsapp: {
    allowed_users: '允许与 Bot 对话的 WhatsApp 用户 ID（逗号分隔）',
    enabled: '启用 WhatsApp 适配器（需要 Node.js 桥接进程运行）',
    mode: 'WhatsApp 网桥模式',
    dm_policy: 'WhatsApp 私信的授权方式',
  },
  signal: {
    http_url: 'signal-cli REST API 基础地址，如 http://127.0.0.1:8080',
    account: '已在网桥注册的 Signal 账号手机号',
    allowed_users: '允许使用 Bot 的 Signal 用户（逗号分隔）',
  },
  weixin: {
    account_id: '通过 oria-core gateway setup 扫码登录获得的 iLink Bot 账号 ID',
    token: '通过 oria-core gateway setup 扫码登录获得的 iLink Bot Token',
    base_url: '扫码登录保存的 iLink API 基础地址（默认 https://ilinkai.weixin.qq.com）',
  },
  raft: {
    profile: 'Raft Agent profile 标识——设置后自动启用该适配器',
  },
  a2a: {
    port: '入站 A2A 服务端口（默认 9900）',
    host: '入站绑定主机。默认 127.0.0.1；仅当设置了 Bearer 令牌且你显式选择时才放宽到 0.0.0.0',
  },
  api_server: {
    port: 'API server 端口（默认 8642）',
    host: 'API server 的绑定地址（默认 127.0.0.1）。即使仅绑定回环，API_SERVER_KEY 仍必填',
    enabled: '启用 OpenAI 兼容 API server（true/false）。允许 Open WebUI、LobeChat 等前端接入',
  },
  webhook: {
    port: 'Webhook HTTP 服务端口（默认 8644）',
    secret: 'Webhook 签名校验的全局 HMAC 密钥（可在 config.yaml 中按路由覆盖）',
    enabled: '启用 Webhook 平台适配器以接收 GitHub、GitLab 等事件',
  },
  homeassistant: {
    token: 'Home Assistant 长期访问令牌',
    url: 'Home Assistant 基础地址（默认 http://homeassistant.local:8123）',
  },
  wecom: {
    secret: '企业微信智能机器人的 Secret',
  },
  wecom_callback: {
    token: '企业微信回调验证令牌',
  },
};

export function localizeMessagingField(
  platformId: string,
  field: OriaCoreMessagingField,
  language: AppSettings['language']
): OriaCoreMessagingField {
  const zh = language === 'zh';
  const displayLanguage = zh ? 'zh' : 'en';
  const label = sanitizeBrandDisplayText(
    zh
      ? (zhLabelsByPlatform[platformId]?.[field.key] ?? zhLabels[field.key] ?? field.label)
      : field.label,
    displayLanguage
  );
  const description = sanitizeBrandDisplayText(
    zh
      ? (zhDescriptionsByPlatform[platformId]?.[field.key] ??
          zhDescriptions[field.key] ??
          field.description)
      : field.description,
    displayLanguage
  );
  if (label === field.label && description === field.description) return field;
  return { ...field, label, description };
}
