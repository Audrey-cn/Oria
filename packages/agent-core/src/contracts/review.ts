/**
 * review — owned contract for code-review findings.
 *
 * Original New CC implementation. A review is a bounded sub-task: given a diff
 * (or file content), a reviewer model returns structured findings rather than
 * prose, so the agent (and the UI) can rank, filter, and act on them. The shape
 * is owned by the core — the Electron review service and any agent-facing tool
 * normalize into these types so there is one canonical findings format across
 * the product.
 */

/** How serious a finding is. */
export type ReviewSeverity = 'critical' | 'warning' | 'suggestion';

/** How confident the reviewer is the finding is real (vs a false positive). */
export type ReviewConfidence = 'high' | 'medium' | 'low';

/** Which review lens surfaced the finding. */
export type ReviewDimension =
  | 'security'
  | 'performance'
  | 'style'
  | 'architecture'
  | 'maintainability'
  | 'correctness';

export interface ReviewFinding {
  dimension: ReviewDimension;
  severity: ReviewSeverity;
  confidence: ReviewConfidence;
  title: string;
  detail: string;
  /** Repository-relative path, when the reviewer attributed a location. */
  filePath?: string;
  lineStart?: number;
  lineEnd?: number;
  /** Concrete fix suggestion, when offered. */
  suggestion?: string;
}

export interface ReviewRequest {
  /** Unified diff or file content to review. */
  diff: string;
  /** Optional extra instructions appended to the reviewer prompt. */
  instructions?: string;
}

export interface ReviewResult {
  findings: ReviewFinding[];
  /** One-line human summary (counts by severity). */
  summary: string;
}
