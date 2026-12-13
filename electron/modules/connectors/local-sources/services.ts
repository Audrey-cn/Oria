// Fixed HTTPS endpoints from optional-mcps/*/manifest.yaml and known Oria services.
// Keep query strings exact. Never identify a service by a hostname substring.
const endpoints = new Map([
  ['https://api.x.com/mcp?read_only=true', 'x'],
  ['https://api.x.com/mcp', 'x'],
  ['https://api.githubcopilot.com/mcp/readonly', 'github'],
  ['https://api.githubcopilot.com/mcp', 'github'],
  // https://developers.google.com/workspace/guides/configure-mcp-servers/
  ['https://gmailmcp.googleapis.com/mcp/v1', 'gmail'],
  ['https://drivemcp.googleapis.com/mcp/v1', 'google-drive'],
  ['https://calendarmcp.googleapis.com/mcp/v1', 'google-calendar'],
  ['https://docsmcp.googleapis.com/mcp/v1', 'google-docs'],
  ['https://sheetsmcp.googleapis.com/mcp/v1', 'google-sheets'],
  ['https://mcp.airtable.com/mcp', 'airtable'],
  ['https://mcp.algolia.com/mcp', 'algolia'],
  ['https://www.alltrails.com/mcp', 'alltrails'],
  ['https://mcp.amplitude.com/mcp', 'amplitude'],
  ['https://mcp.asana.com/v2/mcp', 'asana'],
  ['https://mcp.atlassian.com/v1/mcp/authv2', 'atlassian'],
  ['https://mcp.attio.com/mcp', 'attio'],
  ['https://knowledge-mcp.global.api.aws', 'aws-knowledge'],
  ['https://mcp.betterstack.com', 'betterstack'],
  ['https://mcp.buildkite.com/mcp', 'buildkite'],
  ['https://mcp.calendly.com', 'calendly'],
  ['https://mcp.canva.com/mcp', 'canva'],
  ['https://mcp.circleci.com/v1/mcp', 'circleci'],
  ['https://mcp.clickup.com/mcp', 'clickup'],
  ['https://mcp.close.com/mcp', 'close'],
  ['https://mcp.cloudflare.com/mcp?codemode=false', 'cloudflare'],
  ['https://asset-management.mcp.cloudinary.com/mcp', 'cloudinary'],
  ['https://cloud.comfy.org/mcp', 'comfy-cloud'],
  ['https://mcp.context7.com/mcp', 'context7'],
  ['https://mcp.craft.do/my/mcp', 'craft'],
  ['https://mcp.datadoghq.com/api/unstable/mcp-server/mcp', 'datadog'],
  ['https://mcp.deepwiki.com/mcp', 'deepwiki'],
  ['https://mcp.dropbox.com/mcp', 'dropbox'],
  ['https://mcp.figma.com/mcp', 'figma'],
  ['https://api.fireflies.ai/mcp', 'fireflies'],
  ['https://mcp.gamma.app/mcp', 'gamma'],
  ['https://gitlab.com/api/v4/mcp', 'gitlab'],
  ['https://mcp.globalping.dev/mcp', 'globalping'],
  ['https://mcp.grafana.com/mcp', 'grafana'],
  ['https://huggingface.co/mcp', 'hugging_face'],
  ['https://mcp.indeed.com/claude/mcp', 'indeed'],
  ['https://mcp.intercom.com/mcp', 'intercom'],
  ['https://mcp.kiwi.com', 'kiwi'],
  [
    'https://mcp.klaviyo.com/mcp?core-tools-only=true&disable-tools-with-user-generated-content=true',
    'klaviyo',
  ],
  ['https://mcp.linear.app/mcp', 'linear'],
  ['https://learn.microsoft.com/api/mcp', 'microsoft-learn'],
  ['https://mcp.miro.com', 'miro'],
  ['https://mcp.mixpanel.com/mcp', 'mixpanel'],
  ['https://mcp.monday.com/mcp', 'monday'],
  ['https://api.motherduck.com/mcp', 'motherduck'],
  ['https://mcp.neon.tech/mcp', 'neon'],
  ['https://netlify-mcp.netlify.app/mcp', 'netlify'],
  ['https://mcp.notion.com/mcp', 'notion'],
  ['https://mcp.paypal.com/sse', 'paypal'],
  ['https://api.dashboard.plaid.com/mcp', 'plaid'],
  ['https://mcp.postman.com/minimal', 'postman'],
  ['https://mcp.prisma.io/mcp', 'prisma-postgres'],
  ['https://mcp.railway.com', 'railway'],
  ['https://rentahuman.ai/api/mcp', 'rentahuman'],
  ['https://agent.robinhood.com/mcp/trading', 'robinhood'],
  ['https://mcp.semgrep.ai/mcp', 'semgrep'],
  ['https://mcp.sentry.dev/mcp', 'sentry'],
  ['https://mcp.squareup.com/sse', 'square'],
  ['https://mcp.strava.com/mcp', 'strava'],
  ['https://mcp.stripe.com', 'stripe'],
  ['https://mcp.supabase.com/mcp', 'supabase'],
  ['https://ai.todoist.net/mcp', 'todoist'],
  ['https://mcp.trivago.com/mcp', 'trivago'],
  ['https://mcp.twelvedata.com/mcp', 'twelve-data'],
  ['https://mcp.twilio.com/docs', 'twilio-docs'],
  ['https://mcp.vercel.com', 'vercel'],
  ['https://mcp.webflow.com/mcp', 'webflow'],
  ['https://agenttools.wolfram.com/mcp', 'wolfram'],
  ['https://public-api.wordpress.com/wpcom/v2/mcp/v1', 'wordpress-com'],
]);

