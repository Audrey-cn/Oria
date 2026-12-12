import { reportRendererFailure } from '../../../shared/lib/rendererDiagnostics';
import {
  formatOriaCoreComposerError,
  mapOriaCoreComposerError,
} from '../../../shared/lib/oria-core/composer-errors';
import { completedOriaCoreProcessIds } from '../model/oriaCoreWorkbenchNavigation';
import type { OriaCoreChatStatePorts, OriaCoreRefreshSessions } from './oriaCoreChatPorts';
import { useOriaCoreConversationCreation } from './useOriaCoreConversationCreation';
import { useOriaCoreSemanticArchiveActions } from './useOriaCoreSemanticArchiveActions';
import { useOriaCoreChatSubscription } from './useOriaCoreChatSubscription';
import {
  isBackgroundGatewayFailure,
  isPendingSessionOwner,
  isUnsupportedHistoryPage,
  readWorkbenchSnapshot,
} from '../model/workbenchSessionReads';
import {
  useOriaCorePromptResponses,
  useOriaCorePromptSubmission,
} from './useOriaCorePromptActions';
import { useOriaCoreHistoryPagination } from './useOriaCoreHistoryPagination';
import { useOriaCoreSessionPrewarming } from './useOriaCoreSessionPrewarming';
import { useOriaCoreMessageEditing } from './useOriaCoreMessageEditing';
import {
  formatOriaCoreChatProjectionErrors,
  formatOriaCoreDesktopError,
} from './oriaCoreDesktopErrorFormatting';
import { useAppStore } from '../../../stores/useAppStore';
import type { ChatMessage } from '../../../entities/session';
import { tLang } from '../../../shared/i18n';
import { isMainWorkspaceWindow } from '../../../shared/lib/workspaceWindow';
import { userMessageDisplayText } from '../../../shared/utils/userMessageDisplayText';
import { sessionDeleteErrorKey } from '../model/sessionDeleteError';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import type {
  OriaCoreApprovalView,
  OriaCoreChatProjection,
  OriaCoreHistoryMessageView,
  OriaCoreHostEventView,
  OriaCoreProjectedMessage,
  OriaCoreProfileHandoffCatalog,
  OriaCoreSemanticArchiveOperationView,
  OriaCoreSessionView,
  OriaCoreSessionWorkspaceRequest,
} from '../model/types';

// 公共 API 兼容：authority 面继续从本模块导出（B4 拆分）。
export * from './useOriaCoreChatAuthority';
import {
  emptyOriaCoreChatProjection,
  isOriaCoreTurnCompletion,
  projectOriaCoreReaction,
  replayBufferedPendingPrompt,
} from '../model/projectOriaCoreEvent';
import { interruptOriaCoreTools } from '../model/oriaCoreActivityAdapter';
import { emptyOriaCoreSubagentActivityProjection } from '../model/projectOriaCoreSubagentActivity';
import {
  restoreSubagentSnapshotOrEmpty,
  saveSubagentSnapshot,
} from '../model/oriaCoreSubagentSnapshot';
import {
  adoptOriaCoreSessionWorkspaceCwd,
  projectOriaCoreArchivedSessions,
  ORIA_CORE_HISTORY_WINDOW_SIZE,
  mergeOriaCoreTools,
  projectOriaCoreHistory,
  projectOriaCoreProductMessages,
  projectOriaCoreProductSessions,
  readOriaCorePromptCacheUsage,
  type OriaCorePromptCacheUsage,
} from '../model/projectOriaCoreProductShell';
import {
  forgetCachedSessionMessages,
  getCachedSessionMessages,
  setCachedSessionMessages,
} from '../model/sessionHistoryCache';
import {
  createHistoryWarmupQueue,
  invalidateWorkbenchHistoryPrefetch,
  prefetchWorkbenchHistory,
  workbenchHistoryKey,
} from '../model/workbenchHistoryPrefetch';
import {
  emptyOriaCoreLiveTurn,
  forgetOriaCoreLiveTurn,
  oriaCoreSessionSummaryRunning,
  parkOriaCoreLiveTurn,
  reconcileOriaCoreListedRunState,
  snapshotOriaCoreLiveTurn,
  updateOriaCoreSessionRunning,
} from '../model/oriaCoreLiveTurn';
import {
  projectProfileHandoffWorkflows,
  projectProvisionalProfileHandoffWorkflows,
} from '../model/profileHandoffWorkflows';
import { runOriaCoreSessionBatch } from '../model/runOriaCoreSessionBatch';
import { reconcileApprovalSnapshot, removeApprovalSession } from '../model/oriaCoreApprovalState';
import {
  isLegacySessionListScopeError,
  listOriaCoreProfileScopes,
  readOriaCoreSessionPage,
} from '../model/oriaCoreProfileCatalog';
import { isOriaCoreSessionOpenable } from '../model/oriaCoreSessionOpenability';
import {
  readOriaCoreSidebarBootstrap,
  writeOriaCoreSidebarSessions,
} from '../model/oriaCoreSidebarBootstrapCache';

import {
  OriaCoreApprovalSnapshotAuthority,
  OriaCoreHostEventRelay,
  OriaCoreSessionActionAuthority,
  OriaCoreSessionHydrationAuthority,
  canonicalOriaCorePublicProfile,
  createOriaCoreArchivedSessionDeletionLedger,
  deleteOriaCoreArchivedSessions,
  emptySemanticArchiveOperation,
  errorMessage,
  isHandoffCatalogUnavailable,
  mutateOriaCoreProfileHandoffWorkflow,
  projectProfileSessionPartitions,
  sameDurableSession,
  record,
  reassignOriaCoreSessionWorkspace,
  renameOriaCoreProfileHandoffWorkflow,
  startingStatus,
} from './useOriaCoreChatAuthority';
import type {
  OriaCoreCommittedSessionCloseReceipt,
  OriaCoreHydrationResult,
  OriaCoreSessionCloseReceipt,
  OriaCoreSessionRefreshResult,
  OriaCoreSessionWorkspaceReassignmentRequest,
} from './useOriaCoreChatAuthority';

const promptCacheTurn = Symbol('promptCacheTurn');
type ProjectionWithPromptCache = OriaCoreChatProjection & {
  [promptCacheTurn]?: {
    sessionId: string;
    usage?: OriaCorePromptCacheUsage;
    messageId?: string;
  };
};

export function projectOriaCoreLivePromptCache(
  previous: ProjectionWithPromptCache,
  next: ProjectionWithPromptCache,
  event: OriaCoreHostEventView
): ProjectionWithPromptCache {
  const sessionId = event.session_id;
  if (!sessionId || sessionId !== next.activeSessionId) return next;
  if (event.type === 'message.start' || event.type === 'turn.start') {
    return { ...next, [promptCacheTurn]: { sessionId } };
  }
  const isMessageComplete = event.type === 'message.complete';
  if (
    !isMessageComplete &&
    event.type !== 'turn.completed' &&
    event.type !== 'usage.update' &&
    event.type !== 'session.usage'
  )
    return next;

  const payload = record(event.payload);
  const usage = readOriaCorePromptCacheUsage(payload);
  // A cumulative session snapshot is not evidence of RPE savings or verification on this turn.
  if (event.type === 'session.usage' && usage) {
    delete usage.rpeSavedTokens;
    delete usage.rpeVerifiedArtifacts;
    delete usage.rpeTotalArtifacts;
    if (!Object.keys(usage).length) return next;
  }
  const active = previous[promptCacheTurn];
  const turn = active?.sessionId === sessionId ? active : { sessionId };
  if (!isMessageComplete && !usage) return next;
  let messageId = turn.messageId;
  if (isMessageComplete) {
    // A completion can append a final reply or promote an interim bubble.
    // Match the reducer's changed row within the current user turn.
    for (let index = next.messages.length - 1; index >= 0; index -= 1) {
      const message = next.messages[index];
      if (message.role === 'user' && !message.midTurnSteer) break;
      if (
        message.role === 'assistant' &&
        !message.interim &&
        message !== previous.messages[index]
      ) {
        messageId = message.id;
        break;
      }
    }
  }
  if (!messageId) {
    if (isMessageComplete) return { ...next, [promptCacheTurn]: { sessionId } };
    if (previous.activeTurnStatus !== 'running') return next;
    return { ...next, [promptCacheTurn]: { sessionId, usage: { ...turn.usage, ...usage } } };
  }

  const messageIndex = next.messages.findIndex((message) => message.id === messageId);
  if (
    messageIndex < 0 ||
    next.messages
      .slice(messageIndex + 1)
      .some((message) => message.role === 'user' && !message.midTurnSteer)
  )
    return next;
  const message = next.messages[messageIndex];
  // The gateway's live ticks can carry exact counters omitted by the final frame.
  // A late session snapshot only fills gaps in a completed message's own usage.
  const existing = readOriaCorePromptCacheUsage(message);
  const combined =
    event.type === 'session.usage'
      ? { ...usage, ...existing }
      : { ...turn.usage, ...existing, ...usage };
  const messages = [...next.messages];
  if (Object.keys(combined).length) {
    messages[messageIndex] = { ...message, metadata: { ...message.metadata, usage: combined } };
  }
  return { ...next, messages, [promptCacheTurn]: { sessionId, messageId } };
}

