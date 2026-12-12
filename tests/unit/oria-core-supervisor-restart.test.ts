import { resolveNewCCOriaCoreInstance } from '../../electron/modules/oria-engine/instance';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { OriaCoreRuntimePaths } from '../../electron/modules/oria-engine';
import {
  OriaCoreRuntimeSupervisor,
  type OriaCoreProcessFactory,
} from '../../electron/modules/oria-engine/supervisor';
import type { OriaCoreJsonRpcClient } from '../../electron/modules/oria-engine/json-rpc-client';
import { readCrashReports } from '../../electron/modules/oria-engine/crash-forensics';

const paths: OriaCoreRuntimePaths = {
  manifestPath: '/runtime/engine-manifest.json',
  sourceRoot: '/runtime/oria-engine',
  pythonExecutable: '/runtime/python/bin/python3.13',
  workingDirectory: '/runtime/oria-engine',
};
const identity = { version: 'restart-fixture-version', commit: 'restart-fixture-commit' };

class FakeGateway extends EventEmitter {
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  exitCode: number | null = null;
  private exited = false;

  constructor(readonly pid: number) {
    super();
  }

  readonly stdin = {
    writable: true,
    write: vi.fn(),
    end: () => {
      // The real gateway exits cleanly when its stdin closes.
      this.exit(0);
    },
  };

  ready(): void {
    const frame = {
      jsonrpc: '2.0',
      method: 'event',
      params: { type: 'gateway.ready', payload: {} },
    };
    this.stdout.emit('data', Buffer.from(`${JSON.stringify(frame)}\n`));
  }

  stderrWrite(text: string): void {
    this.stderr.emit('data', Buffer.from(text));
  }

  exit(code: number | null, signal: string | null = null): void {
    if (this.exited) return;
    this.exited = true;
    this.exitCode = code;
    this.emit('exit', code, signal);
  }

  kill(signal?: string): boolean {
    this.exit(this.exitCode ?? 0, signal ?? null);
    return true;
  }
}

type Behavior = (child: FakeGateway) => void;
const crash = (child: FakeGateway) => child.exit(9);
const becomeReady = (child: FakeGateway) => child.ready();

function scriptedFactory(behaviors: Behavior[]) {
  const children: FakeGateway[] = [];
  const processFactory: OriaCoreProcessFactory = {
    spawn() {
      const child = new FakeGateway(4200 + children.length);
      children.push(child);
      const behavior = behaviors[children.length - 1] ?? behaviors[behaviors.length - 1];
      // Defer until the supervisor has attached its listeners.
      setImmediate(() => behavior(child));
      return child as never;
    },
  };
  return { processFactory, children };
}

async function makeSupervisor(
  behaviors: Behavior[],
  options: { maxRestarts?: number; stableMs?: number } = {}
) {
  const homeDirectory = await mkdtemp(join(tmpdir(), 'oria-core-supervisor-restart-'));
  const { processFactory, children } = scriptedFactory(behaviors);
  const supervisor = new OriaCoreRuntimeSupervisor({
    instance: resolveNewCCOriaCoreInstance({ userDataPath: homeDirectory }),
    paths,
    identity,
    processFactory,
    environment: {},
    // Fast deterministic ladder: 1ms backoff steps.
    restartPolicy: {
      maxRestarts: options.maxRestarts ?? 3,
      windowMs: 60_000,
      backoffMs: [1, 1, 1],
    },
    stableMs: options.stableMs ?? 60_000,
  });
  const forensicsPath = join(homeDirectory, 'oria-core', 'logs', 'runtime-forensics.jsonl');
  return { supervisor, children, forensicsPath, homeDirectory };
}

function manualFactory() {
  const children: FakeGateway[] = [];
  const processFactory: OriaCoreProcessFactory = {
    spawn() {
      const child = new FakeGateway(4200 + children.length);
      children.push(child);
      return child as never;
    },
  };
  return { processFactory, children };
}

