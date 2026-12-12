import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AgentRunEvent, DiffSummary, DiffSummaryFile } from '../../../entities/run';
import { useChangeReviewStore, type ReviewReadState } from '../../../features/change-review';
import { oriaCoreInvalidationBus } from '../model/oriaCoreInvalidationBus';

interface OriaCoreChangeFile {
  path: string;
  kind: 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked';
  additions?: number;
  deletions?: number;
}
interface OriaCoreChangesSnapshot {
  rootPath: string;
  changedFiles: OriaCoreChangeFile[];
}
interface GitActionResult {
  ok: boolean;
  error?: string;
}
export interface OriaCoreDesktopChanges {
  selectedChangeFile: string | undefined;
  handleSelectChangeFile: (filePath: string) => void;
  /** Includes an empty authoritative snapshot, so historical diffs cannot resurrect files. */
  oriaCoreDiffEvents: AgentRunEvent[];
  changedFileCount: number;
  changesRead: ReviewReadState;
  refreshChanges: () => Promise<void>;
  discardChangeFile: (filePath: string) => Promise<GitActionResult>;
}
const EMPTY_EVENTS: AgentRunEvent[] = [];
const EMPTY_READ: ReviewReadState = { loading: false, hasLoaded: false, stale: false, error: null };
const COMPLETE_READ: ReviewReadState = {
  loading: false,
  hasLoaded: true,
  stale: false,
  error: null,
};

function toDiffSummary(snapshot: OriaCoreChangesSnapshot): DiffSummary {
  const files: DiffSummaryFile[] = snapshot.changedFiles.map((file) => ({ ...file }));
  return {
    fileCount: files.length,
    additions: files.reduce((sum, file) => sum + (file.additions ?? 0), 0),
    deletions: files.reduce((sum, file) => sum + (file.deletions ?? 0), 0),
    hasChanges: files.length > 0,
    files,
  };
}

/** Tools can write through plugins or commands with arbitrary names; invalidate on their activity. */
function activityKey(sessionId: string, events: AgentRunEvent[]): string {
  return events
    .filter(
      (event) =>
        event.sessionId === sessionId &&
        (event.kind === 'command' || event.kind === 'diff' || event.kind === 'tool')
    )
    .map((event) => `${event.id}:${event.status}`)
    .join('|');
}

