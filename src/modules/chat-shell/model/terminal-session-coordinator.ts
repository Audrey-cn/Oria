import type { TerminalLine, TerminalStatus } from '../../../entities/run';
import {
  consumeTerminalCompletionData,
  mergeTerminalEventStreams,
  type PendingTerminalEvent,
} from './terminal-event-stream';

export interface TerminalWorkspaceSessionState {
  id: string;
  taskSessionId?: string;
  name: string;
  cwd?: string;
  /** Selected explorer directory; main validates this within the bound workspace. */
  initialDirectory?: string;
  electronSessionId: string | null;
  lines: TerminalLine[];
  status: TerminalStatus;
  renderRevision: number;
  resetRevision: number;
}

export interface CreatedTerminalSession {
  sessionId: string;
  cwd: string;
  status: 'starting' | 'running' | 'exited' | 'error';
}

export interface ReconnectTerminalSnapshot {
  sessionId: string;
  taskSessionId: string;
  name: string;
  cwd: string;
  shell: string;
  status: 'starting' | 'running' | 'exited' | 'error';
  events: PendingTerminalEvent[];
  latestSequence: number;
  truncated: boolean;
}

export interface TerminalCoordinatorState {
  taskSessionId?: string;
  sessions: TerminalWorkspaceSessionState[];
  activeSessionId: string;
  acceptedPtyIds: Set<string>;
  latestSequence: Map<string, number>;
  completionCarry: Map<string, string>;
}

export function buildTerminalCreateRequest(sessionId?: string): { sessionId: string } {
  if (!sessionId?.trim()) throw new Error('A task session is required to start a terminal.');
  return { sessionId };
}

export function buildTerminalReconnectRequest(
  sessionId?: string,
  availableWorkspaceRoot?: string
): { taskSessionId: string } | undefined {
  if (!sessionId?.trim() || !availableWorkspaceRoot?.trim()) return undefined;
  return { taskSessionId: sessionId };
}

export function planTerminalWorkspaceSwitch(
  sessions: readonly TerminalWorkspaceSessionState[],
  activeSessionId: string,
  nextCwd: string | undefined,
  createId: () => string,
  nextTaskSessionId?: string
): { sessions: TerminalWorkspaceSessionState[]; activeSessionId: string } {
  const existing = sessions.find(
    (session) =>
      session.cwd === nextCwd &&
      (nextTaskSessionId === undefined || session.taskSessionId === nextTaskSessionId)
  );
  if (existing) return { sessions: [...sessions], activeSessionId: existing.id };

  const active = sessions.find((session) => session.id === activeSessionId);
  if (active && !active.electronSessionId && active.lines.length === 0) {
    return {
      sessions: sessions.map((session) =>
        session.id === activeSessionId
          ? { ...session, cwd: nextCwd, taskSessionId: nextTaskSessionId }
          : session
      ),
      activeSessionId,
    };
  }

  const id = createId();
  return {
    sessions: [
      ...sessions,
      {
        id,
        taskSessionId: nextTaskSessionId,
        name: '',
        cwd: nextCwd,
        electronSessionId: null,
        lines: [],
        status: 'idle',
        renderRevision: 0,
        resetRevision: 0,
      },
    ],
    activeSessionId: id,
  };
}

function appendDisplayLine(lines: TerminalLine[], line: TerminalLine): TerminalLine[] {
  return [...lines, line].slice(-400);
}

function applySequencedEvents(
  session: TerminalWorkspaceSessionState,
  events: PendingTerminalEvent[],
  watermark: number,
  initialCarry = ''
): { session: TerminalWorkspaceSessionState; latestSequence: number; carry: string } {
  let next = session;
  let latestSequence = watermark;
  let carry = initialCarry;

  for (const item of events) {
    if (item.event.sequence <= latestSequence) continue;
    latestSequence = item.event.sequence;
    if (item.kind === 'data') {
      const consumed = consumeTerminalCompletionData(item.event.data, carry);
      carry = consumed.carry;
      next = {
        ...next,
        status: 'running',
        renderRevision: next.renderRevision + 1,
        lines: consumed.displayData
          ? appendDisplayLine(next.lines, {
              id: `terminal-line-${item.event.sessionId}-${item.event.sequence}`,
              stream: 'stdout',
              text: consumed.displayData,
              timestamp: new Date(item.event.timestamp),
            })
          : next.lines,
      };
      continue;
    }

    next = {
      ...next,
      status: item.event.code !== null && item.event.code !== 0 ? 'error' : 'exited',
      electronSessionId: null,
      renderRevision: next.renderRevision + 1,
      lines: appendDisplayLine(next.lines, {
        id: `terminal-line-${item.event.sessionId}-${item.event.sequence}`,
        stream: 'system',
        text: `Terminal exited with code ${item.event.code ?? 'null'}.\n`,
        timestamp: new Date(item.event.timestamp),
      }),
    };
    carry = '';
  }

  return { session: next, latestSequence, carry };
}

