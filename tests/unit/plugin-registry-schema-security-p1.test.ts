import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const registryHarness = vi.hoisted(() => ({
  userDataPath: `/tmp/newcc-plugin-schema-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  bundledRoot: `/tmp/newcc-plugin-schema-bundled-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2)}`,
}));

const toolRegistryHarness = vi.hoisted(() => ({
  setPluginCapabilities: vi.fn(),
  setPluginPath: vi.fn(),
  removePluginPath: vi.fn(),
}));

vi.mock('electron', () => ({
  app: {
    getPath: () => registryHarness.userDataPath,
    getAppPath: () => join(registryHarness.userDataPath, 'app'),
  },
}));

vi.mock('@electron/modules/tool-registry', () => ({
  toolRegistryService: toolRegistryHarness,
}));

type PersistedPlugin = {
  id: unknown;
  name: string;
  description: string;
  source: unknown;
  enabled: unknown;
  status: unknown;
  path: unknown;
  version: string;
  updatedAt: string;
};

function managedPluginPath(id = 'safe-plugin'): string {
  return join(registryHarness.userDataPath, 'plugins', id);
}

function writePluginPackage(pluginPath: string, id = 'safe-plugin'): void {
  mkdirSync(join(pluginPath, '.codex-plugin'), { recursive: true });
  writeFileSync(
    join(pluginPath, '.codex-plugin', 'plugin.json'),
    JSON.stringify({ name: id, version: '1.0.0', tools: [`${id}.run`] })
  );
}

function validPlugin(overrides: Partial<PersistedPlugin> = {}): PersistedPlugin {
  return {
    id: 'safe-plugin',
    name: 'Safe Plugin',
    description: 'A managed plugin fixture.',
    source: 'local',
    enabled: true,
    status: 'available',
    path: managedPluginPath(),
    version: '1.0.0',
    updatedAt: new Date(0).toISOString(),
    ...overrides,
  };
}

function persistRegistry(plugin: PersistedPlugin): { filePath: string; contents: string } {
  mkdirSync(registryHarness.userDataPath, { recursive: true });
  const filePath = join(registryHarness.userDataPath, 'plugins.json');
  const contents = JSON.stringify({ plugins: [plugin], marketplaceSources: [] }, null, 2);
  writeFileSync(filePath, contents, 'utf8');
  return { filePath, contents };
}

describe('plugin registry persisted-entry security', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    mkdirSync(registryHarness.userDataPath, { recursive: true });
    mkdirSync(join(registryHarness.bundledRoot, 'plugins'), { recursive: true });
    process.env.NEW_CC_CODEX_BUNDLED_ROOT = registryHarness.bundledRoot;
    process.env.NEW_CC_CODEX_PLUGIN_CACHE_ROOT = join(registryHarness.userDataPath, 'empty-cache');
  });

  afterEach(() => {
    rmSync(registryHarness.userDataPath, { recursive: true, force: true });
    rmSync(registryHarness.bundledRoot, { recursive: true, force: true });
    registryHarness.userDataPath = `/tmp/newcc-plugin-schema-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}`;
    registryHarness.bundledRoot = `/tmp/newcc-plugin-schema-bundled-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}`;
    delete process.env.NEW_CC_CODEX_BUNDLED_ROOT;
    delete process.env.NEW_CC_CODEX_PLUGIN_CACHE_ROOT;
  });

  it.each([
    ['id', { id: '../safe-plugin' }],
    ['path', { path: join(registryHarness.userDataPath, 'outside', 'safe-plugin') }],
    ['source', { source: 'remote' }],
    ['status', { status: 'ready' }],
    ['enabled', { enabled: 'false' }],
  ] as const)(
    'rejects an invalid persisted plugin %s without rewriting the registry',
    async (_, patch) => {
      writePluginPackage(managedPluginPath());
      const { filePath, contents } = persistRegistry(validPlugin(patch));
      const { PluginRegistryReadError, readRegistry } =
        await import('@electron/modules/plugins/plugin-registry');

      expect(() => readRegistry()).toThrow(PluginRegistryReadError);
      expect(readFileSync(filePath, 'utf8')).toBe(contents);
      expect(toolRegistryHarness.setPluginCapabilities).not.toHaveBeenCalled();
      expect(toolRegistryHarness.setPluginPath).not.toHaveBeenCalled();
      expect(toolRegistryHarness.removePluginPath).not.toHaveBeenCalled();
    }
  );

  it.each(['root', 'target'] as const)(
    'rejects a local registry entry when its managed %s is a filesystem link',
    async (linkedEntry) => {
      const externalRoot = join(`${registryHarness.userDataPath}-external`, linkedEntry);
      const externalPlugin =
        linkedEntry === 'root' ? join(externalRoot, 'safe-plugin') : externalRoot;
      writePluginPackage(externalPlugin);
      mkdirSync(registryHarness.userDataPath, { recursive: true });
      if (linkedEntry === 'root') {
        symlinkSync(
          externalRoot,
          join(registryHarness.userDataPath, 'plugins'),
          process.platform === 'win32' ? 'junction' : 'dir'
        );
      } else {
        mkdirSync(join(registryHarness.userDataPath, 'plugins'), { recursive: true });
        symlinkSync(
          externalPlugin,
          managedPluginPath(),
          process.platform === 'win32' ? 'junction' : 'dir'
        );
      }
      const { filePath, contents } = persistRegistry(validPlugin());
      const { PluginRegistryReadError, readRegistry } =
        await import('@electron/modules/plugins/plugin-registry');

      expect(() => readRegistry()).toThrow(PluginRegistryReadError);
      expect(readFileSync(filePath, 'utf8')).toBe(contents);
      expect(readFileSync(join(externalPlugin, '.codex-plugin', 'plugin.json'), 'utf8')).toContain(
        'safe-plugin'
      );
      rmSync(`${registryHarness.userDataPath}-external`, { recursive: true, force: true });
    }
  );

  it('does not trust an environment-discovered root for persisted bundled references', async () => {
    const environmentBundlePath = join(registryHarness.bundledRoot, 'plugins', 'browser');
    writePluginPackage(environmentBundlePath, 'browser');
    const { filePath, contents } = persistRegistry(
      validPlugin({
        id: 'browser',
        source: 'bundled-reference',
        path: environmentBundlePath,
      })
    );
    const { PluginRegistryReadError, readRegistry } =
      await import('@electron/modules/plugins/plugin-registry');

    expect(() => readRegistry()).toThrow(PluginRegistryReadError);
    expect(readFileSync(filePath, 'utf8')).toBe(contents);
  });

  it.each([
    ['id', { id: '../source-a' }],
    ['name', { name: '' }],
    ['source', { source: '' }],
    ['kind', { kind: 'remote' }],
    ['pluginCount', { pluginCount: '1' }],
    ['canUpgrade', { canUpgrade: 'false' }],
    ['canRemove', { canRemove: 'true' }],
  ] as const)(
    'rejects an invalid persisted marketplace source %s without normalizing or rewriting it',
    async (_, patch) => {
      const filePath = join(registryHarness.userDataPath, 'plugins.json');
      const contents = JSON.stringify(
        {
          plugins: [],
          marketplaceSources: [
            {
              id: 'source-a',
              name: 'Source A',
              source: '/tmp/source-a',
              kind: 'local',
              pluginCount: 1,
              canUpgrade: false,
              canRemove: true,
              ...patch,
            },
          ],
        },
        null,
        2
      );
      writeFileSync(filePath, contents, 'utf8');
      const { PluginRegistryReadError, readRegistry } =
        await import('@electron/modules/plugins/plugin-registry');

      expect(() => readRegistry()).toThrow(PluginRegistryReadError);
      expect(readFileSync(filePath, 'utf8')).toBe(contents);
    }
  );

  it('does not overwrite a corrupt marketplace source by silently defaulting its fields', async () => {
    const filePath = join(registryHarness.userDataPath, 'plugins.json');
    const contents = JSON.stringify(
      {
        plugins: [],
        marketplaceSources: [{ id: 'source-a', source: '/tmp/source-a' }],
      },
      null,
      2
    );
    writeFileSync(filePath, contents, 'utf8');
    const { PluginRegistryReadError } = await import('@electron/modules/plugins/plugin-registry');
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');

    await expect(
      pluginRegistryService.addMarketplaceSource({ source: '/tmp/replacement-source' })
    ).rejects.toBeInstanceOf(PluginRegistryReadError);
    expect(readFileSync(filePath, 'utf8')).toBe(contents);
  });

  it.each([
    ['a non-canonical id', '../safe-plugin', false],
    ['a string enabled flag', 'safe-plugin', 'false'],
  ] as const)(
    'service rejects %s without changing registry or tool state',
    async (_, pluginId, enabled) => {
      writePluginPackage(managedPluginPath());
      const { filePath, contents } = persistRegistry(validPlugin());
      const { pluginRegistryService } = await import('@electron/modules/plugins/service');
      vi.clearAllMocks();

      await expect(
        pluginRegistryService.setEnabled(pluginId, enabled as unknown as boolean)
      ).rejects.toThrow();
      expect(readFileSync(filePath, 'utf8')).toBe(contents);
      expect(toolRegistryHarness.setPluginCapabilities).not.toHaveBeenCalled();
      expect(toolRegistryHarness.setPluginPath).not.toHaveBeenCalled();
      expect(toolRegistryHarness.removePluginPath).not.toHaveBeenCalled();
    }
  );

  it('refuses to persist an invalid entry over a valid registry', async () => {
    writePluginPackage(managedPluginPath());
    const { filePath, contents } = persistRegistry(validPlugin());
    const { writeRegistry } = await import('@electron/modules/plugins/plugin-registry');

    expect(() =>
      writeRegistry({
        plugins: [validPlugin({ enabled: 'false' }) as never],
        marketplaceSources: [],
      })
    ).toThrow();
    expect(readFileSync(filePath, 'utf8')).toBe(contents);
  });

  it('service rejects a string built-in enabled flag before creating built-in state', async () => {
    const statePath = join(registryHarness.userDataPath, 'builtin-plugins.json');
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    vi.clearAllMocks();

    await expect(
      pluginRegistryService.setBuiltinEnabled('playwright-browser', 'false' as unknown as boolean)
    ).rejects.toThrow();
    expect(existsSync(statePath)).toBe(false);
    expect(toolRegistryHarness.setPluginCapabilities).not.toHaveBeenCalled();
    expect(toolRegistryHarness.setPluginPath).not.toHaveBeenCalled();
    expect(toolRegistryHarness.removePluginPath).not.toHaveBeenCalled();
  });

  it('accepts a canonical local registry entry rooted in the managed plugins directory', async () => {
    writePluginPackage(managedPluginPath());
    persistRegistry(validPlugin());
    const { readRegistry } = await import('@electron/modules/plugins/plugin-registry');

    expect(readRegistry().plugins).toEqual([
      expect.objectContaining({ id: 'safe-plugin', path: managedPluginPath() }),
    ]);
    expect(existsSync(managedPluginPath())).toBe(true);
  });
});
