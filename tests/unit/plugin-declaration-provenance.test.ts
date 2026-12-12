import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CuaDriverPermissionStatus } from '@electron/modules/computer-use/cua-driver-runtime';

const harness = vi.hoisted(() => {
  const tempRoot = process.env.RUNNER_TEMP ?? process.env.TEMP ?? process.env.TMPDIR ?? '/tmp';
  return {
    tempRoot,
    userDataPath: `${tempRoot}/newcc-plugin-provenance-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}`,
    bundledRoot: `${tempRoot}/newcc-plugin-provenance-bundled-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}`,
  };
});

const toolRegistry = vi.hoisted(() => ({
  setPluginCapabilities: vi.fn(),
  setPluginPath: vi.fn(),
  removePluginPath: vi.fn(),
}));

const missingRuntimePermissions = {
  accessibility: 'unknown',
  screenRecording: 'unknown',
  unknownReason: 'runtime-unavailable',
} satisfies CuaDriverPermissionStatus;

const ipcHandlers = vi.hoisted(
  () => new Map<string, (...args: unknown[]) => unknown | Promise<unknown>>()
);

vi.mock('electron', () => ({
  app: {
    getPath: () => harness.userDataPath,
    getAppPath: () => join(harness.userDataPath, 'app'),
  },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      ipcHandlers.set(channel, handler);
    }),
  },
  BrowserWindow: { fromWebContents: vi.fn() },
  dialog: { showOpenDialog: vi.fn() },
}));

vi.mock('@electron/modules/tool-registry', () => ({ toolRegistryService: toolRegistry }));
vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: (id: number) => (id === 7 ? { type: 'main' } : undefined),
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

function mcpDeclaration(extraWhitespace = false): string {
  const value = {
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
        requiredComponents: ['account-basic'],
      },
    ],
  };
  return extraWhitespace ? JSON.stringify(value, null, 2) : JSON.stringify(value);
}

function writePackage(root: string, id: string, options: { declaration?: boolean } = {}): string {
  const pluginRoot = join(root, id);
  mkdirSync(join(pluginRoot, '.codex-plugin'), { recursive: true });
  writeFileSync(
    join(pluginRoot, '.codex-plugin', 'plugin.json'),
    JSON.stringify({
      name: id,
      version: '1.0.0',
      skills: './skills',
      ...(options.declaration ? { mcpServers: { fixture: {} } } : {}),
    })
  );
  mkdirSync(join(pluginRoot, 'skills', 'example'), { recursive: true });
  writeFileSync(join(pluginRoot, 'skills', 'example', 'SKILL.md'), '# Example\n\nSafe fixture.\n');
  if (options.declaration) {
    mkdirSync(join(pluginRoot, 'bin'), { recursive: true });
    writeFileSync(join(pluginRoot, 'bin', 'server'), '#!/bin/sh\nexit 0\n');
    chmodSync(join(pluginRoot, 'bin', 'server'), 0o755);
    writeFileSync(join(pluginRoot, '.mcp.json'), mcpDeclaration());
  }
  return pluginRoot;
}

function legacyPlugin(id: string, path: string) {
  return {
    id,
    name: id,
    description: 'Legacy Skill package.',
    source: 'local' as const,
    enabled: true,
    status: 'available' as const,
    path,
    version: '1.0.0',
    updatedAt: new Date(0).toISOString(),
  };
}

function writeLegacyRegistry(id: string, path: string): string {
  const filePath = join(harness.userDataPath, 'plugins.json');
  writeFileSync(
    filePath,
    JSON.stringify({ plugins: [legacyPlugin(id, path)], marketplaceSources: [] }, null, 2)
  );
  return filePath;
}

function forbiddenKey(value: unknown): string | undefined {
  const blocked = new Set([
    'ownerId',
    'packageDigest',
    'declarationDigest',
    'provenance',
    'inventory',
    'packageEntries',
    'packagePath',
  ]);
  if (!value || typeof value !== 'object') return undefined;
  for (const [key, child] of Object.entries(value)) {
    if (blocked.has(key)) return key;
    const nested = forbiddenKey(child);
    if (nested) return nested;
  }
  return undefined;
}