export function useOriaCoreDesktopChanges(
  sessionId: string,
  enabled: boolean,
  runEvents: AgentRunEvent[] = EMPTY_EVENTS,
  sessionOwnershipPending = false
): OriaCoreDesktopChanges {
  const [selection, setSelection] = useState<{ sessionId: string; path?: string }>({ sessionId });
  const [snapshotState, setSnapshot] = useState<{
    sessionId: string;
    value: OriaCoreChangesSnapshot;
    revision: number;
  } | null>(null);
  const [changesRead, setChangesRead] = useState<ReviewReadState>(EMPTY_READ);
  const currentSession = useRef(sessionId);
  currentSession.current = sessionId;
  const requestGeneration = useRef(0);
  const selectedChangeFile = selection.sessionId === sessionId ? selection.path : undefined;
  const snapshot = snapshotState?.sessionId === sessionId ? snapshotState.value : null;
  const selectedRef = useRef(selectedChangeFile);
  selectedRef.current = selectedChangeFile;

  const refreshChanges = useCallback(async () => {
    const generation = ++requestGeneration.current;
    if (!sessionId || sessionOwnershipPending) return;
    setChangesRead((previous) => ({ ...previous, loading: true, error: null }));
    try {
      const read = window.electronAPI?.oriaCore?.readWorkspaceChanges;
      if (!read) throw new Error('Workspace changes are unavailable.');
      const value = await read(sessionId);
      if (generation !== requestGeneration.current || currentSession.current !== sessionId) return;
      if (!value || !Array.isArray(value.changedFiles))
        throw new Error('Workspace changes are unavailable.');
      setSnapshot({ sessionId, value, revision: generation });
      setChangesRead(COMPLETE_READ);
      const selected = selectedRef.current;
      if (selected && !value.changedFiles.some((file) => file.path === selected)) {
        setSelection({ sessionId });
      }
      // Removed files must not keep an old selected preview or stale review decision.
      const paths = new Set(value.changedFiles.map((file) => file.path));
      const store = useChangeReviewStore.getState();
      if (store.sessionId === sessionId) {
        useChangeReviewStore.setState({
          diffPreviews: Object.fromEntries(
            Object.entries(store.diffPreviews).filter(([path]) => paths.has(path))
          ),
          diffReads: Object.fromEntries(
            Object.entries(store.diffReads).filter(([path]) => paths.has(path))
          ),
        });
      }
    } catch (error) {
      if (generation !== requestGeneration.current || currentSession.current !== sessionId) return;
      const message = error instanceof Error ? error.message : String(error);
      setChangesRead((previous) => ({
        loading: false,
        hasLoaded: previous.hasLoaded,
        stale: previous.hasLoaded,
        error: message.includes('does not own Oria session') ? null : message,
      }));
    }
  }, [sessionId, sessionOwnershipPending]);

  useEffect(() => {
    setSelection({ sessionId });
    setSnapshot(null);
    setChangesRead(EMPTY_READ);
    // Also read while another tab is active: badges have the same authority as the list.
    void refreshChanges();
    return () => {
      requestGeneration.current += 1;
    };
  }, [sessionId, refreshChanges]);

  const key = activityKey(sessionId, runEvents);
  const previousActivity = useRef({ sessionId, key });
  useEffect(() => {
    const previous = previousActivity.current;
    previousActivity.current = { sessionId, key };
    if (previous.sessionId !== sessionId || previous.key === key) return;
    const timer = setTimeout(() => {
      void refreshChanges();
    }, 200);
    return () => clearTimeout(timer);
  }, [key, refreshChanges, sessionId]);

  const oriaCoreDiffEvents = useMemo<AgentRunEvent[]>(
    () =>
      snapshot
        ? [
            {
              id: `oria-core-changes:${sessionId}:${snapshotState?.revision}`,
              sessionId,
              runId: `oria-core:${sessionId}`,
              eventType: 'run:step:complete',
              kind: 'diff',
              title: 'Workspace changes',
              detail: snapshot.rootPath,
              diffSummary: toDiffSummary(snapshot),
              status: 'complete',
              timestamp: new Date(),
            },
          ]
        : [],
    [snapshot, snapshotState?.revision, sessionId]
  );

  const handleSelectChangeFile = useCallback(
    (path: string) => {
      setSelection({ sessionId, path: path || undefined });
    },
    [sessionId]
  );

  useEffect(() => {
    if (!enabled || !selectedChangeFile || sessionOwnershipPending) return;
    let cancelled = false;
    const path = selectedChangeFile;
    const update = (
      read: ReviewReadState,
      preview?: {
        filePath: string;
        content: string;
        source: 'git' | 'computed' | 'preview' | 'unavailable';
      }
    ) => {
      if (
        cancelled ||
        currentSession.current !== sessionId ||
        useChangeReviewStore.getState().sessionId !== sessionId
      )
        return;
      useChangeReviewStore.setState((state) => ({
        loadingDiffPath: read.loading
          ? path
          : state.loadingDiffPath === path
            ? null
            : state.loadingDiffPath,
        diffReads: { ...state.diffReads, [path]: read },
        ...(preview ? { diffPreviews: { ...state.diffPreviews, [path]: preview } } : {}),
      }));
    };
    update({ ...EMPTY_READ, loading: true });
    void (async () => {
      try {
        const read = window.electronAPI?.oriaCore?.readWorkspaceFileDiff;
        if (!read) throw new Error('Workspace diff is unavailable.');
        const diff = await read({ sessionId, filePath: path });
        if (!diff || diff.source === 'unavailable')
          throw new Error(diff?.content || 'Workspace diff is unavailable.');
        update(COMPLETE_READ, diff);
      } catch (error) {
        const hasLoaded = Boolean(useChangeReviewStore.getState().diffPreviews[path]);
        update({
          loading: false,
          hasLoaded,
          stale: hasLoaded,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled, selectedChangeFile, sessionId, sessionOwnershipPending, snapshotState?.revision]);

  const discardChangeFile = useCallback(
    async (filePath: string): Promise<GitActionResult> => {
      try {
        const revert = window.electronAPI?.gitPanel?.revert;
        if (!revert) return { ok: false, error: 'Git discard is unavailable.' };
        const result = await revert({ sessionId, filePath });
        if (result.ok) oriaCoreInvalidationBus.emit(['workspace']);
        return result;
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    [sessionId]
  );

  return {
    selectedChangeFile,
    handleSelectChangeFile,
    oriaCoreDiffEvents,
    changedFileCount: snapshot?.changedFiles.length ?? 0,
    changesRead,
    refreshChanges,
    discardChangeFile,
  };
}
