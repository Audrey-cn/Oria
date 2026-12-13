import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CuaDriverPermissionStatus } from '@electron/modules/computer-use/cua-driver-runtime';

const electronMock = vi.hoisted(() => {
  const tempRoot = process.env.RUNNER_TEMP ?? process.env.TEMP ?? process.env.TMPDIR ?? '/tmp';
  return {
    tempRoot,
    userDataPath: `${tempRoot}/new-cc-plugin-lifecycle-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}`,
    bundledRoot: `${tempRoot}/new-cc-plugin-lifecycle-bundled-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}`,
    cacheRoot: `${tempRoot}/new-cc-plugin-lifecycle-cache-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}`,
    ipcHandlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
  };
});

const toolRegistryMock = vi.hoisted(() => ({
  setPluginCapabilities: vi.fn(),
  setPluginPath: vi.fn(),
  removePluginPath: vi.fn(),
}));

const missingRuntimePermissions = {
  accessibility: 'unknown',
  screenRecording: 'unknown',
  unknownReason: 'runtime-unavailable',
} satisfies CuaDriverPermissionStatus;

vi.mock('electron', () => ({
  app: {
    getPath: () => electronMock.userDataPath,
    getAppPath: () => join(electronMock.userDataPath, 'app'),
  },
  BrowserWindow: { fromWebContents: vi.fn(() => null) },
  dialog: { showOpenDialog: vi.fn() },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => Promise<unknown>) =>
      electronMock.ipcHandlers.set(channel, handler)
    ),
  },
}));

vi.mock('@electron/modules/tool-registry', () => ({
  toolRegistryService: toolRegistryMock,
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: vi.fn(() => ({ type: 'main' })),
  },
}));

vi.mock('@electron/modules/computer-use/cua-driver-runtime', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('@electron/modules/computer-use/cua-driver-runtime')>();
  return {
    ...original,
    getCuaDriverRuntime: vi.fn(() => ({
      installed: false,
      error: 'CUA Driver executable was not found.',
    })),
    getCuaDriverPermissionStatus: vi.fn(() => missingRuntimePermissions),
  };
});

const mainWindowEvent = { sender: { id: 1, isDestroyed: () => false } };

function writePlugin(root: string, id: string, version: string): string {
  const pluginRoot = join(root, id);
  mkdirSync(join(pluginRoot, '.codex-plugin'), { recursive: true });
  writeFileSync(
    join(pluginRoot, '.codex-plugin', 'plugin.json'),
    JSON.stringify({
      name: id,
      version,
      interface: {
        displayName: `${id} ${version}`,
        shortDescription: `${id} lifecycle fixture`,
        category: 'automation',
        capabilities: ['Read'],
      },
      tools: [`${id.replace(/-/g, '_')}.run`],
    })
  );
  return pluginRoot;
}

function writeConnectorPlugin(root: string, id: string, version: string): string {
  const pluginRoot = writePlugin(root, id, version);
  mkdirSync(join(pluginRoot, 'bin'), { recursive: true });
  writeFileSync(join(pluginRoot, 'bin', 'server'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(pluginRoot, 'bin', 'server'), 0o755);
  writeFileSync(
    join(pluginRoot, '.mcp.json'),
    JSON.stringify({
      schemaVersion: 1,
      mcpServers: [
        {
          id: 'fixture-server',
          transport: 'stdio',
          runtime: {
            executable: 'managed-package',
            relativeExecutable: 'bin/server',
            args: ['--literal'],
          },
          requiredComponents: [],
        },
      ],
    })
  );
  return pluginRoot;
}

function runGit(args: string[], cwd?: string): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

function readGit(args: string[], cwd?: string): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function snapshotTree(root: string): Record<string, string> {
  const snapshot: Record<string, string> = {};
  const visit = (path: string, relativePath: string): void => {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) {
      snapshot[relativePath] = `link:${readlinkSync(path)}`;
      return;
    }
    if (stat.isDirectory()) {
      snapshot[relativePath] = 'directory';
      for (const entry of readdirSync(path).sort()) {
        visit(join(path, entry), relativePath ? `${relativePath}/${entry}` : entry);
      }
      return;
    }
    snapshot[relativePath] = `file:${readFileSync(path).toString('base64')}`;
  };
  visit(root, '.');
  return snapshot;
}

function createGitMarketplaceFixture(label: string): { repository: string; url: string } {
  const repository = join(electronMock.userDataPath, `${label}.git`);
  mkdirSync(repository, { recursive: true });
  runGit(['init'], repository);
  runGit(['config', 'user.email', 'newcc-test@example.invalid'], repository);
  runGit(['config', 'user.name', 'NewCC Test'], repository);
  writePlugin(join(repository, 'plugins'), `${label}-plugin`, '1.0.0');
  runGit(['add', '.'], repository);
  runGit(['commit', '-m', 'fixture'], repository);
  return { repository, url: pathToFileURL(repository).href };
}

function writeGitMarketplaceRegistry(id: string, url: string, localPath: string): void {
  writeFileSync(
    join(electronMock.userDataPath, 'plugins.json'),
    JSON.stringify({
      plugins: [],
      marketplaceSources: [
        {
          id,
          name: id,
          source: url,
          kind: 'git',
          localPath,
          pluginCount: 1,
          canUpgrade: false,
          canRemove: true,
        },
      ],
    })
  );
}

