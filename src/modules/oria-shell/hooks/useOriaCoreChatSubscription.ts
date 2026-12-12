import { useEffect, type RefObject } from 'react';
import { readBridgeStatus } from '../../../shared/lib/bridgeRead';
import { isBackgroundGatewayFailure } from '../model/workbenchSessionReads';
import type { OriaCoreRuntimeStatusView } from '../model/types';
import { observeReasoningRuntimeEvent } from '../model/reasoningRuntimeFallback';
import { isOriaCoreTurnCompletion, projectOriaCoreEvent } from '../model/projectOriaCoreEvent';
import { loadSubagentSnapshot, saveSubagentSnapshot } from '../model/oriaCoreSubagentSnapshot';
import { projectOriaCoreSemanticArchiveProgress } from '../model/runOriaCoreSessionBatch';
import { resolveOriaCoreLinkedSession } from '../model/oriaCoreSessionOpenability';
import {
  approvalSessionsToRefresh,
  errorMessage,
  record,
  sameDurableSession,
} from './useOriaCoreChatAuthority';
import type {
  OriaCoreChatStatePorts,
  OriaCoreHydrateSession,
  OriaCoreRefreshSessions,
} from './oriaCoreChatPorts';

// The supervisor normally pushes restarting → ready. One status read also
// covers a rejection delivered after the last ready notification.
const STATUS_RECHECK_MS = 1000;
const STATUS_TIMEOUT_MS = 6000;

