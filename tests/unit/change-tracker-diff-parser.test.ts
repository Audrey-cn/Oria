import { describe, it, expect } from 'vitest';
import {
  parseHunkRanges,
  parseHunkHeaders,
  buildReverseHunkPatch,
  compareMaps,
  countDiffLines,
  createUnifiedDiff,
  statusToKind,
  formatSummary,
} from '@electron/modules/change-tracker/diff-parser';

// ── createUnifiedDiff (non-git synthesis) ─────────────────────────────

describe('createUnifiedDiff', () => {
  it('returns empty string when content is unchanged', () => {
    expect(createUnifiedDiff('a\nb\nc', 'a\nb\nc', 'x.ts')).toBe('');
  });

  it('produces a git-style unified diff with a/ b/ headers', () => {
    const out = createUnifiedDiff('line1\nline2\nline3', 'line1\nchanged\nline3', 'src/x.ts');
    expect(out).toContain('--- a/src/x.ts');
    expect(out).toContain('+++ b/src/x.ts');
    expect(out).toContain('-line2');
    expect(out).toContain('+changed');
    // The unchanged neighbours are kept as context lines.
    expect(out).toContain(' line1');
    expect(out).toContain(' line3');
  });

  it('round-trips through the hunk parser', () => {
    const before = 'a\nb\nc\nd\ne';
    const after = 'a\nB\nc\nd\nE';
    const diff = createUnifiedDiff(before, after, 'f.txt');
    const hunks = parseHunkRanges(diff);
    expect(hunks.length).toBeGreaterThan(0);
    expect(hunks[0].header).toMatch(/^@@ -\d+,\d+ \+\d+,\d+ @@/);
  });

  it('emits a pure-addition hunk for new content', () => {
    const out = createUnifiedDiff('', 'new1\nnew2', 'n.ts');
    expect(out).toContain('+new1');
    expect(out).toContain('+new2');
    expect(out).not.toMatch(/\n-/);
  });
});

// ── parseHunkRanges ───────────────────────────────────────────────────

describe('parseHunkRanges', () => {
  it('parses a single hunk', () => {
    const diff = `@@ -1,3 +1,4 @@
 line1
+added line
 line2
 line3`;
    const hunks = parseHunkRanges(diff);
    expect(hunks).toHaveLength(1);
    expect(hunks[0].oldStart).toBe(1);
    expect(hunks[0].oldLines).toBe(3);
    expect(hunks[0].newStart).toBe(1);
    expect(hunks[0].newLines).toBe(4);
    expect(hunks[0].newContent).toContain('added line');
  });

  it('parses multiple hunks', () => {
    const diff = `@@ -1,3 +1,4 @@
 line1
+added
 line2
 line3
@@ -10,2 +11,3 @@
 line10
+new line
 line11`;
    const hunks = parseHunkRanges(diff);
    expect(hunks).toHaveLength(2);
    expect(hunks[0].hunkIndex).toBe(0);
    expect(hunks[1].hunkIndex).toBe(1);
    expect(hunks[1].oldStart).toBe(10);
  });

  it('returns empty array for empty diff', () => {
    expect(parseHunkRanges('')).toEqual([]);
  });

  it('handles hunk header without count (defaults to 1)', () => {
    const diff = `@@ -1 +1,2 @@
 line1
+new`;
    const hunks = parseHunkRanges(diff);
    expect(hunks).toHaveLength(1);
    expect(hunks[0].oldLines).toBe(1);
    expect(hunks[0].newLines).toBe(2);
  });
});

// ── parseHunkHeaders ──────────────────────────────────────────────────

describe('parseHunkHeaders', () => {
  it('parses headers without content', () => {
    const diff = `@@ -5,3 +5,5 @@
 some context
+added
 more context`;
    const headers = parseHunkHeaders(diff, 'test.ts');
    expect(headers).toHaveLength(1);
    expect(headers[0].filePath).toBe('test.ts');
    expect(headers[0].oldStart).toBe(5);
    expect(headers[0].oldLines).toBe(3);
    expect(headers[0].newStart).toBe(5);
    expect(headers[0].newLines).toBe(5);
  });

  it('returns empty for no hunk headers', () => {
    expect(parseHunkHeaders('no hunks here', 'test.ts')).toEqual([]);
  });
});

// ── buildReverseHunkPatch ─────────────────────────────────────────────

describe('buildReverseHunkPatch', () => {
  it('swaps additions and deletions', () => {
    const hunk = {
      hunkIndex: 0,
      oldStart: 1,
      oldLines: 2,
      newStart: 1,
      newLines: 3,
      header: '@@ -1,2 +1,3 @@',
      oldContent: 'line1\nline2',
      newContent: 'line1\nadded\nline2',
    };
    const patch = buildReverseHunkPatch('test.ts', hunk);
    expect(patch).toContain('--- a/test.ts');
    expect(patch).toContain('+++ b/test.ts');
    expect(patch).toContain('-line1');
    expect(patch).toContain('-added');
    expect(patch).toContain('-line2');
    expect(patch).toContain('+line1');
    expect(patch).toContain('+line2');
  });

  it('generates valid reverse header', () => {
    const hunk = {
      hunkIndex: 0,
      oldStart: 5,
      oldLines: 3,
      newStart: 5,
      newLines: 4,
      header: '@@ -5,3 +5,4 @@',
      oldContent: 'a\nb\nc',
      newContent: 'a\nx\nb\nc',
    };
    const patch = buildReverseHunkPatch('file.ts', hunk);
    // Reverse: new range becomes old, old range becomes new
    expect(patch).toContain('@@ -5,4 +5,3 @@');
  });
});

