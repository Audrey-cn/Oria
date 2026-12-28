import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';

import { describe, expect, it } from 'vitest';

import { isOriaCoreGeneratedPath } from '../../tools/oria-core-generated-paths.mjs';

describe('bundled Oria Core provenance', () => {
  it('pins source, Python artifacts, protocol and licenses', async () => {
    const manifest = JSON.parse(await readFile('runtime/engine-manifest.json', 'utf8'));

    expect(manifest).toMatchObject({
      schemaVersion: 2,
      oriaCore: {
        version: '0.22.7',
        commit: 'b200f5bc60e31588ba2cb60e288029c4a54ba5fa',
        sourceRoot: 'runtime/oria-engine',
      },
      python: { version: '3.14.9', distributionRelease: '20261021' },
      buildDependencies: {
        'darwin-x64': {
          openssl: {
            version: '3.6.3',
            url: 'https://github.com/openssl/openssl/releases/download/openssl-3.6.3/openssl-3.6.3.tar.gz',
          },
        },
      },
      entrypoint: { module: 'tui_gateway.entry', protocol: 'jsonrpc-2.0-ndjson' },
    });
    expect(manifest.oriaCore.upstreamSourceSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(manifest.oriaCore.runtimeSourceSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(manifest.oriaCore.dependencyLockSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(manifest.python.artifacts['darwin-arm64'].sha256).toBe(
      '226d696642a8a53d03b4d5b255b1c319b1575a6d44bd723a953c9f507755e36a'
    );
    expect(manifest.python.artifacts['darwin-x64'].sha256).toBe(
      'd9f7f03fe88927dea375902fe779130140fefe5d4dcdf65cdc7875cc1268f0ac'
    );
    expect(manifest.python.artifacts['linux-x64'].sha256).toBe(
      'dfa4c5a40c47f338f41658017be550c72247c391e6bfb1fa4da03ebc8451abdf'
    );
    expect(manifest.buildDependencies['darwin-x64'].openssl.sha256).toBe(
      '243a86649cf6f23eeb6a2ff2456e09e5d77dd9018a54d3d96b0c6bdd6ba6c7f1'
    );
    expect(await readFile('runtime/licenses/THIRD_PARTY_HERMES_MIT.txt', 'utf8')).toContain(
      'MIT License'
    );
    expect(await readFile('THIRD_PARTY_NOTICES.md', 'utf8')).toContain('bundled Hermes runtime');
    expect(await readFile('THIRD_PARTY_NOTICES.md', 'utf8')).toContain('Nous Research');
  });

  it('stamps the vendored version without using the enclosing NewCC git identity', async () => {
    const manifest = JSON.parse(await readFile('runtime/engine-manifest.json', 'utf8'));
    const stamp = JSON.parse(await readFile('runtime/oria-engine/install-stamp.json', 'utf8'));
    expect(stamp).toMatchObject({
      schemaVersion: 2,
      baseVersion: manifest.oriaCore.version,
      commit: manifest.oriaCore.commit,
      updateMechanism: 'external',
      distribution: 'newcc',
    });
  });

  it('records every old-base localization with one approved, explained reason', async () => {
    const localizations = JSON.parse(await readFile('runtime/engine-localizations.json', 'utf8'));
    const approvedReasons = new Set([
      'newcc-profile-lifecycle',
      'newcc-profile-handoff',
      'newcc-semantic-archive',
      'newcc-model-runtime',
      'newcc-provider-safety',
      'newcc-messaging',
      'newcc-project-workspace',
      'newcc-turn-queue',
      'newcc-runtime-integration',
      'newcc-windows-compatibility',
      'newcc-instance-isolation',
      'newcc-instance-isolation-upstream-v0.23.5',
      'newcc-runtime-integration-upstream-v0.23.5',
      'upstream-v0.23.5-cherry-pick',
      'upstream-v1.0.0-cherry-pick',
      'oria-brand-hygiene',
      'oria-core-runtime-names',
      'oria-rpe-workflow-integration',
      'oria-local-skill-recall',
      'oria-engineering-controls',
      'oria-ssh-target',
      'oria-tool-effect-receipts',
      'oria-cron-redelivery',
      'oria-connector-ecosystem',
    ]);

    expect(localizations.schemaVersion).toBe(2);
    expect(localizations.baseCommit).toBe('b200f5bc60e31588ba2cb60e288029c4a54ba5fa');
    expect(new Set(Object.keys(localizations.reasons))).toEqual(approvedReasons);
    expect(
      Object.values(localizations.reasons).every(
        (explanation) => typeof explanation === 'string' && /\S/.test(explanation)
      )
    ).toBe(true);
    expect(
      localizations.added
        .filter((item: { reason: string }) => item.reason === 'oria-tool-effect-receipts')
        .map((item: { path: string }) => item.path)
        .sort()
    ).toEqual([
      'agent/tool_effects.py',
      'oria_core_state_tool_effects.py',
      'tests/gateway/test_effect_continuation.py',
      'tests/gateway/test_tool_effect_receipts.py',
    ]);
    expect(localizations.modified.length).toBeGreaterThan(0);
    expect(localizations.added.length).toBeGreaterThan(0);
    expect(localizations.deleted).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'hermes_cli/__init__.py',
          reason: 'oria-core-runtime-names',
        }),
      ])
    );
    expect(localizations.added).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'oria_core_cli/__init__.py',
          reason: 'oria-core-runtime-names',
        }),
      ])
    );
    for (const item of localizations.deleted) {
      expect(item.upstreamSha256).toMatch(/^[a-f0-9]{64}$/);
    }
    for (const item of [
      ...localizations.modified,
      ...localizations.added,
      ...localizations.deleted,
    ]) {
      expect(approvedReasons.has(item.reason)).toBe(true);
      expect(isOriaCoreGeneratedPath(item.path)).toBe(false);
    }
  });

  it('separates upstream-ignored build metadata from imported source', () => {
    expect(isOriaCoreGeneratedPath('hermes_agent.egg-info/PKG-INFO')).toBe(true);
    expect(isOriaCoreGeneratedPath('.venv/lib/python3.12/site-packages/example.py')).toBe(true);
    expect(isOriaCoreGeneratedPath('.pytest-cache/.gw-adapter-guard.lock')).toBe(true);
    expect(isOriaCoreGeneratedPath('apps/desktop/build/electron-types/electron/main.js')).toBe(
      true
    );
    expect(isOriaCoreGeneratedPath('apps/desktop/dist/electron-main.mjs')).toBe(true);
    expect(isOriaCoreGeneratedPath('test_durations.json')).toBe(true);
    expect(isOriaCoreGeneratedPath('./.venv\\lib\\python3.14\\site-packages\\example.py')).toBe(
      true
    );
    expect(isOriaCoreGeneratedPath('agent/agent_loop.py')).toBe(false);
    expect(isOriaCoreGeneratedPath('apps/desktop/src/main.ts')).toBe(false);
    expect(isOriaCoreGeneratedPath('tests/tui_gateway/test_profiles_management.py')).toBe(false);
  });

  it('matches the vendored Oria Core source tree with the same afterPack verifier (R10-D01)', async () => {
    // afterPack runs `node tools/verify-oria-core-source.mjs` before sealing the
    // packaged tree. Keep that check in unit tests so a stale localization
    // manifest or runtimeSourceSha256 fails before packaging, not in
    // electron-builder.
    // A cold scan of 22k files can exceed two minutes during parallel builds.
    // Bound the child itself so a stalled scan cannot block the test worker.
    const { stdout, stderr } = await promisify(execFile)(
      process.execPath,
      [resolve('tools/verify-oria-core-source.mjs')],
      { encoding: 'utf8', timeout: 300_000, killSignal: 'SIGKILL' }
    );
    const output = (stdout + stderr).trim();
    expect(output).toMatch(
      /Verified Oria Core 0\.22\.7 source b200f5bc60e31588ba2cb60e288029c4a54ba5fa/
    );
    expect(output).toMatch(/0 unlisted/);
  }, 330_000);
});
