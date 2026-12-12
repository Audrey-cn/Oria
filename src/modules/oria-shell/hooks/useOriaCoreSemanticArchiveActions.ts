import { useCallback } from 'react';
import type {
  OriaCoreSemanticArchiveOperationPhase,
  OriaCoreSemanticArchiveOperationView,
} from '../model/types';
import { emptySemanticArchiveOperation, errorMessage } from './useOriaCoreChatAuthority';

import type {
  OriaCoreChatStatePorts,
  OriaCoreHydrateSession,
  OriaCoreRefreshSessions,
} from './oriaCoreChatPorts';

export function useOriaCoreSemanticArchiveActions(
  state: Pick<
    OriaCoreChatStatePorts,
    'semanticRequestVersionRef' | 'semanticInFlightRef' | 'setError' | 'setSemanticArchiveOperation'
  >,
  semanticArchiveOperation: OriaCoreSemanticArchiveOperationView,
  hydrateSession: OriaCoreHydrateSession,
  refreshSessions: OriaCoreRefreshSessions
) {
  const { semanticRequestVersionRef, semanticInFlightRef, setError, setSemanticArchiveOperation } =
    state;

  const beginSemanticRequest = useCallback(
    (sessionId: string, phase: OriaCoreSemanticArchiveOperationPhase) => {
      if (semanticInFlightRef.current) return null;
      semanticInFlightRef.current = true;
      const version = semanticRequestVersionRef.current + 1;
      semanticRequestVersionRef.current = version;
      setError(null);
      setSemanticArchiveOperation((current) => ({
        ...current,
        selectedSessionId: sessionId,
        phase,
        operationId: null,
        progress: phase === 'generating' ? 'started' : null,
        warnings: [],
        error: null,
      }));
      return version;
    },
    [semanticInFlightRef, semanticRequestVersionRef, setError, setSemanticArchiveOperation]
  );

  const finishSemanticRequest = useCallback(
    (_version: number) => {
      semanticInFlightRef.current = false;
    },
    [semanticInFlightRef]
  );

  const failSemanticRequest = useCallback(
    (version: number, cause: unknown) => {
      const message = errorMessage(cause);
      if (semanticRequestVersionRef.current !== version) return;
      setError(message);
      setSemanticArchiveOperation((current) => ({
        ...current,
        phase: 'error',
        progress: current.phase === 'generating' ? 'failed' : current.progress,
        error: message,
      }));
    },
    [semanticRequestVersionRef, setError, setSemanticArchiveOperation]
  );

  const openSemanticArchive = useCallback(
    async (sessionId: string) => {
      const version = beginSemanticRequest(sessionId, 'loading');
      if (version === null) return;
      try {
        const result = await window.electronAPI.oriaCore.getSemanticArchive({ sessionId });
        if (semanticRequestVersionRef.current !== version) return;
        setSemanticArchiveOperation({
          selectedSessionId: sessionId,
          phase: result.state === 'preview' ? 'review' : 'idle',
          operationId: null,
          progress: null,
          preview: result.state === 'preview' ? result.preview : null,
          archive: result.state === 'preview' ? null : result.archive,
          warnings: [],
          error: null,
        });
      } catch (cause) {
        failSemanticRequest(version, cause);
      } finally {
        finishSemanticRequest(version);
      }
    },
    [
      beginSemanticRequest,
      failSemanticRequest,
      finishSemanticRequest,
      semanticRequestVersionRef,
      setSemanticArchiveOperation,
    ]
  );

  const createSemanticArchive = useCallback(
    async (sessionId: string) => {
      const version = beginSemanticRequest(sessionId, 'generating');
      if (version === null) return;
      try {
        const result = await window.electronAPI.oriaCore.createSemanticArchive(sessionId);
        if (semanticRequestVersionRef.current === version) {
          setSemanticArchiveOperation({
            selectedSessionId: sessionId,
            phase: 'review',
            operationId: result.operationId,
            progress: 'completed',
            preview: result.preview,
            archive: null,
            warnings: result.warnings,
            error: null,
          });
        } else {
          await window.electronAPI.oriaCore.cancelSemanticArchive({
            previewToken: result.preview.previewToken,
          });
        }
      } catch (cause) {
        failSemanticRequest(version, cause);
      } finally {
        finishSemanticRequest(version);
        await refreshSessions();
      }
    },
    [
      beginSemanticRequest,
      failSemanticRequest,
      finishSemanticRequest,
      refreshSessions,
      semanticRequestVersionRef,
      setSemanticArchiveOperation,
    ]
  );

  const commitSemanticArchive = useCallback(async () => {
    const selectedSessionId = semanticArchiveOperation.selectedSessionId;
    const previewToken = semanticArchiveOperation.preview?.previewToken;
    if (!selectedSessionId || !previewToken) return;
    const version = beginSemanticRequest(selectedSessionId, 'committing');
    if (version === null) return;
    try {
      const result = await window.electronAPI.oriaCore.commitSemanticArchive(previewToken);
      if (result.state === 'preview')
        throw new Error('Oria Core did not commit the semantic archive.');
      if (semanticRequestVersionRef.current === version) {
        setSemanticArchiveOperation({
          selectedSessionId,
          phase: 'idle',
          operationId: null,
          progress: null,
          preview: null,
          archive: result.archive,
          warnings: [],
          error: null,
        });
      }
    } catch (cause) {
      failSemanticRequest(version, cause);
    } finally {
      finishSemanticRequest(version);
      await refreshSessions();
    }
  }, [
    beginSemanticRequest,
    failSemanticRequest,
    finishSemanticRequest,
    refreshSessions,
    semanticArchiveOperation.preview?.previewToken,
    semanticArchiveOperation.selectedSessionId,
    semanticRequestVersionRef,
    setSemanticArchiveOperation,
  ]);

  const cancelSemanticArchive = useCallback(async () => {
    const selectedSessionId = semanticArchiveOperation.selectedSessionId;
    if (!selectedSessionId) return;
    const previewToken = semanticArchiveOperation.preview?.previewToken;
    if (semanticArchiveOperation.phase === 'generating' && !previewToken) {
      semanticRequestVersionRef.current += 1;
      setSemanticArchiveOperation({ ...emptySemanticArchiveOperation });
      return;
    }
    const version = beginSemanticRequest(selectedSessionId, 'loading');
    if (version === null) return;
    try {
      await window.electronAPI.oriaCore.cancelSemanticArchive(
        previewToken ? { previewToken } : { sessionId: selectedSessionId }
      );
      if (semanticRequestVersionRef.current === version) {
        setSemanticArchiveOperation({ ...emptySemanticArchiveOperation });
      }
    } catch (cause) {
      failSemanticRequest(version, cause);
    } finally {
      finishSemanticRequest(version);
      await refreshSessions();
    }
  }, [
    semanticArchiveOperation.selectedSessionId,
    semanticArchiveOperation.preview?.previewToken,
    semanticArchiveOperation.phase,
    beginSemanticRequest,
    semanticRequestVersionRef,
    setSemanticArchiveOperation,
    failSemanticRequest,
    finishSemanticRequest,
    refreshSessions,
  ]);

  const retainSemanticArchiveSource = useCallback(
    async (sessionId: string, retain: boolean) => {
      const version = beginSemanticRequest(sessionId, 'retaining');
      if (version === null) return;
      try {
        const archive = await window.electronAPI.oriaCore.retainSemanticArchiveSource(
          sessionId,
          retain
        );
        if (semanticRequestVersionRef.current === version) {
          setSemanticArchiveOperation((current) => ({
            ...current,
            phase: 'idle',
            archive,
            preview: null,
          }));
        }
      } catch (cause) {
        failSemanticRequest(version, cause);
      } finally {
        finishSemanticRequest(version);
        await refreshSessions();
      }
    },
    [
      beginSemanticRequest,
      failSemanticRequest,
      finishSemanticRequest,
      refreshSessions,
      semanticRequestVersionRef,
      setSemanticArchiveOperation,
    ]
  );

  const purgeSemanticArchiveSource = useCallback(
    async (sessionId: string) => {
      const version = beginSemanticRequest(sessionId, 'purging');
      if (version === null) return;
      try {
        await window.electronAPI.oriaCore.purgeSemanticArchiveSource(sessionId);
        const result = await window.electronAPI.oriaCore.getSemanticArchive({ sessionId });
        if (result.state === 'preview')
          throw new Error('Oria Core returned an uncommitted archive.');
        if (semanticRequestVersionRef.current === version) {
          setSemanticArchiveOperation((current) => ({
            ...current,
            phase: 'idle',
            preview: null,
            archive: result.archive,
          }));
        }
      } catch (cause) {
        failSemanticRequest(version, cause);
      } finally {
        finishSemanticRequest(version);
        await refreshSessions();
      }
    },
    [
      beginSemanticRequest,
      failSemanticRequest,
      finishSemanticRequest,
      refreshSessions,
      semanticRequestVersionRef,
      setSemanticArchiveOperation,
    ]
  );

  const exportSemanticArchiveSource = useCallback(
    async (sessionId: string) => {
      const version = beginSemanticRequest(sessionId, 'exporting');
      if (version === null)
        return { cancelled: true, filePath: null, error: 'Another archive action is running.' };
      try {
        const result = await window.electronAPI.oriaCore.exportSemanticArchiveSource(sessionId);
        if (result.error) throw new Error(result.error);
        if (semanticRequestVersionRef.current === version) {
          setSemanticArchiveOperation((current) => ({ ...current, phase: 'idle' }));
        }
        return result;
      } catch (cause) {
        failSemanticRequest(version, cause);
        return { cancelled: false, filePath: null, error: errorMessage(cause) };
      } finally {
        finishSemanticRequest(version);
        await refreshSessions();
      }
    },
    [
      beginSemanticRequest,
      failSemanticRequest,
      finishSemanticRequest,
      refreshSessions,
      semanticRequestVersionRef,
      setSemanticArchiveOperation,
    ]
  );

  const continueFromSemanticArchive = useCallback(
    async (sessionId: string) => {
      const version = beginSemanticRequest(sessionId, 'continuing');
      if (version === null) return null;
      try {
        const continued = await window.electronAPI.oriaCore.continueFromSemanticArchive(sessionId);
        const refreshed = await refreshSessions();
        if (refreshed.status === 'stale') {
          if (semanticRequestVersionRef.current === version) {
            setSemanticArchiveOperation((current) => ({ ...current, phase: 'idle' }));
          }
          return null;
        }
        await hydrateSession(continued.sessionId);
        if (semanticRequestVersionRef.current === version) {
          setSemanticArchiveOperation((current) => ({ ...current, phase: 'idle' }));
        }
        return continued;
      } catch (cause) {
        failSemanticRequest(version, cause);
        return null;
      } finally {
        finishSemanticRequest(version);
      }
    },
    [
      beginSemanticRequest,
      failSemanticRequest,
      finishSemanticRequest,
      hydrateSession,
      refreshSessions,
      semanticRequestVersionRef,
      setSemanticArchiveOperation,
    ]
  );

  return {
    openSemanticArchive,
    createSemanticArchive,
    commitSemanticArchive,
    cancelSemanticArchive,
    retainSemanticArchiveSource,
    purgeSemanticArchiveSource,
    exportSemanticArchiveSource,
    continueFromSemanticArchive,
  };
}
