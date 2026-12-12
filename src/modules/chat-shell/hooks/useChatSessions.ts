import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDatabase } from '../../../hooks/useDatabase';
import type { ChatSession } from '../../../entities/session';
import { importLegacyThreadState, readRequestedSessionId } from './sessionPersistence';
import { useCurrentSessionDerivation } from './useCurrentSessionDerivation';
import { useSessionHydration } from './useSessionHydration';
import { useSessionMessageActions } from './useSessionMessageActions';
import { useSessionMutations } from './useSessionMutations';
import { useChatStore } from '../../../stores/useChatStore';
import type { AgentRunEvent } from '../../../entities/run';
import { buildActiveWorkReport } from '../lib/activeWork';
import {
  hydrateTaskRunEvents,
  normalizeRawRunEvent,
  persistFallbackRunEventForActiveSession,
  planTaskRunEventHydration,
  type RawRunEvent,
} from '../../../features/run-activity';

export function useChatSessions() {
  const [sessions, setSessionsState] = useState<ChatSession[]>([]);
  const [archivedSessions, setArchivedSessions] = useState<ChatSession[]>([]);
  const [currentSessionId, setCurrentSessionIdState] = useState('');
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [respondingSessionIds, setRespondingSessionIds] = useState<Set<string>>(() => new Set());
  const [persistedRunEventsBySessionId, setPersistedRunEventsBySessionId] = useState<
    Record<string, AgentRunEvent[]>
  >({});
  const [isLoading, setIsLoading] = useState(true);
  const [hydrationError, setHydrationError] = useState<Error | null>(null);
  const [hydrationAttempt, setHydrationAttempt] = useState(0);
  const db = useDatabase();
  const sessionsRef = useRef(sessions);
  const currentSessionIdRef = useRef(currentSessionId);
  const respondingSessionIdsRef = useRef(respondingSessionIds);
  const hydratedRunEventSessionIdsRef = useRef(new Set<string>());
  const isRespondingRef = useRef(false);
  const isApplyingPlanRef = useRef(false);
  const requestedSessionIdRef = useRef(readRequestedSessionId());
  // T-1 batch-7 gap prefetch: pagination state per session
  const hasMoreMessagesRef = useRef<Record<string, boolean>>({});
  const oldestCursorRef = useRef<Record<string, string | null>>({});
  const sessionMembershipVersionRef = useRef(0);
  const legacyImportAttemptedRef = useRef(false);
  const hydratedThreadStateIdsRef = useRef(new Set<string>());
  const draftRevisionsRef = useRef<Record<string, number>>({});
  const persistedDraftsRef = useRef<Record<string, string>>({});
  const composerMetaRef = useRef<Record<string, { attachmentPaths: string[]; kernelId?: string }>>(
    {}
  );
  const draftPersistTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  const bumpSessionMembershipVersion = useCallback(() => {
    sessionMembershipVersionRef.current += 1;
  }, []);

  const setSessions = useCallback(
    (updater: ChatSession[] | ((items: ChatSession[]) => ChatSession[])) => {
      setSessionsState((items) => {
        const next =
          typeof updater === 'function'
            ? (updater as (items: ChatSession[]) => ChatSession[])(items)
            : updater;
        sessionsRef.current = next;
        return next;
      });
    },
    []
  );

  const setCurrentSessionId = useCallback((updater: string | ((current: string) => string)) => {
    setCurrentSessionIdState((current) => {
      const next =
        typeof updater === 'function' ? (updater as (current: string) => string)(current) : updater;
      currentSessionIdRef.current = next;
      return next;
    });
  }, []);

  // T-1 batch-7 gap prefetch: hydrate with first page only (most recent 100 messages)
  const hydrateMessages = useCallback(
    async (session: ChatSession): Promise<ChatSession> => {
      const result = await db.getMessagesPage(session.id, { limit: 100 });
      hasMoreMessagesRef.current[session.id] = result.hasMore;
      oldestCursorRef.current[session.id] =
        result.messages.length > 0 ? result.messages[0].timestamp.toISOString() : null;
      return { ...session, messages: result.messages };
    },
    [db]
  );

  useEffect(() => {
    sessionsRef.current = sessions;
    useChatStore.getState().setSessions(sessions);
  }, [sessions]);

  useEffect(() => {
    currentSessionIdRef.current = currentSessionId;
    useChatStore.getState().setCurrentSessionId(currentSessionId);
  }, [currentSessionId]);

  useEffect(() => {
    respondingSessionIdsRef.current = respondingSessionIds;
  }, [respondingSessionIds]);

  const activeWorkReport = useMemo(
    () => buildActiveWorkReport(sessions, respondingSessionIds),
    [sessions, respondingSessionIds]
  );
  const lastActiveWorkReportRef = useRef('');

  useEffect(() => {
    const bridge = window.electronAPI?.setActiveWork;
    if (!bridge) return;
    const next = JSON.stringify(activeWorkReport);
    if (next === lastActiveWorkReportRef.current) return;
    lastActiveWorkReportRef.current = next;
    bridge(activeWorkReport);
  }, [activeWorkReport]);

  const sessionIdsKey = useMemo(
    () =>
      sessions
        .map((session) => session.id)
        .sort()
        .join('\u0000'),
    [sessions]
  );

  useEffect(() => {
    if (isLoading || !sessionIdsKey) return;
    const api = window.electronAPI?.threadState;
    if (!api) return;
    let disposed = false;
    const sessionIds = sessionIdsKey.split('\u0000');
    void (async () => {
      if (!legacyImportAttemptedRef.current && typeof window !== 'undefined') {
        legacyImportAttemptedRef.current = true;
        await importLegacyThreadState(window.localStorage, api);
      }
      const states = (
        await Promise.all(
          sessionIds.map(async (sessionId) => {
            try {
              return await api.get(sessionId);
            } catch {
              return null;
            }
          })
        )
      ).filter((state): state is NonNullable<typeof state> => Boolean(state));
      if (disposed) return;
      const stateById = new Map(states.map((state) => [state.threadId, state]));
      setSessions((items) =>
        items.map((session) => ({
          ...session,
          pinned: stateById.get(session.id)?.pinned ?? session.pinned,
        }))
      );
      setDrafts((current) => {
        const next = { ...current };
        for (const state of states) {
          next[state.threadId] = state.composer.draft;
          draftRevisionsRef.current[state.threadId] = state.composer.revision;
          persistedDraftsRef.current[state.threadId] = state.composer.draft;
          composerMetaRef.current[state.threadId] = {
            attachmentPaths: state.composer.attachmentPaths,
            ...(state.composer.kernelId ? { kernelId: state.composer.kernelId } : {}),
          };
          hydratedThreadStateIdsRef.current.add(state.threadId);
        }
        return next;
      });
      useChatStore.setState({
        visibleQueuedTurnsBySessionId: Object.fromEntries(
          states
            .filter((state) => state.queue.length > 0)
            .map((state) => [
              state.threadId,
              state.queue.map((turn) => ({
                id: turn.id,
                content: turn.content,
                attachmentPaths: turn.attachmentPaths,
                ...(turn.kernelId ? { kernelId: turn.kernelId } : {}),
              })),
            ])
        ),
      });
    })();
    return () => {
      disposed = true;
    };
  }, [isLoading, sessionIdsKey, setSessions]);

  useEffect(() => {
    let disposed = false;
    const activeSessionIds = sessionIdsKey ? sessionIdsKey.split('\u0000') : [];
    const hydrationPlan = planTaskRunEventHydration(
      hydratedRunEventSessionIdsRef.current,
      activeSessionIds
    );
    hydratedRunEventSessionIdsRef.current = new Set(hydrationPlan.activeSessionIds);
    const activeSessionIdSet = new Set(hydrationPlan.activeSessionIds);
    setPersistedRunEventsBySessionId((current) => {
      const next = Object.fromEntries(
        Object.entries(current).filter(([sessionId]) => activeSessionIdSet.has(sessionId))
      );
      const currentSessionIds = Object.keys(current);
      return currentSessionIds.every((sessionId) => activeSessionIdSet.has(sessionId))
        ? current
        : next;
    });

    if (hydrationPlan.sessionIdsToLoad.length === 0) return;
    const sessionsToHydrate = hydrationPlan.sessionIdsToLoad.map((id) => ({ id }));
    void hydrateTaskRunEvents(sessionsToHydrate, db).then((hydrated) => {
      if (disposed) return;
      setPersistedRunEventsBySessionId((current) => {
        const next = { ...current };
        for (const [sessionId, events] of Object.entries(hydrated)) {
          next[sessionId] = mergeRunEvents(events, current[sessionId] ?? []);
        }
        return next;
      });
    });
    return () => {
      disposed = true;
    };
  }, [db, sessionIdsKey]);

  useEffect(() => {
    const api = window.electronAPI?.agent;
    if (!api?.onRunEvent) return;
    return api.onRunEvent((event) => {
      const normalized = normalizeRawRunEvent(event as unknown as RawRunEvent);
      if (!hydratedRunEventSessionIdsRef.current.has(normalized.sessionId)) return;
      if (event.mainPersistence === 'fallback') {
        const database = window.electronAPI?.database;
        if (database?.appendRunEvents) {
          void persistFallbackRunEventForActiveSession({
            activeSessionIds: hydratedRunEventSessionIdsRef.current,
            event: normalized,
            mainPersistence: event.mainPersistence,
            appendRunEvents: (sessionId, records) => database.appendRunEvents(sessionId, records),
          });
        }
      }
      setPersistedRunEventsBySessionId((current) => ({
        ...current,
        [normalized.sessionId]: mergeRunEvents(current[normalized.sessionId] ?? [], [normalized]),
      }));
    });
  }, []);

  useSessionHydration({
    db,
    hydrationAttempt,
    sessionMembershipVersionRef,
    hydrateMessages,
    requestedSessionIdRef,
    sessionsRef,
    setArchivedSessions,
    setCurrentSessionId,
    setHydrationError,
    setIsLoading,
    setSessions,
  });

  const retryHydration = useCallback(() => {
    setIsLoading(true);
    setHydrationError(null);
    setHydrationAttempt((attempt) => attempt + 1);
  }, []);

  // T-1 batch-7 gap prefetch: load older messages for the current session
  const loadMoreMessages = useCallback(async () => {
    const sid = currentSessionIdRef.current;
    if (!sid || !hasMoreMessagesRef.current[sid]) return;
    const cursor = oldestCursorRef.current[sid];
    if (!cursor) return;

    const result = await db.getMessagesPage(sid, { limit: 100, before: cursor });
    if (result.messages.length === 0) {
      hasMoreMessagesRef.current[sid] = false;
      return;
    }

    hasMoreMessagesRef.current[sid] = result.hasMore;
    oldestCursorRef.current[sid] = result.messages[0].timestamp.toISOString();

    setSessionsState((prev) =>
      prev.map((s) => (s.id === sid ? { ...s, messages: [...result.messages, ...s.messages] } : s))
    );
  }, [db]);

  const hasMoreMessages = useCallback((sessionId?: string) => {
    const sid = sessionId ?? currentSessionIdRef.current;
    return sid ? Boolean(hasMoreMessagesRef.current[sid]) : false;
  }, []);

  const { currentSession, input, inputRef, setInput } = useCurrentSessionDerivation({
    sessions,
    currentSessionId,
    isLoading,
    drafts,
    setDrafts,
  });
  const isResponding = currentSession.id ? respondingSessionIds.has(currentSession.id) : false;

  const setInputForSession = useCallback(
    (sessionId: string, value: string) => {
      if (!sessionId) return;
      setDrafts((current) => ({ ...current, [sessionId]: value }));
    },
    [setDrafts]
  );

  useEffect(() => {
    isRespondingRef.current = isResponding;
    useChatStore.getState().setResponding(isResponding);
  }, [isResponding]);

  useEffect(() => {
    useChatStore.setState({ drafts });
  }, [drafts]);

  useEffect(() => {
    const api = window.electronAPI?.threadState;
    if (!api) return;
    for (const [sessionId, draft] of Object.entries(drafts)) {
      if (!hydratedThreadStateIdsRef.current.has(sessionId)) continue;
      if (persistedDraftsRef.current[sessionId] === draft) continue;
      const existingTimer = draftPersistTimersRef.current[sessionId];
      if (existingTimer) clearTimeout(existingTimer);
      draftPersistTimersRef.current[sessionId] = setTimeout(() => {
        delete draftPersistTimersRef.current[sessionId];
        const persist = async () => {
          const meta = composerMetaRef.current[sessionId] ?? { attachmentPaths: [] };
          const put = (expectedRevision: number) =>
            api.putDraft({
              threadId: sessionId,
              draft,
              attachmentPaths: meta.attachmentPaths,
              kernelId: meta.kernelId,
              expectedRevision,
            });
          try {
            const saved = await put(draftRevisionsRef.current[sessionId] ?? 0);
            draftRevisionsRef.current[sessionId] = saved.revision;
            persistedDraftsRef.current[sessionId] = draft;
          } catch {
            try {
              const latest = await api.get(sessionId);
              draftRevisionsRef.current[sessionId] = latest.composer.revision;
              const saved = await put(latest.composer.revision);
              draftRevisionsRef.current[sessionId] = saved.revision;
              persistedDraftsRef.current[sessionId] = draft;
            } catch {
              // Keep the local edit visible; a later edit or hydration can retry.
            }
          }
        };
        void persist();
      }, 150);
    }
  }, [drafts]);

  useEffect(
    () => () => {
      for (const timer of Object.values(draftPersistTimersRef.current)) clearTimeout(timer);
    },
    []
  );

  const setSessionResponding = useCallback((sessionId: string, responding: boolean) => {
    if (!sessionId) return;

    setRespondingSessionIds((current) => {
      const next = new Set(current);
      if (responding) {
        next.add(sessionId);
      } else {
        next.delete(sessionId);
      }

      respondingSessionIdsRef.current = next;
      return next;
    });
  }, []);

  const cancelSessionResponse = useCallback(
    (sessionId = currentSessionIdRef.current) => {
      setSessionResponding(sessionId, false);
    },
    [setSessionResponding]
  );

  const {
    archiveSession,
    branchSession,
    createSession,
    deleteSession,
    duplicateSession,
    removeSessionLocally,
    renameSession,
    toggleSessionPinned,
    unarchiveSession,
  } = useSessionMutations({
    db,
    sessionsRef,
    currentSessionIdRef,
    bumpSessionMembershipVersion,
    archivedSessions,
    setArchivedSessions,
    setCurrentSessionId,
    setSessions,
  });
  const {
    applyPlan,
    deleteMessage,
    editMessage,
    editMessageAndRegenerate,
    sendMessage,
    setCurrentSessionMode,
  } = useSessionMessageActions({
    db,
    currentSession,
    currentSessionIdRef,
    inputRef,
    isApplyingPlanRef,
    respondingSessionIdsRef,
    sessionsRef,
    setDrafts,
    setSessionResponding,
    setSessions,
  });

  return {
    sessions,
    archivedSessions,
    currentSession,
    input,
    isResponding,
    respondingSessionIds: respondingSessionIds as ReadonlySet<string>,
    persistedRunEventsBySessionId: persistedRunEventsBySessionId as Readonly<
      Record<string, readonly AgentRunEvent[]>
    >,
    isLoading,
    hydrationError,
    retryHydration,
    createSession,
    deleteSession,
    removeSessionLocally,
    archiveSession,
    unarchiveSession,
    editMessage,
    editMessageAndRegenerate,
    deleteMessage,
    sendMessage,
    cancelSessionResponse,
    setCurrentSessionId,
    setInput,
    setInputForSession,
    setCurrentSessionMode,
    renameSession,
    toggleSessionPinned,
    duplicateSession,
    branchSession,
    applyPlan,
    loadMoreMessages,
    hasMoreMessages,
  };
}

function mergeRunEvents(
  primary: readonly AgentRunEvent[],
  secondary: readonly AgentRunEvent[]
): AgentRunEvent[] {
  const byId = new Map<string, AgentRunEvent>();
  for (const event of [...primary, ...secondary]) byId.set(event.id, event);
  return Array.from(byId.values())
    .sort((left, right) => left.timestamp.getTime() - right.timestamp.getTime())
    .slice(-240);
}
