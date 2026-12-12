import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const VERSION = '0.12.6';
const TAG = `cua-driver-rs-v${VERSION}`;

const installerMocks = vi.hoisted(() => ({
  fakeHome: '',
  allowedInstallRoot: '',
  version: '0.12.6',
  externalWriteAttempts: [] as string[],
  dittoDestinations: [] as string[],
  release: null as unknown,
  plan: null as unknown,
  execFile: undefined as unknown,
  execFileSync: undefined as unknown,
}));

vi.mock('node:os', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:os')>();
  return { ...original, homedir: () => installerMocks.fakeHome };
});

vi.mock('../../electron/modules/computer-use/cua-driver-release', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('../../electron/modules/computer-use/cua-driver-release')>();
  return {
    ...original,
    selectLatestCuaDriverRelease: () => installerMocks.release,
    buildCuaDriverReleasePlan: () => installerMocks.plan,
  };
});

vi.mock('node:child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:child_process')>();
  const fs = await import('node:fs');
  const path = await import('node:path');

  const createExtractedBundle = (extractionRoot: string) => {
    const bundle = path.join(
      extractionRoot,
      `cua-driver-rs-${installerMocks.version}-darwin-universal`,
      'CuaDriver.app'
    );
    const binary = path.join(bundle, 'Contents', 'MacOS', 'cua-driver');
    fs.mkdirSync(path.dirname(binary), { recursive: true });
    fs.writeFileSync(path.join(bundle, 'Contents', 'Info.plist'), 'fixture plist', 'utf8');
    fs.writeFileSync(
      binary,
      `#!/bin/sh\nBINARY="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"\nprintf '{"schema_version":"1","binary_path":"%s","binary_version":"${installerMocks.version}","mcp_invocation":{"command":"%s","args":["mcp"]}}\\n' "$BINARY" "$BINARY"\n`,
      'utf8'
    );
    fs.chmodSync(binary, 0o755);
  };

  const execFile = vi.fn(
    (
      command: string,
      args: string[],
      _options: unknown,
      callback: (error: Error | null, result?: { stdout: string; stderr: string }) => void
    ) => {
      const complete = (stdout = '', stderr = '') => callback(null, { stdout, stderr });
      if ((command === '/usr/bin/tar' || command === 'tar') && args[0] === '-tzf') {
        const root = `cua-driver-rs-${installerMocks.version}-darwin-universal`;
        complete(
          [
            `${root}/`,
            `${root}/CuaDriver.app/`,
            `${root}/CuaDriver.app/Contents/`,
            `${root}/CuaDriver.app/Contents/MacOS/`,
            `${root}/CuaDriver.app/Contents/Info.plist`,
            `${root}/CuaDriver.app/Contents/MacOS/cua-driver`,
          ].join('\n') + '\n'
        );
        return;
      }
      if ((command === '/usr/bin/tar' || command === 'tar') && args[0] === '-tvzf') {
        const root = `cua-driver-rs-${installerMocks.version}-darwin-universal`;
        complete(
          [
            `drwxr-xr-x root/wheel 0 Jan 1 00:00 ${root}/`,
            `drwxr-xr-x root/wheel 0 Jan 1 00:00 ${root}/CuaDriver.app/`,
            `drwxr-xr-x root/wheel 0 Jan 1 00:00 ${root}/CuaDriver.app/Contents/`,
            `drwxr-xr-x root/wheel 0 Jan 1 00:00 ${root}/CuaDriver.app/Contents/MacOS/`,
            `-rw-r--r-- root/wheel 13 Jan 1 00:00 ${root}/CuaDriver.app/Contents/Info.plist`,
            `-rwxr-xr-x root/wheel 256 Jan 1 00:00 ${root}/CuaDriver.app/Contents/MacOS/cua-driver`,
          ].join('\n') + '\n'
        );
        return;
      }
      if ((command === '/usr/bin/tar' || command === 'tar') && args[0] === '-xzf') {
        const extractionRoot = args[args.indexOf('-C') + 1];
        createExtractedBundle(extractionRoot);
        complete();
        return;
      }
      if (command === '/usr/bin/sw_vers') {
        complete('14.6.1\n');
        return;
      }
      if (command === '/usr/bin/codesign' && args[0] === '-dv') {
        complete('', 'Identifier=com.trycua.driver\nTeamIdentifier=YCK386LBJ7\n');
        return;
      }
      if (command === '/usr/bin/codesign' || command === '/usr/sbin/spctl') {
        complete();
        return;
      }
      if (command === '/usr/libexec/PlistBuddy') {
        complete(args[1]?.includes('CFBundleIdentifier') ? 'com.trycua.driver\n' : `${VERSION}\n`);
        return;
      }
      if (command === '/usr/bin/ditto') {
        const [source, destination] = args;
        installerMocks.dittoDestinations.push(destination);
        const pathFromInstallRoot = relative(installerMocks.allowedInstallRoot, destination);
        if (pathFromInstallRoot === '..' || pathFromInstallRoot.startsWith(`..${path.sep}`)) {
          installerMocks.externalWriteAttempts.push(destination);
          callback(new Error(`refused external installer destination: ${destination}`));
          return;
        }
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.cpSync(source, destination, { recursive: true, preserveTimestamps: true });
        complete();
        return;
      }
      if (path.basename(command) === 'cua-driver' && args[0] === 'stop') {
        complete();
        return;
      }
      callback(new Error(`Unexpected mocked installer command: ${command} ${args.join(' ')}`));
    }
  );

  const execFileSync = vi.fn((command: string, args: string[]) => {
    if (path.basename(command) === 'cua-driver' && args[0] === 'manifest') {
      return JSON.stringify({
        schema_version: '1',
        binary_path: command,
        binary_version: installerMocks.version,
        mcp_invocation: { command, args: ['mcp'] },
      });
    }
    return original.execFileSync(command, args);
  });

  installerMocks.execFile = execFile;
  installerMocks.execFileSync = execFileSync;
  return { ...original, execFile, execFileSync };
});

