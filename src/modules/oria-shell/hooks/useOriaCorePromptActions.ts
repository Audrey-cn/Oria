import type { SecretVaultEntrySummary } from '../../../types/secret-vault';
import { useState, useCallback, useRef } from 'react';
import { observeReasoningRuntimeEvent } from '../model/reasoningRuntimeFallback';
import { storeOriaCoreLiveTurn } from '../model/oriaCoreLiveTurn';
import type {
  OriaCoreApprovalChoice,
  OriaCoreApprovalView,
  OriaCorePendingPrompt,
} from '../model/types';
import { applyApprovalResolution, updateApprovalInteraction } from '../model/oriaCoreApprovalState';
import { approvalStatusForChoice, errorMessage } from './useOriaCoreChatAuthority';
import type { OriaCoreChatStatePorts, OriaCoreHydrateSession } from './oriaCoreChatPorts';
import {
  isUnconfirmedWorkbenchSend,
  submitWorkbenchPrompt,
} from '../model/workbenchPromptAdmission';

export function useOriaCorePromptSubmission(
  state: Pick<OriaCoreChatStatePorts, 'activeSessionRef' | 'setProjection' | 'setError'> &
    Partial<Pick<OriaCoreChatStatePorts, 'sessionIdentityRef'>>,
  hydrateSession?: OriaCoreHydrateSession
) {
  const { activeSessionRef, sessionIdentityRef, setProjection, setError } = state;

  const sending = useRef(new Set<string>());

  const submitPrompt = useCallback(
    async (text: string, attachmentPaths: string[] = [], expectedSessionId?: string) => {
      const sessionId = activeSessionRef.current;
      const trimmed = text.trim();
      if (!sessionId || !trimmed) return false;
      // A proposal decision may finish persisting after its thread was left.
      if (expectedSessionId !== undefined && sessionId !== expectedSessionId) return false;
      if (sending.current.has(sessionId)) return false;
      sending.current.add(sessionId);
      const api = window.electronAPI.oriaCore;
      const identity = sessionIdentityRef?.current.get(sessionId);
      const localMessageId = `user-${Date.now()}`;
      setError(null);
      setProjection((current) => ({
        ...current,
        messages: [
          ...current.messages,
          {
            id: localMessageId,
            role: 'user',
            content: trimmed,
            timestamp: new Date().toISOString(),
          },
        ],
        // Completed turns still reference these IDs in their persisted timeline.
        tools: current.tools,
        thinkingText: '',
        thinkingStartedAt: Date.now(),
        turnSegments: [],
        streamingText: '',
        assistantStreamAccum: '',
        sealedStreamOffset: 0,
        streamSegmentId: 0,
        activeTurnStatus: 'running',
        interimBoundaryPending: false,
      }));
      try {
        const status = await submitWorkbenchPrompt(
          activeSessionRef,
          api,
          sessionId,
          identity,
          trimmed,
          attachmentPaths
        );
        if (window.electronAPI.oriaCore !== api) return false;
        if (status === 'completed') {
          setProjection((current) => {
            const isActive = current.activeSessionId === sessionId;
            const turn = isActive ? current : current.liveTurnsBySession?.get(sessionId);
            if (!turn || turn.activeTurnStatus !== 'running') return current;
            const settled = { ...turn, activeTurnStatus: 'idle' as const };
            return isActive
              ? { ...current, ...settled }
              : storeOriaCoreLiveTurn(current, sessionId, settled);
          });
          if (activeSessionRef.current === sessionId) {
            await hydrateSession?.(sessionId).catch((cause) => setError(errorMessage(cause)));
          }
        }
        return true;
      } catch (cause) {
        if (window.electronAPI.oriaCore !== api) return false;
        observeReasoningRuntimeEvent({
          session_id: sessionId,
          type: 'error',
          payload: { message: errorMessage(cause) },
          receivedAt: Date.now(),
        });
        if (activeSessionRef.current === sessionId) {
          setError(
            isUnconfirmedWorkbenchSend(cause) ? 'ORIA_CORE_ADMISSION_UNKNOWN' : errorMessage(cause)
          );
        }
        setProjection((current) => {
          const isActive = current.activeSessionId === sessionId;
          const turn = isActive ? current : current.liveTurnsBySession?.get(sessionId);
          if (!turn) return current;
          const uncertain = isUnconfirmedWorkbenchSend(cause);
          if (!uncertain && turn.activeTurnStatus !== 'running') return current;
          const failed = {
            ...turn,
            messages:
              attachmentPaths.length || uncertain
                ? turn.messages.filter((message) => message.id !== localMessageId)
                : turn.messages,
            activeTurnStatus:
              turn.activeTurnStatus === 'running' ? ('error' as const) : turn.activeTurnStatus,
          };
          return isActive
            ? { ...current, ...failed }
            : storeOriaCoreLiveTurn(current, sessionId, failed);
        });
        return false;
      } finally {
        sending.current.delete(sessionId);
      }
    },
    [activeSessionRef, hydrateSession, sessionIdentityRef, setError, setProjection]
  );

  return submitPrompt;
}

