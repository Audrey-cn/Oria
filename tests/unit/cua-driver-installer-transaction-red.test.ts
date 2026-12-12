import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CuaDriverRelease,
  CuaDriverReleasePlan,
} from '../../electron/modules/computer-use/cua-driver-release';

const releaseMocks = vi.hoisted(() => ({
  selectLatest: vi.fn(),
  buildPlan: vi.fn(),
}));

const fsPromiseMocks = vi.hoisted(() => ({
  failChmodUnder: '' as string,
  failedChmodPaths: [] as string[],
}));

vi.mock('../../electron/modules/computer-use/cua-driver-release', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('../../electron/modules/computer-use/cua-driver-release')>();
  return {
    ...original,
    selectLatestCuaDriverRelease: releaseMocks.selectLatest,
    buildCuaDriverReleasePlan: releaseMocks.buildPlan,
  };
});

vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs/promises')>();
  const patched = {
    ...original,
    chmod: async (path: Parameters<typeof original.chmod>[0], mode: number) => {
      const normalizedPath = String(path);
      if (
        fsPromiseMocks.failChmodUnder &&
        normalizedPath.startsWith(fsPromiseMocks.failChmodUnder)
      ) {
        fsPromiseMocks.failedChmodPaths.push(normalizedPath);
        throw Object.assign(new Error('simulated chmod failure after destination replacement'), {
          code: 'EACCES',
        });
      }
      return original.chmod(path, mode);
    },
  };
  return {
    ...patched,
    default: patched,
  };
});

const VERSION = '0.12.6';
const TAG = `cua-driver-rs-v${VERSION}`;
const temporaryDirectories: string[] = [];

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function releaseFixture(
  assetBytes: Buffer,
  manifestBytes = Buffer.from('{}')
): {
  release: CuaDriverRelease;
  plan: CuaDriverReleasePlan;
} {
  const assetName = `cua-driver-rs-${VERSION}-linux-x86_64-binary.tar.gz`;
  const asset = {
    name: assetName,
    bytes: assetBytes.length,
    sha256: sha256(assetBytes),
    url: `https://github.com/trycua/cua/releases/download/${TAG}/${assetName}`,
  };
  const manifestAsset = {
    name: 'release-manifest.json',
    bytes: manifestBytes.length,
    sha256: sha256(manifestBytes),
    url: `https://github.com/trycua/cua/releases/download/${TAG}/release-manifest.json`,
  };
  return {
    release: {
      tag: TAG,
      version: VERSION,
      prerelease: true,
      releaseChannel: 'prerelease',
      assets: [asset],
      manifestAsset,
    },
    plan: {
      tag: TAG,
      version: VERSION,
      platform: 'linux',
      arch: 'x64',
      asset,
      manifestAsset,
    },
  };
}

function injectedDependencies(
  plan: CuaDriverReleasePlan,
  installArchive: () => Promise<{
    binaryPath: string;
    commit: () => Promise<void>;
    rollback: () => Promise<void>;
  }>
) {
  return {
    listReleases: async () => [{}],
    loadManifest: async () => ({}),
    downloadAsset: async () => ({
      path: '/tmp/cua-driver-transaction-red.tar.gz',
      bytes: plan.asset.bytes,
      sha256: plan.asset.sha256,
    }),
    installArchive: async () => installArchive(),
    probeRuntime: (candidate: string) => ({
      installed: true,
      version: VERSION,
      binaryPath: candidate,
      mcpCommand: candidate,
      mcpArgs: ['mcp'],
    }),
    cleanup: async () => undefined,
  };
}

beforeEach(() => {
  releaseMocks.selectLatest.mockReset();
  releaseMocks.buildPlan.mockReset();
  fsPromiseMocks.failChmodUnder = '';
  fsPromiseMocks.failedChmodPaths = [];
  vi.unstubAllGlobals();
  vi.resetModules();
});

