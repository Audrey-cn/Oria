import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AgentRunEvent } from '../../../entities/run';
import {
  appendRunEventRecords,
  buildRunActivity,
  eventRetentionKey,
  normalizeRawRunEvent,
  serializeRunEvent,
  type RawRunEvent,
  type RunActivityHints,
  type RunEventReadState,
  type RunEventRecord,
} from '../../../features/run-activity';
import type { ThreadTodoList } from '../../../agent/types';
import { useTodoStore } from '../../../shared/stores/useTodoStore';

const RUN_EVENTS_STORAGE_KEY = 'new-cc:run-events:v1';
export const MAX_STORED_EVENTS_PER_SESSION = 240;

function canUseStorage() {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

function isHighValueRunEvent(event: AgentRunEvent): boolean {
  if (event.status === 'error') return true;
  if (
    event.eventType === 'run:start' ||
    event.eventType === 'run:complete' ||
    event.eventType === 'run:cancelled' ||
    event.eventType === 'run:step:start' ||
    event.eventType === 'run:step:complete' ||
    event.eventType === 'run:step:error' ||
    event.eventType === 'run:diff'
  ) {
    return true;
  }
  if (event.toolName || event.toolUseId || event.diffSummary || event.contextPack) return true;
  return [
    'tool',
    'approval',
    'diff',
    'patch',
    'artifact',
    'plan',
    'memory',
    'skill',
    'error',
    'done',
    'summary',
  ].includes(event.kind);
}

export function retainRunEventsForPersistence(
  events: AgentRunEvent[],
  max = MAX_STORED_EVENTS_PER_SESSION
): AgentRunEvent[] {
  if (max <= 0) return [];

  const deduped = new Map<string, AgentRunEvent>();
  for (const event of events) {
    deduped.set(eventRetentionKey(event), event);
  }

  const sorted = Array.from(deduped.values()).sort(
    (a, b) => a.timestamp.getTime() - b.timestamp.getTime()
  );
  if (sorted.length <= max) return sorted;

  const highValue = sorted.filter(isHighValueRunEvent);
  const highValueLimit = Math.min(highValue.length, Math.floor(max * 0.7));
  const selected = new Map<string, AgentRunEvent>();

  for (const event of highValue.slice(-highValueLimit)) {
    selected.set(eventRetentionKey(event), event);
  }

  for (let index = sorted.length - 1; selected.size < max && index >= 0; index -= 1) {
    const event = sorted[index];
    selected.set(eventRetentionKey(event), event);
  }

  return Array.from(selected.values()).sort(
    (a, b) => a.timestamp.getTime() - b.timestamp.getTime()
  );
}

function coerceRunEvent(value: unknown, fallbackSessionId?: string): AgentRunEvent | null {
  if (!value || typeof value !== 'object') return null;

  const event = value as Partial<AgentRunEvent> & { timestamp?: Date | string };
  const timestamp =
    event.timestamp instanceof Date ? event.timestamp : new Date(event.timestamp ?? Date.now());

  if (
    !event.id ||
    !event.kind ||
    !event.title ||
    !event.status ||
    !Number.isFinite(timestamp.getTime())
  ) {
    return null;
  }

  return {
    ...event,
    id: event.id,
    sessionId: event.sessionId ?? fallbackSessionId ?? '',
    kind: event.kind,
    title: event.title,
    status: event.status,
    timestamp,
  } as AgentRunEvent;
}

function readStoredRunEvents(sessionId: string): AgentRunEvent[] {
  if (!sessionId || !canUseStorage()) return [];

  try {
    const raw = window.localStorage.getItem(`${RUN_EVENTS_STORAGE_KEY}:${sessionId}`);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];

    return retainRunEventsForPersistence(
      parsed
        .map((event) => coerceRunEvent(event, sessionId))
        .filter((event): event is AgentRunEvent => Boolean(event))
        .filter((event) => event.sessionId === sessionId)
    );
  } catch {
    return [];
  }
}

