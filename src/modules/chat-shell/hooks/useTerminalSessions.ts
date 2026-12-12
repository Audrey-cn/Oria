import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TerminalLine, TerminalStatus } from '../../../entities/run';
import {
  consumeTerminalCompletionData,
  finalizePendingTerminalCreate,
  mergeTerminalEventStreams,
  settleTerminalFlightBacklog,
  TerminalEventBacklog,
  type PendingTerminalEvent,
  type TerminalDataPayload,
  type TerminalExitPayload,
} from '../model/terminal-event-stream';
import {
  buildTerminalCreateRequest,
  buildTerminalReconnectRequest,
  commitTerminalCoordinatorState,
  isCurrentTerminalResult,
  planTerminalWorkspaceSwitch,
  reconcileCreatedTerminalState,
  reconcileTerminalReconnectFailureState,
  reconcileTerminalReconnectState,
  replayTerminalSequencedEvents,
  selectTerminalSessionsForTask,
  type CreatedTerminalSession,
  type ReconnectTerminalSnapshot,
  type TerminalCoordinatorState,
  type TerminalWorkspaceSessionState,
} from '../model/terminal-session-coordinator';

export {
  consumeTerminalCompletionData,
  finalizePendingTerminalCreate,
  mergeTerminalEventStreams,
  settleTerminalFlightBacklog,
  TerminalEventBacklog,
};
export type { PendingTerminalEvent, TerminalDataPayload, TerminalExitPayload };
export {
  buildTerminalCreateRequest,
  buildTerminalReconnectRequest,
  commitTerminalCoordinatorState,
  planTerminalWorkspaceSwitch,
  reconcileCreatedTerminalState,
  reconcileTerminalReconnectFailureState,
  reconcileTerminalReconnectState,
  replayTerminalSequencedEvents,
  selectTerminalSessionsForTask,
};
export type {
  CreatedTerminalSession,
  ReconnectTerminalSnapshot,
  TerminalCoordinatorState,
  TerminalWorkspaceSessionState,
};

