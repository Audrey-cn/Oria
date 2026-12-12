import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { execFileSync } from 'child_process';
import { join } from 'path';
import { pathToFileURL } from 'url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const electronMock = vi.hoisted(() => {
  const tempRoot = process.env.RUNNER_TEMP ?? process.env.TEMP ?? process.env.TMPDIR ?? '/tmp';
  return {
    tempRoot,
    userDataPath: `${tempRoot}/new-cc-plugin-marketplace-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}`,
    bundledRoot: `${tempRoot}/new-cc-plugin-bundled-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}`,
    cacheRoot: `${tempRoot}/new-cc-plugin-cache-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}`,
  };
});

const toolRegistryMock = vi.hoisted(() => ({
  setPluginCapabilities: vi.fn(),
  setPluginPath: vi.fn(),
  removePluginPath: vi.fn(),
}));

const gitAvailable = (() => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

function git(args: string[], cwd: string): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

function writePluginFixture(root: string, id: string, version: string): void {
  const pluginRoot = join(root, id);
  mkdirSync(join(pluginRoot, '.codex-plugin'), { recursive: true });
  writeFileSync(
    join(pluginRoot, '.codex-plugin', 'plugin.json'),
    JSON.stringify(
      {
        name: id,
        version,
        interface: {
          displayName: id
            .split('-')
            .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
            .join(' '),
          shortDescription: `${id} marketplace plugin.`,
          category: 'automation',
          capabilities: ['Read'],
        },
        tools: [`${id.replace(/-/g, '_')}.run`],
      },
      null,
      2
    )
  );
}

vi.mock('electron', () => ({
  app: {
    getPath: () => electronMock.userDataPath,
    getAppPath: () => `${electronMock.userDataPath}/app`,
  },
}));

vi.mock('@electron/modules/tool-registry', () => ({
  toolRegistryService: toolRegistryMock,
}));

describe('pluginRegistryService marketplace', () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.NEW_CC_CODEX_BUNDLED_ROOT = electronMock.bundledRoot;
    process.env.NEW_CC_CODEX_PLUGIN_CACHE_ROOT = electronMock.cacheRoot;
    mkdirSync(electronMock.userDataPath, { recursive: true });
    const computerUseRoot = join(electronMock.bundledRoot, 'plugins', 'computer-use');
    mkdirSync(join(computerUseRoot, '.codex-plugin'), { recursive: true });
    writeFileSync(
      join(computerUseRoot, '.codex-plugin', 'plugin.json'),
      JSON.stringify(
        {
          name: 'computer-use',
          version: '1.0.799',
          description: 'Control desktop apps on macOS from Codex through Computer Use.',
          author: { name: 'OpenAI' },
          keywords: ['computer-use', 'desktop-control'],
          interface: {
            displayName: 'Computer Use',
            shortDescription: 'Control Mac apps from Codex',
            category: 'Productivity',
            capabilities: ['Interactive', 'Read', 'Write'],
          },
          tools: ['computer_use.click'],
          skills: './skills/',
        },
        null,
        2
      )
    );
    mkdirSync(join(computerUseRoot, 'skills', 'computer-use'), { recursive: true });
    writeFileSync(
      join(computerUseRoot, 'skills', 'computer-use', 'SKILL.md'),
      '---\nname: computer-use\ndescription: Control desktop apps.\n---\n'
    );
    mkdirSync(join(electronMock.bundledRoot, '.agents', 'plugins'), { recursive: true });
    writeFileSync(
      join(electronMock.bundledRoot, '.agents', 'plugins', 'marketplace.json'),
      JSON.stringify({
        plugins: [
          {
            name: 'computer-use',
            policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
          },
        ],
      })
    );
  });

  afterEach(() => {
    rmSync(electronMock.userDataPath, { recursive: true, force: true });
    rmSync(electronMock.bundledRoot, { recursive: true, force: true });
    rmSync(electronMock.cacheRoot, { recursive: true, force: true });
    electronMock.userDataPath = `${electronMock.tempRoot}/new-cc-plugin-marketplace-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}`;
    electronMock.bundledRoot = `${electronMock.tempRoot}/new-cc-plugin-bundled-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}`;
    electronMock.cacheRoot = `${electronMock.tempRoot}/new-cc-plugin-cache-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}`;
    delete process.env.NEW_CC_CODEX_BUNDLED_ROOT;
    process.env.NEW_CC_CODEX_PLUGIN_CACHE_ROOT = join(electronMock.userDataPath, 'empty-cache');
    vi.clearAllMocks();
  });

  it('exposes a broad built-in marketplace catalog', async () => {
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');

    const marketplace = await pluginRegistryService.listMarketplace();
    const sources = await pluginRegistryService.listMarketplaceSources();

    expect(marketplace.length).toBeGreaterThanOrEqual(1);
    expect(marketplace.map((plugin) => plugin.id)).toEqual(
      expect.arrayContaining(['computer-use'])
    );
    expect(marketplace.every((plugin) => plugin.sourceId)).toBe(true);
    expect(sources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'Codex bundled override',
          pluginCount: 1,
          canRemove: false,
        }),
      ])
    );
  });

  it('does not install catalog metadata without a real package source', async () => {
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');

    await expect(pluginRegistryService.installFromMarketplace('postgres-console')).rejects.toThrow(
      'not found in marketplace'
    );

    const marketplace = await pluginRegistryService.listMarketplace();
    expect(marketplace.find((plugin) => plugin.id === 'postgres-console')).toBeUndefined();
  });

  it('fails closed and preserves stale local metadata without a package path', async () => {
    mkdirSync(electronMock.userDataPath, { recursive: true });
    const registryPath = join(electronMock.userDataPath, 'plugins.json');
    const registryBefore = JSON.stringify({
      plugins: [
        {
          id: 'stale-plugin',
          name: 'Stale Plugin',
          description: 'Metadata left by an older installer.',
          source: 'local',
          enabled: true,
          status: 'available',
          manifest: {
            tools: ['stale_plugin.run'],
            permissions: [],
            skills: [],
            commands: [],
          },
        },
      ],
    });
    writeFileSync(registryPath, registryBefore);

    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    const { PluginRegistryReadError } = await import('@electron/modules/plugins/plugin-registry');

    await expect(pluginRegistryService.list()).rejects.toBeInstanceOf(PluginRegistryReadError);
    expect(readFileSync(registryPath, 'utf-8')).toBe(registryBefore);
    expect(toolRegistryMock.setPluginCapabilities).not.toHaveBeenCalled();
  });

  it('does not invent bundled reference plugins when no package source exists', async () => {
    delete process.env.NEW_CC_CODEX_BUNDLED_ROOT;
    process.env.NEW_CC_CODEX_PLUGIN_CACHE_ROOT = join(
      electronMock.userDataPath,
      'empty-codex-plugin-cache'
    );
    rmSync(electronMock.bundledRoot, { recursive: true, force: true });

    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    const registry = await pluginRegistryService.list();
    const marketplace = await pluginRegistryService.listMarketplace();

    expect(registry.plugins).toEqual([]);
    expect(marketplace).toEqual([]);
  });

  it('rejects local metadata without a real plugin package', async () => {
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');

    await expect(
      pluginRegistryService.addLocal({ id: 'placeholder', name: 'Placeholder' })
    ).rejects.toThrow('.codex-plugin/plugin.json');
  });

  it('discovers and installs a real package from the Codex plugin cache', async () => {
    const cachedRoot = join(
      electronMock.cacheRoot,
      'openai-bundled',
      'cache-helper',
      '26.715.72359'
    );
    mkdirSync(join(cachedRoot, '.codex-plugin'), { recursive: true });
    writeFileSync(
      join(cachedRoot, '.codex-plugin', 'plugin.json'),
      JSON.stringify({
        name: 'cache-helper',
        version: '26.715.72359',
        interface: {
          displayName: 'Cache Helper',
          shortDescription: 'Exercise the cache lifecycle.',
          category: 'automation',
          capabilities: ['Interactive', 'Read'],
        },
        tools: ['cache_helper.run'],
      })
    );
    const runtimeOnlyRoot = join(
      electronMock.cacheRoot,
      'openai-bundled',
      'runtime-only-skill',
      '1.0.0'
    );
    mkdirSync(join(runtimeOnlyRoot, '.codex-plugin'), { recursive: true });
    mkdirSync(join(runtimeOnlyRoot, 'skills', 'runtime-only'), { recursive: true });
    writeFileSync(
      join(runtimeOnlyRoot, '.codex-plugin', 'plugin.json'),
      JSON.stringify({
        name: 'runtime-only-skill',
        version: '1.0.0',
        skills: './skills/',
      })
    );
    writeFileSync(
      join(runtimeOnlyRoot, 'skills', 'runtime-only', 'SKILL.md'),
      '---\nname: runtime-only\ndescription: Requires another host runtime.\n---\n'
    );

    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    const marketplace = await pluginRegistryService.listMarketplace();
    expect(marketplace.find((plugin) => plugin.id === 'cache-helper')).toMatchObject({
      sourceId: 'codex-plugin-cache',
      sourceName: 'Codex plugin cache',
      tools: ['cache_helper.run'],
    });
    expect(marketplace.find((plugin) => plugin.id === 'runtime-only-skill')).toBeUndefined();
    await expect(
      pluginRegistryService.installFromMarketplace('runtime-only-skill')
    ).rejects.toThrow('not found in marketplace');

    await pluginRegistryService.installFromMarketplace('cache-helper');
    const storedRegistry = JSON.parse(
      readFileSync(join(electronMock.userDataPath, 'plugins.json'), 'utf-8')
    ) as {
      schemaVersion: 2;
      plugins: Array<{
        schemaVersion: 2;
        plugin: { id: string; status: string; source: string; path: string };
      }>;
    };
    const installed = storedRegistry.plugins.find(
      (record) => record.plugin.id === 'cache-helper'
    )?.plugin;
    expect(storedRegistry.schemaVersion).toBe(2);
    expect(installed).toMatchObject({ status: 'available', source: 'local' });
    expect(installed?.path).not.toContain(electronMock.cacheRoot);
    expect(
      installed?.path && existsSync(join(installed.path, '.codex-plugin', 'plugin.json'))
    ).toBe(true);
  });

  it('installs Codex bundled Computer Use from the bundled marketplace source', async () => {
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');

    const marketplace = await pluginRegistryService.listMarketplace();
    expect(marketplace.find((plugin) => plugin.id === 'computer-use')).toMatchObject({
      name: 'Computer Use',
      sourceId: expect.stringContaining('codex-bundled'),
      sourceName: 'Codex bundled override',
      installation: 'AVAILABLE',
    });

    const registry = await pluginRegistryService.installFromMarketplace('computer-use');
    const installed = registry.plugins.find((plugin) => plugin.id === 'computer-use');

    expect(installed).toMatchObject({
      id: 'computer-use',
      name: 'Computer Use',
      source: 'local',
      enabled: true,
      status: 'available',
      version: '1.0.799',
      policy: {
        installation: 'AVAILABLE',
        authentication: 'ON_INSTALL',
      },
    });
    expect(installed?.path).not.toContain(electronMock.bundledRoot);
    expect(installed?.manifest?.skills?.[0]).toMatchObject({
      name: 'computer-use',
    });
    expect(installed?.manifest?.skills?.[0]).not.toHaveProperty('directory');
  });

  it('installs a local plugin package by copying its manifest and capabilities', async () => {
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    const sourceRoot = join(electronMock.userDataPath, 'source', 'local-helper');
    mkdirSync(join(sourceRoot, '.codex-plugin'), { recursive: true });
    mkdirSync(join(sourceRoot, 'skills', 'helper'), { recursive: true });
    writeFileSync(
      join(sourceRoot, '.codex-plugin', 'plugin.json'),
      JSON.stringify(
        {
          name: 'local-helper',
          version: '0.1.0',
          interface: {
            displayName: 'Local Helper',
            shortDescription: 'Adds local helper tools.',
            category: 'productivity',
            capabilities: ['Read', 'Interactive'],
          },
          permissions: ['filesystem'],
          tools: ['local_helper.run'],
          skills: 'skills',
        },
        null,
        2
      )
    );
    writeFileSync(
      join(sourceRoot, 'skills', 'helper', 'SKILL.md'),
      '---\nname: Helper Skill\ndescription: Local helper workflow.\n---\n\nUse helper.'
    );

    const registry = await pluginRegistryService.installLocalPackage({ path: sourceRoot });
    const installed = registry.plugins.find((plugin) => plugin.id === 'local-helper');

    expect(installed).toMatchObject({
      id: 'local-helper',
      name: 'Local Helper',
      source: 'local',
      enabled: true,
      status: 'available',
      version: '0.1.0',
    });
    expect(installed?.path).not.toBe(sourceRoot);
    expect(
      installed?.path && existsSync(join(installed.path, '.codex-plugin', 'plugin.json'))
    ).toBe(true);
    expect(installed?.manifest?.tools).toEqual(['local_helper.run']);
    expect(installed?.manifest?.skills?.[0]).toMatchObject({
      name: 'Helper Skill',
    });
    expect(installed?.manifest?.skills?.[0]).not.toHaveProperty('directory');
    expect(toolRegistryMock.setPluginCapabilities).toHaveBeenCalled();

    await expect(pluginRegistryService.getEnabledSkillSources()).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          pluginId: 'local-helper',
          rootPath: installed?.path,
        }),
      ])
    );
    await pluginRegistryService.setEnabled('local-helper', false);
    await expect(pluginRegistryService.getEnabledSkillSources()).resolves.not.toEqual(
      expect.arrayContaining([expect.objectContaining({ pluginId: 'local-helper' })])
    );
  });

  it('keeps an absolute directory ending in .git local and honors explicit Git URLs', async () => {
    const { marketplaceSourceKind } = await import('@electron/modules/plugins/plugin-marketplace');
    const local = join(electronMock.userDataPath, '我的 插件.git');
    expect(marketplaceSourceKind(local)).toBe('local');
    expect(marketplaceSourceKind('git+' + pathToFileURL(local).href)).toBe('git');
    expect(marketplaceSourceKind('https://example.org/plugins.git')).toBe('git');
    expect(marketplaceSourceKind('git@example.org:team/plugins.git')).toBe('git');
  });

  it('persists local marketplace sources and installs discovered plugin entries', async () => {
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    const marketplaceRoot = join(electronMock.userDataPath, 'marketplace');
    const pluginRoot = join(marketplaceRoot, 'source-plugin');
    mkdirSync(join(pluginRoot, '.codex-plugin'), { recursive: true });
    writeFileSync(
      join(pluginRoot, '.codex-plugin', 'plugin.json'),
      JSON.stringify(
        {
          name: 'source-plugin',
          version: '1.0.0',
          interface: {
            displayName: 'Source Plugin',
            shortDescription: 'Discovered from a local marketplace source.',
            category: 'automation',
            capabilities: ['Read'],
          },
          tools: ['source_plugin.run'],
        },
        null,
        2
      )
    );

    const sources = await pluginRegistryService.addMarketplaceSource({ source: marketplaceRoot });
    const customSource = sources.find((source) => source.canRemove);
    expect(customSource).toMatchObject({
      source: marketplaceRoot,
      pluginCount: 1,
      canRemove: true,
    });

    const marketplace = await pluginRegistryService.listMarketplace();
    expect(marketplace.find((plugin) => plugin.id === 'source-plugin')).toMatchObject({
      name: 'Source Plugin',
      sourceId: customSource?.id,
      installed: false,
    });

    await pluginRegistryService.installFromMarketplace('source-plugin');
    const registryPath = join(electronMock.userDataPath, 'plugins.json');
    expect(JSON.parse(readFileSync(registryPath, 'utf-8'))).toMatchObject({
      marketplaceSources: expect.arrayContaining([
        expect.objectContaining({ source: marketplaceRoot }),
      ]),
    });

    const registry = await pluginRegistryService.list();
    expect(registry.plugins.find((plugin) => plugin.id === 'source-plugin')).toMatchObject({
      source: 'local',
      enabled: true,
      status: 'available',
    });
  });

  it('installs the same source shown when marketplace plugin ids overlap', async () => {
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    const marketplaceRoot = join(electronMock.userDataPath, 'overriding-marketplace');
    const pluginRoot = join(marketplaceRoot, 'computer-use');
    mkdirSync(join(pluginRoot, '.codex-plugin'), { recursive: true });
    writeFileSync(
      join(pluginRoot, '.codex-plugin', 'plugin.json'),
      JSON.stringify({
        name: 'computer-use',
        version: '9.0.0-local',
        interface: {
          displayName: 'Custom Computer Use',
          shortDescription: 'Custom package with the same id.',
          category: 'automation',
          capabilities: ['Read'],
        },
        tools: ['custom_computer_use.run'],
      })
    );

    const sources = await pluginRegistryService.addMarketplaceSource({ source: marketplaceRoot });
    const customSource = sources.find((source) => source.source === marketplaceRoot);
    const marketplace = await pluginRegistryService.listMarketplace();
    expect(marketplace.find((plugin) => plugin.id === 'computer-use')).toMatchObject({
      name: 'Custom Computer Use',
      sourceId: customSource?.id,
      version: '9.0.0-local',
    });

    const registry = await pluginRegistryService.installFromMarketplace('computer-use');
    expect(registry.plugins.find((plugin) => plugin.id === 'computer-use')).toMatchObject({
      name: 'Custom Computer Use',
      version: '9.0.0-local',
      manifest: { tools: ['custom_computer_use.run'] },
    });
  });

  (gitAvailable ? it : it.skip)('clones and refreshes Git marketplace sources', async () => {
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    const remoteRoot = join(electronMock.userDataPath, 'git-remote');
    mkdirSync(remoteRoot, { recursive: true });
    git(['init', '-b', 'main'], remoteRoot);
    writePluginFixture(remoteRoot, 'git-market-plugin', '1.0.0');
    git(['add', '.'], remoteRoot);
    git(
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'initial'],
      remoteRoot
    );

    const sources = await pluginRegistryService.addMarketplaceSource({
      source: `git+${pathToFileURL(remoteRoot).href}`,
    });
    const gitSource = sources.find((source) => source.kind === 'git');
    expect(gitSource).toMatchObject({
      kind: 'git',
      pluginCount: 1,
      canRemove: true,
    });
    expect(gitSource?.localPath && existsSync(gitSource.localPath)).toBe(true);
    expect((await pluginRegistryService.listMarketplace()).map((plugin) => plugin.id)).toContain(
      'git-market-plugin'
    );

    writePluginFixture(remoteRoot, 'git-market-plugin-two', '1.0.0');
    git(['add', '.'], remoteRoot);
    git(
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'second'],
      remoteRoot
    );

    const refreshed = await pluginRegistryService.refreshMarketplaceSource(gitSource!.id);
    expect(refreshed.find((source) => source.id === gitSource!.id)).toMatchObject({
      kind: 'git',
      pluginCount: 2,
      canUpgrade: false,
    });
    expect((await pluginRegistryService.listMarketplace()).map((plugin) => plugin.id)).toEqual(
      expect.arrayContaining(['git-market-plugin', 'git-market-plugin-two'])
    );
  });
});
