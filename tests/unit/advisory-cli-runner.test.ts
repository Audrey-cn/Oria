import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdvisoryCliRunner } from '../../electron/modules/agent-bridge/advisory/cli-runner';

class FakeChild extends EventEmitter {
  pid?: number;
  stdout = new PassThrough();
  stderr = new PassThrough();
  kill = vi.fn(() => true);
}

const spec = {
  executablePath: '/opt/bin/codex',
  args: ['exec'],
  cwd: '/workspace',
  env: { HOME: '/home/test', PATH: '/opt/bin', SECRET_TOKEN: 'nope' },
};

afterEach(() => {
  vi.useRealTimers();
});

describe('AdvisoryCliRunner', () => {
  it('kills the child when the parent signal aborts', async () => {
    vi.useFakeTimers();
    const child = new FakeChild();
    const runner = new AdvisoryCliRunner({ spawnProcess: vi.fn(() => child) });
    const controller = new AbortController();
    const pending = runner.run(spec, controller.signal);

    controller.abort();
    child.emit('close', null);
    await vi.advanceTimersByTimeAsync(1_000);

    await expect(pending).resolves.toMatchObject({ status: 'cancelled' });
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    expect(child.kill).toHaveBeenLastCalledWith('SIGKILL');
  });

  it('kills a child after exactly 120 seconds', async () => {
    vi.useFakeTimers();
    const child = new FakeChild();
    const runner = new AdvisoryCliRunner({ spawnProcess: vi.fn(() => child) });
    const pending = runner.run(spec, new AbortController().signal);

    await vi.advanceTimersByTimeAsync(119_999);
    expect(child.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    child.emit('close', null);
    await vi.advanceTimersByTimeAsync(1_000);

    await expect(pending).resolves.toMatchObject({ status: 'timed-out' });
    expect(child.kill).toHaveBeenCalledTimes(2);
  });

  it('escalates to SIGKILL when the adviser ignores the termination grace period', async () => {
    vi.useFakeTimers();
    const child = new FakeChild();
    const runner = new AdvisoryCliRunner({ spawnProcess: vi.fn(() => child) });
    const controller = new AbortController();
    const pending = runner.run(spec, controller.signal);

    controller.abort();
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    await vi.advanceTimersByTimeAsync(1_000);

    await expect(pending).resolves.toMatchObject({ status: 'cancelled' });
    expect(child.kill).toHaveBeenLastCalledWith('SIGKILL');
  });

  it('terminates the isolated non-Windows process group with TERM then KILL', async () => {
    vi.useFakeTimers();
    const child = new FakeChild();
    child.pid = 4321;
    const killProcessGroup = vi.fn();
    const runner = new AdvisoryCliRunner({
      spawnProcess: vi.fn(() => child),
      platform: 'linux',
      killProcessGroup,
    });
    const controller = new AbortController();
    const pending = runner.run(spec, controller.signal);

    controller.abort();
    await vi.advanceTimersByTimeAsync(1_000);

    await expect(pending).resolves.toMatchObject({ status: 'cancelled' });
    expect(killProcessGroup).toHaveBeenNthCalledWith(1, 4321, 'SIGTERM');
    expect(killProcessGroup).toHaveBeenNthCalledWith(2, 4321, 'SIGKILL');
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('keeps the non-Windows group cleanup alive after the leader closes', async () => {
    vi.useFakeTimers();
    const child = new FakeChild();
    child.pid = 4321;
    const killProcessGroup = vi.fn();
    const runner = new AdvisoryCliRunner({
      spawnProcess: vi.fn(() => child),
      platform: 'linux',
      killProcessGroup,
    });
    const controller = new AbortController();
    const pending = runner.run(spec, controller.signal);
    let resolved = false;
    void pending.then(() => {
      resolved = true;
    });

    controller.abort();
    child.emit('close', 0);
    await Promise.resolve();
    expect(resolved).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);

    await expect(pending).resolves.toMatchObject({ status: 'cancelled', exitCode: 0 });
    expect(killProcessGroup).toHaveBeenNthCalledWith(1, 4321, 'SIGTERM');
    expect(killProcessGroup).toHaveBeenNthCalledWith(2, 4321, 'SIGKILL');
  });

  it('uses taskkill on Windows and falls back to direct-child TERM/KILL when it fails', async () => {
    vi.useFakeTimers();
    const child = new FakeChild();
    child.pid = 9876;
    const runTaskkill = vi.fn(async () => false);
    const runner = new AdvisoryCliRunner({
      spawnProcess: vi.fn(() => child),
      platform: 'win32',
      runTaskkill,
    });
    const controller = new AbortController();
    const pending = runner.run(spec, controller.signal);

    controller.abort();
    await Promise.resolve();
    expect(runTaskkill).toHaveBeenCalledWith(9876);
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    await vi.advanceTimersByTimeAsync(1_000);

    await expect(pending).resolves.toMatchObject({ status: 'cancelled' });
    expect(child.kill).toHaveBeenLastCalledWith('SIGKILL');
  });

  it('waits for late Windows taskkill success after the leader closes', async () => {
    vi.useFakeTimers();
    const child = new FakeChild();
    child.pid = 9876;
    let resolveTaskkill: ((succeeded: boolean) => void) | undefined;
    const runner = new AdvisoryCliRunner({
      spawnProcess: vi.fn(() => child),
      platform: 'win32',
      runTaskkill: () =>
        new Promise((resolve) => {
          resolveTaskkill = resolve;
        }),
    });
    const controller = new AbortController();
    const pending = runner.run(spec, controller.signal);
    let resolved = false;
    void pending.then(() => {
      resolved = true;
    });

    controller.abort();
    child.emit('close', 0);
    await Promise.resolve();
    expect(resolved).toBe(false);
    resolveTaskkill?.(true);
    await Promise.resolve();

    await expect(pending).resolves.toMatchObject({ status: 'cancelled', exitCode: 0 });
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('uses direct-child TERM/KILL after late Windows taskkill failure and leader close', async () => {
    vi.useFakeTimers();
    const child = new FakeChild();
    child.pid = 9876;
    let resolveTaskkill: ((succeeded: boolean) => void) | undefined;
    const runner = new AdvisoryCliRunner({
      spawnProcess: vi.fn(() => child),
      platform: 'win32',
      runTaskkill: () =>
        new Promise((resolve) => {
          resolveTaskkill = resolve;
        }),
    });
    const controller = new AbortController();
    const pending = runner.run(spec, controller.signal);

    controller.abort();
    child.emit('close', 0);
    resolveTaskkill?.(false);
    await Promise.resolve();
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    await vi.advanceTimersByTimeAsync(1_000);

    await expect(pending).resolves.toMatchObject({ status: 'cancelled', exitCode: 0 });
    expect(child.kill).toHaveBeenLastCalledWith('SIGKILL');
  });

  it('uses direct-child TERM/KILL after late Windows taskkill rejection and leader close', async () => {
    vi.useFakeTimers();
    const child = new FakeChild();
    child.pid = 9876;
    let rejectTaskkill: ((reason?: unknown) => void) | undefined;
    const runner = new AdvisoryCliRunner({
      spawnProcess: vi.fn(() => child),
      platform: 'win32',
      runTaskkill: () =>
        new Promise((_resolve, reject) => {
          rejectTaskkill = reject;
        }),
    });
    const controller = new AbortController();
    const pending = runner.run(spec, controller.signal);

    controller.abort();
    child.emit('close', 0);
    rejectTaskkill?.(new Error('taskkill unavailable'));
    await Promise.resolve();
    await Promise.resolve();
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    await vi.advanceTimersByTimeAsync(1_000);

    await expect(pending).resolves.toMatchObject({ status: 'cancelled', exitCode: 0 });
    expect(child.kill).toHaveBeenLastCalledWith('SIGKILL');
  });

  it('uses no shell, filters the environment, and frames JSONL events', async () => {
    const child = new FakeChild();
    const spawnProcess = vi.fn(() => child);
    const onEvent = vi.fn();
    const runner = new AdvisoryCliRunner({ spawnProcess, platform: 'linux' });
    const pending = runner.run(spec, new AbortController().signal, onEvent);

    child.stdout.write('{"type":"progress","message":"checking"}\nfinal text\n');
    child.emit('close', 0);

    await expect(pending).resolves.toMatchObject({ status: 'completed' });
    expect(spawnProcess).toHaveBeenCalledWith('/opt/bin/codex', ['exec'], {
      cwd: '/workspace',
      env: { HOME: '/home/test', PATH: '/opt/bin' },
      shell: false,
      stdio: 'pipe',
      detached: true,
    });
    expect(onEvent).toHaveBeenCalledWith({
      type: 'json',
      value: { type: 'progress', message: 'checking' },
    });
    expect(onEvent).toHaveBeenCalledWith({ type: 'text', value: 'final text' });
  });
});
