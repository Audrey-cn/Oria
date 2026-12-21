/** These invalid states require the instance repair screen before the gateway can start. */
export function isOriaCoreCompatibilityFailure(code?: string): boolean {
  return [
    'DOWNGRADE_BLOCKED',
    'UNSUPPORTED_SCHEMA',
    'RECOVERY_REQUIRED',
    'INSUFFICIENT_SPACE',
  ].includes(code ?? '');
}

export type OriaCoreInitializationErrorCode =
  | 'RESTART_REQUIRED'
  | 'CLOSING'
  | 'BUSY'
  | 'INSTANCE_REQUIRED'
  | 'BACKUP_REQUIRED'
  | 'RESTORE_FAILED'
  | 'COMPATIBILITY'
  | 'SWITCH_FAILED'
  | 'IMPORT_FAILED';

/** Metadata only: credentials and source file contents never cross this bridge. */
export interface OriaCoreInitializationStatus {
  initialized: boolean;
  onboardingPending?: boolean;
  busy: boolean;
  sourceAvailable: boolean;
  error?: string;
  backups?: Array<{
    id: string;
    createdAt: number;
    schema: number;
    pinned: boolean;
    /** lstat-only on-disk size of the snapshot in bytes. */
    bytes?: number;
  }>;
  recoveredName?: string;
  instances?: Array<{ id: string; original: boolean; active: boolean }>;
  restartRequired?: boolean;
}
export interface OriaCoreInitializationInput {
  mode: 'fresh' | 'import' | 'restore' | 'switch';
  instanceId?: string;
  backupId?: string;
  config?: boolean;
  memories?: boolean;
  cron?: boolean;
  deferred?: boolean;
  credentials?: boolean;
  extensions?: boolean;
  history?: boolean;
  reimport?: boolean;
}
export type OriaCoreImportSkippedReason =
  'SYMLINK_OUTSIDE_ROOT' | 'SYMLINK_BROKEN' | 'SYMLINK_LOOP' | 'SPECIAL_FILE';
/**
 * One source entry the import deliberately did not copy (never a failure).
 * `path` is the POSIX relative path inside the import root — never absolute,
 * never the link target.
 */
export interface OriaCoreImportSkippedEntry {
  path: string;
  reason: OriaCoreImportSkippedReason;
}
/** Advisory entry for a very large file that copied fine but deserves a warning. */
export interface OriaCoreImportLargeFile {
  /** Import-root-relative entry (like the skipped lists); never an absolute path. */
  entry: string;
  bytes: number;
}
export interface OriaCoreImportSummary {
  copiedFiles: number;
  archivedFiles: number;
  keptConflicts?: number;
  omittedCategories: string[];
  /** Skipped (uncopied) source entries, capped; see `skippedTotal` for the true count. */
  skipped?: OriaCoreImportSkippedEntry[];
  skippedTotal?: number;
  /** Files at or above 2 GiB copied successfully; advisory only. */
  largeFiles?: OriaCoreImportLargeFile[];
  /** True count of at-or-above-2-GiB files; set when `largeFiles` is truncated. */
  largeFilesTotal?: number;
  history?: {
    importedSessions: number;
    skippedSessions: number;
    conflictSessions: number;
    completeness: string;
  };
}
/**
 * Copy progress for long imports. Counts only: never paths, names or contents.
 * Monotonically increasing within one run; totals come from the pre-copy estimate.
 */
export interface OriaCoreImportProgress {
  processedFiles: number;
  totalFiles: number;
  processedBytes: number;
  totalBytes: number;
}
export type OriaCoreImportDiagnosticStage =
  | 'stop'
  | 'validate'
  | 'lock'
  | 'recover'
  | 'space'
  | 'copy'
  | 'history'
  | 'commit'
  | 'rollback'
  | 'upgrade'
  | 'unknown';
/**
 * Sanitized technical failure summary for diagnostics only. Additive to the
 * stable `code`/`error` pair: every field is an allowlisted code token — never
 * an absolute path, file name outside the known-name allowlist, error message,
 * stack, SQL, config value, environment value or credential.
 */
export interface OriaCoreImportDiagnostic {
  stage: OriaCoreImportDiagnosticStage;
  /** Public failure code token (e.g. UNSAFE_PATH, SOURCE_BUSY, IMPORT_FAILED). */
  reason: string;
  /** Node errno token only when it matches /^E[A-Z0-9]{1,15}$/. */
  errno?: string;
  /** Allowlisted syscall name only (open, lstat, stat, readdir, rename, ...). */
  syscall?: string;
  /**
   * First component of the failing path relative to the source or instance
   * home, when it is a known Oria Core name (config.yaml, state.db, memories,
   * SOUL.md, MEMORY.md, USER.md, cron, .env, auth.json, skills, plugins,
   * hooks, scripts, sessions, logs, ...); otherwise 'other'. Path-validation
   * failures use a role label instead: 'source-home' | 'source-ancestor' |
   * 'instance-home' | 'user-data'.
   */
  entry?: string;
  /** History helper child outcome; only exit code and signal name. */
  helperExit?: { code: number | null; signal: string | null };
  /** Counts observed before the failure; never file names or contents. */
  report?: { copiedFiles: number; archivedFiles: number; keptConflicts: number };
  /** Capacity refusal numbers (INSUFFICIENT_SPACE); counts only, never paths. */
  space?: { neededBytes: number; availableBytes: number; headroomBytes: number };
}
export interface OriaCoreInitializationApi {
  /** Launch gates need the decision, not the backup or instance inventory. */
  status(purpose?: 'launch'): Promise<OriaCoreInitializationStatus>;
  initialize(input: OriaCoreInitializationInput): Promise<{
    ok: boolean;
    error?: string;
    code?: OriaCoreInitializationErrorCode;
    report?: OriaCoreImportSummary;
    restartRequired?: boolean;
    diagnostic?: OriaCoreImportDiagnostic;
  }>;
  /**
   * Cancel the import currently copying, if any. Idempotent: with no import in
   * progress it reports `cancelled: false` and changes nothing.
   */
  cancel(): Promise<{ ok: true; cancelled: boolean }>;
  setBackupPinned(input: OriaCoreBackupPinInput): Promise<OriaCoreBackupPinResult>;
  /**
   * Start the Oria Core gateway through the normal supervisor start flow while
   * the runtime is initialized but durably stopped (for example after a
   * failed restore). Rejects with `BUSY` while maintenance is in flight,
   * `CLOSING`/`RESTART_REQUIRED` when either gate is set, `COMPATIBILITY`
   * while an upgrade/compat failure is in effect, and `INSTANCE_REQUIRED`
   * when the runtime is not initialized. The public `error` string never
   * carries raw spawn output, paths, or file names.
   */
  startGateway(): Promise<{
    ok: boolean;
    error?: string;
    code?: OriaCoreInitializationErrorCode;
  }>;
}
/** Renderer-side surface: the invoke API plus progress events. */
export interface OriaCoreInitializationPreloadApi extends OriaCoreInitializationApi {
  /** Subscribe to copy progress; returns an unsubscribe function. */
  onProgress(listener: (progress: OriaCoreImportProgress) => void): () => void;
}
export interface OriaCoreBackupPinInput {
  backupId: string;
  pinned: boolean;
}
export type OriaCoreBackupPinErrorCode = 'BUSY' | 'LOCK_FAILED' | 'NOT_FOUND' | 'INVALID';
export type OriaCoreBackupPinResult =
  { ok: true } | { ok: false; code: OriaCoreBackupPinErrorCode };
