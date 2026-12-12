import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import type {
  OriaCoreProfileHandoffBeginInput,
  OriaCoreProfileHandoffController,
  OriaCoreProfileHandoffPhase,
  OriaCoreProfileHandoffPreview,
  OriaCoreProfileSessionIdentity,
} from '../model/types';

interface OriaCoreProfileHandoffPorts {
  refreshSessions(): Promise<
    | {
        status: 'committed';
        sessions: readonly OriaCoreProfileHandoffForegroundSession[];
      }
    | { status: 'stale' }
  >;
  activateSession(
    sessionId: string
  ): Promise<{ status: 'success' } | { status: 'stale' } | { status: 'error'; message: string }>;
  reportError(message: string | null): void;
}

export interface OriaCoreProfileHandoffForegroundSession extends OriaCoreProfileSessionIdentity {
  sessionId: string;
}

export interface OriaCoreProfileHandoffSelectionIntent {
  generation: number;
  session: OriaCoreProfileHandoffForegroundSession | null;
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function refreshContainsTarget(
  result: unknown,
  target: OriaCoreProfileHandoffForegroundSession
): boolean {
  if (
    !result ||
    typeof result !== 'object' ||
    !('status' in result) ||
    result.status !== 'committed' ||
    !('sessions' in result) ||
    !Array.isArray(result.sessions)
  ) {
    return false;
  }
  return result.sessions.some((candidate: unknown) => {
    if (!candidate || typeof candidate !== 'object') return false;
    return (
      'sessionId' in candidate &&
      candidate.sessionId === target.sessionId &&
      'storedSessionId' in candidate &&
      candidate.storedSessionId === target.storedSessionId &&
      'profile' in candidate &&
      candidate.profile === target.profile
    );
  });
}

function activationSucceeded(result: unknown): result is { status: 'success' } {
  return Boolean(
    result && typeof result === 'object' && 'status' in result && result.status === 'success'
  );
}

function durableSessionKey(session: OriaCoreProfileSessionIdentity | null): string | null {
  return session ? JSON.stringify([session.profile, session.storedSessionId]) : null;
}

export function useOriaCoreProfileHandoff(
  ports: OriaCoreProfileHandoffPorts,
  activeSession: OriaCoreProfileHandoffForegroundSession | null = null,
  selectionIntent: OriaCoreProfileHandoffSelectionIntent = { generation: 0, session: null }
): OriaCoreProfileHandoffController {
  const [preview, setPreview] = useState<OriaCoreProfileHandoffPreview | null>(null);
  const [phase, setPhase] = useState<OriaCoreProfileHandoffPhase>('idle');
  const [recoveryTargetSessionId, setRecoveryTargetSessionId] = useState<string | null>(null);
  const [approvedAttachments, setApprovedAttachments] = useState<
    Array<{ id: string; filename: string }>
  >([]);
  const previewRef = useRef<OriaCoreProfileHandoffPreview | null>(null);
  const beginInputRef = useRef<OriaCoreProfileHandoffBeginInput | null>(null);
  const recoveryTargetRef = useRef<OriaCoreProfileHandoffForegroundSession | null>(null);
  const operationRef = useRef(0);
  const phaseRef = useRef<OriaCoreProfileHandoffPhase>('idle');
  const activeDurableKey = durableSessionKey(activeSession);
  const selectedDurableKey = durableSessionKey(selectionIntent.session);
  const activeDurableKeyRef = useRef(activeDurableKey);
  const selectionGenerationRef = useRef(selectionIntent.generation);
  const sourceDurableKeyRef = useRef<string | null>(null);

  const publishPhase = useCallback((nextPhase: OriaCoreProfileHandoffPhase) => {
    phaseRef.current = nextPhase;
    setPhase(nextPhase);
  }, []);

  const publishPreview = useCallback(
    (nextPreview: OriaCoreProfileHandoffPreview | null, nextPhase: OriaCoreProfileHandoffPhase) => {
      previewRef.current = nextPreview;
      setPreview(nextPreview);
      publishPhase(nextPhase);
    },
    [publishPhase]
  );

  const resetHandoff = useCallback(() => {
    operationRef.current += 1;
    beginInputRef.current = null;
    sourceDurableKeyRef.current = null;
    recoveryTargetRef.current = null;
    setRecoveryTargetSessionId(null);
    setApprovedAttachments([]);
    publishPreview(null, 'idle');
  }, [publishPreview]);

  const invalidateForegroundHandoff = useCallback(() => {
    if (phaseRef.current !== 'preparing' && phaseRef.current !== 'review') return;
    const abandonedPreview = previewRef.current;
    resetHandoff();
    if (abandonedPreview) {
      void window.electronAPI.oriaCore
        .cancelProfileHandoff({ previewToken: abandonedPreview.previewToken })
        .catch(() => undefined);
    }
  }, [resetHandoff]);

  useLayoutEffect(() => {
    const selectionChanged = selectionGenerationRef.current !== selectionIntent.generation;
    selectionGenerationRef.current = selectionIntent.generation;
    activeDurableKeyRef.current = activeDurableKey;
    const sourceDurableKey = sourceDurableKeyRef.current;
    if (!sourceDurableKey) return;
    if (
      (selectionChanged && selectedDurableKey !== sourceDurableKey) ||
      activeDurableKey !== sourceDurableKey
    ) {
      invalidateForegroundHandoff();
    }
  }, [
    activeDurableKey,
    invalidateForegroundHandoff,
    selectedDurableKey,
    selectionIntent.generation,
  ]);

  useEffect(() => {
    const unsubscribe = window.electronAPI?.oriaCore?.onStatus?.((status) => {
      if (status.state !== 'ready' && phaseRef.current !== 'idle') resetHandoff();
    });
    return () => {
      operationRef.current += 1;
      unsubscribe?.();
    };
  }, [resetHandoff]);

  const preparePreview = useCallback(
    async (input: OriaCoreProfileHandoffBeginInput, expectedPhase: 'idle' | 'review') => {
      if (phaseRef.current !== expectedPhase) return false;
      const operation = ++operationRef.current;
      const sourceDurableKey = sourceDurableKeyRef.current;
      const previousPreview = previewRef.current;
      publishPhase('preparing');
      ports.reportError(null);
      try {
        const nextPreview = await window.electronAPI.oriaCore.prepareProfileHandoff(input);
        const sourceMismatch =
          sourceDurableKey !== null && durableSessionKey(nextPreview.source) !== sourceDurableKey;
        if (operationRef.current !== operation || sourceMismatch) {
          await window.electronAPI.oriaCore
            .cancelProfileHandoff({ previewToken: nextPreview.previewToken })
            .catch(() => undefined);
          if (operationRef.current === operation && sourceMismatch) {
            if (!previousPreview) sourceDurableKeyRef.current = null;
            publishPhase(previousPreview ? 'review' : 'idle');
          }
          return false;
        }
        beginInputRef.current = { ...input, attachmentIds: [...input.attachmentIds] };
        recoveryTargetRef.current = null;
        setRecoveryTargetSessionId(null);
        publishPreview(nextPreview, 'review');
        setApprovedAttachments(nextPreview.context.attachments);
        if (previousPreview && previousPreview.previewToken !== nextPreview.previewToken) {
          await window.electronAPI.oriaCore
            .cancelProfileHandoff({ previewToken: previousPreview.previewToken })
            .catch((cause) => ports.reportError(errorMessage(cause)));
        }
        return true;
      } catch (cause) {
        if (operationRef.current !== operation) return false;
        publishPhase(previousPreview ? 'review' : 'idle');
        ports.reportError(errorMessage(cause));
        return false;
      }
    },
    [ports, publishPhase, publishPreview]
  );

  const begin = useCallback(
    (input: OriaCoreProfileHandoffBeginInput) => {
      if (phaseRef.current !== 'idle') return Promise.resolve(false);
      sourceDurableKeyRef.current = activeDurableKeyRef.current;
      return preparePreview(input, 'idle');
    },
    [preparePreview]
  );

  const commit = useCallback(async () => {
    const activePreview = previewRef.current;
    if (!activePreview || phaseRef.current !== 'review') return null;
    const operation = ++operationRef.current;
    publishPhase('committing');
    ports.reportError(null);
    let committedTarget: string | null = null;
    try {
      const committed = await window.electronAPI.oriaCore.commitProfileHandoff({
        previewToken: activePreview.previewToken,
      });
      if (operationRef.current !== operation) return null;
      committedTarget = committed.sessionId;
      recoveryTargetRef.current = {
        sessionId: committed.sessionId,
        storedSessionId: committed.storedSessionId,
        profile: committed.profile,
      };
      setRecoveryTargetSessionId(committedTarget);

      const refresh = await ports.refreshSessions();
      if (
        !refreshContainsTarget(refresh, {
          sessionId: committed.sessionId,
          storedSessionId: committed.storedSessionId,
          profile: committed.profile,
        })
      ) {
        throw new Error('Oria Core session refresh did not include the exact committed target.');
      }
      if (operationRef.current !== operation) return null;

      const activation = await ports.activateSession(committedTarget);
      if (!activationSucceeded(activation)) {
        throw new Error('Oria Core committed the handoff but could not activate the target.');
      }
      if (operationRef.current !== operation) return null;

      resetHandoff();
      return committedTarget;
    } catch (cause) {
      if (operationRef.current !== operation) return null;
      if (committedTarget) {
        publishPreview(activePreview, 'recovery-required');
      } else {
        publishPreview(activePreview, 'review');
      }
      ports.reportError(errorMessage(cause));
      return null;
    }
  }, [ports, publishPhase, publishPreview, resetHandoff]);

  const cancel = useCallback(async () => {
    if (phaseRef.current === 'recovery-required') {
      resetHandoff();
      return true;
    }
    const activePreview = previewRef.current;
    if (!activePreview || phaseRef.current !== 'review') return false;
    const operation = ++operationRef.current;
    publishPhase('preparing');
    ports.reportError(null);
    try {
      await window.electronAPI.oriaCore.cancelProfileHandoff({
        previewToken: activePreview.previewToken,
      });
    } catch (cause) {
      if (operationRef.current === operation) {
        ports.reportError(errorMessage(cause));
      }
    } finally {
      if (operationRef.current === operation) resetHandoff();
    }
    return true;
  }, [ports, publishPhase, resetHandoff]);

  const reviseAttachments = useCallback(
    async (attachments: Array<{ id: string; filename: string }>) => {
      const input = beginInputRef.current;
      if (!input || recoveryTargetRef.current || phaseRef.current !== 'review') return false;
      return preparePreview(
        { ...input, attachmentIds: attachments.map((attachment) => attachment.id) },
        'review'
      );
    },
    [preparePreview]
  );

  const openRecoveryTarget = useCallback(async () => {
    const target = recoveryTargetRef.current;
    if (!target || phaseRef.current !== 'recovery-required') return false;
    const operation = ++operationRef.current;
    ports.reportError(null);
    try {
      const refresh = await ports.refreshSessions();
      if (operationRef.current !== operation) return false;
      if (!refreshContainsTarget(refresh, target)) {
        throw new Error('Oria Core session refresh did not include the committed handoff target.');
      }
      const activation = await ports.activateSession(target.sessionId);
      if (operationRef.current !== operation) return false;
      if (!activationSucceeded(activation)) {
        throw new Error(
          activation?.status === 'error'
            ? activation.message
            : 'Oria Core could not activate the committed handoff target.'
        );
      }
      resetHandoff();
      return true;
    } catch (cause) {
      if (operationRef.current === operation) ports.reportError(errorMessage(cause));
      return false;
    }
  }, [ports, resetHandoff]);

  return {
    preview,
    phase,
    recoveryTargetSessionId,
    approvedAttachments,
    begin,
    commit,
    cancel,
    reviseAttachments,
    openRecoveryTarget,
  };
}
