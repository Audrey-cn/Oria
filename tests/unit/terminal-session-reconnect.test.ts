import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, create, type RenderedTree } from '../helpers/render-tree';
import {
  buildTerminalScopeCreate,
  buildTerminalScopeReconnect,
  commitTerminalCoordinatorState,
  finalizePendingTerminalCreate,
  reconcileTerminalReconnectFailureState,
  reconcileCreatedTerminalState,
  reconcileTerminalReconnectState,
  replayTerminalSequencedEvents,
  selectTerminalSessionsForTask,
  settleTerminalFlightBacklog,
  TerminalEventBacklog,
  useTerminalSessions,
  type PendingTerminalEvent,
  type TerminalCoordinatorState,
  type TerminalWorkspaceSessionState,
} from '../../src/modules/chat-shell/hooks/useTerminalSessions';

function state(
  sessions: TerminalWorkspaceSessionState[] = [],
  taskSessionId = 'task-a'
): TerminalCoordinatorState {
  return {
    taskSessionId,
    sessions,
    activeSessionId: sessions[0]?.id ?? '',
    acceptedPtyIds: new Set(sessions.flatMap((item) => item.electronSessionId ?? [])),
    latestSequence: new Map(),
    completionCarry: new Map(),
  };
}

function session(overrides: Partial<TerminalWorkspaceSessionState> = {}) {
  return {
    id: 'local-a',
    taskSessionId: 'task-a',
    name: '',
    cwd: '/repo',
    electronSessionId: null,
    lines: [],
    status: 'idle' as const,
    renderRevision: 0,
    resetRevision: 0,
    ...overrides,
  } satisfies TerminalWorkspaceSessionState;
}

function event(sessionId: string, sequence: number, text = `${sequence}\n`): PendingTerminalEvent {
  return {
    kind: 'data',
    event: {
      kind: 'data',
      sessionId,
      sequence,
      data: text,
      timestamp: `2026-07-30T00:00:${String(sequence % 60).padStart(2, '0')}Z`,
    },
  };
}

