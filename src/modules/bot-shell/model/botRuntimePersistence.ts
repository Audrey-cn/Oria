import {
  isRateLimitNotice,
  rateLimitGuidance,
} from '../../../shared/lib/oria-core/gatewayTurnErrors';
import {
  botEventTurn,
  startBotStreamDraft,
  advanceBotReplay,
  botToolArtifacts,
  retireBotTurn,
  routeBotTurnEvent,
  type BotReplayState,
} from './botTurnEvents';
import {
  emptyBotInteractiveRuntime,
  parseBotDelegationNotices,
  reduceBotInteractiveEvent,
  type BotDelegationNotice,
  type BotInteractiveRuntimeState,
} from './botInteractiveCards';
import { reduceBotActiveTools } from './botMotion';
import {
  botDraftMessage,
  clearBotStreamDraft,
  interruptBotStream,
  recoverBotCompletion,
  reduceBotStreamDraft,
  reduceBotToolSteps,
  upsertBotStreamMessage,
  type BotStreamDraft,
} from './botTimeline';
import type { BotHostEvent, BotMessage, BotThread } from './types';

type BotLiveThread = Pick<
  BotThread,
  | 'running'
  | 'activeToolIds'
  | 'activeToolLabel'
  | 'settledProcessMessages'
  | 'messages'
  | 'interruptedTurn'
> &
  Partial<Pick<BotThread, 'error'>> &
  BotStreamDraft;
interface BotRuntimeState {
  thread: BotLiveThread;
  interactiveState: BotInteractiveRuntimeState;
}

// Renderer-lifetime state only. Oria Core remains the source of durable conversation history.
const sessions = new Map<string, BotRuntimeState>();
const toolLabels = new Map<string, Record<string, string>>();
const sessionMetadata = new Map<
  string,
  { updatedAt: number; profile?: string | null; replay?: BotReplayState }
>();

// Keep the same cursor across React lifetimes, and evict it with the session.
export function routeBotRuntimeEvent(
  id: string,
  thread: BotLiveThread,
  event: BotHostEvent,
  payload: Record<string, unknown>
) {
  if (!sessionMetadata.has(id)) {
    touchSession(id);
    pruneBotRuntimePersistence();
  }
  const metadata = sessionMetadata.get(id)!;
  const state = (metadata.replay ??= {});
  const replay = advanceBotReplay(state, event);
  if (event.type === 'session.replay_gap' && typeof payload.running === 'boolean') {
    return {
      target: 'recovered' as const,
      gap: true,
      recovered: {
        ...clearBotStreamDraft(),
        running: payload.running,
        activeToolIds: [],
        activeToolLabel: undefined,
      },
    };
  }
  if (replay === 'duplicate' || event.type === 'session.replay_gap')
    return { target: 'ignore' as const, gap: replay === 'gap', messages: undefined };
  if (
    event.type === 'message.delta' &&
    payload.recovered_prefix === true &&
    typeof payload.text === 'string'
  ) {
    const interrupted = thread.interruptedTurn;
    // An interruption retires the old turn to fence late callbacks. Only
    // the host's revalidated running prefix may reopen that exact turn.
    const turn = botEventTurn(payload);
    if (turn && state.retiredTurns?.includes(turn)) {
      state.retiredTurns = state.retiredTurns.filter((id) => id !== turn);
    }
    return {
      target: 'recovered' as const,
      gap: false,
      recovered: {
        ...reduceBotStreamDraft(clearBotStreamDraft(), event.type, payload),
        running: true,
        messages: interrupted
          ? thread.messages.filter((row) => row.id !== interrupted.reply.id)
          : thread.messages,
        interruptedTurn: undefined,
        error: interrupted && thread.error === interrupted.notice ? null : (thread.error ?? null),
      },
    };
  }
  const route = routeBotTurnEvent(state, thread, event.type, payload);
  if (event.type === 'message.complete' && thread.interruptedTurn) {
    const recovered = recoverBotCompletion(thread, payload);
    if (recovered) return { target: 'recovered' as const, gap: replay === 'gap', recovered };
  }
  return { ...route, gap: replay === 'gap' };
}

export function resetBotReplayCursor(sessionId?: string) {
  for (const [id, metadata] of sessionMetadata) {
    if (sessionId && id !== sessionId) continue;
    if (metadata.replay) {
      metadata.replay.cursor = undefined;
      metadata.replay.retiredEpochs = undefined;
    }
  }
}
const retainedSubscriptions = new Set<() => void>();
const emptyRuntime = (): BotRuntimeState => ({
  thread: { running: false, activeToolIds: [], draft: '', messages: [] },
  interactiveState: emptyBotInteractiveRuntime(),
});