interface FakeSupervisorInternals {
  restartPending: boolean;
  restartAttempt: number;
  recentRestarts: number[];
  lastCrash: unknown;
  forensicsTail: Promise<void>;
}

/** Fake-clock fixtures, drained and removed in the describe's teardown. */
const fakeClockFixtures: { internals: FakeSupervisorInternals; homeDirectory: string }[] = [];

async function makeFakeSupervisor(
  options: { maxRestarts?: number; backoffMs?: number[] } = {}
): Promise<{
  supervisor: OriaCoreRuntimeSupervisor;
  children: FakeGateway[];
  forensicsPath: string;
  internals: FakeSupervisorInternals;
  states: string[];
}> {
  const homeDirectory = await mkdtemp(join(tmpdir(), 'oria-core-supervisor-fake-clock-'));
  const { processFactory, children } = manualFactory();
  const supervisor = new OriaCoreRuntimeSupervisor({
    instance: resolveNewCCOriaCoreInstance({ userDataPath: homeDirectory }),
    paths,
    identity,
    processFactory,
    environment: {},
    restartPolicy: {
      maxRestarts: options.maxRestarts ?? 3,
      windowMs: 60_000,
      backoffMs: options.backoffMs ?? [1, 1, 1],
    },
    stableMs: 60_000,
  });
  const states: string[] = [];
  supervisor.onStatus((status) => states.push(status.state));
  const internals = supervisor as unknown as FakeSupervisorInternals;
  fakeClockFixtures.push({ internals, homeDirectory });
  return {
    supervisor,
    children,
    forensicsPath: join(homeDirectory, 'oria-core', 'logs', 'runtime-forensics.jsonl'),
    internals,
    states,
  };
}

/**
 * Deterministic concurrency tests for "a crash leaves a pending backoff
 * restart, and while waiting a stop / import / upgrade / instance switch
 * happens". Fake timers only: every clock advance is explicit.
 */
