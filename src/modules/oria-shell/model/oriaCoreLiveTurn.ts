import type {
  OriaCoreChatProjection,
  OriaCoreLiveTurnSnapshot,
  OriaCoreSessionView,
} from './types';

const LIVE_TURN_CACHE_CAPACITY = 50;
const observedRunStateAt = Symbol('observedRunStateAt');
type ObservedSession = OriaCoreSessionView & { [observedRunStateAt]?: number };

export function updateOriaCoreSessionRunning(
  rows: OriaCoreSessionView[],
  sessionId: string | undefined,
  running: boolean,
  receivedAt: number,
  touch = false
): OriaCoreSessionView[] {
  if (!rows.some((row) => (sessionId ? row.sessionId === sessionId : row.running))) return rows;
  return rows.map((row): ObservedSession => {
    if (!(sessionId ? row.sessionId === sessionId : row.running)) return row;
    const previousUpdate = row.updatedAt ? Date.parse(row.updatedAt) : 0;
    return {
      ...row,
      running,
      [observedRunStateAt]: receivedAt,
      ...(touch && receivedAt > previousUpdate
        ? { updatedAt: new Date(receivedAt).toISOString() }
        : {}),
    };
  });
}

export function reconcileOriaCoreListedRunState(
  listed: OriaCoreSessionView[],
  previous: readonly ObservedSession[],
  requestedAt: number
): OriaCoreSessionView[] {
  const newer = new Map(
    previous.flatMap((row) => {
      const observedAt = row[observedRunStateAt];
      return observedAt !== undefined && observedAt >= requestedAt
        ? [[row.sessionId, { running: row.running, [observedRunStateAt]: observedAt }] as const]
        : [];
    })
  );
  const updatedAtById = new Map(previous.map((row) => [row.sessionId, row.updatedAt]));
  // A list can lag a host event in both its run bit and its recency timestamp.
  return listed.map((row) => {
    const observed = newer.get(row.sessionId);
    const previousUpdate = updatedAtById.get(row.sessionId);
    const updatedAt =
      previousUpdate && (!row.updatedAt || Date.parse(previousUpdate) > Date.parse(row.updatedAt))
        ? previousUpdate
        : row.updatedAt;
    return observed || updatedAt !== row.updatedAt ? { ...row, ...observed, updatedAt } : row;
  });
}

export function emptyOriaCoreLiveTurn(): OriaCoreLiveTurnSnapshot {
  return {
    messages: [],
    streamingText: '',
    assistantStreamAccum: '',
    sealedStreamOffset: 0,
    streamSegmentId: 0,
    thinkingText: '',
    thinkingStartedAt: null,
    turnSegments: [],
    tools: [],
    activeTurnStatus: 'idle',
    resumedReplyId: undefined,
    interimBoundaryPending: false,
  };
}

export function snapshotOriaCoreLiveTurn(
  state: OriaCoreLiveTurnSnapshot
): OriaCoreLiveTurnSnapshot {
  const {
    messages,
    streamingText,
    assistantStreamAccum,
    sealedStreamOffset,
    streamSegmentId,
    thinkingText,
    thinkingStartedAt,
    turnSegments,
    tools,
    activeTurnStatus,
    resumedReplyId,
    interimBoundaryPending,
    subagentActivity,
  } = state;
  return {
    messages,
    streamingText,
    assistantStreamAccum,
    sealedStreamOffset,
    streamSegmentId,
    thinkingText,
    thinkingStartedAt,
    turnSegments,
    tools,
    activeTurnStatus,
    resumedReplyId,
    interimBoundaryPending,
    ...(subagentActivity ? { subagentActivity } : {}),
  };
}

export function oriaCoreSessionSummaryRunning(
  state: OriaCoreChatProjection,
  sessionId: string | null
): boolean {
  const session =
    state.sessions.find((row) => row.sessionId === sessionId) ??
    state.archivedSessions?.find((row) => row.sessionId === sessionId);
  return session?.running === true;
}

export function storeOriaCoreLiveTurn(
  state: OriaCoreChatProjection,
  sessionId: string,
  snapshot: OriaCoreLiveTurnSnapshot
): OriaCoreChatProjection {
  const liveTurnsBySession = new Map(state.liveTurnsBySession);
  liveTurnsBySession.delete(sessionId);
  liveTurnsBySession.set(sessionId, snapshotOriaCoreLiveTurn(snapshot));
  if (liveTurnsBySession.size > LIVE_TURN_CACHE_CAPACITY) {
    const oldest = liveTurnsBySession.keys().next().value;
    if (oldest !== undefined) liveTurnsBySession.delete(oldest);
  }
  return { ...state, liveTurnsBySession };
}

export function forgetOriaCoreLiveTurn(
  state: OriaCoreChatProjection,
  sessionId: string
): OriaCoreChatProjection {
  if (!state.liveTurnsBySession?.has(sessionId)) return state;
  const liveTurnsBySession = new Map(state.liveTurnsBySession);
  liveTurnsBySession.delete(sessionId);
  return { ...state, liveTurnsBySession };
}

export function parkOriaCoreLiveTurn(state: OriaCoreChatProjection): OriaCoreChatProjection {
  const sessionId = state.activeSessionId;
  if (!sessionId) return state;
  const parked =
    state.pendingPrompt?.sessionId === sessionId
      ? {
          ...state,
          pendingPromptBuffer: { ...state.pendingPromptBuffer, [sessionId]: state.pendingPrompt },
        }
      : state;
  const running =
    state.activeTurnStatus === 'running' || oriaCoreSessionSummaryRunning(state, sessionId);
  if (
    !running &&
    !state.assistantStreamAccum &&
    !state.streamingText &&
    !state.thinkingText &&
    !state.turnSegments?.length &&
    !state.tools.some((tool) => tool.status === 'running')
  ) {
    const snapshot = state.liveTurnsBySession?.get(sessionId);
    return snapshot && snapshot.subagentActivity !== state.subagentActivity
      ? storeOriaCoreLiveTurn(parked, sessionId, {
          ...snapshot,
          subagentActivity: state.subagentActivity,
        })
      : parked;
  }
  return storeOriaCoreLiveTurn(parked, sessionId, {
    ...state,
    activeTurnStatus: running ? 'running' : state.activeTurnStatus,
  });
}