export function readBotRuntimePersistence(): Record<string, BotRuntimeState> {
  pruneBotRuntimePersistence();
  return Object.fromEntries(sessions);
}

/** Explicit deletion hooks: callers should supply the profile when persisting a session. */
export function forgetBotRuntimeSession(sessionId: string): void {
  sessions.delete(sessionId);
  toolLabels.delete(sessionId);
  sessionMetadata.delete(sessionId);
}

export function forgetBotRuntimeProfile(profile: string | null): void {
  for (const [id, metadata] of sessionMetadata)
    if (metadata.profile === profile) forgetBotRuntimeSession(id);
}

function touchSession(sessionId: string, profile?: string | null): void {
  const metadata = sessionMetadata.get(sessionId);
  // Map order breaks timestamp ties without evicting the newest writer.
  sessionMetadata.delete(sessionId);
  sessionMetadata.set(sessionId, {
    ...metadata,
    updatedAt: Date.now(),
    ...(profile !== undefined ? { profile } : {}),
  });
}

function pruneBotRuntimePersistence(): void {
  const inactive: string[] = [];
  for (const [id, metadata] of sessionMetadata) {
    const state = sessions.get(id);
    if (
      state &&
      (state.thread.running ||
        state.thread.activeToolIds?.length ||
        state.interactiveState.pendingPrompt ||
        state.interactiveState.pendingApprovals.length ||
        state.interactiveState.tasks.some((task) =>
          ['running', 'dispatched'].includes(task.value.status)
        ))
    )
      continue;
    if (Date.now() - metadata.updatedAt > 24 * 60 * 60 * 1000) forgetBotRuntimeSession(id);
    else inactive.push(id);
  }
  for (const id of inactive.slice(0, -200)) forgetBotRuntimeSession(id);
}

export function persistBotRuntimeThread(
  sessionId: string,
  thread: BotLiveThread & Partial<Pick<BotThread, 'messages'>>,
  profile?: string | null
): void {
  const previous = sessions.get(sessionId) ?? emptyRuntime();
  const previousTurn = previous.thread.draftTurnId;
  if (previousTurn && (thread.draftTurnId !== previousTurn || !thread.running)) {
    const metadata = sessionMetadata.get(sessionId);
    if (metadata) retireBotTurn((metadata.replay ??= {}), previousTurn);
  }
  const process = new Map(
    [
      ...(previous.thread.settledProcessMessages ?? []),
      ...(thread.settledProcessMessages ?? []),
      ...(thread.messages ?? []),
    ]
      .filter(
        (message) =>
          message.role === 'assistant' && (message.reasoning || message.toolSteps?.length)
      )
      .map((message) => [
        message.messageUid ??
          (message.turnId && message.segment !== undefined
            ? `${message.turnId}:${message.segment}`
            : message.id),
        message,
      ])
  );
  sessions.set(sessionId, {
    ...previous,
    thread: {
      running: thread.running,
      ...(thread.interruptedTurn
        ? { interruptedTurn: thread.interruptedTurn, error: thread.error }
        : {}),
      messages: thread.messages ?? previous.thread.messages,
      activeToolIds: thread.activeToolIds,
      activeToolLabel: thread.activeToolLabel,
      draft: thread.draft,
      draftArtifactPaths: thread.draftArtifactPaths,
      draftTurnId: thread.draftTurnId,
      draftSegment: thread.draftSegment,
      draftMessageUid: thread.draftMessageUid,
      draftAbsorbedMessageUids: thread.draftAbsorbedMessageUids,
      draftOffset: thread.draftOffset,
      draftChunks: thread.draftChunks,
      draftReasoning: thread.draftReasoning,
      draftToolSteps: thread.draftToolSteps,
      settledProcessMessages: [...process.values()].slice(-40),
    },
  });
  const active = new Set(thread.activeToolIds);
  toolLabels.set(
    sessionId,
    Object.fromEntries(
      Object.entries(toolLabels.get(sessionId) ?? {}).filter(([id]) => active.has(id))
    )
  );
  touchSession(sessionId, profile);
  pruneBotRuntimePersistence();
}

