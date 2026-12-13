import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  applyOriaCoreHomeToEnvironment,
  resolveOriaCoreHome,
} from '../../electron/modules/oria-engine/engine-home';

describe('resolveOriaCoreHome', () => {
  it('prefers explicit ORIA_CORE_HOME', () => {
    const resolution = resolveOriaCoreHome({
      environment: { ORIA_CORE_HOME: ' /custom/hermes ' },
      userDataPath: '/tmp/user-data',
    });
    expect(resolution).toEqual({
      path: '/custom/hermes',
      fromEnv: true,
      isolatedDefault: false,
    });
  });

  it('defaults to userData/oria-core when env is unset', () => {
    const userDataPath = '/tmp/user-data';
    const resolution = resolveOriaCoreHome({
      environment: {},
      userDataPath,
      homeDirectory: '/home/someone',
    });
    expect(resolution).toEqual({
      path: join(userDataPath, 'oria-core'),
      fromEnv: false,
      isolatedDefault: true,
    });
  });

  it('ignores the native Hermes home inherited from a shell', () => {
    const userDataPath = '/tmp/user-data';
    expect(
      resolveOriaCoreHome({ environment: { HERMES_HOME: '~/.hermes' }, userDataPath })
    ).toEqual({
      path: join(userDataPath, 'oria-core'),
      fromEnv: false,
      isolatedDefault: true,
    });
  });

  it('keeps the legacy home until the engine home exists', () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'oria-engine-home-'));
    try {
      const legacy = join(userDataPath, 'hermes');
      mkdirSync(legacy);
      expect(resolveOriaCoreHome({ userDataPath }).path).toBe(legacy);
      const engine = join(userDataPath, 'engine');
      mkdirSync(engine);
      expect(resolveOriaCoreHome({ userDataPath }).path).toBe(engine);
    } finally {
      rmSync(userDataPath, { recursive: true, force: true });
    }
  });

  it('falls back to ~/.oria-core only when userDataPath is empty', () => {
    const home = '/home/someone';
    const resolution = resolveOriaCoreHome({
      environment: {},
      userDataPath: '',
      homeDirectory: home,
    });
    expect(resolution.path).toBe(join(home, '.oria-core'));
    expect(resolution.isolatedDefault).toBe(false);
  });

  it('applyOriaCoreHomeToEnvironment sets ORIA_CORE_HOME and logs for isolated default', () => {
    const log = vi.fn();
    const env = applyOriaCoreHomeToEnvironment(
      { FOO: '1' },
      { path: join('/tmp/user-data', 'oria-core'), fromEnv: false, isolatedDefault: true },
      log
    );
    expect(env.ORIA_CORE_HOME).toBe(join('/tmp/user-data', 'oria-core'));
    expect(env.FOO).toBe('1');
    expect(log).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^\[OriaEngine\]/));
  });
});
