/**
 * review-normalizer — turn a reviewer model's raw output into normalized,
 * ranked findings.
 *
 * Original New CC implementation. Reviewer models emit findings in loosely
 * structured ways: a JSON array, one JSON object per line, or those wrapped in a
 * markdown code fence, with field names that drift (`checker` vs `dimension`,
 * `description` vs `detail`). This module is the single, tested place that parses
 * all of that into the owned ReviewFinding contract, drops junk, de-duplicates,
 * ranks by severity then confidence, and renders a compact report for the agent.
 *
 * Pure and dependency-free so it can be reused by the Electron review service,
 * any agent-facing review tool, and unit tests alike.
 */

import type {
  ReviewFinding,
  ReviewSeverity,
  ReviewConfidence,
  ReviewDimension,
  ReviewResult,
} from '../contracts/review';

const SEVERITY_RANK: Record<ReviewSeverity, number> = {
  critical: 3,
  warning: 2,
  suggestion: 1,
};
const CONFIDENCE_RANK: Record<ReviewConfidence, number> = {
  high: 3,
  medium: 2,
  low: 1,
};
const VALID_DIMENSIONS: ReviewDimension[] = [
  'security',
  'performance',
  'style',
  'architecture',
  'maintainability',
  'correctness',
];

function coerceSeverity(value: unknown): ReviewSeverity {
  if (value === 'critical' || value === 'warning' || value === 'suggestion') return value;
  // Common synonyms from varied prompts.
  if (value === 'error' || value === 'high' || value === 'blocker') return 'critical';
  if (value === 'info' || value === 'nit' || value === 'minor') return 'suggestion';
  return 'warning';
}

function coerceConfidence(value: unknown): ReviewConfidence {
  if (value === 'high' || value === 'medium' || value === 'low') return value;
  // Be honest when the reviewer didn't say: assume low.
  return 'low';
}

function coerceDimension(value: unknown): ReviewDimension {
  if (typeof value === 'string' && (VALID_DIMENSIONS as string[]).includes(value)) {
    return value as ReviewDimension;
  }
  return 'maintainability';
}

function coerceLine(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : undefined;
}

function coerceText(value: unknown): string {
  if (value === undefined || value === null) return '';
  return String(value).trim();
}

/** Map one loosely-typed object into a ReviewFinding, or null if unusable. */
function toFinding(raw: Record<string, unknown>): ReviewFinding | null {
  const title = coerceText(raw.title);
  // A finding with no title and no detail is noise.
  const detail = coerceText(raw.detail ?? raw.description ?? raw.message);
  if (!title && !detail) return null;
  const filePath = coerceText(raw.filePath ?? raw.file ?? raw.path) || undefined;
  const suggestion = coerceText(raw.suggestion ?? raw.fix) || undefined;
  return {
    dimension: coerceDimension(raw.dimension ?? raw.checker ?? raw.category),
    severity: coerceSeverity(raw.severity),
    confidence: coerceConfidence(raw.confidence),
    title: title || detail.slice(0, 80),
    detail,
    filePath,
    lineStart: coerceLine(raw.lineStart ?? raw.line),
    lineEnd: coerceLine(raw.lineEnd),
    suggestion,
  };
}

function stripCodeFence(text: string): string {
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  return fence ? fence[1].trim() : text.trim();
}

/** Pull candidate finding objects out of raw model text. */
function extractObjects(raw: string): Record<string, unknown>[] {
  const body = stripCodeFence(raw);
  const objects: Record<string, unknown>[] = [];

  // 1) Whole body as a JSON array.
  try {
    const parsed = JSON.parse(body);
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (item && typeof item === 'object') objects.push(item as Record<string, unknown>);
      }
      if (objects.length > 0) return objects;
    } else if (parsed && typeof parsed === 'object' && !('ok' in parsed)) {
      return [parsed as Record<string, unknown>];
    }
  } catch {
    /* fall through to line parsing */
  }

  // 2) One JSON object per line (the common "JSON-lines" reviewer format).
  for (const line of body.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') {
        objects.push(parsed as Record<string, unknown>);
      }
    } catch {
      /* skip malformed line */
    }
  }
  return objects;
}

function dedupeKey(f: ReviewFinding): string {
  return `${f.filePath ?? ''}|${f.lineStart ?? ''}|${f.title.toLowerCase()}`;
}

/** Parse raw reviewer output into normalized, de-duplicated, ranked findings. */
export function parseReviewFindings(raw: string): ReviewFinding[] {
  if (!raw || !raw.trim()) return [];
  const seen = new Set<string>();
  const findings: ReviewFinding[] = [];
  for (const obj of extractObjects(raw)) {
    // Skip explicit "no issues" sentinels.
    if (obj.ok === true || obj.noIssues === true) continue;
    const finding = toFinding(obj);
    if (!finding) continue;
    const key = dedupeKey(finding);
    if (seen.has(key)) continue;
    seen.add(key);
    findings.push(finding);
  }
  return sortFindings(findings);
}

/** Rank findings: severity desc, then confidence desc, then path for stability. */
export function sortFindings(findings: readonly ReviewFinding[]): ReviewFinding[] {
  return [...findings].sort((a, b) => {
    const sev = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
    if (sev !== 0) return sev;
    const conf = CONFIDENCE_RANK[b.confidence] - CONFIDENCE_RANK[a.confidence];
    if (conf !== 0) return conf;
    return (a.filePath ?? '').localeCompare(b.filePath ?? '');
  });
}

/** One-line summary: total + counts by severity. */
export function summarizeFindings(findings: readonly ReviewFinding[]): string {
  if (findings.length === 0) return 'No issues found.';
  const counts: Record<ReviewSeverity, number> = { critical: 0, warning: 0, suggestion: 0 };
  for (const f of findings) counts[f.severity] += 1;
  const parts: string[] = [];
  if (counts.critical) parts.push(`${counts.critical} critical`);
  if (counts.warning) parts.push(`${counts.warning} warning`);
  if (counts.suggestion) parts.push(`${counts.suggestion} suggestion`);
  return `${findings.length} finding${findings.length === 1 ? '' : 's'}: ${parts.join(', ')}.`;
}

/** Build a ReviewResult (sorted findings + summary) from raw findings. */
export function buildReviewResult(findings: readonly ReviewFinding[]): ReviewResult {
  const sorted = sortFindings(findings);
  return { findings: sorted, summary: summarizeFindings(sorted) };
}

const SEVERITY_BADGE: Record<ReviewSeverity, string> = {
  critical: '🔴',
  warning: '🟡',
  suggestion: '🔵',
};

/** Render a compact, model-readable report from a ReviewResult. */
export function renderReviewReport(result: ReviewResult): string {
  if (result.findings.length === 0) return result.summary;
  const lines: string[] = [result.summary, ''];
  for (const f of result.findings) {
    const loc = f.filePath
      ? ` — ${f.filePath}${f.lineStart !== undefined ? `:${f.lineStart}` : ''}`
      : '';
    lines.push(
      `${SEVERITY_BADGE[f.severity]} [${f.severity}/${f.confidence}] ${f.dimension}: ${f.title}${loc}`
    );
    if (f.detail) lines.push(`   ${f.detail}`);
    if (f.suggestion) lines.push(`   ↳ fix: ${f.suggestion}`);
  }
  return lines.join('\n');
}