function macProcessPorts(): CuaDriverProcessPorts {
  return {
    execFile: installerMocks.execFile as CuaDriverProcessPorts['execFile'],
    execFileSync: installerMocks.execFileSync as CuaDriverProcessPorts['execFileSync'],
  };
}

import {
  installCuaDriverRuntime,
  type CuaDriverProcessPorts,
} from '../../electron/modules/computer-use/cua-driver-installer';

const temporaryDirectories: string[] = [];
let archiveBytes: Buffer;
let manifestBytes: Buffer;
let installRoot: string;
let testRoot: string;

function digest(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function createExistingBundle(bundle: string, marker: string): string {
  const binary = join(bundle, 'Contents', 'MacOS', 'cua-driver');
  mkdirSync(dirname(binary), { recursive: true });
  writeFileSync(join(bundle, 'Contents', 'Info.plist'), 'existing plist', 'utf8');
  writeFileSync(binary, marker, 'utf8');
  chmodSync(binary, 0o755);
  return binary;
}

beforeEach(() => {
  testRoot = mkdtempSync(join(tmpdir(), 'newcc-cua-managed-mac-'));
  temporaryDirectories.push(testRoot);
  installerMocks.fakeHome = join(testRoot, 'home');
  installRoot = join(testRoot, 'isolated-user-data', 'runtimes', 'cua-driver');
  installerMocks.allowedInstallRoot = installRoot;
  installerMocks.externalWriteAttempts = [];
  installerMocks.dittoDestinations = [];
  mkdirSync(installerMocks.fakeHome, { recursive: true });

  archiveBytes = Buffer.from('verified macOS archive fixture');
  manifestBytes = Buffer.from('{}');
  const assetName = `cua-driver-rs-${VERSION}-darwin-universal.tar.gz`;
  const asset = {
    name: assetName,
    bytes: archiveBytes.length,
    sha256: digest(archiveBytes),
    url: `https://github.com/trycua/cua/releases/download/${TAG}/${assetName}`,
  };
  const manifestAsset = {
    name: 'release-manifest.json',
    bytes: manifestBytes.length,
    sha256: digest(manifestBytes),
    url: `https://github.com/trycua/cua/releases/download/${TAG}/release-manifest.json`,
  };
  installerMocks.release = {
    tag: TAG,
    version: VERSION,
    prerelease: true,
    releaseChannel: 'prerelease',
    assets: [asset],
    manifestAsset,
  };
  installerMocks.plan = {
    tag: TAG,
    version: VERSION,
    platform: 'darwin',
    arch: 'arm64',
    asset,
    manifestAsset,
  };

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const bytes = url.includes('api.github.com')
        ? Buffer.from('[]')
        : url === manifestAsset.url
          ? manifestBytes
          : url === asset.url
            ? archiveBytes
            : null;
      if (!bytes) throw new Error(`Unexpected installer URL: ${url}`);
      return new Response(bytes, {
        status: 200,
        headers: { 'content-length': String(bytes.length) },
      });
    })
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('CUA Driver managed macOS installation identity', () => {
  it('installs a managed copy when the same verified version already exists externally', async () => {
    const externalBundle = join(installerMocks.fakeHome, 'Applications', 'CuaDriver.app');
    const externalBinary = createExistingBundle(externalBundle, 'external runtime sentinel');

    const runtime = await installCuaDriverRuntime({
      platform: 'darwin',
      arch: 'arm64',
      installRoot,
      processPorts: macProcessPorts(),
      currentRuntime: {
        installed: true,
        trusted: true,
        provenance: 'verified-system',
        version: VERSION,
        binaryPath: externalBinary,
        mcpCommand: externalBinary,
        mcpArgs: ['mcp'],
      },
    });

    const managedBundle = join(installRoot, 'releases', VERSION, 'CuaDriver.app');
    const managedBinary = join(managedBundle, 'Contents', 'MacOS', 'cua-driver');
    expect(runtime).toMatchObject({
      installed: true,
      trusted: true,
      provenance: 'verified-release',
      version: VERSION,
      binaryPath: managedBinary,
      mcpCommand: managedBinary,
    });
    expect(readFileSync(externalBinary, 'utf8')).toBe('external runtime sentinel');
    expect(existsSync(managedBinary)).toBe(true);
    expect(installerMocks.externalWriteAttempts).toEqual([]);
    expect(installerMocks.dittoDestinations).toHaveLength(1);
    expect(relative(join(installRoot, 'releases'), installerMocks.dittoDestinations[0]!)).toMatch(
      /^\.staging-/
    );
  });

  it('restores the previous managed bundle when a forced same-version reinstall cannot activate', async () => {
    const managedBundle = join(installRoot, 'releases', VERSION, 'CuaDriver.app');
    const managedBinary = createExistingBundle(managedBundle, 'previous managed runtime');

    await expect(
      installCuaDriverRuntime({
        platform: 'darwin',
        arch: 'arm64',
        installRoot,
        forceReinstall: true,
        processPorts: macProcessPorts(),
        currentRuntime: {
          installed: true,
          trusted: true,
          provenance: 'managed-state',
          version: VERSION,
          binaryPath: managedBinary,
          mcpCommand: managedBinary,
          mcpArgs: ['mcp'],
        },
        activate: async () => {
          throw new Error('simulated activation failure');
        },
      })
    ).rejects.toThrow(/simulated activation failure/i);

    expect(readFileSync(managedBinary, 'utf8')).toBe('previous managed runtime');
    expect(readdirSync(join(installRoot, 'releases'))).toEqual([VERSION]);
    expect(installerMocks.externalWriteAttempts).toEqual([]);
    expect(installerMocks.dittoDestinations).toHaveLength(1);
  });

  it.each(['ownership root', 'runtimes ancestor', 'install root'] as const)(
    'rejects a symlinked %s before creating a lock or release outside NewCC storage',
    async (trap) => {
      const isolatedUserData = join(testRoot, `symlink-${trap.replaceAll(' ', '-')}`);
      const external = join(testRoot, `external-${trap.replaceAll(' ', '-')}`);
      mkdirSync(external, { recursive: true });
      writeFileSync(join(external, 'sentinel'), 'external sentinel', 'utf8');

      if (trap === 'ownership root') {
        symlinkSync(external, isolatedUserData, 'dir');
        installRoot = join(isolatedUserData, 'runtimes', 'cua-driver');
      } else if (trap === 'runtimes ancestor') {
        mkdirSync(isolatedUserData, { recursive: true });
        symlinkSync(external, join(isolatedUserData, 'runtimes'), 'dir');
        installRoot = join(isolatedUserData, 'runtimes', 'cua-driver');
      } else {
        mkdirSync(join(isolatedUserData, 'runtimes'), { recursive: true });
        symlinkSync(external, join(isolatedUserData, 'runtimes', 'cua-driver'), 'dir');
        installRoot = join(isolatedUserData, 'runtimes', 'cua-driver');
      }
      installerMocks.allowedInstallRoot = installRoot;

      await expect(
        installCuaDriverRuntime({
          platform: 'darwin',
          arch: 'arm64',
          installRoot,
          processPorts: macProcessPorts(),
        })
      ).rejects.toThrow(/symbolic link|managed|directory/i);

      expect(readFileSync(join(external, 'sentinel'), 'utf8')).toBe('external sentinel');
      expect(readdirSync(external)).toEqual(['sentinel']);
      expect(installerMocks.dittoDestinations).toEqual([]);
    }
  );

  it.each([
    { trap: 'releases symlink', kind: 'symlink' },
    { trap: 'version root symlink', kind: 'symlink' },
    { trap: 'app destination symlink', kind: 'symlink' },
    { trap: 'releases non-directory', kind: 'file' },
    { trap: 'version root non-directory', kind: 'file' },
    { trap: 'app destination non-directory', kind: 'file' },
  ] as const)(
    'rejects a $trap without staging, replacing, or deleting its external target',
    async ({ trap, kind }) => {
      const releasesRoot = join(installRoot, 'releases');
      const versionRoot = join(releasesRoot, VERSION);
      const appDestination = join(versionRoot, 'CuaDriver.app');
      const external = join(testRoot, `external-${trap.replaceAll(' ', '-')}`);
      mkdirSync(external, { recursive: true });
      writeFileSync(join(external, 'sentinel'), 'external sentinel', 'utf8');

      const trappedPath = trap.startsWith('releases')
        ? releasesRoot
        : trap.startsWith('version')
          ? versionRoot
          : appDestination;
      mkdirSync(dirname(trappedPath), { recursive: true });
      if (kind === 'symlink') symlinkSync(external, trappedPath, 'dir');
      else writeFileSync(trappedPath, 'not a directory', 'utf8');

      await expect(
        installCuaDriverRuntime({
          platform: 'darwin',
          arch: 'arm64',
          installRoot,
          processPorts: macProcessPorts(),
        })
      ).rejects.toThrow(/symbolic link|managed|directory/i);

      expect(readFileSync(join(external, 'sentinel'), 'utf8')).toBe('external sentinel');
      expect(readdirSync(external)).toEqual(['sentinel']);
      expect(installerMocks.dittoDestinations).toEqual([]);
    }
  );

  it('exposes a managed-root uninstall that rejects links and removes only a valid owned root', async () => {
    const installerModule =
      await import('../../electron/modules/computer-use/cua-driver-installer');
    const uninstall = (
      installerModule as typeof installerModule & {
        uninstallCuaDriverManagedRuntime?: (root: string) => void;
      }
    ).uninstallCuaDriverManagedRuntime;
    expect(typeof uninstall).toBe('function');
    if (!uninstall) return;

    const external = join(testRoot, 'external-uninstall');
    mkdirSync(external, { recursive: true });
    writeFileSync(join(external, 'sentinel'), 'external sentinel', 'utf8');
    const linkedRoot = join(testRoot, 'linked-user-data', 'runtimes', 'cua-driver');
    mkdirSync(dirname(linkedRoot), { recursive: true });
    symlinkSync(external, linkedRoot, 'dir');

    expect(() => uninstall(linkedRoot)).toThrow(/symbolic link|managed|directory/i);
    expect(readFileSync(join(external, 'sentinel'), 'utf8')).toBe('external sentinel');

    const validRoot = join(testRoot, 'valid-user-data', 'runtimes', 'cua-driver');
    mkdirSync(join(validRoot, 'releases', VERSION), { recursive: true });
    writeFileSync(join(validRoot, 'releases', VERSION, 'managed-sentinel'), 'managed', 'utf8');
    uninstall(validRoot);

    expect(existsSync(validRoot)).toBe(false);
    expect(readFileSync(join(external, 'sentinel'), 'utf8')).toBe('external sentinel');
  });

  it('provides a builtin-style quarantine transaction that rejects a symlinked runtimes ancestor without renaming external data', async () => {
    const installerModule =
      await import('../../electron/modules/computer-use/cua-driver-installer');
    const beginRemoval = (
      installerModule as typeof installerModule & {
        beginCuaDriverManagedRemoval?: (root: string) => {
          commit: () => void;
          rollback: () => void;
        };
      }
    ).beginCuaDriverManagedRemoval;
    expect(typeof beginRemoval).toBe('function');
    if (!beginRemoval) return;

    const userData = join(testRoot, 'quarantine-linked-user-data');
    const externalRuntimes = join(testRoot, 'quarantine-external-runtimes');
    const externalRuntime = join(externalRuntimes, 'cua-driver');
    mkdirSync(externalRuntime, { recursive: true });
    writeFileSync(join(externalRuntime, 'sentinel'), 'external runtime', 'utf8');
    mkdirSync(userData, { recursive: true });
    symlinkSync(externalRuntimes, join(userData, 'runtimes'), 'dir');
    const linkedInstallRoot = join(userData, 'runtimes', 'cua-driver');

    expect(() => beginRemoval(linkedInstallRoot)).toThrow(/symbolic link|managed|directory/i);

    expect(readFileSync(join(externalRuntime, 'sentinel'), 'utf8')).toBe('external runtime');
    expect(readdirSync(externalRuntimes)).toEqual(['cua-driver']);
  });

  it('atomically quarantines a valid managed root and restores it on rollback', async () => {
    const installerModule =
      await import('../../electron/modules/computer-use/cua-driver-installer');
    const beginRemoval = (
      installerModule as typeof installerModule & {
        beginCuaDriverManagedRemoval?: (root: string) => {
          quarantineRoot?: string;
          commit: () => void;
          rollback: () => void;
        };
      }
    ).beginCuaDriverManagedRemoval;
    expect(typeof beginRemoval).toBe('function');
    if (!beginRemoval) return;

    const validRoot = join(testRoot, 'quarantine-valid-user-data', 'runtimes', 'cua-driver');
    mkdirSync(join(validRoot, 'releases', VERSION), { recursive: true });
    writeFileSync(join(validRoot, 'releases', VERSION, 'managed-sentinel'), 'managed', 'utf8');

    const transaction = beginRemoval(validRoot);
    expect(existsSync(validRoot)).toBe(false);
    expect(transaction.quarantineRoot && existsSync(transaction.quarantineRoot)).toBe(true);

    transaction.rollback();

    expect(readFileSync(join(validRoot, 'releases', VERSION, 'managed-sentinel'), 'utf8')).toBe(
      'managed'
    );
    expect(transaction.quarantineRoot && existsSync(transaction.quarantineRoot)).toBe(false);
  });

  it('rechecks a quarantined root before rollback and never follows a replacement link', async () => {
    const installerModule =
      await import('../../electron/modules/computer-use/cua-driver-installer');
    const beginRemoval = (
      installerModule as typeof installerModule & {
        beginCuaDriverManagedRemoval?: (root: string) => {
          quarantineRoot?: string;
          commit: () => void;
          rollback: () => void;
        };
      }
    ).beginCuaDriverManagedRemoval;
    expect(typeof beginRemoval).toBe('function');
    if (!beginRemoval) return;

    const validRoot = join(testRoot, 'quarantine-race-user-data', 'runtimes', 'cua-driver');
    mkdirSync(join(validRoot, 'releases', VERSION), { recursive: true });
    writeFileSync(join(validRoot, 'releases', VERSION, 'managed-sentinel'), 'managed', 'utf8');
    const external = join(testRoot, 'quarantine-race-external');
    mkdirSync(external, { recursive: true });
    writeFileSync(join(external, 'sentinel'), 'external', 'utf8');

    const transaction = beginRemoval(validRoot);
    expect(transaction.quarantineRoot).toEqual(expect.any(String));
    const quarantineRoot = transaction.quarantineRoot!;
    const parkedRoot = `${quarantineRoot}.parked`;
    renameSync(quarantineRoot, parkedRoot);
    symlinkSync(external, quarantineRoot, 'dir');

    expect(() => transaction.rollback()).toThrow(/symbolic link|managed|directory/i);
    expect(readFileSync(join(external, 'sentinel'), 'utf8')).toBe('external');
    expect(readdirSync(external)).toEqual(['sentinel']);

    rmSync(quarantineRoot);
    renameSync(parkedRoot, quarantineRoot);
    transaction.rollback();
    expect(readFileSync(join(validRoot, 'releases', VERSION, 'managed-sentinel'), 'utf8')).toBe(
      'managed'
    );
  });

  it('commits a quarantined managed root without touching an external runtime', async () => {
    const installerModule =
      await import('../../electron/modules/computer-use/cua-driver-installer');
    const beginRemoval = (
      installerModule as typeof installerModule & {
        beginCuaDriverManagedRemoval?: (root: string) => {
          quarantineRoot?: string;
          commit: () => void;
          rollback: () => void;
        };
      }
    ).beginCuaDriverManagedRemoval;
    expect(typeof beginRemoval).toBe('function');
    if (!beginRemoval) return;

    const validRoot = join(testRoot, 'quarantine-commit-user-data', 'runtimes', 'cua-driver');
    mkdirSync(join(validRoot, 'releases', VERSION), { recursive: true });
    writeFileSync(join(validRoot, 'releases', VERSION, 'managed-sentinel'), 'managed', 'utf8');
    const external = join(testRoot, 'quarantine-commit-external');
    mkdirSync(external, { recursive: true });
    writeFileSync(join(external, 'sentinel'), 'external', 'utf8');

    const transaction = beginRemoval(validRoot);
    transaction.commit();

    expect(existsSync(validRoot)).toBe(false);
    expect(transaction.quarantineRoot && existsSync(transaction.quarantineRoot)).toBe(false);
    expect(readFileSync(join(external, 'sentinel'), 'utf8')).toBe('external');
  });
});