export function useOriaCoreChatSubscription(
  state: Pick<
    OriaCoreChatStatePorts,
    | 'activeSessionRef'
    | 'sessionIdentityRef'
    | 'userIntentGenerationRef'
    | 'approvalSnapshotAuthorityRef'
    | 'hostEventRelayRef'
    | 'approvalsBySessionRef'
    | 'pendingApprovalSessionIdsRef'
    | 'setProjection'
    | 'sessionRefreshVersionRef'
    | 'setSemanticArchiveOperation'
  > & {
    invalidateRuntimeReads(): void;
    setCatalogError(message: string | null): void;
    retryRuntimeReadRef: RefObject<(() => Promise<void>) | null>;
  },
  hydrateSession: (
    sessionId: string,
    options: {
      expectedUserIntent: number;
      isRecoveryCurrent: () => boolean;
    }
  ) => ReturnType<OriaCoreHydrateSession>,
  reconcileProfileHandoffsForRenderer: () => Promise<void>,
  refreshSessions: OriaCoreRefreshSessions,
  scheduleApprovalRefresh: (sessionId: string, supersede?: boolean) => void
) {
  const {
    activeSessionRef,
    sessionIdentityRef,
    userIntentGenerationRef,
    approvalSnapshotAuthorityRef,
    hostEventRelayRef,
    approvalsBySessionRef,
    pendingApprovalSessionIdsRef,
    setProjection,
    setCatalogError,
    retryRuntimeReadRef,
    invalidateRuntimeReads,
    sessionRefreshVersionRef,
    setSemanticArchiveOperation,
  } = state;

  useEffect(() => {
    let cancelled = false;
    let runtimeReady: boolean | undefined;
    let needsReactivation = false;
    const initialUserIntent = userIntentGenerationRef.current;
    let linkedSessionId = new URLSearchParams(window.location.search).get('sessionId');
    let statusVersion = 0;
    let statusRead: AbortController | undefined;
    let recheck: ReturnType<typeof setTimeout> | undefined;
    let readyRefresh: { rehydrating: boolean } | null = null;
    function disconnectRuntime() {
      readyRefresh = null;
      needsReactivation = true;
      // The initial starting snapshot does not supersede an explicit catalog reload.
      if (runtimeReady || (runtimeReady === undefined && activeSessionRef.current))
        invalidateRuntimeReads();
      runtimeReady = false;
    }
    const unsubscribeEvents = window.electronAPI.oriaCore.onEvent((event) => {
      if (cancelled) return;
      observeReasoningRuntimeEvent(event);
      hostEventRelayRef.current.publish(event);
      // A transport exit may be the only notice before the next ready.
      // Ordinary per-session interruptions do not revoke other sessions.
      if (
        event.type === 'host.runtime-exit' &&
        (event.transportFailure?.code === 'ORIA_CORE_TRANSPORT_CLOSED' ||
          (event.payload as { status?: string } | undefined)?.status === 'reconnecting')
      ) {
        statusVersion += 1;
        statusRead?.abort();
        clearTimeout(recheck);
        disconnectRuntime();
      }
      if (event.type === 'session.replay_gap' && event.session_id) {
        const id = event.session_id;
        approvalSnapshotAuthorityRef.current.invalidate(id);
        if (id === activeSessionRef.current && runtimeReady !== false) {
          const expectedUserIntent = userIntentGenerationRef.current;
          const isCurrent = () =>
            !cancelled &&
            runtimeReady !== false &&
            expectedUserIntent === userIntentGenerationRef.current &&
            activeSessionRef.current === id;
          void hydrateSession(id, {
            expectedUserIntent,
            isRecoveryCurrent: isCurrent,
          }).then((outcome) => {
            if (outcome.status === 'error' && isCurrent()) setCatalogError(outcome.message);
          });
        } else scheduleApprovalRefresh(id, true);
      }
      if (
        event.session_id &&
        (event.type === 'approval.request' || event.type === 'approval.resolved')
      ) {
        approvalSnapshotAuthorityRef.current.invalidate(event.session_id);
        if (event.type === 'approval.request') {
          pendingApprovalSessionIdsRef.current.add(event.session_id);
        } else {
          pendingApprovalSessionIdsRef.current.delete(event.session_id);
        }
      }
      setProjection((current) => {
        const sessionId = event.session_id;
        const background = Boolean(sessionId && sessionId !== current.activeSessionId);
        const cached = sessionId
          ? current.liveTurnsBySession?.get(sessionId)?.subagentActivity
          : undefined;
        const persisted =
          sessionId &&
          background &&
          !cached &&
          (event.type.startsWith('subagent.') || isOriaCoreTurnCompletion(event.type))
            ? (loadSubagentSnapshot(sessionId) ?? undefined)
            : undefined;
        const next = projectOriaCoreEvent(current, event, persisted);
        approvalsBySessionRef.current = next.approvalsBySession;
        if (sessionId && background) {
          const activity = next.liveTurnsBySession?.get(sessionId)?.subagentActivity;
          if (activity && activity !== (cached ?? persisted)) {
            saveSubagentSnapshot(sessionId, activity);
          }
        } else if (next.subagentActivity !== current.subagentActivity) {
          saveSubagentSnapshot(sessionId ?? current.activeSessionId ?? '', next.subagentActivity);
        }
        return next;
      });
      if (
        (event.type === 'approval.settled' || event.type === 'approval.snapshot.changed') &&
        event.session_id
      ) {
        approvalSnapshotAuthorityRef.current.invalidate(event.session_id);
        scheduleApprovalRefresh(event.session_id, true);
      }
      if (event.type === 'semantic_archive.progress') {
        const payload = record(event.payload);
        const operationId = payload.operationId;
        const status = payload.status;
        if (
          typeof operationId === 'string' &&
          (status === 'started' ||
            status === 'generating' ||
            status === 'validating' ||
            status === 'completed' ||
            status === 'failed')
        ) {
          setSemanticArchiveOperation((current) =>
            event.session_id === current.selectedSessionId
              ? projectOriaCoreSemanticArchiveProgress(current, { operationId, status })
              : current
          );
        }
      }
    });
    const readStatus = async (retry: boolean): Promise<void> => {
      const version = ++statusVersion;
      statusRead?.abort();
      const controller = new AbortController();
      statusRead = controller;
      const api = window.electronAPI.oriaCore;
      const refreshVersion = sessionRefreshVersionRef.current;
      const current = () =>
        !cancelled &&
        api === window.electronAPI.oriaCore &&
        version === statusVersion &&
        (!retry || refreshVersion === sessionRefreshVersionRef.current);
      try {
        const status = await readBridgeStatus(
          () => api.getStatus(),
          STATUS_TIMEOUT_MS,
          controller.signal
        );
        if (current()) await receiveStatus(status, retry);
      } catch (cause) {
        if (!current()) return;
        // A manual read overtook the boot probe. Confirm readiness once instead
        // of letting that older failure replace the newer catalog.
        if (!retry && refreshVersion !== sessionRefreshVersionRef.current) return readStatus(true);
        handleReadFailure(cause, retry);
      } finally {
        if (statusRead === controller) statusRead = undefined;
      }
    };

    function endUnresolvedRecovery() {
      setProjection((current) =>
        current.activeTurnStatus === 'reconnecting'
          ? { ...current, activeTurnStatus: 'interrupted' }
          : current
      );
    }

    function handleReadFailure(cause: unknown, retry: boolean) {
      if (!retry && isBackgroundGatewayFailure(cause)) {
        const version = sessionRefreshVersionRef.current;
        recheck = setTimeout(() => {
          if (!cancelled && version === sessionRefreshVersionRef.current) void readStatus(true);
        }, STATUS_RECHECK_MS);
        return;
      }
      endUnresolvedRecovery();
      if (!runtimeReady || needsReactivation || linkedSessionId) {
        retryRuntimeReadRef.current = () => readStatus(false);
      }
      setCatalogError(errorMessage(cause));
    }

    function receiveStatus(status: OriaCoreRuntimeStatusView, retry = false) {
      if (cancelled) return;
      statusVersion += 1;
      statusRead?.abort();
      clearTimeout(recheck);
      retryRuntimeReadRef.current = null;
      setProjection((current) => ({ ...current, status }));
      if (status.state !== 'ready') {
        if (status.state !== 'starting' && status.state !== 'restarting') endUnresolvedRecovery();
        disconnectRuntime();
        return;
      }
      runtimeReady = true;
      if (readyRefresh?.rehydrating) return;

      const recovering = needsReactivation;
      const activeSessionId = activeSessionRef.current;
      const activeIdentity = activeSessionId && sessionIdentityRef.current.get(activeSessionId);
      const expectedUserIntent = userIntentGenerationRef.current;
      const openingLink = linkedSessionId && initialUserIntent === expectedUserIntent;
      const work = { rehydrating: Boolean(openingLink || (recovering && activeSessionId)) };
      readyRefresh = work;
      const isCurrent = () => !cancelled && readyRefresh === work;
      for (const sessionId of approvalSessionsToRefresh(
        activeSessionId,
        pendingApprovalSessionIdsRef.current,
        approvalsBySessionRef.current
      )) {
        // Activation refreshes its own approvals after reclaiming ownership.
        if (!recovering || sessionId !== activeSessionId) scheduleApprovalRefresh(sessionId);
      }
      return (async () => {
        try {
          await reconcileProfileHandoffsForRenderer();
          if (!isCurrent()) return;
          const refreshed = await refreshSessions();
          if (
            !isCurrent() ||
            refreshed.status === 'stale' ||
            expectedUserIntent !== userIntentGenerationRef.current
          )
            return;
          let sessionId: string | null = null;
          if (openingLink && linkedSessionId) {
            // Only an explicit deep link may open a conversation on cold start.
            // The gateway decides whether an unlisted linked id is openable.
            sessionId =
              resolveOriaCoreLinkedSession(
                linkedSessionId,
                refreshed.sessions,
                refreshed.archivedSessions
              )?.sessionId ?? linkedSessionId;
          } else if (recovering && activeSessionId) {
            // A replacement gateway can rebind the same public id to a different
            // conversation. Never carry ownership across a durable id mismatch.
            sessionId = activeIdentity
              ? ([...refreshed.sessions, ...refreshed.archivedSessions].find((session) =>
                  sameDurableSession(session, activeIdentity)
                )?.sessionId ?? null)
              : activeSessionId;
          }
          if (!sessionId) {
            if (recovering) endUnresolvedRecovery();
            needsReactivation = false;
            return;
          }
          const outcome = await hydrateSession(sessionId, {
            expectedUserIntent,
            isRecoveryCurrent: isCurrent,
          });
          if (!isCurrent() || outcome.status === 'stale') return;
          if (outcome.status === 'error' && isBackgroundGatewayFailure(outcome.message)) {
            handleReadFailure(outcome.message, retry);
            return;
          }
          needsReactivation = false;
          linkedSessionId = null;
          if (outcome.status === 'error') {
            endUnresolvedRecovery();
            setCatalogError(outcome.message);
          }
        } catch (cause) {
          if (isCurrent()) handleReadFailure(cause, retry);
        } finally {
          if (isCurrent()) readyRefresh = null;
        }
      })();
    }

    const unsubscribeStatus = window.electronAPI.oriaCore.onStatus((status) => {
      void receiveStatus(status);
    });
    if (!statusVersion) void readStatus(false);

    return () => {
      cancelled = true;
      statusRead?.abort();
      retryRuntimeReadRef.current = null;
      clearTimeout(recheck);
      unsubscribeEvents();
      unsubscribeStatus();
    };
  }, [
    activeSessionRef,
    approvalSnapshotAuthorityRef,
    approvalsBySessionRef,
    hostEventRelayRef,
    hydrateSession,
    pendingApprovalSessionIdsRef,
    reconcileProfileHandoffsForRenderer,
    refreshSessions,
    retryRuntimeReadRef,
    scheduleApprovalRefresh,
    setCatalogError,
    invalidateRuntimeReads,
    sessionRefreshVersionRef,
    setProjection,
    setSemanticArchiveOperation,
    sessionIdentityRef,
    userIntentGenerationRef,
  ]);
}
