// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { discoverLocalSources } from '../../electron/modules/connectors/local-sources';
import type { LocalConnectorSourceId } from '../../electron/shared/local-connectors';

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'oria-local-discovery-'));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

async function put(file: string, config: object | string) {
  const path = join(home, file);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, typeof config === 'string' ? config : JSON.stringify(config));
}
function scan(...sources: LocalConnectorSourceId[]) {
  return discoverLocalSources({ home, sources });
}

const mcp = (service: string, disabled = false) => ({ kind: 'mcp', service, disabled });
const host = (service: string, disabled = false) => ({ kind: 'host', service, disabled });
const secret = 'NEVER_RETURN_AUTH';
const cache = '.codex/plugins/cache/market/gmail/1.0.0/.app.json';

describe('opt-in local connector discovery', () => {
  it('maps read-only endpoints, app aliases and pinned packages without carrying credentials', async () => {
    await put('.gemini/config/mcp_config.json', {
      mcpServers: {
        private: {
          url: 'https://api.githubcopilot.com/mcp/readonly',
          headers: { Authorization: secret },
        },
        social: { url: 'https://api.x.com/mcp?read_only=true' },
        alias: { command: 'npx', args: ['-y', '@adobe/express-developer-mcp@1.0.0'] },
        blender: { command: 'uv', args: ['ignored'] },
        jira: { command: 'existing-app' },
        x: { url: 'https://api.x.com/mcp?read_only=true&token=' + secret },
      },
    });
    const result = await scan('antigravity');
    expect(result[0].items).toEqual(
      ['github', 'x', 'adobe-express', 'blender', 'atlassian'].map((id) => mcp(id))
    );
    expect(result[0].skipped).toBe(1);
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  it('recognizes exact Google Workspace URLs without trusting display names or copying auth', async () => {
    await put('.gemini/config/mcp_config.json', {
      mcpServers: {
        private: {
          serverUrl: 'https://gmailmcp.googleapis.com/mcp/v1',
          headers: { Authorization: secret },
        },
        files: { url: 'https://drivemcp.googleapis.com/mcp/v1/' },
        schedule: { httpUrl: 'https://calendarmcp.googleapis.com/mcp/v1' },
        documents: { url: 'https://docsmcp.googleapis.com/mcp/v1' },
        tables: { url: 'https://sheetsmcp.googleapis.com/mcp/v1' },
        gmail: { url: 'https://gmailmcp.googleapis.com.invalid/mcp/v1' },
        drive: { url: `https://drivemcp.googleapis.com/mcp/v1?key=${secret}` },
      },
    });
    expect(await scan('antigravity')).toEqual([
      {
        source: 'antigravity',
        status: 'ok',
        items: ['gmail', 'google-drive', 'google-calendar', 'google-docs', 'google-sheets'].map(
          (id) => mcp(id)
        ),
        skipped: 2,
      },
    ]);
  });

  it('separates Codex app hints from MCPs, deduplicates, and honors disabled config over stale cache', async () => {
    await put(
      '.codex/config.toml',
      `
      [plugins."gmail@market"]
      enabled = false
      [plugins."google-drive@market"]
      enabled = true
      [mcp_servers.personal]
      url = "https://api.githubcopilot.com/mcp/"
      bearer_token_env_var = "${secret}"
      enabled = false
      [mcp_servers.another]
      command = "uvx"
      args = ["workspace-mcp", "--tools", "gmail"]
    `
    );
    await put(cache, {
      apps: { gmail: { id: secret }, google_calendar: { id: secret }, [secret]: { id: secret } },
    });
    const results = await scan('codex', 'codex');
    expect(results).toEqual([
      {
        source: 'codex',
        status: 'ok',
        skipped: 1,
        items: [
          mcp('github', true),
          mcp('gmail'),
          host('gmail', true),
          host('google-drive'),
          host('google-calendar', true),
        ],
      },
    ]);
    expect(JSON.stringify(results)).not.toContain(secret);
  });

  it('discovers only selected sources and forgets removed app manifests on rescan', async () => {
    await put(cache, { id: secret });
    expect(await scan()).toEqual([]);
    expect(await scan('cursor')).toEqual([
      { source: 'cursor', status: 'missing', items: [], skipped: 0 },
    ]);
    expect((await scan('codex'))[0].items).toEqual([host('gmail')]);
    await rm(join(home, cache));
    expect(await scan('codex')).toEqual([
      { source: 'codex', status: 'missing', items: [], skipped: 0 },
    ]);
  });

  it('isolates broken TOML, JSON and YAML and keeps usable files of a partial source', async () => {
    await put('.codex/config.toml', `broken [${secret}`);
    await put('.claude.json', `{${secret}`);
    await put('.claude/mcp.json', {
      mcpServers: {
        issueTracker: { url: 'https://mcp.linear.app/mcp' },
        Notion: { command: '/private/custom', env: { TOKEN: secret } },
      },
      disabledMcpServers: ['Notion'],
    });
    await put(
      '.hermes/config.yaml',
      'mcp_servers: &anchor { github: {command: foo} }\ncopy: *anchor'
    );
    const results = await scan('codex', 'claude-code', 'hermes', 'antigravity');
    expect(results.map((r) => r.status)).toEqual(['invalid', 'ok', 'invalid', 'missing']);
    expect(results[1]).toMatchObject({ skipped: 1, items: [mcp('linear'), mcp('notion', true)] });
    expect(JSON.stringify(results)).not.toContain(secret);
  });

  it('prefers Antigravity global serverUrl entries over duplicates in legacy locations', async () => {
    await put('.gemini/config/mcp_config.json', {
      mcpServers: {
        design: {
          serverUrl: 'https://mcp.figma.com/mcp',
          disabled: true,
          headers: { Authorization: secret },
        },
        cloud: { serverUrl: 'https://mcp.cloudflare.com/mcp?codemode=false' },
      },
    });
    await put('.gemini/antigravity/mcp_config.json', {
      mcpServers: { legacy: { serverUrl: 'https://mcp.figma.com/mcp' } },
    });
    expect(await scan('antigravity')).toEqual([
      {
        source: 'antigravity',
        status: 'ok',
        items: [mcp('figma', true), mcp('cloudflare')],
        skipped: 0,
      },
    ]);
  });

  it('recognizes exact serverUrl, httpUrl, npx and uvx recipes in JSON and YAML', async () => {
    await put('.gemini/antigravity/mcp_config.json', {
      mcpServers: {
        prototype: { serverUrl: 'https://mcp.figma.com/mcp', disabled: true },
        duplicate: { url: 'https://mcp.figma.com/mcp' },
        vendor: { httpUrl: 'https://mcp.vercel.com/' },
      },
    });
    await put('.cursor/mcp.json', {
      mcpServers: {
        docs: { command: 'C:\\bin\\npx.cmd', args: ['-y', '@upstash/context7-mcp@latest'] },
        proxy: { command: 'npx', args: ['mcp-remote', 'https://mcp.supabase.com/mcp'] },
      },
    });
    await put(
      '.hermes/config.yaml',
      `mcp_servers:
  alerts:
    url: https://mcp.sentry.dev/mcp
    enabled: false
    headers: {Authorization: ${secret}}
  db:
    command: uvx
    args: [postgres-mcp, --access-mode=restricted]
`
    );
    const results = await scan('antigravity', 'cursor', 'hermes');
    expect(results.map((r) => r.items)).toEqual([
      [mcp('figma', true), mcp('vercel')],
      [mcp('context7'), mcp('supabase')],
      [mcp('sentry', true), mcp('postgresql')],
    ]);
  });

  it.each([
    ['darwin', 'Library/Application Support'],
    ['linux', '.config'],
    ['win32', 'AppData/Roaming'],
    ['win32', 'custom'],
  ] as const)('reads Claude Desktop on %s from %s', async (platform, directory) => {
    await put(`${directory}/Claude/claude_desktop_config.json`, {
      mcpServers: {
        chat: { command: 'npx', args: ['--yes', '@modelcontextprotocol/server-slack'] },
        graphics: { url: 'https://mcp.canva.com/mcp' },
      },
    });
    const [result] = await discoverLocalSources({
      home,
      platform,
      sources: ['claude-desktop'],
      appData: directory === 'custom' ? join(home, directory) : undefined,
    });
    expect(result.items).toEqual([mcp('slack'), mcp('canva')]);
  });

  it('does not expose unknown names, credentials, fake endpoints, or command fragments', async () => {
    await put('.cursor/mcp.json', {
      mcpServers: {
        github: { url: 'https://api.githubcopilot.com.evil.test/mcp' },
        slack: { url: `https://${secret}@mcp.linear.app/mcp` },
        [secret]: { url: `https://mcp.linear.app/mcp?token=${secret}` },
        unknown: { command: 'node', args: ['--eval', '@upstash/context7-mcp'] },
        fake: { command: 'npx', args: ['@upstash/context7-mcp@latest;echo'] },
        constructor: { command: 'bad' },
        gmail: null,
        notion: {},
      },
    });
    expect(await scan('cursor')).toEqual([
      { source: 'cursor', status: 'ok', items: [], skipped: 8 },
    ]);
  });

  it('rejects excessive byte and entry counts', async () => {
    await put('.claude.json', ' '.repeat(1024 * 1024) + '{}');
    await put('.cursor/mcp.json', {
      mcpServers: Object.fromEntries(Array.from({ length: 513 }, (_, i) => [i, {}])),
    });
    expect((await scan('claude-code', 'cursor')).map((r) => r.status)).toEqual([
      'invalid',
      'invalid',
    ]);
  });

  it('bounds cache manifests and ignores files below unknown directory layouts', async () => {
    await put(cache, ' '.repeat(32 * 1024) + '{}');
    await put('.codex/plugins/cache/market/other/1/nested/.app.json', {
      apps: { github: { id: secret } },
    });
    await put('.codex/plugins/cache/market/other/2/.app.json', { google_docs: { id: secret } });
    expect(await scan('codex')).toEqual([
      { source: 'codex', status: 'ok', items: [host('google-docs')], skipped: 1 },
    ]);
  });

  it('never treats an unrelated key or untrusted command as a service identifier', async () => {
    await put(
      '.codex/config.toml',
      `
      [plugins."unlisted@market"]
      enabled = false
      [mcp_servers.local]
      command = "npx"
      args = ["-y", "@modelcontextprotocol/server-github@1.2.3"]
    `
    );
    await put('.codex/plugins/cache/market/unlisted/1/.app.json', {
      apps: {
        google_sheets: { id: secret },
        [secret]: { id: 'github' },
        github: { command: secret },
      },
    });
    expect(await scan('codex')).toEqual([
      {
        source: 'codex',
        status: 'ok',
        items: [mcp('github'), host('google-sheets', true)],
        skipped: 3,
      },
    ]);
  });

  it('rejects symlinked config directories, including cache ancestors', async () => {
    await put('outside/mcp.json', { mcpServers: { github: { command: 'custom' } } });
    await put('outside/cache/market/google-drive/1/.app.json', { id: secret });
    await mkdir(join(home, '.codex'));
    for (const name of ['.cursor', '.codex/plugins']) {
      await symlink(join(home, 'outside'), join(home, name), 'junction');
    }
    expect((await scan('cursor', 'codex')).map((r) => r.status)).toEqual(['invalid', 'invalid']);
  });
  it.skipIf(process.platform === 'win32')('rejects symlinked config files', async () => {
    await put('outside.json', { mcpServers: { github: { command: 'custom' } } });
    await symlink(join(home, 'outside.json'), join(home, '.claude.json'));
    expect((await scan('claude-code'))[0].status).toBe('invalid');
  });
});