// ── compareMaps ───────────────────────────────────────────────────────

describe('compareMaps', () => {
  it('detects added files', () => {
    const before = new Map<string, string>();
    const after = new Map([['a.ts', 'added:abc123']]);
    const changes = compareMaps(before, after);
    expect(changes).toHaveLength(1);
    expect(changes[0].path).toBe('a.ts');
    expect(changes[0].kind).toBe('added');
  });

  it('detects deleted files', () => {
    const before = new Map([['a.ts', 'modified:abc123']]);
    const after = new Map<string, string>();
    const changes = compareMaps(before, after);
    expect(changes).toHaveLength(1);
    expect(changes[0].kind).toBe('deleted');
  });

  it('detects modified files', () => {
    const before = new Map([['a.ts', 'modified:abc']]);
    const after = new Map([['a.ts', 'modified:def']]);
    const changes = compareMaps(before, after);
    expect(changes).toHaveLength(1);
    expect(changes[0].kind).toBe('modified');
  });

  it('ignores unchanged files', () => {
    const before = new Map([['a.ts', 'modified:abc']]);
    const after = new Map([['a.ts', 'modified:abc']]);
    expect(compareMaps(before, after)).toHaveLength(0);
  });

  it('sorts changes by path', () => {
    const before = new Map<string, string>();
    const after = new Map([
      ['z.ts', 'added:a'],
      ['a.ts', 'added:b'],
    ]);
    const changes = compareMaps(before, after);
    expect(changes[0].path).toBe('a.ts');
    expect(changes[1].path).toBe('z.ts');
  });

  it('limits to 80 changes', () => {
    const before = new Map<string, string>();
    const after = new Map<string, string>();
    for (let i = 0; i < 100; i++) {
      after.set(`file-${i}.ts`, 'added:abc');
    }
    expect(compareMaps(before, after)).toHaveLength(80);
  });
});

// ── countDiffLines ────────────────────────────────────────────────────

describe('countDiffLines', () => {
  it('counts additions when content is added', () => {
    const result = countDiffLines('a\nb', 'a\nb\nc');
    expect(result.additions).toBeGreaterThan(0);
  });

  it('counts deletions when content is removed', () => {
    const result = countDiffLines('a\nb\nc', 'a\nb');
    expect(result.deletions).toBeGreaterThan(0);
  });

  it('returns 0/0 for identical content', () => {
    const result = countDiffLines('hello\nworld', 'hello\nworld');
    expect(result.additions).toBe(0);
    expect(result.deletions).toBe(0);
  });

  it('handles empty strings', () => {
    const result = countDiffLines('', '');
    expect(result.additions).toBe(0);
    expect(result.deletions).toBe(0);
  });
});

// ── statusToKind ──────────────────────────────────────────────────────

describe('statusToKind', () => {
  it('maps added: prefix to added', () => {
    expect(statusToKind('added:abc123')).toBe('added');
  });

  it('maps deleted: prefix to deleted', () => {
    expect(statusToKind('deleted:abc123')).toBe('deleted');
  });

  it('maps renamed: prefix to renamed', () => {
    expect(statusToKind('renamed:abc123')).toBe('renamed');
  });

  it('maps untracked: prefix to untracked', () => {
    expect(statusToKind('untracked:abc123')).toBe('untracked');
  });

  it('defaults to modified for unknown status', () => {
    expect(statusToKind('modified:abc123')).toBe('modified');
    expect(statusToKind('something')).toBe('modified');
  });
});

// ── formatSummary ─────────────────────────────────────────────────────

describe('formatSummary', () => {
  it('returns no changes message for empty list', () => {
    expect(formatSummary([])).toBe('No file changes detected.');
  });

  it('includes count and kinds', () => {
    const changes = [
      { path: 'a.ts', kind: 'added' as const },
      { path: 'b.ts', kind: 'modified' as const },
    ];
    const result = formatSummary(changes);
    expect(result).toContain('2 file change(s)');
    expect(result).toContain('1 added');
    expect(result).toContain('1 modified');
  });

  it('includes file list with line stats', () => {
    const changes = [{ path: 'a.ts', kind: 'added' as const, additions: 5, deletions: 0 }];
    const result = formatSummary(changes);
    expect(result).toContain('added: a.ts (+5/-0)');
  });

  it('limits file list to 10 entries', () => {
    const changes = Array.from({ length: 15 }, (_, i) => ({
      path: `file-${i}.ts`,
      kind: 'modified' as const,
    }));
    const result = formatSummary(changes);
    const lines = result.split('\n');
    // First line is summary, then up to 10 file lines
    expect(lines.length).toBeLessThanOrEqual(11);
  });
});
