// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import {
  parseOriaCoreMcpCatalogInstallPayload,
  parseOriaCoreMcpCatalogPayload,
  parseOriaCoreMcpServerListPayload,
  parseOriaCoreMcpTestPayload,
} from '@electron/modules/oria-engine/capability-hub-tools';
import { getAgentConnectors } from '@electron/modules/session-store/desktop-connectors';
import { resolveHostRuntimePython } from './helpers/oria-core-host-python';

const { hostPythonExecutable, hostRuntimeAvailable } = resolveHostRuntimePython();
const stdio = {
  rss: [],
  youtube: ['YOUTUBE_API_KEY'],
  bilibili: [],
  weibo: ['WEIBO_ACCESS_TOKEN'],
  reddit: ['REDDIT_USERNAME', 'REDDIT_ACCESS_TOKEN'],
  xiaohongshu: [],
  siyuan: ['SIYUAN_TOKEN'],
  zotero: [],
  webdav: ['WEBDAV_URL', 'WEBDAV_USERNAME', 'WEBDAV_PASSWORD'],
  discord: ['DISCORD_BOT_TOKEN'],
  dingtalk: ['DINGTALK_USER_ACCESS_TOKEN'],
  wecom: ['WECOM_ACCESS_TOKEN'],
  'microsoft-365': ['M365_GRAPH_ACCESS_TOKEN'],
  onedrive: ['ONEDRIVE_GRAPH_ACCESS_TOKEN'],
  'apple-notes': [],
};
const workspace = ['GOOGLE_WORKSPACE_MCP_CLIENT_ID', 'GOOGLE_WORKSPACE_MCP_CLIENT_SECRET'];
const google = {
  gmail: workspace,
  'google-calendar': workspace,
  'google-drive': workspace,
  'google-docs': workspace,
  'google-sheets': workspace,
};
const oauth = {
  ...google,
  'google-super': [],
  feishu: [],
  tavily: [],
  github: ['GITHUB_MCP_CLIENT_ID', 'GITHUB_MCP_CLIENT_SECRET'],
  x: ['X_MCP_CLIENT_ID'],
};

