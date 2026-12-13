import { mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveNewCCOriaCoreInstance } from '../../electron/modules/oria-engine/instance';
import { sanitizeOriaCorePythonEnvironment } from '../../electron/modules/oria-engine/python-env';

function temporaryUserDataRoot(): string {
  return mkdtempSync(path.join(tmpdir(), 'newcc-instance-'));
}

describe('NewCC Hermes instance', () => {
  it('derives all mutable paths from userData and rejects relative roots', () => {
    const instance = resolveNewCCOriaCoreInstance({ userDataPath: '/tmp/newcc-test' });
    expect(instance.home).toBe('/tmp/newcc-test/oria-core');
    expect(instance.gatewayLockDir).toBe('/tmp/newcc-test/oria-core-control/gateway-locks');
    expect(instance.backupDir).toBe('/tmp/newcc-test/oria-core-backups');
    expect(instance.logDir).toBe('/tmp/newcc-test/oria-core/logs');
    expect(instance.scratchDir).toBe('/tmp/newcc-test/oria-core/cache/scratch');
    expect(instance.importStatePath).toBe('/tmp/newcc-test/oria-core-control/import-state.json');
    expect(() => resolveNewCCOriaCoreInstance({ userDataPath: 'relative' })).toThrow();
  });
  it('overrides shell instance selectors while preserving provider keys and HOME', () => {
    const instance = resolveNewCCOriaCoreInstance({ userDataPath: temporaryUserDataRoot() });
    const env = sanitizeOriaCorePythonEnvironment(
      {
        ORIA_CORE_HOME: '/native',
        ORIA_CORE_GATEWAY_LOCK_DIR: '/native-locks',
        ORIA_CORE_PROFILE: 'native',
        HOME: '/user',
        OPENAI_API_KEY: 'synthetic',
      },
      instance
    );
    expect(env.ORIA_CORE_HOME).toBe(instance.home);
    expect(env.ORIA_CORE_GATEWAY_LOCK_DIR).toBe(instance.gatewayLockDir);
    expect(env.ORIA_CORE_PROFILE).toBeUndefined();
    expect(env.HOME).toBe('/user');
    const aliases = sanitizeOriaCorePythonEnvironment(
      {
        hermes_home: '/native',
        Hermes_Gateway_Lock_Dir: '/native',
        ORIA_CORE_SHARED_AUTH_DIR: '/native',
        ORIA_CORE_RUNTIME_DIR: '/native',
        Hermes_Runtime_Dir: '/foreign',
      },
      instance
    );
    expect(aliases.hermes_home).toBeUndefined();
    expect(aliases.Hermes_Gateway_Lock_Dir).toBeUndefined();
    expect(aliases.ORIA_CORE_SHARED_AUTH_DIR).toBeUndefined();
    expect(aliases.Hermes_Runtime_Dir).toBeUndefined();
    expect(aliases.ORIA_CORE_RUNTIME_DIR).toBe(
      path.join(process.resourcesPath ?? path.dirname(process.execPath), 'oria-engine', 'tools')
    );
    expect(aliases.ORIA_CORE_RUNTIME_DIR).toBe(env.ORIA_CORE_RUNTIME_DIR);
    const endpoints = sanitizeOriaCorePythonEnvironment(
      {
        ORIA_CORE_TUI_SIDECAR_URL: 'ws://native/events',
        ORIA_CORE_TUI_GATEWAY_URL: 'ws://native/gateway',
      },
      instance
    );
    expect(endpoints.ORIA_CORE_TUI_SIDECAR_URL).toBeUndefined();
    expect(endpoints.ORIA_CORE_TUI_GATEWAY_URL).toBeUndefined();
    expect(env.OPENAI_API_KEY).toBe('synthetic');
  });
  it('routes inherited temp dirs and the scratch marker to the instance scratch dir', () => {
    const instance = resolveNewCCOriaCoreInstance({ userDataPath: temporaryUserDataRoot() });
    const env = sanitizeOriaCorePythonEnvironment(
      {
        TMPDIR: '/native/.hermes/cache/scratch',
        TMP: '/native/.hermes/cache/scratch',
        TEMP: '/native/.hermes/cache/scratch',
        ORIA_CORE_SCRATCH_DIR: '/native/.hermes/cache/scratch',
        tmpdir: '/native/.hermes/cache/scratch',
      },
      instance
    );
    expect(env.TMPDIR).toBe(instance.scratchDir);
    expect(env.TMP).toBe(instance.scratchDir);
    expect(env.TEMP).toBe(instance.scratchDir);
    expect(env.ORIA_CORE_SCRATCH_DIR).toBe(instance.scratchDir);
    expect(env.tmpdir).toBeUndefined();
  });
  it('creates the instance scratch dir owner-only before any Python child starts', () => {
    const instance = resolveNewCCOriaCoreInstance({ userDataPath: temporaryUserDataRoot() });
    sanitizeOriaCorePythonEnvironment({}, instance);
    if (process.platform !== 'win32') {
      expect(statSync(instance.scratchDir).mode & 0o777).toBe(0o700);
    }
  });
  it('derives platform production roots', () => {
    expect(
      resolveNewCCOriaCoreInstance({
        platform: 'darwin',
        homeDirectory: '/Users/test',
        environment: {},
      }).home
    ).toBe('/Users/test/Library/Application Support/Oria/oria-core');
    expect(
      resolveNewCCOriaCoreInstance({
        platform: 'linux',
        homeDirectory: '/home/test',
        environment: {},
      }).home
    ).toBe('/home/test/.config/Oria/oria-core');
    expect(
      resolveNewCCOriaCoreInstance({
        platform: 'linux',
        homeDirectory: '/home/test',
        environment: { XDG_CONFIG_HOME: '/custom/xdg' },
      }).home
    ).toBe('/custom/xdg/Oria/oria-core');
    expect(
      resolveNewCCOriaCoreInstance({
        platform: 'win32',
        homeDirectory: 'C:\\Users\\test',
        environment: {},
      }).home
    ).toBe('C:\\Users\\test\\AppData\\Roaming\\Oria\\oria-core');
  });
  it('keeps every path unchanged when upgrading an existing New CC userData', () => {
    const existingUserData = temporaryUserDataRoot();
    try {
      const legacy = path.join(existingUserData, 'hermes');
      mkdirSync(legacy);
      mkdirSync(path.join(existingUserData, 'hermes-control'));
      mkdirSync(path.join(existingUserData, 'hermes-backups'));
      const instance = resolveNewCCOriaCoreInstance({ userDataPath: existingUserData });
      expect(instance.userDataPath).toBe(existingUserData);
      expect(instance.home).toBe(legacy);
      expect(instance.gatewayLockDir).toBe(
        path.join(existingUserData, 'hermes-control', 'gateway-locks')
      );
      expect(instance.backupDir).toBe(path.join(existingUserData, 'hermes-backups'));
      expect(instance.logDir).toBe(path.join(legacy, 'logs'));
      expect(instance.scratchDir).toBe(path.join(legacy, 'cache', 'scratch'));
    } finally {
      rmSync(existingUserData, { recursive: true, force: true });
    }
  });
  it('separates production, development and two test roots', () => {
    const instances = ['/app/New CC', '/app/new-cc-dev', '/tmp/test-a', '/tmp/test-b'].map(
      (userDataPath) => resolveNewCCOriaCoreInstance({ userDataPath })
    );
    expect(new Set(instances.map((x) => x.home)).size).toBe(4);
    expect(new Set(instances.map((x) => x.gatewayLockDir)).size).toBe(4);
    expect(new Set(instances.map((x) => x.scratchDir)).size).toBe(4);
  });
});