function mergeHydratedMessagesPreservingInFlight(
  currentMessages: OriaCoreProjectedMessage[],
  hydratedMessages: OriaCoreProjectedMessage[]
): OriaCoreProjectedMessage[] {
  if (hydratedMessages.length === 0) return currentMessages;

  const matched = new Set<number>();
  const preservedUsage = new Map<number, OriaCorePromptCacheUsage>();
  const optimisticUsers = new Map<number, string>();
  const before = new Map<number, OriaCoreProjectedMessage[]>();
  let pending: OriaCoreProjectedMessage[] = [];
  for (let position = 0; position < currentMessages.length; position += 1) {
    const message = currentMessages[position];
    let index = hydratedMessages.findIndex(
      (row, i) =>
        !matched.has(i) &&
        (row.id === message.id || (message.rowId !== undefined && row.rowId === message.rowId))
    );
    if (index < 0) {
      index = hydratedMessages.findIndex(
        (row, i) =>
          !matched.has(i) &&
          row.role === message.role &&
          row.midTurnSteer === message.midTurnSteer &&
          (message.midTurnSteer
            ? row.content.trim() === message.content.trim()
            : row.content === message.content)
      );
    }
    if (index < 0 && message.role === 'user') {
      const visible = userMessageDisplayText(message.content).trim();
      if (visible) {
        index = hydratedMessages.findIndex(
          (row, i) =>
            !matched.has(i) &&
            row.role === 'user' &&
            row.midTurnSteer === message.midTurnSteer &&
            userMessageDisplayText(row.content).trim() === visible
        );
      }
    }
    if (index < 0 && message.id.startsWith('user-steer-')) {
      // Oria Core drains adjacent steers as a single newline-joined history row.
      let combined = message.content.trim();
      for (let end = position + 1; currentMessages[end]?.id.startsWith('user-steer-'); end += 1) {
        combined += `\n${currentMessages[end].content.trim()}`;
        index = hydratedMessages.findIndex(
          (row, i) => !matched.has(i) && row.midTurnSteer && row.content.trim() === combined
        );
        if (index >= 0) {
          position = end;
          break;
        }
      }
    }
    if (index >= 0) {
      matched.add(index);
      if (
        message.role === 'user' &&
        !message.midTurnSteer &&
        hydratedMessages[index].rowId !== undefined
      ) {
        const localId =
          message.optimisticUserId ??
          (message.rowId === undefined && /^user-\d+$/.test(message.id) ? message.id : undefined);
        if (localId) optimisticUsers.set(index, localId);
      }
      const usage = readOriaCorePromptCacheUsage(message);
      if (usage) preservedUsage.set(index, usage);
      if (pending.length) {
        before.set(index, [...(before.get(index) ?? []), ...pending]);
        pending = [];
      }
    } else if (/^(?:user-|oria-core-|hermes-)/.test(message.id)) {
      // Only local optimistic/event rows survive a lagging IPC snapshot. Once
      // history acknowledges them they acquire history IDs, so later rewinds
      // can still remove obsolete persisted rows normally.
      pending.push(message);
    }
  }
  if (!before.size && !pending.length && !preservedUsage.size && !optimisticUsers.size)
    return hydratedMessages;
  return [
    ...hydratedMessages.flatMap((message, index) => {
      const usage = preservedUsage.get(index);
      const row = usage
        ? {
            ...message,
            metadata: {
              ...message.metadata,
              usage: { ...usage, ...readOriaCorePromptCacheUsage(message) },
            },
          }
        : message;
      const optimisticUserId = optimisticUsers.get(index);
      return [...(before.get(index) ?? []), optimisticUserId ? { ...row, optimisticUserId } : row];
    }),
    ...pending,
  ];
}

function restoreCachedMessages(messages: ChatMessage[]): OriaCoreProjectedMessage[] {
  return messages.map(({ timestamp, oriaCoreRowId, source: _source, ...message }) => ({
    ...message,
    timestamp: timestamp.toISOString(),
    ...(oriaCoreRowId === undefined ? {} : { rowId: oriaCoreRowId }),
  }));
}

function durableSessionKey(
  session: Pick<OriaCoreSessionView, 'profile' | 'storedSessionId'>
): string {
  return JSON.stringify([canonicalOriaCorePublicProfile(session.profile), session.storedSessionId]);
}

function creationWorkspaceKey(workspace: {
  profile?: string | null;
  workspaceKind: 'project' | 'projectless';
  projectId?: string | null;
  cwd?: string | null;
}): string {
  return JSON.stringify([
    canonicalOriaCorePublicProfile(workspace.profile ?? null),
    workspace.workspaceKind,
    workspace.workspaceKind === 'project' ? workspace.projectId : null,
    workspace.workspaceKind === 'project' ? workspace.cwd : null,
  ]);
}

