import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  engineSearchDirectories,
  testEngineBinary,
} from '../../electron/modules/cli-agent-bot/discovery';
import {
  isModelCompatibleWithCliEngine,
  RoutingPolicyStore,
} from '../../electron/modules/cli-agent-bot/routing-policy';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'oria-routing-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('CLI routing policy', () => {
  it('defaults every slot to Oria Core and follows the primary model', () => {
    const policy = new RoutingPolicyStore(root).get();
    expect(policy.routingEnabled).toBe(true);
    expect(policy.engines['codex-cli']).toEqual({ authMode: 'local-native' });
    expect(Object.keys(policy.engines)).toEqual([
      'codex-cli',
      'claude-code',
      'antigravity-cli',
      'grok-cli',
    ]);
    expect(policy.slots).toEqual({
      architecture: { engine: 'oria-core', model: 'default' },
      frontend: { engine: 'oria-core', model: 'default' },
      coding: { engine: 'oria-core', model: 'default' },
      docs: { engine: 'oria-core', model: 'default' },
      fast_utility: { engine: 'oria-core', model: 'default' },
    });
  });

  it('persists routes, binary overrides and injection settings across store instances', () => {
    const store = new RoutingPolicyStore(root);
    const policy = store.get();
    policy.routingEnabled = true;
    policy.slots.frontend = { engine: 'oria-core', model: 'api:openrouter/vendor/model' };
    policy.slots.fast_utility = { engine: 'codex-cli', model: 'api:openrouter/vendor/fast-model' };
    policy.engines['claude-code'] = {
      authMode: 'oria-inject',
      customBinaryPath: join(root, 'custom claude'),
      injectedProviderId: 'anthropic',
      injectedModelId: 'some-model',
    };
    expect(store.save(policy)).toEqual(policy);
    expect(new RoutingPolicyStore(root).get()).toEqual(policy);
  });

  it('migrates legacy CLI, direct API, default, and fallback values even from a disabled policy', () => {
    const store = new RoutingPolicyStore(root);
    const legacy = {
      routingEnabled: false,
      engines: {},
      slots: {
        coding: { target: 'cli:codex-cli', fallback: 'api:deepseek/deepseek-chat' },
        docs: { target: 'api:openrouter/vendor/model' },
        frontend: { target: 'oria-default' },
      },
    };
    writeFileSync(join(root, 'routing-policy.json'), JSON.stringify(legacy));
    expect(store.get().routingEnabled).toBe(true);
    expect(store.resolveTaskRoute('coding')).toEqual({
      engine: 'codex-cli',
      model: 'default',
      fallback: { engine: 'oria-core', model: 'api:deepseek/deepseek-chat' },
    });
    expect(store.get().slots.docs).toEqual({
      engine: 'oria-core',
      model: 'api:openrouter/vendor/model',
    });
    expect(store.get().slots.frontend).toEqual({ engine: 'oria-core', model: 'default' });
    expect(store.save(legacy)).toEqual(store.get());
  });

  it('filters by the CLI protocol and accepts native and custom provider aliases', () => {
    expect(isModelCompatibleWithCliEngine('oria-core', 'any-provider')).toBe(true);
    expect(isModelCompatibleWithCliEngine('claude-code', 'mimo')).toBe(true);
    expect(isModelCompatibleWithCliEngine('claude-code', 'qwen')).toBe(false);
    expect(isModelCompatibleWithCliEngine('codex-cli', 'custom:team')).toBe(true);
    expect(isModelCompatibleWithCliEngine('codex-cli', 'anthropic')).toBe(false);
    expect(isModelCompatibleWithCliEngine('antigravity-cli', 'google')).toBe(true);
    expect(isModelCompatibleWithCliEngine('antigravity-cli', 'openrouter')).toBe(false);
    expect(isModelCompatibleWithCliEngine('grok-cli', 'grok')).toBe(true);
    expect(isModelCompatibleWithCliEngine('grok-cli', 'gemini')).toBe(false);
  });

  it('redacts secrets in responses and preserves them through autosave', () => {
    const store = new RoutingPolicyStore(root);
    const policy = store.get();
    policy.engines['codex-cli'].extraEnv = {
      SERVICE_API_KEY: 'private-value',
      PROXY: 'https://user:pass@example.com',
      LOG_LEVEL: 'info',
    };
    const publicPolicy = store.save(policy);
    expect(publicPolicy.engines['codex-cli'].extraEnv).toEqual({
      SERVICE_API_KEY: '[redacted]',
      PROXY: '[redacted]',
      LOG_LEVEL: 'info',
    });
    publicPolicy.routingEnabled = true;
    expect(store.save(publicPolicy)).toEqual(store.get());
    const path = join(root, 'routing-policy.json');
    expect(readFileSync(path, 'utf8')).toContain('private-value');
    expect(readFileSync(path, 'utf8')).not.toContain('[redacted]');
    if (process.platform !== 'win32') expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it('recovers individual defaults from incomplete or invalid stored slots', () => {
    writeFileSync(
      join(root, 'routing-policy.json'),
      JSON.stringify({
        routingEnabled: true,
        slots: {
          coding: { target: 'cli:codex-cli', fallback: 'invalid' },
          docs: { target: 'invalid' },
        },
      })
    );
    const policy = new RoutingPolicyStore(root).get();
    expect(policy.routingEnabled).toBe(true);
    expect(policy.slots.coding).toEqual({ engine: 'codex-cli', model: 'default' });
    expect(policy.slots.docs).toEqual({ engine: 'oria-core', model: 'default' });
  });

  it('loads and resaves a legacy four-slot policy with Fast Utility set to Oria default', () => {
    const store = new RoutingPolicyStore(root);
    const { fast_utility: _fastUtility, ...legacySlots } = store.get().slots;
    const frontend = { engine: 'claude-code', model: 'default' };
    const path = join(root, 'routing-policy.json');
    writeFileSync(
      path,
      JSON.stringify({
        ...store.get(),
        routingEnabled: true,
        slots: { ...legacySlots, frontend: { target: 'cli:claude-code' } },
      })
    );

    const policy = store.get();
    expect(policy).toMatchObject({
      routingEnabled: true,
      slots: { ...legacySlots, frontend, fast_utility: { engine: 'oria-core', model: 'default' } },
    });
    store.save(policy);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(policy);
  });
});

