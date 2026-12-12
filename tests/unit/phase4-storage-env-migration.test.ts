import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  readMigratedStorageItem,
  writeMigratedStorageItem,
} from '../../src/shared/lib/oriaStorage';
import { hasOriaEnvFlag, readOriaEnv } from '../../electron/shared/oria-env';
import { NewCcModelClient } from '../../electron/core/adapters/newcc-model-client';
import { readEnvFeatureFlags } from '../../electron/shared/featureFlags';
import { resolveOriaCoreHome } from '../../electron/modules/oria-engine/engine-home';
import { resolveNewCCOriaCoreInstance } from '../../electron/modules/oria-engine/instance';
import { resolveDailyLogPath } from '../../electron/modules/logger/paths';

describe('storage key migration', () => {
  const oriaKey = 'oria:test-setting';
  const legacyKey = 'newcc:test-setting';

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.removeItem(oriaKey);
    localStorage.removeItem(legacyKey);
  });

  it('returns null when neither key exists', () => {
    expect(readMigratedStorageItem(oriaKey, legacyKey)).toBeNull();
  });

  it('copies a legacy value to the Oria key on first read', () => {
    localStorage.setItem(legacyKey, 'false');
    expect(readMigratedStorageItem(oriaKey, legacyKey)).toBe('false');
    expect(localStorage.getItem(oriaKey)).toBe('false');
  });

  it('uses an existing Oria value, even when empty', () => {
    localStorage.setItem(legacyKey, 'old');
    localStorage.setItem(oriaKey, '');
    expect(readMigratedStorageItem(oriaKey, legacyKey)).toBe('');
  });

  it('still returns the legacy value when a migration write fails', () => {
    localStorage.setItem(legacyKey, 'old');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Storage is full', 'QuotaExceededError');
    });
    expect(readMigratedStorageItem(oriaKey, legacyKey)).toBe('old');
    expect(() => writeMigratedStorageItem(oriaKey, 'new', legacyKey)).toThrow();
    expect(localStorage.getItem(legacyKey)).toBe('old');
  });

  it('writes the Oria key and removes a supplied legacy key', () => {
    localStorage.setItem(legacyKey, 'old');
    writeMigratedStorageItem(oriaKey, 'current', legacyKey);
    expect(localStorage.getItem(oriaKey)).toBe('current');
    expect(localStorage.getItem(legacyKey)).toBeNull();
    writeMigratedStorageItem(oriaKey, 'updated');
    expect(localStorage.getItem(oriaKey)).toBe('updated');
  });
});

describe('environment variable migration', () => {
  it('prefers Oria whenever the variable is defined', () => {
    expect(
      readOriaEnv('PROJECTLESS_ROOT', {
        ORIA_PROJECTLESS_ROOT: '/new',
        NEW_CC_PROJECTLESS_ROOT: '/old',
      })
    ).toBe('/new');
    expect(readOriaEnv('E2E', { ORIA_E2E: '', NEW_CC_E2E: '1' })).toBe('');
  });

  it('falls back to New CC and recognizes a flag value of 1', () => {
    expect(readOriaEnv('E2E', { NEW_CC_E2E: '1' })).toBe('1');
    expect(readOriaEnv('E2E', {})).toBeUndefined();
    expect(hasOriaEnvFlag('E2E', { NEW_CC_E2E: '1' })).toBe(true);
    expect(hasOriaEnvFlag('E2E', { ORIA_E2E: '0', NEW_CC_E2E: '1' })).toBe(false);
  });
});

it('applies Oria feature flags before legacy flags regardless of suffix casing', () => {
  expect(
    readEnvFeatureFlags({
      ORIA_FLAG_enableSSH: '0',
      NEW_CC_FLAG_ENABLESSH: 'true',
      NEW_CC_FLAG_LIMIT: '10',
    })
  ).toEqual({ enablessh: false, limit: 10 });
});