function writeStoredRunEvents(sessionId: string, events: AgentRunEvent[]) {
  if (!sessionId || !canUseStorage()) return;

  try {
    window.localStorage.setItem(
      `${RUN_EVENTS_STORAGE_KEY}:${sessionId}`,
      JSON.stringify(retainRunEventsForPersistence(events))
    );
  } catch {
    // Run activity is helpful context, but it should never block the conversation UI.
  }
}

export function markIncomingRunEventPersisted(
  fingerprints: Map<string, string>,
  event: AgentRunEvent,
  mainPersistence?: 'persisted' | 'fallback'
): void {
  if (mainPersistence !== 'persisted') return;
  const record = serializeRunEvent(event);
  fingerprints.set(record.id, record.event_json);
}

export function markIncomingRunEventDelegatedToGlobalPersistence(
  fingerprints: Map<string, string>,
  event: AgentRunEvent,
  mainPersistence?: 'persisted' | 'fallback'
): void {
  if (mainPersistence !== 'persisted' && mainPersistence !== 'fallback') return;
  const record = serializeRunEvent(event);
  fingerprints.set(record.id, record.event_json);
}

export function selectChangedRunEventRecords(
  events: AgentRunEvent[],
  fingerprints: Map<string, string>
): RunEventRecord[] {
  const records = events.map(serializeRunEvent);
  const activeIds = new Set(records.map((record) => record.id));
  for (const id of fingerprints.keys()) {
    if (!activeIds.has(id)) fingerprints.delete(id);
  }
  return records.filter((record) => {
    if (fingerprints.get(record.id) === record.event_json) return false;
    fingerprints.set(record.id, record.event_json);
    return true;
  });
}

export function isRunEventPersistenceReady(sessionId: string, hydratedSessionId: string): boolean {
  return Boolean(sessionId) && hydratedSessionId === sessionId;
}

function parseRunEventRecord(
  record: RunEventRecord,
  fallbackSessionId: string
): AgentRunEvent | null {
  try {
    return coerceRunEvent(JSON.parse(record.event_json), record.session_id ?? fallbackSessionId);
  } catch {
    return null;
  }
}

function mergeRunEvents(...groups: AgentRunEvent[][]): AgentRunEvent[] {
  const byId = new Map<string, AgentRunEvent>();
  for (const group of groups) {
    for (const event of group) {
      if (event.id) {
        byId.set(event.id, event);
      }
    }
  }

  return retainRunEventsForPersistence(Array.from(byId.values()));
}

function toRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function isThreadTodoList(value: unknown): value is ThreadTodoList {
  const record = toRecord(value);
  return Boolean(
    record &&
    typeof record.threadId === 'string' &&
    typeof record.updatedAt === 'string' &&
    Array.isArray(record.items)
  );
}

function readTodoRunEvent(
  event: RawRunEvent
): { kind: 'updated'; todos: ThreadTodoList } | { kind: 'cleared' } | null {
  const record = event as unknown as Record<string, unknown>;
  const kind = record.kind;
  if (kind !== 'todo' && kind !== 'todos_updated' && kind !== 'todos_cleared') return null;

  if (kind === 'todos_cleared') return { kind: 'cleared' };

  const input = toRecord(record.input);
  const data = toRecord(record.data);
  const todos = input?.todos ?? data?.todos ?? record.todos;
  if (isThreadTodoList(todos)) return { kind: 'updated', todos };
  return null;
}

async function readDatabaseRunEvents(sessionId: string): Promise<AgentRunEvent[]> {
  const api = window.electronAPI?.database;
  if (!sessionId || !api?.getRunEvents) return [];
  const records = await api.getRunEvents(sessionId, MAX_STORED_EVENTS_PER_SESSION);
  return records
    .map((record) => parseRunEventRecord(record, sessionId))
    .filter((event): event is AgentRunEvent => Boolean(event));
}

export function runEventReadFailureState(hasLastGood: boolean, error: unknown): RunEventReadState {
  return {
    status: hasLastGood ? 'stale' : 'error',
    error: error instanceof Error ? error.message : String(error),
  };
}

