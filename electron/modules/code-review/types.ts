export type ReviewSeverity = 'critical' | 'warning' | 'suggestion';
/** How confident the reviewer is the finding is real (vs a false positive). */
export type ReviewConfidence = 'high' | 'medium' | 'low';
export type ReviewChecker =
  'security' | 'performance' | 'style' | 'architecture' | 'maintainability';
export type FindingStatus = 'open' | 'fixing' | 'fixed' | 'ignored';
export type ReviewSessionStatus = 'running' | 'completed';

export interface ReviewSession {
  id: string;
  title?: string;
  scopeDescription?: string;
  modelId?: string;
  status: ReviewSessionStatus;
  totalFindings: number;
  fixedFindings: number;
  createdAt: string;
  completedAt?: string;
}

export interface ReviewFinding {
  id: string;
  sessionId: string;
  filePath: string;
  lineStart?: number;
  lineEnd?: number;
  severity: ReviewSeverity;
  checker: ReviewChecker;
  title: string;
  description: string;
  suggestion?: string;
  confidence?: ReviewConfidence;
  status: FindingStatus;
  fixedAt?: string;
}

export type ReviewScope =
  'current-changes' | 'staged' | 'last-7-days' | 'last-30-days' | 'all' | 'branch' | 'commit';

/**
 * What the user will actually send, always including `recipient` (the actual
 * provider/model that will run). `partial` is true when any collected content
 * was truncated or omitted for the model.
 */
export interface ReviewPreview {
  /** Fingerprint of the exact content that will be sent; required on the second call. */
  snapshotId: string;
  /** Changed files included in the review. */
  files: string[];
  /** Files/lines left out of the model payload (truncated or over budget). */
  omitted: string[];
  recipient: string;
  partial: boolean;
}

/** Discriminated review outcome; `problems` is never conflated with "no issues". */
export type ReviewOutcome = 'findings' | 'no-issues' | 'unparsed' | 'partial';

export interface StartReviewRequest {
  rootPath: string;
  scope: ReviewScope;
  /** For scope 'branch' (base branch to diff against) or 'commit' (commit sha). */
  baseRef?: string;
  modelId?: string;
  sessionTitle?: string;
  /** Collected material does not leave the main process. */
  previewOnly?: boolean;
  /** Echo of a preview's snapshotId; the send is rejected if content changed. */
  snapshotId?: string;
  /** Workspace session whose project owns `rootPath`; checked in the main process. */
  workspaceSessionId?: string;
}

export interface StartReviewResult {
  ok: boolean;
  session?: ReviewSession;
  error?: string;
  preview?: ReviewPreview;
  outcome?: ReviewOutcome;
  /** Actual model identifier that produced (or would produce) the findings. */
  model?: string;
  problems?: Array<Omit<ReviewFinding, 'sessionId'>>;
}
