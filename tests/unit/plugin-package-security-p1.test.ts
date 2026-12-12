import { deflateRawSync, crc32 } from 'node:zlib';
import {
  existsSync,
  closeSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const testEnvironment = vi.hoisted(() => {
  const uniqueRoot = () =>
    `/tmp/new-cc-plugin-package-security-${Date.now()}-${Math.random().toString(36).slice(2)}`;

  return {
    root: uniqueRoot(),
    reset() {
      this.root = uniqueRoot();
    },
  };
});

const toolRegistryMock = vi.hoisted(() => ({
  setPluginCapabilities: vi.fn(),
  setPluginPath: vi.fn(),
  removePluginPath: vi.fn(),
}));

vi.mock('electron', () => ({
  app: {
    getPath: () => join(testEnvironment.root, 'user-data'),
    getAppPath: () => join(testEnvironment.root, 'app'),
    isPackaged: false,
  },
}));

vi.mock('os', async (importOriginal) => {
  const original = await importOriginal<typeof import('os')>();
  return {
    ...original,
    homedir: () => join(testEnvironment.root, 'home'),
    tmpdir: () => join(testEnvironment.root, 'tmp'),
  };
});

vi.mock('@electron/modules/tool-registry', () => ({
  toolRegistryService: toolRegistryMock,
}));

interface ZipFixtureEntry {
  name: string;
  data?: Buffer | string;
  mode?: number;
  compression?: 'store' | 'deflate';
  declaredUncompressedSize?: number;
}

const RESERVED_BUILTIN_IDS = ['cua-driver', 'superpowers', 'browser'] as const;
const MAX_SAFE_ZIP_ARCHIVE_BYTES = 128 * 1024 * 1024;
const MAX_SAFE_ZIP_ENTRIES = 5_000;
const MAX_SAFE_ZIP_FILE_BYTES = 64 * 1024 * 1024;

function userDataRoot(): string {
  return join(testEnvironment.root, 'user-data');
}

function temporaryRoot(): string {
  return join(testEnvironment.root, 'tmp');
}

function managedPluginsRoot(): string {
  return join(userDataRoot(), 'plugins');
}

function pluginManifest(id: string): string {
  return JSON.stringify({
    name: id,
    version: '1.0.0',
    interface: {
      displayName: id,
      shortDescription: `${id} security fixture`,
      category: 'automation',
      capabilities: ['Read'],
    },
    tools: [`${id.replaceAll('-', '_')}.run`],
  });
}

function writePlugin(root: string, id: string): string {
  const pluginRoot = join(root, id);
  mkdirSync(join(pluginRoot, '.codex-plugin'), { recursive: true });
  writeFileSync(join(pluginRoot, '.codex-plugin', 'plugin.json'), pluginManifest(id));
  return pluginRoot;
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

function writeInstalledPluginRegistry(
  id: string,
  marketplace?: { id: string; root: string }
): void {
  writeFileSync(
    join(userDataRoot(), 'plugins.json'),
    JSON.stringify({
      plugins: [
        {
          id,
          name: id,
          description: 'Managed plugin root security fixture',
          source: 'local',
          enabled: false,
          status: 'available',
          path: join(managedPluginsRoot(), id),
          version: '1.0.0',
          marketplaceSourceId: marketplace?.id,
          updatedAt: new Date(0).toISOString(),
        },
      ],
      marketplaceSources: marketplace
        ? [
            {
              id: marketplace.id,
              name: marketplace.id,
              source: marketplace.root,
              kind: 'local',
              pluginCount: 1,
              canUpgrade: false,
              canRemove: true,
            },
          ]
        : [],
    })
  );
}

function createDirectoryLink(target: string, linkPath: string): void {
  symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
}

function rawRegistryPluginIds(): string[] {
  const registryPath = join(userDataRoot(), 'plugins.json');
  if (!existsSync(registryPath)) return [];
  const registry = JSON.parse(readFileSync(registryPath, 'utf8')) as {
    plugins?: Array<{ id?: string }>;
  };
  return (registry.plugins ?? []).flatMap((plugin) =>
    typeof plugin.id === 'string' ? [plugin.id] : []
  );
}

function assertRejectedWithoutManagedArtifacts(error: unknown, pluginId: string): void {
  expect.soft(error).toBeInstanceOf(Error);
  expect.soft(rawRegistryPluginIds()).not.toContain(pluginId);
  expect.soft(existsSync(join(managedPluginsRoot(), pluginId))).toBe(false);
  const transactionEntries = existsSync(managedPluginsRoot())
    ? readdirSync(managedPluginsRoot()).filter((name) => name.startsWith('.install-'))
    : [];
  expect.soft(transactionEntries).toEqual([]);
}

function assertNoExtractionTemporaryDirectories(): void {
  const leakedDirectories = existsSync(temporaryRoot())
    ? readdirSync(temporaryRoot()).filter((name) => name.startsWith('new-cc-plugin-install-'))
    : [];
  expect.soft(leakedDirectories).toEqual([]);
}

function writeZipFixture(zipPath: string, entries: ZipFixtureEntry[]): void {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let localOffset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data ?? '', 'utf8');
    const compression = entry.compression ?? 'store';
    const compressedData = compression === 'deflate' ? deflateRawSync(data) : data;
    const compressionMethod = compression === 'deflate' ? 8 : 0;
    const uncompressedSize = entry.declaredUncompressedSize ?? data.length;
    const checksum = crc32(data) >>> 0;
    const mode = entry.mode ?? 0o100644;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(compressionMethod, 8);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressedData.length, 18);
    localHeader.writeUInt32LE(uncompressedSize, 22);
    localHeader.writeUInt16LE(name.length, 26);
    localParts.push(localHeader, name, compressedData);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(0x0314, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(compressionMethod, 10);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressedData.length, 20);
    centralHeader.writeUInt32LE(uncompressedSize, 24);
    centralHeader.writeUInt16LE(name.length, 28);
    centralHeader.writeUInt32LE((mode << 16) >>> 0, 38);
    centralHeader.writeUInt32LE(localOffset, 42);
    centralParts.push(centralHeader, name);

    localOffset += localHeader.length + name.length + compressedData.length;
  }

  const centralSize = centralParts.reduce((total, part) => total + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(localOffset, 16);
  writeFileSync(zipPath, Buffer.concat([...localParts, ...centralParts, end]));
}