export function persistBotRuntimeInteractive(
  sessionId: string,
  interactiveState: BotInteractiveRuntimeState,
  profile?: string | null
): void {
  sessions.set(sessionId, { ...(sessions.get(sessionId) ?? emptyRuntime()), interactiveState });
  touchSession(sessionId, profile);
  pruneBotRuntimePersistence();
}

/** Keep labels per tool so completing one concurrent tool leaves the right activity. */
export function updateBotRuntimeToolLabel(
  sessionId: string,
  activeToolIds: readonly string[],
  type: string,
  payload: Record<string, unknown>
): string | undefined {
  const labels = { ...toolLabels.get(sessionId) };
  const id = typeof payload.tool_id === 'string' ? payload.tool_id.trim() : '';
  if (type === 'tool.start' && id && activeToolIds.includes(id)) {
    const name = payload.name ?? payload.tool_name ?? payload.toolName;
    labels[id] = name === 'message_agent' || name === 'delegate_task' ? 'collaborating' : 'working';
  }
  const next = Object.fromEntries(activeToolIds.map((id) => [id, labels[id] ?? 'working']));
  toolLabels.set(sessionId, next);
  touchSession(sessionId);
  pruneBotRuntimePersistence();
  return activeToolIds.length
    ? Object.values(next).includes('collaborating')
      ? 'collaborating'
      : 'working'
    : undefined;
}

