import { isRateLimitNotice } from '../../../shared/lib/oria-core/gatewayTurnErrors';
import { useCallback, useEffect, type Dispatch, type RefObject, type SetStateAction } from 'react';
import {
  completeBotPermissionSession,
  forgetBotPermissionSession,
} from '../model/botPermissionRuntime';
import { formatBotTurnError, formatBotUserError } from '../model/botErrorFormatting';
import { botEventTurn, botToolArtifacts, startBotStreamDraft } from '../model/botTurnEvents';
import {
  botProfileKey,
  isBotDigest,
  isBotGroup,
  linkedBotProfileSessions,
  projectBotCards,
} from '../model/botProjection';
import type { botStrings } from '../model/strings';
import { createBotStreamBatcher } from './useBotStreamBatcher';
import {
  botDraftMessage,
  clearBotStreamDraft,
  interruptBotStream,
  reduceBotStreamDraft,
  reduceBotToolSteps,
  upsertBotStreamMessage,
} from '../model/botTimeline';
import { reduceBotActiveTools } from '../model/botMotion';
import type { BotInteractiveRuntimeState } from '../model/botInteractiveCards';
import {
  readBotRuntimePersistence,
  routeBotRuntimeEvent,
  resetBotReplayCursor,
  releaseBotRuntimeSubscriptions,
  retainBotRuntimeSubscription,
  updateBotRuntimeToolLabel,
} from '../model/botRuntimePersistence';
import type {
  BotOriaCoreApi,
  BotLanguage,
  BotProfile,
  BotSession,
  BotSessionClaim,
  BotThread,
  BotHostEvent,
} from '../model/types';
import {
  botPreviewText,
  emptyThread,
  hasLiveBotRuntimeWork,
  interruptDelegations,
  isReconnectingExit,
  persistDetachedEvent,
  record,
} from './botShellRuntimeHelpers';
import type { BotShellController } from './botShellTypes';

interface BotRuntimeStreamOptions {
  api: BotOriaCoreApi | undefined;
  runtime: ElectronAPI['oriaCoreRuntime'] | undefined;
  mounted: RefObject<boolean>;
  lifetime: RefObject<number>;
  current: (epoch: number) => boolean;
  languageRef: RefObject<BotLanguage>;
  stringsRef: RefObject<ReturnType<typeof botStrings>>;
  sessionsRef: RefObject<BotSession[]>;
  profilesRef: RefObject<BotProfile[]>;
  threadsRef: RefObject<Record<string, BotThread>>;
  refreshGeneration: RefObject<number>;
  setSessions: Dispatch<SetStateAction<BotSession[]>>;
  updateThread: (id: string, update: (thread: BotThread) => BotThread) => void;
  refresh: BotShellController['refresh'];
  invalidateInfo: (profile?: string | null) => void;
  runningWrites: RefObject<Record<string, number>>;
  counter: RefObject<number>;
  runtimeExitGeneration: RefObject<number>;
  interactiveRef: RefObject<Record<string, BotInteractiveRuntimeState>>;
  setThreads: Dispatch<SetStateAction<Record<string, BotThread>>>;
  setInteractiveBySession: Dispatch<SetStateAction<Record<string, BotInteractiveRuntimeState>>>;
  setStreamError: Dispatch<SetStateAction<string | null>>;
  historyReads: RefObject<Map<string, number>>;
  sessionClaims: RefObject<Map<string, BotSessionClaim>>;
  retrySubscription: RefObject<(() => void) | null>;
  streamAvailable: RefObject<boolean>;
  replayEvent: RefObject<((event: BotHostEvent) => void) | null>;
  pendingEvents: RefObject<BotHostEvent[]>;
  handleInteractiveEvent: (event: BotHostEvent) => void;
  updateInteractive: (id: string, next: BotInteractiveRuntimeState) => void;
  invalidateHistory: (id: string, reload?: boolean) => void;
  loadHistory: (id: string, activate?: boolean) => Promise<void>;
  markBotActivity: (key: string, preview?: string, timestamp?: string) => void;
}

