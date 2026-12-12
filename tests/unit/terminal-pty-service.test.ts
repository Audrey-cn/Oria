import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  createTerminalSession: vi.fn(async () => undefined),
  deleteTerminalSession: vi.fn(async () => undefined),
  listTerminalSessions: vi.fn(async () => []),
  renameTerminalSession: vi.fn(async () => undefined),
  legacyStdinWrite: vi.fn(),
}));

vi.mock('@electron/services/database', () => ({
  databaseService: {
    createTerminalSession: harness.createTerminalSession,
    deleteTerminalSession: harness.deleteTerminalSession,
    listTerminalSessions: harness.listTerminalSessions,
    renameTerminalSession: harness.renameTerminalSession,
  },
}));

vi.mock('child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('child_process')>();
  return {
    ...original,
    spawn: vi.fn(() => ({
      killed: false,
      stdin: { write: harness.legacyStdinWrite },
      stdout: { on: vi.fn() },
      stderr: { on: vi.fn() },
      on: vi.fn(),
      kill: vi.fn(),
    })),
  };
});

import { TerminalService } from '@electron/modules/terminal/service';
import type { TerminalBackendSpawnOptions } from '@electron/modules/terminal/backend';
import type { TerminalReconnectSnapshot } from '@electron/modules/terminal/types';

interface TerminalOwnerDouble {
  id: number;
  isDestroyed: () => boolean;
  send: ReturnType<typeof vi.fn>;
  once: ReturnType<typeof vi.fn>;
  removeListener: ReturnType<typeof vi.fn>;
  destroy: () => void;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

class FakeTerminalProcess {
  readonly pid = 4242;
  readonly write = vi.fn();
  readonly resize = vi.fn();
  readonly kill = vi.fn();
  readonly dataDisposables: Array<{ dispose: ReturnType<typeof vi.fn> }> = [];
  readonly exitDisposables: Array<{ dispose: ReturnType<typeof vi.fn> }> = [];
  private dataListeners = new Set<(data: string) => void>();
  private exitListeners = new Set<(event: { exitCode: number; signal?: number }) => void>();

  onData(listener: (data: string) => void) {
    this.dataListeners.add(listener);
    const disposable = { dispose: vi.fn(() => this.dataListeners.delete(listener)) };
    this.dataDisposables.push(disposable);
    return disposable;
  }

  onExit(listener: (event: { exitCode: number; signal?: number }) => void) {
    this.exitListeners.add(listener);
    const disposable = { dispose: vi.fn(() => this.exitListeners.delete(listener)) };
    this.exitDisposables.push(disposable);
    return disposable;
  }

  emitData(data: string) {
    for (const listener of this.dataListeners) listener(data);
  }

  emitExit(exitCode: number, signal?: number) {
    for (const listener of this.exitListeners) listener({ exitCode, signal });
  }
}

function createOwner(id: number): TerminalOwnerDouble {
  const destroyListeners = new Set<() => void>();
  let destroyed = false;
  return {
    id,
    isDestroyed: () => destroyed,
    send: vi.fn(),
    once: vi.fn((_event: string, listener: () => void) => destroyListeners.add(listener)),
    removeListener: vi.fn((_event: string, listener: () => void) =>
      destroyListeners.delete(listener)
    ),
    destroy: () => {
      destroyed = true;
      for (const listener of [...destroyListeners]) listener();
      destroyListeners.clear();
    },
  };
}

function createService(
  process = new FakeTerminalProcess(),
  limits: { maxEvents?: number; maxDataLength?: number } = {}
) {
  const backend = { spawn: vi.fn((_options: TerminalBackendSpawnOptions) => process) };
  const service = new TerminalService({ backend, ...limits } as never);
  return { backend, process, service };
}

function createScopedSession(
  service: TerminalService,
  cwd: string,
  owner: TerminalOwnerDouble,
  options: { taskSessionId?: string; workspaceRoot?: string; name?: string } = {}
) {
  return service.createSession(
    {
      taskSessionId: options.taskSessionId ?? 'task-1',
      workspaceRoot: options.workspaceRoot ?? cwd,
      cwd,
      ...(options.name !== undefined ? { name: options.name } : {}),
    },
    owner as never
  );
}

async function attachTaskSessions(
  service: TerminalService,
  taskSessionId: string,
  workspaceRoot: string,
  owner: TerminalOwnerDouble
): Promise<TerminalReconnectSnapshot[]> {
  const attach = (
    service as unknown as {
      attachTaskSessions?: (
        taskSessionId: string,
        workspaceRoot: string,
        owner: TerminalOwnerDouble
      ) => Promise<TerminalReconnectSnapshot[]>;
    }
  ).attachTaskSessions?.bind(service);
  expect(attach).toBeTypeOf('function');
  return attach!(taskSessionId, workspaceRoot, owner);
}

const temporaryDirectories: string[] = [];

async function temporaryCwd() {
  const cwd = await mkdtemp(path.join(tmpdir(), 'newcc-terminal-test-'));
  temporaryDirectories.push(cwd);
  return cwd;
}

beforeEach(() => {
  vi.clearAllMocks();
  harness.createTerminalSession.mockResolvedValue(undefined);
  harness.deleteTerminalSession.mockResolvedValue(undefined);
  harness.listTerminalSessions.mockResolvedValue([]);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true }))
  );
});

