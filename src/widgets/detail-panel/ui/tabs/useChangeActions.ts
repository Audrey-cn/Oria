import { useCallback, useRef, useState } from 'react';
import type { ProjectItem } from '../../../../entities/session';
import { useChangeReviewStore, type ReviewReadState } from '../../../../features/change-review';
import { copyText } from '../../../../shared/utils';
import type {
  CodeReviewPreview,
  CodeReviewStartRequest,
  CodeReviewStartResponse,
} from '../../../../types/electron-api-workspace';
import type { ChangesTabCopy, ConfirmRevertState, ReviewFinding } from './changes-types';

export type CodeReviewScopeChoice = 'staged' | 'current-changes';

/** Snapshot shown in the confirm dialog: resolved files plus the raw response. */
export interface CodeReviewPreviewState {
  scope: CodeReviewScopeChoice;
  preview: CodeReviewPreview;
  /** Fingerprint of the change list the preview was resolved against. */
  listRevision: string;
}

interface UseChangeActionsOptions {
  sessionId?: string;
  workspaceChanges?: boolean;
  onDiscardFile?: (filePath: string) => Promise<{ ok: boolean; error?: string }>;
  onRefreshChanges?: () => Promise<void>;
  selectedProject?: ProjectItem;
  selectedChangeFile?: string;
  onSelectChangeFile: (filePath: string) => void;
  t: ChangesTabCopy;
  stageState?: { staged: boolean };
  setConfirmRevert: React.Dispatch<React.SetStateAction<ConfirmRevertState | null>>;
  setReviewFindings: React.Dispatch<React.SetStateAction<ReviewFinding[]>>;
  setIsReviewing: React.Dispatch<React.SetStateAction<boolean>>;
  setReviewSessionId: React.Dispatch<React.SetStateAction<string | null>>;
  setReviewRead: React.Dispatch<React.SetStateAction<ReviewReadState>>;
  setReviewPreview: React.Dispatch<React.SetStateAction<CodeReviewPreviewState | null>>;
  /** Stable fingerprint of the visible change list; a mismatch invalidates a preview. */
  changeListRevision: string;
  /** Current workspace session, sent as `workspaceSessionId` on every review request. */
  workspaceSessionId?: string;
}