export function useBotRuntimeStream({
  api,
  runtime,
  mounted,
  lifetime,
  current,
  languageRef,
  stringsRef,
  sessionsRef,
  profilesRef,
  threadsRef,
  refreshGeneration,
  setSessions,
  updateThread,
  refresh,
  invalidateInfo,
  runningWrites,
  counter,
  runtimeExitGeneration,
  interactiveRef,
  setThreads,
  setInteractiveBySession,
  setStreamError,
  historyReads,
  sessionClaims,
  retrySubscription,
  streamAvailable,
  replayEvent,
  pendingEvents,
  handleInteractiveEvent,
  updateInteractive,
  invalidateHistory,
  loadHistory,
  markBotActivity,
}: BotRuntimeStreamOptions) {
  const handleRuntimeExit = useCallback(
    (sessionId?: string, reconnecting = false) => {
      resetBotReplayCursor(sessionId);
      forgetBotPermissionSession(sessionId);
      if (!sessionId) runtimeExitGeneration.current += 1;
      for (const id of Object.keys(threadsRef.current)) {
        if (id.startsWith('cli-bot:') || (sessionId && id !== sessionId)) continue;
        // Losing a transport interrupts live work, not every cached conversation.
        // A scoped exit may already have settled the turn before the status broadcast.
        const active = threadsRef.current[id];
        if (!active.running && (reconnecting || !active.interruptedTurn?.reconnecting)) continue;
        updateThread(id, (thread) => ({
          ...thread,
          ...interruptBotStream(thread, stringsRef.current.runtimeEnded, reconnecting),
        }));
      }
      if (reconnecting) return;
      for (const [id, state] of Object.entries(interactiveRef.current)) {
        if (sessionId && id !== sessionId) continue;
        const next = interruptDelegations(state, stringsRef.current.runtimeEnded);
        if (next !== state) updateInteractive(id, next);
      }
    },
    [interactiveRef, runtimeExitGeneration, stringsRef, threadsRef, updateInteractive, updateThread]
  );

  useEffect(() => {
    releaseBotRuntimeSubscriptions();
    // Include events received between this render's snapshot and the effect taking ownership.
    const savedRuntime = readBotRuntimePersistence();
    for (const [id, state] of Object.entries(savedRuntime)) {
      threadsRef.current = {
        ...threadsRef.current,
        [id]: { ...emptyThread(), ...threadsRef.current[id], ...state.thread },
      };
      interactiveRef.current = { ...interactiveRef.current, [id]: state.interactiveState };
    }
    setThreads(threadsRef.current);
    setInteractiveBySession(interactiveRef.current);
    mounted.current = true;
    lifetime.current += 1;
    const epoch = lifetime.current;
    const reads = historyReads.current;
    const claims = sessionClaims.current;
    let unsubscribe: (() => void) | undefined;
    const useFrameBatching =
      typeof import.meta !== 'undefined' &&
      !(import.meta as unknown as { env?: { VITEST?: unknown; MODE?: string } }).env?.VITEST &&
      (import.meta as unknown as { env?: { MODE?: string } }).env?.MODE !== 'test';
    const subscribe = () => {
      streamAvailable.current = false;
      try {
        unsubscribe?.();
        unsubscribe = undefined;
        let processEventRef: ((event: BotHostEvent) => void) | null = null;
        const deltaBatcher = useFrameBatching
          ? createBotStreamBatcher<BotHostEvent>((events) => {
              for (const item of events) processEventRef?.(item);
            })
          : null;
        const receive = (event: BotHostEvent) => {
          if (
            deltaBatcher &&
            (event.type === 'message.delta' ||
              event.type === 'reasoning.delta' ||
              event.type === 'thinking.delta')
          ) {
            deltaBatcher.enqueue(event);
            return;
          }
          deltaBatcher?.flushNow();
          processEvent(event);
        };
        const processEvent = (event: BotHostEvent) => {
          if (!current(epoch)) {
            persistDetachedEvent(
              event,
              true,
              !runtime?.onEvent || runtime === api,
              stringsRef.current.runtimeEnded
            );
            return;
          }
          if (event.type === 'host.runtime-exit') {
            handleRuntimeExit(event.session_id, isReconnectingExit(event));
            return;
          }
          const id = event.session_id;
          // An unscoped completion can signal a catalog change, but owns no thread.
          if (!id) {
            if (event.type === 'message.complete') void refresh({ silent: true });
            return;
          }
          const payload = record(event.payload);
          if (
            (payload.session_id !== undefined && payload.session_id !== id) ||
            (payload.sessionId !== undefined && payload.sessionId !== id)
          )
            return;
          if (!sessionsRef.current.some((session) => session.sessionId === id)) {
            // First delivery can create the target's Bot Chat before the list RPC returns.
            pendingEvents.current = [...pendingEvents.current.slice(-99), event];
            void refresh({ silent: true });
            return;
          }
          // Consume sequence numbers only after discovery. A queued event is delivered again.
          const route = routeBotRuntimeEvent(
            id,
            threadsRef.current[id] ?? emptyThread(),
            event,
            payload
          );
          if (route.gap) {
            invalidateHistory(id);
            void loadHistory(id);
          }
          if (route.target === 'ignore') return;
          if (route.target === 'recovered') {
            runningWrites.current[id] = (runningWrites.current[id] ?? 0) + 1;
            updateThread(id, (thread) => ({
              ...thread,
              ...route.recovered,
              // A recovered draft and run snapshot belong to the same history
              // read. Only a real completion may supersede that read.
              revision: thread.revision + Number(event.type === 'message.complete'),
            }));
            if (!route.gap && event.type === 'message.complete') invalidateHistory(id);
            return;
          }
          if (route.target === 'history') {
            const messages = route.messages;
            if (messages) updateThread(id, (thread) => ({ ...thread, messages }));
            else if (!route.gap) invalidateHistory(id);
            return;
          }
          if (route.target === 'interactive') {
            if (!runtime?.onEvent || runtime === api) handleInteractiveEvent(event);
            return;
          }
          if (event.type === 'message.complete') void refresh({ silent: true });
          if (
            event.type === 'message.start' ||
            (!threadsRef.current[id]?.running &&
              [
                'message.delta',
                'message.interim',
                'reasoning.delta',
                'thinking.delta',
                'tool.start',
              ].includes(event.type))
          ) {
            // First hydration may still supply earlier context for a live turn. Once loaded,
            // a snapshot from before this turn must no longer replace its conversation.
            if (threadsRef.current[id]?.loaded) invalidateHistory(id, false);
            const session = sessionsRef.current.find((session) => session.sessionId === id);
            if (session) invalidateInfo(session.profile);
          }
          if (
            [
              'message.start',
              'message.delta',
              'reasoning.delta',
              'thinking.delta',
              'reasoning.available',
              'message.interim',
              'message.complete',
              'tool.start',
              'tool.progress',
              'tool.complete',
              'error',
              'turn.error',
              'turn.failed',
              'turn.completed',
              'turn.interrupted',
            ].includes(event.type)
          )
            runningWrites.current[id] = (runningWrites.current[id] ?? 0) + 1;
          if (!runtime?.onEvent || runtime === api) handleInteractiveEvent(event);
          // The alert carries the recovery advice. Never paint the provider
          // dump as a second answer while waiting for durable history.
          const rateLimitNotice = event.type === 'message.complete' && isRateLimitNotice(payload);
          const text = !rateLimitNotice && typeof payload.text === 'string' ? payload.text : '';
          const timestamp = new Date(event.receivedAt).toISOString();
          if (
            ['error', 'turn.error', 'turn.failed', 'turn.completed', 'turn.interrupted'].includes(
              event.type
            )
          ) {
            const failed = ['error', 'turn.error', 'turn.failed'].includes(event.type);
            updateThread(id, (thread) => ({
              ...thread,
              running: false,
              activeToolIds: [],
              error: failed ? formatBotTurnError(payload, languageRef.current) : thread.error,
            }));
            if (!failed) invalidateHistory(id);
            const session = sessionsRef.current.find((session) => session.sessionId === id);
            if (session) invalidateInfo(session.profile);
            return;
          }
          if (['reasoning.delta', 'thinking.delta', 'reasoning.available'].includes(event.type)) {
            updateThread(id, (thread) => ({
              ...reduceBotStreamDraft(thread, event.type, payload),
              revision: thread.revision + 1,
              running: true,
            }));
            return;
          }
          if (['tool.start', 'tool.progress', 'tool.complete'].includes(event.type)) {
            const paths = botToolArtifacts(event.type, payload);
            updateThread(id, (thread) => {
              const activeToolIds = reduceBotActiveTools(thread.activeToolIds, event.type, payload);
              return {
                ...thread,
                draftTurnId: thread.draftTurnId ?? botEventTurn(payload),
                activeToolIds,
                running: true,
                draftToolSteps: reduceBotToolSteps(thread.draftToolSteps, event.type, payload),
                activeToolLabel: updateBotRuntimeToolLabel(id, activeToolIds, event.type, payload),
                ...(event.type === 'tool.start' &&
                typeof payload.tool_id === 'string' &&
                payload.tool_id.trim()
                  ? { running: true, error: null }
                  : {}),
                draftArtifactPaths: [...new Set([...(thread.draftArtifactPaths ?? []), ...paths])],
              };
            });
            return;
          }
          if (event.type === 'session.title' && typeof payload.title === 'string') {
            sessionsRef.current = sessionsRef.current.map((session) =>
              session.sessionId === id ? { ...session, title: payload.title as string } : session
            );
            setSessions(sessionsRef.current);
            return;
          }
          if (
            ['message.start', 'message.delta', 'message.interim', 'message.complete'].includes(
              event.type
            )
          ) {
            updateThread(id, (thread) => {
              const stream =
                event.type === 'message.start'
                  ? startBotStreamDraft(thread, payload)
                  : reduceBotStreamDraft(thread, event.type, payload);
              if (stream === thread) {
                if (event.type !== 'message.interim') return thread;
                const replay = reduceBotStreamDraft(clearBotStreamDraft(), event.type, payload);
                return {
                  ...thread,
                  messages: upsertBotStreamMessage(thread.messages, {
                    id: `event:${++counter.current}`,
                    role: 'assistant',
                    text,
                    timestamp,
                    ...botDraftMessage(replay),
                  }),
                };
              }
              const next = { ...stream, revision: thread.revision + 1, error: null };
              if (event.type === 'message.start') return { ...next, running: true };
              if (event.type === 'message.delta') return { ...next, running: true };
              const finalText =
                event.type === 'message.interim'
                  ? text || stream.draft
                  : text ||
                    (!rateLimitNotice && typeof payload.rendered === 'string'
                      ? payload.rendered
                      : stream.draft);
              const digest = isBotDigest({
                source: typeof payload.source === 'string' ? payload.source : undefined,
                kind: typeof payload.kind === 'string' ? payload.kind : undefined,
              });
              const messages =
                finalText.trim() ||
                stream.draftArtifactPaths?.length ||
                stream.draftReasoning ||
                stream.draftToolSteps?.length
                  ? upsertBotStreamMessage(thread.messages, {
                      id: `event:${++counter.current}`,
                      role: 'assistant',
                      text: finalText,
                      timestamp,
                      ...botDraftMessage(stream),
                      artifactPaths: stream.draftArtifactPaths,
                      kind: digest ? 'digest' : 'chat',
                      ...(digest ? { digestSource: 'routine' as const } : {}),
                    })
                  : thread.messages;
              if (event.type === 'message.interim')
                return {
                  ...next,
                  draft: '',
                  draftChunks: [],
                  draftToolSteps: [],
                  draftArtifactPaths: [],
                  draftReasoning: '',
                  messages,
                };
              return {
                ...next,
                ...clearBotStreamDraft(),
                running: false,
                activeToolIds: [],
                messages,
                error:
                  payload.status === 'error'
                    ? formatBotTurnError(payload, languageRef.current)
                    : null,
              };
            });
            sessionsRef.current = sessionsRef.current.map((session) =>
              session.sessionId === id ? { ...session, updatedAt: timestamp } : session
            );
            setSessions(sessionsRef.current);
            if (event.type === 'message.complete') {
              const submissionId = record(payload.persisted_turn).submission_id;
              completeBotPermissionSession(
                id,
                typeof submissionId === 'string' ? submissionId : undefined
              );
              const session = sessionsRef.current.find((session) => session.sessionId === id);
              if (session) invalidateInfo(session.profile);
              const profile =
                session &&
                profilesRef.current.find(
                  (profile) =>
                    profile.profile === session.profile &&
                    isBotGroup(profile) === isBotGroup(session)
                );
              const cardKey =
                profile &&
                linkedBotProfileSessions(sessionsRef.current, profile).some(
                  (linked) => linked.sessionId === id
                )
                  ? botProfileKey(profile.profile)
                  : session &&
                    isBotGroup(session) &&
                    projectBotCards({ profiles: profilesRef.current, sessions: [session] }).find(
                      (card) => card.sessionId === id
                    )?.id;
              if (cardKey)
                markBotActivity(
                  cardKey,
                  text ||
                    botPreviewText(threadsRef.current[id]?.messages.at(-1), languageRef.current),
                  timestamp
                );
              invalidateHistory(id);
            }
          } else if (
            event.type.startsWith('cron.') ||
            event.type.startsWith('routine.') ||
            event.type.startsWith('scheduled.') ||
            event.type === 'system.message'
          ) {
            if (event.type !== 'system.message') {
              const session = sessionsRef.current.find((session) => session.sessionId === id);
              if (session) invalidateInfo(session.profile);
            }
            if (!text) return;
            updateThread(id, (thread) => ({
              ...thread,
              revision: thread.revision + 1,
              messages: [
                ...thread.messages,
                {
                  id: `event:${++counter.current}`,
                  role: 'system',
                  kind: 'digest',
                  digestSource: event.type === 'system.message' ? 'system' : 'routine',
                  text,
                  timestamp,
                },
              ],
            }));
            sessionsRef.current = sessionsRef.current.map((session) =>
              session.sessionId === id ? { ...session, updatedAt: timestamp } : session
            );
            setSessions(sessionsRef.current);
          }
        };
        processEventRef = processEvent;
        replayEvent.current = receive;
        const rawUnsubscribe = api?.onEvent(receive);
        unsubscribe = rawUnsubscribe
          ? () => {
              deltaBatcher?.flushNow();
              deltaBatcher?.dispose();
              rawUnsubscribe();
            }
          : () => {
              deltaBatcher?.flushNow();
              deltaBatcher?.dispose();
            };
        streamAvailable.current = !!rawUnsubscribe;
        setStreamError(null);
      } catch (cause) {
        setStreamError(formatBotUserError(cause, languageRef.current));
      }
    };
    retrySubscription.current = subscribe;
    void refresh();
    return () => {
      mounted.current = false;
      lifetime.current += 1;
      refreshGeneration.current += 1;
      retrySubscription.current = null;
      streamAvailable.current = false;
      replayEvent.current = null;
      pendingEvents.current = [];
      reads.clear();
      claims.clear();
      if (hasLiveBotRuntimeWork(threadsRef, interactiveRef)) {
        retainBotRuntimeSubscription(unsubscribe);
      } else {
        unsubscribe?.();
      }
    };
  }, [
    api,
    counter,
    current,
    handleInteractiveEvent,
    handleRuntimeExit,
    historyReads,
    interactiveRef,
    invalidateHistory,
    invalidateInfo,
    languageRef,
    lifetime,
    loadHistory,
    markBotActivity,
    mounted,
    pendingEvents,
    profilesRef,
    refresh,
    refreshGeneration,
    replayEvent,
    retrySubscription,
    runningWrites,
    runtime,
    sessionClaims,
    sessionsRef,
    setInteractiveBySession,
    setSessions,
    setStreamError,
    setThreads,
    streamAvailable,
    stringsRef,
    threadsRef,
    updateThread,
  ]);

  return { handleRuntimeExit };
}