describe('plugin declaration provenance and renderer boundary', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    ipcHandlers.clear();
    mkdirSync(join(harness.userDataPath, 'plugins'), { recursive: true });
    mkdirSync(join(harness.bundledRoot, 'plugins'), { recursive: true });
    process.env.NEW_CC_CODEX_BUNDLED_ROOT = harness.bundledRoot;
    process.env.NEW_CC_CODEX_PLUGIN_CACHE_ROOT = join(harness.userDataPath, 'empty-cache');
  });

  afterEach(() => {
    rmSync(harness.userDataPath, { recursive: true, force: true });
    rmSync(harness.bundledRoot, { recursive: true, force: true });
    harness.userDataPath = `${harness.tempRoot}/newcc-plugin-provenance-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}`;
    harness.bundledRoot = `${harness.tempRoot}/newcc-plugin-provenance-bundled-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}`;
    delete process.env.NEW_CC_CODEX_BUNDLED_ROOT;
    delete process.env.NEW_CC_CODEX_PLUGIN_CACHE_ROOT;
  });

  it('derives deterministic inventory and declaration digests from exact bytes, modes, and POSIX paths', async () => {
    const managedRootPath = join(harness.userDataPath, 'digest-roots');
    const left = writePackage(managedRootPath, 'left', { declaration: true });
    const right = writePackage(managedRootPath, 'right', { declaration: true });
    writeFileSync(
      join(right, '.codex-plugin', 'plugin.json'),
      readFileSync(join(left, '.codex-plugin', 'plugin.json'))
    );
    writeFileSync(join(left, 'z-last.txt'), 'last');
    writeFileSync(join(left, 'a-first.txt'), 'first');
    writeFileSync(join(right, 'a-first.txt'), 'first');
    writeFileSync(join(right, 'z-last.txt'), 'last');
    const { prepareManagedPluginStorageRoot } =
      await import('@electron/modules/plugins/plugin-package-security');
    const { inspectPluginPackageDeclarations } =
      await import('@electron/modules/plugins/plugin-declaration-parser');
    const managed = prepareManagedPluginStorageRoot(managedRootPath);

    const first = inspectPluginPackageDeclarations(managed, left);
    const second = inspectPluginPackageDeclarations(managed, right);

    expect(first.packageEntries.map((entry) => entry.path)).toEqual(
      [...first.packageEntries.map((entry) => entry.path)].sort()
    );
    expect(first.packageDigest).toBe(second.packageDigest);
    expect(first.declarationDigest).toBe(second.declarationDigest);
    expect(first.packageDigest).toBe(
      process.platform === 'win32'
        ? '5e1c2bf67167d82542e498d1d1b349d7bb089411fb51e31d65a0de97305163e6'
        : '9df516a9f4c3f3285897871c346ac497a752367234546c5b7ffbf077983bdb87'
    );
    expect(first.declarationDigest).toBe(
      '1c341a23c947a72ae19824accf1f12eba4958f7f15069afb923615b1e9b0c767'
    );

    writeFileSync(join(right, '.mcp.json'), mcpDeclaration(true));
    const whitespaceChanged = inspectPluginPackageDeclarations(managed, right);
    expect(whitespaceChanged.declarationDigest).toBe(
      'e3fea70b8023397db3ff78250129ea9c2f8febe8e6e34c04db5669d86fda2a4a'
    );
    expect(whitespaceChanged.packageDigest).not.toBe(first.packageDigest);

    writeFileSync(join(right, '.mcp.json'), mcpDeclaration());
    chmodSync(join(right, 'z-last.txt'), 0o755);
    const modeChanged = inspectPluginPackageDeclarations(managed, right);
    expect(modeChanged.declarationDigest).toBe(first.declarationDigest);
    if (process.platform === 'win32') {
      expect(modeChanged.packageDigest).toBe(first.packageDigest);
    } else {
      expect(modeChanged.packageDigest).not.toBe(first.packageDigest);
    }

    const absent = writePackage(managedRootPath, 'absent');
    expect(inspectPluginPackageDeclarations(managed, absent).declarationDigest).toBe(
      'd04bf0b14854b65010306aced18e1ce465b62a6ed3103a968afe463712cf6903'
    );
  });

  it('installs an approved declaration as a v2 verified record while list and details redact internals', async () => {
    const source = writePackage(join(harness.userDataPath, 'sources'), 'verified-plugin', {
      declaration: true,
    });
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');

    await pluginRegistryService.installLocalPackage({ path: source });
    const sourceManifestPath = join(source, '.codex-plugin', 'plugin.json');
    const sourceManifest = JSON.parse(readFileSync(sourceManifestPath, 'utf8')) as Record<
      string,
      unknown
    >;
    writeFileSync(
      sourceManifestPath,
      JSON.stringify({
        ...sourceManifest,
        commands: ['/private/fixture/command --token Bearer fixture-secret'],
      })
    );
    const registryPath = join(harness.userDataPath, 'plugins.json');
    const tainted = JSON.parse(readFileSync(registryPath, 'utf8')) as {
      plugins: Array<{
        plugin: {
          manifest: { commands: string[]; skills: Array<{ directory: string }> };
          manifestError?: string;
        };
      }>;
      marketplaceSources?: unknown[];
    };
    tainted.plugins[0]!.plugin.manifest.commands = ['/private/fixture/command --token secret'];
    tainted.plugins[0]!.plugin.manifest.skills[0]!.directory = '/private/fixture/skill';
    tainted.plugins[0]!.plugin.manifestError = 'Bearer fixture-secret from /private/manifest';
    tainted.marketplaceSources = [
      {
        id: 'secret-source',
        name: 'Secret source',
        source: join(harness.userDataPath, 'sources'),
        kind: 'local',
        localPath: '/private/fixture/checkout',
        pluginCount: 0,
        canUpgrade: false,
        canRemove: true,
        error: 'Bearer fixture-secret from /private/marketplace',
      },
    ];
    writeFileSync(registryPath, JSON.stringify(tainted, null, 2));

    const list = await pluginRegistryService.list();
    const details = await pluginRegistryService.getPluginDetails('verified-plugin');
    const { registerPluginRegistryIpc } = await import('@electron/modules/plugins/ipc');
    registerPluginRegistryIpc();
    const event = { sender: { id: 7, isDestroyed: () => false } };
    const ipcList = await ipcHandlers.get('plugins:list')!(event);
    const ipcDetails = await ipcHandlers.get('plugins:get-details')!(event, 'verified-plugin');
    const ipcMarketplace = await ipcHandlers.get('plugins:list-marketplace')!(event);
    const ipcSources = await ipcHandlers.get('plugins:list-marketplace-sources')!(event);
    const persisted = JSON.parse(
      readFileSync(join(harness.userDataPath, 'plugins.json'), 'utf8')
    ) as {
      schemaVersion: number;
      plugins: Array<{
        schemaVersion: number;
        integrity: string;
        plugin: { path: string };
        provenance: { ownerId: string; packageDigest: string; declarationDigest: string };
      }>;
    };
    const record = persisted.plugins[0];
    const persistedBytes = readFileSync(join(harness.userDataPath, 'plugins.json'));

    expect(persisted.schemaVersion).toBe(2);
    expect(record).toMatchObject({ schemaVersion: 2, integrity: 'verified' });
    expect(record.provenance.ownerId).toMatch(/^owner_[a-f0-9]{64}$/);
    expect(record.provenance.packageDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(record.provenance.declarationDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(forbiddenKey(list)).toBeUndefined();
    expect(forbiddenKey(details)).toBeUndefined();
    expect(forbiddenKey(ipcList)).toBeUndefined();
    expect(forbiddenKey(ipcDetails)).toBeUndefined();
    expect(JSON.stringify(list)).not.toContain(record.provenance.ownerId);
    expect(JSON.stringify(list)).not.toContain(record.provenance.packageDigest);
    expect(JSON.stringify(details)).not.toContain(record.provenance.declarationDigest);
    expect(JSON.stringify(ipcList)).not.toContain(record.provenance.ownerId);
    expect(JSON.stringify(ipcDetails)).not.toContain(record.provenance.packageDigest);
    for (const rendered of [list, details, ipcList, ipcDetails, ipcMarketplace, ipcSources]) {
      const json = JSON.stringify(rendered);
      expect(json).not.toContain('/private/fixture/command');
      expect(json).not.toContain('/private/fixture/skill');
      expect(json).not.toContain('Bearer fixture-secret');
      expect(json).not.toContain('/private/fixture/marketplace');
      expect(json).not.toContain('/private/fixture/checkout');
    }
    expect(list.plugins[0]?.manifest).not.toHaveProperty('commands');
    expect(list.plugins[0]?.manifest?.skills[0]).not.toHaveProperty('directory');
    expect(list.plugins[0]).not.toHaveProperty('manifestError');
    expect(list.builtinPlugins?.find((plugin) => plugin.id === 'cua-driver')).toMatchObject({
      installed: false,
      enabled: false,
      status: 'not-installed',
    });
    expect(list.marketplaceSources?.[0]).toMatchObject({
      error: { code: 'marketplace_unavailable', message: 'Marketplace source is unavailable.' },
    });
    expect(ipcMarketplace[0]).not.toHaveProperty('commands');
    expect(list.plugins[0]?.path).toBe(record.plugin.path);
    expect(details?.path).toBe(record.plugin.path);
    await pluginRegistryService.list();
    await pluginRegistryService.list();
    expect(readFileSync(join(harness.userDataPath, 'plugins.json'))).toEqual(persistedBytes);
    // 负载余量（同 07d0410e flake 治理）：harness 落盘 + registry 集成在全量并发 workers 下可超 15s。
  }, 60_000);

  it('migrates a legacy Skill-only plugin to unverified v2 without disabling its Skill behavior', async () => {
    const managedPlugin = writePackage(
      join(harness.userDataPath, 'plugins'),
      'legacy-skill-plugin'
    );
    const registryPath = writeLegacyRegistry('legacy-skill-plugin', managedPlugin);
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');

    const list = await pluginRegistryService.list();
    const skills = await pluginRegistryService.getEnabledSkills();
    const persisted = JSON.parse(readFileSync(registryPath, 'utf8')) as {
      schemaVersion: number;
      plugins: Array<{ integrity: string; inventory: { declarations: unknown[] } }>;
    };

    expect(list.plugins[0]).toMatchObject({ id: 'legacy-skill-plugin', enabled: true });
    expect(skills[0]).toMatchObject({ pluginId: 'legacy-skill-plugin' });
    expect(persisted.schemaVersion).toBe(2);
    expect(persisted.plugins[0]).toMatchObject({
      integrity: 'unverified',
      inventory: { declarations: [] },
    });
  });

  it('atomically backfills a managed legacy package with verified inventory', async () => {
    const managedPlugin = writePackage(
      join(harness.userDataPath, 'plugins'),
      'legacy-adapter-plugin',
      { declaration: true }
    );
    const registryPath = writeLegacyRegistry('legacy-adapter-plugin', managedPlugin);
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');

    await pluginRegistryService.list();

    const persisted = JSON.parse(readFileSync(registryPath, 'utf8')) as {
      schemaVersion: number;
      plugins: Array<{ integrity: string; inventory: { declarations: unknown[] } }>;
    };
    expect(persisted.plugins[0]?.integrity).toBe('verified');
    expect(persisted.plugins[0]?.inventory.declarations).toHaveLength(1);
  });

  it('does not attribute a legacy marketplace install to the source current revision', async () => {
    const managedPlugin = writePackage(
      join(harness.userDataPath, 'plugins'),
      'legacy-marketplace-plugin',
      { declaration: true }
    );
    const registryPath = join(harness.userDataPath, 'plugins.json');
    writeFileSync(
      registryPath,
      JSON.stringify({
        plugins: [
          {
            ...legacyPlugin('legacy-marketplace-plugin', managedPlugin),
            marketplaceSourceId: 'src',
          },
        ],
        marketplaceSources: [
          {
            id: 'src',
            name: 'Advanced source',
            source: 'https://example.invalid/plugins.git',
            kind: 'git',
            pluginCount: 1,
            canUpgrade: true,
            canRemove: true,
            lastCommit: 'ffffffffffffffffffffffffffffffffffffffff',
          },
        ],
      })
    );
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');

    await pluginRegistryService.list();

    const persisted = JSON.parse(readFileSync(registryPath, 'utf8')) as {
      plugins: Array<{ provenance?: { sourceRevision?: string; marketplaceSourceId?: string } }>;
    };
    expect(persisted.plugins[0]?.provenance).toMatchObject({ marketplaceSourceId: 'src' });
    expect(persisted.plugins[0]?.provenance).not.toHaveProperty('sourceRevision');
  });

  it.each([
    ['unknown future version', { schemaVersion: 99, plugins: [], marketplaceSources: [] }],
    [
      'corrupt v2 record',
      { schemaVersion: 2, plugins: [{ schemaVersion: 2, integrity: 'verified' }] },
    ],
  ])('rejects %s without overwriting evidence', async (_, persistedValue) => {
    const registryPath = join(harness.userDataPath, 'plugins.json');
    const evidence = JSON.stringify(persistedValue, null, 2);
    writeFileSync(registryPath, evidence);
    const { PluginRegistryReadError } = await import('@electron/modules/plugins/plugin-registry');
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');

    await expect(pluginRegistryService.list()).rejects.toBeInstanceOf(PluginRegistryReadError);
    expect(readFileSync(registryPath, 'utf8')).toBe(evidence);
    expect(toolRegistry.setPluginCapabilities).not.toHaveBeenCalled();
  });

  it.each(['bytes', 'version', 'root'] as const)(
    'fails rehydrate closed on altered %s before tool/runtime state is written',
    async (alteration) => {
      const source = writePackage(join(harness.userDataPath, 'sources'), 'altered-plugin', {
        declaration: true,
      });
      const { pluginRegistryService } = await import('@electron/modules/plugins/service');
      await pluginRegistryService.installLocalPackage({ path: source });
      vi.clearAllMocks();
      const registryPath = join(harness.userDataPath, 'plugins.json');
      const persisted = JSON.parse(readFileSync(registryPath, 'utf8')) as {
        plugins: Array<{ plugin: { path: string; version: string } }>;
      };
      if (alteration === 'bytes') {
        writeFileSync(join(persisted.plugins[0]!.plugin.path, 'tampered.txt'), 'changed bytes');
      } else if (alteration === 'version') {
        persisted.plugins[0]!.plugin.version = '2.0.0';
        writeFileSync(registryPath, JSON.stringify(persisted, null, 2));
      } else {
        const moved = join(harness.userDataPath, 'plugins', 'altered-plugin-moved');
        renameSync(persisted.plugins[0]!.plugin.path, moved);
        persisted.plugins[0]!.plugin.path = moved;
        writeFileSync(registryPath, JSON.stringify(persisted, null, 2));
      }

      await expect(pluginRegistryService.list()).rejects.toBeInstanceOf(Error);
      expect(toolRegistry.setPluginCapabilities).not.toHaveBeenCalled();
      expect(toolRegistry.setPluginPath).not.toHaveBeenCalled();
    }
  );

  it('binds marketplace source revision and rejects a mismatched revalidation revision', async () => {
    const packagePath = writePackage(join(harness.userDataPath, 'plugins'), 'revision-plugin', {
      declaration: true,
    });
    const { prepareManagedPluginStorageRoot } =
      await import('@electron/modules/plugins/plugin-package-security');
    const { assertPersistedPluginRecordIntegrity, createPersistedPluginRecordV2 } =
      await import('@electron/modules/plugins/plugin-registry');
    const record = createPersistedPluginRecordV2({
      managedRoot: prepareManagedPluginStorageRoot(join(harness.userDataPath, 'plugins')),
      packageRoot: packagePath,
      plugin: {
        ...legacyPlugin('revision-plugin', packagePath),
        marketplaceSourceId: 'market-source',
      },
      sourceKind: 'marketplace',
      marketplaceSourceId: 'market-source',
      sourceRevision: '0123456789abcdef0123456789abcdef01234567',
    });

    expect(record.provenance).toMatchObject({
      sourceKind: 'marketplace',
      installationKind: 'marketplace',
      marketplaceSourceId: 'market-source',
      sourceRevision: '0123456789abcdef0123456789abcdef01234567',
    });
    expect(() =>
      assertPersistedPluginRecordIntegrity(
        prepareManagedPluginStorageRoot(join(harness.userDataPath, 'plugins')),
        record,
        { sourceRevision: 'ffffffffffffffffffffffffffffffffffffffff' }
      )
    ).toThrow();
  });

  it('captures a validated marketplace Git HEAD in the same install record', async () => {
    const repository = join(harness.userDataPath, 'fixture-marketplace.git');
    writePackage(repository, 'git-adapter-plugin', { declaration: true });
    execFileSync('git', ['init'], { cwd: repository, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'NewCC Test'], { cwd: repository });
    execFileSync('git', ['config', 'user.email', 'newcc@example.invalid'], { cwd: repository });
    execFileSync('git', ['add', '.'], { cwd: repository });
    execFileSync('git', ['commit', '-m', 'fixture'], { cwd: repository, stdio: 'ignore' });
    const expectedRevision = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repository,
      encoding: 'utf8',
    }).trim();
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');

    const sources = await pluginRegistryService.addMarketplaceSource({
      source: pathToFileURL(repository).href,
    });
    const source = sources.find((candidate) => candidate.canRemove);
    expect(source?.lastCommit).toBe(expectedRevision);
    await pluginRegistryService.installFromMarketplace('git-adapter-plugin');

    const persisted = JSON.parse(
      readFileSync(join(harness.userDataPath, 'plugins.json'), 'utf8')
    ) as {
      plugins: Array<{
        plugin: { id: string };
        provenance?: { sourceKind: string; marketplaceSourceId?: string; sourceRevision?: string };
      }>;
    };
    const installed = persisted.plugins.find((record) => record.plugin.id === 'git-adapter-plugin');
    expect(installed?.provenance).toMatchObject({
      sourceKind: 'marketplace',
      marketplaceSourceId: source?.id,
      sourceRevision: expectedRevision,
    });
  });

  it('replaces install provenance atomically when a marketplace package is updated', async () => {
    const marketplace = join(harness.userDataPath, 'local-marketplace');
    const source = writePackage(marketplace, 'updated-adapter-plugin', { declaration: true });
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    await pluginRegistryService.addMarketplaceSource({ source: marketplace });
    await pluginRegistryService.installFromMarketplace('updated-adapter-plugin');
    const registryPath = join(harness.userDataPath, 'plugins.json');
    const before = JSON.parse(readFileSync(registryPath, 'utf8')) as {
      plugins: Array<{
        plugin: { id: string; version: string };
        provenance?: { ownerId: string; packageDigest: string; declarationDigest: string };
      }>;
    };
    const prior = before.plugins.find((record) => record.plugin.id === 'updated-adapter-plugin')!;
    const manifestPath = join(source, '.codex-plugin', 'plugin.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    writeFileSync(manifestPath, JSON.stringify({ ...manifest, version: '2.0.0' }));
    writeFileSync(join(source, '.mcp.json'), mcpDeclaration(true));

    await pluginRegistryService.updateFromMarketplace('updated-adapter-plugin');

    const after = JSON.parse(readFileSync(registryPath, 'utf8')) as typeof before;
    const current = after.plugins.find((record) => record.plugin.id === 'updated-adapter-plugin')!;
    expect(current.plugin.version).toBe('2.0.0');
    expect(current.provenance?.ownerId).not.toBe(prior.provenance?.ownerId);
    expect(current.provenance?.packageDigest).not.toBe(prior.provenance?.packageDigest);
    expect(current.provenance?.declarationDigest).not.toBe(prior.provenance?.declarationDigest);
  });

  it('lets verified root declarations supersede weak manifest compatibility without trusting manifest hooks', async () => {
    const approved = writePackage(join(harness.userDataPath, 'sources'), 'approved-plugin', {
      declaration: true,
    });
    const manifestOnly = writePackage(
      join(harness.userDataPath, 'sources'),
      'manifest-hook-plugin'
    );
    const manifestPath = join(manifestOnly, '.codex-plugin', 'plugin.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    writeFileSync(
      manifestPath,
      JSON.stringify({ ...manifest, hooks: [{ command: '/private/fixture/command' }] })
    );
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');

    await expect(pluginRegistryService.installLocalPackage({ path: approved })).resolves.toEqual(
      expect.objectContaining({ plugins: expect.any(Array) })
    );
    await expect(pluginRegistryService.installLocalPackage({ path: manifestOnly })).rejects.toThrow(
      /requires Oria adapters/
    );
  });

  it.each([
    ['apps', { apps: [{ id: 'manifest-app' }] }],
    ['hooks', { hooks: [{ command: '/private/fixture/command' }] }],
    ['commands', { commands: [{ command: '/private/fixture/command' }] }],
    ['agents', { agents: [{ command: '/private/fixture/command' }] }],
    ['unknown:mysteryRuntime', { mysteryRuntime: { command: '/private/fixture/command' } }],
  ])('rejects an unrelated MCP declaration that does not cover %s', async (id, field) => {
    const fixtureId = `uncovered-${id.replaceAll(':', '-')}`;
    const source = writePackage(join(harness.userDataPath, 'sources'), fixtureId, {
      declaration: true,
    });
    const manifestPath = join(source, '.codex-plugin', 'plugin.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
    writeFileSync(manifestPath, JSON.stringify({ ...manifest, ...field }));
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');

    await expect(pluginRegistryService.installLocalPackage({ path: source })).rejects.toThrow(
      /requires Oria adapters/
    );
  });
});