describe('plugin lifecycle matrix', () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.NEW_CC_CODEX_BUNDLED_ROOT = electronMock.bundledRoot;
    process.env.NEW_CC_CODEX_PLUGIN_CACHE_ROOT = electronMock.cacheRoot;
    mkdirSync(electronMock.userDataPath, { recursive: true, mode: 0o700 });
  });

  afterEach(() => {
    rmSync(electronMock.userDataPath, { recursive: true, force: true });
    rmSync(electronMock.bundledRoot, { recursive: true, force: true });
    rmSync(electronMock.cacheRoot, { recursive: true, force: true });
    electronMock.userDataPath = `${electronMock.tempRoot}/new-cc-plugin-lifecycle-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}`;
    electronMock.bundledRoot = `${electronMock.tempRoot}/new-cc-plugin-lifecycle-bundled-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}`;
    electronMock.cacheRoot = `${electronMock.tempRoot}/new-cc-plugin-lifecycle-cache-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}`;
    delete process.env.NEW_CC_CODEX_BUNDLED_ROOT;
    delete process.env.NEW_CC_CODEX_PLUGIN_CACHE_ROOT;
    electronMock.ipcHandlers.clear();
    vi.clearAllMocks();
  });

  it('accepts the bundled Superpowers manifest when hooks is an empty declaration', async () => {
    const fixtureRoot = join(process.cwd(), 'tests', 'fixtures', 'plugins', 'superpowers-6.2.0');
    const manifest = JSON.parse(
      readFileSync(join(fixtureRoot, '.codex-plugin', 'plugin.json'), 'utf8')
    ) as Record<string, unknown>;
    const { readPluginCompatibility } =
      await import('@electron/modules/plugins/plugin-marketplace');

    expect(manifest).toMatchObject({ name: 'superpowers', version: '6.2.0', hooks: {} });
    expect(readPluginCompatibility(fixtureRoot)).toEqual({
      compatibility: 'supported',
      unsupportedCapabilities: [],
    });
  });

  it('accepts structurally empty unsupported capability declarations', async () => {
    const pluginRoot = writePlugin(
      join(electronMock.userDataPath, 'empty-capabilities'),
      'empty-capabilities',
      '1.0.0'
    );
    const manifestPath = join(pluginRoot, '.codex-plugin', 'plugin.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    writeFileSync(
      manifestPath,
      JSON.stringify({
        ...manifest,
        hooks: {},
        commands: [],
        apps: [],
        mcpServers: {},
      })
    );
    const { readPluginCompatibility } =
      await import('@electron/modules/plugins/plugin-marketplace');

    expect(readPluginCompatibility(pluginRoot)).toEqual({
      compatibility: 'supported',
      unsupportedCapabilities: [],
    });
  });

  it('keeps an installed package intact when the installed directory is selected again', async () => {
    const sourceRoot = writePlugin(
      join(electronMock.userDataPath, 'sources'),
      'self-update',
      '1.0.0'
    );
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    const firstInstall = await pluginRegistryService.installLocalPackage({ path: sourceRoot });
    const installedPath = firstInstall.plugins.find((plugin) => plugin.id === 'self-update')?.path;

    expect(installedPath).toBeTruthy();
    await expect(
      pluginRegistryService.installLocalPackage({ path: installedPath! })
    ).resolves.toMatchObject({
      plugins: expect.arrayContaining([
        expect.objectContaining({ id: 'self-update', version: '1.0.0', status: 'available' }),
      ]),
    });
    expect(existsSync(join(installedPath!, '.codex-plugin', 'plugin.json'))).toBe(true);
    // 负载余量（同 07d0410e flake 治理）：真实 fs 安装 + registry 集成在全量并发 workers 下可超 10s。
  }, 60_000);

  it('keeps built-in state out of the local plugin registry', async () => {
    const builtinRoot = join(
      electronMock.userDataPath,
      'app',
      'resources',
      'plugins',
      'builtin',
      'skills-collection',
      '1.0.0'
    );
    mkdirSync(join(builtinRoot, '.codex-plugin'), { recursive: true });
    mkdirSync(join(builtinRoot, 'skills'), { recursive: true });
    writeFileSync(
      join(builtinRoot, '.codex-plugin', 'plugin.json'),
      JSON.stringify({
        name: 'skills-collection',
        version: '1.0.0',
        skills: './skills',
        interface: {
          displayName: 'skills-collection 1.0.0',
          shortDescription: 'skills-collection lifecycle fixture',
          category: 'automation',
          capabilities: ['Read'],
        },
        tools: ['skills_collection.run'],
      })
    );
    writeFileSync(join(builtinRoot, 'skills', 'SKILL.md'), '# Skills Collection\n');
    const registryFile = join(electronMock.userDataPath, 'plugins.json');
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');

    await pluginRegistryService.installOrUpdateBuiltin('skills-collection');

    expect(existsSync(registryFile)).toBe(false);
    expect(
      (await pluginRegistryService.listBuiltin()).find(
        (plugin) => plugin.id === 'skills-collection'
      )
    ).toMatchObject({ installed: true, enabled: true });
    expect(
      (await pluginRegistryService.listBuiltin()).find((plugin) => plugin.id === 'cua-driver')
    ).toMatchObject({
      installed: false,
      enabled: false,
      status: 'not-installed',
      runtimeHealth: {
        status: 'missing',
        toolCount: 0,
        message: 'CUA Driver executable was not found.',
      },
    });
  }, 10_000);

  it('installs the same custom source that wins marketplace display precedence', async () => {
    const firstSource = join(electronMock.userDataPath, 'marketplace-first');
    const secondSource = join(electronMock.userDataPath, 'marketplace-second');
    writePlugin(firstSource, 'overlap', '1.0.0');
    writePlugin(secondSource, 'overlap', '2.0.0');
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');

    await pluginRegistryService.addMarketplaceSource({ source: firstSource });
    const sources = await pluginRegistryService.addMarketplaceSource({ source: secondSource });
    const displayed = (await pluginRegistryService.listMarketplace()).find(
      (plugin) => plugin.id === 'overlap'
    );

    expect(displayed).toMatchObject({
      version: '2.0.0',
      sourceId: sources.find((source) => source.source === secondSource)?.id,
    });
    const installed = await pluginRegistryService.installFromMarketplace('overlap');
    expect(installed.plugins.find((plugin) => plugin.id === 'overlap')).toMatchObject({
      version: '2.0.0',
      name: 'overlap 2.0.0',
    });
  });

  it('rejects a non-canonical marketplace plugin id before installing its canonical alias', async () => {
    const marketplaceRoot = join(electronMock.userDataPath, 'alias-install-marketplace');
    writePlugin(marketplaceRoot, 'safe-plugin', '1.0.0');
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    await pluginRegistryService.addMarketplaceSource({ source: marketplaceRoot });
    const registryPath = join(electronMock.userDataPath, 'plugins.json');
    const registryBefore = readFileSync(registryPath, 'utf8');

    await expect(pluginRegistryService.installFromMarketplace('../safe-plugin')).rejects.toThrow(
      'canonical lowercase identifier'
    );

    expect(readFileSync(registryPath, 'utf8')).toBe(registryBefore);
    expect(existsSync(join(electronMock.userDataPath, 'plugins', 'safe-plugin'))).toBe(false);
  });

  it('rejects a non-canonical plugin id before reading its canonical alias', async () => {
    const sourceRoot = writePlugin(
      join(electronMock.userDataPath, 'alias-remove-sources'),
      'safe-plugin',
      '1.0.0'
    );
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    const installed = await pluginRegistryService.installLocalPackage({ path: sourceRoot });
    const installedPath = installed.plugins.find((plugin) => plugin.id === 'safe-plugin')!.path!;
    const registryPath = join(electronMock.userDataPath, 'plugins.json');
    const registryBefore = readFileSync(registryPath, 'utf8');

    await expect(pluginRegistryService.getPluginDetails('../safe-plugin')).rejects.toThrow(
      'canonical lowercase identifier'
    );
    expect(readFileSync(registryPath, 'utf8')).toBe(registryBefore);
    expect(existsSync(join(installedPath, '.codex-plugin', 'plugin.json'))).toBe(true);
  });

  it('rejects a non-canonical plugin id before removing its canonical alias', async () => {
    const sourceRoot = writePlugin(
      join(electronMock.userDataPath, 'alias-remove-sources'),
      'safe-plugin',
      '1.0.0'
    );
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    const installed = await pluginRegistryService.installLocalPackage({ path: sourceRoot });
    const installedPath = installed.plugins.find((plugin) => plugin.id === 'safe-plugin')!.path!;
    const registryPath = join(electronMock.userDataPath, 'plugins.json');
    const registryBefore = readFileSync(registryPath, 'utf8');

    await expect(pluginRegistryService.remove('../safe-plugin')).rejects.toThrow(
      'canonical lowercase identifier'
    );

    expect(readFileSync(registryPath, 'utf8')).toBe(registryBefore);
    expect(existsSync(join(installedPath, '.codex-plugin', 'plugin.json'))).toBe(true);
  });

  it('rejects a non-canonical plugin id before updating its canonical alias', async () => {
    const marketplaceRoot = join(electronMock.userDataPath, 'alias-update-marketplace');
    writePlugin(marketplaceRoot, 'safe-plugin', '1.0.0');
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    await pluginRegistryService.addMarketplaceSource({ source: marketplaceRoot });
    const installed = await pluginRegistryService.installFromMarketplace('safe-plugin');
    const installedPath = installed.plugins.find((plugin) => plugin.id === 'safe-plugin')!.path!;
    writePlugin(marketplaceRoot, 'safe-plugin', '2.0.0');
    const registryPath = join(electronMock.userDataPath, 'plugins.json');
    const registryBefore = readFileSync(registryPath, 'utf8');
    const manifestPath = join(installedPath, '.codex-plugin', 'plugin.json');
    const manifestBefore = readFileSync(manifestPath, 'utf8');

    await expect(pluginRegistryService.updateFromMarketplace('../safe-plugin')).rejects.toThrow(
      'canonical lowercase identifier'
    );

    expect(readFileSync(registryPath, 'utf8')).toBe(registryBefore);
    expect(readFileSync(manifestPath, 'utf8')).toBe(manifestBefore);
  });

  it('refreshes a local marketplace count down to zero after its last plugin is removed', async () => {
    const marketplaceRoot = join(electronMock.userDataPath, 'changing-marketplace');
    const pluginRoot = writePlugin(marketplaceRoot, 'temporary-plugin', '1.0.0');
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    const source = (
      await pluginRegistryService.addMarketplaceSource({ source: marketplaceRoot })
    ).find((candidate) => candidate.source === marketplaceRoot);
    expect(source?.pluginCount).toBe(1);

    rmSync(pluginRoot, { recursive: true, force: true });
    const refreshed = await pluginRegistryService.refreshMarketplaceSource(source!.id);

    expect(refreshed.find((candidate) => candidate.id === source!.id)?.pluginCount).toBe(0);
  });

  it('rejects a non-canonical marketplace source id before refreshing its canonical alias', async () => {
    const marketplaceRoot = join(electronMock.userDataPath, 'alias-refresh-marketplace');
    const pluginRoot = writePlugin(marketplaceRoot, 'safe-plugin', '1.0.0');
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    const source = (
      await pluginRegistryService.addMarketplaceSource({ source: marketplaceRoot })
    ).find((candidate) => candidate.source === marketplaceRoot)!;
    rmSync(pluginRoot, { recursive: true, force: true });
    const registryPath = join(electronMock.userDataPath, 'plugins.json');
    const registryBefore = readFileSync(registryPath, 'utf8');

    await expect(pluginRegistryService.refreshMarketplaceSource(`../${source.id}`)).rejects.toThrow(
      'canonical lowercase identifier'
    );

    expect(readFileSync(registryPath, 'utf8')).toBe(registryBefore);
  });

  it('rejects a non-canonical marketplace source id before removing its canonical alias', async () => {
    const marketplaceRoot = join(electronMock.userDataPath, 'alias-remove-marketplace');
    writePlugin(marketplaceRoot, 'safe-plugin', '1.0.0');
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    const source = (
      await pluginRegistryService.addMarketplaceSource({ source: marketplaceRoot })
    ).find((candidate) => candidate.source === marketplaceRoot)!;
    const registryPath = join(electronMock.userDataPath, 'plugins.json');
    const registryBefore = readFileSync(registryPath, 'utf8');

    await expect(pluginRegistryService.removeMarketplaceSource(`../${source.id}`)).rejects.toThrow(
      'canonical lowercase identifier'
    );

    expect(readFileSync(registryPath, 'utf8')).toBe(registryBefore);
    expect(
      (await pluginRegistryService.listMarketplaceSources()).some(({ id }) => id === source.id)
    ).toBe(true);
  });

  it('fails closed without deleting a registry path outside the managed plugins directory', async () => {
    const outsideRoot = join(`${electronMock.userDataPath}-outside`, 'unsafe-plugin');
    writePlugin(join(`${electronMock.userDataPath}-outside`), 'unsafe-plugin', '1.0.0');
    writeFileSync(
      join(electronMock.userDataPath, 'plugins.json'),
      JSON.stringify({
        plugins: [
          {
            id: 'unsafe-plugin',
            name: 'Unsafe Plugin',
            description: 'Corrupt registry fixture',
            source: 'local',
            enabled: true,
            status: 'available',
            path: outsideRoot,
            version: '1.0.0',
            updatedAt: new Date(0).toISOString(),
          },
        ],
      })
    );
    const registryPath = join(electronMock.userDataPath, 'plugins.json');
    const registryBefore = readFileSync(registryPath, 'utf8');
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    const { PluginRegistryReadError } = await import('@electron/modules/plugins/plugin-registry');

    await expect(pluginRegistryService.remove('unsafe-plugin')).rejects.toBeInstanceOf(
      PluginRegistryReadError
    );

    expect(existsSync(join(outsideRoot, '.codex-plugin', 'plugin.json'))).toBe(true);
    expect(readFileSync(registryPath, 'utf8')).toBe(registryBefore);
    rmSync(`${electronMock.userDataPath}-outside`, { recursive: true, force: true });
  });

  it('rejects re-enabling an installed plugin whose package has disappeared', async () => {
    const sourceRoot = writePlugin(
      join(electronMock.userDataPath, 'sources'),
      'missing-plugin',
      '1.0.0'
    );
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    const installed = await pluginRegistryService.installLocalPackage({ path: sourceRoot });
    const installedPath = installed.plugins.find((plugin) => plugin.id === 'missing-plugin')?.path;
    await pluginRegistryService.setEnabled('missing-plugin', false);
    rmSync(installedPath!, { recursive: true, force: true });

    await expect(pluginRegistryService.setEnabled('missing-plugin', true)).rejects.toThrow(
      'package is missing'
    );
    const stored = JSON.parse(
      readFileSync(join(electronMock.userDataPath, 'plugins.json'), 'utf8')
    ) as {
      schemaVersion: 2;
      plugins: Array<{ schemaVersion: 2; plugin: { id: string; enabled: boolean } }>;
    };
    expect(stored.schemaVersion).toBe(2);
    expect(
      stored.plugins.find((record) => record.plugin.id === 'missing-plugin')?.plugin.enabled
    ).toBe(false);
  });

  it('rejects re-enabling a connector whose executable no longer matches provenance', async () => {
    const connectors = await import('@electron/modules/connectors');
    connectors.configureConnectorPersistence(electronMock.userDataPath);
    connectors.configureConnectorBroker({
      runtimeRegistry: {
        upsert: vi.fn(),
        connect: vi.fn(),
        remove: vi.fn(),
        observe: vi.fn(),
        onChanged: vi.fn(() => () => undefined),
        leaseTool: vi.fn(),
        callLease: vi.fn(),
        agentToolName: vi.fn(),
        revokeOwner: vi.fn(),
        list: vi.fn(() => []),
      } as never,
      runtimeAvailable: false,
      toolRegistration: {
        registerOwnerTools: vi.fn(),
        unregisterOwnerTools: vi.fn(),
      },
    });
    const sourceRoot = writeConnectorPlugin(
      join(electronMock.userDataPath, 'tampered-connector-source'),
      'tampered-connector',
      '1.0.0'
    );
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    const installed = await pluginRegistryService.installLocalPackage({ path: sourceRoot });
    const installedPath = installed.plugins.find(
      (plugin) => plugin.id === 'tampered-connector'
    )!.path!;
    await pluginRegistryService.setEnabled('tampered-connector', false);
    writeFileSync(join(installedPath, 'bin', 'server'), '#!/bin/sh\necho tampered\n', {
      mode: 0o755,
    });

    await expect(pluginRegistryService.setEnabled('tampered-connector', true)).rejects.toThrow(
      'integrity'
    );
    const persisted = JSON.parse(
      readFileSync(join(electronMock.userDataPath, 'plugins.json'), 'utf8')
    ) as {
      plugins: Array<{ plugin: { id: string; enabled: boolean } }>;
    };
    expect(
      persisted.plugins.find((record) => record.plugin.id === 'tampered-connector')?.plugin.enabled
    ).toBe(false);
  });

  it('repairs enable and disable process stops from the plugin registry authority', async () => {
    const connectors = await import('@electron/modules/connectors');
    const { McpRuntimeRegistry } = await import('@electron/modules/mcp/runtime-registry');
    const { resolveVerifiedConnectorOwner } =
      await import('@electron/modules/plugins/plugin-registry');
    const createRuntime = (label: string) => {
      const clients: Array<{
        close: ReturnType<typeof vi.fn>;
        connect: ReturnType<typeof vi.fn>;
        request: ReturnType<typeof vi.fn>;
      }> = [];
      const transports: Array<{
        start: ReturnType<typeof vi.fn>;
        close: ReturnType<typeof vi.fn>;
      }> = [];
      const registry = new McpRuntimeRegistry({
        createClient: () => {
          const client = {
            close: vi.fn(async () => undefined),
            connect: vi.fn(async (transport: { start?: () => Promise<void> }) => {
              await transport.start?.();
            }),
            request: vi.fn(async (request: { method: string }) =>
              request.method === 'tools/list'
                ? { tools: [{ name: 'search', inputSchema: { type: 'object' } }] }
                : { content: [{ type: 'text', text: label }] }
            ),
            onclose: undefined,
            onerror: undefined,
          };
          clients.push(client);
          return client as never;
        },
        createTransport: () => {
          const transport = {
            start: vi.fn(async () => undefined),
            close: vi.fn(async () => undefined),
          };
          transports.push(transport);
          return transport as never;
        },
        maxReconnectAttempts: 0,
      });
      return { registry, clients, transports };
    };
    const userKey = { sourceKind: 'user-settings' as const, sourceId: 'state-authority-user' };
    const connectUser = async (runtime: ReturnType<typeof createRuntime>) => {
      await runtime.registry.upsert(userKey, {
        type: 'stdio',
        command: '/fixture/user-mcp',
        args: [],
      });
      await runtime.registry.connect(userKey);
    };
    connectors.configureConnectorPersistence(electronMock.userDataPath);
    const initialRuntime = createRuntime('initial');
    await connectUser(initialRuntime);
    let oldClosure: { execute(input: Record<string, unknown>): Promise<unknown> } | undefined;
    const broker = connectors.configureConnectorBroker({
      runtimeRegistry: initialRuntime.registry,
      resolveOwner: async (ownerId) => resolveVerifiedConnectorOwner(ownerId),
      toolRegistration: {
        registerOwnerTools: (_generation, tools) => {
          oldClosure = tools[0] as never;
        },
        unregisterOwnerTools: vi.fn(),
      },
    });
    const sourceRoot = writeConnectorPlugin(
      join(electronMock.userDataPath, 'state-authority-source'),
      'state-authority',
      '1.0.0'
    );
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    await pluginRegistryService.installLocalPackage({ path: sourceRoot });
    await vi.waitFor(() => expect(broker.snapshot().entries[0]?.status).toBe('ready'));
    const ownerId = connectors.getConfiguredConnectorStore()!.snapshot().owners[0]!.ownerId;
    const initialGeneration = connectors.getConfiguredConnectorStore()!.snapshot().owners[0]!
      .ownerGeneration;

    const stopDisable = vi
      .spyOn(broker, 'deactivate')
      .mockRejectedValueOnce(new connectors.ConnectorProcessStopError('registry-written'));
    await expect(pluginRegistryService.setEnabled('state-authority', false)).rejects.toBeInstanceOf(
      connectors.ConnectorProcessStopError
    );
    expect(
      (await pluginRegistryService.list()).plugins.find((plugin) => plugin.id === 'state-authority')
        ?.enabled
    ).toBe(false);
    expect(
      connectors
        .getConfiguredConnectorStore()!
        .snapshot()
        .owners.find((owner) => owner.ownerId === ownerId)?.enabled
    ).toBe(true);
    stopDisable.mockRestore();
    await initialRuntime.registry.shutdown();
    expect(initialRuntime.clients[1]!.close).toHaveBeenCalledTimes(1);
    expect(initialRuntime.transports[1]!.close).toHaveBeenCalledTimes(1);

    connectors.configureConnectorPersistence(electronMock.userDataPath);
    const disabledRuntime = createRuntime('disabled');
    expect(connectors.recoverConfiguredConnectorTransaction(disabledRuntime.registry)).toBe('none');
    await connectUser(disabledRuntime);
    const disabledBroker = connectors.configureConnectorBroker({
      runtimeRegistry: disabledRuntime.registry,
      resolveOwner: async (candidateOwnerId) => resolveVerifiedConnectorOwner(candidateOwnerId),
      toolRegistration: { registerOwnerTools: vi.fn(), unregisterOwnerTools: vi.fn() },
    });
    await disabledBroker.rehydrate();
    expect(
      connectors
        .getConfiguredConnectorStore()!
        .snapshot()
        .owners.find((owner) => owner.ownerId === ownerId)?.enabled
    ).toBe(false);
    expect(disabledRuntime.registry.list('connector')).toHaveLength(0);
    expect(disabledRuntime.registry.list('user-settings')).toHaveLength(1);

    const stopEnable = vi
      .spyOn(disabledBroker, 'stage')
      .mockRejectedValueOnce(new connectors.ConnectorProcessStopError('registry-written'));
    await expect(pluginRegistryService.setEnabled('state-authority', true)).rejects.toBeInstanceOf(
      connectors.ConnectorProcessStopError
    );
    expect(
      (await pluginRegistryService.list()).plugins.find((plugin) => plugin.id === 'state-authority')
        ?.enabled
    ).toBe(true);
    expect(
      connectors
        .getConfiguredConnectorStore()!
        .snapshot()
        .owners.find((owner) => owner.ownerId === ownerId)?.enabled
    ).toBe(false);
    stopEnable.mockRestore();
    await disabledRuntime.registry.shutdown();

    connectors.configureConnectorPersistence(electronMock.userDataPath);
    const enabledRuntime = createRuntime('enabled');
    expect(connectors.recoverConfiguredConnectorTransaction(enabledRuntime.registry)).toBe('none');
    await connectUser(enabledRuntime);
    const enabledBroker = connectors.configureConnectorBroker({
      runtimeRegistry: enabledRuntime.registry,
      resolveOwner: async (candidateOwnerId) => resolveVerifiedConnectorOwner(candidateOwnerId),
      toolRegistration: { registerOwnerTools: vi.fn(), unregisterOwnerTools: vi.fn() },
    });
    await enabledBroker.rehydrate();
    await vi.waitFor(() => expect(enabledBroker.snapshot().entries[0]?.status).toBe('ready'));
    expect(
      connectors
        .getConfiguredConnectorStore()!
        .snapshot()
        .owners.find((owner) => owner.ownerId === ownerId)?.enabled
    ).toBe(true);
    expect(
      connectors.getConfiguredConnectorStore()!.snapshot().owners[0]!.ownerGeneration
    ).toBeGreaterThan(initialGeneration);
    expect(enabledRuntime.registry.list('connector')).toHaveLength(1);
    expect(enabledRuntime.registry.list('user-settings')).toHaveLength(1);
    await expect(oldClosure!.execute({})).resolves.toMatchObject({ isError: true });
  }, 10_000);

  it('rolls registry and account binding back through setEnabled when connector close rejects', async () => {
    const connectors = await import('@electron/modules/connectors');
    const { readAndBackfillRegistry, resolveVerifiedConnectorOwner } =
      await import('@electron/modules/plugins/plugin-registry');
    connectors.configureConnectorPersistence(electronMock.userDataPath);
    const sourceRoot = writeConnectorPlugin(
      join(electronMock.userDataPath, 'disable-account-rollback-source'),
      'disable-account-rollback',
      '1.0.0'
    );
    writeFileSync(
      join(sourceRoot, '.app.json'),
      JSON.stringify({ schemaVersion: 1, apps: [{ id: 'desktop-card' }], hooks: [] })
    );
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    await pluginRegistryService.installLocalPackage({ path: sourceRoot });
    const persisted = readAndBackfillRegistry().persistedRecords.find(
      (record) => record.plugin.id === 'disable-account-rollback' && record.integrity === 'verified'
    );
    const resolved = persisted
      ? resolveVerifiedConnectorOwner(persisted.provenance.ownerId)
      : undefined;
    expect(resolved).toBeDefined();
    const accountStore = connectors.getConfiguredConnectorAccountStore()!;
    const providerAdapter = connectors.createFixedProviderAdapter({
      providerKey: 'lifecycle-fixture',
      resource: 'https://api.lifecycle.test/',
      issuer: 'https://auth.lifecycle.test/',
      requiredScopes: ['profile.read'],
    });
    const appAdapter = new connectors.ConnectorAppAdapterService(accountStore, [
      connectors.createTrustedAppAdapter({
        appKey: 'desktop-card',
        trustedOwner: resolved!,
        provider: providerAdapter,
        lifecycle: 'status-only',
      }),
    ]);
    const account = accountStore.createAccount({
      provider: providerAdapter.definition,
      credentialRef: '67676767-6767-4767-8767-676767676767',
      grantedScopes: providerAdapter.definition.requiredScopes,
      state: 'authorized',
    });
    appAdapter.bindSelectedAccount(resolved!, 'desktop-card', account.accountId);
    let runtimeKey: unknown;
    let ownerGeneration = 0;
    const remove = vi.fn().mockRejectedValueOnce(new Error('transport close rejected'));
    const runtime = {
      upsert: vi.fn(
        async (key: unknown, _config: unknown, options: { ownerGeneration: number }) => {
          runtimeKey = key;
          ownerGeneration = options.ownerGeneration;
        }
      ),
      connect: vi.fn(async () => ({
        key: runtimeKey,
        displayName: 'disable-account-rollback:fixture-server',
        generation: 1,
        ownerGeneration,
        connectionState: 'connected',
        discovery: 'succeeded',
        discoveryGeneration: 1,
        role: 'normal',
        connection: {
          server: {
            name: 'disable-account-rollback:fixture-server',
            config: { type: 'stdio', command: '/redacted' },
            status: 'connected',
            tools: [],
          },
          client: null,
          transport: null,
          status: 'connected',
        },
      })),
      remove,
      observe: vi.fn(() => undefined),
      onChanged: vi.fn(() => () => undefined),
      leaseTool: vi.fn(),
      callLease: vi.fn(),
      agentToolName: vi.fn(),
      revokeOwner: vi.fn(),
      list: vi.fn(() => []),
    };
    const broker = connectors.configureConnectorBroker({
      runtimeRegistry: runtime as never,
      appAdapter,
      resolveOwner: async (ownerId) => resolveVerifiedConnectorOwner(ownerId),
      toolRegistration: { registerOwnerTools: vi.fn(), unregisterOwnerTools: vi.fn() },
    });
    await broker.stage(resolved!);
    await broker.activate(resolved!.ownerId);

    await expect(
      pluginRegistryService.setEnabled('disable-account-rollback', false)
    ).rejects.toThrow('transport close rejected');
    expect(
      (await pluginRegistryService.list()).plugins.find(
        (plugin) => plugin.id === 'disable-account-rollback'
      )?.enabled
    ).toBe(true);
    expect(accountStore.lookupBinding(resolved!, 'desktop-card')).toBeDefined();
  });

  it('keeps a failed disable closed when a concurrent account write defeats binding rollback', async () => {
    const connectors = await import('@electron/modules/connectors');
    const { readAndBackfillRegistry, resolveVerifiedConnectorOwner } =
      await import('@electron/modules/plugins/plugin-registry');
    connectors.configureConnectorPersistence(electronMock.userDataPath);
    const sourceRoot = writeConnectorPlugin(
      join(electronMock.userDataPath, 'disable-account-conflict-source'),
      'disable-account-conflict',
      '1.0.0'
    );
    writeFileSync(
      join(sourceRoot, '.app.json'),
      JSON.stringify({ schemaVersion: 1, apps: [{ id: 'desktop-card' }], hooks: [] })
    );
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    await pluginRegistryService.installLocalPackage({ path: sourceRoot });
    const persisted = readAndBackfillRegistry().persistedRecords.find(
      (record) => record.plugin.id === 'disable-account-conflict' && record.integrity === 'verified'
    );
    const resolved = persisted
      ? resolveVerifiedConnectorOwner(persisted.provenance.ownerId)
      : undefined;
    expect(resolved).toBeDefined();
    const accountStore = connectors.getConfiguredConnectorAccountStore()!;
    const providerAdapter = connectors.createFixedProviderAdapter({
      providerKey: 'conflict-fixture',
      resource: 'https://api.conflict.test/',
      issuer: 'https://auth.conflict.test/',
      requiredScopes: ['profile.read'],
    });
    const appAdapter = new connectors.ConnectorAppAdapterService(accountStore, [
      connectors.createTrustedAppAdapter({
        appKey: 'desktop-card',
        trustedOwner: resolved!,
        provider: providerAdapter,
        lifecycle: 'status-only',
      }),
    ]);
    const account = accountStore.createAccount({
      provider: providerAdapter.definition,
      credentialRef: '68686868-6868-4868-8868-686868686868',
      grantedScopes: providerAdapter.definition.requiredScopes,
      state: 'authorized',
    });
    appAdapter.bindSelectedAccount(resolved!, 'desktop-card', account.accountId);
    let runtimeKey: unknown;
    let ownerGeneration = 0;
    const concurrentCredential = '69696969-6969-4969-8969-696969696969';
    const remove = vi.fn(async () => {
      const concurrentStore = new connectors.ConnectorAccountStore(accountStore.filePath);
      concurrentStore.createAccount({
        provider: providerAdapter.definition,
        credentialRef: concurrentCredential,
        grantedScopes: providerAdapter.definition.requiredScopes,
        state: 'authorized',
      });
      throw new Error(`transport secret ${concurrentCredential}`);
    });
    const runtime = {
      upsert: vi.fn(
        async (key: unknown, _config: unknown, options: { ownerGeneration: number }) => {
          runtimeKey = key;
          ownerGeneration = options.ownerGeneration;
        }
      ),
      connect: vi.fn(async () => ({
        key: runtimeKey,
        displayName: 'disable-account-conflict:fixture-server',
        generation: 1,
        ownerGeneration,
        connectionState: 'connected',
        discovery: 'succeeded',
        discoveryGeneration: 1,
        role: 'normal',
        connection: {
          server: {
            name: 'disable-account-conflict:fixture-server',
            config: { type: 'stdio', command: '/redacted' },
            status: 'connected',
            tools: [],
          },
          client: null,
          transport: null,
          status: 'connected',
        },
      })),
      remove,
      observe: vi.fn(() => undefined),
      onChanged: vi.fn(() => () => undefined),
      leaseTool: vi.fn(),
      callLease: vi.fn(),
      agentToolName: vi.fn(),
      revokeOwner: vi.fn(),
      list: vi.fn(() => []),
    };
    const broker = connectors.configureConnectorBroker({
      runtimeRegistry: runtime as never,
      appAdapter,
      resolveOwner: async (ownerId) => resolveVerifiedConnectorOwner(ownerId),
      toolRegistration: { registerOwnerTools: vi.fn(), unregisterOwnerTools: vi.fn() },
    });
    await broker.stage(resolved!);
    await broker.activate(resolved!.ownerId);

    const rejection = await pluginRegistryService
      .setEnabled('disable-account-conflict', false)
      .catch((error: unknown) => error);
    expect(rejection).toBeInstanceOf(connectors.ConnectorDeactivationRollbackError);
    expect(String(rejection)).not.toContain(concurrentCredential);
    expect(
      (await pluginRegistryService.list()).plugins.find(
        (plugin) => plugin.id === 'disable-account-conflict'
      )?.enabled
    ).toBe(false);
    expect(
      connectors
        .getConfiguredConnectorStore()!
        .snapshot()
        .owners.find((owner) => owner.ownerId === resolved!.ownerId)?.enabled
    ).toBe(false);
    expect(new connectors.ConnectorAccountStore(accountStore.filePath).snapshot().accounts).toEqual(
      expect.arrayContaining([expect.objectContaining({ credentialRef: concurrentCredential })])
    );
    expect(
      new connectors.ConnectorAccountStore(accountStore.filePath).lookupBinding(
        resolved!,
        'desktop-card'
      )
    ).toBeUndefined();
    expect(broker.snapshot().entries.every((entry) => entry.status === 'disabled')).toBe(true);
  });

  it.each(['update', 'remove'] as const)(
    'recovers a %s crash after exact App binding and broker post writes but before journal transition',
    async (operation) => {
      const connectors = await import('@electron/modules/connectors');
      const { readAndBackfillRegistry, resolveVerifiedConnectorOwner } =
        await import('@electron/modules/plugins/plugin-registry');
      connectors.configureConnectorPersistence(electronMock.userDataPath);
      const inertRuntime = {
        upsert: vi.fn(),
        connect: vi.fn(),
        remove: vi.fn(),
        observe: vi.fn(() => undefined),
        onChanged: vi.fn(() => () => undefined),
        leaseTool: vi.fn(),
        callLease: vi.fn(),
        agentToolName: vi.fn(),
        revokeOwner: vi.fn(),
        list: vi.fn(() => []),
      };
      connectors.configureConnectorBroker({
        runtimeRegistry: inertRuntime as never,
        toolRegistration: { registerOwnerTools: vi.fn(), unregisterOwnerTools: vi.fn() },
      });
      const sourceParent = join(electronMock.userDataPath, `intent-${operation}-source`);
      const sourceRoot = writePlugin(sourceParent, `intent-${operation}`, '1.0.0');
      writeFileSync(
        join(sourceRoot, '.app.json'),
        JSON.stringify({ schemaVersion: 1, apps: [{ id: 'desktop-card' }], hooks: [] })
      );
      const { pluginRegistryService } = await import('@electron/modules/plugins/service');
      await pluginRegistryService.installLocalPackage({ path: sourceRoot });
      const persisted = readAndBackfillRegistry().persistedRecords.find(
        (record) => record.plugin.id === `intent-${operation}` && record.integrity === 'verified'
      );
      const previousOwner = persisted
        ? resolveVerifiedConnectorOwner(persisted.provenance.ownerId)
        : undefined;
      expect(previousOwner).toBeDefined();
      const accountStore = connectors.getConfiguredConnectorAccountStore()!;
      const providerAdapter = connectors.createFixedProviderAdapter({
        providerKey: `intent-${operation}`,
        resource: `https://api.${operation}.test/`,
        issuer: `https://auth.${operation}.test/`,
        requiredScopes: ['profile.read'],
      });
      const appAdapter = new connectors.ConnectorAppAdapterService(accountStore, [
        connectors.createTrustedAppAdapter({
          appKey: 'desktop-card',
          trustedOwner: previousOwner!,
          provider: providerAdapter,
          lifecycle: 'status-only',
        }),
      ]);
      const account = accountStore.createAccount({
        provider: providerAdapter.definition,
        credentialRef:
          operation === 'update'
            ? '74747474-7474-4474-8474-747474747474'
            : '75757575-7575-4575-8575-757575757575',
        grantedScopes: providerAdapter.definition.requiredScopes,
        state: 'authorized',
      });
      appAdapter.bindSelectedAccount(previousOwner!, 'desktop-card', account.accountId);
      const appBroker = connectors.configureConnectorBroker({
        runtimeRegistry: inertRuntime as never,
        appAdapter,
        resolveOwner: async (ownerId) => resolveVerifiedConnectorOwner(ownerId),
        toolRegistration: { registerOwnerTools: vi.fn(), unregisterOwnerTools: vi.fn() },
      });
      await appBroker.rehydrate();
      connectors.configureConnectorTransactionFaultInjector((boundary) => {
        if (boundary === 'broker-mutation-applied') {
          throw new connectors.ConnectorProcessStopError(boundary);
        }
      });
      if (operation === 'update') {
        writePlugin(sourceParent, 'intent-update', '2.0.0');
        await expect(
          pluginRegistryService.installLocalPackage({ path: sourceRoot })
        ).rejects.toBeInstanceOf(connectors.ConnectorProcessStopError);
      } else {
        await expect(pluginRegistryService.remove('intent-remove')).rejects.toBeInstanceOf(
          connectors.ConnectorProcessStopError
        );
      }
      connectors.configureConnectorTransactionFaultInjector(undefined);

      const pendingJournal = JSON.parse(
        readFileSync(join(electronMock.userDataPath, 'connector-transaction-v1.json'), 'utf8')
      ) as {
        state: string;
        brokerMutationIntent: {
          expectedPostRecordHashes: { broker: string; bindings: string };
        };
      };
      expect(pendingJournal.state).toBe('registry-written');
      expect(
        connectors
          .getConfiguredConnectorJournal()!
          .hashPath(connectors.getConfiguredConnectorStore()!.filePath)
      ).toBe(pendingJournal.brokerMutationIntent.expectedPostRecordHashes.broker);
      const bindingBackup = JSON.parse(
        readFileSync(
          join(
            electronMock.userDataPath,
            'plugins',
            '.connector-transaction-v1',
            'accounts.previous.json'
          ),
          'utf8'
        )
      ) as { storeVersion: number; bindings: Array<{ ownerId: string }> };
      const expectedBindingPost = {
        ...bindingBackup,
        storeVersion: bindingBackup.storeVersion + 1,
        bindings: bindingBackup.bindings.filter(
          (binding) => binding.ownerId !== previousOwner!.ownerId
        ),
      };
      expect(
        JSON.parse(readFileSync(connectors.getConfiguredConnectorAccountStore()!.filePath, 'utf8'))
      ).toEqual(expectedBindingPost);
      expect(connectors.getConfiguredConnectorJournal()!.hashJsonValue(expectedBindingPost)).toBe(
        pendingJournal.brokerMutationIntent.expectedPostRecordHashes.bindings
      );
      expect(
        connectors
          .getConfiguredConnectorJournal()!
          .hashPath(connectors.getConfiguredConnectorAccountStore()!.filePath)
      ).toBe(pendingJournal.brokerMutationIntent.expectedPostRecordHashes.bindings);

      connectors.configureConnectorPersistence(electronMock.userDataPath);
      expect(connectors.recoverConfiguredConnectorTransaction(inertRuntime)).toBe('rolled-back');
      expect(
        (await pluginRegistryService.list()).plugins.find(
          (plugin) => plugin.id === `intent-${operation}`
        )
      ).toMatchObject({ version: '1.0.0' });
      expect(
        connectors
          .getConfiguredConnectorAccountStore()!
          .lookupBinding(previousOwner!, 'desktop-card')
      ).toBeDefined();
      expect(
        connectors
          .getConfiguredConnectorStore()!
          .snapshot()
          .owners.some((owner) => owner.ownerId === previousOwner!.ownerId)
      ).toBe(true);
    }
  );

  it('recovers a no-binding install crash after broker post but before journal transition', async () => {
    const connectors = await import('@electron/modules/connectors');
    connectors.configureConnectorPersistence(electronMock.userDataPath);
    const inertRuntime = {
      upsert: vi.fn(),
      connect: vi.fn(),
      remove: vi.fn(),
      observe: vi.fn(() => undefined),
      onChanged: vi.fn(() => () => undefined),
      leaseTool: vi.fn(),
      callLease: vi.fn(),
      agentToolName: vi.fn(),
      revokeOwner: vi.fn(),
      list: vi.fn(() => []),
    };
    connectors.configureConnectorBroker({
      runtimeRegistry: inertRuntime as never,
      toolRegistration: { registerOwnerTools: vi.fn(), unregisterOwnerTools: vi.fn() },
    });
    const sourceRoot = writePlugin(
      join(electronMock.userDataPath, 'intent-install-source'),
      'intent-install',
      '1.0.0'
    );
    writeFileSync(
      join(sourceRoot, '.app.json'),
      JSON.stringify({ schemaVersion: 1, apps: [{ id: 'desktop-card' }], hooks: [] })
    );
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    connectors.configureConnectorTransactionFaultInjector((boundary) => {
      if (boundary === 'broker-mutation-applied') {
        throw new connectors.ConnectorProcessStopError(boundary);
      }
    });

    await expect(
      pluginRegistryService.installLocalPackage({ path: sourceRoot })
    ).rejects.toBeInstanceOf(connectors.ConnectorProcessStopError);
    connectors.configureConnectorTransactionFaultInjector(undefined);
    const pendingJournal = JSON.parse(
      readFileSync(join(electronMock.userDataPath, 'connector-transaction-v1.json'), 'utf8')
    ) as {
      state: string;
      brokerMutationIntent: {
        next?: { ownerId: string; ownerGeneration: number; recordHash: string };
        expectedPostStoreVersions: { bindings: number };
        expectedPostRecordHashes: { bindings: string };
      };
    };
    expect(pendingJournal).toMatchObject({
      state: 'registry-written',
      brokerMutationIntent: {
        next: expect.objectContaining({
          ownerId: expect.stringMatching(/^owner_[a-f0-9]{64}$/),
          ownerGeneration: expect.any(Number),
          recordHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        }),
        expectedPostStoreVersions: { bindings: 0 },
        expectedPostRecordHashes: { bindings: 'absent' },
      },
    });

    connectors.configureConnectorPersistence(electronMock.userDataPath);
    expect(connectors.recoverConfiguredConnectorTransaction(inertRuntime)).toBe('rolled-back');
    expect(
      (await pluginRegistryService.list()).plugins.some((plugin) => plugin.id === 'intent-install')
    ).toBe(false);
    expect(connectors.getConfiguredConnectorStore()!.snapshot().owners).toEqual([]);
    expect(existsSync(join(electronMock.userDataPath, 'connector-accounts.json'))).toBe(false);
  });

  it('updates a marketplace install from its recorded source and preserves the old version on failure', async () => {
    const marketplaceRoot = join(electronMock.userDataPath, 'update-marketplace');
    const sourceRoot = writePlugin(marketplaceRoot, 'update-plugin', '1.0.0');
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    const source = (
      await pluginRegistryService.addMarketplaceSource({ source: marketplaceRoot })
    ).find((candidate) => candidate.source === marketplaceRoot);
    const installed = await pluginRegistryService.installFromMarketplace('update-plugin');
    expect(installed.plugins.find((plugin) => plugin.id === 'update-plugin')).toMatchObject({
      version: '1.0.0',
      marketplaceSourceId: source?.id,
    });
    await pluginRegistryService.setEnabled('update-plugin', false);

    const overridingMarketplace = join(electronMock.userDataPath, 'overriding-update-marketplace');
    writePlugin(overridingMarketplace, 'update-plugin', '99.0.0');
    await pluginRegistryService.addMarketplaceSource({ source: overridingMarketplace });
    expect(
      (await pluginRegistryService.listMarketplace()).find(
        (plugin) => plugin.id === 'update-plugin'
      )
    ).toMatchObject({
      sourceId: source?.id,
      version: '1.0.0',
      installed: true,
    });

    const updateFromMarketplace = (
      pluginRegistryService as typeof pluginRegistryService & {
        updateFromMarketplace?: (
          pluginId: string
        ) => ReturnType<typeof pluginRegistryService.installFromMarketplace>;
      }
    ).updateFromMarketplace;
    expect(typeof updateFromMarketplace).toBe('function');
    if (!updateFromMarketplace) return;

    writePlugin(marketplaceRoot, 'update-plugin', '2.0.0');
    const updated = await updateFromMarketplace('update-plugin');
    expect(updated.plugins.find((plugin) => plugin.id === 'update-plugin')).toMatchObject({
      version: '2.0.0',
      marketplaceSourceId: source?.id,
      enabled: false,
    });

    writeFileSync(join(sourceRoot, '.codex-plugin', 'plugin.json'), '{ invalid json');
    await expect(updateFromMarketplace('update-plugin')).rejects.toThrow();
    const afterFailure = await pluginRegistryService.list();
    expect(afterFailure.plugins.find((plugin) => plugin.id === 'update-plugin')).toMatchObject({
      version: '2.0.0',
      status: 'available',
      enabled: false,
    });

    await pluginRegistryService.remove('update-plugin');
    expect(
      (await pluginRegistryService.listMarketplace()).find(
        (plugin) => plugin.id === 'update-plugin'
      )
    ).toMatchObject({
      installed: false,
    });
  });

  it.each([
    'prepared',
    'package-swapped',
    'registry-written',
    'broker-mutation-applied',
    'broker-written',
    'bindings-written',
    'committed',
    'cleanup-complete',
  ] as const)('recovers a connector update after a process stop at %s', async (stopState) => {
    const connectors = await import('@electron/modules/connectors');
    const { McpRuntimeRegistry } = await import('@electron/modules/mcp/runtime-registry');
    const { resolveVerifiedConnectorOwner } =
      await import('@electron/modules/plugins/plugin-registry');
    connectors.configureConnectorPersistence(electronMock.userDataPath);
    const oldClients: Array<{
      close: ReturnType<typeof vi.fn>;
      connect: ReturnType<typeof vi.fn>;
      request: ReturnType<typeof vi.fn>;
      onclose?: () => void;
      onerror?: (error: Error) => void;
    }> = [];
    const oldTransports: Array<{
      start: ReturnType<typeof vi.fn>;
      close: ReturnType<typeof vi.fn>;
    }> = [];
    const oldRuntimeRegistry = new McpRuntimeRegistry({
      createClient: () => {
        const label = `runtime-${oldClients.length}`;
        const client = {
          close: vi.fn(async () => undefined),
          connect: vi.fn(async (transport: { start?: () => Promise<void> }) => {
            await transport.start?.();
          }),
          request: vi.fn(async (request: { method: string }) =>
            request.method === 'tools/list'
              ? { tools: [{ name: 'search', inputSchema: { type: 'object' } }] }
              : { content: [{ type: 'text', text: label }] }
          ),
          onclose: undefined,
          onerror: undefined,
        };
        oldClients.push(client);
        return client as never;
      },
      createTransport: () => {
        const transport = {
          start: vi.fn(async () => undefined),
          close: vi.fn(async () => undefined),
        };
        oldTransports.push(transport);
        return transport as never;
      },
      maxReconnectAttempts: 0,
    });
    const userKey = { sourceKind: 'user-settings' as const, sourceId: 'durable-same-name-user' };
    await oldRuntimeRegistry.upsert(userKey, {
      type: 'stdio',
      command: '/fixture/user-mcp',
      args: [],
    });
    await oldRuntimeRegistry.connect(userKey);
    const registered = new Map<
      number,
      Array<{ execute(input: Record<string, unknown>): Promise<unknown> }>
    >();
    const broker = connectors.configureConnectorBroker({
      runtimeRegistry: oldRuntimeRegistry,
      resolveOwner: async (ownerId) => resolveVerifiedConnectorOwner(ownerId),
      toolRegistration: {
        registerOwnerTools: (generation, tools) => registered.set(generation, tools as never),
        unregisterOwnerTools: (generation) => registered.delete(generation),
      },
    });
    const sourceRoot = writeConnectorPlugin(
      join(electronMock.userDataPath, 'connector-sources'),
      'durable-connector',
      '1.0.0'
    );
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    await pluginRegistryService.installLocalPackage({ path: sourceRoot });
    await vi.waitFor(() => expect(broker.snapshot().entries[0]?.status).toBe('ready'));
    const oldClosure = [...registered.values()].flat()[0]!;
    const initialGeneration = connectors.getConfiguredConnectorStore()!.snapshot().owners[0]!
      .ownerGeneration;
    writeConnectorPlugin(
      join(electronMock.userDataPath, 'connector-sources'),
      'durable-connector',
      '2.0.0'
    );
    connectors.configureConnectorTransactionFaultInjector((state) => {
      if (state === stopState) throw new connectors.ConnectorProcessStopError(state);
    });

    await expect(
      pluginRegistryService.installLocalPackage({ path: sourceRoot })
    ).rejects.toBeInstanceOf(connectors.ConnectorProcessStopError);
    expect(existsSync(join(electronMock.userDataPath, 'connector-transaction-v1.json'))).toBe(true);

    connectors.configureConnectorTransactionFaultInjector(undefined);
    await oldRuntimeRegistry.shutdown();
    expect(oldClients[1]!.close).toHaveBeenCalledTimes(1);
    expect(oldTransports[1]!.close).toHaveBeenCalledTimes(1);

    const freshClients: Array<{
      close: ReturnType<typeof vi.fn>;
      connect: ReturnType<typeof vi.fn>;
      request: ReturnType<typeof vi.fn>;
      onclose?: () => void;
      onerror?: (error: Error) => void;
    }> = [];
    const freshTransports: Array<{
      start: ReturnType<typeof vi.fn>;
      close: ReturnType<typeof vi.fn>;
    }> = [];
    const freshRuntimeRegistry = new McpRuntimeRegistry({
      createClient: () => {
        const client = {
          close: vi.fn(async () => undefined),
          connect: vi.fn(async (transport: { start?: () => Promise<void> }) => {
            await transport.start?.();
          }),
          request: vi.fn(async (request: { method: string }) =>
            request.method === 'tools/list'
              ? { tools: [{ name: 'search', inputSchema: { type: 'object' } }] }
              : { content: [{ type: 'text', text: 'fresh' }] }
          ),
          onclose: undefined,
          onerror: undefined,
        };
        freshClients.push(client);
        return client as never;
      },
      createTransport: () => {
        const transport = {
          start: vi.fn(async () => undefined),
          close: vi.fn(async () => undefined),
        };
        freshTransports.push(transport);
        return transport as never;
      },
      maxReconnectAttempts: 0,
    });
    connectors.configureConnectorPersistence(electronMock.userDataPath);
    const outcome = connectors.recoverConfiguredConnectorTransaction(freshRuntimeRegistry);
    await freshRuntimeRegistry.upsert(userKey, {
      type: 'stdio',
      command: '/fixture/user-mcp',
      args: [],
    });
    await freshRuntimeRegistry.connect(userKey);
    const freshRegistered = new Map<
      number,
      Array<{ execute(input: Record<string, unknown>): Promise<unknown> }>
    >();
    const freshBroker = connectors.configureConnectorBroker({
      runtimeRegistry: freshRuntimeRegistry,
      resolveOwner: async (ownerId) => resolveVerifiedConnectorOwner(ownerId),
      toolRegistration: {
        registerOwnerTools: (generation, tools) => freshRegistered.set(generation, tools as never),
        unregisterOwnerTools: (generation) => freshRegistered.delete(generation),
      },
    });
    const expectedVersion =
      stopState === 'committed' || stopState === 'cleanup-complete' ? '2.0.0' : '1.0.0';
    expect(outcome).toBe(expectedVersion === '2.0.0' ? 'committed' : 'rolled-back');
    expect(
      (await pluginRegistryService.list()).plugins.find(
        (plugin) => plugin.id === 'durable-connector'
      )
    ).toMatchObject({ version: expectedVersion });
    expect(connectors.getConfiguredConnectorStore()?.snapshot().owners).toHaveLength(1);
    await freshBroker.rehydrate();
    await vi.waitFor(() => expect(freshBroker.snapshot().entries[0]?.status).toBe('ready'));
    expect(
      connectors.getConfiguredConnectorStore()!.snapshot().owners[0]!.ownerGeneration
    ).toBeGreaterThan(initialGeneration);
    await expect(oldClosure.execute({})).resolves.toMatchObject({ isError: true });
    expect(freshRuntimeRegistry.list('connector')).toHaveLength(1);
    expect(freshRuntimeRegistry.list('user-settings')).toHaveLength(1);
    expect(freshClients[0]!.close).not.toHaveBeenCalled();
    expect(existsSync(join(electronMock.userDataPath, 'connector-transaction-v1.json'))).toBe(
      false
    );
  });

  it('runs install, update, and remove recovery through fresh production runtimes', async () => {
    const connectors = await import('@electron/modules/connectors');
    const { McpRuntimeRegistry } = await import('@electron/modules/mcp/runtime-registry');
    const { resolveVerifiedConnectorOwner } =
      await import('@electron/modules/plugins/plugin-registry');
    const createRuntime = (label: string) => {
      const clients: Array<{ close: ReturnType<typeof vi.fn> }> = [];
      const transports: Array<{
        start: ReturnType<typeof vi.fn>;
        close: ReturnType<typeof vi.fn>;
      }> = [];
      const registry = new McpRuntimeRegistry({
        createClient: () => {
          const client = {
            close: vi.fn(async () => undefined),
            connect: vi.fn(async (transport: { start?: () => Promise<void> }) => {
              await transport.start?.();
            }),
            request: vi.fn(async (request: { method: string }) =>
              request.method === 'tools/list'
                ? { tools: [{ name: 'search', inputSchema: { type: 'object' } }] }
                : { content: [{ type: 'text', text: label }] }
            ),
            onclose: undefined,
            onerror: undefined,
          };
          clients.push(client);
          return client as never;
        },
        createTransport: () => {
          const transport = {
            start: vi.fn(async () => undefined),
            close: vi.fn(async () => undefined),
          };
          transports.push(transport);
          return transport as never;
        },
        maxReconnectAttempts: 0,
      });
      return { registry, clients, transports };
    };
    const userKey = { sourceKind: 'user-settings' as const, sourceId: 'same-name-user' };
    const connectUser = async (runtime: ReturnType<typeof createRuntime>) => {
      await runtime.registry.upsert(userKey, {
        type: 'stdio',
        command: '/fixture/user-mcp',
        args: [],
      });
      await runtime.registry.connect(userKey);
    };
    const configureBroker = (
      runtime: ReturnType<typeof createRuntime>,
      registered: Map<number, Array<{ execute(input: Record<string, unknown>): Promise<unknown> }>>
    ) =>
      connectors.configureConnectorBroker({
        runtimeRegistry: runtime.registry,
        resolveOwner: async (ownerId) => resolveVerifiedConnectorOwner(ownerId),
        toolRegistration: {
          registerOwnerTools: (generation, tools) => registered.set(generation, tools as never),
          unregisterOwnerTools: (generation) => registered.delete(generation),
        },
      });

    connectors.configureConnectorPersistence(electronMock.userDataPath);
    const preInstallRuntime = createRuntime('pre-install');
    await connectUser(preInstallRuntime);
    const preInstallRegistered = new Map<
      number,
      Array<{ execute(input: Record<string, unknown>): Promise<unknown> }>
    >();
    configureBroker(preInstallRuntime, preInstallRegistered);
    const sourceRoot = writeConnectorPlugin(
      join(electronMock.userDataPath, 'real-runtime-source'),
      'real-runtime',
      '1.0.0'
    );
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    connectors.configureConnectorTransactionFaultInjector((state) => {
      if (state === 'committed') throw new connectors.ConnectorProcessStopError(state);
    });
    await expect(
      pluginRegistryService.installLocalPackage({ path: sourceRoot })
    ).rejects.toBeInstanceOf(connectors.ConnectorProcessStopError);
    connectors.configureConnectorTransactionFaultInjector(undefined);
    await preInstallRuntime.registry.shutdown();

    connectors.configureConnectorPersistence(electronMock.userDataPath);
    const installedRuntime = createRuntime('installed');
    expect(connectors.recoverConfiguredConnectorTransaction(installedRuntime.registry)).toBe(
      'committed'
    );
    await connectUser(installedRuntime);
    const installedRegistered = new Map<
      number,
      Array<{ execute(input: Record<string, unknown>): Promise<unknown> }>
    >();
    const installedBroker = configureBroker(installedRuntime, installedRegistered);
    await installedBroker.rehydrate();
    await vi.waitFor(() => expect(installedBroker.snapshot().entries[0]?.status).toBe('ready'));
    const v1Generation = connectors.getConfiguredConnectorStore()!.snapshot().owners[0]!
      .ownerGeneration;
    const v1Closure = installedRegistered.get(v1Generation)![0]!;
    await expect(v1Closure.execute({})).resolves.toBe('installed');

    writeConnectorPlugin(
      join(electronMock.userDataPath, 'real-runtime-source'),
      'real-runtime',
      '2.0.0'
    );
    await pluginRegistryService.installLocalPackage({ path: sourceRoot });
    await vi.waitFor(() => expect(installedBroker.snapshot().entries[0]?.status).toBe('ready'));
    const v2Generation = connectors.getConfiguredConnectorStore()!.snapshot().owners[0]!
      .ownerGeneration;
    const v2Closure = installedRegistered.get(v2Generation)![0]!;
    expect(v2Generation).toBeGreaterThan(v1Generation);
    await expect(v1Closure.execute({})).resolves.toMatchObject({ isError: true });
    expect(installedRuntime.clients[1]!.close).toHaveBeenCalledTimes(1);
    expect(installedRuntime.transports[1]!.close).toHaveBeenCalledTimes(1);

    connectors.configureConnectorTransactionFaultInjector((state) => {
      if (state === 'broker-written') throw new connectors.ConnectorProcessStopError(state);
    });
    await expect(pluginRegistryService.remove('real-runtime')).rejects.toBeInstanceOf(
      connectors.ConnectorProcessStopError
    );
    connectors.configureConnectorTransactionFaultInjector(undefined);
    expect(installedRuntime.clients[2]!.close).toHaveBeenCalledTimes(1);
    expect(installedRuntime.transports[2]!.close).toHaveBeenCalledTimes(1);
    await installedRuntime.registry.shutdown();

    connectors.configureConnectorPersistence(electronMock.userDataPath);
    const recoveredRuntime = createRuntime('recovered');
    expect(connectors.recoverConfiguredConnectorTransaction(recoveredRuntime.registry)).toBe(
      'rolled-back'
    );
    await connectUser(recoveredRuntime);
    const recoveredRegistered = new Map<
      number,
      Array<{ execute(input: Record<string, unknown>): Promise<unknown> }>
    >();
    const recoveredBroker = configureBroker(recoveredRuntime, recoveredRegistered);
    await recoveredBroker.rehydrate();
    await vi.waitFor(() => expect(recoveredBroker.snapshot().entries[0]?.status).toBe('ready'));
    await expect(v2Closure.execute({})).resolves.toMatchObject({ isError: true });
    expect(
      (await pluginRegistryService.list()).plugins.find((plugin) => plugin.id === 'real-runtime')
    ).toMatchObject({ version: '2.0.0' });
    expect(recoveredRuntime.registry.list('user-settings')).toHaveLength(1);
    expect(recoveredRuntime.registry.list('connector')).toHaveLength(1);

    await pluginRegistryService.remove('real-runtime');
    expect(recoveredRuntime.registry.list('connector')).toHaveLength(0);
    expect(recoveredRuntime.registry.list('user-settings')).toHaveLength(1);
    expect(recoveredRuntime.clients[1]!.close).toHaveBeenCalledTimes(1);
    expect(recoveredRuntime.transports[1]!.close).toHaveBeenCalledTimes(1);
    expect(recoveredRuntime.clients[0]!.close).not.toHaveBeenCalled();
    expect(existsSync(join(electronMock.userDataPath, 'plugins', 'real-runtime'))).toBe(false);
  });

  it('discovers nested official marketplace entries and blocks packages that need adapters', async () => {
    const marketplaceRoot = join(electronMock.userDataPath, 'official-layout');
    writePlugin(join(marketplaceRoot, 'plugins'), 'skills-only', '1.0.0');
    const adapterRoot = writePlugin(join(marketplaceRoot, 'plugins'), 'connector-plugin', '1.0.0');
    const executableRoot = writePlugin(join(marketplaceRoot, 'plugins'), 'agent-plugin', '1.0.0');
    const adapterManifestPath = join(adapterRoot, '.codex-plugin', 'plugin.json');
    const adapterManifest = JSON.parse(readFileSync(adapterManifestPath, 'utf8')) as Record<
      string,
      unknown
    >;
    writeFileSync(
      adapterManifestPath,
      JSON.stringify({ ...adapterManifest, apps: './.app.json', mcpServers: './.mcp.json' })
    );
    const executableManifestPath = join(executableRoot, '.codex-plugin', 'plugin.json');
    const executableManifest = JSON.parse(readFileSync(executableManifestPath, 'utf8')) as Record<
      string,
      unknown
    >;
    writeFileSync(
      executableManifestPath,
      JSON.stringify({
        ...executableManifest,
        agents: './agents',
        commands: './commands',
        hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: './hook.sh' }] }] },
        experimentalRuntime: './runtime.js',
      })
    );
    mkdirSync(join(marketplaceRoot, '.agents', 'plugins'), { recursive: true });
    writeFileSync(
      join(marketplaceRoot, '.agents', 'plugins', 'marketplace.json'),
      JSON.stringify({
        name: 'official-fixture',
        plugins: [
          { name: 'skills-only', source: { source: 'local', path: './plugins/skills-only' } },
          {
            name: 'connector-plugin',
            source: { source: 'local', path: './plugins/connector-plugin' },
          },
          {
            name: 'agent-plugin',
            source: { source: 'local', path: './plugins/agent-plugin' },
          },
          { name: 'escape', source: { source: 'local', path: '../outside-marketplace' } },
        ],
      })
    );
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    const source = (
      await pluginRegistryService.addMarketplaceSource({ source: marketplaceRoot })
    ).find((candidate) => candidate.source === marketplaceRoot);

    expect(source?.pluginCount).toBe(3);
    const marketplace = await pluginRegistryService.listMarketplace();
    expect(marketplace.find((plugin) => plugin.id === 'skills-only')).toMatchObject({
      sourceId: source?.id,
      installation: 'AVAILABLE',
      compatibility: 'supported',
    });
    expect(marketplace.find((plugin) => plugin.id === 'connector-plugin')).toMatchObject({
      sourceId: source?.id,
      installation: 'NOT_AVAILABLE',
      compatibility: 'needs-adapter',
      unsupportedCapabilities: expect.arrayContaining(['apps', 'mcpServers']),
    });
    expect(marketplace.find((plugin) => plugin.id === 'agent-plugin')).toMatchObject({
      installation: 'NOT_AVAILABLE',
      compatibility: 'needs-adapter',
      unsupportedCapabilities: expect.arrayContaining([
        'agents',
        'commands',
        'hooks',
        'unknown:experimentalRuntime',
      ]),
    });
    expect(marketplace.find((plugin) => plugin.id === 'escape')).toBeUndefined();
    const { registerPluginRegistryIpc } = await import('@electron/modules/plugins/ipc');
    registerPluginRegistryIpc();
    await expect(
      electronMock.ipcHandlers.get('plugins:install-marketplace')?.(
        mainWindowEvent,
        'connector-plugin'
      )
    ).resolves.toEqual({
      ok: false,
      code: 'plugin_operation_failed',
      error: 'Plugin operation failed.',
    });
    expect(
      (await pluginRegistryService.list()).plugins.find(
        (plugin) => plugin.id === 'connector-plugin'
      )
    ).toBeUndefined();
    await expect(pluginRegistryService.installFromMarketplace('connector-plugin')).rejects.toThrow(
      'requires Oria adapters'
    );
    await expect(
      pluginRegistryService.installFromMarketplace('skills-only')
    ).resolves.toMatchObject({
      plugins: expect.arrayContaining([expect.objectContaining({ id: 'skills-only' })]),
    });
  });

  it('honors sparse paths when adding a Git marketplace source', async () => {
    const repository = join(electronMock.userDataPath, 'sparse-source.git');
    mkdirSync(repository, { recursive: true });
    runGit(['init'], repository);
    runGit(['config', 'user.email', 'newcc-test@example.invalid'], repository);
    runGit(['config', 'user.name', 'NewCC Test'], repository);
    writePlugin(join(repository, 'plugins'), 'selected-plugin', '1.0.0');
    writePlugin(join(repository, 'plugins'), 'skipped-plugin', '1.0.0');
    mkdirSync(join(repository, '.agents', 'plugins'), { recursive: true });
    writeFileSync(
      join(repository, '.agents', 'plugins', 'marketplace.json'),
      JSON.stringify({
        plugins: [
          {
            name: 'selected-plugin',
            source: { source: 'local', path: './plugins/selected-plugin' },
          },
          {
            name: 'skipped-plugin',
            source: { source: 'local', path: './plugins/skipped-plugin' },
          },
        ],
      })
    );
    runGit(['add', '.'], repository);
    runGit(['commit', '-m', 'fixture'], repository);

    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    const source = (
      await pluginRegistryService.addMarketplaceSource({
        source: pathToFileURL(repository).href,
        sparsePaths: 'plugins/selected-plugin',
      })
    ).find((candidate) => candidate.source === pathToFileURL(repository).href);

    expect(source).toMatchObject({ pluginCount: 1, sparsePaths: 'plugins/selected-plugin' });
    expect(
      (await pluginRegistryService.listMarketplace()).find(
        (plugin) => plugin.id === 'selected-plugin'
      )
    ).toBeDefined();
    expect(
      (await pluginRegistryService.listMarketplace()).find(
        (plugin) => plugin.id === 'skipped-plugin'
      )
    ).toBeUndefined();
    expect(existsSync(join(source!.localPath!, 'plugins', 'skipped-plugin'))).toBe(false);

    const allSources = await pluginRegistryService.addMarketplaceSource({
      source: pathToFileURL(repository).href,
      sparsePaths: 'plugins/skipped-plugin',
    });
    const skippedSource = allSources.find(
      (candidate) => candidate.sparsePaths === 'plugins/skipped-plugin'
    );
    expect(skippedSource).toMatchObject({ pluginCount: 1 });
    expect(skippedSource?.id).not.toBe(source?.id);
    expect(skippedSource?.localPath).not.toBe(source?.localPath);
    expect(
      allSources.filter((candidate) => candidate.source === pathToFileURL(repository).href)
    ).toHaveLength(2);
  });

  it('rejects a managed marketplace clone whose origin no longer matches its source', async () => {
    const originalRepository = join(electronMock.userDataPath, 'origin-source.git');
    const replacementRepository = join(electronMock.userDataPath, 'replacement-source.git');
    for (const [repository, pluginId] of [
      [originalRepository, 'origin-plugin'],
      [replacementRepository, 'replacement-plugin'],
    ] as const) {
      mkdirSync(repository, { recursive: true });
      runGit(['init'], repository);
      runGit(['config', 'user.email', 'newcc-test@example.invalid'], repository);
      runGit(['config', 'user.name', 'NewCC Test'], repository);
      writePlugin(join(repository, 'plugins'), pluginId, '1.0.0');
      runGit(['add', '.'], repository);
      runGit(['commit', '-m', 'fixture'], repository);
    }
    const originalUrl = pathToFileURL(originalRepository).href;
    const replacementUrl = pathToFileURL(replacementRepository).href;
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    const source = (await pluginRegistryService.addMarketplaceSource({ source: originalUrl })).find(
      (candidate) => candidate.source === originalUrl
    );
    expect(source?.localPath).toBeTruthy();
    const headBeforeHijack = readGit(['rev-parse', 'HEAD'], source!.localPath!);
    runGit(['remote', 'set-url', 'origin', replacementUrl], source!.localPath!);

    await expect(pluginRegistryService.refreshMarketplaceSource(source!.id)).rejects.toThrow(
      /origin/i
    );
    expect(readGit(['rev-parse', 'HEAD'], source!.localPath!)).toBe(headBeforeHijack);
    expect(readGit(['remote', 'get-url', 'origin'], source!.localPath!)).toBe(replacementUrl);
  });

  it('rejects cloning when the managed marketplace root is a link without external writes', async () => {
    const fixture = createGitMarketplaceFixture('linked-marketplace-add');
    const externalRoot = join(electronMock.cacheRoot, 'external-marketplace-add');
    mkdirSync(externalRoot, { recursive: true });
    writeFileSync(join(externalRoot, 'sentinel.txt'), 'external add sentinel');
    const before = snapshotTree(externalRoot);
    symlinkSync(
      externalRoot,
      join(electronMock.userDataPath, 'plugin-marketplaces'),
      process.platform === 'win32' ? 'junction' : 'dir'
    );
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');

    await expect(
      pluginRegistryService.addMarketplaceSource({ source: fixture.url })
    ).rejects.toBeInstanceOf(Error);

    expect(snapshotTree(externalRoot)).toEqual(before);
    expect(existsSync(join(electronMock.userDataPath, 'plugins.json'))).toBe(false);
  });

  it('rejects refreshing when the managed marketplace root is a link without external writes', async () => {
    const fixture = createGitMarketplaceFixture('linked-marketplace-refresh');
    const sourceId = 'linked-marketplace-refresh-source';
    const externalRoot = join(electronMock.cacheRoot, 'external-marketplace-refresh');
    const externalClone = join(externalRoot, sourceId);
    mkdirSync(externalRoot, { recursive: true });
    writeFileSync(join(externalRoot, 'sentinel.txt'), 'external refresh sentinel');
    runGit(['clone', fixture.url, externalClone]);
    const logicalClone = join(electronMock.userDataPath, 'plugin-marketplaces', sourceId);
    symlinkSync(
      externalRoot,
      join(electronMock.userDataPath, 'plugin-marketplaces'),
      process.platform === 'win32' ? 'junction' : 'dir'
    );
    writeGitMarketplaceRegistry(sourceId, fixture.url, logicalClone);
    const before = snapshotTree(externalRoot);
    const registryBefore = readFileSync(join(electronMock.userDataPath, 'plugins.json'), 'utf8');
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');

    await expect(pluginRegistryService.refreshMarketplaceSource(sourceId)).rejects.toBeInstanceOf(
      Error
    );

    expect(snapshotTree(externalRoot)).toEqual(before);
    expect(readFileSync(join(electronMock.userDataPath, 'plugins.json'), 'utf8')).toBe(
      registryBefore
    );
  });

  it('rejects removal when the managed marketplace root is a link without external deletes', async () => {
    const fixture = createGitMarketplaceFixture('linked-marketplace-remove');
    const sourceId = 'linked-marketplace-remove-source';
    const externalRoot = join(electronMock.cacheRoot, 'external-marketplace-remove');
    const externalClone = join(externalRoot, sourceId);
    mkdirSync(externalRoot, { recursive: true });
    writeFileSync(join(externalRoot, 'sentinel.txt'), 'external remove sentinel');
    runGit(['clone', fixture.url, externalClone]);
    const logicalClone = join(electronMock.userDataPath, 'plugin-marketplaces', sourceId);
    symlinkSync(
      externalRoot,
      join(electronMock.userDataPath, 'plugin-marketplaces'),
      process.platform === 'win32' ? 'junction' : 'dir'
    );
    writeGitMarketplaceRegistry(sourceId, fixture.url, logicalClone);
    const before = snapshotTree(externalRoot);
    const registryBefore = readFileSync(join(electronMock.userDataPath, 'plugins.json'), 'utf8');
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');

    await expect(pluginRegistryService.removeMarketplaceSource(sourceId)).rejects.toBeInstanceOf(
      Error
    );

    expect(snapshotTree(externalRoot)).toEqual(before);
    expect(readFileSync(join(electronMock.userDataPath, 'plugins.json'), 'utf8')).toBe(
      registryBefore
    );
  });
});