export function isCurrentTerminalResult(
  capturedGeneration: number,
  capturedTaskSessionId: string | undefined,
  currentGeneration: number,
  currentTaskSessionId: string | undefined
): boolean {
  return capturedGeneration === currentGeneration && capturedTaskSessionId === currentTaskSessionId;
}

export function reconcileTerminalReconnectState({
  state,
  capturedGeneration,
  capturedTaskSessionId,
  currentGeneration,
  currentTaskSessionId,
  snapshots,
  liveEvents,
  preservedCreatedPtyIds = new Set(),
}: {
  state: TerminalCoordinatorState;
  capturedGeneration: number;
  capturedTaskSessionId: string | undefined;
  currentGeneration: number;
  currentTaskSessionId: string | undefined;
  snapshots: ReconnectTerminalSnapshot[];
  liveEvents: PendingTerminalEvent[];
  preservedCreatedPtyIds?: Set<string>;
}): TerminalCoordinatorState {
  if (
    !isCurrentTerminalResult(
      capturedGeneration,
      capturedTaskSessionId,
      currentGeneration,
      currentTaskSessionId
    )
  ) {
    return state;
  }

  const sameTask = state.taskSessionId === capturedTaskSessionId;
  const previousSessions = sameTask ? state.sessions : [];
  const retainedIdleSessions = previousSessions.filter((session) => !session.electronSessionId);
  const acceptedPtyIds = new Set<string>();
  const latestSequence = new Map<string, number>();
  const completionCarry = new Map<string, string>();
  const hydrated: TerminalWorkspaceSessionState[] = [];
  let activeSessionId = sameTask ? state.activeSessionId : '';

  for (const snapshot of snapshots) {
    if (snapshot.taskSessionId !== capturedTaskSessionId) continue;
    acceptedPtyIds.add(snapshot.sessionId);
    const existing = previousSessions.find(
      (session) =>
        session.electronSessionId === snapshot.sessionId || session.id === snapshot.sessionId
    );
    let next: TerminalWorkspaceSessionState = {
      id: snapshot.sessionId,
      taskSessionId: snapshot.taskSessionId,
      name: snapshot.name,
      cwd: snapshot.cwd,
      electronSessionId: snapshot.sessionId,
      lines: [],
      status: snapshot.status,
      renderRevision: existing?.renderRevision ?? 0,
      resetRevision: existing ? existing.resetRevision + 1 : 0,
    };
    if (snapshot.truncated) {
      next = {
        ...next,
        renderRevision: next.renderRevision + 1,
        lines: [
          {
            id: `terminal-line-${snapshot.sessionId}-truncated`,
            stream: 'system',
            text: 'Some earlier terminal output was not retained; recovered output begins here.\n',
            timestamp: new Date(snapshot.events[0]?.event.timestamp ?? Date.now()),
          },
        ],
      };
    }
    const liveForSession = liveEvents.filter((item) => item.event.sessionId === snapshot.sessionId);
    const merged = mergeTerminalEventStreams({
      snapshotEvents: snapshot.events,
      liveEvents: liveForSession,
      watermark: 0,
      snapshotLatestSequence: snapshot.latestSequence,
    });
    const applied = applySequencedEvents(next, merged.events, 0);
    next = applied.session;
    if (applied.carry) completionCarry.set(snapshot.sessionId, applied.carry);
    if (snapshot.truncated && !next.lines.some((line) => line.id.endsWith('-truncated'))) {
      next = {
        ...next,
        lines: [
          {
            id: `terminal-line-${snapshot.sessionId}-truncated`,
            stream: 'system',
            text: 'Some earlier terminal output was not retained; recovered output begins here.\n',
            timestamp: new Date(snapshot.events[0]?.event.timestamp ?? Date.now()),
          },
          ...next.lines.slice(-399),
        ],
      };
    }
    latestSequence.set(snapshot.sessionId, merged.latestSequence);
    hydrated.push(next);
    if (existing?.id === state.activeSessionId) activeSessionId = snapshot.sessionId;
  }

  const snapshotIds = new Set(acceptedPtyIds);
  for (const sessionId of preservedCreatedPtyIds) {
    if (snapshotIds.has(sessionId)) continue;
    const existing = previousSessions.find((session) => session.electronSessionId === sessionId);
    if (!existing) continue;
    const watermark = state.latestSequence.get(sessionId) ?? 0;
    const merged = mergeTerminalEventStreams({
      snapshotEvents: [],
      liveEvents: liveEvents.filter((item) => item.event.sessionId === sessionId),
      watermark,
      snapshotLatestSequence: watermark,
    });
    const applied = applySequencedEvents(
      existing,
      merged.events,
      watermark,
      state.completionCarry.get(sessionId) ?? ''
    );
    hydrated.push(applied.session);
    acceptedPtyIds.add(sessionId);
    latestSequence.set(sessionId, merged.latestSequence);
    if (applied.carry) completionCarry.set(sessionId, applied.carry);
  }

  const hydratedIds = new Set(hydrated.map((session) => session.id));
  const sessions = [
    ...hydrated,
    ...retainedIdleSessions.filter((session) => !hydratedIds.has(session.id)),
  ];
  const activeSession = sessions.find((session) => session.id === activeSessionId);
  const activeIsEmptyPlaceholder =
    activeSession?.status === 'idle' &&
    !activeSession.electronSessionId &&
    activeSession.lines.length === 0;
  if (hydrated.length > 0 && activeIsEmptyPlaceholder) {
    activeSessionId = hydrated[0].id;
  } else if (!activeSession) {
    activeSessionId = sessions[0]?.id ?? '';
  }

  return {
    taskSessionId: capturedTaskSessionId,
    sessions,
    activeSessionId,
    acceptedPtyIds,
    latestSequence,
    completionCarry,
  };
}