const npmPackages = new Map([
  ['@adobe/express-developer-mcp', 'adobe-express'],
  ['@modelcontextprotocol/server-github', 'github'],
  ['@modelcontextprotocol/server-gdrive', 'google-drive'],
  ['@modelcontextprotocol/server-slack', 'slack'],
  ['@modelcontextprotocol/server-postgres', 'postgresql'],
  ['@upstash/context7-mcp', 'context7'],
  ['@notionhq/notion-mcp-server', 'notion'],
  ['@supabase/mcp-server-supabase', 'supabase'],
  ['@juststas/graph-mcp', 'outlook'],
  ['@larksuiteoapi/lark-mcp', 'feishu'],
  ['@node2flow/telegram-bot-mcp', 'telegram'],
  ['chrome-devtools-mcp', 'chrome-devtools'],
  ['obsidian-mcp-server', 'obsidian'],
  ['slack-mcp-server', 'slack'],
]);

const workspaceTools = new Map([
  ['gmail', 'gmail'],
  ['drive', 'google-drive'],
  ['calendar', 'google-calendar'],
  ['docs', 'google-docs'],
  ['sheets', 'google-sheets'],
]);

const services = new Map<string, string>([
  ['twitter', 'x'],
  ['jira', 'atlassian'],
  ['xhs', 'xiaohongshu'],
  ['gdrive', 'google-drive'],
  ['gcal', 'google-calendar'],
  ['postgres', 'postgresql'],
  ['lark', 'feishu'],
]);
for (const service of [
  ...endpoints.values(),
  ...npmPackages.values(),
  ...workspaceTools.values(),
  'icloud-mail',
  'blender',
  'rss',
  'youtube',
  'bilibili',
  'weibo',
  'reddit',
  'xiaohongshu',
  'siyuan',
  'zotero',
  'webdav',
  'discord',
  'microsoft-365',
  'onedrive',
  'apple-notes',
  'dingtalk',
  'wecom',
]) {
  services.set(service.replaceAll('_', '-'), service);
  services.set(service.replace(/[-_]/g, ''), service);
}

export function serviceName(key: string) {
  if (key.length > 80) return undefined;
  const name = key
    .toLowerCase()
    .replace(/[ _]/g, '-')
    .replace(/^mcp-/, '')
    .replace(/-mcp(-server)?$/, '');
  return services.get(name);
}

function endpoint(url: unknown) {
  return typeof url === 'string' && url.length < 256
    ? endpoints.get(url.includes('?') ? url : url.replace(/\/$/, ''))
    : undefined;
}

// Strings are matched as data only. No command resolution, expansion, or execution.
export function serverService(name: string, server: Record<string, unknown>) {
  const url = server.url ?? server.serverUrl ?? server.httpUrl;
  if (url !== undefined) return endpoint(url);
  if (typeof server.command !== 'string' || server.command.length > 4096 || !server.command.trim())
    return undefined;
  const args = server.args ?? [];
  if (!Array.isArray(args) || args.length > 128 || !args.every((arg) => typeof arg === 'string'))
    return undefined;
  const command = server.command
    .split(/[\\/]/)
    .pop()
    ?.replace(/\.(cmd|exe)$/i, '');
  if (command === 'npx') {
    const index = ['-y', '--yes'].includes(args[0]) ? 1 : 0;
    const pkg = args[index]?.replace(/@(latest|\d+(?:\.\d+){0,2})$/, '');
    if (pkg === 'mcp-remote') return endpoint(args[index + 1]);
    const service = npmPackages.get(pkg);
    if (service) return service;
  } else if (command === 'uvx') {
    if (args[0] === 'icloud-mcp') return 'icloud-mail';
    if (args[0] === 'postgres-mcp') return 'postgresql';
    if (args[0] === 'workspace-mcp' && args.includes('--tools')) {
      return workspaceTools.get(args[args.indexOf('--tools') + 1]);
    }
  }
  return serviceName(name);
}
