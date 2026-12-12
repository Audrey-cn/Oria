import { describe, expect, it, vi } from 'vitest';
import {
  buildCuaDriverReleasePlan,
  installCuaDriverRuntime,
  selectLatestCuaDriverRelease,
  validateCuaArchiveEntries,
  verifyCuaDriverDownload,
  type CuaDriverInstallState,
} from '../../electron/modules/computer-use/cua-driver-installer';

const VERSION = '0.12.6';
const TAG = `cua-driver-rs-v${VERSION}`;
const ASSET_NAME = `cua-driver-rs-${VERSION}-darwin-universal.tar.gz`;
const ARCHIVE_BYTES = 51_350_611;
const ARCHIVE_SHA256 = 'c86d6a9ccb074e6e3bc17292adc31b9c76933c646cb2b52a7d8813429a5a6e6f';
const MANIFEST_BYTES = 4_695;
const MANIFEST_SHA256 = '08b5c02c9d3932e6d0f844e55fd9467d78ff1b12a700487be40b53a65f6e140e';
const NEXT_VERSION = '0.14.2';
const NEXT_ARCHIVE_BYTES = 59_095_929;
const NEXT_ARCHIVE_SHA256 = 'efc8f88a2f6e7424ab68d080331fd6aa94ef699153f2631d7a9214515151098c';
const NEXT_MANIFEST_BYTES = 5_042;
const NEXT_MANIFEST_SHA256 = 'c302421ab68a778aad815d9442f2fcb5357b060701cae8fdeaa6ffbe8d2d5ece';
const LATEST_VERSION = '0.19.2';
const LATEST_ARCHIVE_BYTES = 64_208_192;
const LATEST_ARCHIVE_SHA256 = '33f924cd01ea0e0ce2d3c3b1ac4d983e4e242eec913dd65cd3c1d7ddb142420d';
const LATEST_MANIFEST_BYTES = 5_743;
const LATEST_MANIFEST_SHA256 = '0479bd0b35e1232bed8f7b24d84e3966ca93eb4a73c85f775bddf0f6f8257c09';

function release(version = VERSION, overrides: Record<string, unknown> = {}) {
  const tag = `cua-driver-rs-v${version}`;
  const assetName = `cua-driver-rs-${version}-darwin-universal.tar.gz`;
  const isNext = version === NEXT_VERSION;
  const isLatest = version === LATEST_VERSION;
  return {
    tag_name: tag,
    draft: false,
    prerelease: true,
    assets: [
      {
        name: 'release-manifest.json',
        size: isLatest ? LATEST_MANIFEST_BYTES : isNext ? NEXT_MANIFEST_BYTES : MANIFEST_BYTES,
        digest: `sha256:${isLatest ? LATEST_MANIFEST_SHA256 : isNext ? NEXT_MANIFEST_SHA256 : MANIFEST_SHA256}`,
        browser_download_url: `https://github.com/trycua/cua/releases/download/${tag}/release-manifest.json`,
      },
      {
        name: assetName,
        size: isLatest ? LATEST_ARCHIVE_BYTES : isNext ? NEXT_ARCHIVE_BYTES : ARCHIVE_BYTES,
        digest: `sha256:${isLatest ? LATEST_ARCHIVE_SHA256 : isNext ? NEXT_ARCHIVE_SHA256 : ARCHIVE_SHA256}`,
        browser_download_url: `https://github.com/trycua/cua/releases/download/${tag}/${assetName}`,
      },
    ],
    ...overrides,
  };
}

function manifest(version = VERSION, overrides: Record<string, unknown> = {}) {
  const assetName = `cua-driver-rs-${version}-darwin-universal.tar.gz`;
  return {
    schemaVersion: 1,
    repository: 'trycua/cua',
    product: 'cua-driver-rs',
    tag: `cua-driver-rs-v${version}`,
    version,
    assets: [{ name: assetName, bytes: ARCHIVE_BYTES, sha256: ARCHIVE_SHA256 }],
    ...overrides,
  };
}

