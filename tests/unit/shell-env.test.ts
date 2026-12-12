import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ execFile: vi.fn() }));
vi.mock('child_process', () => ({ default: { execFile: h.execFile }, execFile: h.execFile }));
vi.mock('electron', () => ({ app: { getPath: () => '/virtual/shell-env-home' } }));

import {
  getPreloadedShellEnv,
  invalidateShellEnvCache,
  preloadShellEnvironment,
} from '../../electron/modules/shell-env/service';

type ShellCallback = (error: Error | null, stdout: string) => void;
let callbacks: ShellCallback[];
let children: ReturnType<typeof child>[];
function child() {
  return {
    kill: vi.fn(() => true),
    unref: vi.fn(),
    stdin: { destroy: vi.fn() },
    stdout: { destroy: vi.fn() },
    stderr: { destroy: vi.fn() },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  invalidateShellEnvCache();
  callbacks = [];
  children = [];
  h.execFile.mockReset().mockImplementation((_shell, _args, _options, callback) => {
    const process = child();
    callbacks.push(callback);
    children.push(process);
    return process;
  });
  vi.stubEnv('PATH', '/existing-bin');
  vi.stubEnv('JAVA_HOME', undefined);
  vi.stubEnv('NEW_CC_SHELL_FALLBACK', 'inherited');
});

afterEach(() => {
  invalidateShellEnvCache();
  vi.unstubAllEnvs();
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('shell environment startup deadline', () => {
  it('falls back at exactly three seconds even when the child never calls back', async () => {
    let result: Record<string, string> | undefined;
    void preloadShellEnvironment().then((env) => {
      result = env;
    });
    await vi.advanceTimersByTimeAsync(2_999);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toMatchObject({ PATH: '/existing-bin', NEW_CC_SHELL_FALLBACK: 'inherited' });
    expect(children[0].kill).toHaveBeenCalledWith('SIGKILL');
    expect(children[0].stdin.destroy).toHaveBeenCalledOnce();
    expect(children[0].stdout.destroy).toHaveBeenCalledOnce();
    expect(children[0].stderr.destroy).toHaveBeenCalledOnce();
    expect(children[0].unref).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ignores a late callback after the deadline without changing process env or the cache', async () => {
    const pending = preloadShellEnvironment();
    await vi.advanceTimersByTimeAsync(3_000);
    const fallback = await pending;
    callbacks[0](null, 'PATH=/late-bin\nJAVA_HOME=/late-java');
    await Promise.resolve();
    expect(process.env.PATH).toBe('/existing-bin');
    expect(process.env.JAVA_HOME).toBeUndefined();
    expect(getPreloadedShellEnv()).toBe(fallback);
    expect(await preloadShellEnvironment()).toBe(fallback);
    expect(h.execFile).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('uses fast shell output and removes its deadline without killing the child', async () => {
    const pending = preloadShellEnvironment();
    callbacks[0](null, 'PATH=/shell-bin\nJAVA_HOME=/shell-java\nINVALID KEY=ignored');
    expect(await pending).toEqual({ PATH: '/shell-bin', JAVA_HOME: '/shell-java' });
    expect(process.env.PATH).toBe('/shell-bin:/existing-bin');
    expect(process.env.JAVA_HOME).toBe('/shell-java');
    expect(children[0].kill).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('falls back on a shell error without leaving a deadline behind', async () => {
    const pending = preloadShellEnvironment();
    callbacks[0](new Error('shell failed'), 'PATH=/partial-output');
    expect(await pending).toMatchObject({ PATH: '/existing-bin' });
    expect(process.env.PATH).toBe('/existing-bin');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('falls back when spawning throws synchronously', async () => {
    h.execFile.mockImplementation(() => {
      throw new Error('spawn failed');
    });
    await expect(preloadShellEnvironment()).resolves.toMatchObject({ PATH: '/existing-bin' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('shares concurrent work and reloads after the completed cache expires', async () => {
    const first = preloadShellEnvironment();
    const concurrent = preloadShellEnvironment();
    expect(h.execFile).toHaveBeenCalledOnce();
    callbacks[0](null, 'PATH=/shell-bin');
    const env = await first;
    expect(await concurrent).toBe(env);
    await vi.advanceTimersByTimeAsync(5 * 60_000 - 1);
    expect(await preloadShellEnvironment()).toBe(env);
    expect(h.execFile).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    const refreshed = preloadShellEnvironment();
    expect(h.execFile).toHaveBeenCalledTimes(2);
    callbacks[1](null, 'PATH=/new-shell-bin');
    expect(await refreshed).toEqual({ PATH: '/new-shell-bin' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not publish a superseded load after cache invalidation', async () => {
    const superseded = preloadShellEnvironment();
    invalidateShellEnvCache();
    const current = preloadShellEnvironment();
    callbacks[1](null, 'PATH=/current-bin');
    const env = await current;
    callbacks[0](null, 'PATH=/superseded-bin\nJAVA_HOME=/superseded-java');
    await superseded;
    expect(getPreloadedShellEnv()).toBe(env);
    expect(process.env.PATH).toBe('/current-bin:/existing-bin');
    expect(process.env.JAVA_HOME).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the new load shared when an invalidated request finishes first', async () => {
    const superseded = preloadShellEnvironment();
    invalidateShellEnvCache();
    const current = preloadShellEnvironment();
    callbacks[0](null, 'PATH=/superseded-bin');
    await superseded;
    const concurrent = preloadShellEnvironment();
    expect(h.execFile).toHaveBeenCalledTimes(2);
    expect(getPreloadedShellEnv()).toBeNull();
    expect(process.env.PATH).toBe('/existing-bin');
    callbacks[1](null, 'PATH=/current-bin');
    const env = await current;
    expect(await concurrent).toBe(env);
    expect(getPreloadedShellEnv()).toBe(env);
    expect(vi.getTimerCount()).toBe(0);
  });
});