export function useChangeActions({
  sessionId,
  workspaceChanges = false,
  onDiscardFile,
  onRefreshChanges,
  selectedProject,
  selectedChangeFile,
  onSelectChangeFile,
  t,
  stageState,
  setConfirmRevert,
  setReviewFindings,
  setIsReviewing,
  setReviewSessionId,
  setReviewRead,
  setReviewPreview,
  changeListRevision,
  workspaceSessionId,
}: UseChangeActionsOptions) {
  const setReviewPreviewState = useCallback(
    (next: CodeReviewPreviewState | null) => {
      reviewPreviewRef.current = next;
      setReviewPreview(next);
    },
    [setReviewPreview]
  );
  const currentSession = useRef(sessionId);
  currentSession.current = sessionId;
  const [sentReview, setSentReview] = useState<{
    id: string;
    staged: boolean;
    files: string[];
  } | null>(null);
  const reviewPreviewRef = useRef<CodeReviewPreviewState | null>(null);
  const setActionUnavailable = useCallback(() => {
    useChangeReviewStore.getState().setActionStatus({ tone: 'error', text: t.actionUnavailable });
  }, [t.actionUnavailable]);

  const performGitStage = useCallback(
    async (filePaths?: string[], unstage = false) => {
      try {
        const api = window.electronAPI?.gitPanel;
        const operation = unstage ? api?.unstage : api?.stage;
        if (!sessionId || !operation) throw new Error(t.actionUnavailable);
        const result = await operation({ sessionId, ...(filePaths ? { filePaths } : {}) });
        if (currentSession.current !== sessionId) return false;
        if (!result.ok) throw new Error(result.error || t.actionUnavailable);
        await onRefreshChanges?.();
        return true;
      } catch (error) {
        if (currentSession.current !== sessionId) return false;
        useChangeReviewStore.getState().setActionStatus({
          tone: 'error',
          text: error instanceof Error ? error.message : t.actionUnavailable,
        });
        return false;
      }
    },
    [sessionId, onRefreshChanges, t.actionUnavailable]
  );

  const performFileAction = useCallback(
    async (filePath: string, action: 'openFile' | 'acceptFile' | 'revertFile') => {
      if (workspaceChanges && action === 'acceptFile') return performGitStage([filePath]);
      if (!selectedProject && !onDiscardFile && !workspaceChanges) return;
      if (action === 'revertFile' && (onDiscardFile || workspaceChanges)) {
        try {
          const result = onDiscardFile
            ? await onDiscardFile(filePath)
            : await window.electronAPI?.gitPanel?.revert({ sessionId: sessionId!, filePath });
          if (currentSession.current !== sessionId) return;
          if (!result?.ok) throw new Error(result?.error || t.actionUnavailable);
          useChangeReviewStore.getState().setActionStatus({ tone: 'success', text: t.discarded });
          if (selectedChangeFile === filePath) onSelectChangeFile('');
          await onRefreshChanges?.();
          return true;
        } catch (error) {
          if (currentSession.current !== sessionId) return;
          useChangeReviewStore.getState().setActionStatus({
            tone: 'error',
            text: error instanceof Error ? error.message : t.actionUnavailable,
          });
          return false;
        }
      }
      const store = useChangeReviewStore.getState();
      const result =
        action === 'openFile'
          ? await store.openFile(filePath)
          : action === 'acceptFile'
            ? await store.acceptFile(filePath)
            : await store.revertFile(filePath);

      if (!result.ok && result.error === 'unavailable') {
        setActionUnavailable();
        return;
      }

      if (result.ok && action === 'revertFile' && selectedChangeFile === filePath) {
        onSelectChangeFile('');
      }
    },
    [
      selectedProject,
      selectedChangeFile,
      onSelectChangeFile,
      setActionUnavailable,
      onDiscardFile,
      onRefreshChanges,
      sessionId,
      t.actionUnavailable,
      t.discarded,
      workspaceChanges,
      performGitStage,
    ]
  );

  const handleChangeAction = useCallback(
    async (filePath: string, action: 'openFile' | 'acceptFile' | 'revertFile') => {
      if (action === 'revertFile') {
        setConfirmRevert({ kind: 'file', filePath });
        return;
      }
      await performFileAction(filePath, action);
    },
    [performFileAction, setConfirmRevert]
  );

  const performHunkAction = useCallback(
    async (hunkIndex: number, action: 'accept' | 'revert') => {
      if (!selectedProject || !selectedChangeFile) return;
      const store = useChangeReviewStore.getState();
      const result =
        action === 'accept'
          ? await store.acceptHunk(selectedChangeFile, hunkIndex)
          : await store.revertHunk(selectedChangeFile, hunkIndex);
      if (!result.ok && result.error === 'unavailable') setActionUnavailable();
    },
    [selectedProject, selectedChangeFile, setActionUnavailable]
  );

  const handleCopyPath = useCallback(
    async (filePath: string) => {
      const copied = await copyText(filePath);
      useChangeReviewStore.getState().setActionStatus({
        tone: copied ? 'info' : 'error',
        text: copied ? t.copiedPath : t.actionUnavailable,
      });
    },
    [t]
  );

  const performBatchAction = useCallback(
    async (action: 'acceptAll' | 'revertAll', filePaths: string[]) => {
      if (workspaceChanges && action === 'acceptAll') return performGitStage(filePaths);
      if (action === 'revertAll' && (onDiscardFile || workspaceChanges)) {
        for (const filePath of filePaths) {
          if (currentSession.current !== sessionId) return;
          if (!(await performFileAction(filePath, 'revertFile'))) return;
        }
        return;
      }
      if (!selectedProject) return;
      const store = useChangeReviewStore.getState();
      const result =
        action === 'acceptAll'
          ? await store.acceptAll(filePaths)
          : await store.revertAll(filePaths);

      if (!result.ok && result.error === 'unavailable') {
        setActionUnavailable();
        return;
      }

      if (
        result.ok &&
        action === 'revertAll' &&
        selectedChangeFile &&
        filePaths.includes(selectedChangeFile)
      ) {
        onSelectChangeFile('');
      }
    },
    [
      selectedProject,
      selectedChangeFile,
      onSelectChangeFile,
      setActionUnavailable,
      onDiscardFile,
      performFileAction,
      sessionId,
      workspaceChanges,
      performGitStage,
    ]
  );

  const handleStageToggle = useCallback(async () => {
    if (!selectedChangeFile) return;
    if (workspaceChanges) return performGitStage([selectedChangeFile], stageState?.staged);
    const store = useChangeReviewStore.getState();
    const result = stageState?.staged
      ? await store.unstageFile(selectedChangeFile)
      : await store.stageFile(selectedChangeFile);
    if (!result.ok && result.error === 'unavailable') setActionUnavailable();
  }, [selectedChangeFile, stageState, setActionUnavailable, workspaceChanges, performGitStage]);

  const handleBatchAction = useCallback(
    async (action: 'acceptAll' | 'revertAll', pendingFilePaths: string[]) => {
      if (action === 'revertAll') {
        setConfirmRevert({ kind: 'all', filePaths: pendingFilePaths });
        return;
      }
      await performBatchAction(action, pendingFilePaths);
    },
    [performBatchAction, setConfirmRevert]
  );

  const loadReviewFindings = useCallback(
    async (sessionId: string) => {
      setReviewRead((current) => ({ ...current, loading: true, error: null }));
      try {
        const getFindings = window.electronAPI?.review?.getFindings;
        if (!getFindings) throw new Error(t.actionUnavailable);
        const findings = await getFindings(sessionId);
        setReviewFindings(findings);
        setReviewRead({ loading: false, hasLoaded: true, stale: false, error: null });
        return true;
      } catch (error) {
        const message = error instanceof Error ? error.message : t.reviewFailed;
        setReviewRead((current) => ({
          loading: false,
          hasLoaded: current.hasLoaded,
          stale: current.hasLoaded,
          error: message,
        }));
        useChangeReviewStore.getState().setActionStatus({ tone: 'error', text: message });
        return false;
      }
    },
    [setReviewFindings, setReviewRead, t.actionUnavailable, t.reviewFailed]
  );

  const startReviewRequest = useCallback(
    async (request: CodeReviewStartRequest): Promise<CodeReviewStartResponse> => {
      const startReview = window.electronAPI?.review?.startReview;
      if (!startReview) return { ok: false, error: t.actionUnavailable };
      return await startReview(request);
    },
    [t.actionUnavailable]
  );

  /**
   * Two-phase entry: `previewOnly: true` resolves the review snapshot without
   * invoking the model. The confirm step re-calls with the snapshot id; a
   * changed list invalidates the snapshot so the user re-checks the scope.
   */
  const handleCodeReview = useCallback(
    async (reviewSessionId: string | null, scope: CodeReviewScopeChoice = 'current-changes') => {
      if (!selectedProject) return;
      if (reviewSessionId) {
        setReviewSessionId(null);
        setReviewFindings([]);
        setReviewRead({ loading: false, hasLoaded: false, stale: false, error: null });
        setReviewPreviewState(null);
        return;
      }
      setIsReviewing(true);
      try {
        const base: CodeReviewStartRequest = {
          rootPath: selectedProject.rootPath,
          scope,
          sessionTitle: `Review ${new Date().toLocaleDateString()}`,
          previewOnly: true,
          workspaceSessionId,
        };
        const result = await startReviewRequest(base);
        if (result?.ok && result.preview) {
          setReviewPreviewState({
            scope,
            preview: result.preview,
            listRevision: changeListRevision,
          });
        } else {
          useChangeReviewStore.getState().setActionStatus({
            tone: 'error',
            text: result?.error || t.codeReviewPreviewUnavailable,
          });
        }
      } catch (error) {
        useChangeReviewStore.getState().setActionStatus({
          tone: 'error',
          text: error instanceof Error ? error.message : t.reviewFailed,
        });
      } finally {
        setIsReviewing(false);
      }
    },
    [
      changeListRevision,
      selectedProject,
      setIsReviewing,
      setReviewFindings,
      setReviewPreviewState,
      setReviewRead,
      setReviewSessionId,
      startReviewRequest,
      t.reviewFailed,
      t.codeReviewPreviewUnavailable,
      workspaceSessionId,
    ]
  );

  /** Confirm the previewed scope and run the real review. */
  const confirmCodeReview = useCallback(async () => {
    const previewState = reviewPreviewRef.current;
    if (!selectedProject || !previewState) {
      useChangeReviewStore.getState().setActionStatus({
        tone: 'error',
        text: t.codeReviewPreviewUnavailable,
      });
      return;
    }
    if (previewState.listRevision !== changeListRevision) {
      setReviewPreviewState(null);
      useChangeReviewStore.getState().setActionStatus({
        tone: 'error',
        text: t.codeReviewSnapshotStale,
      });
      return;
    }
    setIsReviewing(true);
    try {
      const result = await startReviewRequest({
        rootPath: selectedProject.rootPath,
        scope: previewState.scope,
        sessionTitle: `Review ${new Date().toLocaleDateString()}`,
        snapshotId: previewState.preview.snapshotId,
        workspaceSessionId,
      });
      if (result?.ok && result.session) {
        setReviewPreviewState(null);
        setSentReview({
          id: result.session.id,
          staged: previewState.scope === 'staged',
          files: [...previewState.preview.files],
        });
        setReviewSessionId(result.session.id);
        await loadReviewFindings(result.session.id);
        const zh = t.reviewFailed === '审查失败';
        if (result.outcome && result.outcome !== 'findings') {
          const clean = result.outcome === 'no-issues';
          useChangeReviewStore.getState().setActionStatus({
            tone: clean ? 'success' : 'error',
            text: clean
              ? zh
                ? '审查完成，未发现问题。'
                : 'Review complete. No issues found.'
              : result.outcome === 'partial'
                ? zh
                  ? '只审查了部分内容，请核对略过的文件。'
                  : 'Partial review. Check the omitted files.'
                : zh
                  ? '未能读懂审查结果，请重试。'
                  : 'Could not read the review result. Please try again.',
          });
        }
      } else if (result?.error?.includes('changed')) {
        setReviewPreviewState(null);
        useChangeReviewStore.getState().setActionStatus({
          tone: 'error',
          text: t.codeReviewSnapshotStale,
        });
      } else {
        useChangeReviewStore.getState().setActionStatus({
          tone: 'error',
          text: result?.error || t.reviewFailed,
        });
      }
    } catch (error) {
      useChangeReviewStore.getState().setActionStatus({
        tone: 'error',
        text: error instanceof Error ? error.message : t.reviewFailed,
      });
    } finally {
      setIsReviewing(false);
    }
  }, [
    changeListRevision,
    loadReviewFindings,
    selectedProject,
    setIsReviewing,
    setReviewPreviewState,
    setReviewSessionId,
    startReviewRequest,
    t.reviewFailed,
    t.codeReviewPreviewUnavailable,
    t.codeReviewSnapshotStale,
    workspaceSessionId,
  ]);

  const cancelCodeReview = useCallback(() => {
    setReviewPreviewState(null);
  }, [setReviewPreviewState]);

  /** Dismiss an active review and drop its findings. */
  const clearCodeReview = useCallback(() => {
    setReviewSessionId(null);
    setReviewFindings([]);
    setReviewRead({ loading: false, hasLoaded: false, stale: false, error: null });
    setReviewPreviewState(null);
  }, [setReviewFindings, setReviewPreviewState, setReviewRead, setReviewSessionId]);

  const handleUpdateFindingStatus = useCallback(
    async (findingId: string, status: string) => {
      try {
        const updateFinding = window.electronAPI?.review?.updateFinding;
        if (!updateFinding) throw new Error(t.actionUnavailable);
        const result = await updateFinding(findingId, status);
        if (!result.ok) throw new Error(result.error || t.reviewFailed);
        setReviewFindings((prev) => prev.map((f) => (f.id === findingId ? { ...f, status } : f)));
      } catch (error) {
        useChangeReviewStore.getState().setActionStatus({
          tone: 'error',
          text: error instanceof Error ? error.message : t.reviewFailed,
        });
      }
    },
    [setReviewFindings, t.actionUnavailable, t.reviewFailed]
  );

  return {
    sentReview,
    performGitStage,
    performFileAction,
    handleChangeAction,
    performHunkAction,
    handleCopyPath,
    performBatchAction,
    handleStageToggle,
    handleBatchAction,
    handleCodeReview,
    confirmCodeReview,
    cancelCodeReview,
    clearCodeReview,
    loadReviewFindings,
    handleUpdateFindingStatus,
  };
}