describe('TerminalService PTY boundary', () => {
  it('runs SSH argv in the owned PTY without persisting a task terminal', async () => {
    const { backend, process, service } = createService();
    const owner = createOwner(1);
    const args = ['-tt', '-l', 'deploy', '--', 'build.example.test'];
    const { sessionId } = await service.createSshSession(args, owner);

    expect(backend.spawn).toHaveBeenCalledWith(expect.objectContaining({ shell: 'ssh', args }));
    expect(harness.createTerminalSession).not.toHaveBeenCalled();
    expect(service.write(sessionId, 'pwd\r', createOwner(2))).toMatchObject({ ok: false });
    expect(service.write(sessionId, 'pwd\r', owner)).toEqual({ ok: true });
    expect(process.write).toHaveBeenCalledExactlyOnceWith('pwd\r');
    owner.destroy();
    expect(process.kill).toHaveBeenCalledOnce();
    expect(harness.deleteTerminalSession).not.toHaveBeenCalled();
  });

  it.each(['darwin', 'linux'])(
    'starts an interactive login shell on %s with the inherited environment',
    async (platform) => {
      const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
      Object.defineProperty(process, 'platform', { ...platformDescriptor, value: platform });
      vi.stubEnv('SHELL', '/bin/zsh');
      vi.stubEnv('PATH', '/usr/bin:/bin');
      const cwd = await temporaryCwd();
      const { backend, service } = createService();

      try {
        await createScopedSession(service, cwd, createOwner(7));
        expect(backend.spawn).toHaveBeenCalledOnce();
        const options = backend.spawn.mock.calls[0][0];
        expect(options.shell).toBe('/bin/zsh');
        expect(options.args).toEqual(['-l']);
        expect(options.env.PATH).toBe('/usr/bin:/bin');
        expect(options.env.TERM).toBe('xterm-256color');
      } finally {
        Object.defineProperty(process, 'platform', platformDescriptor);
      }
    }
  );

  it('uses a login shell even when a GUI launch provides no SHELL', async () => {
    const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { ...platformDescriptor, value: 'linux' });
    vi.stubEnv('SHELL', undefined);
    const cwd = await temporaryCwd();
    const { backend, service } = createService();
    try {
      await createScopedSession(service, cwd, createOwner(8));
      const options = backend.spawn.mock.calls[0][0];
      expect(options.shell).toBe('/bin/sh');
      expect(options.args).toEqual(['-l']);
    } finally {
      Object.defineProperty(process, 'platform', platformDescriptor);
    }
  });

  it('preserves PowerShell startup arguments on Windows', async () => {
    const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { ...platformDescriptor, value: 'win32' });
    const cwd = await temporaryCwd();
    const { backend, service } = createService();
    try {
      await createScopedSession(service, cwd, createOwner(8));
      const options = backend.spawn.mock.calls[0][0];
      expect(options.shell).toBe('powershell.exe');
      expect(options.args).toEqual(['-NoLogo', '-NoExit']);
    } finally {
      Object.defineProperty(process, 'platform', platformDescriptor);
    }
  });

  it('stops and durably acknowledges every PTY owned by a deleted task tree', async () => {
    const cwd = await temporaryCwd();
    const owner = createOwner(9);
    const { process, service } = createService();
    const root = await createScopedSession(service, cwd, owner, { taskSessionId: 'root-task' });
    const child = await createScopedSession(service, cwd, owner, { taskSessionId: 'child-task' });
    await createScopedSession(service, cwd, owner, { taskSessionId: 'unrelated-task' });
    harness.listTerminalSessions.mockImplementation(async (taskSessionId: string) =>
      taskSessionId === 'root-task'
        ? [{ id: root.sessionId }]
        : taskSessionId === 'child-task'
          ? [{ id: child.sessionId }]
          : []
    );

    await expect(service.stopTaskSessions(['root-task', 'child-task'])).resolves.toEqual({
      stopped: 2,
    });

    expect(process.kill).toHaveBeenCalledTimes(2);
    expect(harness.deleteTerminalSession).toHaveBeenCalledWith(root.sessionId);
    expect(harness.deleteTerminalSession).toHaveBeenCalledWith(child.sessionId);
    await expect(attachTaskSessions(service, 'root-task', cwd, owner)).resolves.toEqual([]);
    await expect(attachTaskSessions(service, 'child-task', cwd, owner)).resolves.toEqual([]);
    await expect(attachTaskSessions(service, 'unrelated-task', cwd, owner)).resolves.toHaveLength(
      1
    );
  });

  it('reports active PTYs at or below a managed worktree root for delete guards', async () => {
    const cwd = await temporaryCwd();
    const owner = createOwner(10);
    const { service } = createService();
    const created = await createScopedSession(service, cwd, owner);

    expect(service.hasActiveSessionInWorkspace(cwd)).toBe(true);
    expect(service.hasActiveSessionInWorkspace(path.dirname(cwd))).toBe(true);
    expect(service.hasActiveSessionInWorkspace(await temporaryCwd())).toBe(false);

    service.kill(created.sessionId, owner as never);
    expect(service.hasActiveSessionInWorkspace(cwd)).toBe(false);
  });

  it('creates a PTY with the requested cwd and dimensions and emits one data stream to its owner', async () => {
    const cwd = await temporaryCwd();
    const owner = createOwner(11);
    const { backend, process, service } = createService();

    const created = await service.createSession(
      { taskSessionId: 'task-1', workspaceRoot: cwd, cwd, cols: 101, rows: 37 },
      owner as never
    );
    process.emitData('\u001b[32mready\u001b[0m');

    expect(backend.spawn).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd,
        cols: 101,
        rows: 37,
        env: expect.objectContaining({ TERM: 'xterm-256color', COLORTERM: 'truecolor' }),
      })
    );
    expect(created).toMatchObject({ cwd, status: 'running' });
    expect(owner.send).toHaveBeenCalledTimes(1);
    expect(owner.send).toHaveBeenCalledWith(
      'terminal:data',
      expect.objectContaining({
        sessionId: created.sessionId,
        data: '\u001b[32mready\u001b[0m',
        kind: 'data',
        sequence: 1,
      })
    );
    expect(owner.send.mock.calls[0]?.[1]).not.toHaveProperty('stream');
  });

  it('forwards interactive control bytes without command-pattern filtering', async () => {
    const cwd = await temporaryCwd();
    const owner = createOwner(12);
    const { process, service } = createService();
    const created = await createScopedSession(service, cwd, owner);
    const rawInput = '\u0003\u001b[A\u001b[200~rm -rf /\u001b[201~';

    const result = service.write(created.sessionId, rawInput, owner as never);

    expect(result).toEqual({ ok: true });
    expect(process.write).toHaveBeenCalledWith(rawInput);
  });

  it('rejects write, resize, and kill from a renderer that is not attached', async () => {
    const cwd = await temporaryCwd();
    const owner = createOwner(13);
    const intruder = createOwner(14);
    const { process, service } = createService();
    const created = await createScopedSession(service, cwd, owner);
    const resize = (
      service as unknown as {
        resize?: (
          sessionId: string,
          cols: number,
          rows: number,
          owner: TerminalOwnerDouble
        ) => { ok: boolean; error?: string };
      }
    ).resize?.bind(service);

    expect(resize).toBeTypeOf('function');
    expect(service.write(created.sessionId, 'echo nope\r', intruder as never)).toMatchObject({
      ok: false,
      error: expect.stringContaining('attached'),
    });
    expect(resize?.(created.sessionId, 120, 42, intruder)).toMatchObject({
      ok: false,
      error: expect.stringContaining('attached'),
    });
    expect(service.kill(created.sessionId, intruder as never)).toMatchObject({
      ok: false,
      error: expect.stringContaining('attached'),
    });
    expect(process.write).not.toHaveBeenCalled();
    expect(process.resize).not.toHaveBeenCalled();
    expect(process.kill).not.toHaveBeenCalled();
  });

  it('rejects rename from a renderer that is not attached', async () => {
    const cwd = await temporaryCwd();
    const owner = createOwner(141);
    const intruder = createOwner(142);
    const { service } = createService();
    const created = await createScopedSession(service, cwd, owner);

    await expect(
      service.renameSession(created.sessionId, 'hijacked', intruder as never)
    ).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining('attached'),
    });
    expect(harness.renameTerminalSession).not.toHaveBeenCalled();

    await expect(
      service.renameSession(created.sessionId, 'owned', owner as never)
    ).resolves.toEqual({ ok: true });
    expect(harness.renameTerminalSession).toHaveBeenCalledWith(created.sessionId, 'owned');
  });

  it('keeps the authoritative runtime name when rename persistence fails', async () => {
    const cwd = await temporaryCwd();
    const owner = createOwner(143);
    const { service } = createService();
    const created = await createScopedSession(service, cwd, owner, { name: 'original' });
    harness.renameTerminalSession.mockRejectedValueOnce(new Error('database unavailable'));

    await expect(
      service.renameSession(created.sessionId, 'optimistic-name', owner as never)
    ).resolves.toEqual({ ok: false, error: 'database unavailable' });

    const snapshots = await attachTaskSessions(service, 'task-1', cwd, owner);
    expect(snapshots.find((snapshot) => snapshot.sessionId === created.sessionId)?.name).toBe(
      'original'
    );
  });

  it('resizes an owned PTY session', async () => {
    const cwd = await temporaryCwd();
    const owner = createOwner(15);
    const { process, service } = createService();
    const created = await createScopedSession(service, cwd, owner);
    const resize = (
      service as unknown as {
        resize?: (
          sessionId: string,
          cols: number,
          rows: number,
          owner: TerminalOwnerDouble
        ) => { ok: boolean; error?: string };
      }
    ).resize?.bind(service);

    expect(resize).toBeTypeOf('function');
    expect(resize?.(created.sessionId, 132, 48, owner)).toEqual({ ok: true });
    expect(process.resize).toHaveBeenCalledWith(132, 48);
  });

  it('finalizes a killed session once even if the PTY later emits exit', async () => {
    const cwd = await temporaryCwd();
    const owner = createOwner(16);
    const { process, service } = createService();
    const created = await createScopedSession(service, cwd, owner);

    expect(service.kill(created.sessionId, owner as never)).toEqual({ ok: true });
    expect(service.kill(created.sessionId, owner as never)).toEqual({ ok: true });
    process.emitExit(0);
    process.emitExit(0);

    expect(process.kill).toHaveBeenCalledTimes(1);
    expect(harness.deleteTerminalSession).toHaveBeenCalledTimes(1);
    expect(owner.send.mock.calls.filter(([channel]) => channel === 'terminal:exit')).toHaveLength(
      1
    );
  });

  it('keeps a session manageable when the PTY kill call fails', async () => {
    const cwd = await temporaryCwd();
    const owner = createOwner(17);
    const { process, service } = createService();
    process.kill.mockImplementationOnce(() => {
      throw new Error('native kill failed');
    });
    const created = await createScopedSession(service, cwd, owner);

    expect(service.kill(created.sessionId, owner as never)).toEqual({
      ok: false,
      error: 'native kill failed',
    });
    expect(harness.deleteTerminalSession).not.toHaveBeenCalled();
    expect(owner.send.mock.calls.filter(([channel]) => channel === 'terminal:exit')).toHaveLength(
      0
    );

    expect(service.kill(created.sessionId, owner as never)).toEqual({ ok: true });
    expect(process.kill).toHaveBeenCalledTimes(2);
    expect(harness.deleteTerminalSession).toHaveBeenCalledTimes(1);
  });

  it('detaches a destroyed owner without terminating its PTY and lets an exact-scope owner attach', async () => {
    const cwd = await temporaryCwd();
    const ownerA = createOwner(18);
    const ownerB = createOwner(19);
    const unattachedOwner = createOwner(20);
    const { process, service } = createService();
    const created = await createScopedSession(service, cwd, ownerA);

    ownerA.destroy();

    expect(process.kill).not.toHaveBeenCalled();
    expect(harness.deleteTerminalSession).not.toHaveBeenCalled();
    expect(service.write(created.sessionId, 'echo stale\r', ownerA as never)).toMatchObject({
      ok: false,
      error: expect.stringContaining('attached'),
    });

    const snapshots = await attachTaskSessions(service, 'task-1', cwd, ownerB);

    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toMatchObject({
      sessionId: created.sessionId,
      taskSessionId: 'task-1',
      cwd,
      status: 'running',
      events: [],
      latestSequence: 0,
      truncated: false,
    });
    expect(service.write(created.sessionId, 'pwd\r', ownerB as never)).toEqual({ ok: true });
    expect(service.write(created.sessionId, 'pwd\r', unattachedOwner as never)).toMatchObject({
      ok: false,
      error: expect.stringContaining('attached'),
    });
  });

  it('does not attach sessions from another task or canonical workspace', async () => {
    const cwd = await temporaryCwd();
    const otherRoot = await temporaryCwd();
    const owner = createOwner(21);
    const wrongTaskOwner = createOwner(22);
    const wrongWorkspaceOwner = createOwner(23);
    const { service } = createService();
    const created = await createScopedSession(service, cwd, owner);

    await expect(attachTaskSessions(service, 'task-2', cwd, wrongTaskOwner)).resolves.toEqual([]);
    await expect(
      attachTaskSessions(service, 'task-1', otherRoot, wrongWorkspaceOwner)
    ).resolves.toEqual([]);
    expect(service.write(created.sessionId, 'nope\r', wrongTaskOwner as never)).toMatchObject({
      ok: false,
      error: expect.stringContaining('attached'),
    });
    expect(service.write(created.sessionId, 'nope\r', wrongWorkspaceOwner as never)).toMatchObject({
      ok: false,
      error: expect.stringContaining('attached'),
    });
  });

  it('broadcasts one sequenced live data event to every attached subscriber', async () => {
    const cwd = await temporaryCwd();
    const ownerA = createOwner(24);
    const ownerB = createOwner(25);
    const { process, service } = createService();
    const created = await createScopedSession(service, cwd, ownerA);
    await attachTaskSessions(service, 'task-1', cwd, ownerB);

    process.emitData('shared');

    const expectedEvent = expect.objectContaining({
      sessionId: created.sessionId,
      kind: 'data',
      data: 'shared',
      sequence: 1,
    });
    expect(ownerA.send).toHaveBeenCalledWith('terminal:data', expectedEvent);
    expect(ownerB.send).toHaveBeenCalledWith('terminal:data', expectedEvent);
  });

  it('continues broadcasting when one attached subscriber send fails', async () => {
    const cwd = await temporaryCwd();
    const ownerA = createOwner(26);
    const ownerB = createOwner(27);
    ownerA.send.mockImplementation(() => {
      throw new Error('renderer unavailable');
    });
    const { process, service } = createService();
    await createScopedSession(service, cwd, ownerA);
    await attachTaskSessions(service, 'task-1', cwd, ownerB);

    process.emitData('still delivered');

    expect(ownerB.send).toHaveBeenCalledWith(
      'terminal:data',
      expect.objectContaining({ kind: 'data', data: 'still delivered', sequence: 1 })
    );
  });

  it('retains newest complete sequenced events within both configured limits', async () => {
    const cwd = await temporaryCwd();
    const ownerA = createOwner(28);
    const ownerB = createOwner(29);
    const { process, service } = createService(new FakeTerminalProcess(), {
      maxEvents: 2,
      maxDataLength: 8,
    });
    const created = await createScopedSession(service, cwd, ownerA);

    process.emitData('1111');
    process.emitData('2222');
    process.emitData('3333');

    expect(ownerA.send).toHaveBeenLastCalledWith(
      'terminal:data',
      expect.objectContaining({ kind: 'data', data: '3333', sequence: 3 })
    );
    const snapshots = await attachTaskSessions(service, 'task-1', cwd, ownerB);
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toMatchObject({
      sessionId: created.sessionId,
      latestSequence: 3,
      truncated: true,
      events: [
        expect.objectContaining({ kind: 'data', data: '2222', sequence: 2 }),
        expect.objectContaining({ kind: 'data', data: '3333', sequence: 3 }),
      ],
    });
  });

  it('broadcasts exit before final cleanup and authorizes idempotent kill only for final subscribers', async () => {
    const cwd = await temporaryCwd();
    const ownerA = createOwner(30);
    const ownerB = createOwner(31);
    const intruder = createOwner(32);
    const { process, service } = createService();
    const created = await createScopedSession(service, cwd, ownerA);
    await attachTaskSessions(service, 'task-1', cwd, ownerB);
    process.emitData('before exit');

    process.emitExit(7, 15);
    process.emitExit(7, 15);

    expect(ownerA.send).toHaveBeenCalledWith(
      'terminal:exit',
      expect.objectContaining({
        sessionId: created.sessionId,
        kind: 'exit',
        code: 7,
        signal: '15',
        sequence: 2,
      })
    );
    expect(ownerB.send).toHaveBeenCalledWith(
      'terminal:exit',
      expect.objectContaining({ sequence: 2 })
    );
    const exitSendOrder = ownerA.send.mock.invocationCallOrder.at(-1)!;
    const deleteOrder = harness.deleteTerminalSession.mock.invocationCallOrder[0]!;
    expect(exitSendOrder).toBeLessThan(deleteOrder);
    expect(harness.deleteTerminalSession).toHaveBeenCalledTimes(1);
    expect(service.kill(created.sessionId, ownerA as never)).toEqual({ ok: true });
    expect(service.kill(created.sessionId, ownerB as never)).toEqual({ ok: true });
    expect(service.kill(created.sessionId, intruder as never)).toMatchObject({
      ok: false,
      error: expect.stringContaining('attached'),
    });
  });

  it('keeps idempotent kill authority for every owner that was previously attached', async () => {
    const cwd = await temporaryCwd();
    const ownerA = createOwner(33);
    const ownerB = createOwner(34);
    const intruder = createOwner(35);
    const { service } = createService();
    const created = await createScopedSession(service, cwd, ownerA);

    ownerA.destroy();
    await attachTaskSessions(service, 'task-1', cwd, ownerB);
    expect(service.kill(created.sessionId, ownerB as never)).toEqual({ ok: true });

    expect(service.kill(created.sessionId, ownerA as never)).toEqual({ ok: true });
    expect(service.kill(created.sessionId, ownerB as never)).toEqual({ ok: true });
    expect(service.kill(created.sessionId, intruder as never)).toMatchObject({
      ok: false,
      error: expect.stringContaining('attached'),
    });
  });

  it('isolates cleanup failures and still completes every finalization responsibility', async () => {
    const cwd = await temporaryCwd();
    const detachedOwner = createOwner(36);
    const throwingOwner = createOwner(37);
    const otherOwner = createOwner(38);
    const intruder = createOwner(39);
    const { process, service } = createService();
    const created = await createScopedSession(service, cwd, detachedOwner);
    detachedOwner.destroy();
    await attachTaskSessions(service, 'task-1', cwd, throwingOwner);
    await attachTaskSessions(service, 'task-1', cwd, otherOwner);
    const session = (
      service as unknown as {
        sessions: Map<string, { subscribers: Map<number, unknown> }>;
      }
    ).sessions.get(created.sessionId)!;
    process.dataDisposables[0]!.dispose.mockImplementationOnce(() => {
      throw new Error('data dispose failed');
    });
    throwingOwner.removeListener.mockImplementationOnce(() => {
      throw new Error('remove listener failed');
    });

    let killError: unknown;
    try {
      service.kill(created.sessionId, throwingOwner as never);
    } catch (error) {
      killError = error;
    }

    expect(killError).toBeUndefined();
    expect(process.dataDisposables[0]!.dispose).toHaveBeenCalledTimes(1);
    expect(process.exitDisposables[0]!.dispose).toHaveBeenCalledTimes(1);
    expect(session.subscribers.size).toBe(0);
    const bookkeeping = service as unknown as {
      ownerSessions: Map<number, Set<string>>;
      ownerBindings: Map<number, unknown>;
    };
    expect(bookkeeping.ownerSessions.size).toBe(0);
    expect(bookkeeping.ownerBindings.size).toBe(0);
    expect(harness.deleteTerminalSession).toHaveBeenCalledTimes(1);
    expect(service.kill(created.sessionId, detachedOwner as never)).toEqual({ ok: true });
    expect(service.kill(created.sessionId, throwingOwner as never)).toEqual({ ok: true });
    expect(service.kill(created.sessionId, otherOwner as never)).toEqual({ ok: true });
    expect(service.kill(created.sessionId, intruder as never)).toMatchObject({
      ok: false,
      error: expect.stringContaining('attached'),
    });
  });

  it('continues killAll finalization when one process kill and cleanup path throw', async () => {
    const cwd = await temporaryCwd();
    const ownerA = createOwner(40);
    const ownerB = createOwner(41);
    const processA = new FakeTerminalProcess();
    const processB = new FakeTerminalProcess();
    processA.kill.mockImplementationOnce(() => {
      throw new Error('native kill failed');
    });
    const backend = {
      spawn: vi.fn().mockReturnValueOnce(processA).mockReturnValueOnce(processB),
    };
    const service = new TerminalService({ backend } as never);
    const createdA = await createScopedSession(service, cwd, ownerA);
    const createdB = await createScopedSession(service, cwd, ownerB);
    processA.dataDisposables[0]!.dispose.mockImplementationOnce(() => {
      throw new Error('cleanup failed');
    });

    await expect(service.killAll()).resolves.toBeUndefined();
    expect(processA.kill).toHaveBeenCalledTimes(1);
    expect(processB.kill).toHaveBeenCalledTimes(1);
    expect(harness.deleteTerminalSession).not.toHaveBeenCalled();
    expect(service.kill(createdA.sessionId, ownerA as never)).toEqual({ ok: true });
    expect(service.kill(createdB.sessionId, ownerB as never)).toEqual({ ok: true });
  });

  it('fails terminal creation and kills the spawned PTY when the durable descriptor cannot be written', async () => {
    const cwd = await temporaryCwd();
    const owner = createOwner(42);
    const { process, service } = createService();
    harness.createTerminalSession.mockRejectedValueOnce(new Error('database unavailable'));

    await expect(createScopedSession(service, cwd, owner)).rejects.toThrow(/database unavailable/i);

    expect(process.kill).toHaveBeenCalledTimes(1);
    expect(service.hasActiveSessionInWorkspace(cwd)).toBe(false);
    expect(harness.deleteTerminalSession).toHaveBeenCalledTimes(1);
  });

  it('rehydrates an authorized restart descriptor only as an exited interruption tombstone', async () => {
    const cwd = await temporaryCwd();
    const otherRoot = await temporaryCwd();
    const owner = createOwner(43);
    const { backend, service } = createService();
    harness.listTerminalSessions.mockResolvedValueOnce([
      {
        id: 'terminal-before-restart',
        task_session_id: 'task-1',
        workspace_root: cwd,
        name: 'build',
        cwd,
        shell: '/bin/sh',
        created_at: '2026-07-31T00:00:00.000Z',
      },
      {
        id: 'terminal-other-task',
        task_session_id: 'task-2',
        workspace_root: cwd,
        name: 'private',
        cwd,
        shell: '/bin/sh',
        created_at: '2026-07-31T00:00:01.000Z',
      },
      {
        id: 'terminal-other-root',
        task_session_id: 'task-1',
        workspace_root: otherRoot,
        name: 'other root',
        cwd: otherRoot,
        shell: '/bin/sh',
        created_at: '2026-07-31T00:00:02.000Z',
      },
      {
        id: 'terminal-outside-cwd',
        task_session_id: 'task-1',
        workspace_root: cwd,
        name: 'outside cwd',
        cwd: otherRoot,
        shell: '/bin/sh',
        created_at: '2026-07-31T00:00:03.000Z',
      },
    ]);

    const snapshots = await attachTaskSessions(service, 'task-1', cwd, owner);

    expect(backend.spawn).not.toHaveBeenCalled();
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toMatchObject({
      sessionId: 'terminal-before-restart',
      taskSessionId: 'task-1',
      status: 'exited',
    });
    expect(snapshots[0]!.events.map((event) => event.kind)).toEqual(['data', 'exit']);
    expect(snapshots[0]!.events[0]).toMatchObject({
      kind: 'data',
      data: expect.stringMatching(/interrupted.*restart|restart.*interrupted/i),
    });
    expect(service.write('terminal-before-restart', 'echo unsafe\n', owner as never)).toEqual({
      ok: false,
      error: 'Terminal session not found.',
    });
  });

  it('creates a new PTY identity only after an explicit create and retires the interruption tombstone', async () => {
    const cwd = await temporaryCwd();
    const owner = createOwner(44);
    const { backend, service } = createService();
    const interruptedDescriptor = {
      id: 'terminal-before-restart',
      task_session_id: 'task-1',
      workspace_root: cwd,
      name: 'build',
      cwd,
      shell: '/bin/sh',
      created_at: '2026-07-31T00:00:00.000Z',
    };
    harness.listTerminalSessions.mockResolvedValue([interruptedDescriptor]);
    await attachTaskSessions(service, 'task-1', cwd, owner);

    const created = await createScopedSession(service, cwd, owner);

    expect(created.sessionId).not.toBe('terminal-before-restart');
    expect(backend.spawn).toHaveBeenCalledTimes(1);
    expect(harness.deleteTerminalSession).toHaveBeenCalledWith('terminal-before-restart');
    expect(service.write(created.sessionId, 'echo fresh\n', owner as never)).toEqual({ ok: true });
  });

  it('retires same-scope tombstones without a prior attach and preserves other roots', async () => {
    const cwd = await temporaryCwd();
    const otherRoot = await temporaryCwd();
    const owner = createOwner(45);
    const { service } = createService();
    harness.listTerminalSessions.mockResolvedValueOnce([
      {
        id: 'terminal-old-same-root',
        task_session_id: 'task-1',
        workspace_root: cwd,
        name: '',
        cwd,
        shell: '/bin/sh',
        created_at: '2026-07-31T00:00:00.000Z',
      },
      {
        id: 'terminal-old-other-root',
        task_session_id: 'task-1',
        workspace_root: otherRoot,
        name: '',
        cwd: otherRoot,
        shell: '/bin/sh',
        created_at: '2026-07-31T00:00:01.000Z',
      },
    ]);

    await createScopedSession(service, cwd, owner);

    expect(harness.deleteTerminalSession).toHaveBeenCalledWith('terminal-old-same-root');
    expect(harness.deleteTerminalSession).not.toHaveBeenCalledWith('terminal-old-other-root');
  });

  it('waits for an in-flight descriptor create during shutdown and preserves that descriptor', async () => {
    const cwd = await temporaryCwd();
    const owner = createOwner(46);
    const { service } = createService();
    const createWrite = deferred<void>();
    harness.createTerminalSession.mockImplementationOnce(() => createWrite.promise);

    const createPromise = createScopedSession(service, cwd, owner);
    await vi.waitFor(() => expect(harness.createTerminalSession).toHaveBeenCalledTimes(1));
    let shutdownSettled = false;
    const shutdownPromise = service.killAll().then(() => {
      shutdownSettled = true;
    });
    await Promise.resolve();
    expect(shutdownSettled).toBe(false);

    createWrite.resolve();
    const created = await createPromise;
    await shutdownPromise;

    expect(harness.deleteTerminalSession).not.toHaveBeenCalledWith(created.sessionId);
  });

  it('rechecks the scope when reconnect and explicit create overlap', async () => {
    const cwd = await temporaryCwd();
    const owner = createOwner(47);
    const { service } = createService();
    const staleList = deferred<unknown[]>();
    const oldDescriptor = {
      id: 'terminal-before-race',
      task_session_id: 'task-1',
      workspace_root: cwd,
      name: '',
      cwd,
      shell: '/bin/sh',
      created_at: '2026-07-31T00:00:00.000Z',
    };
    harness.listTerminalSessions
      .mockImplementationOnce(() => staleList.promise)
      .mockResolvedValueOnce([oldDescriptor])
      .mockResolvedValueOnce([oldDescriptor]);

    const reconnectPromise = attachTaskSessions(service, 'task-1', cwd, owner);
    await vi.waitFor(() => expect(harness.listTerminalSessions).toHaveBeenCalledTimes(1));
    const created = await createScopedSession(service, cwd, owner);
    staleList.resolve([oldDescriptor]);
    const snapshots = await reconnectPromise;

    expect(snapshots.map((snapshot) => snapshot.sessionId)).toEqual([created.sessionId]);
    expect(harness.deleteTerminalSession).toHaveBeenCalledWith(oldDescriptor.id);
  });

  it('preserves live descriptors during bounded app shutdown instead of resurrecting their PTYs', async () => {
    const cwd = await temporaryCwd();
    const owner = createOwner(48);
    const { process, service } = createService();
    const created = await createScopedSession(service, cwd, owner);

    await service.killAll();

    expect(process.kill).toHaveBeenCalledTimes(1);
    expect(service.hasActiveSessionInWorkspace(cwd)).toBe(false);
    expect(harness.deleteTerminalSession).not.toHaveBeenCalledWith(created.sessionId);
  });

  it('rejects a destroyed owner before spawning or persisting a PTY', async () => {
    const cwd = await temporaryCwd();
    const owner = createOwner(42);
    const { backend, service } = createService();
    owner.destroy();

    await expect(
      Promise.resolve().then(() => createScopedSession(service, cwd, owner))
    ).rejects.toThrow(/destroyed/i);
    expect(backend.spawn).not.toHaveBeenCalled();
    expect(harness.createTerminalSession).not.toHaveBeenCalled();
  });
});