export function botCompletionNotice(type: string, payload: Record<string, unknown>) {
  if (
    type !== 'message.start' ||
    !['process_complete', 'async_delegation_complete'].includes(String(payload.display_kind)) ||
    typeof payload.display_text !== 'string' ||
    !payload.display_text.trim()
  )
    return null;
  const raw = typeof payload.text === 'string' ? payload.text : '';
  const results: ({ id: string; text: string; preview: string } & Partial<BotDelegationNotice>)[] =
    [];
  const replies: string[] = [];
  if (payload.display_kind === 'process_complete') {
    // Oria Core' admission_display carries the process identities in the formatted model text.
    for (const match of raw.matchAll(
      /\[IMPORTANT: Background process (\S+) [^\n]*\n[\s\S]*?\nOutput:\n([\s\S]*?)\](?=\s*(?:\[IMPORTANT:|$))/g
    )) {
      let preview = match[2];
      try {
        const result = JSON.parse(match[2]);
        if (typeof result?.reply === 'string' && result.reply.trim()) {
          preview = result.reply;
          replies.push(result.reply);
        } else if (typeof result?.error === 'string') preview = result.error;
      } catch {
        /* Ordinary process output is already available in its recovery card. */
      }
      results.push({ id: match[1], text: match[2], preview });
    }
  } else {
    for (const notice of parseBotDelegationNotices(raw))
      results.push({
        ...notice,
        id: notice.delegationId,
        // The live caller forwards only id/text. Preserve each indexed outcome
        // in that existing transport instead of replaying the entire batch N times.
        text:
          notice.taskIndex === undefined
            ? raw
            : JSON.stringify({
                delegation_id: notice.delegationId,
                task_index: notice.taskIndex,
                task_count: notice.taskCount,
                status: notice.status,
                error: notice.error,
                goal: notice.title,
                summary: notice.text,
              }),
        preview: payload.display_text,
      });
  }
  return { raw, results, text: [payload.display_text, ...replies].join('\n\n') };
}

/** The existing stream stays attached while Bots is hidden, without updating unmounted React state. */
export function retainBotRuntimeSubscription(unsubscribe: (() => void) | undefined): void {
  if (unsubscribe) retainedSubscriptions.add(unsubscribe);
}

export function releaseBotRuntimeSubscriptions(): void {
  retainedSubscriptions.forEach((unsubscribe) => unsubscribe());
  retainedSubscriptions.clear();
}

export function persistDetachedBotRuntimeEvent(
  event: BotHostEvent,
  live = true,
  interactive = true
): boolean {
  if (live && event.type === 'host.runtime-exit') {
    resetBotReplayCursor(event.session_id);
    for (const [id, state] of sessions) {
      if (event.session_id && event.session_id !== id) continue;
      if (state.thread.running)
        persistBotRuntimeThread(id, {
          ...state.thread,
          ...interruptBotStream(state.thread, null),
        });
    }
    return false;
  }
  const id = event.session_id;
  if (!id) return false;
  const payload: Record<string, unknown> =
    event.payload && typeof event.payload === 'object'
      ? (event.payload as Record<string, unknown>)
      : {};
  if (
    (payload.session_id !== undefined && payload.session_id !== id) ||
    (payload.sessionId !== undefined && payload.sessionId !== id)
  )
    return false;
  const previous = sessions.get(id) ?? emptyRuntime();
  const thread = previous.thread;
  const route = live ? routeBotRuntimeEvent(id, thread, event, payload) : undefined;
  if (route?.target === 'ignore') return false;
  if (route?.target === 'recovered') {
    persistBotRuntimeThread(id, { ...thread, ...route.recovered });
    return false;
  }
  if (route?.target === 'history') {
    if (route.messages) persistBotRuntimeThread(id, { ...thread, messages: route.messages });
    return false;
  }
  if (interactive) {
    let next = reduceBotInteractiveEvent(previous.interactiveState, id, event.type, payload);
    for (const result of botCompletionNotice(event.type, payload)?.results ?? [])
      next = reduceBotInteractiveEvent(next, id, 'background.complete', {
        task_id: result.id,
        text: result.text,
      });
    if (next !== previous.interactiveState) persistBotRuntimeInteractive(id, next);
  }
  if (!live || route?.target === 'interactive') return false;
  if (['tool.start', 'tool.progress', 'tool.complete'].includes(event.type)) {
    const activeToolIds = reduceBotActiveTools(thread.activeToolIds, event.type, payload);
    const paths = botToolArtifacts(event.type, payload);
    persistBotRuntimeThread(id, {
      ...thread,
      draftTurnId: thread.draftTurnId ?? botEventTurn(payload),
      running: true,
      activeToolIds,
      draftToolSteps: reduceBotToolSteps(thread.draftToolSteps, event.type, payload),
      activeToolLabel: updateBotRuntimeToolLabel(id, activeToolIds, event.type, payload),
      draftArtifactPaths: [...new Set([...(thread.draftArtifactPaths ?? []), ...paths])],
    });
  } else if (event.type === 'message.start') {
    persistBotRuntimeThread(id, {
      ...startBotStreamDraft(thread, payload),
      running: true,
    });
  } else if (
    ['message.delta', 'reasoning.delta', 'thinking.delta', 'reasoning.available'].includes(
      event.type
    )
  ) {
    persistBotRuntimeThread(id, {
      ...reduceBotStreamDraft(thread, event.type, payload),
      running: true,
    });
  } else if (event.type === 'message.interim') {
    const stream = reduceBotStreamDraft(thread, event.type, payload);
    if (stream === thread) return false;
    persistBotRuntimeThread(id, {
      ...stream,
      draft: '',
      draftChunks: [],
      draftReasoning: '',
      draftToolSteps: [],
      draftArtifactPaths: [],
      messages: upsertBotStreamMessage(thread.messages, {
        id: `process:${stream.draftTurnId ?? event.receivedAt}:${stream.draftSegment ?? 0}`,
        role: 'assistant',
        text: typeof payload.text === 'string' && payload.text ? payload.text : stream.draft,
        ...botDraftMessage(stream),
        artifactPaths: stream.draftArtifactPaths,
      }),
    });
  } else if (
    [
      'message.complete',
      'error',
      'turn.error',
      'turn.failed',
      'turn.completed',
      'turn.interrupted',
    ].includes(event.type)
  ) {
    const stream =
      event.type === 'message.complete'
        ? reduceBotStreamDraft(thread, event.type, payload)
        : thread;
    if (event.type === 'message.complete' && stream === thread) return false;
    const completed: BotMessage | undefined =
      event.type === 'message.complete'
        ? {
            id: `process:${stream.draftTurnId ?? event.receivedAt}:${stream.draftSegment ?? 0}`,
            role: 'assistant',
            text: isRateLimitNotice(payload)
              ? stream.draft || rateLimitGuidance.en
              : typeof payload.text === 'string' && payload.text
                ? payload.text
                : typeof payload.rendered === 'string'
                  ? payload.rendered
                  : stream.draft,
            ...botDraftMessage(stream),
            artifactPaths: stream.draftArtifactPaths,
          }
        : undefined;
    persistBotRuntimeThread(id, {
      ...thread,
      running: false,
      activeToolIds: [],
      activeToolLabel: undefined,
      ...(event.type === 'message.complete' ? clearBotStreamDraft() : {}),
      ...(completed ? { messages: upsertBotStreamMessage(thread.messages, completed) } : {}),
    });
  }
  return true;
}

export function resetBotRuntimePersistence(): void {
  releaseBotRuntimeSubscriptions();
  sessions.clear();
  toolLabels.clear();
  sessionMetadata.clear();
}