describe('OriaCoreRuntimeSupervisor restart × maintenance races (fake timers)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(async () => {
    // Unconditional teardown: discard pending fake timers first so a stale
    // backoff callback can never fire against a removed fixture, then drain
    // in-flight crash-report writes before removing the fixture homes.
    vi.clearAllTimers();
    vi.useRealTimers();
    const fixtures = fakeClockFixtures.splice(0);
    await Promise.allSettled(fixtures.map((fixture) => fixture.internals.forensicsTail));
    await Promise.allSettled(
      fixtures.map((fixture) => rm(fixture.homeDirectory, { recursive: true, force: true }))
    );
  });

  it('stop() during the backoff cancels the pending restart and the next start begins from a clean ladder', async () => {
    // maxRestarts: 1 — a ladder that did NOT reset would exhaust on the very
    // next crash instead of granting restart attempt 1 again.
    const { supervisor, children, internals } = await makeFakeSupervisor({
      maxRestarts: 1,
      backoffMs: [1],
    });

    const started = supervisor.start();
    children[0]!.ready();
    await started;
    expect(supervisor.getStatus().state).toBe('ready');

    // Crash after ready -> `restarting` with a pending backoff timer.
    children[0]!.exit(9);
    expect(supervisor.getStatus()).toMatchObject({ state: 'restarting', restartAttempt: 1 });
    expect(internals.restartPending).toBe(true);
    expect(internals.recentRestarts).toHaveLength(1);

    // What maintenance does: stop() lands before the backoff fires.
    await supervisor.stop({ graceMs: 5 });
    expect(supervisor.getStatus().state).toBe('stopped');
    expect(internals.restartPending).toBe(false);

    // Advancing past the backoff spawns NO new gateway.
    await vi.advanceTimersByTimeAsync(50);
    expect(children).toHaveLength(1);
    expect(supervisor.getStatus().state).toBe('stopped');

    // The cancelled restart must not grow the ladder.
    expect(internals.restartAttempt).toBe(1);
    expect(internals.recentRestarts).toHaveLength(1);

    // A following user start() works and starts from a clean ladder.
    const restarted = supervisor.start();
    expect(children).toHaveLength(2);
    children[1]!.ready();
    await restarted;
    expect(supervisor.getStatus()).toMatchObject({ state: 'ready', restartAttempt: 0 });

    // Clean-ladder proof: with maxRestarts = 1 this crash is granted attempt 1
    // again (an un-reset ladder would land on `crashed` as exhausted).
    children[1]!.exit(9);
    expect(supervisor.getStatus()).toMatchObject({ state: 'restarting', restartAttempt: 1 });
    await supervisor.stop({ graceMs: 5 });
    expect(supervisor.getStatus().state).toBe('stopped');
    // Both crashes left forensics writes in flight; drain them for isolation.
    await internals.forensicsTail;
  });

  it('stop() during an in-flight backoff respawn leaves no orphan child and no second spawn', async () => {
    const { supervisor, children, internals } = await makeFakeSupervisor({ backoffMs: [1] });

    const started = supervisor.start();
    children[0]!.ready();
    await started;

    // Crash -> restarting; the backoff then respawns a child that is spawned
    // but NOT yet ready when stop() lands.
    children[0]!.exit(9);
    expect(supervisor.getStatus().state).toBe('restarting');
    await vi.advanceTimersByTimeAsync(1);
    expect(children).toHaveLength(2);
    expect(children[1]!.exitCode).toBeNull();
    expect(supervisor.getStatus().state).toBe('starting');

    await supervisor.stop({ graceMs: 5 });
    expect(supervisor.getStatus().state).toBe('stopped');
    // The mid-flight respawn was stopped, not orphaned.
    expect(children[1]!.exitCode).not.toBeNull();
    expect(internals.restartPending).toBe(false);

    // No second spawn: the ladder stays quiet afterwards.
    await vi.advanceTimersByTimeAsync(100);
    expect(children).toHaveLength(2);
    expect(supervisor.getStatus().state).toBe('stopped');
    // The crash left a forensics write in flight; drain it for isolation.
    await internals.forensicsTail;
  });

  it('a graceful stop (exit after stdin close) produces no crash report', async () => {
    const { supervisor, children, internals, forensicsPath, states } = await makeFakeSupervisor();

    const started = supervisor.start();
    children[0]!.ready();
    await started;

    await supervisor.stop({ graceMs: 5 });
    expect(supervisor.getStatus().state).toBe('stopped');
    await vi.advanceTimersByTimeAsync(50);

    expect(states).not.toContain('restarting');
    expect(states).not.toContain('crashed');
    expect(supervisor.getStatus().lastCrash).toBeUndefined();
    expect(internals.lastCrash).toBeNull();
    await internals.forensicsTail;
    expect(await readCrashReports(forensicsPath)).toEqual([]);
    expect(children).toHaveLength(1);
  });

  it('SIGKILL after the grace period produces no crash report', async () => {
    const { supervisor, children, internals, forensicsPath, states } = await makeFakeSupervisor();

    const started = supervisor.start();
    children[0]!.ready();
    await started;

    // The child ignores stdin close; only the grace SIGKILL ends it, as a
    // signalled death (exitCode null, signal SIGKILL) while `stopping`.
    const child = children[0]!;
    child.stdin.end = vi.fn();
    child.kill = ((signal?: string) => {
      child.exit(null, signal ?? 'SIGKILL');
      return true;
    }) as typeof child.kill;

    const stopping = supervisor.stop({ graceMs: 20 });
    await vi.advanceTimersByTimeAsync(20);
    await stopping;

    expect(supervisor.getStatus().state).toBe('stopped');
    await vi.advanceTimersByTimeAsync(50);
    expect(states).not.toContain('restarting');
    expect(states).not.toContain('crashed');
    expect(supervisor.getStatus().lastCrash).toBeUndefined();
    expect(internals.lastCrash).toBeNull();
    await internals.forensicsTail;
    expect(await readCrashReports(forensicsPath)).toEqual([]);
    expect(children).toHaveLength(1);
  });

  it('a SIGTERM death while stopping produces no crash report', async () => {
    const { supervisor, children, internals, forensicsPath, states } = await makeFakeSupervisor();

    const started = supervisor.start();
    children[0]!.ready();
    await started;

    const child = children[0]!;
    child.stdin.end = vi.fn();
    const stopping = supervisor.stop({ graceMs: 1_000 });
    // The gateway dies to an external SIGTERM mid-shutdown.
    child.exit(null, 'SIGTERM');
    await stopping;

    expect(supervisor.getStatus().state).toBe('stopped');
    await vi.advanceTimersByTimeAsync(50);
    expect(states).not.toContain('restarting');
    expect(states).not.toContain('crashed');
    expect(supervisor.getStatus().lastCrash).toBeUndefined();
    expect(internals.lastCrash).toBeNull();
    await internals.forensicsTail;
    expect(await readCrashReports(forensicsPath)).toEqual([]);
  });

  it('a hard crash during stop (child exits while stopping) schedules no restart', async () => {
    const { supervisor, children, internals, forensicsPath, states } = await makeFakeSupervisor({
      backoffMs: [1],
    });

    const started = supervisor.start();
    children[0]!.ready();
    await started;

    // The gateway dies hard (exit 9) at the moment stop() closes its stdin —
    // the child-exits-during-stopRuntime shape of the maintenance race.
    const child = children[0]!;
    child.stdin.end = () => {
      child.exit(9);
    };

    await supervisor.stop({ graceMs: 5 });
    expect(supervisor.getStatus().state).toBe('stopped');

    // No restart is scheduled and none fires later.
    expect(internals.restartPending).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(children).toHaveLength(1);
    expect(supervisor.getStatus().state).toBe('stopped');
    expect(states).not.toContain('restarting');
    expect(supervisor.getStatus().lastCrash).toBeUndefined();
    expect(internals.lastCrash).toBeNull();
    await internals.forensicsTail;
    expect(await readCrashReports(forensicsPath)).toEqual([]);
  });

  it('a cancelled backoff never consumes a newer restart request (no early extra spawn)', async () => {
    const { supervisor, children, internals } = await makeFakeSupervisor({
      backoffMs: [100, 100, 100],
    });

    // t=0: start/ready A, then crash A — its backoff respawn is due at t=100.
    const startedA = supervisor.start();
    children[0]!.ready();
    await startedA;
    children[0]!.exit(9);
    expect(supervisor.getStatus().state).toBe('restarting');
    expect(internals.restartPending).toBe(true);

    // t=10: maintenance stop() cancels A's pending restart, then a fresh
    // start/ready B crashes too — re-arming restartPending with ITS OWN backoff
    // respawn due at t=110.
    await vi.advanceTimersByTimeAsync(10);
    await supervisor.stop({ graceMs: 5 });
    const startedB = supervisor.start();
    children[1]!.ready();
    await startedB;
    children[1]!.exit(9);
    expect(supervisor.getStatus()).toMatchObject({ state: 'restarting', restartAttempt: 1 });
    expect(internals.restartPending).toBe(true);

    // t=100: A's cancelled backoff must not fire early — a stale callback that
    // consumed B's re-armed request would spawn here (bypassing B's backoff).
    await vi.advanceTimersByTimeAsync(90);
    expect(children).toHaveLength(2);
    expect(internals.restartPending).toBe(true);

    // t=110+: B's legitimate restart spawns — exactly one third child.
    await vi.advanceTimersByTimeAsync(20);
    expect(children).toHaveLength(3);
    expect(children[2]!.exitCode).toBeNull();
    expect(internals.restartPending).toBe(false);

    await supervisor.stop({ graceMs: 5 });
    await internals.forensicsTail;
  });
});