export function useOriaCoreChat() {
  const [projection, setProjection] = useState<OriaCoreChatProjection>(() => {
    const initial = emptyOriaCoreChatProjection(startingStatus);
    const cached = readOriaCoreSidebarBootstrap();
    return cached
      ? {
          ...initial,
          sessions: cached.sessions
            .filter(isOriaCoreSessionOpenable)
            .map((session) => ({ ...session, projectId: null })),
        }
      : initial;
  });
  // A passive catalog refresh can resolve its own failure, never a failed send or mutation.
  const [actionError, setError] = useState<string | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [historyError, setHistoryError] = useState<{ sessionId: string; message: string } | null>(
    null
  );
  const [approvalError, setApprovalError] = useState<{ sessionId: string; message: string } | null>(
    null
  );
  const error =
    actionError ??
    (historyError?.sessionId === projection.activeSessionId ? historyError.message : null) ??
    catalogError ??
    (approvalError?.sessionId === projection.activeSessionId ? approvalError.message : null);
  // Classify before localization removes the IPC context. Never log a prompt,
  // an exception message, a session id, or a workspace path.
  const errorSource =
    actionError !== null || historyError?.sessionId === projection.activeSessionId
      ? 'action'
      : catalogError !== null
        ? 'catalog'
        : 'approvals';
  useEffect(() => {
    if (!error) return;
    const { kind } = mapOriaCoreComposerError(error);
    if (kind === 'connectionLost' || kind === 'requestTimeout' || kind === 'unknown')
      reportRendererFailure(errorSource, {
        code: isLegacySessionListScopeError(error) ? 'sessionScopeContract' : kind,
      });
  }, [error, errorSource]);
  const [loadingSessionId, setLoadingSessionId] = useState<string | null>(null);
  const language = useAppStore((s) => s.settings.language) ?? 'en';
  const [deletionErrorKey, setDeletionError] = useState<string | null>(null);
  const deletionError = deletionErrorKey ? tLang(language, deletionErrorKey) : null;
  const [semanticArchiveOperation, setSemanticArchiveOperation] =
    useState<OriaCoreSemanticArchiveOperationView>(emptySemanticArchiveOperation);
  const [queueOwnerSessionId, setQueueOwnerSessionId] = useState<string | null>(null);
  const [ownedSessionIds, setOwnedSessionIds] = useState<ReadonlySet<string>>(() => new Set());
  // Status and approval events can arrive before React commits the ownership update.
  const ownedSessionIdsRef = useRef(ownedSessionIds);
  const markSessionOwned = useCallback((sessionId: string) => {
    if (ownedSessionIdsRef.current.has(sessionId)) return;
    ownedSessionIdsRef.current = new Set(ownedSessionIdsRef.current).add(sessionId);
    setOwnedSessionIds(ownedSessionIdsRef.current);
  }, []);
  const revokeSessionOwnership = useCallback((sessionId: string) => {
    if (!ownedSessionIdsRef.current.has(sessionId)) return;
    const next = new Set(ownedSessionIdsRef.current);
    next.delete(sessionId);
    ownedSessionIdsRef.current = next;
    setOwnedSessionIds(next);
  }, []);
  const [provisionalSessionId, setProvisionalSessionId] = useState<string | null>(null);
  // Sidebar bootstrap rows are intentionally display-only. This becomes true
  // only after a non-stale session.list refresh has committed for this renderer.
  const [sessionsAreAuthoritative, setSessionsAreAuthoritative] = useState(false);
  const activeSessionRef = useRef<string | null>(null);
  const activeWorkspaceSessionRef = useRef<string | null>(null);
  const sessionTimestampRef = useRef(
    new Map(
      projection.sessions.flatMap((session) =>
        session.updatedAt ? [[session.sessionId, session.updatedAt] as const] : []
      )
    )
  );
  const sessionWorkspaceKindRef = useRef(
    new Map(projection.sessions.map((session) => [session.sessionId, session.workspaceKind]))
  );
  const sessionProjectIdRef = useRef(
    new Map(projection.sessions.map((session) => [session.sessionId, session.projectId]))
  );
  const sessionCwdRef = useRef(
    new Map(projection.sessions.map((session) => [session.sessionId, session.cwd]))
  );
  const sessionIdentityRef = useRef(
    new Map(
      projection.sessions.map((session) => [
        session.sessionId,
        { profile: session.profile, storedSessionId: session.storedSessionId },
      ])
    )
  );
  const profileHandoffCatalogRef = useRef<OriaCoreProfileHandoffCatalog>({
    workflows: [],
    handoffs: [],
    tombstones: [],
  });
  const profileHandoffCatalogAuthoritativeRef = useRef(false);
  const sessionOrderRef = useRef<string[]>(projection.sessions.map((session) => session.sessionId));
  const hydrationGenerationRef = useRef(0);
  const userIntentGenerationRef = useRef(0);
  const pendingHydrationRef = useRef<{
    sessionId: string;
    generation: number;
    observedRunning?: boolean;
  } | null>(null);
  const hydrationRequestRef = useRef<{
    sessionId: string;
    generation: number;
    isCurrent(): boolean;
    promise: Promise<OriaCoreHydrationResult>;
  } | null>(null);
  const hydratedSessionRef = useRef<{ sessionId: string; userIntent: number } | null>(null);
  const hydrationAuthorityRef = useRef<OriaCoreSessionHydrationAuthority | null>(null);
  if (!hydrationAuthorityRef.current) {
    hydrationAuthorityRef.current = new OriaCoreSessionHydrationAuthority({
      activateWorkspace: (sessionId) => window.electronAPI.oriaCore.activateWorkspace(sessionId),
    });
  }
  const sessionRefreshVersionRef = useRef(0);
  const runtimeReadEpochRef = useRef(0);
  const retryRuntimeReadRef = useRef<(() => Promise<void>) | null>(null);
  // Creation receipts outrank a list snapshot until that exact Profile/stored
  // identity is first acknowledged. Bootstrap rows never enter this ledger.
  const unlistedCreatedSessionsRef = useRef(new Map<string, OriaCoreSessionView>());
  // A creation announcement is single-use even after the row leaves recents.
  // Keep its durable identity across list replacement and explicit removal.
  const observedSessionCreationsRef = useRef(new Set<string>());
  const pendingConversationStartsRef = useRef(
    new Set<{ workspace: OriaCoreSessionWorkspaceRequest }>()
  );
  const failedCreationWorkspacesRef = useRef(new Set<string>());
  const creationEventRefreshRef = useRef<OriaCoreRefreshSessions | null>(null);
  const setCreatedProjection = useCallback<typeof setProjection>((update) => {
    setProjection((current) => {
      const next = typeof update === 'function' ? update(current) : update;
      for (const session of next.sessions) {
        observedSessionCreationsRef.current.add(durableSessionKey(session));
        if (!current.sessions.some((existing) => sameDurableSession(existing, session))) {
          unlistedCreatedSessionsRef.current.set(session.sessionId, session);
        }
      }
      for (const [sessionId] of unlistedCreatedSessionsRef.current) {
        if (!next.sessions.some((session) => session.sessionId === sessionId)) {
          unlistedCreatedSessionsRef.current.delete(sessionId);
        }
      }
      return next;
    });
  }, []);
  const mountedRef = useRef(true);
  const profileHandoffReconciliationRef = useRef<Promise<void> | null>(null);
  const archivedSessionDeletionLedgerRef = useRef(createOriaCoreArchivedSessionDeletionLedger());
  const semanticRequestVersionRef = useRef(0);
  const semanticInFlightRef = useRef(false);
  const approvalSnapshotAuthorityRef = useRef(new OriaCoreApprovalSnapshotAuthority());
  const hostEventRelayRef = useRef(new OriaCoreHostEventRelay());
  const approvalsBySessionRef = useRef(projection.approvalsBySession);
  const pendingApprovalSessionIdsRef = useRef(new Set<string>());
  const approvalRefreshInFlightRef = useRef(new Map<string, Promise<void>>());
  /** T-1 分页：缓存每个 sessionId 的完整原始历史（供 loadMore 使用）。 */
  const cachedHistoryRef = useRef<Map<string, readonly OriaCoreHistoryMessageView[]>>(new Map());
  const historyWarmupRef = useRef<ReturnType<typeof createHistoryWarmupQueue> | null>(null);
  const historyPrefetchSessionsRef = useRef(new Map<string, OriaCoreSessionView>());
  const renderedHistoryRef = useRef(new WeakSet<readonly OriaCoreHistoryMessageView[]>());
  const cachedHistoryPageRef = useRef(
    new Map<
      string,
      {
        sessionId: string;
        cursor: number | null;
        pending: boolean;
        prefetch?: { api: Window['electronAPI']['oriaCore']; key: string };
      }
    >()
  );
  const historyPageRef = useRef<{
    sessionId: string;
    cursor: number | null;
    pending: boolean;
  } | null>(null);
  const chatState = {
    activeSessionRef,
    activeWorkspaceSessionRef,
    sessionTimestampRef,
    sessionWorkspaceKindRef,
    sessionProjectIdRef,
    sessionCwdRef,
    sessionIdentityRef,
    sessionOrderRef,
    hydrationGenerationRef,
    userIntentGenerationRef,
    pendingHydrationRef,
    sessionRefreshVersionRef,
    semanticRequestVersionRef,
    semanticInFlightRef,
    approvalSnapshotAuthorityRef,
    hostEventRelayRef,
    approvalsBySessionRef,
    pendingApprovalSessionIdsRef,
    cachedHistoryRef,
    historyPageRef,
    setProjection,
    setError,
    setQueueOwnerSessionId,
    setProvisionalSessionId,
    setSemanticArchiveOperation,
  } satisfies OriaCoreChatStatePorts;

  const subscribeHostEvents = useCallback(
    (listener: (event: OriaCoreHostEventView) => void) =>
      hostEventRelayRef.current.subscribe(listener),
    []
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      sessionRefreshVersionRef.current += 1;
      runtimeReadEpochRef.current += 1;
      historyPageRef.current = null;
    };
  }, []);

  useEffect(() => {
    approvalsBySessionRef.current = projection.approvalsBySession;
  }, [projection.approvalsBySession]);

  useLayoutEffect(() => {
    for (const session of [...projection.sessions, ...(projection.archivedSessions ?? [])]) {
      observedSessionCreationsRef.current.add(durableSessionKey(session));
      if (unlistedCreatedSessionsRef.current.has(session.sessionId)) {
        unlistedCreatedSessionsRef.current.set(session.sessionId, session);
      }
    }
  }, [projection.sessions, projection.archivedSessions]);

  useEffect(
    () =>
      hostEventRelayRef.current.subscribe((event) => {
        if (event.type !== 'session.created') return;
        const row = record(event.payload);
        if (
          typeof row.sessionId !== 'string' ||
          !row.sessionId ||
          (event.session_id !== undefined && event.session_id !== row.sessionId) ||
          typeof row.storedSessionId !== 'string' ||
          !row.storedSessionId ||
          !(row.profile === null || typeof row.profile === 'string') ||
          !(row.workspaceKind === 'project' || row.workspaceKind === 'projectless') ||
          !(row.cwd === null || typeof row.cwd === 'string') ||
          !(row.projectId === null || typeof row.projectId === 'string') ||
          !(row.parentSessionId === null || typeof row.parentSessionId === 'string') ||
          !(row.title === null || typeof row.title === 'string') ||
          typeof row.updatedAt !== 'string' ||
          !Number.isFinite(Date.parse(row.updatedAt)) ||
          typeof row.pinned !== 'boolean' ||
          !('semanticArchive' in row)
        )
          return;
        const session = {
          ...row,
          profile: canonicalOriaCorePublicProfile(row.profile),
          title:
            row.title ||
            (typeof row.first_prompt === 'string' ? row.first_prompt.slice(0, 28) : null),
        } as unknown as OriaCoreSessionView;
        if (!isOriaCoreSessionOpenable(session)) return;
        const identityKey = durableSessionKey(session);
        if (observedSessionCreationsRef.current.has(identityKey)) return;
        observedSessionCreationsRef.current.add(identityKey);
        // A runtime can announce creation before its policy and first prompt
        // are accepted. The local transaction is the commit authority for its
        // captured Profile/workspace; its accepted setter inserts the full row.
        if (
          [...pendingConversationStartsRef.current].some(
            ({ workspace }) => creationWorkspaceKey(workspace) === creationWorkspaceKey(session)
          )
        )
          return;
        // A first announcement may arrive only after its transaction failed.
        // Its runtime ID was never committed locally, so only session.list can
        // distinguish it from a later accepted creation in the same workspace.
        if (failedCreationWorkspacesRef.current.has(creationWorkspaceKey(session))) {
          void creationEventRefreshRef
            .current?.({ requiredProfiles: [session.profile] })
            .catch(() => undefined);
          return;
        }
        // A delayed duplicate must not re-open the retention window after the
        // list has acknowledged this identity or replace another Profile's ID.
        if (
          sessionIdentityRef.current.has(session.sessionId) ||
          [...sessionIdentityRef.current.values()].some((identity) =>
            sameDurableSession(identity, session)
          )
        )
          return;
        sessionRefreshVersionRef.current += 1;
        sessionTimestampRef.current.set(session.sessionId, session.updatedAt!);
        sessionWorkspaceKindRef.current.set(session.sessionId, session.workspaceKind);
        sessionProjectIdRef.current.set(session.sessionId, session.projectId);
        sessionCwdRef.current.set(session.sessionId, session.cwd);
        sessionIdentityRef.current.set(session.sessionId, {
          profile: session.profile,
          storedSessionId: session.storedSessionId,
        });
        sessionOrderRef.current = [
          session.sessionId,
          ...sessionOrderRef.current.filter((id) => id !== session.sessionId),
        ];
        unlistedCreatedSessionsRef.current.set(session.sessionId, session);
        setProjection((current) => ({
          ...current,
          sessions: [
            session,
            ...current.sessions.filter((existing) => !sameDurableSession(existing, session)),
          ],
        }));
      }),
    []
  );

  // Cache committed live rows as well as hydrated history. Returning to a thread
  // must not roll its last completed turn back to an older IPC snapshot.
  useLayoutEffect(() => {
    const sessionId = projection.activeSessionId;
    if (!sessionId || (loadingSessionId === sessionId && projection.messages.length === 0)) return;
    if (
      projection.messages.length === 0 &&
      !cachedHistoryRef.current.has(sessionId) &&
      getCachedSessionMessages(sessionId) === undefined
    )
      return;
    setCachedSessionMessages(
      sessionId,
      projectOriaCoreProductMessages(
        projection.messages,
        sessionTimestampRef.current.get(sessionId) ?? new Date(0).toISOString()
      )
    );
    const history = cachedHistoryRef.current.get(sessionId);
    if (history) renderedHistoryRef.current.add(history);
  }, [projection.activeSessionId, projection.messages, loadingSessionId]);

  const historyApi = globalThis.window?.electronAPI?.oriaCore;
  const canWarmHistory =
    sessionsAreAuthoritative && projection.status.state === 'ready' && isMainWorkspaceWindow();
  useOriaCoreSessionPrewarming(
    projection.sessions,
    canWarmHistory && !historyApi?.prefetchHistoryWindow
  );
  useLayoutEffect(() => {
    if (!canWarmHistory || !historyApi?.prefetchHistoryWindow) return;
    const queue = createHistoryWarmupQueue();
    historyWarmupRef.current = queue;
    return () => {
      historyWarmupRef.current = null;
      queue.cancel();
    };
  }, [canWarmHistory, historyApi]);

  useLayoutEffect(() => {
    if (!canWarmHistory && historyApi && historyPrefetchSessionsRef.current.size) {
      invalidateWorkbenchHistoryPrefetch(historyApi);
    }
    const rows = canWarmHistory && historyApi?.prefetchHistoryWindow ? projection.sessions : [];
    const listed = new Map(rows.map((row) => [row.sessionId, row]));
    historyPrefetchSessionsRef.current = listed;
    // Only untouched previews expire with the catalog. Activation replaces the
    // page descriptor, preserving hydrated history, live rows and pagination.
    for (const [id, { prefetch }] of cachedHistoryPageRef.current) {
      if (!prefetch) continue;
      const row = listed.get(id);
      if (row && prefetch.api === historyApi && prefetch.key === workbenchHistoryKey(row)) continue;
      cachedHistoryPageRef.current.delete(id);
      cachedHistoryRef.current.delete(id);
    }
  }, [projection.sessions, historyApi, canWarmHistory]);

  useLayoutEffect(() => {
    if (
      provisionalSessionId &&
      !projection.sessions.some((session) => session.sessionId === provisionalSessionId)
    ) {
      setProvisionalSessionId(null);
    }
  }, [projection.sessions, provisionalSessionId]);

  const invalidateRuntimeReads = useCallback(() => {
    runtimeReadEpochRef.current += 1;
    // A ready transport does not grant the new connection any of the old window's sessions.
    ownedSessionIdsRef.current = new Set();
    setOwnedSessionIds(ownedSessionIdsRef.current);
    hydratedSessionRef.current = null;
    historyPageRef.current = null;
    setLoadingSessionId(null);
    setApprovalError(null);
    sessionRefreshVersionRef.current += 1;
    setSessionsAreAuthoritative(false);
    for (const id of approvalRefreshInFlightRef.current.keys()) {
      approvalSnapshotAuthorityRef.current.invalidate(id);
    }
    approvalRefreshInFlightRef.current.clear();
  }, []);

  const refreshApprovals = useCallback(async (sessionId: string) => {
    const api = window.electronAPI.oriaCore;
    const epoch = runtimeReadEpochRef.current;
    const version = approvalSnapshotAuthorityRef.current.begin(sessionId);
    const isCurrent = () =>
      mountedRef.current &&
      runtimeReadEpochRef.current === epoch &&
      window.electronAPI.oriaCore === api &&
      approvalSnapshotAuthorityRef.current.isCurrent(sessionId, version);
    const approvals = await readWorkbenchSnapshot(
      () => api.listApprovals(sessionId),
      isCurrent,
      sessionId
    ).catch((cause) => {
      if (isCurrent()) throw cause;
      return [];
    });
    if (!isCurrent()) return;
    setApprovalError((current) => (current?.sessionId === sessionId ? null : current));
    const views: OriaCoreApprovalView[] = approvals.map((approval) => ({
      ...approval,
      sessionId,
    }));
    setProjection((current) => {
      const approvalsBySession = reconcileApprovalSnapshot(
        current.approvalsBySession,
        sessionId,
        views
      );
      approvalsBySessionRef.current = approvalsBySession;
      if (views.length) pendingApprovalSessionIdsRef.current.add(sessionId);
      else pendingApprovalSessionIdsRef.current.delete(sessionId);
      return { ...current, approvalsBySession };
    });
  }, []);

  const scheduleApprovalRefresh = useCallback(
    (sessionId: string, supersede = false) => {
      if (!ownedSessionIdsRef.current.has(sessionId)) return;
      const pending = approvalRefreshInFlightRef.current.get(sessionId);
      if (!supersede && pending) return pending;
      const operation = refreshApprovals(sessionId)
        .catch((cause) => {
          if (
            mountedRef.current &&
            approvalRefreshInFlightRef.current.get(sessionId) === operation &&
            activeSessionRef.current === sessionId
          ) {
            if (isPendingSessionOwner(cause, sessionId)) revokeSessionOwnership(sessionId);
            setApprovalError({ sessionId, message: errorMessage(cause) });
          }
        })
        .finally(() => {
          if (approvalRefreshInFlightRef.current.get(sessionId) === operation) {
            approvalRefreshInFlightRef.current.delete(sessionId);
          }
        });
      approvalRefreshInFlightRef.current.set(sessionId, operation);
      return operation;
    },
    [refreshApprovals, revokeSessionOwnership]
  );

  const clearApprovalSession = useCallback(
    (sessionId: string) => {
      revokeSessionOwnership(sessionId);
      setHistoryError((current) => (current?.sessionId === sessionId ? null : current));
      setApprovalError((current) => (current?.sessionId === sessionId ? null : current));
      approvalSnapshotAuthorityRef.current.invalidate(sessionId);
      pendingApprovalSessionIdsRef.current.delete(sessionId);
      approvalRefreshInFlightRef.current.delete(sessionId);
      setProjection((current) => {
        const approvalsBySession = removeApprovalSession(current.approvalsBySession, sessionId);
        approvalsBySessionRef.current = approvalsBySession;
        return approvalsBySession === current.approvalsBySession
          ? current
          : { ...current, approvalsBySession };
      });
    },
    [revokeSessionOwnership]
  );

  const prefetchSessionHistory = useCallback(async (sessionId: string): Promise<void> => {
    const api = window.electronAPI?.oriaCore;
    const row = historyPrefetchSessionsRef.current.get(sessionId);
    const history = cachedHistoryRef.current;
    if (
      !api?.prefetchHistoryWindow ||
      !row ||
      activeSessionRef.current === sessionId ||
      history.has(sessionId)
    ) {
      return;
    }
    const key = workbenchHistoryKey(row);
    const queue = historyWarmupRef.current;
    const valid = () => {
      const current = historyPrefetchSessionsRef.current.get(sessionId);
      return (
        mountedRef.current &&
        historyWarmupRef.current === queue &&
        api === window.electronAPI?.oriaCore &&
        current &&
        key === workbenchHistoryKey(current) &&
        activeSessionRef.current !== sessionId &&
        !history.has(sessionId)
      );
    };
    await queue?.run(async () => {
      if (!valid()) return;
      const page = await prefetchWorkbenchHistory(api, sessionId, key);
      if (!page || !valid()) return;
      history.set(sessionId, page.messages);
      cachedHistoryPageRef.current.set(sessionId, {
        sessionId,
        cursor: page.previousCursor,
        pending: false,
        prefetch: { api, key },
      });
    });
  }, []);

  const hydrateSession = useCallback(
    (
      sessionId: string,
      options: {
        expectedUserIntent?: number;
        preserveInFlight?: boolean;
        isRecoveryCurrent?: () => boolean;
      } = {}
    ): Promise<OriaCoreHydrationResult> => {
      const generation = ++hydrationGenerationRef.current;
      const runtimeEpoch = runtimeReadEpochRef.current;
      const api = window.electronAPI.oriaCore;
      const identity = sessionIdentityRef.current.get(sessionId);
      pendingHydrationRef.current = { sessionId, generation };
      hydratedSessionRef.current = null;
      const isCurrent = () => {
        const currentIdentity = sessionIdentityRef.current.get(sessionId);
        return (
          mountedRef.current &&
          window.electronAPI.oriaCore === api &&
          generation === hydrationGenerationRef.current &&
          runtimeEpoch === runtimeReadEpochRef.current &&
          (!identity || !currentIdentity || sameDurableSession(identity, currentIdentity)) &&
          (options.isRecoveryCurrent?.() ?? true) &&
          (options.expectedUserIntent === undefined ||
            options.expectedUserIntent === userIntentGenerationRef.current)
        );
      };
      if (!options.isRecoveryCurrent) {
        setError(null);
        setHistoryError(null);
        setApprovalError(null);
      }
      const promise = (async (): Promise<OriaCoreHydrationResult> => {
        try {
          let activationRunning: boolean | undefined;
          // activateSession claims renderer ownership in the main process before
          // history IPCs (which enforce requireOwner) are invoked.
          const outcome = await hydrationAuthorityRef.current!.hydrate({
            sessionId,
            workspaceKind: () => sessionWorkspaceKindRef.current.get(sessionId) ?? 'projectless',
            isCurrent,
            activateSession: async () => {
              const activation = await api.activateSession(sessionId);
              if (!isCurrent()) return;
              if (typeof activation?.running === 'boolean') activationRunning = activation.running;
              markSessionOwned(sessionId);
            },
            loadHistory: async () => {
              if (!isCurrent()) return { history: [], window: null };
              const readWindow = api.getHistoryWindow;
              if (readWindow) {
                try {
                  const page = await readWorkbenchSnapshot(
                    () => readWindow({ sessionId }),
                    isCurrent,
                    sessionId
                  );
                  return { history: page.messages, window: page };
                } catch (cause) {
                  // Never turn a refused or timed-out page into a full transcript request.
                  if (!isCurrent() || !isUnsupportedHistoryPage(cause)) throw cause;
                }
              }
              return {
                history: await readWorkbenchSnapshot(
                  () => api.getHistory(sessionId),
                  isCurrent,
                  sessionId
                ),
                window: null,
              };
            },
            expectedCwd: () => sessionCwdRef.current.get(sessionId),
            activeSessionId: () => activeWorkspaceSessionRef.current,
            commit: ({ history, window: page }, cwd) => {
              historyPageRef.current = page
                ? { sessionId, cursor: page.previousCursor, pending: false }
                : null;
              cachedHistoryRef.current.set(sessionId, history);
              if (historyPageRef.current) {
                cachedHistoryPageRef.current.set(sessionId, historyPageRef.current);
              } else {
                cachedHistoryPageRef.current.delete(sessionId);
              }
              const hidden = page ? 0 : Math.max(0, history.length - ORIA_CORE_HISTORY_WINDOW_SIZE);
              const visibleHistory = hidden > 0 ? history.slice(hidden) : history;
              const fallbackTimestamp =
                sessionTimestampRef.current.get(sessionId) ?? new Date().toISOString();
              const observedRunning = pendingHydrationRef.current?.observedRunning;
              const verifiedRunning =
                activationRunning === undefined
                  ? undefined
                  : (observedRunning ?? activationRunning);
              const hydrated = projectOriaCoreHistory(
                visibleHistory,
                sessionId,
                fallbackTimestamp,
                hidden,
                verifiedRunning
              );
              sessionCwdRef.current.set(sessionId, cwd);
              if (cwd) activeWorkspaceSessionRef.current = sessionId;
              activeSessionRef.current = sessionId;
              hydratedSessionRef.current = {
                sessionId,
                userIntent: userIntentGenerationRef.current,
              };
              setQueueOwnerSessionId(sessionId);
              setProvisionalSessionId((current) => (current === sessionId ? null : current));
              // The live reducer owns any turn observed while activation or
              // history was in flight, including same-tick completion events.
              const lastRow = hydrated.messages.at(-1);
              const receivedAt = Date.now();
              setProjection((current) => {
                const alreadyActive = current.activeSessionId === sessionId;
                const live = alreadyActive
                  ? snapshotOriaCoreLiveTurn(current)
                  : current.liveTurnsBySession?.get(sessionId);
                const running =
                  verifiedRunning ??
                  (live?.activeTurnStatus === 'running' ||
                    oriaCoreSessionSummaryRunning(current, sessionId));
                const shouldPreserveInFlight =
                  running ||
                  (verifiedRunning === undefined &&
                    alreadyActive &&
                    options.preserveInFlight === true);
                const next = alreadyActive
                  ? current
                  : parkOriaCoreLiveTurn(forgetOriaCoreLiveTurn(current, sessionId));
                const scoped = cwd ? adoptOriaCoreSessionWorkspaceCwd(next, sessionId, cwd) : next;
                const liveTools =
                  shouldPreserveInFlight || (live && live.activeTurnStatus !== 'idle')
                    ? (live?.tools ?? [])
                    : [];
                const tools = mergeOriaCoreTools(hydrated.tools, liveTools);
                // R11-D06: activation replays any prompt request buffered for
                // this session while it was not yet the active projection.
                return replayBufferedPendingPrompt(
                  {
                    ...scoped,
                    ...(verifiedRunning === undefined
                      ? {}
                      : {
                          sessions: updateOriaCoreSessionRunning(
                            scoped.sessions,
                            sessionId,
                            verifiedRunning,
                            receivedAt
                          ),
                          archivedSessions:
                            scoped.archivedSessions &&
                            updateOriaCoreSessionRunning(
                              scoped.archivedSessions,
                              sessionId,
                              verifiedRunning,
                              receivedAt
                            ),
                        }),
                    ...emptyOriaCoreLiveTurn(),
                    ...(shouldPreserveInFlight ? live : undefined),
                    resumedReplyId:
                      (running || options.isRecoveryCurrent) &&
                      lastRow?.role === 'assistant' &&
                      !lastRow.interim &&
                      lastRow.content.trim()
                        ? lastRow.id
                        : undefined,
                    activeSessionId: sessionId,
                    processLifecycle: {
                      sessionId,
                      completedProcessIds: [
                        ...new Set([
                          ...completedOriaCoreProcessIds(history),
                          ...completedOriaCoreProcessIds(live?.messages ?? []),
                          ...(current.processLifecycle?.sessionId === sessionId
                            ? current.processLifecycle.completedProcessIds
                            : []),
                        ]),
                      ],
                    },
                    messages: live
                      ? mergeHydratedMessagesPreservingInFlight(live.messages, hydrated.messages)
                      : hydrated.messages,
                    hiddenMessageCount: page ? Number(page.previousCursor !== null) : hidden,
                    tools: verifiedRunning === false ? interruptOriaCoreTools(tools) : tools,
                    pendingPrompt:
                      current.pendingPrompt?.sessionId === sessionId ? current.pendingPrompt : null,
                    activeTurnStatus: running
                      ? 'running'
                      : live?.activeTurnStatus === 'reconnecting' ||
                          (verifiedRunning === false &&
                            (live?.activeTurnStatus === 'running' ||
                              (observedRunning === undefined &&
                                live?.activeTurnStatus === 'interrupted')))
                        ? 'idle'
                        : (live?.activeTurnStatus ?? 'idle'),
                    // G1 方案 a（2026-08-27）：子智能体投影有 per-session localStorage 快照。
                    // 切会话时恢复目标会话快照（无则空投影），替代原「清空」语义 ——
                    // 重启/切换后历史行可回放（契约 §2.4 诚实边界由快照达成）。
                    subagentActivity: alreadyActive
                      ? current.subagentActivity
                      : (live?.subagentActivity ?? restoreSubagentSnapshotOrEmpty(sessionId)),
                  },
                  sessionId
                );
              });
            },
          });
          if (outcome === 'success' && isCurrent()) {
            setHistoryError(null);
            scheduleApprovalRefresh(sessionId);
          }
          return { status: outcome };
        } catch (cause) {
          if (!isCurrent()) return { status: 'stale' };
          const message = cause instanceof Error ? cause.message : String(cause);
          if (isPendingSessionOwner(cause, sessionId)) revokeSessionOwnership(sessionId);
          if (!options.isRecoveryCurrent) {
            if (activeSessionRef.current === sessionId) setHistoryError({ sessionId, message });
            else setError((current) => current ?? message);
          }
          return { status: 'error', message };
        } finally {
          if (pendingHydrationRef.current?.generation === generation) {
            pendingHydrationRef.current = null;
            setLoadingSessionId((current) => (current === sessionId ? null : current));
          }
          if (hydrationRequestRef.current?.generation === generation) {
            hydrationRequestRef.current = null;
          }
        }
      })();
      hydrationRequestRef.current = { sessionId, generation, isCurrent, promise };
      return promise;
    },
    [scheduleApprovalRefresh, markSessionOwned, revokeSessionOwnership]
  );

  const activateSession = useCallback(
    (sessionId: string, options: { preserveInFlight?: boolean } = {}) => {
      const pending = pendingHydrationRef.current;
      const request = hydrationRequestRef.current;
      const joinedRequest =
        pending?.sessionId === sessionId &&
        request?.generation === pending.generation &&
        request.isCurrent()
          ? request
          : null;
      if (joinedRequest && activeSessionRef.current === sessionId) {
        return joinedRequest.promise;
      }
      if (
        !pending &&
        activeSessionRef.current === sessionId &&
        ownedSessionIdsRef.current.has(sessionId) &&
        hydratedSessionRef.current?.sessionId === sessionId &&
        hydratedSessionRef.current.userIntent === userIntentGenerationRef.current
      ) {
        return Promise.resolve<OriaCoreHydrationResult>({ status: 'success' });
      }
      const userIntent = joinedRequest
        ? userIntentGenerationRef.current
        : ++userIntentGenerationRef.current;
      const preserveInFlight =
        activeSessionRef.current === sessionId && options.preserveInFlight === true;
      const history = cachedHistoryRef.current.get(sessionId);
      // A fresh hydration may finish before React commits its layout effects
      // (for example two batched selections). Its raw rows outrank an older
      // shared snapshot until the corresponding live projection is cached.
      const cachedMessages =
        history && !renderedHistoryRef.current.has(history)
          ? undefined
          : getCachedSessionMessages(sessionId);
      setLoadingSessionId(cachedMessages === undefined && history === undefined ? sessionId : null);
      const cursor = cachedHistoryPageRef.current.get(sessionId)?.cursor;
      const hidden =
        cursor === undefined
          ? Math.max(0, (history?.length ?? 0) - ORIA_CORE_HISTORY_WINDOW_SIZE)
          : 0;
      const cached = projectOriaCoreHistory(
        hidden > 0 ? history!.slice(hidden) : (history ?? []),
        sessionId,
        sessionTimestampRef.current.get(sessionId) ?? new Date().toISOString(),
        hidden
      );
      activeSessionRef.current = sessionId;
      historyPageRef.current = cursor === undefined ? null : { sessionId, cursor, pending: false };
      if (historyPageRef.current) {
        cachedHistoryPageRef.current.set(sessionId, historyPageRef.current);
      }
      setQueueOwnerSessionId(sessionId);
      setProvisionalSessionId((current) => (current === sessionId ? null : current));
      setProjection((current) => {
        if (current.activeSessionId === sessionId) return current;
        const live = current.liveTurnsBySession?.get(sessionId);
        const next = parkOriaCoreLiveTurn(forgetOriaCoreLiveTurn(current, sessionId));
        const messages =
          cachedMessages === undefined ? cached.messages : restoreCachedMessages(cachedMessages);
        return replayBufferedPendingPrompt(
          {
            ...next,
            ...emptyOriaCoreLiveTurn(),
            ...live,
            activeSessionId: sessionId,
            messages: live?.messages.length ? live.messages : messages,
            tools: live?.tools.length ? live.tools : cached.tools,
            hiddenMessageCount: cursor === undefined ? hidden : Number(cursor !== null),
            processLifecycle: {
              sessionId,
              completedProcessIds: [...completedOriaCoreProcessIds(history ?? [])],
            },
            pendingPrompt: null,
            activeTurnStatus: oriaCoreSessionSummaryRunning(current, sessionId)
              ? 'running'
              : (live?.activeTurnStatus ?? 'idle'),
            subagentActivity: live?.subagentActivity ?? restoreSubagentSnapshotOrEmpty(sessionId),
          },
          sessionId
        );
      });
      return (
        joinedRequest?.promise ??
        hydrateSession(sessionId, {
          expectedUserIntent: userIntent,
          preserveInFlight,
        })
      );
    },
    [hydrateSession]
  );

  const reconcileProfileHandoffsOnce = useCallback(() => {
    if (!profileHandoffReconciliationRef.current) {
      const reconciliation = window.electronAPI.oriaCore
        .reconcileProfileHandoffs()
        .then(() => undefined);
      profileHandoffReconciliationRef.current = reconciliation;
      void reconciliation.catch(() => {
        if (profileHandoffReconciliationRef.current === reconciliation) {
          profileHandoffReconciliationRef.current = null;
        }
      });
    }
    return profileHandoffReconciliationRef.current;
  }, []);

  const reconcileProfileHandoffsForRenderer = useCallback(async () => {
    try {
      await reconcileProfileHandoffsOnce();
    } catch (cause) {
      if (!isHandoffCatalogUnavailable(cause)) throw cause;
    }
  }, [reconcileProfileHandoffsOnce]);

  const refreshSessions = useCallback(
    async (options?: {
      requiredProfiles?: readonly (string | null)[];
    }): Promise<OriaCoreSessionRefreshResult> => {
      const requestedAt = Date.now();
      const runtimeEpoch = runtimeReadEpochRef.current;
      const refreshVersion = sessionRefreshVersionRef.current + 1;
      sessionRefreshVersionRef.current = refreshVersion;
      const refreshUserIntent = userIntentGenerationRef.current;
      const api = window.electronAPI.oriaCore;
      try {
        const profiles = [
          ...new Set(
            [
              ...(await listOriaCoreProfileScopes()),
              ...(options?.requiredProfiles ?? []),
              ...[...unlistedCreatedSessionsRef.current.values()].map((session) => session.profile),
            ].map(canonicalOriaCorePublicProfile)
          ),
        ];
        const listed: OriaCoreSessionView[] = [];
        const archived: OriaCoreSessionView[] = [];
        const acknowledged: OriaCoreSessionView[] = [];
        // The caller already enumerated every scope. An omitted profile
        // would also fetch every named page inside the default request.
        // Overlap two profiles at a time so paired reads can share the gateway's
        // in-flight profile lookup. Keep the original ordering for public id collisions.
        const isCurrentRuntime = () =>
          mountedRef.current &&
          runtimeReadEpochRef.current === runtimeEpoch &&
          window.electronAPI.oriaCore === api;
        const isCurrent = () =>
          isCurrentRuntime() && sessionRefreshVersionRef.current === refreshVersion;
        for (let offset = 0; offset < profiles.length; offset += 2) {
          if (!isCurrentRuntime() || (offset > 0 && !isCurrent())) return { status: 'stale' };
          const pages = await Promise.all(
            profiles
              .slice(offset, offset + 2)
              .map((profile) =>
                Promise.all([
                  readOriaCoreSessionPage(api, 'exclude', profile),
                  readOriaCoreSessionPage(api, 'only', profile),
                ])
              )
          );
          for (const [profileListed, profileArchived] of pages) {
            // Deny-listed (tool/kanban) and archived rows never become clickable.
            acknowledged.push(...profileListed, ...profileArchived);
            listed.push(...profileListed.filter(isOriaCoreSessionOpenable));
            archived.push(...profileArchived);
          }
        }
        if (!isCurrentRuntime()) return { status: 'stale' };
        let profileHandoffCatalog: OriaCoreProfileHandoffCatalog;
        let profileHandoffCatalogAuthoritative: boolean;
        try {
          profileHandoffCatalog = await api.listProfileHandoffWorkflows();
          profileHandoffCatalogAuthoritative = true;
        } catch (cause) {
          if (!isHandoffCatalogUnavailable(cause)) throw cause;
          profileHandoffCatalogAuthoritative = false;
          profileHandoffCatalog = { workflows: [], handoffs: [], tombstones: [] };
        }
        if (!isCurrent()) return { status: 'stale' };
        const acknowledgedKeys = new Set(acknowledged.map(durableSessionKey));
        for (const key of acknowledgedKeys) observedSessionCreationsRef.current.add(key);
        const listedKeys = new Set(listed.map(durableSessionKey));
        const retained: OriaCoreSessionView[] = [];
        for (const [sessionId, session] of unlistedCreatedSessionsRef.current) {
          if (
            !sessionTimestampRef.current.has(sessionId) ||
            acknowledgedKeys.has(durableSessionKey(session))
          ) {
            unlistedCreatedSessionsRef.current.delete(sessionId);
          } else {
            retained.unshift(session);
          }
        }
        const { sessions: recent, archivedSessions: projectedArchivedSessions } =
          projectProfileSessionPartitions([...retained, ...listed], archived);
        // Public ids are connection-local. Discard the old viewer grants and
        // projections before exposing a row for a different durable identity.
        const rebound = new Set<string>();
        for (const session of [...recent, ...projectedArchivedSessions]) {
          const id = session.sessionId;
          const previous = sessionIdentityRef.current.get(id);
          if (!previous || sameDurableSession(previous, session)) continue;
          rebound.add(id);
          clearApprovalSession(id);
          cachedHistoryRef.current.delete(id);
          cachedHistoryPageRef.current.delete(id);
          if (historyPageRef.current?.sessionId === id) historyPageRef.current = null;
          sessionCwdRef.current.delete(id);
          sessionTimestampRef.current.delete(id);
          forgetCachedSessionMessages(id);
          saveSubagentSnapshot(id, emptyOriaCoreSubagentActivityProjection());
        }
        if (rebound.size) setQueueOwnerSessionId((id) => (id && rebound.has(id) ? null : id));
        const sessions = recent.map((session) => {
          const cwd =
            session.workspaceKind === 'project'
              ? (sessionCwdRef.current.get(session.sessionId) ?? session.cwd)
              : null;
          return { ...session, cwd };
        });
        if (!isCurrent()) {
          return { status: 'stale' } satisfies OriaCoreSessionRefreshResult;
        }
        writeOriaCoreSidebarSessions(sessions);
        profileHandoffCatalogRef.current = profileHandoffCatalog;
        profileHandoffCatalogAuthoritativeRef.current = profileHandoffCatalogAuthoritative;
        for (const session of sessions) {
          if (session.updatedAt)
            sessionTimestampRef.current.set(session.sessionId, session.updatedAt);
          sessionWorkspaceKindRef.current.set(session.sessionId, session.workspaceKind);
          sessionProjectIdRef.current.set(session.sessionId, session.projectId);
          sessionCwdRef.current.set(session.sessionId, session.cwd);
        }
        for (const session of projectedArchivedSessions) {
          if (session.updatedAt)
            sessionTimestampRef.current.set(session.sessionId, session.updatedAt);
          sessionWorkspaceKindRef.current.set(session.sessionId, session.workspaceKind);
          sessionProjectIdRef.current.set(session.sessionId, session.projectId);
          sessionCwdRef.current.set(session.sessionId, session.cwd);
        }
        sessionIdentityRef.current = new Map(
          sessions.map((session) => [
            session.sessionId,
            { profile: session.profile, storedSessionId: session.storedSessionId },
          ])
        );
        sessionOrderRef.current = sessions.map((session) => session.sessionId);
        const committedSessionIds = new Set(
          [...sessions, ...projectedArchivedSessions].map((session) => session.sessionId)
        );
        setCatalogError(null);
        setProjection((current) => {
          const previousRows = [...current.sessions, ...(current.archivedSessions ?? [])].filter(
            (session) => !rebound.has(session.sessionId)
          );
          for (const id of rebound) {
            current = forgetOriaCoreLiveTurn(current, id);
            if (current.pendingPromptBuffer?.[id]) {
              const pendingPromptBuffer = { ...current.pendingPromptBuffer };
              delete pendingPromptBuffer[id];
              current = { ...current, pendingPromptBuffer };
            }
          }
          const committed = {
            ...current,
            sessions: reconcileOriaCoreListedRunState(sessions, previousRows, requestedAt),
            archivedSessions: reconcileOriaCoreListedRunState(
              projectedArchivedSessions,
              previousRows,
              requestedAt
            ),
            profileHandoffCatalog,
            availableProfiles: profiles,
          };
          const activeSessionId = current.activeSessionId;
          if (
            !activeSessionId ||
            (!rebound.has(activeSessionId) && userIntentGenerationRef.current !== refreshUserIntent)
          ) {
            return committed;
          }
          const selectedSession =
            current.sessions.find((session) => session.sessionId === activeSessionId) ??
            current.archivedSessions?.find((session) => session.sessionId === activeSessionId);
          const replacement = selectedSession
            ? (sessions.find(
                (session) =>
                  session.profile === selectedSession.profile &&
                  session.storedSessionId === selectedSession.storedSessionId
              ) ??
              projectedArchivedSessions.find(
                (session) =>
                  session.profile === selectedSession.profile &&
                  session.storedSessionId === selectedSession.storedSessionId
              ))
            : undefined;
          if (replacement?.sessionId === activeSessionId) return committed;
          const nextActiveSessionId = replacement?.sessionId ?? null;
          activeSessionRef.current = nextActiveSessionId;
          if (
            activeWorkspaceSessionRef.current === activeSessionId ||
            (activeWorkspaceSessionRef.current !== null &&
              !committedSessionIds.has(activeWorkspaceSessionRef.current))
          ) {
            activeWorkspaceSessionRef.current = null;
          }
          if (pendingHydrationRef.current?.sessionId === activeSessionId) {
            hydrationGenerationRef.current += 1;
            pendingHydrationRef.current = null;
          }
          return nextActiveSessionId
            ? { ...committed, activeSessionId: nextActiveSessionId }
            : {
                ...committed,
                activeSessionId: null,
                messages: [],
                streamingText: '',
                assistantStreamAccum: '',
                sealedStreamOffset: 0,
                streamSegmentId: 0,
                tools: [],
                pendingPrompt: null,
                activeTurnStatus: 'idle',
                subagentActivity: emptyOriaCoreSubagentActivityProjection(),
              };
        });
        setSessionsAreAuthoritative(true);
        return {
          status: 'committed',
          // Receipts are evidence for first-prompt rejection reconciliation.
          // Display-only retention must never become list acknowledgment.
          sessions: sessions.filter((session) => listedKeys.has(durableSessionKey(session))),
          archivedSessions: projectedArchivedSessions,
        } satisfies OriaCoreSessionRefreshResult;
      } catch (cause) {
        if (
          !mountedRef.current ||
          window.electronAPI.oriaCore !== api ||
          sessionRefreshVersionRef.current !== refreshVersion
        ) {
          return { status: 'stale' } satisfies OriaCoreSessionRefreshResult;
        }
        throw cause;
      }
    },
    [clearApprovalSession]
  );
  const reloadSessions = useCallback(async () => {
    setError(null);
    if (retryRuntimeReadRef.current) return retryRuntimeReadRef.current();
    const active = activeSessionRef.current;
    if (
      active &&
      (historyError?.sessionId === active ||
        (approvalError?.sessionId === active && !ownedSessionIdsRef.current.has(active)))
    ) {
      await activateSession(active);
      return;
    }
    const api = window.electronAPI.oriaCore;
    const intent = userIntentGenerationRef.current;
    let version = sessionRefreshVersionRef.current;
    const read = () => {
      const operation = refreshSessions();
      version = sessionRefreshVersionRef.current;
      return operation;
    };
    const isCurrent = () =>
      mountedRef.current &&
      api === window.electronAPI.oriaCore &&
      sessionRefreshVersionRef.current === version;
    try {
      const result = await readWorkbenchSnapshot(read, isCurrent);
      if (
        isCurrent() &&
        result.status === 'committed' &&
        approvalError &&
        activeSessionRef.current === approvalError.sessionId &&
        userIntentGenerationRef.current === intent
      ) {
        await scheduleApprovalRefresh(approvalError.sessionId);
      }
    } catch (cause) {
      if (isCurrent()) setCatalogError(errorMessage(cause));
    }
  }, [activateSession, approvalError, historyError, refreshSessions, scheduleApprovalRefresh]);
  creationEventRefreshRef.current = refreshSessions;
  const reassignSessionWorkspace = useCallback(
    async (input: OriaCoreSessionWorkspaceReassignmentRequest): Promise<boolean> => {
      setError(null);
      try {
        await reassignOriaCoreSessionWorkspace(
          {
            reassign: (request) => window.electronAPI.oriaCore.reassignSessionWorkspace(request),
            refresh: refreshSessions,
          },
          input
        );
        return true;
      } catch (cause) {
        setError(errorMessage(cause));
        return false;
      }
    },
    [refreshSessions]
  );

  const projectingEventRef = useRef<OriaCoreHostEventView | null>(null);
  // The subscription publishes each event to the relay immediately before dispatching
  // its reducer. Capture the event before React schedules the state update.
  useLayoutEffect(
    () =>
      hostEventRelayRef.current.subscribe((event) => {
        projectingEventRef.current = event;
        const pending = pendingHydrationRef.current;
        if (!pending) return;
        if (
          (event.type === 'host.runtime-exit' &&
            (!event.session_id ||
              event.transportFailure ||
              event.session_id === pending.sessionId)) ||
          (event.session_id === pending.sessionId && isOriaCoreTurnCompletion(event.type))
        ) {
          pending.observedRunning = false;
        } else if (
          event.session_id === pending.sessionId &&
          (event.type === 'message.start' ||
            event.type === 'turn.start' ||
            event.type === 'message.delta' ||
            event.type === 'message.interim' ||
            event.type === 'thinking.delta' ||
            event.type === 'reasoning.delta' ||
            event.type === 'reasoning.available' ||
            event.type === 'tool.start' ||
            event.type === 'tool.progress')
        ) {
          pending.observedRunning = true;
        }
      }),
    []
  );
  const setSubscriptionProjection = useCallback<typeof setProjection>((update) => {
    const event = projectingEventRef.current;
    projectingEventRef.current = null;
    setProjection((current) => {
      const next = typeof update === 'function' ? update(current) : update;
      return event ? projectOriaCoreLivePromptCache(current, next, event) : next;
    });
  }, []);
  useOriaCoreChatSubscription(
    {
      ...chatState,
      setProjection: setSubscriptionProjection,
      setCatalogError,
      retryRuntimeReadRef,
      invalidateRuntimeReads,
    },
    hydrateSession,
    reconcileProfileHandoffsForRenderer,
    refreshSessions,
    scheduleApprovalRefresh
  );

  const profileHandoffWorkflows = useMemo(() => {
    const sessions = projectOriaCoreProductSessions(projection, [], [], language);
    return profileHandoffCatalogAuthoritativeRef.current
      ? projectProfileHandoffWorkflows(
          sessions,
          projection.profileHandoffCatalog ?? { workflows: [], handoffs: [], tombstones: [] },
          projection.availableProfiles ?? []
        )
      : projectProvisionalProfileHandoffWorkflows(sessions);
  }, [projection, language]);
  const archivedProfileHandoffWorkflows = useMemo(() => {
    const sessions = projectOriaCoreArchivedSessions(projection.archivedSessions ?? [], language);
    const workflows = profileHandoffCatalogAuthoritativeRef.current
      ? projectProfileHandoffWorkflows(
          sessions,
          projection.profileHandoffCatalog ?? { workflows: [], handoffs: [], tombstones: [] },
          projection.availableProfiles ?? []
        )
      : projectProvisionalProfileHandoffWorkflows(sessions);
    return workflows.filter((workflow) => workflow.archivedAt !== null);
  }, [projection, language]);

  const {
    beginSessionCreationIntent,
    invalidateSessionCreationIntent,
    isSessionCreationIntentCurrent,
    enterNewConversationDraft,
    startConversation: startConversationRequest,
    createSession,
    branchSession,
  } = useOriaCoreConversationCreation(
    { ...chatState, setProjection: setCreatedProjection },
    hydrateSession,
    refreshSessions
  );
  const startConversation = useCallback<typeof startConversationRequest>(
    async (input) => {
      const pending = { workspace: input.workspace };
      const epoch = runtimeReadEpochRef.current;
      pendingConversationStartsRef.current.add(pending);
      try {
        const result = await startConversationRequest(input);
        // createSession grants this window ownership. Publish it only once first
        // admission commits, never from a receipt belonging to an old connection.
        if (
          result.status === 'committed' &&
          mountedRef.current &&
          runtimeReadEpochRef.current === epoch &&
          activeSessionRef.current === result.sessionId
        ) {
          markSessionOwned(result.sessionId);
          scheduleApprovalRefresh(result.sessionId);
        }
        if (result.status === 'failed' || result.status === 'abandoned') {
          failedCreationWorkspacesRef.current.add(creationWorkspaceKey(input.workspace));
        }
        return result;
      } finally {
        pendingConversationStartsRef.current.delete(pending);
      }
    },
    [markSessionOwned, scheduleApprovalRefresh, startConversationRequest]
  );

  const submitPrompt = useOriaCorePromptSubmission(chatState, hydrateSession);
  const editAndRegenerate = useOriaCoreMessageEditing({
    projection,
    activeSessionRef,
    userIntentGenerationRef,
    setError,
    branchSession,
    createSession,
    submitPrompt,
    language,
  });

  const closeSession = useCallback(
    async (sessionId: string): Promise<OriaCoreSessionCloseReceipt> => {
      const closeUserIntent = userIntentGenerationRef.current;
      const closingSession = projection.sessions.find((session) => session.sessionId === sessionId);
      setError(null);
      await window.electronAPI.oriaCore.closeSession(sessionId);
      unlistedCreatedSessionsRef.current.delete(sessionId);
      clearApprovalSession(sessionId);
      setProjection((current) => forgetOriaCoreLiveTurn(current, sessionId));
      if (userIntentGenerationRef.current === closeUserIntent) {
        if (activeSessionRef.current === sessionId) {
          activeSessionRef.current = null;
          setQueueOwnerSessionId((current) => (current === sessionId ? null : current));
        }
        if (activeWorkspaceSessionRef.current === sessionId) {
          activeWorkspaceSessionRef.current = null;
        }
        if (pendingHydrationRef.current?.sessionId === sessionId) {
          hydrationGenerationRef.current += 1;
          pendingHydrationRef.current = null;
        }
        setProjection((current) =>
          current.activeSessionId === sessionId
            ? {
                ...current,
                ...emptyOriaCoreLiveTurn(),
                activeSessionId: null,
                pendingPrompt: null,
              }
            : current
        );
      }
      const refreshed = await refreshSessions();
      if (refreshed.status === 'stale' || userIntentGenerationRef.current !== closeUserIntent) {
        return { status: 'stale' };
      }
      const sessions = refreshed.sessions;
      const next = sessions.find((session) =>
        closingSession
          ? session.profile !== closingSession.profile ||
            session.storedSessionId !== closingSession.storedSessionId
          : session.sessionId !== sessionId
      );
      if (next) {
        const hydration = await hydrateSession(next.sessionId, {
          expectedUserIntent: closeUserIntent,
        });
        if (hydration.status !== 'success' || userIntentGenerationRef.current !== closeUserIntent) {
          return { status: 'stale' };
        }
        return {
          status: 'committed',
          successor: { publicSessionId: next.sessionId, profile: next.profile },
        };
      } else {
        setProjection((current) => ({
          ...current,
          ...emptyOriaCoreLiveTurn(),
          activeSessionId: null,
          pendingPrompt: null,
        }));
        return { status: 'committed', successor: null };
      }
    },
    [clearApprovalSession, hydrateSession, projection.sessions, refreshSessions]
  );
  const isSessionCloseReceiptCurrent = useCallback(
    (receipt: OriaCoreSessionCloseReceipt): receipt is OriaCoreCommittedSessionCloseReceipt => {
      if (receipt.status !== 'committed') return false;
      if (receipt.successor === null) return activeSessionRef.current === null;
      if (activeSessionRef.current !== receipt.successor.publicSessionId) return false;
      return (
        sessionIdentityRef.current.get(receipt.successor.publicSessionId)?.profile ===
        receipt.successor.profile
      );
    },
    []
  );

  const archiveSessions = useCallback(
    async (sessionIds: readonly string[]) => {
      setError(null);
      const activeSessionId = activeSessionRef.current;
      const archiveUserIntent = userIntentGenerationRef.current;
      const requestedIds = new Set(sessionIds);
      if (pendingHydrationRef.current && requestedIds.has(pendingHydrationRef.current.sessionId)) {
        hydrationGenerationRef.current += 1;
        pendingHydrationRef.current = null;
      }
      const priorOrder = sessionOrderRef.current;
      const activeIndex = activeSessionId ? priorOrder.indexOf(activeSessionId) : -1;
      const successorId =
        activeIndex >= 0
          ? (priorOrder.slice(activeIndex + 1).find((sessionId) => !requestedIds.has(sessionId)) ??
            priorOrder
              .slice(0, activeIndex)
              .reverse()
              .find((sessionId) => !requestedIds.has(sessionId)) ??
            null)
          : null;
      const result = await runOriaCoreSessionBatch(sessionIds, (sessionId) =>
        window.electronAPI.oriaCore.setSessionArchived(sessionId, true)
      );
      result.succeededIds.forEach((sessionId) => sessionTimestampRef.current.delete(sessionId));
      result.succeededIds.forEach((sessionId) => sessionProjectIdRef.current.delete(sessionId));
      result.succeededIds.forEach(clearApprovalSession);
      const refreshed = await refreshSessions();
      const activeSessionArchived = Boolean(
        activeSessionId && result.succeededIds.includes(activeSessionId)
      );

      if (
        refreshed.status === 'committed' &&
        activeSessionArchived &&
        userIntentGenerationRef.current === archiveUserIntent
      ) {
        if (activeSessionRef.current === activeSessionId) {
          activeSessionRef.current = null;
          setQueueOwnerSessionId((current) => (current === activeSessionId ? null : current));
        }
        hydrationGenerationRef.current += 1;
        const sessions = refreshed.sessions;
        const next = sessions.find((session) => session.sessionId === successorId) ?? sessions[0];
        if (next) {
          await hydrateSession(next.sessionId, { expectedUserIntent: archiveUserIntent });
        } else {
          setProjection((current) => ({
            ...current,
            sessions: [],
            activeSessionId: null,
            messages: [],
            streamingText: '',
            assistantStreamAccum: '',
            sealedStreamOffset: 0,
            streamSegmentId: 0,
            tools: [],
            pendingPrompt: null,
            activeTurnStatus: 'idle',
          }));
        }
      }

      if (result.failedIds.length > 0) {
        setError(`有 ${result.failedIds.length} 个对话归档失败：${result.errors.join('；')}`);
      }
      return { failedIds: result.failedIds };
    },
    [clearApprovalSession, hydrateSession, refreshSessions]
  );

  const archiveSession = useCallback(
    async (sessionId: string) => {
      await archiveSessions([sessionId]);
    },
    [archiveSessions]
  );

  const restoreSession = useCallback(
    async (sessionId: string) => {
      setError(null);
      await window.electronAPI.oriaCore.setSessionArchived(sessionId, false);
      await refreshSessions();
    },
    [refreshSessions]
  );

  const deleteSession = useCallback(
    async (sessionId: string): Promise<boolean> => {
      setError(null);
      setDeletionError(null);
      try {
        await window.electronAPI.oriaCore.deleteSession(sessionId);
        setProjection((current) => forgetOriaCoreLiveTurn(current, sessionId));
        clearApprovalSession(sessionId);
        sessionTimestampRef.current.delete(sessionId);
        sessionProjectIdRef.current.delete(sessionId);
        sessionCwdRef.current.delete(sessionId);
        await refreshSessions();
        return true;
      } catch (cause) {
        setDeletionError(sessionDeleteErrorKey(cause));
        return false;
      }
    },
    [clearApprovalSession, refreshSessions]
  );

  const mutateProfileHandoffWorkflow = useCallback(
    async (workflowId: string, archived: boolean) => {
      setError(null);
      const workflows = archived ? profileHandoffWorkflows : archivedProfileHandoffWorkflows;
      const workflow = workflows.find((candidate) => candidate.workflowId === workflowId);
      if (!workflow)
        throw new Error(`Oria Core profile handoff workflow ${workflowId} is unavailable`);
      const result = await mutateOriaCoreProfileHandoffWorkflow(workflow, archived, {
        setSessionArchived: (sessionId, nextArchived) =>
          window.electronAPI.oriaCore.setSessionArchived(sessionId, nextArchived),
        setWorkflowArchived: (id, nextArchived) =>
          window.electronAPI.oriaCore.archiveProfileHandoffWorkflow({
            workflowId: id,
            archived: nextArchived,
          }),
        refreshSessions,
      });
      const messages = [
        ...result.failed.map(
          (failure) => `[${failure.profile ?? 'default'}] ${failure.sessionId}: ${failure.error}`
        ),
        ...(result.workflowError ? [`Workflow: ${result.workflowError}`] : []),
        ...(result.refreshError ? [`Refresh: ${result.refreshError}`] : []),
      ];
      if (messages.length) setError(messages.join('；'));
      return result;
    },
    [archivedProfileHandoffWorkflows, profileHandoffWorkflows, refreshSessions]
  );

  const renameWorkflow = useCallback(
    async (workflowId: string, title: string) => {
      setError(null);
      const workflow = [...profileHandoffWorkflows, ...archivedProfileHandoffWorkflows].find(
        (candidate) => candidate.workflowId === workflowId
      );
      if (!workflow)
        throw new Error(`Oria Core profile handoff workflow ${workflowId} is unavailable`);
      const result = await renameOriaCoreProfileHandoffWorkflow(workflow, title, {
        renameWorkflow: (id, nextTitle) =>
          window.electronAPI.oriaCore.renameProfileHandoffWorkflow({
            workflowId: id,
            title: nextTitle,
          }),
        refreshSessions,
      });
      if (result.refreshError) setError(`Refresh: ${result.refreshError}`);
      return result;
    },
    [archivedProfileHandoffWorkflows, profileHandoffWorkflows, refreshSessions]
  );

  const deleteArchivedSessions = useCallback(
    async (sessionIds: readonly string[]) => {
      setError(null);
      try {
        const result = await deleteOriaCoreArchivedSessions(sessionIds, {
          deleteSession: (sessionId) => window.electronAPI.oriaCore.deleteSession(sessionId),
          recordProfileHandoffTombstone: (sessionId) =>
            window.electronAPI.oriaCore.recordProfileHandoffTombstone({ sessionId }),
          shouldRecordProfileHandoffTombstone: (sessionId) =>
            Boolean(
              projection.archivedSessions?.find(
                (session) => session.sessionId === sessionId && session.workflowId
              )
            ),
          deletionLedger: archivedSessionDeletionLedgerRef.current,
          clearApprovalSession,
          clearSessionTimestamp: (sessionId) => sessionTimestampRef.current.delete(sessionId),
          clearSessionCwd: (sessionId) => sessionCwdRef.current.delete(sessionId),
          refreshSessions,
        });
        const deleteErrors: string[] = [];
        if (result.failedIds.length > 0)
          deleteErrors.push(
            `有 ${result.failedIds.length} 个已归档对话删除失败：${result.errors.join('；')}`
          );
        if (result.refreshError)
          deleteErrors.push(`删除结果已保留，但刷新已归档对话失败：${result.refreshError}`);
        if (deleteErrors.length > 0) setError(deleteErrors.join('；'));
        return result;
      } catch (cause) {
        setError(errorMessage(cause));
        throw cause;
      }
    },
    [clearApprovalSession, projection.archivedSessions, refreshSessions]
  );

  const deleteArchivedSession = useCallback(
    async (sessionId: string) => {
      const result = await deleteArchivedSessions([sessionId]);
      return result.failedIds.length === 0;
    },
    [deleteArchivedSessions]
  );

  const {
    openSemanticArchive,
    createSemanticArchive,
    commitSemanticArchive,
    cancelSemanticArchive,
    retainSemanticArchiveSource,
    purgeSemanticArchiveSource,
    exportSemanticArchiveSource,
    continueFromSemanticArchive,
  } = useOriaCoreSemanticArchiveActions(
    chatState,
    semanticArchiveOperation,
    hydrateSession,
    refreshSessions
  );

  const promptResponses = useOriaCorePromptResponses(chatState, refreshApprovals);

  const renameSession = useCallback(
    (sessionId: string, title: string) =>
      new OriaCoreSessionActionAuthority({
        getPinned: (id) => projection.sessions.find((session) => session.sessionId === id)?.pinned,
        updateSessionMetadata: (id, patch) =>
          window.electronAPI.oriaCore.updateSessionMetadata(id, patch),
        exportSession: (id) => window.electronAPI.oriaCore.exportSession(id),
        refreshSessions,
        reportError: setError,
      }).rename(sessionId, title),
    [projection.sessions, refreshSessions]
  );

  const toggleSessionPinned = useCallback(
    (sessionId: string) =>
      new OriaCoreSessionActionAuthority({
        getPinned: (id) => projection.sessions.find((session) => session.sessionId === id)?.pinned,
        updateSessionMetadata: (id, patch) =>
          window.electronAPI.oriaCore.updateSessionMetadata(id, patch),
        exportSession: (id) => window.electronAPI.oriaCore.exportSession(id),
        refreshSessions,
        reportError: setError,
      }).togglePinned(sessionId),
    [projection.sessions, refreshSessions]
  );

  const exportSession = useCallback(
    (sessionId: string) =>
      new OriaCoreSessionActionAuthority({
        getPinned: (id) => projection.sessions.find((session) => session.sessionId === id)?.pinned,
        updateSessionMetadata: (id, patch) =>
          window.electronAPI.oriaCore.updateSessionMetadata(id, patch),
        exportSession: (id) => window.electronAPI.oriaCore.exportSession(id),
        refreshSessions,
        reportError: setError,
      }).export(sessionId),
    [projection.sessions, refreshSessions]
  );

  const loadMoreMessages = useOriaCoreHistoryPagination(chatState);

  const queueOwnerSession = projection.sessions.find(
    (session) => session.sessionId === queueOwnerSessionId
  );

  const ownedSessionId =
    projection.activeSessionId && ownedSessionIds.has(projection.activeSessionId)
      ? projection.activeSessionId
      : null;
  // A main-window deep link also has a sessionId. Only dedicated windows must
  // limit navigation, queue reads and history warmup to the registered thread.
  // Keep the shared sidebar bootstrap complete for the primary window.
  const displayedProjection = useMemo(() => {
    const display = formatOriaCoreChatProjectionErrors(projection, language);
    const params = new URLSearchParams(globalThis.window?.location?.search);
    if (params.get('windowType') !== 'thread') return display;
    const threadId = params.get('sessionId');
    return {
      ...display,
      sessions: display.sessions.filter((session) => session.sessionId === threadId),
      archivedSessions: display.archivedSessions?.filter(
        (session) => session.sessionId === threadId
      ),
    };
  }, [projection, language]);

  return {
    projection: displayedProjection,
    loadingSessionId:
      loadingSessionId === projection.activeSessionId && projection.messages.length === 0
        ? loadingSessionId
        : null,
    ownedSessionId,
    archivedSessions: displayedProjection.archivedSessions ?? [],
    profileHandoffWorkflows,
    archivedProfileHandoffWorkflows,
    provisionalSessionId,
    sessionsAreAuthoritative,
    hasMoreMessages: projection.hiddenMessageCount > 0,
    loadMoreMessages,
    prefetchSessionHistory,
    queueOwner: queueOwnerSession
      ? { sessionId: queueOwnerSession.sessionId, profile: queueOwnerSession.profile }
      : null,
    semanticArchiveOperation,
    deletionError,
    dismissDeletionError: () => setDeletionError(null),
    error:
      error === null
        ? null
        : isBackgroundGatewayFailure(error) ||
            (projection.activeSessionId && isPendingSessionOwner(error, projection.activeSessionId))
          ? formatOriaCoreComposerError(error, language)
          : formatOriaCoreDesktopError(error, language),
    reportError: setError,
    subscribeHostEvents,
    reloadSessions,
    refreshSessions,
    reassignSessionWorkspace,
    refreshProfileHandoffSessions: refreshSessions,
    beginSessionCreationIntent,
    invalidateSessionCreationIntent,
    isSessionCreationIntentCurrent,
    enterNewConversationDraft,
    startConversation,
    createSession,
    branchSession,
    activateSession,
    editAndRegenerate,
    closeSession,
    isSessionCloseReceiptCurrent,
    archiveSession,
    archiveSessions,
    deleteSession,
    archiveProfileHandoffWorkflow: (workflowId: string) =>
      mutateProfileHandoffWorkflow(workflowId, true),
    restoreProfileHandoffWorkflow: (workflowId: string) =>
      mutateProfileHandoffWorkflow(workflowId, false),
    renameProfileHandoffWorkflow: renameWorkflow,
    renameSession,
    toggleSessionPinned,
    exportSession,
    restoreSession,
    deleteArchivedSessions,
    deleteArchivedSession,
    openSemanticArchive,
    createSemanticArchive,
    commitSemanticArchive,
    cancelSemanticArchive,
    retainSemanticArchiveSource,
    purgeSemanticArchiveSource,
    exportSemanticArchiveSource,
    continueFromSemanticArchive,
    submitPrompt,
    interrupt: () => {
      const sessionId = activeSessionRef.current;
      return sessionId ? window.electronAPI.oriaCore.interrupt(sessionId) : Promise.resolve();
    },
    steer: async (text: string) => {
      const sessionId = activeSessionRef.current;
      if (!sessionId) return;
      const existingIds = new Set(projection.messages.map((message) => message.id));
      const receipt = await window.electronAPI.oriaCore.steer({ sessionId, text });
      if (receipt?.accepted) {
        const message: OriaCoreProjectedMessage = {
          id: `user-steer-${crypto.randomUUID()}`,
          role: 'user',
          content: text.trim(),
          timestamp: new Date().toISOString(),
          midTurnSteer: true,
        };
        setProjection((current) => {
          if (current.activeSessionId !== sessionId) return current;
          const alreadyEchoed = current.messages.some(
            (row) =>
              row.rowId !== undefined &&
              !existingIds.has(row.id) &&
              row.midTurnSteer &&
              row.content.trim() === message.content
          );
          return alreadyEchoed ? current : { ...current, messages: [...current.messages, message] };
        });
      }
      return receipt;
    },
    ...promptResponses,
    applyReaction: (event: OriaCoreHostEventView) =>
      setProjection((current) => projectOriaCoreReaction(current, event)),
  };
}
