import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

import { launchElectronApp } from './electron-launch';

test('legacy Electron discovers sanitized agent capabilities and imports each server once', async () => {
  const home = await mkdtemp(join(tmpdir(), 'oria-agent-import-'));
  const secret = 'fixture-value-must-stay-private';
  let launched: Awaited<ReturnType<typeof launchElectronApp>> | undefined;
  try {
    await writeFile(
      join(home, '.claude.json'),
      JSON.stringify({
        mcpServers: {
          'agent-discovery-fixture': {
            command: 'node',
            args: ['-e', 'process.exit(0)'],
            env: { API_KEY: secret },
          },
        },
      })
    );
    launched = await launchElectronApp({
      env: { HOME: home, USERPROFILE: home, CODEX_HOME: join(home, '.codex') },
    });
    expect(await launched.app.evaluate(() => process.env.HOME)).toBe(home);
    const { page } = launched;
    const discovery = await page.evaluate(async () => {
      const api = window.electronAPI?.mcp;
      if (!api) throw new Error('MCP desktop API unavailable.');
      return {
        methods: {
          discover: typeof api.discoverAgentCapabilities,
          importAgent: typeof api.importFromAgent,
        },
        result: await api.discoverAgentCapabilities(),
      };
    });

    expect(discovery.methods).toEqual({ discover: 'function', importAgent: 'function' });
    expect(discovery.result.ok).toBe(true);
    for (const entry of discovery.result.inventory ?? []) {
      expect(Object.keys(entry).sort()).toEqual(
        ['duplicateSources', 'fingerprint', 'name', 'source', 'transport'].sort()
      );
      expect(entry.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    }

    expect(discovery.result.inventory).toContainEqual(
      expect.objectContaining({
        name: 'agent-discovery-fixture',
        source: 'claude',
        transport: 'stdio',
      })
    );
    expect(JSON.stringify(discovery.result)).not.toContain(secret);
    const importFixture = () =>
      page.evaluate(() => window.electronAPI.mcp.importFromAgent('claude'));
    expect(await importFixture()).toMatchObject({
      ok: true,
      imported: 1,
      skipped: 0,
      incompatible: 0,
    });
    expect(await importFixture()).toMatchObject({
      ok: true,
      imported: 0,
      skipped: 1,
      incompatible: 0,
    });
    const after = await page.evaluate(() => window.electronAPI.mcp.discoverAgentCapabilities());
    expect(after.inventory).toContainEqual(
      expect.objectContaining({
        name: 'agent-discovery-fixture',
        source: 'newcc',
        duplicateSources: expect.arrayContaining(['claude']),
      })
    );
    expect(JSON.stringify(after)).not.toContain(secret);
  } finally {
    await launched?.cleanup();
    await rm(home, { recursive: true, force: true });
  }
});