export function replayTerminalSequencedEvents(
  state: TerminalCoordinatorState,
  events: PendingTerminalEvent[]
): TerminalCoordinatorState {
  let sessions = state.sessions;
  const latestSequence = new Map(state.latestSequence);
  const completionCarry = new Map(state.completionCarry);
  for (const sessionId of state.acceptedPtyIds) {
    const targetIndex = sessions.findIndex((session) => session.electronSessionId === sessionId);
    if (targetIndex === -1) continue;
    const watermark = latestSequence.get(sessionId) ?? 0;
    const merged = mergeTerminalEventStreams({
      snapshotEvents: [],
      liveEvents: events.filter((item) => item.event.sessionId === sessionId),
      watermark,
      snapshotLatestSequence: watermark,
    });
    const applied = applySequencedEvents(
      sessions[targetIndex],
      merged.events,
      watermark,
      completionCarry.get(sessionId) ?? ''
    );
    sessions = [...sessions];
    sessions[targetIndex] = applied.session;
    latestSequence.set(sessionId, merged.latestSequence);
    if (applied.carry) completionCarry.set(sessionId, applied.carry);
    else completionCarry.delete(sessionId);
  }
  return { ...state, sessions, latestSequence, completionCarry };
}

export function reconcileTerminalReconnectFailureState({
  state,
  capturedGeneration,
  capturedTaskSessionId,
  currentGeneration,
  currentTaskSessionId,
  flightEvents,
}: {
  state: TerminalCoordinatorState;
  capturedGeneration: number;
  capturedTaskSessionId: string | undefined;
  currentGeneration: number;
  currentTaskSessionId: string | undefined;
  flightEvents: PendingTerminalEvent[];
}): TerminalCoordinatorState {
  if (
    !isCurrentTerminalResult(
      capturedGeneration,
      capturedTaskSessionId,
      currentGeneration,
      currentTaskSessionId
    ) ||
    state.taskSessionId !== capturedTaskSessionId
  ) {
    return state;
  }
  return replayTerminalSequencedEvents(state, flightEvents);
}

