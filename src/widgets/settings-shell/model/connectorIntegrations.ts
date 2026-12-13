export const connectorGroups = {
  all: ['全部', 'All'],
  social: ['社交与订阅', 'Social & feeds'],
  knowledge: ['知识与笔记', 'Notes & research'],
  office: ['办公', 'Productivity'],
  messages: ['通讯', 'Messaging'],
  storage: ['文件与存储', 'Files'],
  dev: ['开发', 'Development'],
  creative: ['设计与创作', 'Design'],
} as const;
export type ConnectorGroup = keyof typeof connectorGroups;
interface Details {
  name: string;
  enName?: string;
  zh: string;
  en: string;
  group: ConnectorGroup;
  source?: string;
  aliases: string;
  packaged?: boolean;
  manualToken?: boolean;
}

// Only decorate matching catalog manifests. A similarly named custom server
// has its own provenance, permissions and setup.
export const integrations = new Map<string, Details>([
  [
    'rss',
    {
      name: 'RSS / Atom',
      zh: '订阅公开 HTTPS 源，按需读取最新文章。',
      en: 'Read recent articles from a public HTTPS RSS or Atom feed.',
      group: 'social',
      aliases: 'feed 订阅 源',
      source: 'https://www.rssboard.org/rss-specification',
      packaged: true,
      manualToken: false,
    },
  ],
  [
    'youtube',
    {
      name: 'YouTube',
      zh: '检索公开视频和详情。需启用 YouTube Data API v3，占用平台配额。',
      en: 'Search public videos and details using your YouTube Data API v3 quota.',
      group: 'social',
      aliases: '视频 油管',
      source: 'https://developers.google.com/youtube/v3',
      packaged: true,
      manualToken: false,
    },
  ],
  [
    'bilibili',
    {
      name: '哔哩哔哩',
      enName: 'Bilibili',
      zh: '读取公开视频链接的标题和简介。部分页面可能不提供摘要。',
      en: 'Read public video metadata when provided on the linked page.',
      group: 'social',
      aliases: 'B站 哔哩哔哩 BV',
      source: 'https://www.bilibili.com',
      packaged: true,
      manualToken: false,
    },
  ],
  [
    'weibo',
    {
      name: '微博',
      enName: 'Weibo',
      zh: '用微博开放平台令牌读取授权用户的首页时间线。',
      en: 'Read the authorized home timeline via the Weibo API.',
      group: 'social',
      aliases: '新浪微博',
      source: 'https://open.weibo.com/wiki/2/statuses/home_timeline',
      packaged: true,
      manualToken: true,
    },
  ],
  [
    'reddit',
    {
      name: 'Reddit',
      zh: '用获准应用的只读令牌浏览社区帖子。',
      en: 'Browse subreddit posts using an approved app with read permission.',
      group: 'social',
      aliases: '社区',
      source: 'https://www.reddit.com/dev/api/',
      packaged: true,
      manualToken: true,
    },
  ],
  [
    'xiaohongshu',
    {
      name: '小红书',
      enName: 'Xiaohongshu',
      zh: '整理你分享的链接、文案和话题，在本地生成草稿。由你在平台发布。',
      en: 'Organize shared links, text and hashtags locally. Review drafts and publish yourself.',
      group: 'social',
      aliases: '红薯 xhs rednote 小红书',
      source: 'https://www.xiaohongshu.com',
      packaged: true,
      manualToken: false,
    },
  ],
  [
    'siyuan',
    {
      name: '思源笔记',
      enName: 'SiYuan',
      zh: '搜索本机笔记本和内容块。需打开思源并配置内核 API 令牌。',
      en: 'Search notebooks and blocks on the local SiYuan kernel at port 6806.',
      group: 'knowledge',
      aliases: '思源笔记',
      source: 'https://github.com/siyuan-note/siyuan/blob/master/API.md',
      packaged: true,
      manualToken: false,
    },
  ],
  [
    'zotero',
    {
      name: 'Zotero',
      zh: '检索个人文献元数据。请在 Zotero 高级设置允许其他本机应用通信。',
      en: 'Search library metadata. Enable local application access in Zotero advanced settings.',
      group: 'knowledge',
      aliases: '文献 引用',
      source: 'https://www.zotero.org/support/dev/web_api/v3/local_api',
      packaged: true,
      manualToken: false,
    },
  ],
  [
    'webdav',
    {
      name: 'WebDAV / NAS',
      zh: '列出指定 HTTPS 目录下的文件。使用专用密码和受信任的证书。',
      en: 'List folder entries under a fixed HTTPS root using an app password and trusted TLS.',
      group: 'storage',
      aliases: 'NAS 群晖 坚果云 网盘',
      source: 'https://www.rfc-editor.org/rfc/rfc4918',
      packaged: true,
      manualToken: false,
    },
  ],
  [
    'discord',
    {
      name: 'Discord',
      zh: '只读频道历史。请授予机器人相应的频道权限，正文可能受消息内容权限限制。',
      en: 'Read channel history with a bot. Channel permissions and the message content intent apply.',
      group: 'messages',
      aliases: '频道',
      source: 'https://discord.com/developers/docs/resources/message',
      packaged: true,
      manualToken: false,
    },
  ],
  [
    'microsoft-365',
    {
      name: 'Microsoft 365',
      zh: '读取收件箱和日程摘要。需 Graph 委托权限 Mail.ReadBasic 和 Calendars.ReadBasic。',
      en: 'Read inbox and event summaries with Graph delegated Mail.ReadBasic and Calendars.ReadBasic.',
      group: 'office',
      aliases: 'Outlook Microsoft 365 Office 邮箱 日历',
      source: 'https://learn.microsoft.com/graph/api/user-list-messages',
      packaged: true,
      manualToken: true,
    },
  ],
  [
    'onedrive',
    {
      name: 'OneDrive',
      zh: '列出云盘根目录。需要 Microsoft Graph 的 Files.Read 委托权限。',
      en: 'List drive root entries with Microsoft Graph Files.Read delegated permission.',
      group: 'storage',
      aliases: '微软 网盘',
      source: 'https://learn.microsoft.com/graph/api/driveitem-list-children',
      packaged: true,
      manualToken: true,
    },
  ],
  [
    'apple-notes',
    {
      name: 'Apple Notes',
      zh: '按标题检索本机备忘录。仅限 macOS，首次使用需允许自动化访问。',
      en: 'Find notes by title on macOS. Allow Automation access when first used.',
      group: 'knowledge',
      aliases: '苹果 备忘录',
      source: 'https://support.apple.com/guide/mac-help/mchl108e1718/mac',
      packaged: true,
      manualToken: false,
    },
  ],
  [
    'dingtalk',
    {
      name: '钉钉',
      enName: 'DingTalk',
      zh: '读取个人主日历一周日程。需有个人资料和日历权限的用户令牌。',
      en: 'Read a week of primary calendar events with a user token for profile and calendar access.',
      group: 'office',
      aliases: '钉钉 日程',
      source: 'https://open.dingtalk.com/',
      packaged: true,
      manualToken: true,
    },
  ],
  [
    'wecom',
    {
      name: '企业微信',
      enName: 'WeCom',
      zh: '按文档 ID 查询文档基本信息。需有文档权限的企业应用令牌。',
      en: 'Look up document metadata by ID using a corporate app with document permission.',
      group: 'office',
      aliases: '企业微信 企微 微信 WeChat Work',
      source: 'https://developer.work.weixin.qq.com/',
      packaged: true,
      manualToken: true,
    },
  ],
  [
    'x',
    {
      name: 'X (Twitter)',
      zh: '搜索帖子和读取公开资料。使用 X API 额度，与模型的 X Search 独立。',
      en: 'Search posts and profiles using X API billing, separately from X Search.',
      group: 'social',
      aliases: '推特 twitter 推文',
      source: 'https://docs.x.com/tools/mcp',
    },
  ],
  [
    'atlassian',
    {
      name: 'Jira / Confluence',
      zh: '通过 Atlassian 连接工单与团队知识页。',
      en: 'Work with issues and wiki pages via Atlassian.',
      group: 'dev',
      aliases: '工单',
    },
  ],
  [
    'gitlab',
    {
      name: 'GitLab',
      zh: '连接代码仓库、议题和合并请求。',
      en: 'Connect repositories, issues and merge requests.',
      group: 'dev',
      aliases: '代码',
    },
  ],
  [
    'dropbox',
    {
      name: 'Dropbox',
      zh: '检索云端文件和文件夹。',
      en: 'Search cloud files and folders.',
      group: 'storage',
      aliases: '网盘',
    },
  ],
]);