afterEach(() => {
  fsPromiseMocks.failChmodUnder = '';
  vi.unstubAllGlobals();
  vi.resetModules();
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('CUA Driver installer transaction boundary (RED)', () => {
  it(
    'serializes the same install root across isolated installer module instances',
    { retry: 2 },
    async () => {
    const bytes = Buffer.from('verified archive fixture');
    const { release, plan } = releaseFixture(bytes);
    releaseMocks.selectLatest.mockReturnValue(release);
    releaseMocks.buildPlan.mockReturnValue(plan);

    const root = mkdtempSync(join(tmpdir(), 'newcc-cua-lock-red-'));
    temporaryDirectories.push(root);
    const installRoot = join(root, '.newcc', 'runtimes', 'cua-driver');
    const firstInstaller = await import('../../electron/modules/computer-use/cua-driver-installer');
    vi.resetModules();
    const secondInstaller =
      await import('../../electron/modules/computer-use/cua-driver-installer');
    expect(firstInstaller.installCuaDriverRuntime).not.toBe(
      secondInstaller.installCuaDriverRuntime
    );

    let activeCriticalSections = 0;
    let maximumCriticalSections = 0;
    let enterFirst!: () => void;
    let releaseFirst!: () => void;
    let enterSecond!: () => void;
    const firstEntered = new Promise<void>((resolve) => {
      enterFirst = resolve;
    });
    const firstMayFinish = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const secondEntered = new Promise<void>((resolve) => {
      enterSecond = resolve;
    });
    const transaction = (binaryPath: string) => ({
      binaryPath,
      commit: async () => undefined,
      rollback: async () => undefined,
    });

    const firstPromise = firstInstaller.installCuaDriverRuntime({
      platform: 'linux',
      arch: 'x64',
      installRoot,
      dependencies: injectedDependencies(plan, async () => {
        activeCriticalSections += 1;
        maximumCriticalSections = Math.max(maximumCriticalSections, activeCriticalSections);
        enterFirst();
        await firstMayFinish;
        activeCriticalSections -= 1;
        return transaction(join(installRoot, 'releases', VERSION, 'cua-driver'));
      }),
    });
    await firstEntered;

    const secondPromise = secondInstaller.installCuaDriverRuntime({
      platform: 'linux',
      arch: 'x64',
      installRoot,
      dependencies: injectedDependencies(plan, async () => {
        activeCriticalSections += 1;
        maximumCriticalSections = Math.max(maximumCriticalSections, activeCriticalSections);
        enterSecond();
        activeCriticalSections -= 1;
        return transaction(join(installRoot, 'releases', VERSION, 'cua-driver'));
      }),
    });

    const overlapped = await Promise.race([
      secondEntered.then(() => true),
      new Promise<false>((resolve) => setTimeout(() => resolve(false), 250)),
    ]);
    releaseFirst();
    const settled = await Promise.allSettled([firstPromise, secondPromise]);
    const rejectionReasons = settled.flatMap((result) =>
      result.status === 'rejected'
        ? [result.reason instanceof Error ? result.reason.stack ?? result.reason.message : String(result.reason)]
        : []
    );

    expect(
      settled.every((result) => result.status === 'fulfilled'),
      `Installer promises rejected: ${rejectionReasons.join(' | ')}`
    ).toBe(true);
    expect(overlapped).toBe(false);
    expect(maximumCriticalSections).toBe(1);
    }
  );

  it.skipIf(process.platform === 'win32')(
    'restores the previous managed runtime when chmod fails after replacement',
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'newcc-cua-chmod-red-'));
      temporaryDirectories.push(root);
      const sourceRoot = join(root, 'archive-source');
      const payloadRoot = join(sourceRoot, 'payload');
      const sourceBinary = join(payloadRoot, 'cua-driver');
      mkdirSync(payloadRoot, { recursive: true });
      writeFileSync(sourceBinary, '#!/bin/sh\nprintf new-runtime\n', 'utf8');
      chmodSync(sourceBinary, 0o755);
      const archivePath = join(root, 'cua-driver.tar.gz');
      execFileSync('tar', ['-czf', archivePath, '-C', sourceRoot, '.']);
      const archiveBytes = readFileSync(archivePath);
      const manifestBytes = Buffer.from('{}');
      const { release, plan } = releaseFixture(archiveBytes, manifestBytes);
      releaseMocks.selectLatest.mockReturnValue(release);
      releaseMocks.buildPlan.mockReturnValue(plan);

      const installRoot = join(root, '.newcc', 'runtimes', 'cua-driver');
      const releasesRoot = join(installRoot, 'releases');
      const destination = join(releasesRoot, VERSION);
      const destinationBinary = join(destination, 'payload', 'cua-driver');
      mkdirSync(join(destination, 'payload'), { recursive: true });
      writeFileSync(destinationBinary, 'old-runtime', 'utf8');

      const fetchMock = vi.fn(async (input: string | URL | Request) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const responseBytes = url.includes('api.github.com')
          ? Buffer.from('[]')
          : url === release.manifestAsset.url
            ? manifestBytes
            : url === plan.asset.url
              ? archiveBytes
              : null;
        if (!responseBytes) throw new Error(`Unexpected installer URL: ${url}`);
        return new Response(responseBytes, {
          status: 200,
          headers: { 'content-length': String(responseBytes.length) },
        });
      });
      vi.stubGlobal('fetch', fetchMock);
      fsPromiseMocks.failChmodUnder = destination;
      const { installCuaDriverRuntime } =
        await import('../../electron/modules/computer-use/cua-driver-installer');

      await expect(
        installCuaDriverRuntime({
          platform: 'linux',
          arch: 'x64',
          installRoot,
        })
      ).rejects.toThrow(/simulated chmod failure/i);
      fsPromiseMocks.failChmodUnder = '';

      expect(fsPromiseMocks.failedChmodPaths).toEqual([destinationBinary]);
      expect(readFileSync(destinationBinary, 'utf8')).toBe('old-runtime');
      expect(readdirSync(releasesRoot).sort()).toEqual([VERSION]);
    }
  );
});