describe.skipIf(process.platform === 'win32')('CLI engine discovery', () => {
  it('stops an unresponsive override at the version probe deadline', async () => {
    const binary = join(root, 'slow-engine');
    writeFileSync(binary, '#!/bin/sh\nexec /bin/sleep 30\n', { mode: 0o700 });
    const result = await testEngineBinary('claude-code', [], {}, binary);
    expect(result).toMatchObject({ ok: false, path: binary, error: 'Version probe timed out.' });
    expect(result.latencyMs).toBeGreaterThanOrEqual(2900);
    expect(result.latencyMs).toBeLessThan(4000);
  }, 5500);

  it('scans PATH and version-manager locations and honors an explicit override', async () => {
    const pathBin = join(root, 'path bin');
    const nvmBin = join(root, '.nvm/versions/node/v22.1.0/bin');
    mkdirSync(pathBin, { recursive: true });
    mkdirSync(nvmBin, { recursive: true });
    const claude = join(pathBin, 'claude');
    const codex = join(nvmBin, 'codex');
    const override = join(root, 'custom binary');
    for (const [file, version] of [
      [claude, '1.0.0'],
      [codex, '2.0.0'],
      [override, '3.0.0'],
    ]) {
      writeFileSync(file, `#!/bin/sh\nprintf '%s\\n' '${version}'\n`, { mode: 0o700 });
    }
    const candidates = engineSearchDirectories(root, pathBin);
    expect(candidates).toEqual(
      expect.arrayContaining([
        pathBin,
        nvmBin,
        join(root, '.local/bin'),
        '/opt/homebrew/bin',
        '/usr/local/bin',
        join(root, '.volta/bin'),
        join(root, '.npm-global/bin'),
      ])
    );
    // Check the complete search list above, but only execute our fixtures.
    // A system-wide Codex installation otherwise takes precedence over nvm.
    const dirs = candidates.filter((dir) => dir === pathBin || dir === nvmBin);
    const env = { PATH: dirs.join(':') };
    await expect(testEngineBinary('claude-code', dirs, env)).resolves.toMatchObject({
      ok: true,
      path: claude,
      version: '1.0.0',
    });
    await expect(testEngineBinary('codex-cli', dirs, env)).resolves.toMatchObject({
      ok: true,
      path: codex,
      version: '2.0.0',
    });
    await expect(testEngineBinary('codex-cli', dirs, env, override)).resolves.toMatchObject({
      ok: true,
      path: override,
      version: '3.0.0',
    });
    await expect(
      testEngineBinary('codex-cli', dirs, env, join(root, 'missing'))
    ).resolves.toMatchObject({
      ok: false,
    });
  });
});
