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
  github: ['GITHUB_MCP_CLIENT_ID', 'GITHUB_MCP_CLIENT_SECRET'],
  x: ['X_MCP_CLIENT_ID'],
};

it.skipIf(!hostRuntimeAvailable)(
  'discovers packaged connectors offline and reuses Workspace credentials only in the selected profile',
  () => {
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
      const installed = [...Object.keys(tools), ...Object.keys(google)];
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
