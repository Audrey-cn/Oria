import type { ChangeKind, FileChange } from './types';

/**
 * Pure-logic helpers for diff parsing, hunk manipulation,
 * change-set comparison, and summary formatting.
 * No I/O or side-effects — easy to unit-test.
 */

export interface HunkRange {
  hunkIndex: number;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  header: string;
  oldContent: string;
  newContent: string;
}

// ── hunk parsing ───────────────────────────────────────────────────

const HUNK_HEADER_RE = /^@@ -(\d+),?(\d*) \+(\d+),?(\d*) @@/;

/**
 * Parse all hunk range metadata + content from a unified diff string.
 */
export function parseHunkRanges(diffText: string): HunkRange[] {
  const results: HunkRange[] = [];
  const lines = diffText.split('\n');

  let current: HunkRange | null = null;
  let oldLines: string[] = [];
  let newLines: string[] = [];

  for (const line of lines) {
    const match = line.match(HUNK_HEADER_RE);
    if (match) {
      if (current) {
        current.oldContent = oldLines.join('\n');
        current.newContent = newLines.join('\n');
      }
      current = {
        hunkIndex: results.length,
        oldStart: Number.parseInt(match[1], 10),
        oldLines: Number.parseInt(match[2] || '1', 10),
        newStart: Number.parseInt(match[3], 10),
        newLines: Number.parseInt(match[4] || '1', 10),
        header: line,
        oldContent: '',
        newContent: '',
      };
      results.push(current);
      oldLines = [];
      newLines = [];
      continue;
    }
    if (!current) continue;

    if (line.startsWith('-')) oldLines.push(line.slice(1));
    else if (line.startsWith('+')) newLines.push(line.slice(1));
    else {
      oldLines.push(line.slice(1));
      newLines.push(line.slice(1));
    }
  }
  if (current) {
    current.oldContent = oldLines.join('\n');
    current.newContent = newLines.join('\n');
  }

  return results;
}

/**
 * Parse lightweight hunk headers (no content) from a diff string,
 * returning the public DiffHunk-shaped objects.
 */
export function parseHunkHeaders(
  diffText: string,
  filePath: string
): Array<{
  filePath: string;
  hunkIndex: number;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  header: string;
}> {
  const hunks: Array<{
    filePath: string;
    hunkIndex: number;
    oldStart: number;
    oldLines: number;
    newStart: number;
    newLines: number;
    header: string;
  }> = [];

  for (const line of diffText.split('\n')) {
    const match = line.match(HUNK_HEADER_RE);
    if (match) {
      hunks.push({
        filePath,
        hunkIndex: hunks.length,
        oldStart: Number.parseInt(match[1], 10),
        oldLines: Number.parseInt(match[2] || '1', 10),
        newStart: Number.parseInt(match[3], 10),
        newLines: Number.parseInt(match[4] || '1', 10),
        header: line,
      });
    }
  }

  return hunks;
}

// ── patch building ─────────────────────────────────────────────────

/**
 * Build a reverse patch for a single hunk so `git apply` will undo it.
 */
export function buildReverseHunkPatch(filePath: string, hunk: HunkRange): string {
  const lines: string[] = [
    '--- a/' + filePath,
    '+++ b/' + filePath,
    '@@ -' +
      hunk.newStart +
      ',' +
      hunk.newLines +
      ' +' +
      hunk.oldStart +
      ',' +
      hunk.oldLines +
      ' @@',
  ];

  // In reverse: deleted lines become added, added lines become deleted
  for (const newLine of hunk.newContent.split('\n')) {
    lines.push('-' + newLine);
  }
  for (const oldLine of hunk.oldContent.split('\n')) {
    lines.push('+' + oldLine);
  }

  return lines.join('\n') + '\n';
}

// ── change-set comparison ──────────────────────────────────────────

/**
 * Compare two file→hash/status maps and return a sorted list of FileChange.
 */
export function compareMaps(before: Map<string, string>, after: Map<string, string>): FileChange[] {
  const changes: FileChange[] = [];

  after.forEach((value, filePath) => {
    if (!before.has(filePath)) {
      changes.push({ path: filePath, kind: statusToKind(value) });
      return;
    }
    if (before.get(filePath) !== value) {
      changes.push({ path: filePath, kind: statusToKind(value) });
    }
  });

  before.forEach((_value, filePath) => {
    if (!after.has(filePath)) {
      changes.push({ path: filePath, kind: 'deleted' });
    }
  });

  return changes.sort((a, b) => a.path.localeCompare(b.path)).slice(0, 80);
}

// ── diff line counting ─────────────────────────────────────────────

/**
 * Count additions/deletions between two file contents.
 * Uses a set-based heuristic for small files, falls back to line-count diff for large ones.
 */
export function countDiffLines(
  before: string,
  after: string
): { additions: number; deletions: number } {
  const beforeLines = before.split('\n');
  const afterLines = after.split('\n');
  let additions = 0;
  let deletions = 0;

  if (beforeLines.length + afterLines.length > 2000) {
    // For large files, use simple line count difference as approximation
    additions = Math.max(0, afterLines.length - beforeLines.length);
    deletions = Math.max(0, beforeLines.length - afterLines.length);
  } else {
    // Use set-based diff for accurate counting
    const beforeSet = new Set(beforeLines);
    const afterSet = new Set(afterLines);
    for (const line of afterLines) {
      if (!beforeSet.has(line)) additions++;
    }
    for (const line of beforeLines) {
      if (!afterSet.has(line)) deletions++;
    }
  }

  return { additions, deletions };
}

// ── unified diff synthesis (non-git backend) ───────────────────────

const UNIFIED_DIFF_MAX_LINES = 6000;

