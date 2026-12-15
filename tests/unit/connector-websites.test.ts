// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { connectorWebsite, isConnectorWebsite } from '@electron/shared/connector-websites';

// Snapshot of the blank catalog plus the nine storefront-only MCP entries.
const supported = `
  airtable alltrails amplitude asana atlassian attio betterstack bilibili buildkite calendly
  canva circleci clickup close comfy-cloud craft dingtalk discord dropbox feishu figma
  fireflies gamma github gitlab gmail google-calendar google-docs google-drive google-sheets
  hugging_face icloud-mail intercom klaviyo linear microsoft-365 miro mixpanel monday netlify
  notion onedrive outlook railway reddit sentry slack strava telegram todoist vercel webflow
  wecom weibo wolfram wordpress-com x xiaohongshu youtube
`
  .trim()
  .split(/\s+/);

const excluded = `
  adobe-express algolia apple-notes aws-knowledge blender chrome-devtools cloudflare cloudinary
  context7 datadog deepwiki globalping google-super grafana indeed kiwi microsoft-learn
  motherduck n8n-official neon obsidian paypal plaid postgresql postman prisma-postgres
  rentahuman robinhood rss semgrep siyuan square stripe supabase tavily trivago twelve-data
  twilio-docs unreal-engine webdav zotero
`
  .trim()
  .split(/\s+/);

describe('connectorWebsite', () => {
  it('covers 100 distinct catalog IDs, including the Composio aggregate', () => {
    expect(new Set([...supported, ...excluded]).size).toBe(100);
    expect(supported).toHaveLength(59);
    expect(excluded).toHaveLength(41);
  });

  it.each(supported)('opens only a fixed public HTTPS entry for %s', (id) => {
    const home = connectorWebsite(id);
    expect(home).toBeDefined();
    const url = new URL(home!);
    expect(url.href).toBe(home);
    expect(isConnectorWebsite(url.href)).toBe(true);
    expect(url.protocol).toBe('https:');
    expect(url.hostname).toMatch(/^[a-z0-9.-]+\.[a-z]{2,}$/);
    expect(url.port + url.username + url.password + url.search + url.hash).toBe('');
    expect(url.pathname).not.toMatch(
      /token|secret|credential|settings|oauth|authorize|callback|mcp/i
    );
  });

  it.each([
    ['dingtalk', 'https://im.dingtalk.com/'],
    ['feishu', 'https://www.feishu.cn/drive/home/'],
    ['figma', 'https://www.figma.com/files'],
    ['github', 'https://github.com/'],
    ['gitlab', 'https://gitlab.com/'],
    ['gmail', 'https://mail.google.com/'],
    ['google-calendar', 'https://calendar.google.com/'],
    ['google-docs', 'https://docs.google.com/document/'],
    ['google-drive', 'https://drive.google.com/'],
    ['google-sheets', 'https://docs.google.com/spreadsheets/'],
    ['microsoft-365', 'https://m365.cloud.microsoft/'],
    ['notion', 'https://app.notion.com/'],
    ['onedrive', 'https://onedrive.live.com/'],
    ['outlook', 'https://outlook.office.com/mail/'],
    ['reddit', 'https://www.reddit.com/'],
    ['slack', 'https://slack.com/signin'],
    ['wecom', 'https://doc.weixin.qq.com/'],
    ['x', 'https://x.com/'],
    ['youtube', 'https://www.youtube.com/'],
  ])('resolves %s to its reviewed destination', (id, home) => {
    expect(connectorWebsite(id)).toBe(home);
  });

  it('recognizes account hosts and tenant redirects without granting arbitrary links', () => {
    for (const host of [
      'team.slack.com',
      'tenant.atlassian.net',
      'outlook.cloud.microsoft',
      'MAIL.GOOGLE.COM.',
    ]) {
      expect(isConnectorWebsite('https://' + host + '/private')).toBe(true);
      expect(connectorWebsite(host)).toBeUndefined();
    }
    for (const host of ['fakegithub.com', 'github.com.example.test', 'example.test/github.com']) {
      expect(isConnectorWebsite('https://' + host)).toBe(false);
    }
  });

  it.each(excluded)('offers no website for %s', (id) => {
    expect(connectorWebsite(id)).toBeUndefined();
  });

  it.each([
    '',
    'constructor',
    '__proto__',
    'toString',
    'GitHub',
    ' github',
    'github\n',
    'github-mcp',
    'custom:github',
    'github.com',
    'https://github.com/',
    'https://example.invalid/',
    'github?redirect=https://example.invalid/',
    'gmail/../settings',
    'google%2Ddrive',
  ])('ignores noncanonical IDs and URLs such as %j', (input) => {
    expect(connectorWebsite(input)).toBeUndefined();
  });
});