function exitEvent(sessionId: string, sequence: number, code = 0): PendingTerminalEvent {
  return {
    kind: 'exit',
    event: {
      kind: 'exit',
      sessionId,
      sequence,
      code,
      signal: null,
      timestamp: '2026-07-30T00:01:00Z',
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

function snapshot(
  overrides: Partial<{
    sessionId: string;
    taskSessionId: string;
    name: string;
    cwd: string;
    shell: string;
    status: 'starting' | 'running' | 'exited' | 'error';
    events: PendingTerminalEvent[];
    latestSequence: number;
    truncated: boolean;
  }> = {}
) {
  return {
    sessionId: 'pty-a',
    taskSessionId: 'task-a',
    name: 'Recovered',
    cwd: '/repo',
    shell: '/bin/zsh',
    status: 'running' as const,
    events: [],
    latestSequence: 0,
    truncated: false,
    ...overrides,
  };
}

describe('terminal reconnect coordinator', () => {
  it('retains a failed process status when recovering terminal output for Session Radar', () => {
    const result = reconcileTerminalReconnectState({
      state: state(),
      capturedGeneration: 1,
      capturedTaskSessionId: 'task-a',
      currentGeneration: 1,
      currentTaskSessionId: 'task-a',
      snapshots: [
        snapshot({ events: [exitEvent('pty-a', 1, 2)], latestSequence: 1, status: 'exited' }),
      ],
      liveEvents: [],
    });
    expect(result.sessions[0].status).toBe('error');
    expect(result.sessions[0].lines.at(-1)?.text).toContain('code 2');
  });
  it('builds project requests separately from existing session requests', () => {
    const project = { id: 'project-1', path: '/repo', profile: 'work', isAuto: false };

    expect(buildTerminalScopeCreate({ kind: 'project', project })).toEqual({
      method: 'createProject',
      request: { project },
    });
    expect(buildTerminalScopeReconnect({ kind: 'project', project }, '/repo')).toEqual({
      method: 'reconnectProject',
      request: { project },
    });
    expect(buildTerminalScopeCreate({ kind: 'session', sessionId: 'task-a' })).toEqual({
      method: 'create',
      request: { sessionId: 'task-a' },
    });
    expect(buildTerminalScopeCreate({ kind: 'session', sessionId: 'task-a' }, '/repo/src')).toEqual(
      { method: 'create', request: { sessionId: 'task-a', directory: '/repo/src' } }
    );
    expect(buildTerminalScopeCreate({ kind: 'project', project }, '/repo/src')).toEqual({
      method: 'createProject',
      request: { project, directory: '/repo/src' },
    });
    expect(buildTerminalScopeReconnect({ kind: 'session', sessionId: 'task-a' }, '/repo')).toEqual({
      method: 'reconnect',
      request: { taskSessionId: 'task-a' },
    });
  });

  it('isolates accepted PTYs and reconnect backlogs when switching terminal scopes', async () => {
    const dataListeners = new Set<(event: ReturnType<typeof event>['event']) => void>();
    const exitListeners = new Set<(event: ReturnType<typeof exitEvent>['event']) => void>();
    const projectReconnect = deferred<{ sessions: ReturnType<typeof snapshot>[] }>();
    const terminal = {
      create: vi.fn(),
      createProject: vi.fn(),
      reconnect: vi.fn(async () => ({ sessions: [snapshot({ sessionId: 'pty-session' })] })),
      reconnectProject: vi.fn(() => projectReconnect.promise),
      write: vi.fn(async () => ({ ok: true })),
      resize: vi.fn(async () => ({ ok: true })),
      kill: vi.fn(async () => ({ ok: true })),
      rename: vi.fn(async () => ({ ok: true })),
      onData: vi.fn((listener) => {
        dataListeners.add(listener);
        return () => dataListeners.delete(listener);
      }),
      onExit: vi.fn((listener) => {
        exitListeners.add(listener);
        return () => exitListeners.delete(listener);
      }),
    };
    const originalWindow = globalThis.window;
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { electronAPI: { terminal } },
    });
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    let latest: ReturnType<typeof useTerminalSessions> | undefined;
    const project = { id: 'project-1', path: '/repo', profile: null, isAuto: false };
    function Harness(props: { project?: typeof project }) {
      latest = useTerminalSessions('/repo', {
        scope: props.project
          ? { kind: 'project', project: props.project }
          : { kind: 'session', sessionId: 'task-a' },
      });
      return null;
    }
    let renderer: RenderedTree | undefined;

    try {
      await act(async () => {
        renderer = create(createElement(Harness, {}));
      });
      expect(latest?.sessions.some((item) => item.electronSessionId === 'pty-session')).toBe(true);

      await act(async () => {
        renderer?.update(createElement(Harness, { project }));
      });
      await act(async () => {
        for (const listener of dataListeners) listener(event('pty-session', 1, 'secret\n').event);
        projectReconnect.resolve({
          sessions: [
            snapshot({
              sessionId: 'pty-project',
              taskSessionId: 'oria-core-project:launch:project-1',
            }),
          ],
        });
        await projectReconnect.promise;
      });

      expect(terminal.reconnect).toHaveBeenCalledWith({ taskSessionId: 'task-a' });
      expect(terminal.reconnectProject).toHaveBeenCalledWith({ project });
      expect(latest?.sessions.map((item) => item.electronSessionId).filter(Boolean)).toEqual([
        'pty-project',
      ]);
      expect(latest?.sessions.flatMap((item) => item.lines.map((line) => line.text))).not.toContain(
        'secret\n'
      );
    } finally {
      await act(async () => renderer?.unmount());
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: originalWindow,
      });
    }
  });

  it('rejects stale reconnect and create results without mutating any coordinator state', () => {
    const original = state([session()]);
    const staleReconnect = reconcileTerminalReconnectState({
      state: original,
      capturedGeneration: 1,
      capturedTaskSessionId: 'task-a',
      currentGeneration: 2,
      currentTaskSessionId: 'task-a',
      snapshots: [snapshot()],
      liveEvents: [],
    });
    const staleCreate = reconcileCreatedTerminalState({
      state: original,
      localSessionId: 'local-a',
      created: { sessionId: 'pty-a', cwd: '/repo', status: 'running' },
      capturedGeneration: 1,
      capturedTaskSessionId: 'task-a',
      currentGeneration: 1,
      currentTaskSessionId: 'task-b',
      pendingEvents: [],
    });

    expect(staleReconnect).toBe(original);
    expect(staleCreate).toBe(original);
    expect(original.sessions).toEqual([session()]);
    expect(original.acceptedPtyIds).toEqual(new Set());
    expect(original.latestSequence).toEqual(new Map());
  });

  it('hydrates exact metadata and uses the external PTY as the stable upserted local id', () => {
    const result = reconcileTerminalReconnectState({
      state: state([session({ electronSessionId: 'pty-a' })]),
      capturedGeneration: 3,
      capturedTaskSessionId: 'task-a',
      currentGeneration: 3,
      currentTaskSessionId: 'task-a',
      snapshots: [snapshot({ name: 'Server name', cwd: '/canonical', status: 'starting' })],
      liveEvents: [],
    });

    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0]).toMatchObject({
      id: 'pty-a',
      electronSessionId: 'pty-a',
      taskSessionId: 'task-a',
      name: 'Server name',
      cwd: '/canonical',
      status: 'starting',
    });
    expect(result.activeSessionId).toBe('pty-a');
    expect(result.acceptedPtyIds).toEqual(new Set(['pty-a']));
  });

  it('activates a recovered live PTY instead of the initial empty placeholder', () => {
    const result = reconcileTerminalReconnectState({
      state: state([session({ id: 'initial-placeholder' })]),
      capturedGeneration: 1,
      capturedTaskSessionId: 'task-a',
      currentGeneration: 1,
      currentTaskSessionId: 'task-a',
      snapshots: [snapshot({ sessionId: 'pty-recovered' })],
      liveEvents: [],
    });

    expect(result.sessions.map((item) => item.id)).toEqual([
      'pty-recovered',
      'initial-placeholder',
    ]);
    expect(result.activeSessionId).toBe('pty-recovered');
  });

  it('merges snapshot/live overlap into deterministic lines and a correct watermark', () => {
    const result = reconcileTerminalReconnectState({
      state: state(),
      capturedGeneration: 1,
      capturedTaskSessionId: 'task-a',
      currentGeneration: 1,
      currentTaskSessionId: 'task-a',
      snapshots: [
        snapshot({
          events: [event('pty-a', 1), event('pty-a', 2), event('pty-a', 3)],
          latestSequence: 3,
        }),
      ],
      liveEvents: [event('pty-a', 3), event('pty-a', 4), exitEvent('pty-a', 5)],
    });

    expect(result.sessions[0].lines.map((line) => line.id)).toEqual([
      'terminal-line-pty-a-1',
      'terminal-line-pty-a-2',
      'terminal-line-pty-a-3',
      'terminal-line-pty-a-4',
      'terminal-line-pty-a-5',
    ]);
    expect(result.sessions[0].lines.map((line) => line.text)).toEqual([
      '1\n',
      '2\n',
      '3\n',
      '4\n',
      'Terminal exited with code 0.\n',
    ]);
    expect(result.sessions[0].renderRevision).toBe(5);
    expect(result.latestSequence.get('pty-a')).toBe(5);
  });

  it('retains only the newest 400 display lines and marks truncated recovery truthfully', () => {
    const events = Array.from({ length: 401 }, (_, index) => event('pty-a', index + 17));
    const result = reconcileTerminalReconnectState({
      state: state(),
      capturedGeneration: 1,
      capturedTaskSessionId: 'task-a',
      currentGeneration: 1,
      currentTaskSessionId: 'task-a',
      snapshots: [snapshot({ events, latestSequence: 417, truncated: true })],
      liveEvents: [],
    });

    expect(result.sessions[0].lines).toHaveLength(400);
    expect(result.sessions[0].lines.at(-1)?.id).toBe('terminal-line-pty-a-417');
    expect(
      result.sessions[0].lines.some((line) => /earlier terminal output/i.test(line.text))
    ).toBe(true);
  });

  it('does not carry terminal state between tasks that share a workspace root', () => {
    const result = reconcileTerminalReconnectState({
      state: state([
        session({
          electronSessionId: 'pty-a',
          lines: [{ id: 'secret', stream: 'stdout', text: 'task A', timestamp: new Date() }],
        }),
      ]),
      capturedGeneration: 2,
      capturedTaskSessionId: 'task-b',
      currentGeneration: 2,
      currentTaskSessionId: 'task-b',
      snapshots: [snapshot({ sessionId: 'pty-b', taskSessionId: 'task-b', cwd: '/repo' })],
      liveEvents: [],
    });

    expect(result.taskSessionId).toBe('task-b');
    expect(result.sessions.map((item) => item.id)).toEqual(['pty-b']);
    expect(result.sessions[0].lines).toEqual([]);
    expect(result.acceptedPtyIds).toEqual(new Set(['pty-b']));
  });

  it('deduplicates concurrent create/reconnect results for one external PTY', () => {
    const reconnected = reconcileTerminalReconnectState({
      state: state([session()]),
      capturedGeneration: 1,
      capturedTaskSessionId: 'task-a',
      currentGeneration: 1,
      currentTaskSessionId: 'task-a',
      snapshots: [snapshot()],
      liveEvents: [],
    });
    const created = reconcileCreatedTerminalState({
      state: reconnected,
      localSessionId: 'local-a',
      created: { sessionId: 'pty-a', cwd: '/repo', status: 'running' },
      capturedGeneration: 1,
      capturedTaskSessionId: 'task-a',
      currentGeneration: 1,
      currentTaskSessionId: 'task-a',
      pendingEvents: [],
    });

    expect(created.sessions).toHaveLength(1);
    expect(created.sessions[0].id).toBe('pty-a');
  });

  it('commits sessions, accepted PTYs, and watermarks before publishing', () => {
    const next = reconcileTerminalReconnectState({
      state: state(),
      capturedGeneration: 1,
      capturedTaskSessionId: 'task-a',
      currentGeneration: 1,
      currentTaskSessionId: 'task-a',
      snapshots: [snapshot({ events: [event('pty-a', 1)], latestSequence: 1 })],
      liveEvents: [],
    });
    const sessionsRef = { current: [] as TerminalWorkspaceSessionState[] };
    const acceptedPtyIdsRef = { current: new Set<string>() };
    const latestSequenceRef = { current: new Map<string, number>() };
    const completionCarryRef = { current: new Map<string, string>() };
    const publish = vi.fn(() => {
      expect(sessionsRef.current).toBe(next.sessions);
      expect(acceptedPtyIdsRef.current).toBe(next.acceptedPtyIds);
      expect(latestSequenceRef.current).toBe(next.latestSequence);
      expect(completionCarryRef.current).toBe(next.completionCarry);
    });

    commitTerminalCoordinatorState(next, {
      sessionsRef,
      acceptedPtyIdsRef,
      latestSequenceRef,
      completionCarryRef,
      publish,
    });

    expect(publish).toHaveBeenCalledWith(next.sessions, next.activeSessionId);
  });

  it('preserves an authoritative create that resolves before an older reconnect snapshot', () => {
    const original = state([
      session({ id: 'pty-old', electronSessionId: 'pty-old' }),
      session({ id: 'local-new', electronSessionId: 'pty-new', name: 'Created' }),
    ]);
    original.acceptedPtyIds = new Set(['pty-old', 'pty-new']);
    const result = reconcileTerminalReconnectState({
      state: original,
      capturedGeneration: 4,
      capturedTaskSessionId: 'task-a',
      currentGeneration: 4,
      currentTaskSessionId: 'task-a',
      snapshots: [snapshot({ sessionId: 'pty-old' })],
      liveEvents: [event('pty-new', 1, 'created output\n')],
      preservedCreatedPtyIds: new Set(['pty-new']),
    });

    expect(result.sessions.map((item) => item.electronSessionId).sort()).toEqual([
      'pty-new',
      'pty-old',
    ]);
    expect(result.sessions.find((item) => item.electronSessionId === 'pty-new')?.lines).toEqual([
      expect.objectContaining({ id: 'terminal-line-pty-new-1', text: 'created output\n' }),
    ]);
    expect(result.acceptedPtyIds).toEqual(new Set(['pty-old', 'pty-new']));
  });

  it('transfers reconnect-first unknown events to bounded create storage and drops leftovers', () => {
    const flight = new TerminalEventBacklog({ mode: 'reconnect-flight' });
    const pendingCreate = new TerminalEventBacklog({ maxEvents: 2, maxDataLength: 20 });
    flight.push(event('pty-new', 1, 'early\n'));
    flight.push(event('pty-foreign', 1, 'foreign\n'));

    expect(
      settleTerminalFlightBacklog({
        flightBacklog: flight,
        authorizedSessionIds: new Set(),
        pendingCreateBacklog: pendingCreate,
        hasCurrentPendingCreate: true,
      })
    ).toEqual([]);
    expect(pendingCreate.take('pty-new')).toEqual([event('pty-new', 1, 'early\n')]);
    pendingCreate.clear();
    expect(pendingCreate.take('pty-foreign')).toEqual([]);
    expect(flight.drain()).toEqual([]);
  });

  it('does not let a stale task create clear another task pending-create bucket', () => {
    const pendingCreates = new Map<string, unknown>([
      ['local-a', { generation: 1, taskSessionId: 'task-a' }],
      ['local-b', { generation: 2, taskSessionId: 'task-b' }],
    ]);
    const flightB = new TerminalEventBacklog({ mode: 'reconnect-flight' });
    const bounded = new TerminalEventBacklog();
    flightB.push(event('pty-b', 1, 'early B\n'));
    settleTerminalFlightBacklog({
      flightBacklog: flightB,
      authorizedSessionIds: new Set(),
      pendingCreateBacklog: bounded,
      hasCurrentPendingCreate: true,
    });

    finalizePendingTerminalCreate(pendingCreates, 'local-a', bounded);
    bounded.push(event('pty-unclaimed', 1, 'foreign\n'));
    const attachedB = reconcileCreatedTerminalState({
      state: state([session({ id: 'local-b', taskSessionId: 'task-b' })], 'task-b'),
      localSessionId: 'local-b',
      created: { sessionId: 'pty-b', cwd: '/repo', status: 'running' },
      capturedGeneration: 2,
      capturedTaskSessionId: 'task-b',
      currentGeneration: 2,
      currentTaskSessionId: 'task-b',
      pendingEvents: bounded.take('pty-b'),
    });

    expect(attachedB.sessions[0].lines.map((line) => line.text)).toEqual(['early B\n']);
    finalizePendingTerminalCreate(pendingCreates, 'local-b', bounded);
    expect(bounded.take('pty-b')).toEqual([]);
    expect(bounded.take('pty-unclaimed')).toEqual([]);
  });

  it('commits snapshot completion carry before the live suffix is classified', () => {
    const prefix = event('pty-a', 1, '__NEW_CC_TERMINAL_DO');
    const hydrated = reconcileTerminalReconnectState({
      state: state(),
      capturedGeneration: 1,
      capturedTaskSessionId: 'task-a',
      currentGeneration: 1,
      currentTaskSessionId: 'task-a',
      snapshots: [snapshot({ events: [prefix], latestSequence: 1 })],
      liveEvents: [],
    });
    expect(hydrated.completionCarry.get('pty-a')).toBe('__NEW_CC_TERMINAL_DO');
    expect(hydrated.sessions[0].lines).toEqual([]);

    const completed = replayTerminalSequencedEvents(hydrated, [
      event('pty-a', 2, 'NE__:marker:0\n'),
    ]);
    expect(completed.completionCarry.has('pty-a')).toBe(false);
    expect(completed.sessions[0].lines).toEqual([]);
    expect(completed.latestSequence.get('pty-a')).toBe(2);
  });

  it('recovers same-task authorized sessions on reconnect rejection and never restores another task', () => {
    const sameTask = state([
      session({
        id: 'pty-a',
        electronSessionId: 'pty-a',
        lines: [{ id: 'one', stream: 'stdout', text: 'one\n', timestamp: new Date(0) }],
      }),
    ]);
    sameTask.acceptedPtyIds = new Set(['pty-a']);
    sameTask.latestSequence = new Map([['pty-a', 1]]);
    const recovered = reconcileTerminalReconnectFailureState({
      state: sameTask,
      capturedGeneration: 2,
      capturedTaskSessionId: 'task-a',
      currentGeneration: 2,
      currentTaskSessionId: 'task-a',
      flightEvents: [event('pty-a', 2, 'two\n')],
    });
    expect(recovered.sessions[0].lines.map((line) => line.text)).toEqual(['one\n', 'two\n']);
    expect(recovered.latestSequence.get('pty-a')).toBe(2);

    const taskB = state([session({ id: 'task-b-id', taskSessionId: 'task-b' })], 'task-b');
    const staleA = reconcileTerminalReconnectFailureState({
      state: taskB,
      capturedGeneration: 2,
      capturedTaskSessionId: 'task-a',
      currentGeneration: 3,
      currentTaskSessionId: 'task-b',
      flightEvents: [event('pty-a', 2, 'secret\n')],
    });
    expect(staleA).toBe(taskB);
  });

  it('gates old task sessions synchronously in the return selector even at the same cwd', () => {
    const taskA = session({
      id: 'task-a-terminal',
      taskSessionId: 'task-a',
      cwd: '/same',
      electronSessionId: 'pty-a',
    });

    expect(selectTerminalSessionsForTask([taskA], 'task-a-terminal', 'task-b')).toEqual({
      sessions: [],
      activeSessionId: '',
      activeSession: undefined,
    });
  });
});
