/**
 * Curated connector storefront catalog for 5-shelf display.
 * Maps connectors across 5 semantic shelves with metadata for rendering icon cards + actions.
 */

export type ConnectorTier = 'bundled' | 'mcp';
export type ConnectorSource = 'oria-core-mcp' | 'app';

export interface TemplateEnvField {
  name: string;
  label: { zh: string; en: string };
  hint: { zh: string; en: string };
  secret: boolean;
}

export type ConnectorTemplate = {
  requiredEnv: readonly TemplateEnvField[];
  setupHint: { zh: string; en: string };
  sourceUrl: string;
} & (
  | { transport: 'stdio'; command: string; args: readonly string[] }
  | { transport: 'http'; url: string; writeUrl?: string; bearerTokenEnv: string }
);

function field(
  name: string,
  zh: string,
  en: string,
  zhHint: string,
  enHint: string,
  secret = true
): TemplateEnvField {
  return { name, label: { zh, en }, hint: { zh: zhHint, en: enHint }, secret };
}

function stdio(
  command: string,
  args: string[],
  sourceUrl: string,
  zhHint: string,
  enHint: string,
  requiredEnv: TemplateEnvField[] = []
): ConnectorTemplate {
  return {
    transport: 'stdio',
    command,
    args,
    sourceUrl,
    setupHint: { zh: zhHint, en: enHint },
    requiredEnv,
  };
}

function googleWorkspace(service: 'gmail' | 'drive' | 'calendar' | 'docs' | 'sheets') {
  return stdio(
    'uvx',
    ['workspace-mcp', '--transport', 'stdio', '--single-user', '--tools', service],
    'https://github.com/taylorwilsdon/google_workspace_mcp',
    '安装 uv，在 Google Cloud 启用对应的 API，并为 Web OAuth 客户端添加 http://localhost:8000/oauth2callback。首次调用时登录授权。',
    'Install uv, enable the corresponding API in Google Cloud, and add http://localhost:8000/oauth2callback to the web OAuth client. Sign in when you first use a tool.',
    [
      field(
        'GOOGLE_OAUTH_CLIENT_ID',
        'Google OAuth 客户端 ID',
        'Google OAuth client ID',
        '来自 Google Cloud 的 Web 应用凭据。',
        'From your Google Cloud web application credentials.',
        false
      ),
      field(
        'GOOGLE_OAUTH_CLIENT_SECRET',
        'Google OAuth 客户端密钥',
        'Google OAuth client secret',
        '与客户端 ID 配对的密钥。',
        'The secret paired with your client ID.'
      ),
    ]
  );
}

