import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, writeFile, rm, symlink, rename, open as fsOpen } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChildProcess } from 'node:child_process';
import {
  D7_DIAGNOSTIC_BEGIN,
  D7_DIAGNOSTIC_BUDGETS,
  D7_DIAGNOSTIC_END,
  createDefaultDiagnosticFs,
  createFailureDiagnosticsRecorder,
  redactPath,
  type D7DiagnosticFs,
} from './d7-failure-diagnostics';

const tempRoots: string[] = [];
afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function tempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempRoots.push(root);
  return root;
}

function capture() {
  const outputs: string[] = [];
  return {
    outputs,
    output: (block: string) => {
      outputs.push(block);
    },
  };
}

// Exercise snapshot formatting against private, static fixtures independently of the host fd API.
function fixtureSnapshotFs(): D7DiagnosticFs {
  const defaults = createDefaultDiagnosticFs();
  if (process.platform === 'linux') return defaults;
  const directories = new Map<number, string>();
  let nextFd = 1;
  function directory(fd: number): string {
    const target = directories.get(fd);
    if (!target) throw new Error('Fixture directory handle is closed');
    return target;
  }
  async function pin(target: string) {
    const fd = nextFd++;
    const stat = await defaults.lstat(target);
    directories.set(fd, target);
    return { fd, view: target, stat, close: async () => { directories.delete(fd); } };
  }
  return {
    ...defaults,
    openPinnedDir: pin,
    opendirFromFd: (fd) => defaults.opendir(directory(fd)),
    lstatAtFd: (fd, name) => defaults.lstat(path.join(directory(fd), name)),
    openPinnedDirAtFd: (fd, name) => pin(path.join(directory(fd), name)),
  };
}

function makeEnoentEmpty(root: string): NodeJS.ErrnoException {
  const error = new Error(`ENOTEMPTY: directory not empty, rmdir '${root}'`) as NodeJS.ErrnoException;
  error.code = 'ENOTEMPTY';
  error.syscall = 'rmdir';
  error.path = root;
  error.name = 'Error';
  return error;
}

function fakeChild(pid: number): ChildProcess {
  const child = new EventEmitter() as ChildProcess;
  Object.assign(child, {
    pid,
    exitCode: null,
    signalCode: null,
    killed: false,
    stdout: null,
    stderr: null,
  });
  return child;
}

