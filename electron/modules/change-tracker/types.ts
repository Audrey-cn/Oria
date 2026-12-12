export type ChangeKind = 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked';

export interface ChangeSnapshot {
  rootPath: string;
  backend: 'git' | 'filesystem';
  capturedAt: string;
  files: Map<string, string>;
}

export interface ChangeSummary {
  rootPath: string;
  backend: 'git' | 'filesystem';
  changedFiles: Array<{
    path: string;
    kind: ChangeKind;
    additions?: number;
    deletions?: number;
  }>;
  summaryText: string;
}

export interface FileChange {
  path: string;
  kind: ChangeKind;
  additions?: number;
  deletions?: number;
}

export interface FileDiffPreview {
  filePath: string;
  content: string;
  // 'computed' = a real unified diff synthesized from the filesystem baseline
  // snapshot (non-git backend); rendered like 'git'.
  source: 'git' | 'computed' | 'preview' | 'unavailable';
}

export interface FileChangeActionResult {
  ok: boolean;
  action: 'open' | 'accept' | 'revert' | 'stage' | 'unstage';
  filePath: string;
  message?: string;
  error?: string;
}

/** Per-file git staging snapshot (git backend only). */
export interface FileStageState {
  filePath: string;
  /** Some or all of the change is in the index. */
  staged: boolean;
  /** Some or all of the change is still unstaged in the worktree. */
  unstaged: boolean;
  untracked: boolean;
}

/**
 * A review comment anchored to a file (and optionally a hunk/line). User
 * comments and AI code-review findings share this shape so the Changes tab
 * can render a single review timeline.
 */
export interface ChangeComment {
  id: string;
  filePath: string;
  hunkIndex?: number;
  line?: number;
  text: string;
  author: 'user' | 'ai';
  createdAt: string;
  resolved?: boolean;
}

export type ChangeStatus = 'accepted' | 'reverted' | 'pending';

export interface FileChangeState {
  status: ChangeStatus;
  timestamp: string;
  diff?: string;
}

export interface ChangesState {
  version: string;
  rootPath: string;
  changes: Record<string, FileChangeState>;
  hunks?: Record<string, Record<number, ChangeStatus>>;
  comments?: Record<string, ChangeComment[]>;
  updatedAt: string;
}

export interface DiffHunk {
  filePath: string;
  hunkIndex: number;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  header: string;
  status: ChangeStatus;
}

export interface HunkActionResult {
  ok: boolean;
  action: 'accept-hunk' | 'revert-hunk';
  filePath: string;
  hunkIndex: number;
  patchContent: string;
  message?: string;
  error?: string;
}

export interface BatchActionResult {
  ok: boolean;
  action: 'accept-all' | 'revert-all';
  message?: string;
  processed?: number;
  failed?: number;
  errors?: string[];
  error?: string;
}
