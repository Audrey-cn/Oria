// @vitest-environment node

import { execFile, type ChildProcess } from 'child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => '/virtual/shell-env-home' } }));
vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  return { ...actual, execFile: vi.fn(actual.execFile) };
});

import {
  getPreloadedShellEnv,
  invalidateShellEnvCache,
  preloadShellEnvironment,
} from '../../electron/modules/shell-env/service';

afterEach(() => {
  invalidateShellEnvCache();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

it.skipIf(process.platform === 'win32')(
  'terminates a real login-shell child that ignores SIGTERM within the startup budget',
  async ({ onTestFinished }) => {
    const directory = mkdtempSync(join(tmpdir(), 'newcc-shell-env-'));
    onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
    const shell = join(directory, 'slow-login-shell');
    // exec preserves the ignored TERM disposition and avoids leaving a helper behind.
    writeFileSync(shell, "#!/bin/sh\ntrap '' TERM\nprintf ready\nexec /bin/sleep 60\n", {
      mode: 0o755,
    });
    vi.stubEnv('SHELL', shell);
    vi.stubEnv('NEW_CC_SHELL_FALLBACK', 'inherited');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const pending = preloadShellEnvironment();
    const child: ChildProcess = vi.mocked(execFile).mock.results[0].value;
    try {
      // Wait for the real shell to install its trap before advancing the service deadline.
      const [ready] = await once(child.stdout!, 'data', { signal: AbortSignal.timeout(10_000) });
      expect(ready.toString()).toBe('ready');
      await vi.advanceTimersByTimeAsync(2_999);
      expect(getPreloadedShellEnv()).toBeNull();

      const closed = once(child, 'close', { signal: AbortSignal.timeout(3_000) });
      vi.advanceTimersByTime(1);
      await expect(closed).resolves.toEqual([null, 'SIGKILL']);
      const env = await pending;
      expect(env.NEW_CC_SHELL_FALLBACK).toBe('inherited');
      expect(getPreloadedShellEnv()).toBe(env);
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        const closed = once(child, 'close');
        child.kill('SIGKILL');
        await closed;
      }
    }
  }
);