const curated: Partial<Record<ConnectorGroup, string[]>> = {
  knowledge: ['obsidian', 'notion', 'context7', 'craft'],
  office: [
    'gmail',
    'google-calendar',
    'google-docs',
    'google-sheets',
    'outlook',
    'icloud-mail',
    'feishu',
    'asana',
    'clickup',
    'monday',
    'todoist',
    'airtable',
  ],
  messages: ['slack', 'telegram'],
  storage: ['google-drive'],
  dev: [
    'github',
    'linear',
    'sentry',
    'vercel',
    'cloudflare',
    'supabase',
    'postgresql',
    'chrome-devtools',
    'stripe',
    'netlify',
    'railway',
    'neon',
  ],
  creative: [
    'figma',
    'canva',
    'blender',
    'adobe-express',
    'unreal-engine',
    'comfy-cloud',
    'miro',
    'webflow',
    'gamma',
  ],
};
export function inGroup(id: string, group: ConnectorGroup) {
  return group === 'all' || integrations.get(id)?.group === group || curated[group]?.includes(id);
}

export const googleClient = [
  'GOOGLE_WORKSPACE_MCP_CLIENT_ID',
  'GOOGLE_WORKSPACE_MCP_CLIENT_SECRET',
];
export const publicFields = new Set([
  'REDDIT_USERNAME',
  'WEBDAV_URL',
  'WEBDAV_USERNAME',
  'X_MCP_CLIENT_ID',
  'GITHUB_MCP_CLIENT_ID',
  googleClient[0],
]);
export const fieldNames = new Map<string, string>([
  ['WEBDAV_URL', 'HTTPS 根目录地址'],
  ['WEBDAV_USERNAME', '用户名'],
  ['WEBDAV_PASSWORD', '应用专用密码'],
  ['REDDIT_USERNAME', '应用所有者的用户名'],
  ['REDDIT_ACCESS_TOKEN', 'Reddit 访问令牌'],
  ['WEIBO_ACCESS_TOKEN', '微博访问令牌'],
  ['M365_GRAPH_ACCESS_TOKEN', 'Microsoft Graph 邮件与日历访问令牌'],
  ['ONEDRIVE_GRAPH_ACCESS_TOKEN', 'Microsoft Graph 文件访问令牌'],
  ['DINGTALK_USER_ACCESS_TOKEN', '钉钉用户访问令牌'],
  ['WECOM_ACCESS_TOKEN', '企业微信应用访问令牌'],
  ['DISCORD_BOT_TOKEN', 'Discord 机器人令牌'],
  ['SIYUAN_TOKEN', '思源内核 API 令牌'],
  ['YOUTUBE_API_KEY', 'YouTube API 密钥'],
  ['X_MCP_CLIENT_ID', 'X 原生应用客户端 ID'],
  ['GITHUB_MCP_CLIENT_ID', 'GitHub OAuth 客户端 ID'],
  ['GITHUB_MCP_CLIENT_SECRET', 'GitHub OAuth 客户端密钥'],
  [googleClient[0], 'Google Workspace 客户端 ID'],
  [googleClient[1], 'Google Workspace 客户端密钥'],
]);
export function oauthGuide(keys: string[]) {
  if (googleClient.every((key) => keys.includes(key)))
    return {
      google: true,
      source: 'https://developers.google.com/workspace/guides/configure-mcp-servers',
      zh: '在 Google Cloud 启用对应 API，创建 Web 应用 OAuth 客户端并允许 AI 代理使用。五项 Workspace 服务共用当前伙伴的应用凭据，各自授权只读范围。',
      en: 'Enable the API and allow AI agents for a Google Web application OAuth client. Five Workspace services share the client within this profile, each with separate read-only consent.',
    };
  if (keys.includes('X_MCP_CLIENT_ID'))
    return {
      source: 'https://docs.x.com/tools/mcp',
      zh: '使用单独的 X OAuth 2.0 原生应用，切换到生产环境并开通按量计费。复用其他客户端的应用可能撤销原授权。',
      en: 'Use a dedicated X OAuth 2.0 Native App in Production with pay-per-use enabled. Sharing an app may revoke earlier grants.',
    };
  if (keys.includes('GITHUB_MCP_CLIENT_ID'))
    return {
      source: 'https://github.com/github/github-mcp-server/blob/main/docs/host-integration.md',
      zh: '使用专用 GitHub OAuth App，只读访问公开仓库和个人资料。访问私有仓库可选个人令牌。',
      en: 'Use a dedicated GitHub OAuth App for read-only public repositories and your profile. For private repositories, choose a personal token.',
    };
}
