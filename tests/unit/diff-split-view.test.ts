import { describe, expect, it } from 'vitest';
import { buildSplitRows, languageForFilePath } from '../../src/widgets/diff-viewer/model/splitDiff';
import type { DiffLine } from '../../src/widgets/diff-viewer/model/parseUnifiedDiff';

function context(content: string, oldLine: number, newLine: number): DiffLine {
  return { type: 'context', content, oldLineNumber: oldLine, newLineNumber: newLine };
}
function removed(content: string, oldLine: number): DiffLine {
  return { type: 'removed', content, oldLineNumber: oldLine };
}
function added(content: string, newLine: number): DiffLine {
  return { type: 'added', content, newLineNumber: newLine };
}

describe('buildSplitRows', () => {
  it('pairs a removed run with the following added run index-wise', () => {
    const rows = buildSplitRows([
      context('a', 1, 1),
      removed('old-1', 2),
      removed('old-2', 3),
      added('new-1', 2),
      added('new-2', 3),
      added('new-3', 4),
      context('z', 4, 5),
    ]);

    expect(rows).toHaveLength(5);
    expect(rows[0].left).toBe(rows[0].right); // context occupies both sides
    expect(rows[1].left?.content).toBe('old-1');
    expect(rows[1].right?.content).toBe('new-1');
    expect(rows[2].left?.content).toBe('old-2');
    expect(rows[2].right?.content).toBe('new-2');
    expect(rows[3].left).toBeNull(); // surplus addition
    expect(rows[3].right?.content).toBe('new-3');
    expect(rows[4].left?.content).toBe('z');
  });

  it('handles pure additions and pure deletions', () => {
    const additionRows = buildSplitRows([added('a', 1), added('b', 2)]);
    expect(additionRows.every((row) => row.left === null)).toBe(true);

    const deletionRows = buildSplitRows([removed('a', 1), removed('b', 2)]);
    expect(deletionRows.every((row) => row.right === null)).toBe(true);
  });

  it('starts a fresh pair block when removals follow additions', () => {
    const rows = buildSplitRows([
      removed('old-1', 1),
      added('new-1', 1),
      removed('old-2', 2),
      added('new-2', 2),
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0].left?.content).toBe('old-1');
    expect(rows[0].right?.content).toBe('new-1');
    expect(rows[1].left?.content).toBe('old-2');
    expect(rows[1].right?.content).toBe('new-2');
  });

  it('skips hunk-header lines', () => {
    const rows = buildSplitRows([
      { type: 'hunk-header', content: '@@ -1 +1 @@' },
      context('a', 1, 1),
    ]);
    expect(rows).toHaveLength(1);
  });
});

describe('languageForFilePath', () => {
  it('maps common extensions to shiki language ids', () => {
    expect(languageForFilePath('src/widgets/App.tsx')).toBe('tsx');
    expect(languageForFilePath('electron/main.ts')).toBe('typescript');
    expect(languageForFilePath('scripts/build.py')).toBe('python');
    expect(languageForFilePath('config.yml')).toBe('yaml');
    expect(languageForFilePath('README.md')).toBe('markdown');
  });

  it('falls back to plaintext for unknown or missing extensions', () => {
    expect(languageForFilePath('LICENSE')).toBe('plaintext');
    expect(languageForFilePath('data.unknownext')).toBe('plaintext');
  });
});