const TEMPLATES = {
  github: {
    transport: 'http',
    url: 'https://api.githubcopilot.com/mcp/readonly',
    writeUrl: 'https://api.githubcopilot.com/mcp/',
    sourceUrl:
      'https://github.com/settings/personal-access-tokens/new?name=Oria&contents=read&issues=read&pull_requests=read',
    setupHint: {
      zh: '已预选代码、议题和拉取请求的只读权限。请在 GitHub 选择仓库并核对权限，组织可能需要审批。',
      en: 'The link suggests read access to code, issues and pull requests. Choose repositories and review permissions on GitHub. Organization approval may be required.',
    },
    bearerTokenEnv: 'GITHUB_PERSONAL_ACCESS_TOKEN',
    requiredEnv: [
      field(
        'GITHUB_PERSONAL_ACCESS_TOKEN',
        'GitHub 个人访问令牌（Token）',
        'GitHub personal access token',
        '',
        ''
      ),
    ],
  },
  x: {
    transport: 'http',
    url: 'https://api.x.com/mcp?read_only=true',
    sourceUrl: 'https://console.x.com/',
    setupHint: {
      zh: '使用已有 X 应用的只读令牌。没有令牌需先创建应用，调用可能产生费用。',
      en: 'Use an existing X app-only token. Otherwise you need to create an app. API charges may apply.',
    },
    bearerTokenEnv: 'X_APP_BEARER_TOKEN',
    requiredEnv: [
      field(
        'X_APP_BEARER_TOKEN',
        'X 应用令牌（Bearer Token）',
        'X app-only Bearer token',
        '只读公开数据，无法代表个人账号操作。',
        'Public data only. Cannot act as your user account.'
      ),
    ],
  },
  'chrome-devtools': stdio(
    'npx',
    ['-y', 'chrome-devtools-mcp@latest'],
    'https://github.com/ChromeDevTools/chrome-devtools-mcp',
    '需要 Node.js 和 Chrome。',
    'Requires Node.js and Chrome.'
  ),
  gmail: googleWorkspace('gmail'),
  'google-drive': googleWorkspace('drive'),
  'google-calendar': googleWorkspace('calendar'),
  'google-docs': googleWorkspace('docs'),
  'google-sheets': googleWorkspace('sheets'),
  slack: stdio(
    'npx',
    ['-y', 'slack-mcp-server@latest', '--transport', 'stdio'],
    'https://github.com/korotovsky/slack-mcp-server/blob/master/docs/03-configuration-and-usage.md',
    '需要 Node.js。在 Slack 应用的 OAuth & Permissions 中选择用户权限，经工作区批准后安装。',
    'Requires Node.js. Choose user scopes in OAuth & Permissions, then install with workspace approval.',
    [
      field(
        'SLACK_MCP_XOXP_TOKEN',
        'Slack 用户 OAuth 令牌',
        'Slack user OAuth token',
        '粘贴以 xoxp- 开头的 User OAuth Token。机器人令牌用于消息频道。',
        'Paste the xoxp- User OAuth Token. Bot tokens are for messaging channels.'
      ),
    ]
  ),
  outlook: stdio(
    'npx',
    ['-y', '@juststas/graph-mcp'],
    'https://github.com/JustStas/Graph-MCP',
    '需要 Node.js 22+。注册 Microsoft Entra 公共客户端，添加 http://localhost:3000/auth/callback，安装后调用 graph_auth_login 完成登录。',
    'Requires Node.js 22+. Register a Microsoft Entra public client with http://localhost:3000/auth/callback, then use graph_auth_login to sign in.',
    [
      field(
        'AZURE_CLIENT_ID',
        'Microsoft Entra 客户端 ID',
        'Microsoft Entra client ID',
        '填写应用注册的应用程序（客户端）ID。',
        'Enter the application (client) ID from your app registration.',
        false
      ),
    ]
  ),
  'icloud-mail': stdio(
    'uvx',
    ['icloud-mcp'],
    'https://github.com/eodozzy/icloud-mcp',
    '安装 uv，并在 Apple 账户中生成 App 专用密码。默认只读。',
    'Install uv and generate an app-specific password in your Apple account. Access is read-only by default.',
    [
      field(
        'ICLOUD_USERNAME',
        'Apple 账户邮箱',
        'Apple account email',
        '填写 iCloud 邮件登录邮箱。',
        'Enter the email you use to sign in to iCloud Mail.',
        false
      ),
      field(
        'ICLOUD_APP_PASSWORD',
        'App 专用密码',
        'App-specific password',
        '使用 Apple 账户生成的专用密码。',
        'Use the app-specific password generated in your Apple account.'
      ),
    ]
  ),
  feishu: stdio(
    'npx',
    ['-y', '@larksuiteoapi/lark-mcp', 'mcp', '--token-mode', 'tenant_access_token'],
    'https://github.com/larksuite/lark-openapi-mcp',
    '需要 Node.js。创建飞书自建应用并启用所需权限。',
    'Requires Node.js. Create a Feishu app and enable the permissions it needs.',
    [
      field(
        'APP_ID',
        '飞书应用 ID',
        'Feishu app ID',
        '在飞书开放平台的应用凭据中查看。',
        'Find it in the app credentials on Feishu Open Platform.',
        false
      ),
      field(
        'APP_SECRET',
        '飞书应用密钥',
        'Feishu app secret',
        '填写同一应用的 App Secret。',
        'Enter the App Secret for the same app.'
      ),
    ]
  ),
  telegram: stdio(
    'npx',
    ['-y', '@node2flow/telegram-bot-mcp'],
    'https://github.com/node2flow-th/telegram-bot-mcp-community',
    '需要 Node.js。在 Telegram 中通过 @BotFather 创建机器人。',
    'Requires Node.js. Create a bot with @BotFather in Telegram.',
    [
      field(
        'TELEGRAM_BOT_TOKEN',
        'Telegram 机器人令牌',
        'Telegram bot token',
        '使用 @BotFather 提供的 Bot API 令牌。',
        'Use the Bot API token issued by @BotFather.'
      ),
    ]
  ),
  obsidian: stdio(
    'npx',
    ['-y', 'obsidian-mcp-server'],
    'https://github.com/cyanheads/obsidian-mcp-server',
    '需要 Node.js。在 Obsidian 中启用 Local REST API 插件并保持应用打开。',
    'Requires Node.js. Enable the Local REST API plugin in Obsidian and keep the app open.',
    [
      field(
        'OBSIDIAN_API_KEY',
        'Obsidian API 密钥',
        'Obsidian API key',
        '在 Local REST API 插件设置中复制。',
        'Copy it from the Local REST API plugin settings.'
      ),
    ]
  ),
  postgresql: stdio(
    'uvx',
    ['postgres-mcp', '--access-mode=restricted'],
    'https://github.com/crystaldba/postgres-mcp',
    '安装 uv，使用有权读取目标数据库的账户。',
    'Install uv and use an account with read access to the target database.',
    [
      field(
        'DATABASE_URI',
        'PostgreSQL 连接地址',
        'PostgreSQL connection URI',
        '格式为 postgresql://用户:密码@主机:端口/数据库。',
        'Use postgresql://user:password@host:port/database.'
      ),
    ]
  ),
} satisfies Record<string, ConnectorTemplate>;