function createLine(stream: TerminalLine['stream'], text: string): TerminalLine {
  return {
    id: `terminal-line-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    stream,
    text,
    timestamp: new Date(),
  };
}

export function assertTerminalKillAcknowledged(result: { ok: boolean; error?: string }): void {
  if (!result.ok) throw new Error(result.error || 'Failed to stop terminal.');
}

export interface TerminalSession {
  id: string;
  electronSessionId?: string;
  taskSessionId?: string;
  name: string;
  cwd?: string;
  lines: TerminalLine[];
  status: TerminalStatus;
  renderRevision: number;
  resetRevision: number;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  write: (data: string, options?: TerminalWriteOptions) => void;
  clear: () => void;
}

export interface TerminalWriteOptions {
  displayText?: string;
  markerId?: string;
}

export interface TerminalCommandCompleteEvent {
  markerId: string;
  sessionId: string;
  electronSessionId: string;
  cwd?: string;
  exitCode?: number | null;
  outputLines: TerminalLine[];
}

export interface UseTerminalSessionsOptions {
  sessionId?: string;
  scope?: TerminalScope;
  onCommandComplete?: (event: TerminalCommandCompleteEvent) => void;
}

export type TerminalScope =
  { kind: 'session'; sessionId: string } | { kind: 'project'; project: PublicTerminalProjectRef };

type TerminalScopeCreate =
  | { method: 'create'; request: { sessionId: string; directory?: string } }
  | { method: 'createProject'; request: { project: PublicTerminalProjectRef; directory?: string } };
type TerminalScopeReconnect =
  | { method: 'reconnect'; request: { taskSessionId: string } }
  | { method: 'reconnectProject'; request: { project: PublicTerminalProjectRef } };

export function buildTerminalScopeCreate(
  scope: TerminalScope,
  directory?: string
): TerminalScopeCreate {
  return scope.kind === 'project'
    ? {
        method: 'createProject',
        request: { project: scope.project, ...(directory ? { directory } : {}) },
      }
    : {
        method: 'create',
        request: {
          ...buildTerminalCreateRequest(scope.sessionId),
          ...(directory ? { directory } : {}),
        },
      };
}

export function buildTerminalScopeReconnect(
  scope: TerminalScope,
  availableWorkspaceRoot?: string
): TerminalScopeReconnect | undefined {
  if (scope.kind === 'project') {
    return { method: 'reconnectProject', request: { project: scope.project } };
  }
  const request = buildTerminalReconnectRequest(scope.sessionId, availableWorkspaceRoot);
  return request ? { method: 'reconnect', request } : undefined;
}

function terminalScopeId(scope: TerminalScope | undefined): string | undefined {
  if (!scope) return undefined;
  return scope.kind === 'session'
    ? scope.sessionId
    : `oria-core-project:${scope.project.profile ?? 'launch'}:${scope.project.id}`;
}

export interface UseTerminalSessionsReturn {
  sessions: TerminalSession[];
  activeSessionId: string;
  setActiveSessionId: (id: string) => void;
  createSession: (name?: string, directory?: string) => string;
  renameSession: (id: string, name: string) => Promise<boolean>;
  startSession: (id: string) => Promise<void>;
  killSession: (id: string) => Promise<void>;
  activeSession: TerminalSession | undefined;
}

type SessionState = TerminalWorkspaceSessionState;

interface CompletionMarker {
  sessionId: string;
  electronSessionId: string;
  startedLineCount: number;
  cwd?: string;
}

function initialStatus(): TerminalStatus {
  return window.electronAPI?.terminal ? 'idle' : 'unavailable';
}

export function useTerminalSessions(
  defaultCwd?: string,
  options: UseTerminalSessionsOptions = {}
): UseTerminalSessionsReturn {
  const projectScope = options.scope?.kind === 'project' ? options.scope.project : undefined;
  const projectId = projectScope?.id;
  const projectPath = projectScope?.path;
  const projectProfile = projectScope?.profile;
  const projectIsAuto = projectScope?.isAuto;
  const sessionScopeId =
    options.scope?.kind === 'session' ? options.scope.sessionId : options.sessionId;
  const scope = useMemo(
    () =>
      projectId && projectPath && projectIsAuto !== undefined
        ? ({
            kind: 'project',
            project: {
              id: projectId,
              path: projectPath,
              profile: projectProfile ?? null,
              isAuto: projectIsAuto,
            },
          } as const)
        : sessionScopeId
          ? ({ kind: 'session', sessionId: sessionScopeId } as const)
          : undefined,
    [projectId, projectIsAuto, projectPath, projectProfile, sessionScopeId]
  );
  const taskSessionId = terminalScopeId(scope);
  const [sessions, setSessions] = useState<SessionState[]>(() => {
    const firstId = `ts-${Date.now()}-0`;
    return [
      {
        id: firstId,
        taskSessionId,
        name: '',
        cwd: defaultCwd,
        electronSessionId: null,
        lines: [],
        status: initialStatus(),
        renderRevision: 0,
        resetRevision: 0,
      },
    ];
  });
  const [activeSessionId, setActiveSessionId] = useState<string>(() => sessions[0].id);
  const counterRef = useRef(1);
  const sessionsRef = useRef<SessionState[]>(sessions);
  const optionsRef = useRef(options);
  const scopeRef = useRef(scope);
  const completionMarkersRef = useRef(new Map<string, CompletionMarker>());
  const completionCarryRef = useRef(new Map<string, string>());
  const pendingEventsRef = useRef(new TerminalEventBacklog());
  const reconnectFlightRef = useRef<{
    generation: number;
    taskSessionId: string;
    backlog: TerminalEventBacklog;
    createdPtyIds: Set<string>;
  } | null>(null);
  const latestSequenceRef = useRef(new Map<string, number>());
  const acceptedPtyIdsRef = useRef(new Set<string>());
  const reconnectGenerationRef = useRef(0);
  const currentTaskSessionIdRef = useRef(taskSessionId);
  const coordinatorTaskSessionIdRef = useRef(taskSessionId);
  const activeSessionIdRef = useRef(activeSessionId);
  const startingRef = useRef(new Set<string>());
  const pendingCreatesRef = useRef(
    new Map<string, { generation: number; taskSessionId: string | undefined }>()
  );
  const defaultCwdRef = useRef(defaultCwd);
  sessionsRef.current = sessions;
  optionsRef.current = options;
  scopeRef.current = scope;
  currentTaskSessionIdRef.current = taskSessionId;
  activeSessionIdRef.current = activeSessionId;

  useEffect(() => {
    if (defaultCwdRef.current === defaultCwd) return;
    defaultCwdRef.current = defaultCwd;
    const result = planTerminalWorkspaceSwitch(
      sessionsRef.current,
      activeSessionId,
      defaultCwd,
      () => `ts-${Date.now()}-${counterRef.current++}`,
      currentTaskSessionIdRef.current
    );
    sessionsRef.current = result.sessions;
    activeSessionIdRef.current = result.activeSessionId;
    setSessions(result.sessions);
    setActiveSessionId(result.activeSessionId);
  }, [activeSessionId, defaultCwd]);

  const publishSessions = useCallback((next: SessionState[]) => {
    sessionsRef.current = next;
    setSessions(next);
  }, []);

  const updateSession = useCallback(
    (id: string, patch: Partial<SessionState>) => {
      publishSessions(
        sessionsRef.current.map((session) =>
          session.id === id ? { ...session, ...patch } : session
        )
      );
    },
    [publishSessions]
  );

  const appendLine = useCallback((id: string, line: TerminalLine) => {
    const next = sessionsRef.current.map((session) =>
      session.id === id
        ? {
            ...session,
            lines: [...session.lines, line].slice(-400),
            renderRevision:
              line.stream === 'input' ? session.renderRevision : session.renderRevision + 1,
          }
        : session
    );
    sessionsRef.current = next;
    setSessions(next);
  }, []);

  const applyDataEvent = useCallback(
    (
      current: SessionState[],
      event: TerminalDataPayload,
      completedEvents: TerminalCommandCompleteEvent[]
    ): { next: SessionState[]; matched: boolean } => {
      const targetIndex = current.findIndex((s) => s.electronSessionId === event.sessionId);
      if (targetIndex === -1) return { next: current, matched: false };
      const watermark = latestSequenceRef.current.get(event.sessionId) ?? 0;
      if (event.sequence <= watermark) return { next: current, matched: true };
      latestSequenceRef.current.set(event.sessionId, event.sequence);

      const { displayData, carry, markers } = consumeTerminalCompletionData(
        event.data,
        completionCarryRef.current.get(event.sessionId) ?? ''
      );
      if (carry) completionCarryRef.current.set(event.sessionId, carry);
      else completionCarryRef.current.delete(event.sessionId);

      const target = current[targetIndex];
      const line = displayData
        ? ({
            id: `terminal-line-${event.sessionId}-${event.sequence}`,
            stream: 'stdout',
            text: displayData,
            timestamp: new Date(event.timestamp),
          } satisfies TerminalLine)
        : undefined;
      const nextLines = line ? [...target.lines, line].slice(-400) : target.lines;
      for (const marker of markers) {
        const pending = completionMarkersRef.current.get(marker.markerId);
        if (!pending || pending.electronSessionId !== event.sessionId) continue;
        completedEvents.push({
          markerId: marker.markerId,
          sessionId: pending.sessionId,
          electronSessionId: event.sessionId,
          cwd: pending.cwd,
          exitCode: marker.exitCode,
          outputLines: nextLines
            .slice(pending.startedLineCount)
            .filter((item) => item.stream !== 'input'),
        });
        completionMarkersRef.current.delete(marker.markerId);
      }
      const next = [...current];
      next[targetIndex] = {
        ...target,
        lines: nextLines,
        status: 'running',
        renderRevision: target.renderRevision + 1,
      };
      return { next, matched: true };
    },
    []
  );

  const applyExitEvent = useCallback(
    (
      current: SessionState[],
      event: TerminalExitPayload
    ): { next: SessionState[]; matched: boolean } => {
      const targetIndex = current.findIndex((s) => s.electronSessionId === event.sessionId);
      if (targetIndex === -1) return { next: current, matched: false };
      const watermark = latestSequenceRef.current.get(event.sessionId) ?? 0;
      if (event.sequence <= watermark) return { next: current, matched: true };
      latestSequenceRef.current.set(event.sessionId, event.sequence);

      completionCarryRef.current.delete(event.sessionId);
      const target = current[targetIndex];
      const exitLine: TerminalLine = {
        id: `terminal-line-${event.sessionId}-${event.sequence}`,
        stream: 'system',
        text: `Terminal exited with code ${event.code ?? 'null'}.\n`,
        timestamp: new Date(event.timestamp),
      };
      const next = [...current];
      next[targetIndex] = {
        ...target,
        status: event.code !== null && event.code !== 0 ? 'error' : 'exited',
        electronSessionId: null,
        lines: [...target.lines, exitLine].slice(-400),
        renderRevision: target.renderRevision + 1,
      };
      return { next, matched: true };
    },
    []
  );

  const attachCreatedSession = useCallback(
    (
      id: string,
      created: CreatedTerminalSession,
      capturedGeneration: number,
      capturedTaskSessionId: string | undefined
    ) => {
      if (
        !isCurrentTerminalResult(
          capturedGeneration,
          capturedTaskSessionId,
          reconnectGenerationRef.current,
          currentTaskSessionIdRef.current
        )
      ) {
        return false;
      }
      const currentFlight = reconnectFlightRef.current;
      if (
        currentFlight?.generation === capturedGeneration &&
        currentFlight.taskSessionId === capturedTaskSessionId
      ) {
        currentFlight.createdPtyIds.add(created.sessionId);
      }
      const currentState: TerminalCoordinatorState = {
        taskSessionId: coordinatorTaskSessionIdRef.current,
        sessions: sessionsRef.current,
        activeSessionId: activeSessionIdRef.current,
        acceptedPtyIds: acceptedPtyIdsRef.current,
        latestSequence: latestSequenceRef.current,
        completionCarry: completionCarryRef.current,
      };
      const next = reconcileCreatedTerminalState({
        state: currentState,
        localSessionId: id,
        created,
        capturedGeneration,
        capturedTaskSessionId,
        currentGeneration: reconnectGenerationRef.current,
        currentTaskSessionId: currentTaskSessionIdRef.current,
        pendingEvents: pendingEventsRef.current.take(created.sessionId),
      });
      if (next === currentState) return false;
      commitTerminalCoordinatorState(next, {
        sessionsRef,
        acceptedPtyIdsRef,
        latestSequenceRef,
        completionCarryRef,
        publish: (nextSessions, nextActiveSessionId) => {
          activeSessionIdRef.current = nextActiveSessionId;
          setSessions(nextSessions);
          setActiveSessionId(nextActiveSessionId);
        },
      });
      return true;
    },
    []
  );

  useEffect(() => {
    const api = window.electronAPI?.terminal;
    if (!api) return;

    const capturedScope = scope;
    const capturedTaskSessionId = taskSessionId;
    const capturedGeneration = ++reconnectGenerationRef.current;
    const sameTaskAtStart = coordinatorTaskSessionIdRef.current === capturedTaskSessionId;
    const reconnectRequest = capturedScope
      ? buildTerminalScopeReconnect(capturedScope, defaultCwd)
      : undefined;
    const flight = reconnectRequest
      ? {
          generation: capturedGeneration,
          taskSessionId: capturedTaskSessionId!,
          backlog: new TerminalEventBacklog({ mode: 'reconnect-flight' as const }),
          createdPtyIds: new Set<string>(),
        }
      : null;
    reconnectFlightRef.current = flight;

    const queueFlightEvent = (item: PendingTerminalEvent) => {
      const currentFlight = reconnectFlightRef.current;
      if (
        currentFlight?.generation !== capturedGeneration ||
        currentFlight.taskSessionId !== capturedTaskSessionId
      ) {
        return false;
      }
      currentFlight.backlog.push(item);
      return true;
    };
    const hasCurrentPendingCreate = () =>
      [...pendingCreatesRef.current.values()].some(
        (pending) =>
          pending.generation === capturedGeneration &&
          pending.taskSessionId === capturedTaskSessionId
      );

    const unsubscribeData = api.onData((event) => {
      const item = { kind: 'data' as const, event };
      if (queueFlightEvent(item)) return;
      if (!acceptedPtyIdsRef.current.has(event.sessionId)) {
        if (hasCurrentPendingCreate()) pendingEventsRef.current.push(item);
        return;
      }

      const completedEvents: TerminalCommandCompleteEvent[] = [];
      const result = applyDataEvent(sessionsRef.current, event, completedEvents);
      sessionsRef.current = result.next;
      setSessions(result.next);
      completedEvents.forEach((item) => optionsRef.current.onCommandComplete?.(item));
    });

    const unsubscribeExit = api.onExit((event) => {
      const item = { kind: 'exit' as const, event };
      if (queueFlightEvent(item)) return;
      if (!acceptedPtyIdsRef.current.has(event.sessionId)) {
        if (hasCurrentPendingCreate()) pendingEventsRef.current.push(item);
        return;
      }

      const result = applyExitEvent(sessionsRef.current, event);
      sessionsRef.current = result.next;
      setSessions(result.next);
    });

    if (!sameTaskAtStart) {
      completionCarryRef.current = new Map();
      completionMarkersRef.current.clear();
      pendingEventsRef.current.clear();
      acceptedPtyIdsRef.current = new Set();
      latestSequenceRef.current = new Map();
      const sameTaskSessions = sessionsRef.current.filter(
        (session) => session.taskSessionId === capturedTaskSessionId
      );
      const scopedSessions =
        sameTaskSessions.length > 0
          ? sameTaskSessions
          : [
              {
                id: `ts-${Date.now()}-${counterRef.current++}`,
                taskSessionId: capturedTaskSessionId,
                name: '',
                cwd: defaultCwd,
                electronSessionId: null,
                lines: [],
                status: initialStatus(),
                renderRevision: 0,
                resetRevision: 0,
              } satisfies SessionState,
            ];
      const scopedActiveId = scopedSessions.some(
        (session) => session.id === activeSessionIdRef.current
      )
        ? activeSessionIdRef.current
        : scopedSessions[0].id;
      sessionsRef.current = scopedSessions;
      activeSessionIdRef.current = scopedActiveId;
      setSessions(scopedSessions);
      setActiveSessionId(scopedActiveId);
    }
    coordinatorTaskSessionIdRef.current = capturedTaskSessionId;

    if (reconnectRequest) {
      const reconnect =
        reconnectRequest.method === 'reconnect'
          ? api.reconnect(reconnectRequest.request)
          : api.reconnectProject(reconnectRequest.request);
      void reconnect
        .then((response) => {
          const currentFlight = reconnectFlightRef.current;
          if (
            currentFlight?.generation !== capturedGeneration ||
            currentFlight.taskSessionId !== capturedTaskSessionId ||
            !isCurrentTerminalResult(
              capturedGeneration,
              capturedTaskSessionId,
              reconnectGenerationRef.current,
              currentTaskSessionIdRef.current
            )
          ) {
            return;
          }
          const snapshots: ReconnectTerminalSnapshot[] = response.sessions.map((snapshot) => ({
            ...snapshot,
            events: snapshot.events.map((event) =>
              event.kind === 'data'
                ? { kind: 'data' as const, event }
                : { kind: 'exit' as const, event }
            ),
          }));
          const authorizedSessionIds = new Set([
            ...snapshots.map((snapshot) => snapshot.sessionId),
            ...currentFlight.createdPtyIds,
          ]);
          const shouldTransferPendingCreate = hasCurrentPendingCreate();
          const liveEvents = settleTerminalFlightBacklog({
            flightBacklog: currentFlight.backlog,
            authorizedSessionIds,
            pendingCreateBacklog: pendingEventsRef.current,
            hasCurrentPendingCreate: shouldTransferPendingCreate,
          });
          reconnectFlightRef.current = null;
          const currentState: TerminalCoordinatorState = {
            taskSessionId: coordinatorTaskSessionIdRef.current,
            sessions: sessionsRef.current,
            activeSessionId: activeSessionIdRef.current,
            acceptedPtyIds: acceptedPtyIdsRef.current,
            latestSequence: latestSequenceRef.current,
            completionCarry: completionCarryRef.current,
          };
          const next = reconcileTerminalReconnectState({
            state: currentState,
            capturedGeneration,
            capturedTaskSessionId,
            currentGeneration: reconnectGenerationRef.current,
            currentTaskSessionId: currentTaskSessionIdRef.current,
            snapshots,
            liveEvents,
            preservedCreatedPtyIds: currentFlight.createdPtyIds,
          });
          if (next === currentState) return;
          commitTerminalCoordinatorState(next, {
            sessionsRef,
            acceptedPtyIdsRef,
            latestSequenceRef,
            completionCarryRef,
            publish: (nextSessions, nextActiveSessionId) => {
              activeSessionIdRef.current = nextActiveSessionId;
              setSessions(nextSessions);
              setActiveSessionId(nextActiveSessionId);
            },
          });
        })
        .catch(() => {
          const currentFlight = reconnectFlightRef.current;
          if (
            currentFlight?.generation !== capturedGeneration ||
            currentFlight.taskSessionId !== capturedTaskSessionId ||
            !isCurrentTerminalResult(
              capturedGeneration,
              capturedTaskSessionId,
              reconnectGenerationRef.current,
              currentTaskSessionIdRef.current
            )
          ) {
            return;
          }
          const shouldTransferPendingCreate = hasCurrentPendingCreate();
          const flightEvents = settleTerminalFlightBacklog({
            flightBacklog: currentFlight.backlog,
            authorizedSessionIds: acceptedPtyIdsRef.current,
            pendingCreateBacklog: pendingEventsRef.current,
            hasCurrentPendingCreate: shouldTransferPendingCreate,
          });
          reconnectFlightRef.current = null;
          const currentState: TerminalCoordinatorState = {
            taskSessionId: coordinatorTaskSessionIdRef.current,
            sessions: sessionsRef.current,
            activeSessionId: activeSessionIdRef.current,
            acceptedPtyIds: acceptedPtyIdsRef.current,
            latestSequence: latestSequenceRef.current,
            completionCarry: completionCarryRef.current,
          };
          const next = reconcileTerminalReconnectFailureState({
            state: currentState,
            capturedGeneration,
            capturedTaskSessionId,
            currentGeneration: reconnectGenerationRef.current,
            currentTaskSessionId: currentTaskSessionIdRef.current,
            flightEvents,
          });
          if (next === currentState) return;
          commitTerminalCoordinatorState(next, {
            sessionsRef,
            acceptedPtyIdsRef,
            latestSequenceRef,
            completionCarryRef,
            publish: (nextSessions, nextActiveSessionId) => {
              activeSessionIdRef.current = nextActiveSessionId;
              setSessions(nextSessions);
              setActiveSessionId(nextActiveSessionId);
            },
          });
        });
    } else {
      reconnectFlightRef.current = null;
    }

    return () => {
      unsubscribeData();
      unsubscribeExit();
      if (reconnectFlightRef.current?.generation === capturedGeneration) {
        reconnectFlightRef.current.backlog.clear();
        reconnectFlightRef.current = null;
      }
      if (reconnectGenerationRef.current === capturedGeneration) {
        reconnectGenerationRef.current += 1;
      }
    };
  }, [applyDataEvent, applyExitEvent, defaultCwd, scope, taskSessionId]);

  const startById = useCallback(
    async (id: string): Promise<void> => {
      if (startingRef.current.has(id)) return;

      const api = window.electronAPI?.terminal;
      if (!api) {
        updateSession(id, { status: 'unavailable' });
        return;
      }

      const current = sessionsRef.current.find((s) => s.id === id);
      if (!current || current.electronSessionId) return;

      startingRef.current.add(id);
      updateSession(id, { status: 'starting' });
      const capturedGeneration = reconnectGenerationRef.current;
      const capturedTaskSessionId = currentTaskSessionIdRef.current;
      pendingCreatesRef.current.set(id, {
        generation: capturedGeneration,
        taskSessionId: capturedTaskSessionId,
      });
      try {
        const currentScope = scopeRef.current;
        if (!currentScope) throw new Error('A terminal scope is required to start a terminal.');
        const request = buildTerminalScopeCreate(currentScope, current.initialDirectory);
        const created =
          request.method === 'create'
            ? await api.create(request.request)
            : await api.createProject(request.request);
        attachCreatedSession(id, created, capturedGeneration, capturedTaskSessionId);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to start terminal.';
        updateSession(id, { status: 'error' });
        appendLine(id, createLine('system', `${message}\n`));
      } finally {
        finalizePendingTerminalCreate(pendingCreatesRef.current, id, pendingEventsRef.current);
        startingRef.current.delete(id);
      }
    },
    [updateSession, appendLine, attachCreatedSession]
  );

  const writeById = useCallback(
    (id: string, data: string, options?: TerminalWriteOptions) => {
      const api = window.electronAPI?.terminal;
      if (!api) {
        updateSession(id, { status: 'unavailable' });
        return;
      }

      const current = sessionsRef.current.find((s) => s.id === id);
      if (!current) return;

      const doWrite = async (electronSessionId: string, cwd = current.cwd) => {
        const displayText = options?.displayText ?? data;
        const startedLineCount =
          sessionsRef.current.find((s) => s.id === id)?.lines.length ?? current.lines.length;
        appendLine(id, createLine('input', `${displayText}\n`));
        if (options?.markerId) {
          completionMarkersRef.current.set(options.markerId, {
            sessionId: id,
            electronSessionId,
            startedLineCount,
            cwd,
          });
        }
        const result = await api.write(electronSessionId, `${data}\n`);
        if (!result.ok) {
          if (options?.markerId) completionMarkersRef.current.delete(options.markerId);
          updateSession(id, { status: 'error' });
          appendLine(id, createLine('system', `${result.error || 'Terminal write failed.'}\n`));
        }
      };

      if (current.electronSessionId) {
        void doWrite(current.electronSessionId);
        return;
      }

      if (startingRef.current.has(id)) return;
      startingRef.current.add(id);
      const capturedGeneration = reconnectGenerationRef.current;
      const capturedTaskSessionId = currentTaskSessionIdRef.current;
      pendingCreatesRef.current.set(id, {
        generation: capturedGeneration,
        taskSessionId: capturedTaskSessionId,
      });
      void (async () => {
        try {
          const currentScope = scopeRef.current;
          if (!currentScope) throw new Error('A terminal scope is required to start a terminal.');
          const request = buildTerminalScopeCreate(currentScope, current.initialDirectory);
          const created =
            request.method === 'create'
              ? await api.create(request.request)
              : await api.createProject(request.request);
          const attached = attachCreatedSession(
            id,
            created,
            capturedGeneration,
            capturedTaskSessionId
          );
          if (!attached) return;
          await doWrite(created.sessionId, created.cwd);
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Failed to start terminal.';
          updateSession(id, { status: 'error' });
          appendLine(id, createLine('system', `${message}\n`));
        } finally {
          finalizePendingTerminalCreate(pendingCreatesRef.current, id, pendingEventsRef.current);
          startingRef.current.delete(id);
        }
      })();
    },
    [updateSession, appendLine, attachCreatedSession]
  );

  const stopById = useCallback(
    async (id: string) => {
      const api = window.electronAPI?.terminal;
      const current = sessionsRef.current.find((s) => s.id === id);
      if (!api || !current?.electronSessionId) return;
      const result = await api.kill(current.electronSessionId);
      try {
        assertTerminalKillAcknowledged(result);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Failed to stop terminal.';
        appendLine(id, createLine('system', `${message}\n`));
        throw error;
      }
      updateSession(id, { electronSessionId: null, status: 'exited' });
    },
    [appendLine, updateSession]
  );

  const clearById = useCallback(
    (id: string) => {
      const current = sessionsRef.current.find((session) => session.id === id);
      if (!current) return;
      updateSession(id, {
        lines: [],
        renderRevision: current.renderRevision + 1,
        resetRevision: current.resetRevision + 1,
      });
    },
    [updateSession]
  );

  const createSession = useCallback(
    (name?: string, directory?: string): string => {
      const nextIndex = counterRef.current++;
      const newId = `ts-${Date.now()}-${nextIndex}`;
      const newSession: SessionState = {
        id: newId,
        taskSessionId: currentTaskSessionIdRef.current,
        name: name || '',
        cwd: defaultCwd,
        ...(directory ? { initialDirectory: directory } : {}),
        electronSessionId: null,
        lines: [],
        status: initialStatus(),
        renderRevision: 0,
        resetRevision: 0,
      };
      const nextSessions = [...sessionsRef.current, newSession];
      sessionsRef.current = nextSessions;
      activeSessionIdRef.current = newId;
      setSessions(nextSessions);
      setActiveSessionId(newId);
      return newId;
    },
    [defaultCwd]
  );

  const renameSession = useCallback(
    async (id: string, name: string) => {
      const session = sessionsRef.current.find((item) => item.id === id);
      if (!session) return false;
      if (!session.electronSessionId) {
        updateSession(id, { name });
        return true;
      }
      const rename = window.electronAPI?.terminal?.rename;
      if (!rename) {
        appendLine(id, createLine('system', 'Terminal rename is unavailable.\n'));
        return false;
      }
      try {
        const result = await rename(session.electronSessionId, name);
        if (!result.ok) throw new Error(result.error || 'Failed to rename terminal.');
        updateSession(id, { name });
        return true;
      } catch (error) {
        appendLine(
          id,
          createLine(
            'system',
            `${error instanceof Error ? error.message : 'Failed to rename terminal.'}\n`
          )
        );
        return false;
      }
    },
    [appendLine, updateSession]
  );

  const killSession = useCallback(
    async (id: string) => {
      const target = sessionsRef.current.find((session) => session.id === id);
      if (target?.electronSessionId) {
        const api = window.electronAPI?.terminal;
        if (!api) return;
        try {
          const result = await api.kill(target.electronSessionId);
          assertTerminalKillAcknowledged(result);
        } catch (error) {
          appendLine(
            id,
            createLine(
              'system',
              `${error instanceof Error ? error.message : 'Failed to close terminal.'}\n`
            )
          );
          return;
        }
      }
      const remaining = sessionsRef.current.filter((session) => session.id !== id);
      if (remaining.length === 0) {
        const firstId = `ts-${Date.now()}-0`;
        remaining.push({
          id: firstId,
          taskSessionId: currentTaskSessionIdRef.current,
          name: '',
          cwd: defaultCwd,
          electronSessionId: null,
          lines: [],
          status: initialStatus(),
          renderRevision: 0,
          resetRevision: 0,
        });
        activeSessionIdRef.current = firstId;
        setActiveSessionId(firstId);
      } else if (id === activeSessionIdRef.current) {
        activeSessionIdRef.current = remaining[0].id;
        setActiveSessionId(remaining[0].id);
      }
      sessionsRef.current = remaining;
      setSessions(remaining);
    },
    [appendLine, defaultCwd]
  );

  const terminalSessions: TerminalSession[] = sessions.map((s) => ({
    id: s.id,
    electronSessionId: s.electronSessionId ?? undefined,
    taskSessionId: s.taskSessionId,
    name: s.name,
    cwd: s.cwd,
    lines: s.lines,
    status: s.status,
    renderRevision: s.renderRevision,
    resetRevision: s.resetRevision,
    start: () => startById(s.id),
    stop: () => stopById(s.id),
    write: (data: string, options?: TerminalWriteOptions) => writeById(s.id, data, options),
    clear: () => clearById(s.id),
  }));

  const scopedTerminalState = selectTerminalSessionsForTask(
    terminalSessions,
    activeSessionId,
    taskSessionId
  );
  const activateSession = useCallback((id: string) => {
    activeSessionIdRef.current = id;
    setActiveSessionId(id);
  }, []);

  return {
    sessions: scopedTerminalState.sessions,
    activeSessionId: scopedTerminalState.activeSessionId,
    setActiveSessionId: activateSession,
    createSession,
    renameSession,
    startSession: startById,
    killSession,
    activeSession: scopedTerminalState.activeSession,
  };
}
