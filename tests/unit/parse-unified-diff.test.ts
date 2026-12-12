import { describe, it, expect } from 'vitest';
import { parseUnifiedDiff, formatDiffStats } from '@/widgets/diff-viewer/model/parseUnifiedDiff';

const SAMPLE_DIFF = `diff --git a/src/app.ts b/src/app.ts
index abc1234..def5678 100644
--- a/src/app.ts
+++ b/src/app.ts
@@ -1,5 +1,6 @@
 import React from 'react';
-import { old } from './old';
+import { new } from './new';
+import { extra } from './extra';
 
 export function App() {
-  return <Old />;
+  return <New />;
 }
diff --git a/src/utils.ts b/src/utils.ts
index 111..222 100644
--- a/src/utils.ts
+++ b/src/utils.ts
@@ -1,3 +1,3 @@
-export function helper() {
+export function betterHelper() {
   return true;
 }`;

describe('parseUnifiedDiff', () => {
  it('parses multiple files', () => {
    const files = parseUnifiedDiff(SAMPLE_DIFF);
    expect(files.length).toBe(2);
  });

  it('extracts file paths', () => {
    const files = parseUnifiedDiff(SAMPLE_DIFF);
    expect(files[0].filePath).toBe('src/app.ts');
    expect(files[1].filePath).toBe('src/utils.ts');
  });

  it('counts additions and deletions', () => {
    const files = parseUnifiedDiff(SAMPLE_DIFF);
    expect(files[0].additions).toBe(3);
    expect(files[0].deletions).toBe(2);
    expect(files[1].additions).toBe(1);
    expect(files[1].deletions).toBe(1);
  });

  it('returns empty for empty input', () => {
    expect(parseUnifiedDiff('')).toEqual([]);
  });
});

describe('formatDiffStats', () => {
  it('formats stats correctly', () => {
    const files = parseUnifiedDiff(SAMPLE_DIFF);
    expect(formatDiffStats(files[0])).toBe('+3 -2');
    expect(formatDiffStats(files[1])).toBe('+1 -1');
  });
});
