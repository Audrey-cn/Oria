import {
  CheckCircle2,
  ChevronDown,
  Clock,
  FileDiff,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Minus,
  X,
} from 'lucide-react';
import { tLang } from '../../../../shared/i18n';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ConfirmDialog } from '../../../../shared/ui/ConfirmDialog';
import Modal from '../../../../shared/ui/Modal';
import type { AppSettings } from '../../../../types';
import type { ProjectItem } from '../../../../entities/session';
import type { AgentRunEvent } from '../../../../entities/run';
import { displayText } from '../../../../shared/utils';
import { useChangeReviewStore, type ReviewReadState } from '../../../../features/change-review';
import { DiffStatBadge, parseUnifiedDiff, type DiffAnnotation } from '../../../diff-viewer';
import {
  type ChangeKind,
  type ChangeReviewStatus,
  parseChangedFileLine,
  reviewStatusFromSummary,
} from './changes-parsers';
import { buildFileTree } from './changes-tree';
import type { TreeNode } from './changes-tree';
import { useChangesNavigation } from './useChangesNavigation';
import {
  changesTabCopy,
  type ChangesTabCopy,
  type ConfirmRevertState,
  type ReviewFinding,
} from './changes-types';
import { useChangeActions, type CodeReviewPreviewState } from './useChangeActions';
import { ChangesFileNavigator } from './ChangesFileNavigator';
import { DiffReaderPanel } from './DiffReaderPanel';
import { CodeReviewPanel } from './CodeReviewPanel';
import { ChangesShipBar } from './ChangesShipBar';
import { extractHunkPatch } from './changes-hunk-patch';
import { dispatchComposerDiagnostic } from '../../../../shared/events/workbenchEvents';

interface ChangesTabProps {
  /** Hermes snapshots own the list and preview; legacy review reads must not overwrite them. */
  workspaceChanges?: boolean;
  workspaceRead?: ReviewReadState;
  onRefreshChanges?: () => Promise<void>;
  onDiscardChangeFile?: (filePath: string) => Promise<{ ok: boolean; error?: string }>;
  taskSessionId: string;
  language: AppSettings['language'];
  selectedProject?: ProjectItem;
  selectedChangeFile?: string;
  /** Scroll the diff to a hunk (or the hunk containing a line) after opening. */
  scrollTarget?: { hunkIndex?: number; line?: number; nonce?: number };
  runEvents: AgentRunEvent[];
  onSelectChangeFile: (filePath: string) => void;
}

type GitApi = NonNullable<Window['electronAPI']['gitPanel']>;
type HunkAction = 'stage' | 'revert' | 'unstage';
type PendingReviewComment = { filePath: string; hunkIndex: number; line?: number; text: string };
type ApplyHunkPatch = (request: {
  sessionId: string;
  patch: string;
  action: HunkAction;
}) => ReturnType<GitApi['applyHunkPatch']>;

type LiveGitScope = 'staged' | 'unstaged' | 'untracked';
export type ChangesScopeFilter = 'latest-turn' | 'all' | LiveGitScope;
type LiveGitStatus = Awaited<
  ReturnType<NonNullable<Window['electronAPI']['gitPanel']>['getStatus']>
>;

const EMPTY_READ_STATE: ReviewReadState = {
  loading: false,
  hasLoaded: false,
  stale: false,
  error: null,
};

export interface LiveGitChangedFile {
  kind: ChangeKind;
  filePath: string;
  raw: string;
  status: ChangeReviewStatus;
  scopes: LiveGitScope[];
}

function gitStatusKind(status: string): ChangeKind {
  if (
    status === 'added' ||
    status === 'deleted' ||
    status === 'renamed' ||
    status === 'untracked'
  ) {
    return status;
  }
  return 'modified';
}

export function mergeLiveGitStatus(status: LiveGitStatus): LiveGitChangedFile[] {
  const byPath = new Map<string, LiveGitChangedFile>();
  const add = (item: { status: string; filePath: string }, scope: LiveGitScope) => {
    const current = byPath.get(item.filePath);
    if (current) {
      if (!current.scopes.includes(scope)) current.scopes.push(scope);
      return;
    }
    const kind = gitStatusKind(item.status);
    byPath.set(item.filePath, {
      kind,
      filePath: item.filePath,
      raw: `${kind}: ${item.filePath}`,
      status: 'pending',
      scopes: [scope],
    });
  };
  status.stagedFiles.forEach((item) => add(item, 'staged'));
  status.changedFiles.forEach((item) =>
    add(item, item.status === 'untracked' ? 'untracked' : 'unstaged')
  );
  return [...byPath.values()].sort((left, right) => left.filePath.localeCompare(right.filePath));
}

export function changeMatchesScope(
  filePath: string,
  liveGitFiles: LiveGitChangedFile[],
  scope: ChangesScopeFilter
): boolean {
  if (scope === 'latest-turn' || scope === 'all') return true;
  return liveGitFiles.some(
    (liveFile) => liveFile.filePath === filePath && liveFile.scopes.includes(scope)
  );
}

/** Files the whole-project stage/unstage dialog will act on, plus the list they were read from. */
export interface WorkspaceStagePlan {
  sessionId: string;
  unstage: boolean;
  paths: string[];
  /** Fingerprint of the live Git list; a mismatch on confirm forces reconfirmation. */
  listFingerprint: string;
  /** Files the repository summary reports but that are not in the visible list. */
  unseenCount: number;
  repositoryTotal: number;
}

function liveGitListFingerprint(files: LiveGitChangedFile[]): string {
  return files.map((file) => `${file.filePath}:${file.scopes.slice().sort().join(',')}`).join('\n');
}

const summaryActionClass =
  'inline-flex h-7 w-7 items-center justify-center rounded-md text-text-400 transition-colors hover:bg-control-hover hover:text-text-100 disabled:opacity-45';

export function ChangesScopeControls({
  language,
  labels,
  scope,
  onChange,
}: {
  language: AppSettings['language'];
  labels: Pick<ChangesTabCopy, 'scopeCurrent' | 'scopeAll'>;
  scope: ChangesScopeFilter;
  onChange: (scope: ChangesScopeFilter) => void;
}) {
  return (
    <div className="flex w-max shrink-0 items-center gap-0.5 whitespace-nowrap">
      <button
        type="button"
        data-changes-scope="latest-turn"
        aria-pressed={scope === 'latest-turn'}
        onClick={() => onChange('latest-turn')}
        className={`rounded px-1.5 py-0.5 text-xs transition-colors ${
          scope === 'latest-turn'
            ? 'bg-control-active text-text-200'
            : 'text-text-500 hover:bg-control-hover hover:text-text-300'
        }`}
      >
        {labels.scopeCurrent}
      </button>
      <button
        type="button"
        data-changes-scope="all"
        aria-pressed={scope === 'all'}
        onClick={() => onChange('all')}
        className={`rounded px-1.5 py-0.5 text-xs transition-colors ${
          scope === 'all'
            ? 'bg-control-active text-text-200'
            : 'text-text-500 hover:bg-control-hover hover:text-text-300'
        }`}
      >
        {labels.scopeAll}
      </button>
      {(['staged', 'unstaged', 'untracked'] as const).map((liveScope) => (
        <button
          key={liveScope}
          type="button"
          data-changes-scope={liveScope}
          aria-pressed={scope === liveScope}
          onClick={() => onChange(liveScope)}
          className={`rounded px-1.5 py-0.5 text-xs transition-colors ${
            scope === liveScope
              ? 'bg-control-active text-text-200'
              : 'text-text-500 hover:bg-control-hover hover:text-text-300'
          }`}
        >
          {language === 'zh'
            ? liveScope === 'staged'
              ? '已暂存'
              : liveScope === 'unstaged'
                ? '未暂存'
                : '未跟踪'
            : liveScope === 'staged'
              ? 'Staged'
              : liveScope === 'unstaged'
                ? 'Unstaged'
                : 'Untracked'}
        </button>
      ))}
    </div>
  );
}

export function ChangesReadStatusBanner({
  state,
  error,
  language,
  onRetry,
}: {
  state: 'initial-loading' | 'stale' | 'error';
  error?: string | null;
  language: AppSettings['language'];
  onRetry: () => void;
}) {
  return (
    <div
      data-changes-read-state={state}
      className="flex items-center justify-between gap-3 rounded-md border border-warning/25 bg-warning/10 px-2 py-1.5 text-[11px] leading-4 text-warning"
    >
      <span>{error || tLang(language, 'changes.loading')}</span>
      {error ? (
        <button
          type="button"
          onClick={onRetry}
          className="shrink-0 font-medium text-text-200 hover:text-text-100"
        >
          {tLang(language, 'changes.retry')}
        </button>
      ) : null}
    </div>
  );
}

