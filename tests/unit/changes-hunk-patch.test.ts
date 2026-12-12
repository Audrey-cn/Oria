import { describe, expect, it } from 'vitest';
import { extractHunkPatch } from '../../src/widgets/detail-panel/ui/tabs/changes-hunk-patch';

const diff = `diff --git a/app.ts b/app.ts
index 1234567..abcdef0 100644
--- a/app.ts
+++ b/app.ts
@@ -1 +1 @@
-old
+new
@@ -10 +10 @@
-before
+after
\\ No newline at end of file
`;
describe('workspace hunk extraction', () => {
  it('keeps original file headers and only the selected hunk including newline metadata', () => {
    expect(extractHunkPatch(diff, 'app.ts', 1)).toBe(`diff --git a/app.ts b/app.ts
index 1234567..abcdef0 100644
--- a/app.ts
+++ b/app.ts
@@ -10 +10 @@
-before
+after
\\ No newline at end of file
`);
  });
  it('fails closed for a different file, absent or invalid hunk', () => {
    expect(extractHunkPatch(diff, 'other.ts', 0)).toBeNull();
    expect(extractHunkPatch(diff, 'app.ts', 2)).toBeNull();
    expect(extractHunkPatch(diff, 'app.ts', -1)).toBeNull();
  });
  it('does not include another file in a hunk patch', () => {
    const next = diff.replaceAll('app.ts', 'second.ts');
    expect(extractHunkPatch(diff + next, 'app.ts', 1)).toBe(extractHunkPatch(diff, 'app.ts', 1));
  });
  it('matches Git C-quoted UTF-8 filenames without rewriting the patch', () => {
    const quoted = diff
      .replaceAll('a/app.ts', '"a/\\303\\251.ts"')
      .replaceAll('b/app.ts', '"b/\\303\\251.ts"');
    expect(extractHunkPatch(quoted, 'é.ts', 0)).not.toBeNull();
  });
  it('matches a repository-relative header from a scoped nested workspace read', () => {
    expect(
      extractHunkPatch(diff.replaceAll('app.ts', 'nested/app.ts'), 'app.ts', 0)
    ).not.toBeNull();
  });
});
