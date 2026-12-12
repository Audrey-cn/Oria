import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { acquirePrimaryInstanceAuthority } from '../../electron/app/instance-authority';

type SecondInstanceListener = (_event: unknown, argv: string[]) => void;

function appHarness(lockAcquired: boolean) {
  let secondInstanceListener: SecondInstanceListener | undefined;
  const calls: string[] = [];
  return {
    app: {
      requestSingleInstanceLock: vi.fn(() => {
        calls.push('lock');
        return lockAcquired;
      }),
      on: vi.fn((event: string, listener: SecondInstanceListener) => {
        calls.push(`on:${event}`);
        if (event === 'second-instance') secondInstanceListener = listener;
      }),
      quit: vi.fn(() => calls.push('quit')),
    },
    calls,
    emitSecondInstance: (argv: string[] = []) => secondInstanceListener?.({}, argv),
  };
}

describe('primary Electron instance authority', () => {
  it('quits a secondary instance without registering or starting product services', () => {
    const harness = appHarness(false);

    const authority = acquirePrimaryInstanceAuthority(harness.app);

    expect(authority).toBeUndefined();
    expect(harness.calls).toEqual(['lock', 'quit']);
    expect(harness.app.on).not.toHaveBeenCalled();
  });

  it('forwards second-instance argv to the deep-link handler before and after binding', () => {
    const harness = appHarness(true);
    const deepLinks = vi.fn();
    const authority = acquirePrimaryInstanceAuthority(harness.app);
    harness.emitSecondInstance(['newcc://threads/early']);
    authority?.bindSecondInstanceArguments(deepLinks);
    harness.emitSecondInstance(['--flag', 'newcc://threads/later']);

    expect(deepLinks.mock.calls).toEqual([
      [['newcc://threads/early']],
      [['--flag', 'newcc://threads/later']],
    ]);
  });

  it('queues an early second-instance restore until the primary window handler is bound', () => {
    const harness = appHarness(true);
    const restore = vi.fn();

    const authority = acquirePrimaryInstanceAuthority(harness.app);
    harness.emitSecondInstance();
    expect(restore).not.toHaveBeenCalled();

    authority?.bindRestorePrimaryWindow(restore);
    expect(restore).toHaveBeenCalledOnce();

    harness.emitSecondInstance();
    expect(restore).toHaveBeenCalledTimes(2);
    expect(harness.calls.slice(0, 2)).toEqual(['lock', 'on:second-instance']);
  });

  it('keeps product module imports behind the successful lock boundary', () => {
    const main = readFileSync(resolve(import.meta.dirname, '../../electron/main.ts'), 'utf8');

    expect(main).not.toMatch(/^import .* from ['"]\.\/ipc['"];?$/m);
    expect(main).not.toMatch(/^import .* from ['"]\.\/app['"];?$/m);
    expect(main).toContain("import('./ipc')");
    expect(main).toContain("import('./app')");
    expect(main.indexOf('acquirePrimaryInstanceAuthority(app)')).toBeLessThan(
      main.indexOf("import('./ipc')")
    );
    expect(main).not.toContain('releaseSingleInstanceLock');
  });
});
