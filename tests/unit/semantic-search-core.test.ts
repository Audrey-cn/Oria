import { describe, it, expect } from 'vitest';
import { chunkFile } from '@electron/modules/semantic-search/chunking';
import { cosineSimilarity, topKChunks } from '@electron/modules/semantic-search/similarity';
import type { EmbeddedChunk } from '@electron/modules/semantic-search/types';
import type { RepoSymbol } from '@electron/modules/context-engine/repo-map';

describe('chunkFile', () => {
  it('chunks by symbol boundaries when symbols are provided', () => {
    const content = [
      'export function alpha() {',
      '  return 1;',
      '}',
      'export function beta() {',
      '  return 2;',
      '}',
    ].join('\n');
    const symbols: RepoSymbol[] = [
      { name: 'alpha', kind: 'function', line: 1, signature: 'export function alpha()' },
      { name: 'beta', kind: 'function', line: 4, signature: 'export function beta()' },
    ];
    const chunks = chunkFile('src/a.ts', content, symbols);
    expect(chunks).toHaveLength(2);
    expect(chunks[0].symbolName).toBe('alpha');
    expect(chunks[0].text).toContain('src/a.ts › alpha');
    expect(chunks[0].text).toContain('return 1');
    expect(chunks[1].symbolName).toBe('beta');
    expect(chunks[1].id).toBe('src/a.ts:4');
  });

  it('ignores method symbols (kept within the class chunk)', () => {
    const symbols: RepoSymbol[] = [
      { name: 'Widget', kind: 'class', line: 1, signature: 'class Widget' },
      { name: 'render', kind: 'method', line: 2, signature: 'render()' },
    ];
    const chunks = chunkFile('w.ts', 'class Widget {\n  render() {}\n}', symbols);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].symbolName).toBe('Widget');
  });

  it('falls back to overlapping windows without symbols', () => {
    const content = Array.from({ length: 120 }, (_, i) => `line ${i + 1}`).join('\n');
    const chunks = chunkFile('big.txt', content);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0].startLine).toBe(1);
    // windows overlap, so the second window starts before the first ends
    expect(chunks[1].startLine).toBeLessThan(chunks[0].endLine);
  });

  it('skips trivially small content', () => {
    expect(chunkFile('x.ts', 'a')).toEqual([]);
  });
});

describe('cosineSimilarity', () => {
  it('is 1 for identical and ~0 for orthogonal vectors', () => {
    expect(cosineSimilarity([1, 2, 3], [1, 2, 3])).toBeCloseTo(1, 6);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0, 6);
  });
  it('returns 0 for empty/zero vectors', () => {
    expect(cosineSimilarity([], [1])).toBe(0);
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
  });
});

describe('topKChunks', () => {
  const chunk = (relPath: string, line: number, vector: number[]): EmbeddedChunk => ({
    id: `${relPath}:${line}`,
    relPath,
    startLine: line,
    endLine: line + 5,
    text: `${relPath} chunk`,
    vector,
  });

  it('ranks by similarity and respects k', () => {
    const query = [1, 0, 0];
    const chunks = [
      chunk('a.ts', 1, [0, 1, 0]), // orthogonal
      chunk('b.ts', 1, [1, 0, 0]), // identical
      chunk('c.ts', 1, [0.9, 0.1, 0]), // close
    ];
    const hits = topKChunks(query, chunks, { k: 2, minScore: 0.1 });
    expect(hits.map((h) => h.chunk.relPath)).toEqual(['b.ts', 'c.ts']);
  });

  it('limits hits per file for diversity', () => {
    const query = [1, 0];
    const chunks = [
      chunk('a.ts', 1, [1, 0]),
      chunk('a.ts', 10, [0.99, 0.01]),
      chunk('b.ts', 1, [0.95, 0.05]),
    ];
    const hits = topKChunks(query, chunks, { k: 3, minScore: 0.1, perFile: 1 });
    expect(hits.map((h) => h.chunk.relPath)).toEqual(['a.ts', 'b.ts']); // only one a.ts
  });

  it('drops hits below minScore', () => {
    const hits = topKChunks([1, 0], [chunk('a.ts', 1, [0, 1])], { minScore: 0.5 });
    expect(hits).toEqual([]);
  });
});
