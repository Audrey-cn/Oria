import { EventEmitter } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OriaCoreShutdownError } from '../../electron/modules/oria-engine/shutdown-error';
import { resolveNewCCOriaCoreInstance } from '../../electron/modules/oria-engine/instance';
import {
  OriaCoreRuntimeSupervisor,
  type OriaCoreProcessFactory,
} from '../../electron/modules/oria-engine/supervisor';

class ManualGateway extends EventEmitter {
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  exitCode: number | null = null;
  private exited = false;
  readonly stdin = Object.assign(new EventEmitter(), {
    writable: true,
    write: vi.fn(),
    end: () => this.exit(0),
  });

  constructor(readonly pid: number) {
    super();
  }

  ready(payload: Record<string, unknown> = {}): void {
    this.stdout.emit(
      'data',
      Buffer.from(
        `${JSON.stringify({
          jsonrpc: '2.0',
          method: 'event',
          params: { type: 'gateway.ready', payload },
        })}\n`
      )
    );
  }

  exit(code: number): void {
    if (this.exited) return;
    this.exited = true;
    this.exitCode = code;
    this.emit('exit', code, null);
  }

  kill(): boolean {
    this.exit(0);
    return true;
  }

  requests(method: string): { id: string; params: Record<string, unknown> }[] {
    return this.stdin.write.mock.calls
      .map(([line]) => JSON.parse(String(line)))
      .filter((frame) => frame.method === method);
  }

