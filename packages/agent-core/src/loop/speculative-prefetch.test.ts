import { describe, expect, it } from 'vitest';
import { ContentHashReadCache, extractFileReferences } from './speculative-prefetch';

describe('extractFileReferences', () => {
  it('extracts TS, Electron, Go, and Python traceback file references with line numbers', () => {
    const prompt = [
      'TypeError at (src/App.tsx:42:10)',
      'Also check electron/app/tray.ts:140 and cmd/server/main.go:88',
      'File "app/worker.py", line 19, in run',
    ].join('\n');

    expect(extractFileReferences(prompt)).toEqual([
      { path: 'app/worker.py', line: 19 },
      { path: 'src/App.tsx', line: 42 },
      { path: 'electron/app/tray.ts', line: 140 },
      { path: 'cmd/server/main.go', line: 88 },
    ]);
  });

  it('rejects URLs, absolute paths, and parent-directory traversal', () => {
    const prompt = [
      'See https://example.com/src/App.tsx:10',
      'Ignore /etc/passwd.ts:1 and ../secrets/key.json:2 and ./src/ok.ts:7',
    ].join('\n');

    expect(extractFileReferences(prompt)).toEqual([{ path: 'src/ok.ts', line: 7 }]);
  });

  it('deduplicates preserving order and respects maxRefs', () => {
    const prompt = 'src/a.ts:1 src/b.ts:2 src/a.ts:1 src/c.ts:3';
    expect(extractFileReferences(prompt, 2)).toEqual([
      { path: 'src/a.ts', line: 1 },
      { path: 'src/b.ts', line: 2 },
    ]);
  });
});

describe('ContentHashReadCache', () => {
  it('hits on matching fingerprint and invalidates automatically on file edit', () => {
    const cache = new ContentHashReadCache({ maxEntries: 2, maxEntryBytes: 1024 });
    expect(cache.get('src/a.ts', '100:12')).toBeUndefined();
    expect(cache.set('src/a.ts', '100:12', 'const a = 1;')).toBe(true);
    expect(cache.get('src/a.ts', '100:12')).toBe('const a = 1;');
    // Fingerprint changed (file edited)
    expect(cache.get('src/a.ts', '200:14')).toBeUndefined();
    expect(cache.stats()).toEqual({ hits: 1, misses: 2, entries: 0, hitRate: 1 / 3 });
  });

  it('evicts least-recently-used entry and skips oversized content', () => {
    const cache = new ContentHashReadCache({ maxEntries: 2, maxEntryBytes: 16 });
    cache.set('a.ts', '1', 'aaa');
    cache.set('b.ts', '1', 'bbb');
    // Touch a.ts so b.ts becomes LRU
    expect(cache.get('a.ts', '1')).toBe('aaa');
    cache.set('c.ts', '1', 'ccc');
    expect(cache.get('b.ts', '1')).toBeUndefined();
    expect(cache.get('a.ts', '1')).toBe('aaa');
    expect(cache.get('c.ts', '1')).toBe('ccc');
    // Oversized entry rejected
    expect(cache.set('big.ts', '1', 'x'.repeat(32))).toBe(false);
  });
});