it('reads configured engine homes in prefix order and still accepts ORIA_CORE_HOME', () => {
  const userDataPath = join(tmpdir(), 'oria-test-data');
  const engineHome = join(tmpdir(), 'oria-configured-engine');
  const oriaCoreHome = join(tmpdir(), 'oria-core-configured-home');
  expect(
    resolveOriaCoreHome({
      userDataPath,
      environment: {
        ORIA_ENGINE_HOME: engineHome,
        NEW_CC_ENGINE_HOME: '/older',
        ORIA_CORE_HOME: oriaCoreHome,
      },
    }).path
  ).toBe(engineHome);
  expect(
    resolveOriaCoreHome({
      userDataPath,
      environment: { NEW_CC_ENGINE_HOME: engineHome, ORIA_CORE_HOME: oriaCoreHome },
    }).path
  ).toBe(engineHome);
  expect(
    resolveOriaCoreHome({
      userDataPath,
      environment: { ORIA_CORE_HOME: oriaCoreHome },
    }).path
  ).toBe(oriaCoreHome);
  expect(
    resolveNewCCOriaCoreInstance({
      userDataPath,
      environment: { ORIA_ENGINE_HOME: engineHome, ORIA_CORE_HOME: oriaCoreHome },
    }).home
  ).toBe(engineHome);
  expect(
    resolveNewCCOriaCoreInstance({
      userDataPath,
      environment: { ORIA_CORE_HOME: oriaCoreHome },
    }).home
  ).toBe(join(userDataPath, 'oria-core'));
});

describe('owned model transport environment', () => {
  const request = { messages: [{ role: 'user' as const, text: 'Hello' }], tools: [] };

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('accepts the Oria setting and falls back to the legacy transport name', async () => {
    const fetchModel = vi.fn(
      async () =>
        new Response('data: {"choices":[{"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
          headers: { 'Content-Type': 'text/event-stream' },
        })
    );
    vi.stubGlobal('fetch', fetchModel);
    const config = {
      providerId: 'openai',
      modelId: 'test-model',
      apiKey: 'test-key',
      baseUrl: 'https://model.example.invalid/v1',
    };
    for (const [primary, legacy] of [
      ['oria', 'unsupported'],
      [undefined, 'newcc'],
    ]) {
      vi.stubEnv('ORIA_MODEL_TRANSPORT', primary);
      vi.stubEnv('NEW_CC_MODEL_TRANSPORT', legacy);
      const client = new NewCcModelClient(config);
      const chunks = [];
      for await (const chunk of client.stream(request)) chunks.push(chunk);
      expect(chunks.at(-1)).toMatchObject({ type: 'completed', stopReason: 'stop' });
    }
    expect(fetchModel).toHaveBeenCalledTimes(2);
  });

  it('rejects unsupported Oria values even with a valid legacy value', async () => {
    vi.stubEnv('ORIA_MODEL_TRANSPORT', 'unsupported');
    vi.stubEnv('NEW_CC_MODEL_TRANSPORT', 'newcc');
    const client = new NewCcModelClient();
    await expect(client.stream(request)[Symbol.asyncIterator]().next()).rejects.toThrow(
      'Unsupported Oria model transport'
    );
  });
});

it('resolves the Oria daily log first and reads the legacy daily log when it is the only file', () => {
  const directory = mkdtempSync(join(tmpdir(), 'oria-log-migration-'));
  const date = '2026-12-04';
  const primary = join(directory, `oria-${date}.log`);
  const legacy = join(directory, `newcc-${date}.log`);
  try {
    expect(resolveDailyLogPath(directory, date)).toBe(primary);
    writeFileSync(legacy, 'older log');
    expect(readFileSync(resolveDailyLogPath(directory, date), 'utf8')).toBe('older log');
    writeFileSync(primary, 'current log');
    expect(readFileSync(resolveDailyLogPath(directory, date), 'utf8')).toBe('current log');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
