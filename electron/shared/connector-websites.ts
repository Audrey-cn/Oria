// Only fixed, public entry points. Never derive a URL from a manifest, server name or chat.
const websites: ReadonlyMap<string, `https://${string}`> = new Map([
  ['airtable', 'https://airtable.com/'],
  ['alltrails', 'https://www.alltrails.com/'],
  ['amplitude', 'https://app.amplitude.com/'],
  ['asana', 'https://app.asana.com/'],
  ['atlassian', 'https://home.atlassian.com/'],
  ['attio', 'https://app.attio.com/'],
  ['betterstack', 'https://betterstack.com/users/sign-in'],
  ['bilibili', 'https://www.bilibili.com/'],
  ['buildkite', 'https://buildkite.com/login'],
  ['calendly', 'https://calendly.com/login'],
  ['canva', 'https://www.canva.com/'],
  ['circleci', 'https://app.circleci.com/'],
  ['clickup', 'https://app.clickup.com/'],
  ['close', 'https://app.close.com/'],
  ['comfy-cloud', 'https://cloud.comfy.org/'],
  ['craft', 'https://docs.craft.do/'],
  ['dingtalk', 'https://im.dingtalk.com/'],
  ['discord', 'https://discord.com/app'],
  ['dropbox', 'https://www.dropbox.com/home'],
  ['feishu', 'https://www.feishu.cn/drive/home/'],
  ['figma', 'https://www.figma.com/files'],
  ['fireflies', 'https://app.fireflies.ai/'],
  ['gamma', 'https://gamma.app/'],
  ['github', 'https://github.com/'],
  ['gitlab', 'https://gitlab.com/'],
  ['gmail', 'https://mail.google.com/'],
  ['google-calendar', 'https://calendar.google.com/'],
  ['google-docs', 'https://docs.google.com/document/'],
  ['google-drive', 'https://drive.google.com/'],
  ['google-sheets', 'https://docs.google.com/spreadsheets/'],
  ['hugging_face', 'https://huggingface.co/'],
  ['icloud-mail', 'https://www.icloud.com/mail/'],
  ['intercom', 'https://app.intercom.com/'],
  ['klaviyo', 'https://www.klaviyo.com/login'],
  ['linear', 'https://linear.app/login'],
  ['microsoft-365', 'https://m365.cloud.microsoft/'],
  ['miro', 'https://miro.com/app/dashboard/'],
  ['mixpanel', 'https://mixpanel.com/login/'],
  ['monday', 'https://auth.monday.com/'],
  ['netlify', 'https://app.netlify.com/'],
  ['notion', 'https://app.notion.com/'],
  ['onedrive', 'https://onedrive.live.com/'],
  ['outlook', 'https://outlook.office.com/mail/'],
  ['railway', 'https://railway.com/dashboard'],
  ['reddit', 'https://www.reddit.com/'],
  ['sentry', 'https://sentry.io/auth/login/'],
  ['slack', 'https://slack.com/signin'],
  ['strava', 'https://www.strava.com/dashboard'],
  ['telegram', 'https://web.telegram.org/'],
  ['todoist', 'https://app.todoist.com/'],
  ['vercel', 'https://vercel.com/login'],
  ['webflow', 'https://webflow.com/dashboard'],
  ['wecom', 'https://doc.weixin.qq.com/'],
  ['weibo', 'https://weibo.com/'],
  ['wolfram', 'https://www.wolframalpha.com/'],
  ['wordpress-com', 'https://wordpress.com/sites'],
  ['x', 'https://x.com/'],
  ['xiaohongshu', 'https://www.xiaohongshu.com/explore'],
  ['youtube', 'https://www.youtube.com/'],
]);

export function connectorWebsite(id: string): string | undefined {
  return websites.get(id);
}

// Account pages can redirect to a tenant or another host. This only restricts
// unattended preview reads. Launching is always an exact connectorWebsite lookup.
const accountHosts = new Set([
  ...Array.from(websites.values(), (home) => new URL(home).hostname.replace(/^www\./, '')),
  'notion.so',
  'notion.com',
  'feishu.cn',
  'larksuite.com',
  'atlassian.net',
  'monday.com',
  'sharepoint.com',
  'outlook.live.com',
  'outlook.cloud.microsoft',
  'accounts.google.com',
  'login.live.com',
  'login.microsoftonline.com',
  'outlook.office365.com',
  'office.com',
]);

export function isConnectorWebsite(url: string): boolean {
  try {
    let host = new URL(url).hostname.toLowerCase().replace(/\.$/, '');
    while (host.includes('.')) {
      if (accountHosts.has(host)) return true;
      host = host.slice(host.indexOf('.') + 1);
    }
  } catch {
    // Non-URL preview types have their own read policy.
  }
  return false;
}