export async function writeDatabaseRunEvents(
  sessionId: string,
  records: RunEventRecord[]
): Promise<boolean> {
  const api = window.electronAPI?.database;
  if (!sessionId || !api?.appendRunEvents || records.length === 0) return false;
  return appendRunEventRecords(sessionId, records, (targetSessionId, targetRecords) =>
    api.appendRunEvents(targetSessionId, targetRecords)
  );
}

export function useAgentActivity(sessionId: string, hints: RunActivityHints = {}) {
  const [events, setEvents] = useState<AgentRunEvent[]>(() => readStoredRunEvents(sessionId));
  const eventsRef = useRef(events);
  eventsRef.current = events;
  const eventsSessionIdRef = useRef(sessionId);
  const [timelineReadState, setTimelineReadState] = useState<RunEventReadState>({
    status: 'loading',
  });
  const [timelineReadAttempt, setTimelineReadAttempt] = useState(0);
  // A ref alone does not re-run the persistence effect. Keep the completed
  // hydration session in state so events received during the initial read are
  // flushed once the database snapshot has arrived.
  const [hydratedSessionId, setHydratedSessionId] = useState('');
  const persistFrameRef = useRef<number | null>(null);
  const persistedEventFingerprintsRef = useRef(new Map<string, string>());
  const { activeToolCall, pendingApproval } = hints;

  useEffect(() => {
    let disposed = false;
    const applyTodoList = (list: {
      items: Array<{
        id: string;
        content: string;
        status: 'pending' | 'in_progress' | 'completed';
        activeForm?: string;
      }>;
      updatedAt?: string;
    }) => {
      const fallbackTime = list.updatedAt || new Date().toISOString();
      useTodoStore.getState().setActiveThreadTodos({
        threadId: sessionId,
        updatedAt: fallbackTime,
        items: list.items.map((item) => ({
          ...item,
          createdAt: fallbackTime,
          updatedAt: fallbackTime,
        })),
      });
    };
    const api = window.electronAPI?.agent?.getThreadTodos;
    if (!sessionId || !api) {
      useTodoStore.getState().setActiveThreadTodos(null);
      return;
    }
    void api(sessionId)
      .then((list) => {
        if (!disposed) applyTodoList(list);
      })
      .catch(() => {
        if (!disposed) useTodoStore.getState().setActiveThreadTodos(null);
      });
    const unsubscribe = window.electronAPI?.agent?.onThreadTodosChanged?.((event) => {
      if (!disposed && event.sessionId === sessionId) {
        applyTodoList(event.todos);
      }
    });
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, [sessionId]);

  const appendLocalEvent = useCallback(
    (
      event: Omit<AgentRunEvent, 'id' | 'sessionId' | 'timestamp'> &
        Partial<Pick<AgentRunEvent, 'id' | 'timestamp'>>
    ) => {
      if (!sessionId) return;
      const newEvent: AgentRunEvent = {
        ...event,
        id:
          event.id ??
          `local:${event.kind}:${event.stepId ?? Date.now()}:${Math.random().toString(16).slice(2)}`,
        sessionId,
        timestamp: event.timestamp ?? new Date(),
      };
      setEvents((current) => {
        const byId = new Map<string, AgentRunEvent>();
        for (const e of current) {
          byId.set(e.id, e);
        }
        byId.set(newEvent.id, newEvent);
        return retainRunEventsForPersistence(Array.from(byId.values()));
      });
    },
    [sessionId]
  );

  useEffect(() => {
    let disposed = false;
    const isSameSession = eventsSessionIdRef.current === sessionId;
    const storedEvents = isSameSession ? eventsRef.current : readStoredRunEvents(sessionId);
    if (!isSameSession) {
      eventsSessionIdRef.current = sessionId;
      setEvents(storedEvents);
      persistedEventFingerprintsRef.current.clear();
    }
    setHydratedSessionId('');
    setTimelineReadState({ status: storedEvents.length > 0 ? 'stale' : 'loading' });

    void readDatabaseRunEvents(sessionId)
      .then((databaseEvents) => {
        if (disposed) return;
        for (const record of databaseEvents.map(serializeRunEvent)) {
          persistedEventFingerprintsRef.current.set(record.id, record.event_json);
        }
        setEvents((current) =>
          mergeRunEvents(
            storedEvents,
            databaseEvents,
            current.filter((event) => event.sessionId === sessionId)
          )
        );
        setTimelineReadState({ status: 'ready' });
        setHydratedSessionId(sessionId);
      })
      .catch((error) => {
        if (disposed) return;
        setTimelineReadState(runEventReadFailureState(eventsRef.current.length > 0, error));
      });

    return () => {
      disposed = true;
    };
  }, [sessionId, timelineReadAttempt]);

  const retryTimeline = useCallback(() => {
    setTimelineReadAttempt((attempt) => attempt + 1);
  }, []);

  useEffect(() => {
    const scopedEvents = retainRunEventsForPersistence(
      events.filter((event) => event.sessionId === sessionId)
    );

    writeStoredRunEvents(sessionId, scopedEvents);

    if (!isRunEventPersistenceReady(sessionId, hydratedSessionId)) return;

    const fingerprints = persistedEventFingerprintsRef.current;
    const changedRecords = selectChangedRunEventRecords(scopedEvents, fingerprints);
    if (changedRecords.length === 0) return;

    if (persistFrameRef.current !== null) {
      window.cancelAnimationFrame(persistFrameRef.current);
    }

    persistFrameRef.current = window.requestAnimationFrame(() => {
      persistFrameRef.current = null;
      void writeDatabaseRunEvents(sessionId, changedRecords).then((persisted) => {
        if (persisted) return;
        for (const record of changedRecords) {
          if (fingerprints.get(record.id) === record.event_json) {
            fingerprints.delete(record.id);
          }
        }
      });
    });

    return () => {
      if (persistFrameRef.current !== null) {
        window.cancelAnimationFrame(persistFrameRef.current);
        persistFrameRef.current = null;
        for (const record of changedRecords) {
          if (fingerprints.get(record.id) === record.event_json) {
            fingerprints.delete(record.id);
          }
        }
      }
    };
  }, [events, hydratedSessionId, sessionId]);

  useEffect(() => {
    const api = window.electronAPI?.agent;
    if (!api?.onRunEvent) return;

    let animationFrame: number | null = null;
    let queuedEvents: AgentRunEvent[] = [];

    const flushEvents = () => {
      animationFrame = null;
      const nextEvents = queuedEvents;
      queuedEvents = [];
      if (nextEvents.length === 0) return;

      startTransition(() => {
        setEvents((current) => {
          const byId = new Map<string, AgentRunEvent>();
          for (const event of current) {
            byId.set(event.id, event);
          }
          for (const event of nextEvents) {
            byId.set(event.id, event);
          }
          return retainRunEventsForPersistence(Array.from(byId.values()));
        });
      });
    };

    const unsubscribe = api.onRunEvent((event: RawRunEvent) => {
      if (event.sessionId !== sessionId) return;

      const todoEvent = readTodoRunEvent(event);
      if (todoEvent?.kind === 'updated') {
        useTodoStore.getState().setActiveThreadTodos(todoEvent.todos);
      } else if (todoEvent?.kind === 'cleared') {
        void useTodoStore.getState().clearActiveThreadTodos();
      }

      const normalized = normalizeRawRunEvent(event);
      markIncomingRunEventDelegatedToGlobalPersistence(
        persistedEventFingerprintsRef.current,
        normalized,
        event.mainPersistence
      );
      queuedEvents.push(normalized);
      if (animationFrame === null) {
        animationFrame = window.requestAnimationFrame(flushEvents);
      }
    });

    return () => {
      if (animationFrame !== null) {
        window.cancelAnimationFrame(animationFrame);
      }
      queuedEvents = [];
      unsubscribe();
    };
  }, [sessionId]);

  return useMemo(
    () => ({
      ...buildRunActivity(sessionId, events, { activeToolCall, pendingApproval }),
      appendLocalEvent,
      timelineReadState,
      retryTimeline,
    }),
    [
      activeToolCall,
      appendLocalEvent,
      events,
      pendingApproval,
      retryTimeline,
      sessionId,
      timelineReadState,
    ]
  );
}