export function reconcileCreatedTerminalState({
  state,
  localSessionId,
  created,
  capturedGeneration,
  capturedTaskSessionId,
  currentGeneration,
  currentTaskSessionId,
  pendingEvents,
}: {
  state: TerminalCoordinatorState;
  localSessionId: string;
  created: CreatedTerminalSession;
  capturedGeneration: number;
  capturedTaskSessionId: string | undefined;
  currentGeneration: number;
  currentTaskSessionId: string | undefined;
  pendingEvents: PendingTerminalEvent[];
}): TerminalCoordinatorState {
  if (
    !isCurrentTerminalResult(
      capturedGeneration,
      capturedTaskSessionId,
      currentGeneration,
      currentTaskSessionId
    )
  ) {
    return state;
  }

  const existingPty = state.sessions.find(
    (session) => session.electronSessionId === created.sessionId || session.id === created.sessionId
  );
  const local = state.sessions.find((session) => session.id === localSessionId);
  if (!existingPty && !local) return state;
  const target = existingPty ?? local!;
  const targetId = existingPty?.id ?? localSessionId;
  let nextTarget: TerminalWorkspaceSessionState = {
    ...target,
    id: targetId,
    taskSessionId: capturedTaskSessionId,
    electronSessionId: created.sessionId,
    cwd: created.cwd,
    status: created.status,
  };
  const watermark = state.latestSequence.get(created.sessionId) ?? 0;
  const merged = mergeTerminalEventStreams({
    snapshotEvents: [],
    liveEvents: pendingEvents,
    watermark,
    snapshotLatestSequence: watermark,
  });
  const applied = applySequencedEvents(
    nextTarget,
    merged.events,
    watermark,
    state.completionCarry.get(created.sessionId) ?? ''
  );
  nextTarget = applied.session;
  const sessions = state.sessions
    .filter(
      (session) =>
        session.id !== target.id &&
        session.id !== localSessionId &&
        session.electronSessionId !== created.sessionId
    )
    .concat(nextTarget);
  const acceptedPtyIds = new Set(state.acceptedPtyIds).add(created.sessionId);
  const latestSequence = new Map(state.latestSequence).set(
    created.sessionId,
    merged.latestSequence
  );
  const completionCarry = new Map(state.completionCarry);
  if (applied.carry) completionCarry.set(created.sessionId, applied.carry);
  else completionCarry.delete(created.sessionId);
  return {
    ...state,
    sessions,
    activeSessionId:
      state.activeSessionId === localSessionId || state.activeSessionId === target.id
        ? targetId
        : state.activeSessionId,
    acceptedPtyIds,
    latestSequence,
    completionCarry,
  };
}

export function commitTerminalCoordinatorState(
  state: TerminalCoordinatorState,
  refs: {
    sessionsRef: { current: TerminalWorkspaceSessionState[] };
    acceptedPtyIdsRef: { current: Set<string> };
    latestSequenceRef: { current: Map<string, number> };
    completionCarryRef: { current: Map<string, string> };
    publish: (sessions: TerminalWorkspaceSessionState[], activeSessionId: string) => void;
  }
): void {
  refs.sessionsRef.current = state.sessions;
  refs.acceptedPtyIdsRef.current = state.acceptedPtyIds;
  refs.latestSequenceRef.current = state.latestSequence;
  refs.completionCarryRef.current = state.completionCarry;
  refs.publish(state.sessions, state.activeSessionId);
}

export function selectTerminalSessionsForTask<T extends { id: string; taskSessionId?: string }>(
  sessions: T[],
  activeSessionId: string,
  taskSessionId: string | undefined
): {
  sessions: T[];
  activeSessionId: string;
  activeSession: T | undefined;
} {
  const scopedSessions = sessions.filter((session) => session.taskSessionId === taskSessionId);
  const scopedActiveSessionId = scopedSessions.some((session) => session.id === activeSessionId)
    ? activeSessionId
    : (scopedSessions[0]?.id ?? '');
  return {
    sessions: scopedSessions,
    activeSessionId: scopedActiveSessionId,
    activeSession: scopedSessions.find((session) => session.id === scopedActiveSessionId),
  };
}