export function useOriaCorePromptResponses(
  state: Pick<OriaCoreChatStatePorts, 'approvalsBySessionRef' | 'setProjection'>,
  refreshApprovals: (sessionId: string) => Promise<void>
) {
  const { approvalsBySessionRef, setProjection } = state;

  const [vaultReceipts, setVaultReceipts] = useState<Record<string, SecretVaultEntrySummary[]>>({});
  const sealVaultReceipt = (session: string, summary: SecretVaultEntrySummary) => {
    setVaultReceipts((current) => ({
      ...current,
      [session]: [
        ...(current[session] ?? []).filter(
          (entry) =>
            entry.envVar !== summary.envVar ||
            entry.scope !== summary.scope ||
            entry.projectPath !== summary.projectPath
        ),
        summary,
      ],
    }));
  };
  const revokeVaultReceipt = (summary: SecretVaultEntrySummary) => {
    setVaultReceipts((current) =>
      Object.fromEntries(
        Object.entries(current).map(([session, entries]) => [
          session,
          entries.filter(
            (entry) =>
              entry.envVar !== summary.envVar ||
              entry.scope !== summary.scope ||
              entry.projectPath !== summary.projectPath
          ),
        ])
      )
    );
  };
  const respond = useCallback(
    async (prompt: OriaCorePendingPrompt, value: string | boolean | { vaultEnvVar: string }) => {
      if (prompt.kind === 'clarify') {
        await window.electronAPI.oriaCore.respond({
          kind: 'clarify',
          sessionId: prompt.sessionId,
          requestId: prompt.requestId,
          answer: String(value),
        });
      } else if (prompt.kind === 'sudo') {
        await window.electronAPI.oriaCore.respond({
          kind: 'sudo',
          sessionId: prompt.sessionId,
          requestId: prompt.requestId,
          password: value === false ? null : String(value),
        });
      } else {
        await window.electronAPI.oriaCore.respond({
          kind: 'secret',
          sessionId: prompt.sessionId,
          requestId: prompt.requestId,
          ...(typeof value === 'object'
            ? { vaultEnvVar: value.vaultEnvVar }
            : { value: value === false ? null : String(value) }),
        });
      }
      setProjection((current) => {
        // R11-D06: the answered request must not replay from the buffer later.
        const pendingPromptBuffer = { ...current.pendingPromptBuffer };
        if (pendingPromptBuffer[prompt.sessionId]?.requestId === prompt.requestId) {
          delete pendingPromptBuffer[prompt.sessionId];
        }
        const pending = current.pendingPrompt;
        return {
          ...current,
          pendingPrompt:
            pending?.sessionId === prompt.sessionId && pending.requestId === prompt.requestId
              ? null
              : pending,
          pendingPromptBuffer,
        };
      });
    },
    [setProjection]
  );

  const submittingApprovals = useRef(new Set<string>());
  const respondApprovalChecked = useCallback(
    async (approval: OriaCoreApprovalView, choice: OriaCoreApprovalChoice) => {
      const key = JSON.stringify([approval.sessionId, approval.approvalId]);
      if (submittingApprovals.current.has(key)) return 'busy' as const;
      if (approval.status !== 'pending' || !approval.choices.includes(choice))
        return 'stale' as const;
      submittingApprovals.current.add(key);
      setProjection((current) => ({
        ...current,
        approvalsBySession: updateApprovalInteraction(
          current.approvalsBySession,
          approval.sessionId,
          approval.approvalId,
          { status: 'pending', submittingChoice: choice, error: undefined }
        ),
      }));
      try {
        const result = await window.electronAPI.oriaCore.respondApproval({
          sessionId: approval.sessionId,
          approvalId: approval.approvalId,
          choice,
        });
        if (
          !(result.resolved > 0) ||
          result.approvalId !== approval.approvalId ||
          result.choice !== choice
        ) {
          setProjection((current) => ({
            ...current,
            approvalsBySession: updateApprovalInteraction(
              current.approvalsBySession,
              approval.sessionId,
              approval.approvalId,
              {
                status: 'stale',
                submittingChoice: undefined,
                error: 'Approval expired or was already resolved.',
              }
            ),
          }));
          await refreshApprovals(approval.sessionId);
          return 'stale' as const;
        } else {
          setProjection((current) => {
            const approvalsBySession = applyApprovalResolution(current.approvalsBySession, {
              approvalId: approval.approvalId,
              sessionId: approval.sessionId,
              status: approvalStatusForChoice(result.choice),
              choice: result.choice,
            });
            approvalsBySessionRef.current = approvalsBySession;
            return { ...current, approvalsBySession };
          });
          return 'succeeded' as const;
        }
      } catch (cause) {
        setProjection((current) => ({
          ...current,
          approvalsBySession: updateApprovalInteraction(
            current.approvalsBySession,
            approval.sessionId,
            approval.approvalId,
            {
              status: 'pending',
              submittingChoice: undefined,
              error: errorMessage(cause),
            }
          ),
        }));
        return 'failed' as const;
      } finally {
        submittingApprovals.current.delete(key);
      }
    },
    [approvalsBySessionRef, refreshApprovals, setProjection]
  );

  const respondApproval = useCallback(
    async (approval: OriaCoreApprovalView, choice: OriaCoreApprovalChoice) => {
      await respondApprovalChecked(approval, choice);
    },
    [respondApprovalChecked]
  );
  return {
    respond,
    respondApproval,
    respondApprovalChecked,
    vaultReceipts,
    sealVaultReceipt,
    revokeVaultReceipt,
  };
}
