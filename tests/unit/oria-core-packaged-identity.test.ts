import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadConfigFromFile } from 'electron-vite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createOriaCoreRuntimeComposition } from '../../electron/app/agent-runtime-composition';
import * as migration from '../../electron/modules/oria-engine/instance-layout-migration';
import { readOriaCoreRuntimeManifest } from '../../electron/modules/oria-engine/manifest';
import type { OriaCoreRuntimeTarget } from '../../electron/modules/oria-engine/types';
import { resolvePythonArtifact } from '../../tools/prepare-oria-core-python.mjs';

const original = await readFile('runtime/engine-manifest.json');
const pin = createHash('sha256').update(original).digest('hex');
const manifest = JSON.parse(original.toString('utf8'));
const { oriaCore } = manifest;
let root: string;
let runtime: string;
let manifestPath: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'oria-build-'));
  runtime = path.join(root, 'oria-engine');
  await mkdir(runtime);
  manifestPath = path.join(runtime, 'engine-manifest.json');
  await writeFile(manifestPath, original);
  vi.stubGlobal('__ORIA_ENGINE_MANIFEST_SHA256__', pin);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await rm(root, { recursive: true, force: true });
});

async function writeArtifacts(
  target: OriaCoreRuntimeTarget,
  runtimeDigest = oriaCore.runtimeSourceSha256,
  sourceDigest = runtimeDigest
) {
  const python = resolvePythonArtifact(manifest.python, target);
  await writeFile(
    path.join(runtime, 'runtime-artifact.json'),
    JSON.stringify({
      schemaVersion: 2,
      target,
      oriaCoreVersion: oriaCore.version,
      oriaCoreCommit: oriaCore.commit,
      upstreamSourceSha256: oriaCore.upstreamSourceSha256,
      runtimeSourceSha256: runtimeDigest,
      dependencyLockSha256: oriaCore.dependencyLockSha256,
      pythonVersion: python.version,
      distributionRelease: python.distributionRelease,
      sourceArchiveSha256: python.sha256,
    })
  );
  await writeFile(
    path.join(runtime, 'source-artifact.json'),
    JSON.stringify({
      schemaVersion: 2,
      runtimeSourceSha256: sourceDigest,
    })
  );
}

it('embeds the verified manifest digest in the Electron main process only', async () => {
  const { config } = await loadConfigFromFile(
    { command: 'build', mode: 'production' },
    path.resolve('electron.vite.config.ts')
  );
  expect(config.main?.define?.__ORIA_ENGINE_MANIFEST_SHA256__).toBe(JSON.stringify(pin));
  expect(config.preload?.define?.__ORIA_ENGINE_MANIFEST_SHA256__).toBeUndefined();
  expect(config.renderer?.define?.__ORIA_ENGINE_MANIFEST_SHA256__).toBeUndefined();
});

it('rejects a coherent stale resource set with the same upstream version and commit before adopting an instance', async () => {
  const adopt = vi.spyOn(migration, 'adoptCoreInstanceLayout');
  const stale = 'f'.repeat(64);
  await writeFile(manifestPath, original.toString().replace(oriaCore.runtimeSourceSha256, stale));
  await writeArtifacts('linux-x64', stale);
  // No Python or core directory. The mismatch must take priority over a later filesystem error.
  await expect(
    createOriaCoreRuntimeComposition({
      appPath: root,
      resourcesPath: root,
      isPackaged: true,
      appVersion: '1.0.0-beta.10',
      platform: 'linux',
      arch: 'x64',
      userDataPath: path.join(root, 'data'),
      env: { HOME: root },
    })
  ).rejects.toMatchObject({ code: 'ORIA_CORE_RUNTIME_INVALID', field: 'engine-manifest.json' });
  expect(adopt).not.toHaveBeenCalled();
  // Source checkouts can still read a different valid engine.
  await expect(readOriaCoreRuntimeManifest(manifestPath)).resolves.toMatchObject({
    oriaCore: { runtimeSourceSha256: stale },
  });
});

it('fails closed when a packaged build is missing its manifest digest', async () => {
  await writeArtifacts('linux-x64');
  vi.unstubAllGlobals();
  await expect(readOriaCoreRuntimeManifest(manifestPath, 'linux-x64')).rejects.toMatchObject({
    code: 'ORIA_CORE_RUNTIME_INVALID',
    field: 'engine-manifest.json',
  });
});

it.each(['darwin-arm64', 'darwin-x64', 'linux-x64', 'win32-x64', 'win32-arm64'] as const)(
  'accepts the matching packaged records for %s',
  async (target) => {
    await writeArtifacts(target);
    await expect(readOriaCoreRuntimeManifest(manifestPath, target)).resolves.toEqual(manifest);
  }
);

it.each(['source-artifact.json', 'runtime-artifact.json'])(
  'rejects stale, malformed or missing %s',
  async (name) => {
    const digest = oriaCore.runtimeSourceSha256;
    const stale = 'f'.repeat(64);
    await writeArtifacts(
      'win32-x64',
      name === 'runtime-artifact.json' ? stale : digest,
      name === 'source-artifact.json' ? stale : digest
    );
    const failure = { code: 'ORIA_CORE_RUNTIME_INVALID', field: name };
    await expect(readOriaCoreRuntimeManifest(manifestPath, 'win32-x64')).rejects.toMatchObject(
      failure
    );
    await writeFile(path.join(runtime, name), '{');
    await expect(readOriaCoreRuntimeManifest(manifestPath, 'win32-x64')).rejects.toMatchObject(
      failure
    );
    await rm(path.join(runtime, name));
    await expect(readOriaCoreRuntimeManifest(manifestPath, 'win32-x64')).rejects.toMatchObject(
      failure
    );
  }
);

it('rejects the wrong Python target even with the correct source digest', async () => {
  await writeArtifacts('win32-x64');
  await expect(readOriaCoreRuntimeManifest(manifestPath, 'win32-arm64')).rejects.toMatchObject({
    code: 'ORIA_CORE_RUNTIME_INVALID',
    field: 'runtime-artifact.json',
  });
});
