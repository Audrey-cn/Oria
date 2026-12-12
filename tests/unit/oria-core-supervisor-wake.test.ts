import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { powerMonitor } from 'electron';

import { resolveNewCCOriaCoreInstance } from '../../electron/modules/oria-engine/instance';
import { OriaCoreRuntimeSupervisor } from '../../electron/modules/oria-engine/supervisor';

vi.mock('electron', async () => ({
  powerMonitor: new (await import('node:events')).EventEmitter(),
}));

const power = powerMonitor as unknown as EventEmitter;

class GatewayBridge extends EventEmitter {
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  exitCode: number | null = null;
  readonly stdin = {
    writable: true,
    write: vi.fn(),
    end: () => this.exit(0),
  };
  readonly kill = vi.fn(() => {
    this.exit(9);
    return true;
  });

  constructor(
    readonly pid: number,
    readonly args: string[]
  ) {
    super();
  }

  ready() {
    this.frame({ method: 'event', params: { type: 'gateway.ready', payload: {} } });
  }

  requests(method: string): { id: number; params: Record<string, unknown> }[] {
    return this.stdin.write.mock.calls
      .map(([line]) => JSON.parse(String(line)))
      .filter((frame) => frame.method === method);
  }

  respond(method: string, result: unknown) {
    this.frame({ id: this.requests(method).at(-1)!.id, result });
  }

  exit(code: number) {
    if (this.exitCode !== null) return;
    this.exitCode = code;
    this.emit('exit', code, null);
  }

  private frame(frame: Record<string, unknown>) {
    this.stdout.emit('data', Buffer.from(`${JSON.stringify({ jsonrpc: '2.0', ...frame })}\n`));
  }
}

const fixtures: { supervisor: OriaCoreRuntimeSupervisor; home: string }[] = [];

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'oria-core-wake-'));
  const children: GatewayBridge[] = [];
  const supervisor = new OriaCoreRuntimeSupervisor({
    instance: resolveNewCCOriaCoreInstance({ userDataPath: home }),
    paths: {
      manifestPath: '/runtime/engine-manifest.json',
      sourceRoot: '/runtime/oria-engine',
      pythonExecutable: '/runtime/python/bin/python3.13',
      workingDirectory: '/runtime/oria-engine',
    },
    identity: { version: 'wake-fixture', commit: 'wake-fixture' },
    environment: {},
    processFactory: {
      spawn(_command, args) {
        const child = new GatewayBridge(6400 + children.length, [...args]);
        children.push(child);
        return child as never;
      },
    },
    restartPolicy: { maxRestarts: 1, backoffMs: [100], windowMs: 60_000 },
  });
  fixtures.push({ supervisor, home });
  return { supervisor, children };
}

async function readyFixture() {
  const state = await fixture();
  const started = state.supervisor.start();
  state.children[0]!.ready();
  await started;
  state.children[0]!.respond('gateway.capabilities', { per_session_exclusive_submit: true });
  state.children[0]!.respond('client.capabilities', {});
  return state;
}