it.skipIf(!hostRuntimeAvailable)(
  'discovers packaged connectors offline and reuses Workspace credentials only in the selected profile',
  async () => {
    const home = mkdtempSync(join(tmpdir(), 'oria-ecosystem-'));
    try {
      const output = execFileSync(
        hostPythonExecutable!,
        ['-I', '-B', resolve('tests/python/test_connector_ecosystem_smoke.py')],
        {
          encoding: 'utf8',
          cwd: home,
          timeout: 60_000,
          env: {
            HOME: home,
            USERPROFILE: home,
            APPDATA: home,
            LOCALAPPDATA: home,
            SystemRoot: process.env.SystemRoot,
            ORIA_CORE_HOME: join(home, '.oria-core'),
            PATH: home,
            TMPDIR: home,
            TEMP: home,
            TMP: home,
            DO_NOT_TRACK: '1',
          },
        }
      );
      const result = JSON.parse(output);
      const { entries, diagnostics } = parseOriaCoreMcpCatalogPayload(result.catalog);
      // Keep the first-use inventory in the guide in sync with the actual
      // merged catalog. No profile or network access is required to classify it.
      const clean = await getAgentConnectors({ profile: 'smoke' }, async () => ({
        entries: entries.map((entry) => ({ ...entry, installed: false, enabled: false })),
        servers: [],
      }));
      if (!clean.ok) throw new Error(clean.error);
      expect(clean.connectors.filter((c) => c.websiteAvailable)).toHaveLength(59);
      expect(clean.connectors.find((c) => c.id === 'tavily')?.websiteAvailable).toBeUndefined();
      expect(clean.connectors.find((c) => c.id === 'github')?.websiteAvailable).toBe(true);
      const counts: Record<string, number> = {};
      for (const connector of clean.connectors.filter((c) => c.tier === 'mcp')) {
        const kind = connector.setup ?? 'unknown';
        counts[kind] = (counts[kind] ?? 0) + 1;
      }
      expect(counts).toEqual({
        browser: 57,
        direct: 12,
        local: 6,
        key: 3,
        bot: 2,
        token: 9,
        server: 2,
        password: 2,
        app: 7,
      });
      expect(clean.connectors.find((c) => c.id === 'tavily')).toMatchObject({
        route: 'oauth',
        setup: 'browser',
      });
      for (const [name, keys] of Object.entries({ ...stdio, ...oauth })) {
        const entry = entries.find((item) => item.name === name);
        expect(diagnostics.filter((item) => item.name === name)).toEqual([]);
        expect(entry, name).toMatchObject({
          transport: name in oauth ? 'http' : 'stdio',
          authType: name in oauth ? 'oauth' : keys.length ? 'api_key' : 'none',
          installed: false,
          needsInstall: false,
        });
        expect(
          entry?.requiredEnv
            .filter((field) => field.required)
            .map((field) => field.name)
            .sort(),
          name
        ).toEqual([...keys].sort());
        if (name in stdio) {
          expect(result.catalog.entries).toContainEqual(
            expect.objectContaining({
              name,
              command: '${oria.bundledPython}',
              args: ['-I', '-B', '${oria.connectorRoot}/server.py', name],
            })
          );
        }
      }

      const tools = {
        rss: ['read_feed'],
        xiaohongshu: ['organize_note', 'draft_note'],
        youtube: ['search_videos', 'video_details'],
      };
      expect(parseOriaCoreMcpServerListPayload(result.defaultServers)).toEqual([]);
      const servers = parseOriaCoreMcpServerListPayload(result.servers);
      const discovery = await getAgentConnectors({ profile: 'smoke' }, async () => ({
        entries,
        servers,
      }));
      if (!discovery.ok) throw new Error(discovery.error);
      const byId = new Map(discovery.connectors.map((item) => [item.id, item]));
      for (const entry of entries) expect(byId.has(entry.name), entry.name).toBe(true);
      for (const name of Object.keys(google)) {
        expect(byId.get(name)).toMatchObject({ status: 'unverified', route: 'oauth' });
        expect(byId.get(name)?.requiredFields).toBeUndefined();
      }
      expect(byId.get('youtube')).toMatchObject({ status: 'unverified', route: 'stdio' });
      for (const name of ['github', 'x']) {
        expect(byId.get(name)).toMatchObject({
          status: 'available',
          route: 'header',
          setup: 'token',
        });
      }
      // tools/oria_settings.py limits the JSON response to 128 KiB.
      expect(Buffer.byteLength(JSON.stringify(discovery))).toBeLessThan(131072);
      expect(byId.get('google-super')).toMatchObject({ status: 'unverified', route: 'oauth' });
      const installed = [...Object.keys(tools), ...Object.keys(google), 'google-super'];
      expect(
        servers
          .filter((server) => server.enabled)
          .map((server) => server.name)
          .sort()
      ).toEqual(installed.sort());
      for (const name of installed) {
        expect(parseOriaCoreMcpCatalogInstallPayload(result.installed[name])).toMatchObject({
          ok: true,
          background: false,
          name,
        });
      }
      for (const [name, expected] of Object.entries(tools)) {
        const probe = parseOriaCoreMcpTestPayload(result.probes[name]);
        expect(probe, name).toMatchObject({ ok: true, error: null });
        expect(probe.tools.map((tool) => tool.name).sort()).toEqual(expected.sort());
      }
      for (const name of Object.keys(google)) {
        expect(parseOriaCoreMcpTestPayload(result.probes[name])).toMatchObject({
          ok: false,
          error: expect.stringMatching(/oauth/i),
          tools: [],
        });
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
  75_000
);

it('recognizes an installed local template even when disabled and ignores same-name custom commands', async () => {
  const template = {
    name: 'telegram',
    command: 'npx',
    transport: 'stdio',
    args: ['-y', '@node2flow/telegram-bot-mcp'],
    enabled: false,
    matchesLocalTemplate: true,
  };
  for (const args of [template.args, ['-y', 'other']]) {
    const servers = parseOriaCoreMcpServerListPayload({ servers: [{ ...template, args }] });
    const result = await getAgentConnectors({ profile: 'smoke' }, async () => ({
      entries: [],
      servers,
    }));
    if (!result.ok) throw new Error(result.error);
    const telegram = result.connectors.find((c) => c.id === 'telegram');
    expect(telegram?.status).toBe('disabled');
    expect(telegram?.websiteAvailable).toBe(args === template.args ? true : undefined);
    expect(JSON.stringify(telegram)).not.toContain('node2flow');
  }
});
