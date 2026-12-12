import { describe, expect, it } from 'vitest';
import { parseUnifiedDiff } from '../../../src/widgets/diff-viewer';

describe('parseUnifiedDiff', () => {
  it('parses a standard git diff with stats and line numbers', () => {
    const diff = [
      'diff --git a/src/a.ts b/src/a.ts',
      'index 1111111..2222222 100644',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,3 +1,3 @@',
      ' const a = 1;',
      '-const oldName = true;',
      '+const newName = true;',
      ' export { a };',
    ].join('\n');

    const files = parseUnifiedDiff(diff);

    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({
      filePath: 'src/a.ts',
      oldPath: 'src/a.ts',
      kind: 'modified',
      additions: 1,
      deletions: 1,
    });
    expect(files[0].hunks[0][1]).toMatchObject({
      type: 'context',
      oldLineNumber: 1,
      newLineNumber: 1,
    });
    expect(files[0].hunks[0][2]).toMatchObject({
      type: 'removed',
      oldLineNumber: 2,
    });
    expect(files[0].hunks[0][3]).toMatchObject({
      type: 'added',
      newLineNumber: 2,
    });
  });

  it('parses file additions and deletions from /dev/null headers', () => {
    const diff = [
      'diff --git a/new.txt b/new.txt',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/new.txt',
      '@@ -0,0 +1 @@',
      '+hello',
      'diff --git a/old.txt b/old.txt',
      'deleted file mode 100644',
      '--- a/old.txt',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-bye',
    ].join('\n');

    const files = parseUnifiedDiff(diff);

    expect(files.map((file) => [file.filePath, file.kind])).toEqual([
      ['new.txt', 'added'],
      ['old.txt', 'deleted'],
    ]);
  });

  it('parses rename metadata and diff bodies without diff git headers', () => {
    const renameDiff = [
      'diff --git a/src/old.ts b/src/new.ts',
      'similarity index 82%',
      'rename from src/old.ts',
      'rename to src/new.ts',
      '--- a/src/old.ts',
      '+++ b/src/new.ts',
      '@@ -1 +1 @@',
      '-old',
      '+new',
    ].join('\n');
    const headerlessDiff = [
      '--- a/plain.txt',
      '+++ b/plain.txt',
      '@@ -1 +1 @@',
      '-before',
      '+after',
    ].join('\n');

    expect(parseUnifiedDiff(renameDiff)[0]).toMatchObject({
      filePath: 'src/new.ts',
      oldPath: 'src/old.ts',
      kind: 'renamed',
      additions: 1,
      deletions: 1,
    });
    expect(parseUnifiedDiff(headerlessDiff)[0]).toMatchObject({
      filePath: 'plain.txt',
      kind: 'modified',
      additions: 1,
      deletions: 1,
    });
  });
});