async function captureInstallError(path: string): Promise<unknown> {
  const { pluginRegistryService } = await import('@electron/modules/plugins/service');
  try {
    await pluginRegistryService.installLocalPackage({ path });
    return null;
  } catch (error) {
    return error;
  }
}

describe('plugin package security P1', () => {
  beforeEach(() => {
    vi.resetModules();
    mkdirSync(userDataRoot(), { recursive: true });
    mkdirSync(temporaryRoot(), { recursive: true });
    mkdirSync(join(testEnvironment.root, 'home'), { recursive: true });
    process.env.NEW_CC_CODEX_BUNDLED_ROOT = join(testEnvironment.root, 'bundled');
    process.env.NEW_CC_CODEX_PLUGIN_CACHE_ROOT = join(testEnvironment.root, 'codex-cache');
  });

  afterEach(() => {
    rmSync(testEnvironment.root, { recursive: true, force: true });
    delete process.env.NEW_CC_CODEX_BUNDLED_ROOT;
    delete process.env.NEW_CC_CODEX_PLUGIN_CACHE_ROOT;
    toolRegistryMock.setPluginCapabilities.mockReset();
    toolRegistryMock.setPluginPath.mockReset();
    toolRegistryMock.removePluginPath.mockReset();
    testEnvironment.reset();
  });

  it('rejects a local plugin package whose selected root is a symbolic link', async () => {
    const externalRoot = join(testEnvironment.root, 'external-source');
    const target = writePlugin(externalRoot, 'root-symlink-plugin');
    const sourceLink = join(userDataRoot(), 'selected-plugin-link');
    createDirectoryLink(target, sourceLink);

    const error = await captureInstallError(sourceLink);

    assertRejectedWithoutManagedArtifacts(error, 'root-symlink-plugin');
    expect(existsSync(join(target, '.codex-plugin', 'plugin.json'))).toBe(true);
  });

  it('rejects a local plugin package containing an internal symbolic link', async () => {
    const source = writePlugin(join(userDataRoot(), 'sources'), 'internal-symlink-plugin');
    const externalTarget = join(testEnvironment.root, 'external-content');
    mkdirSync(externalTarget, { recursive: true });
    writeFileSync(join(externalTarget, 'sentinel.txt'), 'do not copy through the link');
    createDirectoryLink(externalTarget, join(source, 'linked-content'));

    const error = await captureInstallError(source);

    assertRejectedWithoutManagedArtifacts(error, 'internal-symlink-plugin');
    expect(readFileSync(join(externalTarget, 'sentinel.txt'), 'utf8')).toBe(
      'do not copy through the link'
    );
  });

  it('fails closed on a managed installed-package link without following its target', async () => {
    const id = 'managed-link-plugin';
    const externalTarget = writePlugin(join(testEnvironment.root, 'external-installed'), id);
    writeFileSync(join(externalTarget, 'sentinel.txt'), 'external package remains');
    mkdirSync(managedPluginsRoot(), { recursive: true });
    const managedLink = join(managedPluginsRoot(), id);
    createDirectoryLink(externalTarget, managedLink);
    writeFileSync(
      join(userDataRoot(), 'plugins.json'),
      JSON.stringify({
        plugins: [
          {
            id,
            name: id,
            description: 'Managed symbolic-link registry fixture',
            source: 'local',
            enabled: true,
            status: 'available',
            path: managedLink,
            version: '1.0.0',
            updatedAt: new Date(0).toISOString(),
          },
        ],
        marketplaceSources: [],
      })
    );
    expect(lstatSync(managedLink).isSymbolicLink()).toBe(true);
    const registryPath = join(userDataRoot(), 'plugins.json');
    const registryBefore = readFileSync(registryPath, 'utf8');
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');
    const { PluginRegistryReadError } = await import('@electron/modules/plugins/plugin-registry');

    await expect(pluginRegistryService.remove(id)).rejects.toBeInstanceOf(PluginRegistryReadError);

    expect(lstatSync(managedLink).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(externalTarget, 'sentinel.txt'), 'utf8')).toBe(
      'external package remains'
    );
    expect(readFileSync(registryPath, 'utf8')).toBe(registryBefore);
  });

  it('rejects install when the managed plugins root is a link without writing outside user data', async () => {
    const id = 'linked-root-install-plugin';
    const externalRoot = join(testEnvironment.root, 'external-managed-root-install');
    mkdirSync(externalRoot, { recursive: true });
    writeFileSync(join(externalRoot, 'sentinel.txt'), 'external install sentinel');
    const before = snapshotTree(externalRoot);
    createDirectoryLink(externalRoot, managedPluginsRoot());
    const source = writePlugin(join(userDataRoot(), 'install-source'), id);

    const error = await captureInstallError(source);

    expect(error).toBeInstanceOf(Error);
    expect(snapshotTree(externalRoot)).toEqual(before);
    expect(rawRegistryPluginIds()).not.toContain(id);
  });

  it('rejects update when the managed plugins root is a link without replacing external files', async () => {
    const id = 'linked-root-update-plugin';
    const externalRoot = join(testEnvironment.root, 'external-managed-root-update');
    const installedTarget = writePlugin(externalRoot, id);
    writeFileSync(join(installedTarget, 'sentinel.txt'), 'external update sentinel');
    const marketplaceRoot = join(userDataRoot(), 'update-marketplace');
    const updateSource = writePlugin(marketplaceRoot, id);
    const updateManifestPath = join(updateSource, '.codex-plugin', 'plugin.json');
    const updateManifest = JSON.parse(readFileSync(updateManifestPath, 'utf8')) as Record<
      string,
      unknown
    >;
    writeFileSync(updateManifestPath, JSON.stringify({ ...updateManifest, version: '2.0.0' }));
    const before = snapshotTree(externalRoot);
    createDirectoryLink(externalRoot, managedPluginsRoot());
    writeInstalledPluginRegistry(id, { id: 'local-update-source', root: marketplaceRoot });
    const registryBefore = readFileSync(join(userDataRoot(), 'plugins.json'), 'utf8');
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');

    await expect(pluginRegistryService.updateFromMarketplace(id)).rejects.toBeInstanceOf(Error);

    expect(snapshotTree(externalRoot)).toEqual(before);
    expect(readFileSync(join(userDataRoot(), 'plugins.json'), 'utf8')).toBe(registryBefore);
  });

  it('rejects removal when the managed plugins root is a link without deleting external files', async () => {
    const id = 'linked-root-remove-plugin';
    const externalRoot = join(testEnvironment.root, 'external-managed-root-remove');
    const installedTarget = writePlugin(externalRoot, id);
    writeFileSync(join(installedTarget, 'sentinel.txt'), 'external remove sentinel');
    const before = snapshotTree(externalRoot);
    createDirectoryLink(externalRoot, managedPluginsRoot());
    writeInstalledPluginRegistry(id);
    const registryBefore = readFileSync(join(userDataRoot(), 'plugins.json'), 'utf8');
    const { pluginRegistryService } = await import('@electron/modules/plugins/service');

    await expect(pluginRegistryService.remove(id)).rejects.toBeInstanceOf(Error);

    expect(snapshotTree(externalRoot)).toEqual(before);
    expect(readFileSync(join(userDataRoot(), 'plugins.json'), 'utf8')).toBe(registryBefore);
  });

  it.each(RESERVED_BUILTIN_IDS)(
    'rejects the reserved built-in id "%s" from a local package',
    async (id) => {
      const source = writePlugin(join(userDataRoot(), 'local-reserved'), id);

      const error = await captureInstallError(source);

      assertRejectedWithoutManagedArtifacts(error, id);
    }
  );

  it.each(RESERVED_BUILTIN_IDS)(
    'rejects the reserved built-in id "%s" from a marketplace package',
    async (id) => {
      const marketplaceRoot = join(userDataRoot(), 'reserved-marketplace');
      writePlugin(marketplaceRoot, id);
      const { pluginRegistryService } = await import('@electron/modules/plugins/service');
      await pluginRegistryService.addMarketplaceSource({ source: marketplaceRoot });

      let error: unknown = null;
      try {
        await pluginRegistryService.installFromMarketplace(id);
      } catch (caught) {
        error = caught;
      }

      assertRejectedWithoutManagedArtifacts(error, id);
    }
  );

  it('rejects a ZIP entry with a dangerous relative path and cleans extraction staging', async () => {
    const archive = join(userDataRoot(), 'dangerous-path.zip');
    writeZipFixture(archive, [{ name: '../escaped-plugin-payload.txt', data: 'escape' }]);

    const error = await captureInstallError(archive);

    expect.soft(error).toBeInstanceOf(Error);
    expect.soft(existsSync(join(temporaryRoot(), 'escaped-plugin-payload.txt'))).toBe(false);
    assertNoExtractionTemporaryDirectories();
    const managedEntries = existsSync(managedPluginsRoot())
      ? readdirSync(managedPluginsRoot())
      : [];
    expect.soft(managedEntries).toEqual([]);
  });

  it('rejects a ZIP symbolic-link entry and cleans extraction and managed staging', async () => {
    const id = 'zip-symlink-plugin';
    const archive = join(userDataRoot(), 'symlink-entry.zip');
    const externalTarget = join(testEnvironment.root, 'zip-link-target');
    mkdirSync(externalTarget, { recursive: true });
    writeFileSync(join(externalTarget, 'sentinel.txt'), 'external zip target remains');
    writeZipFixture(archive, [
      { name: `${id}/.codex-plugin/plugin.json`, data: pluginManifest(id) },
      { name: `${id}/linked-content`, data: externalTarget, mode: 0o120777 },
    ]);

    const error = await captureInstallError(archive);

    assertRejectedWithoutManagedArtifacts(error, id);
    assertNoExtractionTemporaryDirectories();
    expect(readFileSync(join(externalTarget, 'sentinel.txt'), 'utf8')).toBe(
      'external zip target remains'
    );
  });

  it('rejects excessive declared ZIP uncompressed bytes and cleans extraction staging', async () => {
    const id = 'zip-size-limit-plugin';
    const archive = join(userDataRoot(), 'declared-size.zip');
    writeZipFixture(archive, [
      { name: `${id}/.codex-plugin/plugin.json`, data: pluginManifest(id) },
      {
        name: `${id}/oversized-entry/`,
        compression: 'deflate',
        mode: 0o040755,
        declaredUncompressedSize: MAX_SAFE_ZIP_FILE_BYTES + 1,
      },
    ]);

    const error = await captureInstallError(archive);

    assertRejectedWithoutManagedArtifacts(error, id);
    assertNoExtractionTemporaryDirectories();
  });

  it('rejects an oversized ZIP before creating extraction staging', async () => {
    const archive = join(userDataRoot(), 'oversized-archive.zip');
    const descriptor = openSync(archive, 'w');
    try {
      ftruncateSync(descriptor, MAX_SAFE_ZIP_ARCHIVE_BYTES + 1);
    } finally {
      closeSync(descriptor);
    }

    const error = await captureInstallError(archive);
    const { PluginPackageSecurityError } =
      await import('@electron/modules/plugins/plugin-package-security');

    expect(error).toBeInstanceOf(PluginPackageSecurityError);
    assertNoExtractionTemporaryDirectories();
    const managedEntries = existsSync(managedPluginsRoot())
      ? readdirSync(managedPluginsRoot())
      : [];
    expect(managedEntries).toEqual([]);
  });

  it('rejects a ZIP with excessive entry count and cleans extraction and managed staging', async () => {
    const id = 'zip-entry-limit-plugin';
    const archive = join(userDataRoot(), 'entry-count.zip');
    const entries: ZipFixtureEntry[] = [
      { name: `${id}/.codex-plugin/plugin.json`, data: pluginManifest(id) },
    ];
    for (let index = 0; index < MAX_SAFE_ZIP_ENTRIES; index += 1) {
      entries.push({ name: `${id}/repeated-directory/`, mode: 0o040755 });
    }
    writeZipFixture(archive, entries);

    const error = await captureInstallError(archive);

    assertRejectedWithoutManagedArtifacts(error, id);
    assertNoExtractionTemporaryDirectories();
  }, 30_000);
});
