import {
  isRateLimitNotice,
  rateLimitGuidance,
} from '../../../shared/lib/oria-core/gatewayTurnErrors';
import type {
  OriaCoreChatProjection,
  OriaCoreHostEventView,
  OriaCoreProjectedMessage,
  OriaCorePendingPrompt,
  OriaCoreRuntimeStatusView,
  OriaCoreApprovalChoice,
  OriaCoreApprovalTerminalStatus,
  OriaCoreApprovalView,
  OriaCoreLiveTurnSnapshot,
  OriaCoreSubagentActivityProjection,
} from './types';
import {
  buildOriaCoreActivitySnapshot,
  interruptOriaCoreTools,
  projectOriaCoreToolEvent,
} from './oriaCoreActivityAdapter';
import {
  emptyOriaCoreLiveTurn,
  oriaCoreSessionSummaryRunning,
  storeOriaCoreLiveTurn,
  updateOriaCoreSessionRunning,
} from './oriaCoreLiveTurn';
import {
  applyApprovalResolution,
  interruptPendingApprovals,
  mergeApprovalRequest,
} from './oriaCoreApprovalState';
import {
  isBareListMarkerCarry,
  splitAtSafeMarkdownBoundary,
} from '../../../shared/lib/oria-core/safeMarkdownBoundary';
import {
  continueOrderedListNumbering,
  stripOriaCoreStatusGlyphs,
  stripMediaDirectives,
} from '../../../shared/lib/oria-core/oriaCoreAssistantText';
import {
  appendThinkingDelta,
  appendToolId,
  applyReasoningAvailable,
  emptyTurnSegments,
  flattenThinkingText,
  sealOpenThinking,
  sealTextInterim,
  setOpenTextContent,
} from '../../../shared/lib/oria-core/oriaCoreTurnSegments';
import {
  closeOriaCoreSubagentActivity,
  emptyOriaCoreSubagentActivityProjection,
  interruptOriaCoreSubagentActivity,
  projectOriaCoreSubagentActivity,
} from './projectOriaCoreSubagentActivity';

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function string(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function isOriaCoreMessageReaction(value: unknown): boolean {
  const reaction = record(value);
  return (
    typeof reaction.emoji === 'string' &&
    reaction.emoji.trim().length > 0 &&
    (reaction.author === 'agent' || reaction.author === 'user') &&
    typeof reaction.at === 'number' &&
    Number.isFinite(reaction.at)
  );
}

function reactions(value: unknown): OriaCoreProjectedMessage['reactions'] | null {
  if (!Array.isArray(value) || !value.every(isOriaCoreMessageReaction)) return null;
  return value as OriaCoreProjectedMessage['reactions'];
}

/**
 * After an interim handoff, gateways may re-embed the *latest* sealed body at the
 * start of the next live segment. Only strip that active handoff prefix — never
 * scrub arbitrary later quotations of older interim text.
 */
function stripLatestSealedInterimPrefix(
  live: string,
  messages: OriaCoreProjectedMessage[],
  streamSegmentId: number
): string {
  // Only during an active post-interim live segment. After complete/crash reset
  // (streamSegmentId === 0) never scrub — quoting older interim text is valid.
  if (streamSegmentId <= 0) return live;
  const lastInterim = [...messages].reverse().find((message) => message.interim);
  const sealed = lastInterim?.content ?? '';
  if (!sealed || sealed.length < 8 || !live) return live;
  // Literal prefix only (optional leading whitespace), with a char boundary so
  // sealed "disk" never strips the head of live "diskette".
  const atBoundary = (text: string, prefix: string): boolean => {
    if (!text.startsWith(prefix)) return false;
    const next = text[prefix.length];
    return next === undefined || /\s/u.test(next);
  };
  const leadingWs = live.match(/^\s*/u)?.[0] ?? '';
  const rest = live.slice(leadingWs.length);
  for (const prefix of [sealed, sealed.replace(/\n+$/u, '')]) {
    if (prefix.length >= 8 && atBoundary(rest, prefix)) {
      let out = rest.slice(prefix.length);
      if (out.startsWith('\n')) out = out.slice(1);
      return out.replace(/^\n+/u, '');
    }
  }
  return live;
}

/** Concatenate same-turn assistant/interim bodies used for list continuation. */
function sameTurnAssistantContext(messages: OriaCoreProjectedMessage[]): string {
  const parts: string[] = [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (!m) continue;
    if (m.role === 'user') break;
    if (m.role === 'assistant') parts.push(m.content);
  }
  return parts.reverse().join('\n');
}

export function emptyOriaCoreChatProjection(
  status: OriaCoreRuntimeStatusView
): OriaCoreChatProjection {
  return {
    ...emptyOriaCoreLiveTurn(),
    status,
    sessions: [],
    activeSessionId: null,
    hiddenMessageCount: 0,
    pendingPrompt: null,
    pendingPromptBuffer: {},
    approvalsBySession: {},
    subagentActivity: emptyOriaCoreSubagentActivityProjection(),
  };
}

function pendingPrompt(
  state: OriaCoreChatProjection,
  event: OriaCoreHostEventView,
  kind: OriaCorePendingPrompt['kind']
): OriaCoreChatProjection {
  if (!event.session_id) return state;
  const payload = record(event.payload);
  const requestId = string(payload.request_id);
  if (!requestId) return state;
  const prompt: OriaCorePendingPrompt = {
    kind,
    sessionId: event.session_id,
    requestId,
    payload,
  };
  if (event.session_id !== state.activeSessionId) {
    // R11-D06: the first-send race — the gateway can emit the request in the
    // same tick as the prompt.submit response, before the created
    // conversation is committed as active. Buffer it (latest wins) instead of
    // dropping it forever; activation replays it via
    // replayBufferedPendingPrompt.
    return {
      ...state,
      pendingPromptBuffer: { ...state.pendingPromptBuffer, [event.session_id]: prompt },
    };
  }
  // Project for the active session and retire any stale buffered copy.
  const pendingPromptBuffer = { ...state.pendingPromptBuffer };
  delete pendingPromptBuffer[event.session_id];
  return { ...state, pendingPrompt: prompt, pendingPromptBuffer };
}

/**
 * R11-D06: surface the prompt request buffered for `sessionId` when that
 * session becomes the active projection (conversation commit / hydration).
 * The buffered entry is consumed once — its lifecycle is then owned by
 * `pendingPrompt` exactly like a directly projected request.
 */
export function replayBufferedPendingPrompt(
  state: OriaCoreChatProjection,
  sessionId: string
): OriaCoreChatProjection {
  const buffered = state.pendingPromptBuffer[sessionId];
  if (!buffered) return state;
  const pendingPromptBuffer = { ...state.pendingPromptBuffer };
  delete pendingPromptBuffer[sessionId];
  return {
    ...state,
    pendingPromptBuffer,
    pendingPrompt: state.pendingPrompt ?? buffered,
  };
}

const approvalChoices = new Set<OriaCoreApprovalChoice>(['once', 'session', 'always', 'deny']);
const terminalStatuses = new Set<OriaCoreApprovalTerminalStatus>([
  'approved_once',
  'approved_session',
  'approved_always',
  'denied',
  'timed_out',
  'interrupted',
  'cancelled',
]);

function approvalRequest(event: OriaCoreHostEventView): OriaCoreApprovalView | null {
  if (!event.session_id) return null;
  const payload = record(event.payload);
  const approvalId = string(payload.approval_id).trim();
  const choices = Array.isArray(payload.choices)
    ? payload.choices.filter((choice): choice is OriaCoreApprovalChoice =>
        approvalChoices.has(choice as OriaCoreApprovalChoice)
      )
    : [];
  if (
    !approvalId ||
    typeof payload.command !== 'string' ||
    typeof payload.description !== 'string' ||
    typeof payload.created_at !== 'number' ||
    typeof payload.expires_at !== 'number'
  )
    return null;
  return {
    approvalId,
    sessionId: event.session_id,
    command: payload.command,
    description: payload.description,
    choices,
    createdAt: payload.created_at,
    expiresAt: payload.expires_at,
    status: 'pending',
    ...(typeof payload.tool_id === 'string' ? { toolId: payload.tool_id } : {}),
    ...(typeof payload.tool_name === 'string' ? { toolName: payload.tool_name } : {}),
    ...(typeof payload.cwd === 'string' ? { cwd: payload.cwd } : {}),
  };
}

function toolProjection(
  state: OriaCoreChatProjection,
  event: OriaCoreHostEventView
): OriaCoreChatProjection {
  if (!event.session_id || event.session_id !== state.activeSessionId) return state;
  const toolId = string(record(event.payload).tool_id);
  const ownsTool = (message: OriaCoreProjectedMessage) =>
    message.turnSegments?.some(
      (segment) => segment.kind === 'tools' && segment.toolIds.includes(toolId)
    );
  // A replayed progress frame is not evidence for reopening an old invocation.
  // A reattached live turn may progress again; actual results are always accepted.
  if (
    event.type !== 'tool.complete' &&
    state.tools.some((tool) => tool.id === toolId && tool.status === 'interrupted') &&
    ((state.activeTurnStatus !== 'running' && state.activeTurnStatus !== 'reconnecting') ||
      state.messages.some(ownsTool))
  )
    return state;
  const tools = projectOriaCoreToolEvent(state.tools, event);
  if (tools === state.tools) return state;
  let turnSegments = state.turnSegments ?? emptyTurnSegments();
  // Completion/progress can be the first observed frame after reconnect. Place
  // each native tool once at its first event rather than requiring tool.start.
  let completedOwner = false;
  const messages = state.messages.map((message) => {
    if (!message.turnSegments || !ownsTool(message)) return message;
    completedOwner = true;
    const toolIds = new Set(
      message.turnSegments.flatMap((segment) => (segment.kind === 'tools' ? segment.toolIds : []))
    );
    return {
      ...message,
      runBlocks: buildOriaCoreActivitySnapshot(
        event.session_id!,
        tools.filter((tool) => toolIds.has(tool.id)),
        []
      ).runBlocks,
    };
  });
  // A late completion enriches the sealed card; it cannot reopen that old turn.
  if (completedOwner) return { ...state, tools, messages };
  const alreadyPlaced = turnSegments.some(
    (segment) => segment.kind === 'tools' && segment.toolIds.includes(toolId)
  );
  if (toolId && !alreadyPlaced) {
    turnSegments = appendToolId(turnSegments, toolId, event.receivedAt);
    return {
      ...state,
      tools,
      turnSegments,
      activeTurnStatus: event.type === 'tool.complete' ? state.activeTurnStatus : 'running',
      sealedStreamOffset: state.assistantStreamAccum.length,
      streamingText: '',
    };
  }
  return { ...state, tools, turnSegments };
}

export function projectOriaCoreReaction(
  state: OriaCoreChatProjection,
  event: OriaCoreHostEventView
): OriaCoreChatProjection {
  if (!event.session_id || event.session_id !== state.activeSessionId) return state;
  const payload = record(event.payload);
  if (!Number.isInteger(payload.row_id)) return state;
  const nextReactions = reactions(payload.reactions);
  if (!nextReactions) return state;
  const rowId = Number(payload.row_id);
  const targetIndex = state.messages.findIndex((message) => message.rowId === rowId);
  if (targetIndex < 0) return state;
  const messages = [...state.messages];
  messages[targetIndex] = { ...messages[targetIndex], reactions: nextReactions };
  return { ...state, messages };
}

export function projectOriaCoreEvent(
  state: OriaCoreChatProjection,
  event: OriaCoreHostEventView,
  persistedSubagentActivity?: OriaCoreSubagentActivityProjection
): OriaCoreChatProjection {
  const sessionId = event.session_id;
  if (
    event.type === 'host.runtime-exit' &&
    (!sessionId ||
      event.transportFailure ||
      (sessionId !== state.activeSessionId &&
        !state.liveTurnsBySession?.has(sessionId) &&
        !oriaCoreSessionSummaryRunning(state, sessionId)))
  ) {
    return projectOriaCoreActiveEvent(state, { ...event, session_id: undefined });
  }
  const isTerminal = isOriaCoreTurnCompletion(event.type) || event.type === 'host.runtime-exit';
  const isTurnEvent = isTerminal || liveTurnEvents.has(event.type);
  const isSubagentEvent = event.type.startsWith('subagent.');
  if (!sessionId || (!isTurnEvent && !isSubagentEvent)) {
    return projectOriaCoreActiveEvent(state, event);
  }

  const isBackground = sessionId !== state.activeSessionId;
  const live = state.liveTurnsBySession?.get(sessionId);
  if (isBackground && isSubagentEvent) {
    const previous =
      live?.subagentActivity ??
      persistedSubagentActivity ??
      emptyOriaCoreSubagentActivityProjection();
    const subagentActivity = projectOriaCoreSubagentActivity(previous, event);
    return subagentActivity === previous
      ? state
      : storeOriaCoreLiveTurn(state, sessionId, {
          ...(live ?? emptyOriaCoreLiveTurn()),
          subagentActivity,
        });
  }
  if (!isTurnEvent) return projectOriaCoreActiveEvent(state, event);

  // Run the same reducer against each conversation's own transcript and live fields.
  const scoped = isBackground
    ? {
        ...state,
        ...emptyOriaCoreLiveTurn(),
        ...live,
        activeSessionId: sessionId,
        pendingPrompt: null,
        subagentActivity:
          live?.subagentActivity ??
          persistedSubagentActivity ??
          emptyOriaCoreSubagentActivityProjection(),
      }
    : state;
  const previous =
    scoped.activeTurnStatus === 'idle' && oriaCoreSessionSummaryRunning(state, sessionId)
      ? { ...scoped, activeTurnStatus: 'running' as const }
      : scoped;
  const reduced = projectOriaCoreActiveEvent(previous, event);
  if (reduced === previous && (!isTerminal || !state.pendingPromptBuffer[sessionId])) return state;

  const projected = isBackground
    ? {
        ...storeOriaCoreLiveTurn(state, sessionId, {
          ...reduced,
          subagentActivity:
            reduced.subagentActivity !== scoped.subagentActivity
              ? reduced.subagentActivity
              : (live?.subagentActivity ?? persistedSubagentActivity),
        }),
        status: reduced.status,
        approvalsBySession: reduced.approvalsBySession,
        pendingPromptBuffer: reduced.pendingPromptBuffer,
      }
    : reduced;
  const running = reduced.activeTurnStatus === 'running';
  const pendingPromptBuffer =
    projected.pendingPromptBuffer[sessionId] && isTerminal
      ? { ...projected.pendingPromptBuffer }
      : projected.pendingPromptBuffer;
  if (pendingPromptBuffer !== projected.pendingPromptBuffer) delete pendingPromptBuffer[sessionId];
  const touch = isBackground && (event.type === 'turn.start' || isTerminal);
  const updateRunning = (rows: OriaCoreChatProjection['sessions']) =>
    touch || isTerminal || running !== oriaCoreSessionSummaryRunning(state, sessionId)
      ? updateOriaCoreSessionRunning(rows, sessionId, running, event.receivedAt, touch)
      : rows;
  return {
    ...projected,
    pendingPromptBuffer,
    sessions: updateRunning(projected.sessions),
    ...(projected.archivedSessions
      ? { archivedSessions: updateRunning(projected.archivedSessions) }
      : {}),
  };
}

const liveTurnEvents = new Set([
  'session.replay_gap',
  'turn.start',
  'message.start',
  'message.delta',
  'message.interim',
  'thinking.delta',
  'reasoning.delta',
  'reasoning.available',
  'tool.start',
  'tool.progress',
  'tool.complete',
]);
export function isOriaCoreTurnCompletion(type: string): boolean {
  return (
    type === 'message.complete' ||
    type === 'turn.complete' ||
    type === 'turn.completed' ||
    type === 'error'
  );
}

function projectOriaCoreActiveEvent(
  state: OriaCoreChatProjection,
  event: OriaCoreHostEventView
): OriaCoreChatProjection {
  const payload = record(event.payload);
  if (event.type === 'session.title') {
    const publicSessionId = event.session_id;
    const storedSessionId = string(payload.session_id);
    const title = string(payload.title).trim();
    if ((!publicSessionId && !storedSessionId) || !title) return state;
    return {
      ...state,
      sessions: state.sessions.map((session) =>
        session.sessionId === publicSessionId || session.storedSessionId === storedSessionId
          ? { ...session, title }
          : session
      ),
    };
  }

  if (event.type === 'host.runtime-exit') {
    const reconnecting = payload.status === 'reconnecting';
    const backgroundActivity = new Map<string, OriaCoreLiveTurnSnapshot>();
    if (!event.session_id) {
      for (const [sessionId, live] of state.liveTurnsBySession ?? []) {
        if (!live.subagentActivity || sessionId === state.activeSessionId) continue;
        backgroundActivity.set(sessionId, {
          ...emptyOriaCoreLiveTurn(),
          subagentActivity: interruptOriaCoreSubagentActivity(live.subagentActivity),
        });
      }
    }
    return {
      ...state,
      ...emptyOriaCoreLiveTurn(),
      messages: state.messages,
      tools: interruptOriaCoreTools(state.tools),
      subagentActivity: interruptOriaCoreSubagentActivity(state.subagentActivity),
      status: {
        ...state.status,
        state: reconnecting ? 'restarting' : 'crashed',
        ...(event.transportFailure ? { failure: event.transportFailure } : {}),
      },
      pendingPrompt: null,
      ...(!event.session_id
        ? {
            liveTurnsBySession: backgroundActivity.size ? backgroundActivity : undefined,
            pendingPromptBuffer: {},
            sessions: updateOriaCoreSessionRunning(
              state.sessions,
              undefined,
              false,
              event.receivedAt
            ),
            ...(state.archivedSessions
              ? {
                  archivedSessions: updateOriaCoreSessionRunning(
                    state.archivedSessions,
                    undefined,
                    false,
                    event.receivedAt
                  ),
                }
              : {}),
          }
        : {}),
      approvalsBySession: interruptPendingApprovals(state.approvalsBySession, event.session_id),
      activeTurnStatus: reconnecting ? 'reconnecting' : 'interrupted',
    };
  }

  if (event.type.startsWith('tool.')) return toolProjection(state, event);
  if (event.type === 'approval.request') {
    const request = approvalRequest(event);
    if (!request) return state;
    const approvalsBySession = mergeApprovalRequest(state.approvalsBySession, request);
    return approvalsBySession === state.approvalsBySession
      ? state
      : { ...state, approvalsBySession };
  }
  if (event.type === 'approval.resolved') {
    if (!event.session_id) return state;
    const approvalId = string(payload.approval_id).trim();
    const status = payload.status;
    if (!approvalId || !terminalStatuses.has(status as OriaCoreApprovalTerminalStatus))
      return state;
    const choice = approvalChoices.has(payload.choice as OriaCoreApprovalChoice)
      ? (payload.choice as OriaCoreApprovalChoice)
      : undefined;
    const publicRecord = approvalRequest({
      ...event,
      payload: { ...payload, status: 'pending' },
    });
    const withRequest = publicRecord
      ? mergeApprovalRequest(state.approvalsBySession, publicRecord)
      : state.approvalsBySession;
    const approvalsBySession = applyApprovalResolution(withRequest, {
      approvalId,
      sessionId: event.session_id,
      status: status as OriaCoreApprovalTerminalStatus,
      ...(choice ? { choice } : {}),
    });
    return approvalsBySession === state.approvalsBySession
      ? state
      : { ...state, approvalsBySession };
  }
  if (event.type === 'host.prompt.withdrawn') {
    const sessionId = event.session_id;
    if (!sessionId) return state;
    const requestId = (event.payload as { request_id?: string } | null)?.request_id;
    const pending = state.pendingPrompt;
    const buffered = state.pendingPromptBuffer[sessionId];
    const pendingPromptBuffer = { ...state.pendingPromptBuffer };
    if (buffered && buffered.requestId === requestId) delete pendingPromptBuffer[sessionId];
    return {
      ...state,
      pendingPrompt:
        pending?.sessionId === sessionId && pending.requestId === requestId ? null : pending,
      pendingPromptBuffer,
    };
  }
  if (event.type === 'clarify.request') return pendingPrompt(state, event, 'clarify');
  if (event.type === 'sudo.request') return pendingPrompt(state, event, 'sudo');
  if (event.type === 'secret.request') return pendingPrompt(state, event, 'secret');
  if (event.type === 'message.reaction') return state;

  if (!event.session_id || event.session_id !== state.activeSessionId) return state;
  if (event.type === 'session.replay_gap') {
    return {
      ...state,
      ...emptyOriaCoreLiveTurn(),
      messages: state.messages,
      tools: payload.running === true ? state.tools : interruptOriaCoreTools(state.tools),
      activeTurnStatus:
        typeof payload.running === 'boolean'
          ? payload.running
            ? 'running'
            : 'idle'
          : 'interrupted',
    };
  }
  if (event.type === 'message.start' || event.type === 'turn.start') {
    return {
      ...state,
      resumedReplyId: undefined,
      thinkingStartedAt: state.thinkingStartedAt ?? event.receivedAt,
      thinkingText: state.thinkingText,
      activeTurnStatus: 'running',
    };
  }
  if (event.type === 'message.interim') {
    // Seal interim assistant commentary as its own bubble (`interim`), then
    // atomically hand off the live tail — Oria Core Desktop clears streamId so the
    // sealed text is never re-rendered below tool cards. We advance
    // sealedStreamOffset by segment (not string-equality) so live display is
    // always assistantStreamAccum.slice(sealedStreamOffset) (+ fence carry).
    const text = string(payload.text);
    if (!text) return state;
    const { sealed: rawSealed, carry } = splitAtSafeMarkdownBoundary(text);
    if (!rawSealed && !carry) return state;
    const messages = [...state.messages];
    const sealed = stripOriaCoreStatusGlyphs(stripMediaDirectives(rawSealed)).cleaned;
    let turnSegments = state.turnSegments ?? emptyTurnSegments();
    let interimMessageId: string | undefined;
    if (sealed) {
      interimMessageId = `oria-core-interim-${event.receivedAt}-${state.messages.length}`;
      messages.push({
        id: interimMessageId,
        role: 'assistant',
        content: sealed,
        timestamp: new Date(event.receivedAt).toISOString(),
        interim: true,
      });
      turnSegments = sealTextInterim(turnSegments, sealed, interimMessageId, event.receivedAt);
    } else {
      turnSegments = sealOpenThinking(turnSegments, event.receivedAt);
    }
    // Atomic handoff (Oria Core Desktop streamId clear): seal interim into messages,
    // then start a NEW live segment so sealed bytes can never reappear in the
    // live tail — even if the gateway later re-sends overlapping text as deltas.
    // Live display remains assistantStreamAccum.slice(sealedStreamOffset); with a
    // fresh segment that is offset 0 into an empty (or fence-only) accum.
    const fenceCarry = carry && !isBareListMarkerCarry(carry) ? carry : '';
    return {
      ...state,
      messages,
      assistantStreamAccum: fenceCarry,
      sealedStreamOffset: 0,
      streamSegmentId: state.streamSegmentId + 1,
      streamingText: fenceCarry,
      interimBoundaryPending: Boolean(sealed),
      activeTurnStatus: 'running',
      turnSegments,
    };
  }
  if (event.type === 'message.delta') {
    const rawChunk = string(payload.text);
    if (!rawChunk) return state;
    // A delta can be inside an earlier Markdown fence. Clean the assembled
    // live body below, where status glyphs can be distinguished from examples.
    // A reconciled prefix is the whole open segment, including bytes that
    // this renderer may already have painted before a transport interruption.
    const restored = payload.recovered_prefix === true;
    const assistantStreamAccum = restored ? rawChunk : state.assistantStreamAccum + rawChunk;
    let sealedStreamOffset = restored ? 0 : state.sealedStreamOffset;
    if (sealedStreamOffset === 0 && state.streamSegmentId > 0) {
      const lastInterim = [...state.messages].reverse().find((m) => m.interim);
      const sealedBody = lastInterim?.content ?? '';
      if (sealedBody) {
        const trimmedSealed = sealedBody.replace(/\n+$/u, '');
        const trimmedAccum = assistantStreamAccum.replace(/\n+$/u, '');
        const atBoundary = (text: string, prefix: string): boolean => {
          if (!text.startsWith(prefix)) return false;
          const next = text[prefix.length];
          return next === undefined || /\s/u.test(next);
        };
        if (atBoundary(assistantStreamAccum, sealedBody)) {
          sealedStreamOffset = sealedBody.length;
        } else if (trimmedSealed && atBoundary(assistantStreamAccum, trimmedSealed)) {
          sealedStreamOffset = trimmedSealed.length;
          if (assistantStreamAccum[sealedStreamOffset] === '\n') sealedStreamOffset += 1;
        } else if (
          sealedBody.startsWith(assistantStreamAccum) ||
          (trimmedSealed && trimmedSealed.startsWith(trimmedAccum) && trimmedAccum.length > 0)
        ) {
          // Chunked replay of the sealed body: suppress live until the prefix completes
          // or diverges past the sealed segment.
          return {
            ...state,
            assistantStreamAccum,
            sealedStreamOffset: 0,
            streamingText: '',
            activeTurnStatus: 'running',
          };
        }
      }
    }
    let live = stripLatestSealedInterimPrefix(
      assistantStreamAccum.slice(sealedStreamOffset),
      state.messages,
      state.streamSegmentId
    );
    live = stripOriaCoreStatusGlyphs(stripMediaDirectives(live)).cleaned;
    // Live body belongs in the segment array (event order). streamingText remains
    // for legacy consumers; the timeline maps turnSegments only.
    const turnSegments = live
      ? setOpenTextContent(state.turnSegments ?? emptyTurnSegments(), live, event.receivedAt)
      : (state.turnSegments ?? emptyTurnSegments());
    return {
      ...state,
      assistantStreamAccum,
      sealedStreamOffset,
      streamingText: live,
      activeTurnStatus: 'running',
      turnSegments,
    };
  }
  if (event.type === 'reasoning.available') {
    const raw = string(payload.text);
    if (!raw) {
      return {
        ...state,
        thinkingStartedAt: state.thinkingStartedAt ?? event.receivedAt,
        activeTurnStatus: 'running',
      };
    }
    const { cleaned } = stripOriaCoreStatusGlyphs(raw);
    if (!cleaned.trim()) {
      return {
        ...state,
        thinkingStartedAt: state.thinkingStartedAt ?? event.receivedAt,
        activeTurnStatus: 'running',
      };
    }
    const currentSegments = state.turnSegments ?? emptyTurnSegments();
    const turnSegments =
      currentSegments.length === 0
        ? appendThinkingDelta(currentSegments, cleaned, event.receivedAt)
        : applyReasoningAvailable(currentSegments, cleaned, event.receivedAt);
    return {
      ...state,
      thinkingText: flattenThinkingText(turnSegments) || state.thinkingText,
      turnSegments,
      thinkingStartedAt: state.thinkingStartedAt ?? event.receivedAt,
      activeTurnStatus: 'running',
    };
  }
  if (event.type === 'thinking.delta' || event.type === 'reasoning.delta') {
    const raw = string(payload.text);
    if (!raw) {
      // Empty thinking.delta still marks turn as thinking (header appears).
      return {
        ...state,
        thinkingStartedAt: state.thinkingStartedAt ?? event.receivedAt,
        activeTurnStatus: 'running',
      };
    }
    const { cleaned } = stripOriaCoreStatusGlyphs(raw);
    // Whitespace deltas are lexical bytes between tokens; only empty/glyph-only frames are omitted.
    if (!cleaned) {
      return {
        ...state,
        thinkingStartedAt: state.thinkingStartedAt ?? event.receivedAt,
        activeTurnStatus: 'running',
      };
    }
    const turnSegments = appendThinkingDelta(
      state.turnSegments ?? emptyTurnSegments(),
      cleaned,
      event.receivedAt
    );
    return {
      ...state,
      thinkingText: flattenThinkingText(turnSegments),
      turnSegments,
      thinkingStartedAt: state.thinkingStartedAt ?? event.receivedAt,
      activeTurnStatus: 'running',
    };
  }
  if (event.type === 'turn.complete' || event.type === 'turn.completed' || event.type === 'error') {
    // Gateways can emit a turn receipt after the message has already settled.
    if (state.activeTurnStatus !== 'running' && state.activeTurnStatus !== 'idle') return state;
    const reason = payload.status ?? payload.stop_reason ?? payload.stopReason;
    return projectOriaCoreActiveEvent(state, {
      ...event,
      type: 'message.complete',
      payload: {
        ...payload,
        status:
          event.type === 'error' || reason === 'error' || reason === 'failed'
            ? 'error'
            : reason === 'interrupted' || reason === 'cancelled' || reason === 'aborted'
              ? 'interrupted'
              : 'complete',
      },
    });
  }
  if (event.type === 'message.complete') {
    const tools = interruptOriaCoreTools(state.tools);
    const nativeStatus = payload.status;
    const status: 'complete' | 'interrupted' | 'error' =
      nativeStatus === 'interrupted'
        ? 'interrupted'
        : nativeStatus === 'error'
          ? 'error'
          : 'complete';
    // Keep provider diagnostics out of the transcript. Localize this safe
    // fallback at the projection boundary, just like a text-only replay.
    const rateLimited = isRateLimitNotice(payload);
    let finalText = rateLimited
      ? state.streamingText || rateLimitGuidance.en
      : stripOriaCoreStatusGlyphs(
          stripMediaDirectives(
            string(payload.text) || string(payload.rendered) || state.streamingText
          )
        ).cleaned;
    // History can already contain the committed answer when the live completion
    // arrives. Only settle the exact tail of this activation, never search prior
    // turns by text. Preserve its row id, reactions, chronology and tool cards.
    const tail = state.messages.at(-1);
    const settledInHistory =
      status === 'complete' &&
      tail?.role === 'assistant' &&
      tail.id === state.resumedReplyId &&
      (payload.row_id === undefined || payload.row_id === tail.rowId) &&
      !!finalText.trim() &&
      finalText.trim() === tail.content.trim();
    // Same-turn only: renumber final body against interim seals from this turn
    // (still flagged interim, or trailing assistants after the latest user).
    const sameTurnContext = sameTurnAssistantContext(state.messages);
    if (!settledInHistory && sameTurnContext) {
      finalText = continueOrderedListNumbering(sameTurnContext, finalText);
    }
    let finalizedSegments = sealOpenThinking(
      state.turnSegments ?? emptyTurnSegments(),
      event.receivedAt
    );
    // Ensure the settled assistant body is represented as a trailing text segment
    // when the turn ended on thinking/tools or the open text drifted from finalText.
    if (finalText.trim()) {
      const last = finalizedSegments[finalizedSegments.length - 1];
      if (!last || last.kind !== 'text' || last.interim) {
        finalizedSegments = setOpenTextContent(finalizedSegments, finalText, event.receivedAt);
      } else if (last.kind === 'text' && !last.interim && finalText.length >= last.text.length) {
        finalizedSegments = [...finalizedSegments.slice(0, -1), { ...last, text: finalText }];
      }
    }
    const thinkingSegments = finalizedSegments.filter((segment) => segment.kind === 'thinking');
    const elapsedMs =
      thinkingSegments.length > 0 && thinkingSegments.every((segment) => segment.elapsedMs != null)
        ? thinkingSegments.reduce((sum, segment) => sum + segment.elapsedMs!, 0)
        : undefined;
    const thinkingTextFlat = flattenThinkingText(finalizedSegments) || state.thinkingText;
    const thinking = thinkingTextFlat
      ? {
          text: thinkingTextFlat,
          ...(elapsedMs !== undefined ? { elapsedMs } : {}),
        }
      : undefined;

    // Settle/dedup: 若最后一个 assistant 气泡是 interim 且 final 文本与之
    // 连续（相同或任一方向前缀匹配），settle 到该 interim（清除 interim 标记，
    // 用 final 全文替换内容）而非新建气泡。对齐 Codex completeAssistantMessage
    // finalContinuesInterim (apps/desktop/src/app/session/hooks/use-message-stream/
    // index.ts L671-L707)。两条 settle 路径：
    //  • 前缀连续（flag-free）：只能属同一 message，message.start 重置也不影响。
    //  • interimBoundaryPending 且文本完全相同：兜底相同文本 settle。
    const prev = state.messages;
    const fallbackIndex = [...prev].reverse().findIndex((m) => m.role === 'assistant');
    let nextMessages: OriaCoreProjectedMessage[] = prev;
    let settledMessageId: string | null = null;

    if (fallbackIndex >= 0) {
      const index = prev.length - 1 - fallbackIndex;
      const existing = prev[index];
      const existingText = existing.content.trim();
      const finalContinuesInterim = Boolean(
        existing.interim &&
        finalText &&
        existingText &&
        (finalText === existingText ||
          finalText.startsWith(existingText) ||
          existingText.startsWith(finalText))
      );
      const sameTextSettle = Boolean(
        state.interimBoundaryPending && existing.interim && finalText && existingText === finalText
      );

      if (settledInHistory) {
        nextMessages = [...prev.slice(0, index), { ...existing, status }];
        settledMessageId = existing.id;
      } else if (finalContinuesInterim || sameTextSettle) {
        // Settle the final response onto the interim bubble: clear `interim`
        // so it regains the action footer, replace content with full final.
        nextMessages = prev.map((m, i) =>
          i === index
            ? {
                ...m,
                content: finalText,
                interim: false,
                status,
                ...(thinking ? { thinking } : {}),
              }
            : m
        );
        settledMessageId = prev[index].id;
      } else if (!finalText && existing.interim && state.interimBoundaryPending) {
        // Empty final payload (text/rendered/streamingText all blank, e.g. a
        // verify-on-stop that emitted no new text) but an interim bubble was
        // sealed this turn: promote it to final (clear `interim`, keep its
        // content) instead of leaving it without an action footer. Gated on
        // !finalText so a genuinely distinct final still gets its own bubble.
        // 对齐 Codex "don't wipe visible text" + completeAssistantMessage
        // pending settle.
        nextMessages = prev.map((m, i) =>
          i === index
            ? {
                ...m,
                interim: false,
                status,
                ...(thinking ? { thinking } : {}),
              }
            : m
        );
        settledMessageId = prev[index].id;
      } else if (
        finalText ||
        state.thinkingText ||
        finalizedSegments.some((segment) => segment.kind === 'tools')
      ) {
        // Distinct final reply — append its own bubble.
        const message: OriaCoreProjectedMessage = {
          id: `oria-core-${event.receivedAt}-${state.messages.length}`,
          role: 'assistant',
          content: finalText,
          status,
          timestamp: new Date(event.receivedAt).toISOString(),
          ...(thinking ? { thinking } : {}),
        };
        nextMessages = [...prev, message];
        settledMessageId = message.id;
      }
    } else if (
      finalText ||
      state.thinkingText ||
      finalizedSegments.some((segment) => segment.kind === 'tools')
    ) {
      const message: OriaCoreProjectedMessage = {
        id: `oria-core-${event.receivedAt}-${state.messages.length}`,
        role: 'assistant',
        content: finalText,
        status,
        timestamp: new Date(event.receivedAt).toISOString(),
        ...(thinking ? { thinking } : {}),
      };
      nextMessages = [...prev, message];
      settledMessageId = message.id;
    }

    const metadata = record(payload.metadata);
    if (settledMessageId && Object.keys(metadata).length > 0) {
      nextMessages = nextMessages.map((message) =>
        message.id === settledMessageId
          ? { ...message, metadata: { ...message.metadata, ...metadata } }
          : message
      );
    }

    // Stamp chronological segments onto the settled/final assistant for hydrate.
    if (!settledInHistory && finalizedSegments.length > 0) {
      const stampIdx = settledMessageId
        ? nextMessages.findIndex((m) => m.id === settledMessageId)
        : [...nextMessages].reverse().findIndex((m) => m.role === 'assistant' && !m.interim);
      const absIdx = settledMessageId
        ? stampIdx
        : stampIdx >= 0
          ? nextMessages.length - 1 - stampIdx
          : -1;
      if (absIdx >= 0) {
        nextMessages = [...nextMessages];
        nextMessages[absIdx] = {
          ...nextMessages[absIdx],
          turnSegments: finalizedSegments,
          runBlocks: buildOriaCoreActivitySnapshot(
            event.session_id,
            tools.filter((tool) =>
              finalizedSegments.some(
                (segment) => segment.kind === 'tools' && segment.toolIds.includes(tool.id)
              )
            ),
            []
          ).runBlocks,
          ...(thinking ? { thinking } : {}),
        };
      }
    }
    return {
      ...state,
      messages: nextMessages,
      resumedReplyId: undefined,
      tools,
      streamingText: '',
      assistantStreamAccum: '',
      sealedStreamOffset: 0,
      streamSegmentId: 0,
      thinkingText: '',
      thinkingStartedAt: null,
      pendingPrompt: null,
      activeTurnStatus: status,
      interimBoundaryPending: false,
      turnSegments: emptyTurnSegments(),
      subagentActivity: settledMessageId
        ? closeOriaCoreSubagentActivity(state.subagentActivity, settledMessageId)
        : interruptOriaCoreSubagentActivity(state.subagentActivity),
    };
  }
  if (event.type.startsWith('subagent.')) {
    const subagentActivity = projectOriaCoreSubagentActivity(state.subagentActivity, event);
    return subagentActivity === state.subagentActivity ? state : { ...state, subagentActivity };
  }
  return state;
}