describe('OriaCoreRuntimeSupervisor restart loop', () => {
  it('restarts after an unexpected crash and surfaces the restarting state', async () => {
    const { supervisor, children } = await makeSupervisor([crash, becomeReady]);

    // start() resolves once the ladder takes over (state `restarting`).
    await expect(supervisor.start()).resolves.toMatchObject({ state: 'restarting' });
    expect(supervisor.getStatus().restartAttempt).toBe(1);

    await vi.waitFor(() => expect(supervisor.getStatus().state).toBe('ready'));
    expect(children).toHaveLength(2);
    expect(supervisor.getStatus().restartAttempt).toBe(1);
    await supervisor.stop({ graceMs: 200 });
  });

  it('exhausts the bounded ladder and lands on crashed with forensics', async () => {
    const { supervisor, children, forensicsPath } = await makeSupervisor([crash]);

    await supervisor.start();
    await vi.waitFor(() => expect(supervisor.getStatus().state).toBe('crashed'), {
      timeout: 4_000,
    });

    // 3 granted restarts + the final exhausting crash.
    expect(children).toHaveLength(4);
    const status = supervisor.getStatus();
    expect(status.restartAttempt).toBe(0);
    expect(status.lastCrash).toMatchObject({
      state: 'crashed',
      failure: { exitCode: 9 },
      restartAttempt: 3,
    });
    expect(status.failure?.exitCode).toBe(9);

    const reports = await vi.waitFor(async () => {
      const records = await readCrashReports(forensicsPath);
      // Every crash is persisted, including the exhausting one.
      expect(records).toHaveLength(4);
      return records;
    });
    expect(reports[3]?.restartAttempt).toBe(3);
  });

  it('records signal, stderr tail, and the last RPC in forensics', async () => {
    const { supervisor, forensicsPath } = await makeSupervisor([becomeReady], {
      maxRestarts: 0,
    });

    await supervisor.start();
    const pending = supervisor.request('session.list', {});
    pending.catch(() => undefined); // closed by the crash below.
    const child = (supervisor as unknown as { child: FakeGateway }).child;
    child.stderrWrite('fixture evidence\n');
    child.exit(9);

    await vi.waitFor(() => expect(supervisor.getStatus().state).toBe('crashed'));
    const lastCrash = supervisor.getStatus().lastCrash;
    expect(lastCrash).toMatchObject({
      state: 'crashed',
      failure: { code: 'ORIA_CORE_PROCESS_EXIT', exitCode: 9 },
      lastRpc: { method: 'session.list' },
    });
    expect(lastCrash?.stderrTail).toEqual(['fixture evidence']);
    expect(lastCrash?.uptimeMs).toBeGreaterThanOrEqual(0);

    const reports = await vi.waitFor(async () => {
      const records = await readCrashReports(forensicsPath);
      expect(records).toHaveLength(1);
      return records;
    });
    expect(reports[0]?.lastRpc).toMatchObject({ method: 'session.list' });
  });

  it('redacts secrets from the crash evidence on the status and on disk', async () => {
    const { supervisor, forensicsPath } = await makeSupervisor([becomeReady], {
      maxRestarts: 0,
    });

    await supervisor.start();
    const child = (supervisor as unknown as { child: FakeGateway }).child;
    child.stderrWrite('leak api_key=FAKEVALUE123 sk-test-FAKE0000000000000000\n');
    child.exit(9);

    await vi.waitFor(() => expect(supervisor.getStatus().state).toBe('crashed'));
    const status = supervisor.getStatus();
    const serialized = JSON.stringify(status);
    expect(serialized).not.toContain('FAKEVALUE123');
    expect(serialized).not.toContain('sk-test-FAKE0000000000000000');
    // The live failure message and the report both carry only markers.
    expect(status.failure?.message).toContain('sk-[REDACTED]');
    expect(status.failure?.message).toContain('api_key=[REDACTED]');
    expect(status.lastCrash?.stderrTail).toEqual(['leak api_key=[REDACTED] sk-[REDACTED]']);

    const persisted = await vi.waitFor(async () => {
      const text = await readFile(forensicsPath, 'utf8');
      expect(text).toContain('ORIA_CORE_PROCESS_EXIT');
      return text;
    });
    expect(persisted).not.toContain('FAKEVALUE123');
    expect(persisted).not.toContain('sk-test-FAKE0000000000000000');
    expect(persisted).toContain('[REDACTED]');
  });

  it('captures the termination signal on a signalled death', async () => {
    const { supervisor } = await makeSupervisor([(child) => child.exit(null, 'SIGSEGV')], {
      maxRestarts: 0,
    });

    await expect(supervisor.start()).rejects.toThrow(/SIGSEGV/);
    expect(supervisor.getStatus()).toMatchObject({
      state: 'crashed',
      lastCrash: { failure: { exitCode: null, signal: 'SIGSEGV' } },
    });
  });

  it('cancels a pending restart on manual stop', async () => {
    const { supervisor, children } = await makeSupervisor([crash]);

    await supervisor.start();
    expect(supervisor.getStatus().state).toBe('restarting');
    await supervisor.stop({ graceMs: 50 });
    expect(supervisor.getStatus().state).toBe('stopped');

    // Outlive the 1ms backoff: no respawn may happen.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(children).toHaveLength(1);
    expect(supervisor.getStatus().state).toBe('stopped');
  });

  it('does not count a manual stop as a crash', async () => {
    const { supervisor, forensicsPath } = await makeSupervisor([becomeReady]);

    await supervisor.start();
    await supervisor.stop({ graceMs: 200 });
    expect(supervisor.getStatus().state).toBe('stopped');
    expect(await readCrashReports(forensicsPath)).toEqual([]);
  });

  it('treats a clean exit(0) before ready as stopped (fake-gateway path)', async () => {
    const { supervisor } = await makeSupervisor([(child) => child.exit(0)]);

    await expect(supervisor.start()).rejects.toThrow(/exited before ready/);
    expect(supervisor.getStatus().state).toBe('stopped');
  });

  it('resets the crash-loop ladder once ready is stable', async () => {
    const { supervisor } = await makeSupervisor([crash, becomeReady, crash, becomeReady], {
      stableMs: 150,
    });

    await supervisor.start();
    await vi.waitFor(() => expect(supervisor.getStatus().state).toBe('ready'));
    // The ladder stays visible while the stable window has not elapsed.
    expect(supervisor.getStatus().restartAttempt).toBe(1);

    // Stable window elapses → ladder resets (visible on the status).
    await vi.waitFor(() => expect(supervisor.getStatus().restartAttempt).toBe(0));

    // A fresh crash starts the ladder at attempt 1 again, not 2.
    (supervisor as unknown as { child: FakeGateway }).child.exit(9);
    await vi.waitFor(() => expect(supervisor.getStatus().state).toBe('restarting'));
    expect(supervisor.getStatus().restartAttempt).toBe(1);

    await vi.waitFor(() => expect(supervisor.getStatus().state).toBe('ready'));
    await supervisor.stop({ graceMs: 200 });
  });

  it('refuses to start while a restart is already pending', async () => {
    const { supervisor } = await makeSupervisor([crash, becomeReady]);

    await supervisor.start();
    expect(supervisor.getStatus().state).toBe('restarting');
    await expect(supervisor.start()).rejects.toThrow(/while restarting/);
    await vi.waitFor(() => expect(supervisor.getStatus().state).toBe('ready'));
    await supervisor.stop({ graceMs: 200 });
  });

  it('pushes the restarting and recovery states to status listeners', async () => {
    const { supervisor } = await makeSupervisor([crash, becomeReady]);
    const states: string[] = [];
    supervisor.onStatus((status) => states.push(status.state));

    await supervisor.start();
    await vi.waitFor(() => expect(supervisor.getStatus().state).toBe('ready'));
    expect(states).toContain('restarting');
    expect(states[states.length - 1]).toBe('ready');
    await supervisor.stop({ graceMs: 200 });
  });

  it('sanitizes spawn errors on the rejection and the JSON-RPC client close', async () => {
    const { supervisor } = await makeSupervisor([
      (child) => {
        // A spawn error carrying credentials in the message and in extra
        // enumerable properties — none of it may escape the supervisor.
        const error = Object.assign(new Error('spawn failed api_key=FAKEVALUE123'), {
          code: 'ENOENT',
          leak: 'sk-test-FAKE0000000000000000',
        });
        child.emit('error', error);
      },
    ]);

    const rejection = supervisor.start().then(
      () => null,
      (error: Error) => error
    );
    // Issue one JSON-RPC request while the spawn is still pending: the client
    // close is what rejects it, so this covers the close path directly.
    const client = (supervisor as unknown as { client: OriaCoreJsonRpcClient }).client;
    const pending = client.request('session.list', {}).then(
      () => null,
      (error: Error) => error
    );

    const rejected = await rejection;
    const closedWith = await pending;
    // One sanitized error object serves both sinks.
    expect(rejected).toBeInstanceOf(Error);
    expect(closedWith).toBe(rejected);
    expect(rejected?.message).toBe('spawn failed api_key=[REDACTED]');
    // Only safe structured properties survive onto the sanitized error.
    expect((rejected as NodeJS.ErrnoException | null)?.code).toBe('ENOENT');
    expect((rejected as unknown as Record<string, unknown>)?.leak).toBeUndefined();
    for (const secret of ['FAKEVALUE123', 'sk-test-FAKE0000000000000000']) {
      expect(JSON.stringify({ message: rejected?.message, stack: rejected?.stack })).not.toContain(
        secret
      );
    }
    // Future JSON-RPC requests only ever see the sanitized close reason.
    const laterError = await client.request('session.list', {}).then(
      () => null,
      (error: Error) => error
    );
    expect(laterError?.message).toBe(
      'Oria Core JSON-RPC client is closed: spawn failed api_key=[REDACTED]'
    );
  });
});