export interface ConnectorStorefrontItem {
  id: string;
  name: string;
  zhDescription: string;
  enDescription: string;
  shelf: 1 | 2 | 3 | 4 | 5;
  tier: ConnectorTier;
  source: ConnectorSource;
  brandColor: string;
  iconKey: string;
  mcpCatalogId?: string;
  managedBy?: 'rpe-workflow';
  template?: ConnectorTemplate;
  confirmSetup?: boolean;
}

export const CONNECTOR_STOREFRONT_SHELVES = {
  1: {
    zhTitle: '官方精选与自研',
    enTitle: 'Featured & First-Party',
    zhDesc: '核心工作流能力',
    enDesc: 'Core workflows',
  },
  2: {
    zhTitle: '热门高频',
    enTitle: 'Popular',
    zhDesc: '最常用的集成',
    enDesc: 'Most-used integrations',
  },
  3: {
    zhTitle: '办公、邮件与协作',
    enTitle: 'Productivity & Mail',
    zhDesc: '团队协作与文档',
    enDesc: 'Team collaboration & docs',
  },
  4: {
    zhTitle: '设计与头脑风暴',
    enTitle: 'Design & Ideation',
    zhDesc: '创意工作与原型',
    enDesc: 'Creative work & prototypes',
  },
  5: {
    zhTitle: '开发与云端',
    enTitle: 'Developer & Cloud',
    zhDesc: '代码托管、基础设施、支付',
    enDesc: 'Repos, infrastructure, payments',
  },
} as const;

