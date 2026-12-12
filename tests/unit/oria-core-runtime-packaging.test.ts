import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

describe('Oria Core runtime packaging', () => {
  it('ships one architecture-specific, integrity-verifiable Oria Core runtime', async () => {
    const pkg = JSON.parse(await readFile('package.json', 'utf8'));
    expect(pkg.build.nsis.include).toBe('build/oria-installer.nsh');
    expect(await readFile(pkg.build.nsis.include, 'utf8')).toContain('oria-engine.exe');
    const resources = pkg.build.extraResources as Array<{
      from: string;
      to: string;
      filter?: string[];
    }>;
    expect(resources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          from: 'runtime/oria-engine',
          to: 'oria-engine/core',
        }),
        expect.objectContaining({
          from: 'runtime/python/${platform}-${arch}/python',
          to: 'oria-engine/python',
        }),
        expect.objectContaining({
          from: 'runtime/python/${platform}-${arch}/runtime-artifact.json',
          to: 'oria-engine/runtime-artifact.json',
        }),
        expect.objectContaining({
          from: 'runtime/engine-manifest.json',
          to: 'oria-engine/engine-manifest.json',
        }),
        expect.objectContaining({
          from: 'runtime/engine-localizations.json',
          to: 'oria-engine/engine-localizations.json',
        }),
        expect.objectContaining({
          from: 'runtime/licenses/THIRD_PARTY_HERMES_MIT.txt',
          to: 'oria-engine/licenses/THIRD_PARTY_HERMES_MIT.txt',
        }),
      ])
    );

    const source = resources.find((resource) => resource.from === 'runtime/oria-engine');
    expect(source?.filter).toEqual(
      expect.arrayContaining([
        '**/*',
        '!.git/**',
        '!.venv/**',
        '!**/__pycache__/**',
        '!**/.pytest_cache/**',
        '!**/.pytest-cache/**',
        '!apps/**',
        '!test_durations.json',
        '!**/*.egg-info/**',
      ])
    );
    expect(
      resources.some(
        (resource) =>
          /hermes/i.test(`${resource.from} ${resource.to}`) &&
          /resources\/plugins|packages\/agent-core/i.test(`${resource.from} ${resource.to}`)
      )
    ).toBe(false);
  });

  it('pins the source needed to build the missing Intel cryptography wheel', async () => {
    const manifest = JSON.parse(await readFile('runtime/engine-manifest.json', 'utf8'));
    expect(manifest.buildDependencies?.['darwin-x64']?.openssl).toMatchObject({
      version: expect.any(String),
      url: expect.stringMatching(/^https:\/\//),
      sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
  });
});