function StagedHunkActions({
  patch,
  filePath,
  language,
  busy,
  onUnstage,
  onReveal,
}: {
  patch: string;
  filePath: string;
  language: AppSettings['language'];
  busy: boolean;
  onUnstage(index: number): void;
  onReveal(index: number): void;
}) {
  const [selected, setSelected] = useState(0);
  const hunks = useMemo(() => {
    const files = parseUnifiedDiff(patch);
    const file =
      files.find((item) => item.filePath === filePath) ??
      (files.length === 1 ? files[0] : undefined);
    if (!file || !extractHunkPatch(patch, filePath, 0)) return [];
    return file.hunks.map((hunk, index) => ({
      index,
      label: hunk.find((line) => line.type === 'hunk-header')?.content ?? `#${index + 1}`,
    }));
  }, [patch, filePath]);
  const index = hunks.some((hunk) => hunk.index === selected) ? selected : hunks[0]?.index;
  if (index === undefined) return null;
  const label = language === 'zh' ? '取消暂存块' : 'Unstage hunk';

  return (
    <div className="flex shrink-0 items-center gap-1 text-xs">
      <select
        aria-label={language === 'zh' ? '已暂存块' : 'Staged hunk'}
        className="h-7 min-w-0 flex-1 truncate rounded bg-control px-1.5 font-mono text-[11px] text-text-300"
        value={index}
        onChange={(event) => {
          const next = Number(event.target.value);
          setSelected(next);
          onReveal(next);
        }}
      >
        {hunks.map((hunk) => (
          <option key={hunk.index} value={hunk.index}>
            {hunk.label}
          </option>
        ))}
      </select>
      <button
        type="button"
        disabled={busy}
        className="inline-flex h-7 shrink-0 items-center gap-1 rounded bg-control px-2 text-text-300 hover:bg-control-hover disabled:opacity-45"
        onClick={() => onUnstage(index)}
      >
        <Minus size={12} />
        {label}
      </button>
    </div>
  );
}