describe('CUA Driver verified release installer', () => {
  it('selects only a release pinned by NewCC even when a newer untrusted tag exists', () => {
    const selected = selectLatestCuaDriverRelease([
      release('0.12.9'),
      release('0.12.10'),
      release('0.13.1'),
      release('0.12.6'),
      release(NEXT_VERSION),
      release(LATEST_VERSION),
      release('0.15.0'),
      release('9.9.9', { draft: true }),
      release('99.0.0', { tag_name: 'another-product-v99.0.0' }),
    ]);

    expect(selected.tag).toBe('cua-driver-rs-v0.19.2');
    expect(selected.version).toBe('0.19.2');
    expect(selected).toMatchObject({
      prerelease: true,
      releaseChannel: 'prerelease',
    });
    expect(() => selectLatestCuaDriverRelease([release(VERSION, { prerelease: false })])).toThrow(
      /trusted|pinned/i
    );
    expect(() => selectLatestCuaDriverRelease([release('0.13.1')])).toThrow(/trusted|pinned/i);
  });

  it('accepts only the pinned trycua GitHub release URL and cross-checks API and manifest digests', () => {
    const selected = selectLatestCuaDriverRelease([release()]);
    expect(
      buildCuaDriverReleasePlan({
        release: selected,
        manifest: manifest(),
        platform: 'darwin',
        arch: 'arm64',
      })
    ).toMatchObject({
      version: VERSION,
      tag: TAG,
      asset: {
        name: ASSET_NAME,
        bytes: ARCHIVE_BYTES,
        sha256: ARCHIVE_SHA256,
      },
    });

    const maliciousRelease = release(VERSION, {
      assets: [
        release().assets[0],
        {
          ...release().assets[1],
          browser_download_url: `https://attacker.invalid/${ASSET_NAME}`,
        },
      ],
    });
    expect(() =>
      buildCuaDriverReleasePlan({
        release: selectLatestCuaDriverRelease([maliciousRelease]),
        manifest: manifest(),
        platform: 'darwin',
        arch: 'arm64',
      })
    ).toThrow(/GitHub release URL/i);

    expect(() =>
      buildCuaDriverReleasePlan({
        release: selectLatestCuaDriverRelease([release()]),
        manifest: manifest(VERSION, {
          assets: [{ name: ASSET_NAME, bytes: ARCHIVE_BYTES, sha256: 'b'.repeat(64) }],
        }),
        platform: 'darwin',
        arch: 'arm64',
      })
    ).toThrow(/digest/i);
  });

  it('fails closed on wrong repository, product, tag, unsupported targets, or oversized assets', () => {
    const selected = selectLatestCuaDriverRelease([release()]);
    for (const invalidManifest of [
      manifest(VERSION, { repository: 'attacker/fork' }),
      manifest(VERSION, { product: 'another-product' }),
      manifest(VERSION, { tag: 'cua-driver-rs-v9.9.9' }),
    ]) {
      expect(() =>
        buildCuaDriverReleasePlan({
          release: selected,
          manifest: invalidManifest,
          platform: 'darwin',
          arch: 'arm64',
        })
      ).toThrow();
    }

    expect(() =>
      buildCuaDriverReleasePlan({
        release: selected,
        manifest: manifest(),
        platform: 'freebsd',
        arch: 'arm64',
      })
    ).toThrow(/unsupported/i);

    const oversized = release(VERSION, {
      assets: [release().assets[0], { ...release().assets[1], size: 300 * 1024 * 1024 }],
    });
    expect(() =>
      buildCuaDriverReleasePlan({
        release: selectLatestCuaDriverRelease([oversized]),
        manifest: manifest(VERSION, {
          assets: [{ name: ASSET_NAME, bytes: 300 * 1024 * 1024, sha256: ARCHIVE_SHA256 }],
        }),
        platform: 'darwin',
        arch: 'arm64',
      })
    ).toThrow(/size/i);
  });

  it('rejects absolute paths, traversal, and escaping archive links before extraction', () => {
    expect(() =>
      validateCuaArchiveEntries([
        { path: `${ASSET_NAME}/CuaDriver.app/Contents/MacOS/cua-driver`, type: 'file' },
        { path: '../escape', type: 'file' },
      ])
    ).toThrow(/unsafe archive path/i);
    expect(() => validateCuaArchiveEntries([{ path: '/tmp/escape', type: 'file' }])).toThrow(
      /unsafe archive path/i
    );
    expect(() =>
      validateCuaArchiveEntries([
        { path: 'bundle/link', type: 'symlink', linkTarget: '../../outside' },
      ])
    ).toThrow(/unsafe archive link/i);
    expect(() =>
      validateCuaArchiveEntries([
        { path: 'bundle/link', type: 'symlink', linkTarget: '../shared/inside' },
      ])
    ).not.toThrow();
  });

  it('verifies both downloaded byte count and SHA-256 before installation', () => {
    const plan = buildCuaDriverReleasePlan({
      release: selectLatestCuaDriverRelease([release()]),
      manifest: manifest(),
      platform: 'darwin',
      arch: 'arm64',
    });

    expect(() =>
      verifyCuaDriverDownload(plan, {
        path: '/tmp/cua-driver.tar.gz',
        bytes: ARCHIVE_BYTES,
        sha256: ARCHIVE_SHA256,
      })
    ).not.toThrow();
    expect(() =>
      verifyCuaDriverDownload(plan, {
        path: '/tmp/cua-driver.tar.gz',
        bytes: ARCHIVE_BYTES,
        sha256: '0'.repeat(64),
      })
    ).toThrow(/checksum/i);
  });

  it('completes first-run install through verified phases and returns only a matching runtime', async () => {
    const states: CuaDriverInstallState[] = [];
    const commit = vi.fn(async () => undefined);
    const rollback = vi.fn(async () => undefined);
    const installArchive = vi.fn(async () => ({
      binaryPath: '/Applications/CuaDriver.app/Contents/MacOS/cua-driver',
      commit,
      rollback,
    }));
    const runtime = await installCuaDriverRuntime({
      platform: 'darwin',
      arch: 'arm64',
      onState: (state) => states.push(state),
      dependencies: {
        listReleases: async () => [release()],
        loadManifest: async () => manifest(),
        downloadAsset: async () => ({
          path: '/tmp/cua-driver.tar.gz',
          bytes: ARCHIVE_BYTES,
          sha256: ARCHIVE_SHA256,
        }),
        installArchive,
        probeRuntime: () => ({
          installed: true,
          version: VERSION,
          binaryPath: '/Applications/CuaDriver.app/Contents/MacOS/cua-driver',
          mcpCommand: '/Applications/CuaDriver.app/Contents/MacOS/cua-driver',
          mcpArgs: ['mcp'],
        }),
        cleanup: async () => undefined,
      },
    });

    expect(installArchive).toHaveBeenCalledOnce();
    expect(commit).toHaveBeenCalledOnce();
    expect(rollback).not.toHaveBeenCalled();
    expect(runtime).toMatchObject({ installed: true, version: VERSION });
    expect(states.map((state) => state.phase)).toEqual([
      'resolving-release',
      'downloading',
      'verifying',
      'installing',
      'ready',
    ]);
  });

  it('never installs or reports ready after a checksum mismatch', async () => {
    const installArchive = vi.fn();
    await expect(
      installCuaDriverRuntime({
        platform: 'darwin',
        arch: 'arm64',
        dependencies: {
          listReleases: async () => [release()],
          loadManifest: async () => manifest(),
          downloadAsset: async () => ({
            path: '/tmp/cua-driver.tar.gz',
            bytes: ARCHIVE_BYTES,
            sha256: '0'.repeat(64),
          }),
          installArchive,
          probeRuntime: vi.fn(),
          cleanup: async () => undefined,
        },
      })
    ).rejects.toThrow(/checksum/i);
    expect(installArchive).not.toHaveBeenCalled();
  });

  it('rolls back the replaced runtime when its manifest probe fails before commit', async () => {
    const commit = vi.fn(async () => undefined);
    const rollback = vi.fn(async () => undefined);

    await expect(
      installCuaDriverRuntime({
        platform: 'darwin',
        arch: 'arm64',
        dependencies: {
          listReleases: async () => [release()],
          loadManifest: async () => manifest(),
          downloadAsset: async () => ({
            path: '/tmp/cua-driver.tar.gz',
            bytes: ARCHIVE_BYTES,
            sha256: ARCHIVE_SHA256,
          }),
          installArchive: async () => ({
            binaryPath: '/Applications/CuaDriver.app/Contents/MacOS/cua-driver',
            commit,
            rollback,
          }),
          probeRuntime: () => ({ installed: false, error: 'manifest failed' }),
          cleanup: async () => undefined,
        },
      })
    ).rejects.toThrow(/manifest/i);

    expect(commit).not.toHaveBeenCalled();
    expect(rollback).toHaveBeenCalledOnce();
  });

  it('rolls back both activation and runtime when first-run enablement fails to commit', async () => {
    const activationRollback = vi.fn(async () => undefined);
    const runtimeRollback = vi.fn(async () => undefined);

    await expect(
      installCuaDriverRuntime({
        platform: 'darwin',
        arch: 'arm64',
        activate: async () => ({ rollback: activationRollback }),
        dependencies: {
          listReleases: async () => [release()],
          loadManifest: async () => manifest(),
          downloadAsset: async () => ({
            path: '/tmp/cua-driver.tar.gz',
            bytes: ARCHIVE_BYTES,
            sha256: ARCHIVE_SHA256,
          }),
          installArchive: async () => ({
            binaryPath: '/Applications/CuaDriver.app/Contents/MacOS/cua-driver',
            commit: async () => {
              throw new Error('commit failed');
            },
            rollback: runtimeRollback,
          }),
          probeRuntime: () => ({
            installed: true,
            version: VERSION,
            binaryPath: '/Applications/CuaDriver.app/Contents/MacOS/cua-driver',
            mcpCommand: '/Applications/CuaDriver.app/Contents/MacOS/cua-driver',
            mcpArgs: ['mcp'],
          }),
          cleanup: async () => undefined,
        },
      })
    ).rejects.toThrow(/commit failed/i);

    expect(activationRollback).toHaveBeenCalledOnce();
    expect(runtimeRollback).toHaveBeenCalledOnce();
  });

  it('does not let an untrusted discovered runtime skip the pinned download', async () => {
    const downloadAsset = vi.fn(async () => ({
      path: '/tmp/cua-driver.tar.gz',
      bytes: ARCHIVE_BYTES,
      sha256: ARCHIVE_SHA256,
    }));
    const commit = vi.fn(async () => undefined);

    await installCuaDriverRuntime({
      platform: 'darwin',
      arch: 'arm64',
      currentRuntime: {
        installed: true,
        version: '99.0.0',
        binaryPath: '/tmp/attacker/cua-driver',
        mcpCommand: '/tmp/attacker/cua-driver',
      },
      dependencies: {
        listReleases: async () => [release()],
        loadManifest: async () => manifest(),
        downloadAsset,
        installArchive: async () => ({
          binaryPath: '/Applications/CuaDriver.app/Contents/MacOS/cua-driver',
          commit,
          rollback: async () => undefined,
        }),
        probeRuntime: () => ({
          installed: true,
          trusted: true,
          provenance: 'verified-release',
          version: VERSION,
          binaryPath: '/Applications/CuaDriver.app/Contents/MacOS/cua-driver',
          mcpCommand: '/Applications/CuaDriver.app/Contents/MacOS/cua-driver',
          mcpArgs: ['mcp'],
        }),
        cleanup: async () => undefined,
      },
    });

    expect(downloadAsset).toHaveBeenCalledOnce();
    expect(commit).toHaveBeenCalledOnce();
  });

  it('still runs first-run activation when a trusted current runtime needs no download', async () => {
    const activate = vi.fn(async () => ({ rollback: vi.fn(async () => undefined) }));
    const downloadAsset = vi.fn();
    const currentRuntime = {
      installed: true as const,
      trusted: true as const,
      provenance: 'verified-system' as const,
      version: VERSION,
      binaryPath: '/Applications/CuaDriver.app/Contents/MacOS/cua-driver',
      mcpCommand: '/Applications/CuaDriver.app/Contents/MacOS/cua-driver',
      mcpArgs: ['mcp'],
    };

    await expect(
      installCuaDriverRuntime({
        platform: 'darwin',
        arch: 'arm64',
        currentRuntime,
        activate,
        dependencies: {
          listReleases: async () => [release()],
          loadManifest: vi.fn(),
          downloadAsset,
          installArchive: vi.fn(),
          probeRuntime: vi.fn(),
          cleanup: async () => undefined,
        },
      })
    ).resolves.toEqual(currentRuntime);

    expect(activate).toHaveBeenCalledOnce();
    expect(activate).toHaveBeenCalledWith(currentRuntime);
    expect(downloadAsset).not.toHaveBeenCalled();
  });
});