it('downloads a maximum-size hosted attachment without closing the RPC connection', async () => {
  const { supervisor, children, homeDirectory } = await makeSupervisor([becomeReady]);
  try {
    await supervisor.start();
    const pending = supervisor.request<{ data_base64: string }>('groups.attachment.download', {
      room_id: 'room-1',
      event_id: 'event-1',
      attachment_id: 'att_0123456789abcdef0123456789abcdef',
    });
    const child = children[0]!;
    const request = child.stdin.write.mock.calls
      .map(([line]) => JSON.parse(String(line)))
      .find((frame) => frame.method === 'groups.attachment.download');
    // The gateway allows 15,000,000 decoded bytes, which need 20,000,000 base64 characters.
    const data = 'A'.repeat(20_000_000);
    const frame =
      JSON.stringify({
        jsonrpc: '2.0',
        id: request.id,
        result: {
          attachment_id: 'att_0123456789abcdef0123456789abcdef',
          kind: 'file',
          name: 'large.bin',
          size: 15_000_000,
          mime: 'application/octet-stream',
          sha256: 'a'.repeat(64),
          state: 'committed',
          created_at: 1,
          idempotent: false,
          event_id: 'event-1',
          data_base64: data,
        },
      }) + '\n';
    child.stdout.emit('data', Buffer.from(frame.slice(0, 10_000_000)));
    child.stdout.emit('data', Buffer.from(frame.slice(10_000_000)));
    const result = await pending;
    expect(result.data_base64).toBe(data);
    const next = supervisor.request('groups.list', {});
    const nextRequest = JSON.parse(String(child.stdin.write.mock.lastCall![0]));
    child.stdout.emit(
      'data',
      Buffer.from(
        JSON.stringify({
          jsonrpc: '2.0',
          id: nextRequest.id,
          result: { rooms: [], next_offset: null },
        }) + '\n'
      )
    );
    await expect(next).resolves.toEqual({ rooms: [], next_offset: null });
  } finally {
    await supervisor.stop({ graceMs: 5 });
    await rm(homeDirectory, { recursive: true, force: true });
  }
});
