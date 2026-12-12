import { readdirSync, readFileSync } from 'node:fs';
import { fireEvent, render } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { McpBrandIcon, resolveMcpBrandIcon } from '../../src/shared/ui/McpBrandIcons';

const catalogDir = 'runtime/oria-engine/optional-mcps';
const catalogNames = readdirSync(catalogDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map(({ name }) => {
    const manifest = readFileSync(`${catalogDir}/${name}/manifest.yaml`, 'utf8');
    const catalogName = /^name: (\S+)$/m.exec(manifest)?.[1];
    if (!catalogName) throw new Error(`Missing MCP catalog name in ${name}`);
    return catalogName;
  });

describe('MCP and plugin brand marks', () => {
  it.each(catalogNames)('ships bundled brand artwork for the %s catalog entry', (name) => {
    const markup = renderToStaticMarkup(<McpBrandIcon name={name} />);
    expect(markup).toContain('data-brand-icon=');
    expect(markup).toMatch(/<svg|src="data:image\/svg\+xml,/);
  });

  it('tries the upstream image, then the homepage favicon, then the semantic glyph', () => {
    const identity = {
      name: 'Acme Tools',
      category: 'database',
      iconUrl: 'https://acme.example/logo.svg',
      homepage: 'https://acme.example/docs',
    };
    const { container, rerender } = render(<McpBrandIcon {...identity} />);
    const image = () => container.querySelector('img');
    expect(image()?.getAttribute('src')).toBe(identity.iconUrl);
    fireEvent.error(image()!);
    expect(image()?.getAttribute('src')).toBe('https://acme.example/favicon.ico');
    fireEvent.error(image()!);
    expect(container.querySelector('[data-capability-icon="database"]')).not.toBeNull();

    rerender(<McpBrandIcon {...identity} iconUrl="https://acme.example/new.svg" />);
    expect(image()?.getAttribute('src')).toBe('https://acme.example/new.svg');
  });

  it.each([
    [{ id: 'my-issues', args: ['-y', '@modelcontextprotocol/server-github@latest'] }, 'github'],
    [{ name: 'browser tests', command: 'npx', args: ['@playwright/mcp@latest'] }, 'playwright'],
    [{ id: 'docs', args: ['@upstash/context7-mcp'], command: '/usr/local/bin/node' }, 'context7'],
    [{ name: 'work database', args: ['mcp-server-postgres'], command: 'uvx' }, 'postgresql'],
    [{ url: 'https://mcp.figma.com/mcp', name: 'design tools' }, 'figma'],
    [{ url: 'https://api.exa.ai/mcp' }, 'exa'],
    [{ name: 'prisma-postgres', url: 'https://db.example/mcp' }, 'prisma'],
    [{ name: 'DeepWiki', homepage: 'https://docs.devin.ai/' }, 'deepwiki'],
    [{ url: 'https://mcp.airtable.com/mcp', name: 'work records' }, 'airtable'],
    [{ homepage: 'https://help.dropbox.com/integrations', name: 'cloud storage' }, 'dropbox'],
    [{ url: 'https://docs.example/mcp/github.com' }, undefined],
    [{ url: 'https://fakegithub.com/mcp' }, undefined],
    [{ id: 'local-tools', command: 'npx', args: ['custom-mcp-server'] }, undefined],
    [{ command: '/usr/local/bin/python3', args: ['-m', 'custom.server'] }, undefined],
    [{ id: 'mcp-filesystem', command: 'npx' }, 'filesystem'],
    [{ name: 'Sequential Thinking', command: 'npx' }, 'sequential-thinking'],
    [{ command: '/bin/zsh' }, 'terminal'],
    [{ id: 'Windows Terminal', category: 'terminal' }, 'terminal'],
    [{ id: '飞书 / Lark' }, 'feishu'],
    [{ url: 'https://qyapi.weixin.qq.com/cgi-bin' }, 'wecom'],
  ] as const)('resolves %j to %s', (identity, key) => {
    expect(resolveMcpBrandIcon(identity)).toBe(key);
  });

  it.each([
    'github',
    'gitlab',
    'figma',
    'slack',
    'notion',
    'linear',
    'jira',
    'confluence',
    'google-drive',
    'gmail',
    'google-calendar',
    'chrome',
    'puppeteer',
    'playwright',
    'postgresql',
    'mysql',
    'sqlite',
    'redis',
    'mongodb',
    'supabase',
    'cloudflare',
    'vercel',
    'docker',
    'kubernetes',
    'sentry',
    'stripe',
    'brave',
    'tavily',
    'exa',
    'firecrawl',
    'context7',
    'obsidian',
    'feishu',
    'wecom',
    'discord',
    'telegram',
    'twitter',
    'x',
    'youtube',
    'aws',
    'python',
    'nodejs',
    'npm',
    'hubspot',
    'loom',
    'pagerduty',
    'posthog',
    'raycast',
    'resend',
    'salesforce',
    'shopify',
    'snowflake',
    'zendesk',
    'zoom',
  ])('renders %s as bundled SVG artwork', (key) => {
    const markup = renderToStaticMarkup(<McpBrandIcon id={key} size={20} />);
    expect(markup).toContain(`data-brand-icon="${key}"`);
    expect(markup).toMatch(/<svg|src="data:image\/svg\+xml,/);
    expect(markup).toContain('width="20"');
  });

  it('uses a package glyph for a genuinely unknown local integration', () => {
    const markup = renderToStaticMarkup(
      <McpBrandIcon name="Acme Tools" command="npx" args={['acme-mcp']} />
    );
    expect(markup).toContain('lucide-package');
    expect(markup).not.toContain('data-brand-icon');
  });

  it('prefers bundled artwork over a catalog image', () => {
    const markup = renderToStaticMarkup(
      <McpBrandIcon name="airtable" icon="https://example.com/logo.svg" />
    );
    expect(markup).toContain('data-brand-icon="airtable"');
    expect(markup).not.toContain('example.com');
  });

  it('uses a catalog source favicon when the runtime only supplies source metadata', () => {
    const { container } = render(
      <McpBrandIcon name="New Catalog Service" catalogSource="https://docs.example.com/setup" />
    );
    const image = container.querySelector('img')!;
    expect(image.getAttribute('src')).toBe('https://docs.example.com/favicon.ico');
    fireEvent.error(image);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('.lucide-globe-2')).not.toBeNull();
  });

  it('accepts icon as an image URL and ignores unsupported URL schemes', () => {
    const markup = renderToStaticMarkup(
      <McpBrandIcon
        name="Acme"
        iconUrl="file:///tmp/logo.svg"
        icon="https://acme.example/logo.svg"
      />
    );
    expect(markup).toContain('src="https://acme.example/logo.svg"');
    expect(markup).not.toContain('file:');
  });
});