describe('d7 failure diagnostics helper', () => {
  it('records phase states including in_progress duration and unavailable', () => {
    let now = 1000n;
    const recorder = createFailureDiagnosticsRecorder({ now: () => now });
    recorder.markPhase('fixture', 'start');
    now = 1500n;
    recorder.markPhase('first_initialize', 'complete');
    recorder.markPhase('quiesce', 'unavailable');
    recorder.setPrimaryError(new Error('boom'));
    const projection = recorder.buildProjection();
    const fixture = projection.phases?.find((phase) => phase.name === 'fixture');
    const first = projection.phases?.find((phase) => phase.name === 'first_initialize');
    const quiesce = projection.phases?.find((phase) => phase.name === 'quiesce');
    expect(fixture).toMatchObject({ state: 'in_progress', durationNs: '500' });
    expect(first).toMatchObject({ state: 'completed' });
    expect(quiesce).toMatchObject({ state: 'unavailable' });
    expect(projection.phases?.some((phase) => phase.name === 'restore')).toBe(false);
  });

  it('keeps the original ENOTEMPTY as the primary failure after a successful second rm', async () => {
    const root = await tempRoot('d7-diag-enoempty-');
    await writeFile(path.join(root, 'keep.txt'), 'x');
    const { outputs } = capture();
    const firstError = makeEnoentEmpty(path.join(root, 'userData'));
    let attempts = 0;
    const recorder = createFailureDiagnosticsRecorder({
      output: (block) => outputs.push(block),
      getRoots: () => [root],
      fs: {
        ...createDefaultDiagnosticFs(),
        rm: async (target, options) => {
          attempts += 1;
          if (attempts === 1) throw firstError;
          await rm(target, options);
        },
      },
    });
    await expect(recorder.cleanupRoots([root], { recursive: true, force: true })).rejects.toBe(firstError);
    expect(outputs).toHaveLength(1);
    expect(outputs[0]).toContain(D7_DIAGNOSTIC_BEGIN);
    expect(outputs[0]).toContain('"code":"ENOTEMPTY"');
    expect(outputs[0]).toContain('"syscall":"rmdir"');
    await expect(import('node:fs/promises').then((fs) => fs.access(root))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    tempRoots.splice(0);
  });

  it('does not leak secrets, absolute paths, cause, or env in the diagnostic block', async () => {
    const root = await tempRoot('d7-diag-redact-');
    const secretDir = path.join(root, 'SECRET-MESSAGE');
    await mkdir(secretDir);
    await writeFile(path.join(secretDir, 'sk-live-not-for-output.json'), JSON.stringify({ token: 'abcd' }));
    const { outputs } = capture();
    const primary = makeEnoentEmpty(path.join(root, 'userData'));
    (primary as Error & { cause?: unknown }).cause = {
      message: 'SECRET-MESSAGE from cause',
      env: { API_KEY: 'super-secret-env' },
    };
    const recorder = createFailureDiagnosticsRecorder({
      output: (block) => outputs.push(block),
      getRoots: () => [root],
      fs: {
        ...fixtureSnapshotFs(),
        rm: async () => {
          throw primary;
        },
      },
    });
    recorder.ingestLog('stdout', 'user said SECRET-MESSAGE and key=sk-live-not-for-output\n');
    await expect(recorder.cleanupRoots([root], { recursive: true, force: true })).rejects.toBe(primary);
    const block = outputs[0]!;
    expect(block).toContain(D7_DIAGNOSTIC_BEGIN);
    expect(block).not.toContain('SECRET-MESSAGE');
    expect(block).not.toContain('sk-live-not-for-output');
    expect(block).not.toContain('super-secret-env');
    expect(block).not.toContain('user said');
    expect(block).not.toContain(root);
    expect(block).not.toContain(os.homedir());
    expect(block).toContain('<root0>');
    expect(block).toContain('name:');
  });

  it('redacts unknown file names and does not walk error.cause when projecting', () => {
    const recorder = createFailureDiagnosticsRecorder({ getRoots: () => ['/tmp/d7-demo-root'] });
    const error = makeEnoentEmpty('/tmp/d7-demo-root/weird path/SECRET');
    (error as Error & { cause?: unknown }).cause = { message: 'should-not-be-walked-token' };
    recorder.setPrimaryError(error);
    const block = JSON.stringify(recorder.buildProjection());
    expect(block).not.toContain('SECRET');
    expect(block).not.toContain('weird path');
    expect(block).not.toContain('should-not-be-walked-token');
    expect(redactPath('/tmp/d7-demo-root/weird path', ['/tmp/d7-demo-root'])).toBe('<root0>/name:10');
  });

  it('stays silent on the success path', async () => {
    const root = await tempRoot('d7-diag-success-');
    const { outputs } = capture();
    const recorder = createFailureDiagnosticsRecorder({ output: (block) => outputs.push(block) });
    await recorder.cleanupRoots([root], { recursive: true, force: true });
    recorder.emitIfFailed();
    expect(outputs).toEqual([]);
    expect(recorder.lastOutput).toBeUndefined();
    tempRoots.splice(0);
  });

  it('follows first-rm failure, snapshot, second cleanup, then still throws the original error', async () => {
    const root = await tempRoot('d7-diag-contract-');
    await writeFile(path.join(root, 'file.txt'), 'ok');
    const firstError = makeEnoentEmpty(root);
    const calls: string[] = [];
    const { outputs } = capture();
    const recorder = createFailureDiagnosticsRecorder({
      output: (block) => outputs.push(block),
      getRoots: () => [root],
      fs: {
        ...fixtureSnapshotFs(),
        rm: async (target, options) => {
          calls.push(`rm:${String(options?.force)}:${path.basename(target)}`);
          if (calls.length === 1) throw firstError;
        },
      },
    });
    await expect(recorder.cleanupRoots([root], { recursive: true, force: true })).rejects.toBe(firstError);
    expect(calls[0]).toBe(`rm:true:${path.basename(root)}`);
    expect(calls.some((call) => call.startsWith('rm:true:'))).toBe(true);
    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(outputs).toHaveLength(1);
    expect(outputs[0]).toContain('"status":"ok"');
    expect(outputs[0]).toContain('file.txt');
  });

  it('keeps the original failure when snapshot, serialization, or second cleanup fail', async () => {
    const primary = makeEnoentEmpty('/tmp/d7-primary');
    const { outputs } = capture();
    const snapshotFail = createFailureDiagnosticsRecorder({
      output: (block) => outputs.push(block),
      fs: {
        rm: async () => {
          throw primary;
        },
        opendir: async () => {
          throw new Error('snapshot rejected');
        },
        lstat: async () => {
          throw new Error('snapshot rejected');
        },
      },
    });
    await expect(snapshotFail.cleanupRoots(['/tmp/d7-primary'], { recursive: true })).rejects.toBe(primary);
    expect(outputs.at(-1)).toContain('"status":"unavailable"');

    const serializeFail = createFailureDiagnosticsRecorder({
      output: (block) => outputs.push(block),
      formatProjection: () => {
        throw new Error('serialize failed');
      },
      fs: {
        rm: async () => {
          throw primary;
        },
        opendir: async () => {
          throw new Error('unused');
        },
        lstat: async () => {
          throw new Error('unused');
        },
      },
    });
    await expect(serializeFail.cleanupRoots(['/tmp/d7-primary'], { recursive: true })).rejects.toBe(primary);
    expect(outputs.at(-1)).toContain('{"snapshot":"unavailable"}');

    let second = 0;
    const secondFail = createFailureDiagnosticsRecorder({
      output: (block) => outputs.push(block),
      fs: {
        rm: async () => {
          second += 1;
          throw second === 1 ? primary : new Error('second cleanup failed');
        },
        opendir: async () => {
          throw new Error('no walk');
        },
        lstat: async () => {
          throw new Error('no walk');
        },
      },
    });
    await expect(secondFail.cleanupRoots(['/tmp/d7-primary'], { recursive: true })).rejects.toBe(primary);
  });

  it('keeps an assertion as the primary failure and still surfaces a shutdown failure', async () => {
    const { outputs } = capture();
    const recorder = createFailureDiagnosticsRecorder({ output: (block) => outputs.push(block) });
    const assertion = new Error('expected ready');
    const shutdown = new Error('shutdown failed');
    await expect(
      recorder.settleShutdown(async () => {
        throw shutdown;
      }, assertion)
    ).rejects.toBe(assertion);
    expect(outputs).toHaveLength(1);
    expect(recorder.primaryError).toBe(assertion);
    expect(recorder.secondaryError).toBe(shutdown);
    expect(outputs[0]).toContain('"secondaryFailure"');
    expect(outputs[0]).not.toContain('shutdown failed');
  });

  it('uses a shutdown failure as the primary when it is the only error', async () => {
    const { outputs } = capture();
    const recorder = createFailureDiagnosticsRecorder({ output: (block) => outputs.push(block) });
    const shutdown = Object.assign(new Error('shutdown only'), { code: 'SHUTDOWN' });
    await expect(recorder.settleShutdown(async () => {
      throw shutdown;
    }, undefined)).rejects.toBe(shutdown);
    expect(outputs).toHaveLength(1);
    expect(outputs[0]).toContain('"code":"SHUTDOWN"');
    expect(recorder.secondaryError).toBeUndefined();
  });

  it('tracks at most four child processes and reports overflow without extra listeners', () => {
    const { outputs } = capture();
    const recorder = createFailureDiagnosticsRecorder({ output: (block) => outputs.push(block) });
    const listenerDelta: number[] = [];
    const children = Array.from({ length: 6 }, (_, index) => {
      const child = fakeChild(1000 + index);
      listenerDelta.push(child.listenerCount('exit'));
      return child;
    });
    const accepted = children.map((child) => recorder.trackChild(child));
    expect(accepted).toEqual([true, true, true, true, false, false]);
    expect(recorder.trackedProcessCount).toBe(4);
    expect(recorder.overflowProcessCount).toBe(2);
    expect(children.slice(0, 4).every((child) => child.listenerCount('exit') === 1)).toBe(true);
    expect(children.slice(4).every((child) => child.listenerCount('exit') === 0)).toBe(true);
    recorder.setPrimaryError(makeEnoentEmpty('/tmp/x'));
    recorder.emitIfFailed();
    expect(outputs[0]).toContain('"overflowProcessCount":2');
  });

  it('caps a single oversized log line and the per-test total without leaking the token', () => {
    const recorder = createFailureDiagnosticsRecorder();
    const secret = `SECRET-TOKEN-${'a'.repeat(5000)}`;
    recorder.ingestLog('stdout', `${secret}\n`);
    recorder.ingestLog('stderr', 'b'.repeat(20_000));
    expect(recorder.retainedLogByteCount).toBeLessThanOrEqual(D7_DIAGNOSTIC_BUDGETS.totalLogBytes);
    const projection = recorder.buildProjection();
    const serialized = JSON.stringify(projection);
    expect(serialized).not.toContain('SECRET-TOKEN');
    expect(serialized).not.toContain('a'.repeat(512));
    expect(projection.logs?.truncated).toBe(true);
    expect(Buffer.byteLength(serialized)).toBeGreaterThan(0);
  });

  it('serializes multi-root diagnostic I/O, does not start work after the deadline, and isolates late I/O', async () => {
    let now = 0n;
    const firstOutputs: string[] = [];
    const secondOutputs: string[] = [];
    let releaseHang: (() => void) | undefined;
    const hang = new Promise<void>((resolve) => {
      releaseHang = resolve;
    });
    const first = createFailureDiagnosticsRecorder({
      now: () => now,
      output: (block) => firstOutputs.push(block),
      fs: {
        rm: async (target) => {
          if (target.endsWith('a')) throw makeEnoentEmpty(target);
          if (target.endsWith('hang')) {
            await hang;
            return;
          }
        },
        opendir: async (target) => {
          if (target.endsWith('a')) {
            await hang;
          }
          throw new Error('stop');
        },
        lstat: async () => {
          await hang;
          throw new Error('stop');
        },
      },
    });
    const cleanup = first.cleanupRoots(['/tmp/d7-a', '/tmp/d7-hang'], { recursive: true });
    await Promise.resolve();
    now = BigInt(D7_DIAGNOSTIC_BUDGETS.wallMs) * 1_000_000n + 10n;
    await expect(cleanup).rejects.toMatchObject({ code: 'ENOTEMPTY' });
    expect(first.diagnosticIoPeak).toBeLessThanOrEqual(D7_DIAGNOSTIC_BUDGETS.maxInFlightIo);
    expect(firstOutputs).toHaveLength(1);

    const second = createFailureDiagnosticsRecorder({
      output: (block) => secondOutputs.push(block),
    });
    releaseHang?.();
    await hang;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(secondOutputs).toEqual([]);
    expect(firstOutputs).toHaveLength(1);
    second.dispose();
    first.dispose();
  });

  it('still snapshots after the test has already run longer than the diagnostic budget', async () => {
    let now = 0n;
    const calls: string[] = [];
    const { outputs } = capture();
    const firstError = makeEnoentEmpty('/tmp/d7-budget-a');
    const recorder = createFailureDiagnosticsRecorder({
      now: () => now,
      output: (block) => outputs.push(block),
      getRoots: () => ['/tmp/d7-budget-a', '/tmp/d7-budget-b'],
      fs: {
        ...createDefaultDiagnosticFs(),
        rm: async (target, options) => {
          calls.push(`rm:${String(options?.force ?? false)}:${path.basename(target)}`);
          if (target.endsWith('d7-budget-a') && options?.force !== true) throw firstError;
        },
        openPinnedDir: async (target) => {
          calls.push(`openPinnedDir:${path.basename(target)}`);
          throw new Error('stop walk');
        },
      },
    });
    now = BigInt(D7_DIAGNOSTIC_BUDGETS.wallMs) * 1_000_000n * 2n;
    await expect(
      recorder.cleanupRoots(['/tmp/d7-budget-a', '/tmp/d7-budget-b'], { recursive: true })
    ).rejects.toBe(firstError);
    expect(calls[0]).toBe('rm:false:d7-budget-a');
    expect(calls).toContain('rm:false:d7-budget-b');
    expect(calls.some((call) => call.startsWith('openPinnedDir:'))).toBe(true);
    expect(calls.some((call) => call.startsWith('rm:true:'))).toBe(true);
    expect(outputs).toHaveLength(1);
    expect(outputs[0]).not.toContain('"entries":[]');
  });

  it('redacts alphanumeric names, non-allowlisted paths, and custom error fields in the actual block', () => {
    const { outputs } = capture();
    const recorder = createFailureDiagnosticsRecorder({
      output: (block) => outputs.push(block),
      getRoots: () => ['/tmp/d7-demo-root'],
    });
    const error = makeEnoentEmpty('/opt/customer/alice/data.db');
    error.name = 'private-user-text';
    error.code = 'ERR_CUSTOMERPRIVATEABC123';
    error.syscall = 'private-syscall';
    (error as NodeJS.ErrnoException & { errno?: number }).errno = 424242;
    recorder.setPrimaryError(error);
    recorder.emitIfFailed();
    const block = outputs[0]!;
    expect(block).toContain(D7_DIAGNOSTIC_BEGIN);
    expect(block).not.toContain('customer-private-document-abc123.txt');
    expect(block).not.toContain('private-user-text');
    expect(block).not.toContain('private-code');
    expect(block).not.toContain('ERR_CUSTOMERPRIVATEABC123');
    expect(block).not.toContain('private-syscall');
    expect(block).not.toContain('424242');
    expect(block).not.toContain('/opt/customer/alice');
    expect(block).not.toContain('alice');
    expect(block).not.toContain('data.db');
    expect(redactPath('customer-private-document-abc123.txt')).not.toContain(
      'customer-private-document-abc123.txt'
    );
    expect(redactPath('/opt/customer/alice/data.db')).not.toContain('alice');
    expect(redactPath('/opt/customer/alice/data.db')).not.toMatch(/customer|data\.db/);
    expect(redactPath('<injected-secret>')).not.toContain('<injected-secret>');
    expect(redactPath('<injected-secret>')).not.toContain('injected-secret');
  });

  it('stops a walk when a directory is replaced with a symlink to an outside tree', async () => {
    const root = await tempRoot('d7-diag-swap-');
    const outside = await tempRoot('d7-diag-outside-');
    await writeFile(path.join(outside, 'outside-private-data.txt'), 'do-not-read-or-print');
    const { outputs } = capture();
    const firstError = makeEnoentEmpty(root);
    const defaults = createDefaultDiagnosticFs();
    let swapped = false;
    const swapIfRoot = async (target: string) => {
      if (swapped) return;
      if (path.resolve(target) !== path.resolve(root)) return;
      swapped = true;
      await rm(root, { recursive: true, force: true });
      await symlink(outside, root);
    };
    const recorder = createFailureDiagnosticsRecorder({
      output: (block) => outputs.push(block),
      getRoots: () => [root],
      fs: {
        ...defaults,
        rm: async () => {
          throw firstError;
        },
        lstat: async (target) => {
          const stat = await defaults.lstat(target);
          await swapIfRoot(target);
          return stat;
        },
        opendir: async (target) => defaults.opendir(target),
        openPinnedDir: async (target) => {
          if (process.platform !== 'linux') await swapIfRoot(target);
          const handle = await defaults.openPinnedDir!(target);
          await swapIfRoot(target);
          return handle;
        },
      },
    });
    await expect(recorder.cleanupRoots([root], { recursive: true, force: true })).rejects.toBe(
      firstError
    );
    expect(swapped).toBe(true);
    expect(outputs).toHaveLength(1);
    const block = outputs[0]!;
    if (process.platform !== 'linux') expect(block).toContain('"status":"unavailable"');
    expect(block).not.toContain('outside-private-data.txt');
    expect(block).not.toContain('do-not-read-or-print');
    if (swapped) {
      try {
        await rm(root, { force: true });
      } catch {
        // ignore
      }
    }
  });

  it('does not walk outside when an ancestor is replaced with a symlink before the root is opened', async () => {
    const base = await tempRoot('d7-diag-anc-');
    const parent = path.join(base, 'parent');
    const root = path.join(parent, 'root');
    const outside = await tempRoot('d7-diag-anc-out-');
    const outsideRoot = path.join(outside, 'root');
    await mkdir(parent);
    await mkdir(root);
    await mkdir(outsideRoot);
    await writeFile(path.join(outsideRoot, 'sentinel'), 'abcdefgh');
    const saved = `${parent}.orig`;
    await rename(parent, saved);
    await symlink(outside, parent);
    const { outputs } = capture();
    const firstError = makeEnoentEmpty(root);
    const recorder = createFailureDiagnosticsRecorder({
      output: (block) => outputs.push(block),
      getRoots: () => [root],
      fs: {
        ...createDefaultDiagnosticFs(),
        rm: async () => {
          throw firstError;
        },
      },
    });
    await expect(recorder.cleanupRoots([root], { recursive: true, force: true })).rejects.toBe(
      firstError
    );
    expect(outputs).toHaveLength(1);
    const block = outputs[0]!;
    expect(block).not.toContain('sentinel');
    expect(block).not.toContain('abcdefgh');
    await rm(parent, { force: true });
    await rename(saved, parent);
  });

  it('does not start a new walk I/O after an await crosses the diagnostic deadline', async () => {
    let now = 0n;
    const calls: string[] = [];
    const root = await tempRoot('d7-diag-deadline-pin-');
    const firstError = makeEnoentEmpty(root);
    const defaults = createDefaultDiagnosticFs({
      beforeNonCloseIo: () => now < BigInt(D7_DIAGNOSTIC_BUDGETS.wallMs) * 1_000_000n,
      open: async (target, flags) => {
        const handle = await fsOpen(target, flags);
        now = BigInt(D7_DIAGNOSTIC_BUDGETS.wallMs) * 1_000_000n * 2n;
        const originalStat = handle.stat.bind(handle);
        Object.assign(handle, {
          stat: async () => {
            calls.push('fstat AFTER DEADLINE');
            return originalStat();
          },
        });
        return handle;
      },
    });
    const recorder = createFailureDiagnosticsRecorder({
      now: () => now,
      fs: {
        ...defaults,
        rm: async () => {
          throw firstError;
        },
      },
    });
    await expect(recorder.cleanupRoots([root], { recursive: true })).rejects.toBe(firstError);
    expect(calls).not.toContain('fstat AFTER DEADLINE');
    expect(recorder.scheduledAfterDeadlineCount).toBeGreaterThan(0);
  });

  it('ignores late child exit and close after the recorder has been replaced', () => {
    const firstOutputs: string[] = [];
    const secondOutputs: string[] = [];
    const first = createFailureDiagnosticsRecorder({
      output: (block) => firstOutputs.push(block),
    });
    const child = fakeChild(4242);
    const captured = first;
    first.trackChild(child);
    first.dispose();
    const second = createFailureDiagnosticsRecorder({
      output: (block) => secondOutputs.push(block),
    });
    captured.recordPhaseLifecycle('gateway_abrupt_exit', 'exit', { exitCode: 0, signal: null });
    captured.recordPhaseLifecycle('gateway_abrupt_exit', 'close', { exitCode: 0, signal: null });
    child.emit('exit', 1, null);
    child.emit('close', 1, null);
    second.setPrimaryError(makeEnoentEmpty('/tmp/d7-next'));
    second.emitIfFailed();
    expect(secondOutputs).toHaveLength(1);
    expect(secondOutputs[0]).not.toContain('gateway_abrupt_exit');
    expect(secondOutputs[0]).not.toContain('4242');
    expect(JSON.stringify(second.buildProjection().phases ?? [])).not.toContain('gateway_abrupt_exit');
    first.setPrimaryError(makeEnoentEmpty('/tmp/d7-first'));
    first.emitIfFailed();
    expect(firstOutputs).toEqual([]);
  });

  it('captures the recorder before the first await so a later global swap cannot be observed', async () => {
    const firstOutputs: string[] = [];
    const secondOutputs: string[] = [];
    const first = createFailureDiagnosticsRecorder({
      output: (block) => firstOutputs.push(block),
    });
    const second = createFailureDiagnosticsRecorder({
      output: (block) => secondOutputs.push(block),
    });
    let current = first;
    let release: (() => void) | undefined;
    const hang = new Promise<void>((resolve) => {
      release = resolve;
    });
    async function fixtureLike(): Promise<void> {
      const recorder = current;
      await hang;
      const child = fakeChild(4242);
      recorder.trackChild(child);
      recorder.recordPhaseLifecycle('gateway_abrupt_exit', 'exit', { exitCode: 0, signal: null });
      child.emit('exit', 0, null);
      child.emit('close', 0, null);
    }
    const pending = fixtureLike();
    current = second;
    release?.();
    await pending;
    first.dispose();
    second.setPrimaryError(makeEnoentEmpty('/tmp/d7-next'));
    second.emitIfFailed();
    expect(secondOutputs).toHaveLength(1);
    expect(secondOutputs[0]).not.toContain('gateway_abrupt_exit');
    expect(secondOutputs[0]).not.toContain('4242');
  });

  it('emits one diagnostic block on a runner timeout and keeps timeout as the primary failure', async () => {
    const config = path.resolve('tests/unit/helpers/d7-failure-diagnostics-timeout.vitest.config.ts');
    const child = spawn(
      path.resolve('node_modules/.bin/vitest'),
      ['run', '--config', config],
      {
        cwd: path.resolve('.'),
        env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk);
    });
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (exitCode) => resolve(exitCode));
    });
    const combined = `${stdout}\n${stderr}`;
    expect(code).not.toBe(0);
    expect(combined).toMatch(/timed out|timeout/i);
    const begins = combined.split(D7_DIAGNOSTIC_BEGIN).length - 1;
    expect(begins).toBe(1);
    expect(combined).toContain(D7_DIAGNOSTIC_END);
    expect(combined).toContain('"state":"in_progress"');
  }, 20_000);

  it('emits diagnostics for assertion failure and timeout when afterEach matches real wiring', async () => {
    const config = path.resolve('tests/unit/helpers/d7-failure-diagnostics-lifecycle.vitest.config.ts');
    const child = spawn(
      path.resolve('node_modules/.bin/vitest'),
      ['run', '--config', config],
      {
        cwd: path.resolve('.'),
        env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk);
    });
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (exitCode) => resolve(exitCode));
    });
    const combined = `${stdout}\n${stderr}`;
    expect(code).not.toBe(0);
    expect(combined).toContain('ORIGINAL_ASSERTION');
    expect(combined).toMatch(/timed out|timeout/i);
    const begins = combined.split(D7_DIAGNOSTIC_BEGIN).length - 1;
    expect(begins).toBe(2);
    expect(combined).toContain(D7_DIAGNOSTIC_END);
  }, 20_000);
});