  respond(method: string, result: unknown): void {
    const request = this.requests(method).at(-1)!;
    this.stdout.emit(
      'data',
      Buffer.from(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result,
        })}\n`
      )
    );
  }
}

const fixtures: {
  supervisor: OriaCoreRuntimeSupervisor;
  homeDirectory: string;
}[] = [];

async function makeSupervisor(options: { maxRestarts?: number; backoffMs?: number[] } = {}) {
  const homeDirectory = await mkdtemp(join(tmpdir(), 'oria-core-supervisor-readiness-'));
  const children: ManualGateway[] = [];
  const processFactory: OriaCoreProcessFactory = {
    spawn() {
      const child = new ManualGateway(5300 + children.length);
      children.push(child);
      return child as never;
    },
  };
  const supervisor = new OriaCoreRuntimeSupervisor({
    paths: {
      manifestPath: '/runtime/engine-manifest.json',
      sourceRoot: '/runtime/oria-engine',
      pythonExecutable: '/runtime/python/bin/python3.13',
      workingDirectory: '/runtime/oria-engine',
    },
    identity: { version: '1.0.0', commit: 'readiness-fixture' },
    instance: resolveNewCCOriaCoreInstance({ userDataPath: homeDirectory }),
    environment: {},
    processFactory,
    restartPolicy: {
      maxRestarts: options.maxRestarts ?? 3,
      windowMs: 60_000,
      backoffMs: options.backoffMs ?? [100, 100, 100],
    },
  });
  fixtures.push({ supervisor, homeDirectory });
  return { supervisor, children, homeDirectory, processFactory };
}

function observe<T>(promise: Promise<T>) {
  return promise.then(
    (value) => ({ value, error: null }),
    (error: Error) => ({ value: null, error })
  );
}

// The first child exits before ready. Its replacement's own startup timer
// runs past the shared deadline, so we can exercise the latter in isolation.
async function startWithDelayedReplacement() {
  const { supervisor, children } = await makeSupervisor({ backoffMs: [10_000] });
  const started = supervisor.start();
  children[0]!.exit(9);
  await expect(started).resolves.toMatchObject({ state: 'restarting' });
  return { supervisor, children };
}

describe('OriaCoreRuntimeSupervisor request readiness barrier', () => {
  beforeEach(() => vi.useFakeTimers());

  afterEach(async () => {
    const pending = fixtures.splice(0);
    await Promise.all(pending.map(({ supervisor }) => supervisor.stop({ graceMs: 0 })));
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    await Promise.allSettled(
      pending.map(
        ({ supervisor }) =>
          (supervisor as unknown as { forensicsTail: Promise<void> }).forensicsTail
      )
    );
    await Promise.all(
      pending.map(({ homeDirectory }) => rm(homeDirectory, { recursive: true, force: true }))
    );
  });

  it.each([
    { min_version: 2, max_version: 3, features: ['sensitive-value'] },
    { min_version: 'sensitive-value', max_version: 1 },
    { min_version: 1, max_version: 0 },
    { min_version: 1, max_version: 1, features: [true] },
    null,
  ])(
    'rejects a disjoint or malformed offer before publishing ready or releasing work (%#)',
    async (wire) => {
      const { supervisor, children } = await makeSupervisor();
      const events = vi.fn();
      supervisor.onGatewayEvent(events);
      const started = observe(supervisor.start());
      const queued = observe(supervisor.request('session.list', {}));
      children[0]!.ready({ wire, profile_vault: true });
      expect((await started).error?.message).toMatch(/protocol.*repair/i);
      expect((await queued).error?.message).toMatch(/invalid.*protocol/i);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(children).toHaveLength(1);
      expect(children[0]!.stdin.write).not.toHaveBeenCalled();
      expect(events).not.toHaveBeenCalled();
      expect(await supervisor.hasProfileVault()).toBe(false);
      expect(supervisor.getStatus()).toMatchObject({
        state: 'invalid',
        failure: { code: 'ORIA_CORE_WIRE_INCOMPATIBLE' },
      });
      expect(JSON.stringify(supervisor.getStatus())).not.toContain('sensitive-value');
    }
  );

  it('selects a version without waiting for RPCs and forgets it on legacy reconnect', async () => {
    const { supervisor, children } = await makeSupervisor();
    const started = supervisor.start();
    children[0]!.ready({
      wire: { min_version: 1, max_version: 3, features: ['gateway.ping', 'future'] },
      profile_vault: true,
    });
    expect((await started).wire).toEqual({ version: 1, fastPing: false });
    expect(await supervisor.hasProfileVault()).toBe(false);
    expect(children[0]!.requests('client.capabilities')[0]!.params.wire_version).toBe(1);
    children[0]!.exit(9);
    expect(supervisor.getStatus().wire).toBeUndefined();
    await vi.advanceTimersByTimeAsync(100);
    children[1]!.ready();
    expect(supervisor.getStatus().wire).toBeUndefined();
    expect(children[1]!.requests('client.capabilities')[0]!.params).not.toHaveProperty(
      'wire_version'
    );
  });

  it('terminal quit releases startup and readiness waits without spawning a replacement', async () => {
    const { supervisor, children } = await makeSupervisor();
    const started = observe(supervisor.start());
    const request = observe(supervisor.request('session.list', {}));
    const drained = Promise.all([started, request]).then(() => undefined);
    await supervisor.closeAfterCalls(drained);
    expect((await started).error).toBeInstanceOf(OriaCoreShutdownError);
    expect((await request).error).toBeInstanceOf(OriaCoreShutdownError);
    await expect(supervisor.start()).rejects.toBeInstanceOf(OriaCoreShutdownError);
    await expect(supervisor.request('commands.catalog', {})).rejects.toBeInstanceOf(
      OriaCoreShutdownError
    );
    await vi.advanceTimersByTimeAsync(60_000);
    expect(children).toHaveLength(1);
    expect(children[0]!.exitCode).toBe(0);
    expect(supervisor.getStatus().state).toBe('stopped');
  });

  it('lets a responsive RPC finish before disconnecting on quit', async () => {
    const { supervisor, children } = await makeSupervisor();
    const started = supervisor.start();
    children[0]!.ready();
    await started;
    const request = observe(supervisor.request('groups.list', {}));
    const closing = supervisor.closeAfterCalls(request.then(() => undefined));
    await vi.advanceTimersByTimeAsync(500);
    expect(children[0]!.exitCode).toBeNull();
    children[0]!.respond('groups.list', { rooms: ['work'] });
    expect((await request).value).toEqual({ rooms: ['work'] });
    await closing;
    expect(children[0]!.exitCode).toBe(0);
  });

  it('breaks an RPC drain cycle and reaps a stubborn child within the 5s quit budget', async () => {
    const { supervisor, children } = await makeSupervisor();
    const started = supervisor.start();
    const child = children[0]!;
    child.ready();
    await started;
    const request = observe(supervisor.request('groups.list', {}));
    const end = vi.spyOn(child.stdin, 'end').mockImplementation(() => {});
    const kill = vi.spyOn(child, 'kill');
    const closing = supervisor.closeAfterCalls(request.then(() => undefined));
    await vi.advanceTimersByTimeAsync(1_500);
    expect(end).toHaveBeenCalledOnce();
    expect(kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(kill).toHaveBeenCalledWith('SIGKILL');
    await closing;
    expect((await request).error).toBeInstanceOf(OriaCoreShutdownError);
    expect(supervisor.getStatus().state).toBe('stopped');
    expect(children).toHaveLength(1);
  });

  it('waits during starting and dispatches the normalized request once ready', async () => {
    const { supervisor, children } = await makeSupervisor();
    const started = observe(supervisor.start());
    const result = observe(supervisor.request('session.list', {}));
    await Promise.resolve();
    expect(children[0]!.requests('session.list')).toEqual([]);

    children[0]!.ready();
    await started;
    await Promise.resolve();
    expect(children[0]!.requests('session.list')).toMatchObject([
      { params: { archived: 'exclude' } },
    ]);
    children[0]!.respond('session.list', { sessions: ['ready-session'] });
    expect(await result).toEqual({ value: { sessions: ['ready-session'] }, error: null });
  });

  it('lets a slow initial bootstrap become ready within its gateway deadline', async () => {
    const { supervisor, children } = await makeSupervisor();
    const started = observe(supervisor.start());
    let settled = false;
    const result = observe(supervisor.request('session.list', {})).then((outcome) => {
      settled = true;
      return outcome;
    });
    await vi.advanceTimersByTimeAsync(74_000);
    expect(settled).toBe(false);
    expect(children[0]!.requests('session.list')).toEqual([]);

    children[0]!.ready();
    await started;
    await Promise.resolve();
    children[0]!.respond('session.list', { sessions: ['slow-start-session'] });
    expect(await result).toEqual({ value: { sessions: ['slow-start-session'] }, error: null });
  });

  it('dispatches a first-run provider save once after a slow startup loses its first connection', async () => {
    const { supervisor, children } = await makeSupervisor({ backoffMs: [1_000] });
    const started = supervisor.start();
    await vi.advanceTimersByTimeAsync(34_500);
    children[0]!.exit(9);
    // Fresh initialization returns at this point. The save joins the existing
    // readiness period while the supervisor is waiting to reconnect.
    await expect(started).resolves.toMatchObject({ state: 'restarting' });
    const input = { profile: null, name: 'Local', base_url: 'http://127.0.0.1:8080/v1' };
    const save = observe(supervisor.request('model.custom.upsert', input));
    await vi.advanceTimersByTimeAsync(10_500);
    expect(children[0]!.requests('model.custom.upsert')).toEqual([]);
    expect(children[1]!.requests('model.custom.upsert')).toEqual([]);
    children[1]!.ready();
    await Promise.resolve();
    expect(children[1]!.requests('model.custom.upsert')).toMatchObject([{ params: input }]);
    children[1]!.respond('model.custom.upsert', { slug: 'local' });
    expect(await save).toEqual({ value: { slug: 'local' }, error: null });
  });

  it('does not redeliver a dispatched save when the connection drops before its reply', async () => {
    const { supervisor, children } = await makeSupervisor();
    const started = supervisor.start();
    const save = observe(supervisor.request('model.custom.upsert', { name: 'Local' }));
    children[0]!.ready();
    await started;
    expect(children[0]!.requests('model.custom.upsert')).toHaveLength(1);
    children[0]!.exit(9);
    expect((await save).error).toBeInstanceOf(Error);
    await vi.advanceTimersByTimeAsync(100);
    children[1]!.ready();
    await vi.advanceTimersByTimeAsync(0);
    expect(children[1]!.requests('model.custom.upsert')).toEqual([]);
  });

  it('shares one deadline across concurrent callers and keeps a timed-out period rejected', async () => {
    const { supervisor, children } = await startWithDelayedReplacement();
    let settled = false;
    const first = observe(supervisor.request('session.list', {})).then((outcome) => {
      settled = true;
      return outcome;
    });
    await vi.advanceTimersByTimeAsync(79_999);
    expect(settled).toBe(false);
    const second = observe(supervisor.request('groups.list', {}));
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(true);

    const firstResult = await first;
    const secondResult = await second;
    expect(firstResult.error?.message).toMatch(/ready.*timed out.*80000ms/i);
    expect(secondResult.error).toBe(firstResult.error);
    expect((await observe(supervisor.request('session.list', {}))).error).toBe(firstResult.error);
    expect(children[1]!.requests('session.list')).toEqual([]);
    expect(children[1]!.requests('groups.list')).toEqual([]);
  });

  it('bounds waiting by the current startup period even for a late caller', async () => {
    const { supervisor } = await startWithDelayedReplacement();
    await vi.advanceTimersByTimeAsync(79_999);
    const result = observe(supervisor.request('session.list', {}));
    await vi.advanceTimersByTimeAsync(1);
    expect((await result).error?.message).toMatch(/timed out.*80000ms/i);
  });

  it('waits through the restart backoff and the replacement child startup', async () => {
    const { supervisor, children } = await makeSupervisor();
    const started = supervisor.start();
    children[0]!.ready();
    await started;
    children[0]!.exit(9);
    expect(supervisor.getStatus().state).toBe('restarting');
    const result = observe(supervisor.request('groups.list', {}));
    await vi.advanceTimersByTimeAsync(100);
    expect(supervisor.getStatus().state).toBe('starting');
    expect(children[1]!.requests('groups.list')).toEqual([]);
    children[1]!.ready();
    await Promise.resolve();
    expect(children[1]!.requests('groups.list')).toHaveLength(1);
    children[1]!.respond('groups.list', { rooms: ['recovered-room'] });
    expect(await result).toEqual({ value: { rooms: ['recovered-room'] }, error: null });
    expect(children[0]!.requests('groups.list')).toEqual([]);
  });

  it('keeps the same deadline while repeated crashes move between starting and restarting', async () => {
    const { supervisor, children } = await makeSupervisor({ backoffMs: [41_000, 41_000] });
    void observe(supervisor.start());
    const first = observe(supervisor.request('session.list', {}));
    children[0]!.exit(9);
    await vi.advanceTimersByTimeAsync(41_000);
    children[1]!.exit(9);
    const second = observe(supervisor.request('groups.list', {}));
    await vi.advanceTimersByTimeAsync(39_000);
    const rejected = await first;
    expect(rejected.error?.message).toMatch(/timed out.*80000ms/i);
    expect((await second).error).toBe(rejected.error);
    expect(children).toHaveLength(2);
  });

  it('allows fresh requests after a timeout without replaying an expired save', async () => {
    const { supervisor, children } = await startWithDelayedReplacement();
    const first = observe(supervisor.request('model.custom.upsert', { name: 'Local' }));
    await vi.advanceTimersByTimeAsync(80_000);
    expect((await first).error?.message).toMatch(/timed out/);
    children[1]!.ready();
    const recovered = supervisor.request('groups.list', {});
    children[1]!.respond('groups.list', { rooms: ['late-ready'] });
    await expect(recovered).resolves.toEqual({ rooms: ['late-ready'] });
    expect(children[1]!.requests('model.custom.upsert')).toEqual([]);
  });

  it('rejects immediately when initially stopped', async () => {
    const { supervisor } = await makeSupervisor();
    await expect(supervisor.request('session.list', {})).rejects.toThrow(/not ready \(stopped\)/);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps startup and an unsent save on the recovery path when initial attach times out', async () => {
    const { supervisor, children, homeDirectory } = await makeSupervisor();
    await writeFile(
      join(homeDirectory, 'daemon.json'),
      JSON.stringify({
        pid: process.pid,
        instanceDir: homeDirectory,
        engineVersion: '1.0.0',
        wsUrl: 'ws://127.0.0.1:4321/api/ws',
        apiOrigin: 'http://127.0.0.1:4321',
        instanceId: 'owner',
        controlSocketPath: join(homeDirectory, 'control.sock'),
        startedAt: Date.now(),
      })
    );
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
    const started = observe(supervisor.start());
    const save = observe(supervisor.request('model.custom.upsert', { name: 'Local' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(supervisor.getDaemonStartupMode()).toBe('attach');
    await vi.advanceTimersByTimeAsync(8_000);
    expect((await started).value).toMatchObject({ state: 'restarting' });
    expect(children[0]!.stdin.write).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    children[1]!.ready();
    await Promise.resolve();
    expect(children[1]!.requests('model.custom.upsert')).toHaveLength(1);
    children[1]!.respond('model.custom.upsert', { ok: true });
    expect((await save).value).toEqual({ ok: true });
  });

  it('settles readiness and sanitizes a synchronous spawn failure, including on respawn', async () => {
    const { supervisor, children, processFactory } = await makeSupervisor();
    const fail = () => {
      throw new Error('spawn failed api_key=FAKEVALUE123');
    };
    const spawn = vi.spyOn(processFactory, 'spawn').mockImplementationOnce(fail);
    const first = await observe(supervisor.start());
    expect(first.error?.message).toBe('spawn failed api_key=[REDACTED]');
    expect(supervisor.getStatus()).toMatchObject({
      state: 'invalid',
      failure: { code: 'ORIA_CORE_SPAWN_FAILED' },
    });
    const started = supervisor.start();
    children[0]!.ready();
    await started;
    spawn.mockImplementationOnce(fail);
    children[0]!.exit(9);
    const queued = observe(supervisor.request('session.list', {}));
    await vi.advanceTimersByTimeAsync(100);
    expect((await queued).error?.message).toContain('invalid');
    expect(JSON.stringify(supervisor.getStatus())).not.toContain('FAKEVALUE123');
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['invalid frame', 'broken pipe', 'unwritable pipe', 'write error', 'read error'])(
    'recovers stdio after %s without redelivering writes',
    async (fault) => {
      const { supervisor, children } = await makeSupervisor();
      const started = supervisor.start();
      children[0]!.ready();
      await started;
      const save = observe(supervisor.request('model.custom.upsert', { name: 'Local' }));
      if (fault === 'unwritable pipe') children[0]!.stdin.writable = false;
      if (fault === 'write error')
        children[0]!.stdin.write.mockImplementationOnce(() => {
          throw new Error('EPIPE private details');
        });
      if (fault === 'invalid frame')
        children[0]!.stdout.emit('data', Buffer.from('invalid-json\n'));
      if (fault === 'broken pipe')
        children[0]!.stdin.emit('error', new Error('EPIPE private details'));
      if (fault === 'read error') children[0]!.stdout.emit('error', new Error('private details'));
      if (fault === 'unwritable pipe' || fault === 'write error')
        await expect(supervisor.request('session.list', {})).rejects.toThrow(/stdin is closed/);
      expect(supervisor.getStatus().state).toBe('restarting');
      expect((await save).error?.message).toMatch(/Invalid JSON|std(in|out) is closed/);
      const fresh = supervisor.request('groups.list', {});
      await vi.advanceTimersByTimeAsync(100);
      children[1]!.ready();
      await Promise.resolve();
      expect(children[1]!.requests('model.custom.upsert')).toEqual([]);
      children[1]!.respond('groups.list', { rooms: [] });
      await expect(fresh).resolves.toEqual({ rooms: [] });
    }
  );

  it('waits for an unusable pipe to exit before dispatching new work', async () => {
    const { supervisor, children } = await makeSupervisor();
    const started = supervisor.start();
    children[0]!.ready();
    await started;
    vi.spyOn(children[0]!, 'kill').mockReturnValue(true);
    children[0]!.stdin.emit('error', new Error('broken pipe'));
    expect(supervisor.getStatus().state).toBe('restarting');
    const fresh = observe(supervisor.request('groups.list', {}));
    await vi.advanceTimersByTimeAsync(500);
    expect(children).toHaveLength(1);
    children[0]!.exit(9);
    await vi.advanceTimersByTimeAsync(100);
    children[1]!.ready();
    await Promise.resolve();
    children[1]!.respond('groups.list', { rooms: [] });
    expect((await fresh).value).toEqual({ rooms: [] });
  });

  it('keeps a healthy RPC connection when only diagnostics or request serialization fail', async () => {
    const { supervisor, children } = await makeSupervisor();
    const started = supervisor.start();
    children[0]!.ready();
    await started;
    children[0]!.stderr.emit('error', new Error('private diagnostics'));
    await expect(supervisor.request('model.custom.upsert', { invalid: 1n })).rejects.toThrow();
    expect(children[0]!.requests('model.custom.upsert')).toEqual([]);
    const request = supervisor.request('groups.list', {});
    children[0]!.respond('groups.list', { rooms: [] });
    await expect(request).resolves.toEqual({ rooms: [] });
    expect(supervisor.getStatus().state).toBe('ready');
  });

  it('ignores an invalidated child exit after a manual stop', async () => {
    const { supervisor, children } = await makeSupervisor();
    const started = observe(supervisor.start());
    vi.spyOn(children[0]!, 'kill').mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(75_000);
    expect((await started).error?.message).toMatch(/timed out/);
    await supervisor.stop();
    children[0]!.exit(9);
    await vi.advanceTimersByTimeAsync(100);
    expect(supervisor.getStatus().state).toBe('stopped');
    expect(children).toHaveLength(1);
  });

  it('does not arm a delayed respawn after a restarting subscriber stops the supervisor', async () => {
    const { supervisor, children } = await makeSupervisor();
    const started = supervisor.start();
    children[0]!.ready();
    await started;
    supervisor.onStatus(({ state }) => {
      if (state === 'restarting') void supervisor.stop();
    });
    children[0]!.exit(9);
    expect(supervisor.getStatus().state).toBe('stopped');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not orphan a child when a starting subscriber stops the supervisor', async () => {
    const { supervisor, children } = await makeSupervisor();
    supervisor.onStatus(({ state }) => {
      if (state === 'starting') void supervisor.stop();
    });
    const started = observe(supervisor.start());
    expect(children).toHaveLength(0);
    expect((await started).error?.message).toMatch(/startup cancelled/);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not retire a new connection started from the previous stopped notification', async () => {
    const { supervisor, children } = await makeSupervisor();
    const first = supervisor.start();
    children[0]!.ready();
    await first;
    let next: ReturnType<typeof supervisor.start> | undefined;
    const unsubscribe = supervisor.onStatus(({ state }) => {
      if (state !== 'stopped') return;
      unsubscribe();
      next = supervisor.start();
    });
    await supervisor.stop();
    expect(supervisor.getStatus().state).toBe('starting');
    children[1]!.ready();
    await expect(next).resolves.toMatchObject({ state: 'ready', pid: children[1]!.pid });
  });

  it('rejects immediately after a spawn failure has made the runtime invalid', async () => {
    const { supervisor, children } = await makeSupervisor();
    const started = observe(supervisor.start());
    children[0]!.emit('error', new Error('fixture spawn failure'));
    expect((await started).error?.message).toBe('fixture spawn failure');
    await expect(supervisor.request('session.list', {})).rejects.toThrow(/not ready \(invalid\)/);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['stop', 'spawn failure', 'clean exit', 'exhausted restart'] as const)(
    'interrupts a readiness wait promptly on %s',
    async (failure) => {
      const { supervisor, children } = await makeSupervisor({ maxRestarts: 0 });
      void observe(supervisor.start());
      const result = observe(supervisor.request('session.list', {}));
      if (failure === 'stop') await supervisor.stop();
      if (failure === 'spawn failure')
        children[0]!.emit('error', new Error('fixture spawn failure'));
      if (failure === 'clean exit') children[0]!.exit(0);
      if (failure === 'exhausted restart') children[0]!.exit(9);
      const rejected = await result;
      expect(rejected.error?.message).toMatch(/not ready \((stopping|stopped|invalid|crashed)\)/);
      expect(children[0]!.requests('session.list')).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it('does not dispatch when a ready status listener immediately stops the runtime', async () => {
    const { supervisor, children } = await makeSupervisor();
    void observe(supervisor.start());
    const result = observe(supervisor.request('session.list', {}));
    supervisor.onStatus((status) => {
      if (status.state === 'ready') void supervisor.stop();
    });
    children[0]!.ready();
    expect((await result).error?.message).toMatch(/not ready/);
    expect(children[0]!.requests('session.list')).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not dispatch an old wait to a replacement that is already ready', async () => {
    const { supervisor, children } = await makeSupervisor();
    void observe(supervisor.start());
    const result = observe(supervisor.request('session.list', {}));
    let replaced = false;
    supervisor.onStatus((status) => {
      if (status.state !== 'ready' || replaced) return;
      replaced = true;
      children[0]!.exit(9);
      vi.advanceTimersByTime(100);
      children[1]!.ready();
    });
    children[0]!.ready();
    expect(supervisor.getStatus().state).toBe('ready');
    expect((await result).error?.message).toMatch(/not ready/);
    expect(children[0]!.requests('session.list')).toEqual([]);
    expect(children[1]!.requests('session.list')).toEqual([]);
  });

  it('releases a completed barrier so a subsequent start gets its own readiness wait', async () => {
    const { supervisor, children } = await makeSupervisor();
    const firstStart = supervisor.start();
    const first = observe(supervisor.request('groups.list', {}));
    children[0]!.ready();
    await firstStart;
    await Promise.resolve();
    children[0]!.respond('groups.list', { rooms: ['first'] });
    expect((await first).error).toBeNull();
    await supervisor.stop();

    const secondStart = supervisor.start();
    const second = observe(supervisor.request('groups.list', {}));
    await Promise.resolve();
    expect(children[1]!.requests('groups.list')).toEqual([]);
    children[1]!.ready();
    await secondStart;
    await Promise.resolve();
    children[1]!.respond('groups.list', { rooms: ['second'] });
    expect(await second).toEqual({ value: { rooms: ['second'] }, error: null });
  });
});