export const CONNECTOR_STOREFRONT: readonly ConnectorStorefrontItem[] = [
  // Shelf 1: Official & First-Party
  {
    id: 'oria-core',
    name: 'Oria Core',
    zhDescription: '任务执行与协作工具',
    enDescription: 'Task execution and collaboration tools',
    shelf: 1,
    tier: 'bundled',
    source: 'app',
    brandColor: '#8B5CF6',
    iconKey: 'oria-core',
  },
  {
    id: 'ponytail',
    name: 'Ponytail',
    zhDescription: '本地任务与工作区执行',
    enDescription: 'Local task and workspace execution',
    shelf: 1,
    tier: 'bundled',
    source: 'app',
    brandColor: '#F59E0B',
    iconKey: 'ponytail',
  },
  {
    id: 'playwright-browser',
    name: 'Playwright Browser',
    zhDescription: '应用内置浏览器工具开关（桌面端使用，非 Core 主 Agent）',
    enDescription: 'In-app browser tool switch (desktop side; not called by the Core agent)',
    shelf: 1,
    tier: 'bundled',
    source: 'app',
    brandColor: '#16A34A',
    iconKey: 'playwright-browser',
  },
  {
    id: 'rpe-harness',
    name: 'RPE-Harness',
    zhDescription: '拟定可审阅的工作流，由你确认并运行。',
    enDescription: 'Draft reviewable workflows for you to approve and run.',
    shelf: 1,
    tier: 'bundled',
    source: 'app',
    brandColor: '#8B5CF6',
    iconKey: 'rpe-harness',
    managedBy: 'rpe-workflow',
  },
  {
    id: 'context7',
    name: 'Context7',
    zhDescription: '上下文感知与知识库',
    enDescription: 'Context-aware & knowledge base',
    shelf: 1,
    tier: 'mcp',
    source: 'oria-core-mcp',
    brandColor: '#EC4899',
    iconKey: 'context7',
    mcpCatalogId: 'context7-mcp',
  },

  // Shelf 2: Popular
  {
    id: 'github',
    name: 'GitHub',
    zhDescription: '查看授权仓库、议题和拉取请求，默认只读',
    enDescription: 'Access selected repositories, issues and pull requests. Read-only by default.',
    shelf: 2,
    tier: 'mcp',
    source: 'oria-core-mcp',
    brandColor: '#181717',
    iconKey: 'github',
    mcpCatalogId: 'github-mcp',
    template: TEMPLATES['github'],
  },
  {
    id: 'gmail',
    name: 'Gmail',
    zhDescription: '只读邮件、会话、标签与草稿',
    enDescription: 'Read messages, threads, labels and drafts',
    shelf: 2,
    tier: 'mcp',
    source: 'oria-core-mcp',
    brandColor: '#EA4335',
    iconKey: 'gmail',
    mcpCatalogId: 'gmail-mcp',
    template: TEMPLATES['gmail'],
  },
  {
    id: 'google-drive',
    name: 'Google Drive',
    zhDescription: '搜索文件，查看内容、权限和版本',
    enDescription: 'Search files and read content, permissions and revisions',
    shelf: 2,
    tier: 'mcp',
    source: 'oria-core-mcp',
    brandColor: '#4285F4',
    iconKey: 'google-drive',
    mcpCatalogId: 'google-drive-mcp',
    template: TEMPLATES['google-drive'],
  },
  {
    id: 'google-calendar',
    name: 'Google Calendar',
    zhDescription: '查看日历、日程和空闲时间',
    enDescription: 'Read calendars, events and availability',
    shelf: 2,
    tier: 'mcp',
    source: 'oria-core-mcp',
    brandColor: '#4285F4',
    iconKey: 'google-calendar',
    mcpCatalogId: 'google-calendar-mcp',
    template: TEMPLATES['google-calendar'],
  },
  {
    id: 'notion',
    name: 'Notion',
    zhDescription: '数据库、文档、协作空间',
    enDescription: 'Databases, docs, workspaces',
    shelf: 2,
    tier: 'mcp',
    source: 'oria-core-mcp',
    brandColor: '#000000',
    iconKey: 'notion',
    mcpCatalogId: 'notion-mcp',
  },
  {
    id: 'slack',
    name: 'Slack',
    zhDescription: '消息、频道、工作流、应用',
    enDescription: 'Messages, channels, workflows, apps',
    shelf: 2,
    tier: 'mcp',
    source: 'oria-core-mcp',
    brandColor: '#36C5F0',
    iconKey: 'slack',
    mcpCatalogId: 'slack-mcp',
    template: TEMPLATES['slack'],
  },
  {
    id: 'linear',
    name: 'Linear',
    zhDescription: '工单、项目、发布管理',
    enDescription: 'Issues, projects, releases',
    shelf: 2,
    tier: 'mcp',
    source: 'oria-core-mcp',
    brandColor: '#5E6AD2',
    iconKey: 'linear',
    mcpCatalogId: 'linear-mcp',
  },
  {
    id: 'chrome-devtools',
    name: 'Chrome DevTools',
    zhDescription: '网页调试、性能分析',
    enDescription: 'Web debugging, performance',
    shelf: 2,
    tier: 'mcp',
    source: 'oria-core-mcp',
    brandColor: '#4285F4',
    iconKey: 'chrome-devtools',
    mcpCatalogId: 'chrome-devtools-mcp',
    template: TEMPLATES['chrome-devtools'],
  },

  {
    id: 'x',
    name: 'X (Twitter)',
    zhDescription: '只读搜索帖子和公开资料，使用 X API 额度',
    enDescription: 'Search public posts and profiles using X API credits.',
    shelf: 2,
    tier: 'mcp',
    source: 'oria-core-mcp',
    brandColor: '#181717',
    iconKey: 'x',
    mcpCatalogId: 'x',
    template: TEMPLATES.x,
  },

  // Shelf 3: Productivity & Mail
  {
    id: 'google-docs',
    name: 'Google Docs',
    zhDescription: '读取文档内容与详情',
    enDescription: 'Read documents and details',
    shelf: 3,
    tier: 'mcp',
    source: 'oria-core-mcp',
    brandColor: '#4285F4',
    iconKey: 'google-docs',
    mcpCatalogId: 'google-docs-mcp',
    template: TEMPLATES['google-docs'],
  },
  {
    id: 'google-sheets',
    name: 'Google Sheets',
    zhDescription: '查看表格信息与单元格内容',
    enDescription: 'Read sheets and cell values',
    shelf: 3,
    tier: 'mcp',
    source: 'oria-core-mcp',
    brandColor: '#34A853',
    iconKey: 'google-sheets',
    mcpCatalogId: 'google-sheets-mcp',
    template: TEMPLATES['google-sheets'],
  },
  {
    id: 'outlook',
    name: 'Outlook',
    zhDescription: '邮件、日历、联系人、任务',
    enDescription: 'Mail, calendar, contacts, tasks',
    shelf: 3,
    tier: 'mcp',
    source: 'oria-core-mcp',
    brandColor: '#0078D4',
    iconKey: 'outlook',
    mcpCatalogId: 'outlook-mcp',
    template: TEMPLATES['outlook'],
  },
  {
    id: 'icloud-mail',
    name: 'iCloud Mail',
    zhDescription: '苹果邮件、同步、隐私保护',
    enDescription: 'Apple Mail, sync, privacy',
    shelf: 3,
    tier: 'mcp',
    source: 'oria-core-mcp',
    brandColor: '#555555',
    iconKey: 'icloud-mail',
    mcpCatalogId: 'icloud-mail-mcp',
    template: TEMPLATES['icloud-mail'],
  },
  {
    id: 'feishu',
    name: '飞书 / Feishu',
    zhDescription: '中文协作平台、文档、应用',
    enDescription: 'Chinese collab platform, docs, apps',
    shelf: 3,
    tier: 'mcp',
    source: 'oria-core-mcp',
    brandColor: '#165DFF',
    iconKey: 'feishu',
    mcpCatalogId: 'feishu-mcp',
    template: TEMPLATES['feishu'],
  },
  {
    id: 'telegram',
    name: 'Telegram',
    zhDescription: '即时通讯、机器人、频道',
    enDescription: 'Messaging, bots, channels',
    shelf: 3,
    tier: 'mcp',
    source: 'oria-core-mcp',
    brandColor: '#0088CC',
    iconKey: 'telegram',
    mcpCatalogId: 'telegram-mcp',
    template: TEMPLATES['telegram'],
  },
  {
    id: 'obsidian',
    name: 'Obsidian',
    zhDescription: '知识库、笔记、关系图谱',
    enDescription: 'Knowledge base, notes, graph',
    shelf: 3,
    tier: 'mcp',
    source: 'oria-core-mcp',
    brandColor: '#7C3AED',
    iconKey: 'obsidian',
    mcpCatalogId: 'obsidian-mcp',
    template: TEMPLATES['obsidian'],
  },

  // Shelf 4: Design & Ideation
  {
    id: 'blender',
    mcpCatalogId: 'blender-mcp',
    name: 'Blender',
    zhDescription: '通过 Blender Lab 插件连接本机场景，需 Blender 5.1 或更新版本。',
    enDescription: 'Connect a local scene using the Blender Lab add-on for Blender 5.1 or later.',
    shelf: 4,
    tier: 'mcp',
    source: 'oria-core-mcp',
    brandColor: '#EA7600',
    iconKey: 'blender',
    confirmSetup: true,
    template: stdio(
      'uv',
      [
        'tool',
        'run',
        '--from',
        'git+https://projects.blender.org/lab/blender_mcp.git@2cea8d566dde07fbac28a61d698909d69724e853#subdirectory=mcp',
        'blender-mcp',
        '--transport',
        'stdio',
      ],
      'https://www.blender.org/lab/mcp-server/',
      '先安装 Git、uv 和 Blender Lab MCP 插件。在 Blender 中启用插件并启动本机服务（127.0.0.1 端口 9876）。首次启动会下载固定版本的服务器及依赖。插件允许以你的权限运行任意 Python，本机端口无密码。仅在信任当前环境时开启，用完请关闭。工具发现成功后仍需检查场景连接。',
      'Install Git, uv and the Blender Lab MCP add-on. Enable its local server on 127.0.0.1 port 9876. First launch downloads a pinned server and dependencies. It can execute arbitrary Python with your privileges. The local port has no password. Only use in trusted sessions and stop it afterwards. Tool discovery does not verify scene access.'
    ),
  },
  {
    id: 'adobe-express',
    mcpCatalogId: 'adobe-express-mcp',
    name: 'Adobe Express',
    zhDescription: '查询 Express 加载项开发文档及 SDK 示例，不控制 Photoshop。',
    enDescription: 'Look up Express add-on SDK examples and documentation. No Photoshop control.',
    shelf: 4,
    tier: 'mcp',
    source: 'oria-core-mcp',
    brandColor: '#ED2224',
    iconKey: 'adobe-express',
    confirmSetup: true,
    template: stdio(
      'npx',
      ['-y', '@adobe/express-developer-mcp@1.0.0'],
      'https://developer.adobe.com/express/add-ons/docs/guides/getting-started/local-development/mcp-server',
      '需 Node.js 和 npm。首次启动会下载并运行 Adobe Express 开发工具。',
      'Requires Node.js and npm. First launch downloads and runs the Adobe Express developer server.'
    ),
  },
  {
    id: 'figma',
    name: 'Figma',
    zhDescription: '界面设计、原型、协作编辑',
    enDescription: 'Design, prototypes, collaboration',
    shelf: 4,
    tier: 'mcp',
    source: 'oria-core-mcp',
    brandColor: '#F24E1E',
    iconKey: 'figma',
    mcpCatalogId: 'figma-mcp',
  },
  {
    id: 'canva',
    name: 'Canva',
    zhDescription: '图形设计、模板、品牌资产',
    enDescription: 'Graphics, templates, assets',
    shelf: 4,
    tier: 'mcp',
    source: 'oria-core-mcp',
    brandColor: '#00D4FF',
    iconKey: 'canva',
    mcpCatalogId: 'canva-mcp',
  },

  // Shelf 5: Developer & Cloud
  {
    id: 'supabase',
    name: 'Supabase',
    zhDescription: '数据库、认证、实时 API',
    enDescription: 'Database, auth, real-time API',
    shelf: 5,
    tier: 'mcp',
    source: 'oria-core-mcp',
    brandColor: '#3ECF8E',
    iconKey: 'supabase',
    mcpCatalogId: 'supabase-mcp',
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare',
    zhDescription: '边缘计算、DNS、安全',
    enDescription: 'Edge compute, DNS, security',
    shelf: 5,
    tier: 'mcp',
    source: 'oria-core-mcp',
    brandColor: '#F38020',
    iconKey: 'cloudflare',
    mcpCatalogId: 'cloudflare-mcp',
  },
  {
    id: 'vercel',
    name: 'Vercel',
    zhDescription: '前端部署、CI/CD、分析',
    enDescription: 'Frontend deployment, CI/CD, analytics',
    shelf: 5,
    tier: 'mcp',
    source: 'oria-core-mcp',
    brandColor: '#000000',
    iconKey: 'vercel',
    mcpCatalogId: 'vercel-mcp',
  },
  {
    id: 'postgresql',
    name: 'PostgreSQL',
    zhDescription: '关系数据库、查询、管理',
    enDescription: 'Relational DB, queries, admin',
    shelf: 5,
    tier: 'mcp',
    source: 'oria-core-mcp',
    brandColor: '#336791',
    iconKey: 'postgresql',
    mcpCatalogId: 'postgresql-mcp',
    template: TEMPLATES['postgresql'],
  },
  {
    id: 'stripe',
    name: 'Stripe',
    zhDescription: '支付处理、订阅、报表',
    enDescription: 'Payments, subscriptions, reports',
    shelf: 5,
    tier: 'mcp',
    source: 'oria-core-mcp',
    brandColor: '#635BFF',
    iconKey: 'stripe',
    mcpCatalogId: 'stripe-mcp',
  },
  {
    id: 'sentry',
    name: 'Sentry',
    zhDescription: '错误追踪、性能监测、告警',
    enDescription: 'Error tracking, perf monitoring, alerts',
    shelf: 5,
    tier: 'mcp',
    source: 'oria-core-mcp',
    brandColor: '#362D59',
    iconKey: 'sentry',
    mcpCatalogId: 'sentry-mcp',
  },
];

export function getConnectorsByShelf(shelf: 1 | 2 | 3 | 4 | 5): readonly ConnectorStorefrontItem[] {
  return CONNECTOR_STOREFRONT.filter((item) => item.shelf === shelf);
}

export function searchConnectors(
  query: string,
  includeShelf?: 1 | 2 | 3 | 4 | 5
): readonly ConnectorStorefrontItem[] {
  const q = query.toLowerCase();
  return CONNECTOR_STOREFRONT.filter((item) => {
    if (includeShelf !== undefined && item.shelf !== includeShelf) return false;
    return (
      item.name.toLowerCase().includes(q) ||
      item.zhDescription.toLowerCase().includes(q) ||
      item.enDescription.toLowerCase().includes(q) ||
      item.id.toLowerCase().includes(q)
    );
  });
}
