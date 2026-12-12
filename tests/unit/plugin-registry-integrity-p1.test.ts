import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const registryHarness = vi.hoisted(() => {
  const tempRoot = (
    process.env.RUNNER_TEMP ??
    process.env.TEMP ??
    process.env.TMPDIR ??
    '/tmp'
  ).replace(/[\\/]+$/, '');
  const separator = process.platform === 'win32' ? '\\' : '/';
  return {
    tempRoot,
    separator,
    userDataPath: `${tempRoot}${separator}newcc-plugin-registry-p1-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}`,
  };
});

vi.mock('electron', () => ({
  app: {
    getPath: () => registryHarness.userDataPath,
    getAppPath: () => join(registryHarness.userDataPath, 'app'),
  },
}));

vi.mock('@electron/modules/tool-registry', () => ({
  toolRegistryService: {
    setPluginCapabilities: vi.fn(),
    setPluginPath: vi.fn(),
    removePluginPath: vi.fn(),
  },
}));

function writePlugin(root: string, id: string): string {
  const pluginRoot = join(root, id);
  mkdirSync(join(pluginRoot, '.codex-plugin'), { recursive: true });
  writeFileSync(
    join(pluginRoot, '.codex-plugin', 'plugin.json'),
    JSON.stringify({ name: id, version: '1.0.0', tools: [`${id}.run`] })
  );
  return pluginRoot;
}

describe('plugin registry integrity P1', () => {
  beforeEach(() => {
    vi.resetModules();
    mkdirSync(registryHarness.userDataPath, { recursive: true });
    process.env.NEW_CC_CODEX_BUNDLED_ROOT = join(registryHarness.userDataPath, 'bundled');
    process.env.NEW_CC_CODEX_PLUGIN_CACHE_ROOT = join(registryHarness.userDataPath, 'cache');
  });

  afterEach(() => {
    rmSync(registryHarness.userDataPath, { recursive: true, force: true });
    registryHarness.userDataPath = `${registryHarness.tempRoot}${registryHarness.separator}newcc-plugin-registry-p1-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}`;
    delete process.env.NEW_CC_CODEX_BUNDLED_ROOT;
    delete process.env.NEW_CC_CODEX_PLUGIN_CACHE_ROOT;
  });

  it('fails closed and preserves a corrupt registry instead of installing over it', async () => {
    const registryPath = join(registryHarness.userDataPath, 'plugins.json');
    const corruptContents = '{ definitely-not-valid-json';
    writeFileSync(registryPath, corruptContents, 'utf8');
    const source = writePlugin(join(registryHarness.userDataPath, 'sources'), 'safe-plugin');
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    const { PluginRegistryReadError } = await import('@electron/modules/plugins/plugin-registry');

    await expect(pluginRegistryService.list()).rejects.toBeInstanceOf(PluginRegistryReadError);
    await expect(
      pluginRegistryService.installLocalPackage({ path: source })
    ).rejects.toBeInstanceOf(PluginRegistryReadError);
    expect(readFileSync(registryPath, 'utf8')).toBe(corruptContents);
    expect(existsSync(join(registryHarness.userDataPath, 'plugins', 'safe-plugin'))).toBe(false);
  });

  it('migrates pathless legacy metadata without blocking installed and marketplace reads', async () => {
    const registryPath = join(registryHarness.userDataPath, 'plugins.json');
    const legacyContents = JSON.stringify(
      {
        plugins: [
          {
            id: 'playwright-browser',
            name: 'Playwright Browser',
            description: 'Legacy metadata-only built-in entry.',
            source: 'local',
            enabled: true,
            status: 'available',
            version: '1.2.0',
            updatedAt: '2026-07-23T07:25:00.000Z',
          },
          {
            id: 'mcp-inspector',
            name: 'MCP Inspector',
            description: 'Legacy metadata-only catalog entry.',
            source: 'local',
            enabled: true,
            status: 'available',
            version: '0.6.0',
            updatedAt: '2026-07-23T07:25:00.000Z',
          },
        ],
        marketplaceSources: [],
      },
      null,
      2
    );
    writeFileSync(registryPath, legacyContents, 'utf8');
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');

    await expect(pluginRegistryService.list()).resolves.toMatchObject({ plugins: [] });
    await expect(pluginRegistryService.listMarketplace()).resolves.toEqual([]);

    const migrated = JSON.parse(readFileSync(registryPath, 'utf8')) as {
      schemaVersion: number;
      plugins: unknown[];
    };
    const backupPath = join(registryHarness.userDataPath, 'plugins.legacy-v1.backup.json');
    expect(migrated).toMatchObject({ schemaVersion: 2, plugins: [] });
    expect(JSON.parse(readFileSync(backupPath, 'utf8'))).toMatchObject({
      plugins: [{ id: 'playwright-browser' }, { id: 'mcp-inspector' }],
    });
    if (process.platform !== 'win32') expect(statSync(backupPath).mode & 0o777).toBe(0o600);
  });

  it('atomically persists the registry with owner-only permissions and no temporary residue', async () => {
    const source = writePlugin(join(registryHarness.userDataPath, 'sources'), 'atomic-plugin');
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');

    await pluginRegistryService.installLocalPackage({ path: source });

    const registryPath = join(registryHarness.userDataPath, 'plugins.json');
    if (process.platform !== 'win32') expect(statSync(registryPath).mode & 0o777).toBe(0o600);
    expect(
      readdirSync(registryHarness.userDataPath).filter((name) => name.includes('plugins.json.'))
    ).toEqual([]);
    expect(JSON.parse(readFileSync(registryPath, 'utf8'))).toMatchObject({
      schemaVersion: 2,
      plugins: expect.arrayContaining([
        expect.objectContaining({
          schemaVersion: 2,
          plugin: expect.objectContaining({ id: 'atomic-plugin' }),
        }),
      ]),
    });
  });
});