describe('OriaCoreRuntimeSupervisor sleep/wake recovery', () => {
  beforeEach(() => vi.useFakeTimers());

  afterEach(async () => {
    const pending = fixtures.splice(0);
    await Promise.all(pending.map(({ supervisor }) => supervisor.stop({ graceMs: 0 })));
    vi.clearAllTimers();
    vi.useRealTimers();
    await Promise.allSettled(
      pending.map(
        ({ supervisor }) =>
          (supervisor as unknown as { forensicsTail: Promise<void> }).forensicsTail
      )
    );
    await Promise.all(pending.map(({ home }) => rm(home, { recursive: true, force: true })));
    power.removeAllListeners();
  });

  it('probes the current bridge on resume and keeps a responsive gateway running', async () => {
    const { supervisor, children } = await readyFixture();
    power.emit('resume');
    expect(children[0]!.requests('gateway.capabilities')).toHaveLength(2);
    children[0]!.respond('gateway.capabilities', { per_session_exclusive_submit: true });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(children).toHaveLength(1);
    expect(children[0]!.kill).not.toHaveBeenCalled();
    expect(supervisor.getStatus().state).toBe('ready');
  });

  it('forwards the same admission ID when a logical prompt is retried', async () => {
    const { supervisor, children } = await readyFixture();
    for (let i = 0; i < 2; i++) {
      const pending = supervisor.request('prompt.submit', {
        submission_id: 'draft-id',
        text: 'go',
      });
      expect(children[0]!.requests('prompt.submit').at(-1)!.params).toEqual({
        input_id: 'draft-id',
        text: 'go',
      });
      children[0]!.respond('prompt.submit', { accepted: true });
      await pending;
    }
  });

  it('keeps the bridge when the second wake probe succeeds', async () => {
    const { children } = await readyFixture();
    power.emit('resume');
    await vi.advanceTimersByTimeAsync(8_000);
    children[0]!.respond('gateway.capabilities', {});
    await vi.advanceTimersByTimeAsync(8_100);
    expect(children).toHaveLength(1);
    expect(children[0]!.kill).not.toHaveBeenCalled();
  });

  it('isolates a disposed wake subscriber from the other listeners and the health check', async () => {
    const { supervisor, children } = await readyFixture();
    const woke = vi.fn();
    supervisor.onValidatedWake(() => {
      throw new Error('disposed');
    });
    supervisor.onValidatedWake(woke);
    power.emit('resume');
    children[0]!.respond('gateway.capabilities', {});
    await vi.advanceTimersByTimeAsync(8_100);
    expect(woke).toHaveBeenCalledOnce();
    expect(children[0]!.requests('gateway.capabilities')).toHaveLength(2);
    expect(children[0]!.kill).not.toHaveBeenCalled();
  });

  it('reconnects a stalled bridge to the existing owner before starting a gateway', async () => {
    const { supervisor, children } = await readyFixture();
    power.emit('resume');
    await vi.advanceTimersByTimeAsync(8_000);
    expect(children).toHaveLength(1);
    expect(children[0]!.requests('gateway.capabilities')).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(8_100);
    expect(children).toHaveLength(2);
    expect(children[1]!.args).toEqual(['-I', '-m', 'oria_desktop_gateway', '--discover-only']);
    children[1]!.ready();
    await Promise.resolve();
    expect(supervisor.getStatus()).toMatchObject({ state: 'ready', restartAttempt: 0 });
    expect(supervisor.getStatus().failure).toBeUndefined();
  });

  it('keeps retrying attach-only recovery during the wake grace without exhausting the restart ladder', async () => {
    const { supervisor, children } = await readyFixture();
    const states: string[] = [];
    supervisor.onStatus(({ state }) => states.push(state));
    power.emit('resume');
    children[0]!.exit(9);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await vi.advanceTimersByTimeAsync(1_000);
      expect(children.at(-1)!.args).toEqual([
        '-I',
        '-m',
        'oria_desktop_gateway',
        '--discover-only',
      ]);
      children.at(-1)!.exit(9);
    }
    expect(children).toHaveLength(6);
    expect(states).not.toContain('crashed');
    expect(states).not.toContain('invalid');
    expect(supervisor.getStatus()).toMatchObject({ state: 'restarting', restartAttempt: 0 });

    // An unavailable owner eventually falls back to the bounded cold-start path.
    await vi.advanceTimersByTimeAsync(10_000);
    children.at(-1)!.exit(9);
    await vi.advanceTimersByTimeAsync(100);
    expect(children.at(-1)!.args).toEqual(['-I', '-m', 'oria_desktop_gateway']);
    children.at(-1)!.ready();
    expect(supervisor.getStatus().state).toBe('ready');
  });

  it('does not mark a reconnect timeout invalid while the owner is recovering after wake', async () => {
    const { supervisor, children } = await readyFixture();
    power.emit('resume');
    children[0]!.exit(9);
    await vi.advanceTimersByTimeAsync(100);
    expect(children).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(children[1]!.kill).toHaveBeenCalled();
    expect(supervisor.getStatus().state).not.toBe('invalid');
    expect(supervisor.getStatus().state).not.toBe('crashed');
  });

  it('lets an existing startup complete within the post-resume grace instead of timing out', async () => {
    const { supervisor, children } = await fixture();
    const started = supervisor.start().catch((error: Error) => error);
    await vi.advanceTimersByTimeAsync(54_000);
    power.emit('resume');
    await vi.advanceTimersByTimeAsync(6_000);
    expect(supervisor.getStatus().state).toBe('starting');
    children[0]!.ready();
    await expect(started).resolves.toMatchObject({ state: 'ready' });
  });

  it('defers a queued startup timeout until resume has established the wake grace', async () => {
    const { supervisor, children } = await fixture();
    const started = supervisor.start().catch((error: Error) => error);
    await vi.advanceTimersByTimeAsync(54_000);
    power.emit('suspend');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(supervisor.getStatus().state).toBe('starting');
    power.emit('resume');
    children[0]!.ready();
    await expect(started).resolves.toMatchObject({ state: 'ready' });
  });

  it('removes its power listener on stop and fences a pending wake probe from a subsequent start', async () => {
    const { supervisor, children } = await readyFixture();
    expect(power.listenerCount('resume')).toBe(1);
    power.emit('resume');
    await supervisor.stop();
    expect(power.listenerCount('resume')).toBe(0);
    expect(power.listenerCount('suspend')).toBe(0);
    power.emit('resume');
    const restarted = supervisor.start();
    children[1]!.ready();
    await restarted;
    await vi.advanceTimersByTimeAsync(16_100);
    expect(power.listenerCount('resume')).toBe(1);
    expect(children).toHaveLength(2);
    expect(children[1]!.kill).not.toHaveBeenCalled();
    expect(supervisor.getStatus().state).toBe('ready');
  });
});