/**
 * Produce a git-style unified diff between two file contents using an
 * LCS line diff with N lines of context. Used by the filesystem backend so
 * non-git workspaces get the same hunk/diff experience as git ones.
 *
 * Falls back to a single whole-file replacement hunk for very large inputs to
 * keep the O(n*m) LCS table bounded.
 */
export function createUnifiedDiff(
  before: string,
  after: string,
  filePath: string,
  options: { context?: number } = {}
): string {
  if (before === after) return '';
  const context = options.context ?? 3;
  const beforeLines = before.length ? before.split('\n') : [];
  const afterLines = after.length ? after.split('\n') : [];

  const header = `--- a/${filePath}\n+++ b/${filePath}\n`;

  if (beforeLines.length + afterLines.length > UNIFIED_DIFF_MAX_LINES) {
    // Too large for an exact LCS — emit a coarse whole-file replacement hunk.
    const body = [
      `@@ -1,${beforeLines.length} +1,${afterLines.length} @@`,
      ...beforeLines.map((line) => `-${line}`),
      ...afterLines.map((line) => `+${line}`),
    ].join('\n');
    return `${header}${body}\n`;
  }

  const ops = diffLines(beforeLines, afterLines);
  const hunks = groupIntoHunks(ops, context);
  if (hunks.length === 0) return '';
  return header + hunks.map(renderHunk).join('');
}

type DiffOp = { type: 'equal' | 'del' | 'add'; line: string };

/** Classic LCS-based line diff. */
function diffLines(a: string[], b: string[]): DiffOp[] {
  const n = a.length;
  const m = b.length;
  // LCS length table.
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const ops: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ type: 'equal', line: a[i] });
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      ops.push({ type: 'del', line: a[i] });
      i++;
    } else {
      ops.push({ type: 'add', line: b[j] });
      j++;
    }
  }
  while (i < n) ops.push({ type: 'del', line: a[i++] });
  while (j < m) ops.push({ type: 'add', line: b[j++] });
  return ops;
}

interface BuiltHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[]; // prefixed with ' ' | '-' | '+'
}

/** Group a flat op list into unified-diff hunks with `context` surrounding lines. */
function groupIntoHunks(ops: DiffOp[], context: number): BuiltHunk[] {
  // Mark indices of changes; a hunk covers [change-context, change+context].
  const changeIdx = ops
    .map((op, idx) => (op.type === 'equal' ? -1 : idx))
    .filter((idx) => idx >= 0);
  if (changeIdx.length === 0) return [];

  const ranges: Array<[number, number]> = [];
  for (const idx of changeIdx) {
    const start = Math.max(0, idx - context);
    const end = Math.min(ops.length - 1, idx + context);
    const last = ranges[ranges.length - 1];
    if (last && start <= last[1] + 1) last[1] = Math.max(last[1], end);
    else ranges.push([start, end]);
  }

  const hunks: BuiltHunk[] = [];
  // Track 1-based line numbers as we walk.
  let oldLineNo = 1;
  let newLineNo = 1;
  let cursor = 0;
  for (const [start, end] of ranges) {
    // Advance line counters over the equal ops before this range.
    for (; cursor < start; cursor++) {
      if (ops[cursor].type !== 'add') oldLineNo++;
      if (ops[cursor].type !== 'del') newLineNo++;
    }
    const hunk: BuiltHunk = {
      oldStart: oldLineNo,
      oldLines: 0,
      newStart: newLineNo,
      newLines: 0,
      lines: [],
    };
    for (let k = start; k <= end; k++) {
      const op = ops[k];
      if (op.type === 'equal') {
        hunk.lines.push(` ${op.line}`);
        hunk.oldLines++;
        hunk.newLines++;
        oldLineNo++;
        newLineNo++;
      } else if (op.type === 'del') {
        hunk.lines.push(`-${op.line}`);
        hunk.oldLines++;
        oldLineNo++;
      } else {
        hunk.lines.push(`+${op.line}`);
        hunk.newLines++;
        newLineNo++;
      }
    }
    cursor = end + 1;
    hunks.push(hunk);
  }
  return hunks;
}

function renderHunk(hunk: BuiltHunk): string {
  const head = `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`;
  return `${head}\n${hunk.lines.join('\n')}\n`;
}

// ── status helpers ─────────────────────────────────────────────────

/**
 * Convert an internal status value to a ChangeKind.
 */
export function statusToKind(status: string): ChangeKind {
  if (status.startsWith('added:')) return 'added';
  if (status.startsWith('deleted:')) return 'deleted';
  if (status.startsWith('renamed:')) return 'renamed';
  if (status.startsWith('untracked:')) return 'untracked';
  return 'modified';
}

/**
 * Produce a human-readable summary string from a list of FileChange.
 */
export function formatSummary(changes: FileChange[]): string {
  if (changes.length === 0) return 'No file changes detected.';

  const counts = changes.reduce<Record<ChangeKind, number>>(
    (acc, change) => {
      acc[change.kind] += 1;
      return acc;
    },
    { added: 0, modified: 0, deleted: 0, renamed: 0, untracked: 0 }
  );

  const parts = Object.entries(counts)
    .filter(([, count]) => count > 0)
    .map(([kind, count]) => `${count} ${kind}`);
  const fileList = changes.slice(0, 10).map((change) => {
    const lineStats =
      change.additions !== undefined || change.deletions !== undefined
        ? ` (+${change.additions ?? 0}/-${change.deletions ?? 0})`
        : '';
    return `${change.kind}: ${change.path}${lineStats}`;
  });
  return [`${changes.length} file change(s): ${parts.join(', ')}`, ...fileList].join('\n');
}
