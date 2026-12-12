import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  OriaCoreRuntimeValidationError,
  readOriaCoreRuntimeManifest,
} from '../../electron/modules/oria-engine/manifest';
import { resolvePythonArtifact } from '../../tools/prepare-oria-core-python.mjs';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true }))
  );
});

async function writeManifest(mutator: (value: Record<string, unknown>) => void) {
  const directory = await mkdtemp(path.join(tmpdir(), 'oria-core-manifest-'));
  temporaryDirectories.push(directory);
  const value = JSON.parse(await readFile('runtime/engine-manifest.json', 'utf8'));
  mutator(value);
  const manifestPath = path.join(directory, 'manifest.json');
  await writeFile(manifestPath, JSON.stringify(value), 'utf8');
  return manifestPath;
}

describe('Oria Core runtime manifest', () => {
  it('accepts the committed runtime manifest v2', async () => {
    const manifest = await readOriaCoreRuntimeManifest('runtime/engine-manifest.json');

    expect(manifest.oriaCore).toMatchObject({
      version: '0.22.7',
      commit: 'b200f5bc60e31588ba2cb60e288029c4a54ba5fa',
    });
    expect(resolvePythonArtifact(manifest.python, 'darwin-x64')).toMatchObject({
      version: '3.14.11',
      distributionRelease: '20261208',
      url: expect.stringContaining('/20261208/cpython-3.14.11+20261208-x86_64-apple-darwin-'),
    });
    for (const target of ['darwin-arm64', 'win32-arm64', 'win32-x64', 'linux-x64']) {
      expect(resolvePythonArtifact(manifest.python, target)).toMatchObject({
        version: '3.14.9',
        distributionRelease: '20261021',
        url: expect.stringContaining('/20261021/cpython-3.14.9+20261021-'),
      });
    }
  });

  it.each([
    ['schemaVersion', (value: Record<string, any>) => (value.schemaVersion = 1)],
    ['oriaCore.commit', (value: Record<string, any>) => (value.oriaCore.commit = 'A'.repeat(40))],
    ['oriaCore.version', (value: Record<string, any>) => (value.oriaCore.version = '  ')],
    ['python.version', (value: Record<string, any>) => (value.python.version = '3.12.13')],
    [
      'oriaCore.upstreamSourceSha256',
      (value: Record<string, any>) => (value.oriaCore.upstreamSourceSha256 = 'bad'),
    ],
    [
      'oriaCore.runtimeSourceSha256',
      (value: Record<string, any>) => (value.oriaCore.runtimeSourceSha256 = 'bad'),
    ],
    [
      'python.artifacts.darwin-x64.version',
      (value: Record<string, any>) => (value.python.artifacts['darwin-x64'].version = '3.14.9'),
    ],
    [
      'python.artifacts.darwin-x64.distributionRelease',
      (value: Record<string, any>) =>
        delete value.python.artifacts['darwin-x64'].distributionRelease,
    ],
    [
      'python.artifacts.darwin-arm64.version',
      (value: Record<string, any>) => (value.python.artifacts['darwin-arm64'].version = '3.14.11'),
    ],
    ['unknown', (value: Record<string, any>) => (value.unexpected = true)],
  ])('rejects an invalid %s field', async (field, mutate) => {
    const manifestPath = await writeManifest(mutate);

    await expect(readOriaCoreRuntimeManifest(manifestPath)).rejects.toMatchObject<
      Partial<OriaCoreRuntimeValidationError>
    >({ field });
  });

  it('accepts a different well-formed Hermes version and commit identity', async () => {
    const manifestPath = await writeManifest((value: Record<string, any>) => {
      value.oriaCore.version = 'fixture-version';
      value.oriaCore.commit = '0'.repeat(40);
    });

    await expect(readOriaCoreRuntimeManifest(manifestPath)).resolves.toMatchObject({
      oriaCore: { version: 'fixture-version', commit: '0'.repeat(40) },
    });
  });
});