export function ChangesTab({
  workspaceChanges = false,
  workspaceRead,
  onRefreshChanges,
  onDiscardChangeFile,
  taskSessionId,
  language,
  selectedProject,
  selectedChangeFile,
  scrollTarget,
  runEvents,
  onSelectChangeFile,
}: ChangesTabProps) {
  const copy = changesTabCopy[language === 'zh' ? 'zh' : 'en'];
  const t: ChangesTabCopy = workspaceChanges ? { ...copy, revertFile: copy.discardFile } : copy;

  // Store subscriptions
  const fileStatuses = useChangeReviewStore((s) => s.fileStatuses);
  const hunkStatusesByFile = useChangeReviewStore((s) => s.hunkStatuses);
  const diffPreviews = useChangeReviewStore((s) => s.diffPreviews);
  const loadingDiffPath = useChangeReviewStore((s) => s.loadingDiffPath);
  const actionStatus = useChangeReviewStore((s) => s.actionStatus);
  const reviewComments = useChangeReviewStore((s) => s.comments);
  const stageStates = useChangeReviewStore((s) => s.stageStates);
  const statusRead = useChangeReviewStore((s) => s.statusRead);
  const commentsRead = useChangeReviewStore((s) => s.commentsRead);
  const diffReads = useChangeReviewStore((s) => s.diffReads);
  const stageReads = useChangeReviewStore((s) => s.stageReads);

  // Local state
  const [confirmRevert, setConfirmRevert] = useState<ConfirmRevertState | null>(null);
  const [scopeFilter, setScopeFilter] = useState<ChangesScopeFilter>('latest-turn');
  const [liveGitFiles, setLiveGitFiles] = useState<LiveGitChangedFile[]>([]);
  const [viewMode, setViewMode] = useState<'tree' | 'list'>('tree');
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set());
  const [reviewFindings, setReviewFindings] = useState<ReviewFinding[]>([]);
  const [reviewPreview, setReviewPreview] = useState<CodeReviewPreviewState | null>(null);
  const [reviewMenuOpen, setReviewMenuOpen] = useState(false);
  const [pendingReview, setPendingReview] = useState<{
    sessionId: string;
    comments: PendingReviewComment[];
  } | null>(null);
  const pendingComments = pendingReview?.sessionId === taskSessionId ? pendingReview.comments : [];
  const [isReviewing, setIsReviewing] = useState(false);
  const [reviewSessionId, setReviewSessionId] = useState<string | null>(null);
  const [reviewRead, setReviewRead] = useState<ReviewReadState>(EMPTY_READ_STATE);
  const [liveGitRead, setLiveGitRead] = useState<ReviewReadState>(EMPTY_READ_STATE);
  const liveGitReadGenerationRef = useRef(0);
  const [commitPending, setCommitPending] = useState(false);
  const [gitActionPending, setGitActionPending] = useState(false);
  const gitActionLock = useRef(false);
  const [gitRevision, setGitRevision] = useState(0);
  const [stagePlan, setStagePlan] = useState<WorkspaceStagePlan | null>(null);
  const [stagePlanNotice, setStagePlanNotice] = useState<string | null>(null);
  const [gitPreview, setGitPreview] = useState<{
    sessionId: string;
    filePath: string;
    content: string;
    staged: boolean;
  } | null>(null);
  const [hunkScrollTarget, setHunkScrollTarget] = useState<typeof scrollTarget>();
  const [confirmHunk, setConfirmHunk] = useState<{ patch: string; filePath: string } | null>(null);
  const currentSession = useRef(taskSessionId);
  currentSession.current = taskSessionId;

  // Derived values
  const rootPath = selectedProject?.rootPath ?? null;
  const snapshotPreview = (selectedChangeFile && diffPreviews[selectedChangeFile]) || null;
  const activeGitPreview =
    gitPreview?.sessionId === taskSessionId && gitPreview.filePath === selectedChangeFile
      ? gitPreview
      : null;
  const diffPreview = activeGitPreview
    ? { content: activeGitPreview.content, source: 'git' }
    : snapshotPreview;
  const isDiffLoading = !!selectedChangeFile && loadingDiffPath === selectedChangeFile;
  const hunkStatuses = (selectedChangeFile && hunkStatusesByFile[selectedChangeFile]) || {};
  const selectedGitFile = liveGitFiles.find((file) => file.filePath === selectedChangeFile);
  const stageState =
    workspaceChanges && selectedGitFile
      ? { staged: selectedGitFile.scopes.includes('staged') }
      : selectedChangeFile
        ? stageStates[selectedChangeFile]
        : undefined;

  const refreshLiveGitFiles = useCallback(async () => {
    const generation = liveGitReadGenerationRef.current + 1;
    liveGitReadGenerationRef.current = generation;
    const getStatus = window.electronAPI?.gitPanel?.getStatus;
    if (!taskSessionId || (!rootPath && !workspaceChanges)) {
      setLiveGitFiles([]);
      setLiveGitRead(EMPTY_READ_STATE);
      return;
    }
    if (!getStatus) {
      setLiveGitRead((current) => ({
        loading: false,
        hasLoaded: current.hasLoaded,
        stale: current.hasLoaded,
        error: t.actionUnavailable,
      }));
      return;
    }
    setLiveGitRead((current) => ({ ...current, loading: true, error: null }));
    try {
      const status = await getStatus({ sessionId: taskSessionId });
      if (!Array.isArray(status.changedFiles) || !Array.isArray(status.stagedFiles)) {
        throw new Error(('error' in status && String(status.error)) || t.actionUnavailable);
      }
      const next = mergeLiveGitStatus(status);
      if (generation !== liveGitReadGenerationRef.current) return;
      setLiveGitFiles(next);
      setLiveGitRead({ loading: false, hasLoaded: true, stale: false, error: null });
    } catch (error) {
      if (generation !== liveGitReadGenerationRef.current) return;
      setLiveGitRead((current) => ({
        loading: false,
        hasLoaded: current.hasLoaded,
        stale: current.hasLoaded,
        error: error instanceof Error ? error.message : t.actionUnavailable,
      }));
    }
  }, [rootPath, t.actionUnavailable, taskSessionId, workspaceChanges]);

  const refreshWorkspaceChanges = useCallback(async () => {
    await Promise.all([refreshLiveGitFiles(), onRefreshChanges?.()]);
    if (currentSession.current === taskSessionId) setGitRevision((value) => value + 1);
  }, [refreshLiveGitFiles, onRefreshChanges, taskSessionId]);

  // Sync on new diff events
  const diffEvents = useMemo(
    () =>
      runEvents.filter(
        (event) =>
          event.kind === 'diff' &&
          (!workspaceChanges ||
            (event.sessionId === taskSessionId && event.id.startsWith('oria-core-changes:')))
      ),
    [runEvents, taskSessionId, workspaceChanges]
  );
  const latestDiffEvent = diffEvents.at(-1);
  // Turn events narrow Current while the workspace snapshot remains the source of file rows.
  const latestTurnDiffEvent =
    workspaceChanges && latestDiffEvent
      ? runEvents.findLast(
          (event) =>
            event.sessionId === taskSessionId &&
            !event.id.startsWith('oria-core-changes:') &&
            (event.kind === 'diff' || event.diffSummary?.hasChanges)
        )
      : undefined;
  const latestDiffEventId = latestDiffEvent?.id;
  // Build changed files list
  const changedFiles = useMemo(() => {
    const diffSource = scopeFilter === 'latest-turn' ? diffEvents.slice(-1) : diffEvents;
    const allFiles: Array<{
      kind: ChangeKind;
      filePath: string;
      raw: string;
      additions?: number;
      deletions?: number;
      status: ChangeReviewStatus;
    }> = [];

    for (const diffEvent of diffSource) {
      const structuredFiles = diffEvent?.diffSummary?.files ?? [];
      const fallbackLines =
        diffEvent?.detail
          ?.split('\n')
          .filter((line) => /^(added|modified|deleted|renamed|untracked):\s+/.test(line)) ?? [];

      if (structuredFiles.length > 0) {
        const summaryReviewStatus = reviewStatusFromSummary(diffEvent.diffSummary);
        for (const file of structuredFiles) {
          if (!allFiles.some((f) => f.filePath === file.path)) {
            allFiles.push({
              kind: file.kind as ChangeKind,
              filePath: file.path,
              raw: `${file.kind}: ${file.path}`,
              additions: file.additions,
              deletions: file.deletions,
              status: (workspaceChanges
                ? 'pending'
                : (fileStatuses[file.path] ??
                  file.reviewStatus ??
                  summaryReviewStatus)) as ChangeReviewStatus,
            });
          }
        }
      } else {
        const summaryReviewStatus = reviewStatusFromSummary(diffEvent.diffSummary);
        for (const line of fallbackLines) {
          const parsed = parseChangedFileLine(line);
          if (parsed && !allFiles.some((f) => f.filePath === parsed.filePath)) {
            allFiles.push({
              ...parsed,
              status: (fileStatuses[parsed.filePath] ?? summaryReviewStatus) as ChangeReviewStatus,
            });
          }
        }
      }
    }

    for (const liveFile of workspaceChanges ? [] : liveGitFiles) {
      const existing = allFiles.find((file) => file.filePath === liveFile.filePath);
      if (existing) continue;
      allFiles.push({
        ...liveFile,
        status: fileStatuses[liveFile.filePath] ?? liveFile.status,
      });
    }

    const latestTurnPaths = latestTurnDiffEvent?.diffSummary
      ? new Set(latestTurnDiffEvent.diffSummary.files.map((file) => file.path))
      : latestTurnDiffEvent?.detail
        ? new Set(
            latestTurnDiffEvent.detail
              .split('\n')
              .map((line) => parseChangedFileLine(line)?.filePath)
          )
        : undefined;

    return allFiles.filter((item) => {
      if (item.status === 'reverted') return false;
      if (scopeFilter === 'latest-turn' && latestTurnPaths && !latestTurnPaths.has(item.filePath))
        return false;
      return changeMatchesScope(item.filePath, liveGitFiles, scopeFilter);
    });
  }, [fileStatuses, diffEvents, latestTurnDiffEvent, liveGitFiles, scopeFilter, workspaceChanges]);

  const pendingChangedFiles = changedFiles.filter((item) => item.status === 'pending');
  const fileTree = useMemo(() => buildFileTree(changedFiles), [changedFiles]);

  /** Authoritative totals (the rendered list may be truncated); feeds review labels. */
  const [gitSummary, setGitSummary] = useState<{
    fileCount: number;
    stagedFileCount: number;
  } | null>(null);
  const reviewScopeCounts = useMemo(() => {
    const staged =
      gitSummary?.stagedFileCount ??
      liveGitFiles.filter((file) => file.scopes.includes('staged')).length;
    const project =
      gitSummary?.fileCount ??
      (liveGitFiles.length || (workspaceChanges ? 0 : changedFiles.length));
    return {
      staged,
      project,
      /** Summary totals can exceed the rendered list (list truncation / fresh snapshot). */
      stagedFromSummary: gitSummary?.stagedFileCount !== undefined,
      projectFromSummary: gitSummary?.fileCount !== undefined,
    };
  }, [changedFiles.length, gitSummary, liveGitFiles, workspaceChanges]);

  /** Fingerprint of the visible change list; used to invalidate a stale review preview. */
  const changeListRevision = useMemo(
    () =>
      [
        changedFiles.map((file) => file.filePath).join('\n'),
        gitRevision,
        reviewScopeCounts.staged,
        reviewScopeCounts.project,
      ].join('|'),
    [changedFiles, gitRevision, reviewScopeCounts.project, reviewScopeCounts.staged]
  );

  // Actions hook
  const {
    performGitStage,
    performFileAction,
    handleChangeAction,
    performHunkAction,
    handleCopyPath,
    performBatchAction,
    handleStageToggle,
    handleBatchAction,
    handleCodeReview,
    sentReview,
    confirmCodeReview,
    cancelCodeReview,
    clearCodeReview,
    loadReviewFindings,
    handleUpdateFindingStatus,
  } = useChangeActions({
    sessionId: taskSessionId,
    workspaceChanges,
    onDiscardFile: onDiscardChangeFile,
    onRefreshChanges: refreshWorkspaceChanges,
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
    workspaceSessionId: taskSessionId,
  });

  // Worktree hunks stage against the index. Staged hunks unstage against HEAD.
  useEffect(() => {
    if (!workspaceChanges || !selectedChangeFile || !window.electronAPI?.gitPanel?.getDiff) return;
    let cancelled = false;
    setGitPreview(null);
    setHunkScrollTarget(undefined);
    if (selectedGitFile?.scopes.includes('untracked')) return;
    const staged =
      scopeFilter === 'staged' ||
      Boolean(
        selectedGitFile?.scopes.includes('staged') &&
        !selectedGitFile.scopes.includes('unstaged') &&
        !selectedGitFile.scopes.includes('untracked')
      );
    void window.electronAPI.gitPanel
      .getDiff({ sessionId: taskSessionId, filePath: selectedChangeFile, patch: true, staged })
      .then((result) => {
        if (cancelled || currentSession.current !== taskSessionId) return;
        if (!result.ok) throw new Error(result.error || t.actionUnavailable);
        setGitPreview({
          sessionId: taskSessionId,
          filePath: selectedChangeFile,
          content: result.diff ?? '',
          staged,
        });
      })
      .catch((error: unknown) => {
        if (cancelled || currentSession.current !== taskSessionId) return;
        useChangeReviewStore.getState().setActionStatus({
          tone: 'error',
          text: error instanceof Error ? error.message : t.actionUnavailable,
        });
      });
    return () => {
      cancelled = true;
    };
  }, [
    workspaceChanges,
    selectedChangeFile,
    taskSessionId,
    gitRevision,
    scopeFilter,
    selectedGitFile,
    t.actionUnavailable,
  ]);

  // Initialize store with root path
  useEffect(() => {
    liveGitReadGenerationRef.current += 1;
    setLiveGitFiles([]);
    setLiveGitRead(EMPTY_READ_STATE);
    setReviewFindings([]);
    setReviewSessionId(null);
    setReviewRead(EMPTY_READ_STATE);
    setConfirmRevert(null);
    setCommitPending(false);
    setGitActionPending(false);
    gitActionLock.current = false;
    setGitPreview(null);
    setConfirmHunk(null);
    useChangeReviewStore.getState().setScope(taskSessionId || null, rootPath);
    setReviewPreview(null);
    setStagePlan(null);
    setStagePlanNotice(null);
    setGitSummary(null);
    setReviewMenuOpen(false);
    if (taskSessionId && (rootPath || workspaceChanges)) {
      if (!workspaceChanges) void useChangeReviewStore.getState().refreshStatuses();
      void useChangeReviewStore.getState().refreshComments();
      void refreshLiveGitFiles();
    }
    return () => {
      liveGitReadGenerationRef.current += 1;
    };
  }, [refreshLiveGitFiles, rootPath, taskSessionId, workspaceChanges]);

  // Load diff when selected file changes
  useEffect(() => {
    if (workspaceChanges || !rootPath || !selectedChangeFile) return;
    void useChangeReviewStore.getState().loadFileDiff(selectedChangeFile, { showLoading: true });
    void useChangeReviewStore.getState().refreshStageState(selectedChangeFile);
  }, [rootPath, selectedChangeFile, workspaceChanges]);

  const selectedChangeFileRef = useRef(selectedChangeFile);
  useEffect(() => {
    selectedChangeFileRef.current = selectedChangeFile;
  }, [selectedChangeFile]);
  useEffect(() => {
    if ((!rootPath && !workspaceChanges) || !latestDiffEventId) return;
    if (!workspaceChanges) void useChangeReviewStore.getState().refreshStatuses();
    void refreshLiveGitFiles();
    const currentSelectedChangeFile = selectedChangeFileRef.current;
    if (currentSelectedChangeFile && !workspaceChanges) {
      void useChangeReviewStore.getState().loadFileDiff(currentSelectedChangeFile);
    }
  }, [refreshLiveGitFiles, rootPath, latestDiffEventId, workspaceChanges]);

  // Authoritative Git totals for scope labels and whole-project staging counts.
  useEffect(() => {
    const getSummary = window.electronAPI?.gitPanel?.getSummary;
    if (!taskSessionId || !workspaceChanges || !getSummary) {
      setGitSummary(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const summary = await getSummary({ sessionId: taskSessionId });
        if (cancelled || currentSession.current !== taskSessionId) return;
        if (typeof summary?.fileCount !== 'number') return;
        setGitSummary({
          fileCount: summary.fileCount,
          stagedFileCount: summary.stagedFileCount ?? 0,
        });
      } catch {
        if (!cancelled) setGitSummary(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [taskSessionId, workspaceChanges, gitRevision]);

  useEffect(() => {
    if (!reviewMenuOpen) return;
    const close = (event: MouseEvent) => {
      if (!(event.target as Element)?.closest?.('[data-changes-review-menu]')) {
        setReviewMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [reviewMenuOpen]);

  /**
   * Latest-turn rows come from live Git when no turn-diff event can attribute
   * them to this turn. Say so instead of silently claiming full attribution.
   */
  const latestTurnAttribution = useMemo(
    () =>
      workspaceChanges &&
      changedFiles.length > 0 &&
      changedFiles.every((file) => liveGitFiles.some((live) => live.filePath === file.filePath)),
    [changedFiles, liveGitFiles, workspaceChanges]
  );

  // Auto-expand dirs when switching to tree view
  useEffect(() => {
    if (viewMode !== 'tree' || fileTree.length === 0) return;
    const allDirPaths = new Set<string>();
    const collectDirs = (nodes: TreeNode[]) => {
      for (const node of nodes) {
        if (node.isDir) {
          allDirPaths.add(node.path);
          collectDirs(node.children);
        }
      }
    };
    collectDirs(fileTree);
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      let changed = false;
      for (const dir of allDirPaths) {
        if (!next.has(dir)) {
          next.add(dir);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [viewMode, fileTree]);

  const handleToggleDir = useCallback((path: string) => {
    setExpandedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  // Diff annotations (comments + findings merged)
  const diffAnnotations = useMemo<DiffAnnotation[]>(() => {
    if (!selectedChangeFile) return [];
    const findingAnnotations: DiffAnnotation[] = reviewFindings
      .filter((finding) => finding.filePath === selectedChangeFile)
      .map((finding) => ({
        id: finding.id,
        source: 'finding' as const,
        title: finding.title,
        description: finding.description,
        suggestion: finding.suggestion,
        severity:
          finding.severity === 'critical'
            ? ('critical' as const)
            : finding.severity === 'warning'
              ? ('warning' as const)
              : ('info' as const),
        status: finding.status,
        resolved: finding.status === 'fixed' || finding.status === 'ignored',
        line: finding.lineStart,
      }));
    const commentAnnotations: DiffAnnotation[] = (reviewComments[selectedChangeFile] ?? []).map(
      (comment) => ({
        id: comment.id,
        source: 'comment' as const,
        title: comment.text,
        resolved: comment.resolved,
        author: comment.author,
        hunkIndex: comment.hunkIndex,
        line: comment.line,
      })
    );
    return [...findingAnnotations, ...commentAnnotations];
  }, [selectedChangeFile, reviewFindings, reviewComments]);

  const handleAddComment = useCallback(
    (anchor: { hunkIndex: number; line?: number }, text: string) => {
      if (!selectedChangeFile) return;
      const comment = { filePath: selectedChangeFile, text, ...anchor };
      if (taskSessionId) {
        setPendingReview((current) => ({
          sessionId: taskSessionId,
          comments: [...(current?.sessionId === taskSessionId ? current.comments : []), comment],
        }));
      }
      void useChangeReviewStore.getState().addComment(comment);
    },
    [selectedChangeFile, taskSessionId]
  );

  const submitReview = () => {
    if (!pendingComments.length) return;
    const zh = language === 'zh';
    const heading = zh ? '请处理以下审阅意见' : 'Please address these review comments';
    const items = pendingComments.map(({ filePath, line, hunkIndex, text }) => {
      const location =
        line === undefined
          ? `${filePath} (${zh ? '变更块' : 'hunk'} ${hunkIndex + 1})`
          : `${filePath}:${line}`;
      const body = text
        .split('\n')
        .map((paragraph) => `  > ${paragraph}`)
        .join('\n');
      return `- \`${location}\`\n${body}`;
    });
    if (
      dispatchComposerDiagnostic({
        sessionId: taskSessionId,
        summary: `## ${heading}\n\n${items.join('\n\n')}`,
      })
    ) {
      setPendingReview(null);
    }
  };

  const handleResolveAnnotation = useCallback(
    (annotation: DiffAnnotation, resolved: boolean) => {
      if (annotation.source === 'comment') {
        void useChangeReviewStore.getState().resolveComment(annotation.id, resolved);
        return;
      }
      void handleUpdateFindingStatus(annotation.id, resolved ? 'fixed' : 'open');
    },
    [handleUpdateFindingStatus]
  );

  // Labels and counts
  const changeCounts = changedFiles.reduce(
    (counts, item) => {
      counts[item.kind] += 1;
      return counts;
    },
    { added: 0, modified: 0, deleted: 0, renamed: 0, untracked: 0 } satisfies Record<
      ChangeKind,
      number
    >
  );
  const changeKindLabels: Record<ChangeKind, string> = {
    added: t.added,
    modified: t.modified,
    deleted: t.deleted,
    renamed: t.renamed,
    untracked: t.untracked,
  };
  const changeStatusLabels: Record<ChangeReviewStatus, string> = {
    pending: t.pending,
    accepted: t.accepted,
    reverted: t.reverted,
  };
  const selectedChange = changedFiles.find((item) => item.filePath === selectedChangeFile);
  const selectedChangeIsPending = selectedChange?.status === 'pending';
  const acceptedFileCount = changedFiles.filter((item) => item.status === 'accepted').length;

  const { selectedChangeIndex, reviewPosition, handleSelectRelativeChange } = useChangesNavigation({
    changedFiles,
    selectedChangeFile,
    onSelectChangeFile,
  });
  const selectedDiffRead = selectedChangeFile ? diffReads[selectedChangeFile] : undefined;
  const selectedStageRead = selectedChangeFile ? stageReads[selectedChangeFile] : undefined;
  const readStates = [
    statusRead,
    liveGitRead,
    commentsRead,
    selectedDiffRead,
    selectedStageRead,
    reviewRead,
    workspaceRead,
  ].filter((state): state is ReviewReadState => Boolean(state));
  const failedRead = readStates.find((state) => state.error);
  const isInitialReadLoading = readStates.some((state) => state.loading && !state.hasLoaded);
  const readDisplayState = failedRead
    ? failedRead.stale
      ? 'stale'
      : 'error'
    : isInitialReadLoading
      ? 'initial-loading'
      : null;
  const retryReads = useCallback(async () => {
    const store = useChangeReviewStore.getState();
    const requests: Promise<unknown>[] = [refreshWorkspaceChanges(), store.refreshComments()];
    if (!workspaceChanges) requests.push(store.refreshStatuses());
    if (selectedChangeFile && !workspaceChanges) {
      requests.push(
        store.loadFileDiff(selectedChangeFile, { showLoading: true }),
        store.refreshStageState(selectedChangeFile)
      );
    }
    if (reviewSessionId) requests.push(loadReviewFindings(reviewSessionId));
    await Promise.all(requests);
  }, [
    loadReviewFindings,
    refreshWorkspaceChanges,
    reviewSessionId,
    selectedChangeFile,
    workspaceChanges,
  ]);

  const showActionError = (error: unknown) =>
    useChangeReviewStore.getState().setActionStatus({
      tone: 'error',
      text: error instanceof Error ? error.message : t.actionUnavailable,
    });
  const runWorkspaceMutation = async (operation: () => Promise<unknown>) => {
    if (gitActionLock.current || commitPending) return;
    gitActionLock.current = true;
    setGitActionPending(true);
    try {
      await operation();
    } catch (error) {
      if (currentSession.current === taskSessionId) showActionError(error);
    } finally {
      if (currentSession.current === taskSessionId) {
        gitActionLock.current = false;
        setGitActionPending(false);
      }
    }
  };
  const toggleStage = async () => {
    await runWorkspaceMutation(async () => {
      await handleStageToggle();
      if (!workspaceChanges) await refreshLiveGitFiles();
    });
  };
  const applyWorkspaceHunk = async (patch: string, action: HunkAction) => {
    await runWorkspaceMutation(async () => {
      const apply = window.electronAPI?.gitPanel?.applyHunkPatch as ApplyHunkPatch | undefined;
      const result = await apply?.({ sessionId: taskSessionId, patch, action });
      if (currentSession.current !== taskSessionId) return;
      if (!result?.ok) throw new Error(result?.error || t.actionUnavailable);
      await refreshWorkspaceChanges();
    });
  };
  const unstageableCount = liveGitFiles.filter((file) => file.scopes.includes('staged')).length;
  const stageablePaths = (files: LiveGitChangedFile[]) =>
    files
      .filter((file) => file.scopes.some((scope) => scope !== 'staged'))
      .map((file) => file.filePath);
  const unstageablePaths = (files: LiveGitChangedFile[]) =>
    files.filter((file) => file.scopes.includes('staged')).map((file) => file.filePath);

  /** Opens the whole-project stage/unstage preview from the live Git list and repository totals. */
  const openWorkspaceStagePlan = (unstage: boolean) => {
    if (gitActionPending || commitPending) return;
    const paths = unstage ? unstageablePaths(liveGitFiles) : stageablePaths(liveGitFiles);
    const repositoryTotal = unstage ? gitSummary?.stagedFileCount : gitSummary?.fileCount;
    const unseenCount =
      repositoryTotal === undefined
        ? 0
        : Math.max(0, repositoryTotal - (unstage ? unstageableCount : liveGitFiles.length));
    if (liveGitRead.error || liveGitRead.stale) {
      setStagePlanNotice(
        language === 'zh'
          ? '工作区状态未读取成功，无法确认实际文件清单。请先刷新变更列表。'
          : 'The workspace status could not be read, so the actual file list is unknown. Refresh the change list first.'
      );
      return;
    }
    if (paths.length === 0) {
      setStagePlanNotice(
        language === 'zh'
          ? '工作区中没有可操作的文件。'
          : 'There are no files in the workspace to act on.'
      );
      return;
    }
    setStagePlanNotice(null);
    setStagePlan({
      sessionId: taskSessionId,
      unstage,
      paths,
      listFingerprint: liveGitListFingerprint(liveGitFiles),
      unseenCount,
      repositoryTotal: repositoryTotal ?? paths.length,
    });
  };

  const closeStagePlan = (notice: string | null = null) => {
    setStagePlan(null);
    setStagePlanNotice(notice);
  };

  const confirmWorkspaceStagePlan = async () => {
    const plan = stagePlan;
    if (!plan || plan.sessionId !== taskSessionId) {
      closeStagePlan(
        language === 'zh'
          ? '会话已切换，请重新确认。'
          : 'The session changed. Please confirm again.'
      );
      return;
    }
    const getStatus = window.electronAPI?.gitPanel?.getStatus;
    if (!getStatus) {
      closeStagePlan(t.actionUnavailable);
      return;
    }
    let rechecked: LiveGitChangedFile[];
    try {
      const status = await getStatus({ sessionId: plan.sessionId });
      if (!Array.isArray(status.changedFiles) || !Array.isArray(status.stagedFiles)) {
        throw new Error(('error' in status && String(status.error)) || t.actionUnavailable);
      }
      rechecked = mergeLiveGitStatus(status);
    } catch (error) {
      closeStagePlan(error instanceof Error ? error.message : t.actionUnavailable);
      return;
    }
    if (currentSession.current !== taskSessionId) {
      closeStagePlan(
        language === 'zh'
          ? '会话已切换，请重新确认。'
          : 'The session changed. Please confirm again.'
      );
      return;
    }
    if (liveGitListFingerprint(rechecked) !== plan.listFingerprint) {
      closeStagePlan(
        language === 'zh'
          ? '工作区文件清单已变化，这次未执行任何操作。请重新确认。'
          : 'The workspace file list changed. Nothing was applied; please confirm again.'
      );
      return;
    }
    const paths = plan.unstage ? unstageablePaths(rechecked) : stageablePaths(rechecked);
    if (paths.length === 0) {
      closeStagePlan(
        language === 'zh'
          ? '没有可操作的文件，未执行任何操作。'
          : 'No files to act on; nothing was applied.'
      );
      return;
    }
    setStagePlan(null);
    setStagePlanNotice(null);
    setLiveGitFiles(rechecked);
    await runWorkspaceMutation(() => performGitStage(paths, plan.unstage));
  };

  const handleWorkspaceHunk = (hunkIndex: number, action: 'accept' | 'revert') => {
    if (!workspaceChanges) {
      void performHunkAction(hunkIndex, action);
      return;
    }
    if (!selectedChangeFile || !activeGitPreview || gitActionPending) return;
    if (activeGitPreview.staged && action === 'revert') return;
    const patch = extractHunkPatch(activeGitPreview.content, selectedChangeFile, hunkIndex);
    if (!patch) {
      showActionError(new Error(t.actionUnavailable));
      return;
    }
    if (action === 'revert') setConfirmHunk({ patch, filePath: selectedChangeFile });
    else void applyWorkspaceHunk(patch, activeGitPreview.staged ? 'unstage' : 'stage');
  };

  return (
    <>
      <div
        data-changes-review-shell
        className="@container flex h-full min-h-0 min-w-0 flex-col gap-2 overflow-hidden"
      >
        <div
          data-changes-review-summary
          className="flex h-[38px] shrink-0 items-center justify-between gap-2 border-b border-[var(--oria-border-hairline)] px-2.5"
        >
          <div className="flex min-w-0 items-center gap-2 whitespace-nowrap text-xs">
            <FileDiff size={14} className="shrink-0 text-text-500" aria-hidden />
            <span
              className="shrink-0 text-text-200"
              title={[
                `${pendingChangedFiles.length} ${t.remaining}`,
                pendingChangedFiles.length === 0 ? t.autoSkip : null,
                acceptedFileCount > 0 ? `${t.accepted} ${acceptedFileCount}` : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            >
              {language === 'zh'
                ? `${changedFiles.length} 个变更`
                : `${changedFiles.length} changes`}
            </span>
            <DiffStatBadge
              className="shrink-0"
              additions={changedFiles.reduce((sum, item) => sum + (item.additions ?? 0), 0)}
              deletions={changedFiles.reduce((sum, item) => sum + (item.deletions ?? 0), 0)}
            />
            <div className="min-w-0 overflow-x-auto scrollbar-hide">
              <ChangesScopeControls
                language={language}
                labels={t}
                scope={scopeFilter}
                onChange={setScopeFilter}
              />
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              aria-label={t.refresh}
              title={t.refresh}
              onClick={() => void retryReads()}
              disabled={liveGitRead.loading || workspaceRead?.loading}
              className={summaryActionClass}
            >
              <RefreshCw size={13} />
            </button>
            <div className="relative" data-changes-review-menu>
              <button
                type="button"
                onClick={() => {
                  if (reviewSessionId) {
                    clearCodeReview();
                    return;
                  }
                  setReviewMenuOpen((open) => !open);
                }}
                disabled={isReviewing || (!selectedProject && !reviewSessionId)}
                className={summaryActionClass}
                title={
                  reviewSessionId
                    ? language === 'zh'
                      ? '关闭审查'
                      : 'Close review'
                    : selectedProject
                      ? t.codeReviewTitle
                      : language === 'zh'
                        ? '仅在项目工作区中可用'
                        : 'Requires an active project workspace'
                }
                aria-label={
                  reviewSessionId
                    ? language === 'zh'
                      ? '关闭审查'
                      : 'Close review'
                    : t.codeReviewTitle
                }
                aria-expanded={reviewSessionId ? undefined : reviewMenuOpen}
                aria-haspopup={reviewSessionId ? undefined : 'menu'}
              >
                {isReviewing ? (
                  <Clock size={13} className="animate-spin" />
                ) : reviewSessionId ? (
                  <X size={13} />
                ) : (
                  <>
                    <ShieldAlert size={13} />
                    <ChevronDown size={10} aria-hidden />
                  </>
                )}
              </button>
              {reviewMenuOpen && !reviewSessionId ? (
                <div
                  role="menu"
                  aria-label={t.codeReviewTitle}
                  className="absolute right-0 top-full z-20 mt-1 w-[260px] rounded-md border border-border-subtle bg-panel p-1 shadow-modal"
                >
                  <div className="px-2 py-1 text-[10px] uppercase tracking-wider text-text-500">
                    {language === 'zh' ? '选择审查范围' : 'Choose review scope'}
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    data-changes-review-scope="staged"
                    disabled={reviewScopeCounts.staged === 0}
                    onClick={() => {
                      setReviewMenuOpen(false);
                      void handleCodeReview(null, 'staged');
                    }}
                    className="flex w-full items-start gap-2 rounded px-2 py-1.5 text-left text-xs text-text-200 hover:bg-control-hover disabled:opacity-45"
                  >
                    <span className="flex-1">
                      <span className="block font-medium">{t.codeReviewStagedOnly}</span>
                      <span className="mt-0.5 block text-[10px] leading-4 text-text-500">
                        {reviewScopeCounts.staged === 0
                          ? t.codeReviewNoStaged
                          : t.codeReviewChooseStaged(reviewScopeCounts.staged)}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    data-changes-review-scope="current-changes"
                    disabled={reviewScopeCounts.project === 0}
                    onClick={() => {
                      setReviewMenuOpen(false);
                      void handleCodeReview(null, 'current-changes');
                    }}
                    className="flex w-full items-start gap-2 rounded px-2 py-1.5 text-left text-xs text-text-200 hover:bg-control-hover disabled:opacity-45"
                  >
                    <span className="flex-1">
                      <span className="block font-medium">{t.codeReviewWholeProject}</span>
                      <span className="mt-0.5 block text-[10px] leading-4 text-text-500">
                        {reviewScopeCounts.project === 0
                          ? t.codeReviewNoChanges
                          : t.codeReviewChooseProject(reviewScopeCounts.project)}
                      </span>
                    </span>
                  </button>
                  {!workspaceChanges && scopeFilter === 'latest-turn' && latestTurnAttribution ? (
                    <p className="mt-1 border-t border-border-subtle px-2 pb-1 pt-1.5 text-[10px] leading-4 text-text-500">
                      {t.codeReviewUnknownRound}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() =>
                void (workspaceChanges
                  ? openWorkspaceStagePlan(false)
                  : handleBatchAction(
                      'acceptAll',
                      pendingChangedFiles.map((f) => f.filePath)
                    ))
              }
              disabled={
                gitActionPending ||
                commitPending ||
                (workspaceChanges &&
                  (liveGitRead.loading || !!liveGitRead.error || liveGitRead.stale)) ||
                (workspaceChanges
                  ? !liveGitFiles.some((file) => file.scopes.some((scope) => scope !== 'staged'))
                  : pendingChangedFiles.length === 0)
              }
              className={summaryActionClass}
              aria-label={
                workspaceChanges ? (language === 'zh' ? '全部暂存' : 'Stage All') : t.acceptAll
              }
              title={
                workspaceChanges ? (language === 'zh' ? '全部暂存' : 'Stage All') : t.acceptAll
              }
            >
              <CheckCircle2 size={13} />
            </button>
            <button
              type="button"
              onClick={() =>
                void (workspaceChanges
                  ? openWorkspaceStagePlan(true)
                  : handleBatchAction(
                      'revertAll',
                      pendingChangedFiles.map((f) => f.filePath)
                    ))
              }
              disabled={
                gitActionPending ||
                commitPending ||
                (workspaceChanges &&
                  (liveGitRead.loading || !!liveGitRead.error || liveGitRead.stale)) ||
                (workspaceChanges
                  ? !liveGitFiles.some((file) => file.scopes.includes('staged'))
                  : pendingChangedFiles.length === 0)
              }
              className={summaryActionClass}
              aria-label={
                workspaceChanges
                  ? language === 'zh'
                    ? '全部取消暂存'
                    : 'Unstage All'
                  : t.revertAll
              }
              title={
                workspaceChanges
                  ? language === 'zh'
                    ? '全部取消暂存'
                    : 'Unstage All'
                  : t.revertAll
              }
            >
              {workspaceChanges ? <Minus size={13} /> : <RotateCcw size={13} />}
            </button>
          </div>
        </div>

        {/* Action status banner */}
        {readDisplayState ? (
          <ChangesReadStatusBanner
            state={readDisplayState}
            error={failedRead?.error}
            language={language}
            onRetry={() => void retryReads()}
          />
        ) : null}
        {stagePlanNotice ? (
          <div
            data-changes-stage-plan-notice
            role="status"
            className="flex items-center justify-between gap-3 rounded-md border border-warning/25 bg-warning/10 px-2 py-1.5 text-[11px] leading-4 text-warning"
          >
            <span className="min-w-0 flex-1 break-words">{stagePlanNotice}</span>
            <button
              type="button"
              aria-label={language === 'zh' ? '关闭提示' : 'Dismiss notice'}
              className="shrink-0 rounded p-0.5 hover:bg-control-hover"
              onClick={() => setStagePlanNotice(null)}
            >
              <X size={12} />
            </button>
          </div>
        ) : null}
        {sentReview?.id === reviewSessionId && sentReview && (
          <p
            role="status"
            className="break-words px-2 py-1 text-xs text-text-300"
            data-review-sent-scope
          >
            {sentReview.staged
              ? language === 'zh'
                ? '已发送暂存版本，未包含之后的修改。'
                : 'Sent the staged version only. Later edits were excluded.'
              : language === 'zh'
                ? '已按确认的项目范围发送。'
                : 'Sent the confirmed project changes.'}{' '}
            {sentReview.files.length === 1
              ? sentReview.files[0]
              : language === 'zh'
                ? sentReview.files.length + ' 个文件'
                : sentReview.files.length + ' files'}
          </p>
        )}
        {actionStatus && (
          <div
            data-changes-action-status
            className={`flex items-start gap-2 rounded-md border px-2 py-1.5 text-[11px] leading-4 ${
              actionStatus.tone === 'error'
                ? 'border-danger/25 bg-danger/10 text-danger'
                : actionStatus.tone === 'success'
                  ? 'border-success/25 bg-success/10 text-success'
                  : 'border-border-subtle bg-control text-text-400'
            }`}
          >
            <span className="min-w-0 flex-1 break-words">
              {actionStatus.text || t.actionUnavailable}
            </span>
            {actionStatus.tone === 'error' && (
              <button
                type="button"
                aria-label={language === 'zh' ? '关闭提示' : 'Dismiss notice'}
                className="shrink-0 rounded p-0.5 hover:bg-control-hover"
                onClick={() => useChangeReviewStore.getState().setActionStatus(null)}
              >
                <X size={12} />
              </button>
            )}
          </div>
        )}

        {/* Main body: file navigator + diff reader */}
        <div
          data-changes-review-body
          className="grid min-h-0 min-w-0 flex-1 grid-cols-1 grid-rows-[auto_minmax(0,1fr)] gap-2 @[640px]:grid-cols-[220px_minmax(0,1fr)] @[640px]:grid-rows-[minmax(0,1fr)]"
        >
          {changedFiles.length === 0 ? (
            <div className="col-span-full row-span-full flex min-h-0 flex-col items-center justify-center overflow-auto px-5 text-center">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-control text-text-500">
                <FileDiff size={18} />
              </span>
              <div className="mt-3 text-sm font-medium text-text-300">{t.emptyTitle}</div>
              <div className="mt-1 max-w-[260px] text-xs leading-5 text-text-500">
                {displayText(latestDiffEvent?.detail, t.changesDesc)}
              </div>
            </div>
          ) : (
            <>
              <select
                aria-label={language === 'zh' ? '变更文件' : 'Changed file'}
                className="h-8 w-full min-w-0 truncate rounded-md border border-border-subtle bg-control px-2 font-mono text-xs text-text-200 @[640px]:hidden"
                value={
                  changedFiles.some((file) => file.filePath === selectedChangeFile)
                    ? selectedChangeFile
                    : ''
                }
                onChange={(event) => onSelectChangeFile(event.target.value)}
              >
                <option value="" disabled>
                  {t.noDiffSelected}
                </option>
                {changedFiles.map((file) => (
                  <option key={file.filePath} value={file.filePath}>
                    {file.filePath}
                  </option>
                ))}
              </select>
              <div className="hidden min-h-0 min-w-0 overflow-auto @[640px]:block">
                <ChangesFileNavigator
                  workspaceChanges={workspaceChanges}
                  busy={gitActionPending || commitPending}
                  stagedFilePaths={
                    new Set(
                      liveGitFiles
                        .filter((file) => file.scopes.includes('staged'))
                        .map((file) => file.filePath)
                    )
                  }
                  unstagedFilePaths={
                    new Set(
                      liveGitFiles
                        .filter((file) => file.scopes.some((scope) => scope !== 'staged'))
                        .map((file) => file.filePath)
                    )
                  }
                  onStageFile={(filePath) =>
                    void runWorkspaceMutation(() => performGitStage([filePath]))
                  }
                  onUnstageFile={(filePath) =>
                    void runWorkspaceMutation(() => performGitStage([filePath], true))
                  }
                  changedFiles={changedFiles}
                  selectedChangeFile={selectedChangeFile}
                  viewMode={viewMode}
                  expandedDirs={expandedDirs}
                  fileTree={fileTree}
                  changeCounts={changeCounts}
                  changeKindLabels={changeKindLabels}
                  reviewPosition={reviewPosition}
                  language={language}
                  t={t}
                  onSetViewMode={setViewMode}
                  onToggleDir={handleToggleDir}
                  onSelectChangeFile={onSelectChangeFile}
                  onAccept={(fp) => void handleChangeAction(fp, 'acceptFile')}
                  onRevert={(fp) => void handleChangeAction(fp, 'revertFile')}
                />
              </div>

              <div className="flex min-h-0 min-w-0 flex-col gap-1">
                {activeGitPreview?.staged && (
                  <StagedHunkActions
                    key={`${taskSessionId}:${selectedChangeFile}:${gitRevision}`}
                    patch={activeGitPreview.content}
                    filePath={activeGitPreview.filePath}
                    language={language}
                    busy={gitActionPending || commitPending}
                    onUnstage={(index) => handleWorkspaceHunk(index, 'accept')}
                    onReveal={(index) =>
                      setHunkScrollTarget({
                        hunkIndex: index,
                        nonce: Date.now(),
                      })
                    }
                  />
                )}
                {/* Staged patches use the hunk picker instead of the reader’s worktree actions. */}
                <div className="contents [&>[data-changes-diff-reader]]:flex-1">
                  <DiffReaderPanel
                    workspaceChanges={workspaceChanges}
                    busy={gitActionPending || commitPending}
                    canMutateHunks={Boolean(activeGitPreview && !activeGitPreview.staged)}
                    selectedChangeFile={selectedChangeFile}
                    selectedChange={selectedChange}
                    selectedChangeIsPending={selectedChangeIsPending}
                    diffPreview={diffPreview}
                    isDiffLoading={isDiffLoading}
                    hunkStatuses={hunkStatuses}
                    stageState={stageState}
                    changeKindLabels={changeKindLabels}
                    changeStatusLabels={changeStatusLabels}
                    reviewPosition={reviewPosition}
                    changedFilesLength={changedFiles.length}
                    selectedChangeIndex={selectedChangeIndex}
                    language={language}
                    scrollTarget={
                      activeGitPreview?.staged ? (hunkScrollTarget ?? scrollTarget) : scrollTarget
                    }
                    diffAnnotations={diffAnnotations}
                    t={t}
                    onPerformHunkAction={handleWorkspaceHunk}
                    onHandleChangeAction={(fp, action) => void handleChangeAction(fp, action)}
                    onHandleCopyPath={(fp) => void handleCopyPath(fp)}
                    onHandleStageToggle={() => void toggleStage()}
                    onSendToAI={(anchor, text) => {
                      dispatchComposerDiagnostic({
                        sessionId: taskSessionId,
                        summary: `${language === 'zh' ? '请修复以下审查意见' : 'Please fix this review comment'}\n${selectedChangeFile || anchor.filePath}:${anchor.line ?? ''}\n${text}\n\n${anchor.context}`,
                      });
                    }}
                    onAddComment={handleAddComment}
                    onResolveAnnotation={handleResolveAnnotation}
                    onSelectRelativeChange={handleSelectRelativeChange}
                  />
                </div>
              </div>
            </>
          )}
        </div>
        {reviewFindings.length > 0 && (
          <div className="max-h-[25%] shrink-0 overflow-auto">
            <CodeReviewPanel
              reviewFindings={reviewFindings}
              t={t}
              onUpdateFindingStatus={(id, status) => void handleUpdateFindingStatus(id, status)}
              onClose={() => {
                setReviewFindings([]);
                setReviewSessionId(null);
                setReviewRead(EMPTY_READ_STATE);
              }}
            />
          </div>
        )}
        {pendingComments.length > 0 && (
          <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-t border-border-subtle surface-panel px-2 py-1.5 text-xs">
            <span role="status" className="mr-auto text-text-400">
              {language === 'zh'
                ? `待提交 ${pendingComments.length} 条审阅意见`
                : `${pendingComments.length} pending review ${pendingComments.length === 1 ? 'comment' : 'comments'}`}
            </span>
            <button
              type="button"
              onClick={submitReview}
              className="rounded-md bg-accent/15 px-2 py-1 text-accent hover:bg-accent/25"
            >
              {language === 'zh' ? '一键发送给 AI' : 'Submit review to AI'}
            </button>
            <button
              type="button"
              onClick={() => setPendingReview(null)}
              className="rounded-md px-2 py-1 text-text-400 hover:bg-control-hover hover:text-text-100"
            >
              {language === 'zh' ? '清空' : 'Clear'}
            </button>
          </div>
        )}
        {workspaceChanges ? (
          <ChangesShipBar
            sessionId={taskSessionId}
            language={language}
            revision={gitRevision}
            pending={commitPending || gitActionPending}
            onPendingChange={setCommitPending}
            onRefresh={retryReads}
          />
        ) : null}
      </div>

      {reviewPreview ? (
        <Modal
          isOpen
          onClose={() => {
            cancelCodeReview();
            setReviewMenuOpen(false);
          }}
          title={t.codeReviewPreviewTitle}
          size="md"
          showClose={false}
          closeLabel={t.codeReviewCancel}
          className="w-[520px]"
        >
          <div
            role="alertdialog"
            aria-modal="true"
            aria-label={t.codeReviewPreviewTitle}
            className="space-y-3 text-xs leading-5"
          >
            <div className="rounded-md border border-border-subtle bg-control px-2.5 py-2">
              <div className="flex items-start justify-between gap-2">
                <span className="text-text-400">{language === 'zh' ? '范围' : 'Scope'}</span>
                <span className="text-right font-medium text-text-200">
                  {reviewPreview.scope === 'staged'
                    ? t.codeReviewConfirmStaged(reviewScopeCounts.staged)
                    : t.codeReviewConfirmProject(reviewScopeCounts.project)}
                </span>
              </div>
              <div className="mt-1.5 flex items-start justify-between gap-2">
                <span className="text-text-400">{t.codeReviewRecipient}</span>
                <span
                  className="min-w-0 flex-1 text-right font-mono text-[11px] text-text-200"
                  data-review-recipient
                >
                  {reviewPreview.preview.recipient}
                </span>
              </div>
              {reviewScopeCounts.stagedFromSummary || reviewScopeCounts.projectFromSummary ? (
                <p className="mt-1.5 text-[10px] leading-4 text-text-500">
                  {language === 'zh'
                    ? `数量按仓库总量标注（已暂存 ${reviewScopeCounts.staged}，全项目 ${reviewScopeCounts.project}），下方为可见清单。`
                    : `Counts are repository totals (staged ${reviewScopeCounts.staged}, project ${reviewScopeCounts.project}); the list below is the visible set.`}
                </p>
              ) : null}
            </div>

            <div className="rounded-md border border-border-subtle">
              <div className="flex items-center justify-between border-b border-border-subtle px-2.5 py-1.5">
                <span className="font-medium text-text-300">
                  {t.codeReviewFiles} ({reviewPreview.preview.files.length})
                </span>
                {reviewPreview.preview.partial ? (
                  <span
                    data-review-partial
                    className="rounded-full bg-warning/10 px-1.5 py-0.5 text-[10px] text-warning"
                  >
                    {language === 'zh' ? '不完整' : 'Partial'}
                  </span>
                ) : (
                  <span className="text-[10px] text-text-500">{t.codeReviewFullSet}</span>
                )}
              </div>
              <ul className="max-h-40 overflow-y-auto px-2.5 py-1.5">
                {reviewPreview.preview.files.map((filePath) => (
                  <li
                    key={filePath}
                    className="truncate font-mono text-[11px] leading-5 text-text-300"
                  >
                    {filePath}
                  </li>
                ))}
                {reviewPreview.preview.files.length === 0 ? (
                  <li className="text-[11px] text-text-500">
                    {language === 'zh' ? '（无文件）' : '(no files)'}
                  </li>
                ) : null}
              </ul>
            </div>

            {reviewPreview.preview.omitted.length > 0 ? (
              <div className="rounded-md border border-warning/25 bg-warning/5 px-2.5 py-2">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-warning">
                    {t.codeReviewOmitted} ({reviewPreview.preview.omitted.length})
                  </span>
                </div>
                <ul className="mt-1 max-h-24 overflow-y-auto">
                  {reviewPreview.preview.omitted.map((filePath) => (
                    <li
                      key={filePath}
                      className="truncate font-mono text-[11px] leading-5 text-text-400"
                    >
                      {filePath}
                    </li>
                  ))}
                </ul>
                <p className="mt-1 text-[10px] leading-4 text-warning">{t.codeReviewPartial}</p>
              </div>
            ) : null}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  cancelCodeReview();
                  setReviewMenuOpen(false);
                }}
                className="h-8 rounded-md bg-control px-3 text-sm text-text-400 transition-colors hover:bg-control-hover hover:text-text-200"
              >
                {t.codeReviewCancel}
              </button>
              <button
                type="button"
                data-review-confirm
                disabled={isReviewing}
                onClick={() => {
                  setReviewMenuOpen(false);
                  void confirmCodeReview();
                }}
                className="h-8 rounded-md bg-accent px-3 text-sm text-accent-fg transition-colors hover:bg-accent-hover disabled:cursor-default disabled:opacity-60"
              >
                {reviewPreview.scope === 'staged'
                  ? t.codeReviewConfirmStaged(reviewScopeCounts.staged)
                  : t.codeReviewConfirmProject(reviewScopeCounts.project)}
              </button>
            </div>
          </div>
        </Modal>
      ) : null}
      {stagePlan ? (
        <Modal
          isOpen
          onClose={() => closeStagePlan()}
          title={
            stagePlan.unstage
              ? language === 'zh'
                ? '全部取消暂存'
                : 'Unstage All'
              : language === 'zh'
                ? '全部暂存'
                : 'Stage All'
          }
          size="md"
          showClose={false}
          closeLabel={language === 'zh' ? '取消' : 'Cancel'}
          className="w-[520px]"
        >
          <div
            role="alertdialog"
            aria-modal="true"
            aria-label={stagePlan.unstage ? 'Unstage All' : 'Stage All'}
            data-changes-stage-plan
            className="space-y-3 text-xs leading-5"
          >
            <div className="rounded-md border border-border-subtle bg-control px-2.5 py-2">
              <div className="flex items-start justify-between gap-2">
                <span className="text-text-400">{language === 'zh' ? '范围' : 'Scope'}</span>
                <span className="text-right font-medium text-text-200">
                  {language === 'zh'
                    ? `整个项目工作区，${stagePlan.paths.length} 个文件${stagePlan.unstage ? '取消暂存' : '暂存'}`
                    : `Entire project workspace, ${stagePlan.paths.length} file${stagePlan.paths.length === 1 ? '' : 's'} to ${stagePlan.unstage ? 'unstage' : 'stage'}`}
                </span>
              </div>
              {stagePlan.unseenCount > 0 ? (
                <p className="mt-1.5 text-[10px] leading-4 text-warning">
                  {language === 'zh'
                    ? `仓库统计共 ${stagePlan.repositoryTotal} 项，当前清单只列出了部分文件（另有 ${stagePlan.unseenCount} 个未显示）。请先刷新变更列表再操作。`
                    : `The repository reports ${stagePlan.repositoryTotal} files (${stagePlan.unseenCount} more not in the visible list). Refresh the change list before acting.`}
                </p>
              ) : null}
            </div>
            <div className="rounded-md border border-border-subtle">
              <div className="flex items-center justify-between border-b border-border-subtle px-2.5 py-1.5">
                <span className="font-medium text-text-300">
                  {language === 'zh'
                    ? `文件 (${stagePlan.paths.length})`
                    : `Files (${stagePlan.paths.length})`}
                </span>
              </div>
              <ul className="max-h-40 overflow-y-auto px-2.5 py-1.5" data-changes-stage-plan-list>
                {stagePlan.paths.map((filePath) => (
                  <li
                    key={filePath}
                    className="truncate font-mono text-[11px] leading-5 text-text-300"
                  >
                    {filePath}
                  </li>
                ))}
              </ul>
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => closeStagePlan()}
                className="h-8 rounded-md bg-control px-3 text-sm text-text-400 transition-colors hover:bg-control-hover hover:text-text-200"
              >
                {language === 'zh' ? '取消' : 'Cancel'}
              </button>
              <button
                type="button"
                data-changes-stage-plan-confirm
                disabled={gitActionPending || commitPending}
                onClick={() => void confirmWorkspaceStagePlan()}
                className="h-8 rounded-md bg-accent px-3 text-sm text-accent-fg transition-colors hover:bg-accent-hover disabled:cursor-default disabled:opacity-60"
              >
                {stagePlan.unstage
                  ? language === 'zh'
                    ? `取消暂存这 ${stagePlan.paths.length} 个文件`
                    : `Unstage these ${stagePlan.paths.length} file${stagePlan.paths.length === 1 ? '' : 's'}`
                  : language === 'zh'
                    ? `暂存这 ${stagePlan.paths.length} 个文件`
                    : `Stage these ${stagePlan.paths.length} file${stagePlan.paths.length === 1 ? '' : 's'}`}
              </button>
            </div>
          </div>
        </Modal>
      ) : null}
      {confirmHunk ? (
        <ConfirmDialog
          message={`${language === 'zh' ? '放弃此变更块？此操作无法撤销。' : 'Discard this hunk? This cannot be undone.'}\n${confirmHunk.filePath}`}
          confirmLabel={t.discardFile}
          cancelLabel={language === 'zh' ? '取消' : 'Cancel'}
          onConfirm={() => {
            const patch = confirmHunk.patch;
            setConfirmHunk(null);
            void applyWorkspaceHunk(patch, 'revert');
          }}
          onCancel={() => setConfirmHunk(null)}
        />
      ) : null}
      {confirmRevert && (
        <ConfirmDialog
          message={
            confirmRevert.kind === 'file'
              ? `${workspaceChanges ? t.discardConfirm : t.revertConfirm}\n${confirmRevert.filePath}`
              : t.revertAllConfirm
          }
          confirmLabel={workspaceChanges ? t.discardFile : t.revertFile}
          cancelLabel={language === 'zh' ? '取消' : 'Cancel'}
          onConfirm={() => {
            if (confirmRevert.kind === 'file') {
              void runWorkspaceMutation(() =>
                performFileAction(confirmRevert.filePath, 'revertFile')
              );
            } else {
              void performBatchAction('revertAll', confirmRevert.filePaths);
            }
            setConfirmRevert(null);
          }}
          onCancel={() => setConfirmRevert(null)}
        />
      )}
    </>
  );
}
