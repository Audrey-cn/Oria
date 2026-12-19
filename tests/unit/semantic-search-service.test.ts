import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { buildOrUpdateIndex, searchIndex } from '@electron/modules/semantic-search/service';
import { loadStore } from '@electron/modules/semantic-search/index-store';
import type { EmbedTransport } from '@electron/modules/semantic-search/embedder';
import type { RepoMapFileInput } from '@electron/modules/context-engine/repo-map';

let dir: string;
let storePath: string;
let embedCalls: string[][]; // texts per embed request

// Deterministic 8-dim "embedding": identical text → identical vector.
function vec(text: string): number[] {
  const v = new Array(8).fill(0);
  for (let i = 0; i < text.length; i += 1) v[i % 8] += text.charCodeAt(i);
  return v;
}
const transport: EmbedTransport = async (_url, body) => {
  const inputs = (JSON.parse(body) as { input: string[] }).input;
  embedCalls.push(inputs);
  return { ok: true, json: async () => ({ embeddings: inputs.map(vec) }) };
};

const file = (relPath: string, content: string): RepoMapFileInput => ({ relPath, content });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sem-'));
  storePath = path.join(dir, 'idx.json');
  embedCalls = [];
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('buildOrUpdateIndex', () => {
  it('embeds all chunks on first index and persists the store', async () => {
    const files = [
      file('a.ts', 'export function alpha() { return 1; }\nexport function beta() { return 2; }'),
    ];
    const store = await buildOrUpdateIndex(files, { storePath, transport });
    expect(Object.keys(store.files)).toEqual(['a.ts']);
    expect(store.files['a.ts'].chunks.length).toBeGreaterThan(0);
    expect(embedCalls.flat().length).toBeGreaterThan(0);
    expect(await loadStore(storePath)).not.toBeNull(); // persisted
  });

  it('does NOT re-embed unchanged files on a second run (incremental)', async () => {
    const files = [file('a.ts', 'export function alpha() { return 1; }')];
    await buildOrUpdateIndex(files, { storePath, transport });
    const firstCount = embedCalls.flat().length;
    embedCalls = [];
    await buildOrUpdateIndex(files, { storePath, transport });
    expect(embedCalls.flat().length).toBe(0); // nothing re-embedded
    expect(firstCount).toBeGreaterThan(0);
  });

  it('re-embeds only a changed file and drops deleted ones', async () => {
    await buildOrUpdateIndex(
      [file('a.ts', 'export function alpha() {}'), file('b.ts', 'export function beta() {}')],
      { storePath, transport }
    );
    embedCalls = [];
    // change a.ts, delete b.ts
    const store = await buildOrUpdateIndex(
      [file('a.ts', 'export function alphaV2() { return 9; }')],
      {
        storePath,
        transport,
      }
    );
    expect(embedCalls.flat().every((t) => t.includes('a.ts'))).toBe(true); // only a.ts re-embedded
    expect(Object.keys(store.files)).toEqual(['a.ts']); // b.ts dropped
  });

  it('keeps the old entry when embedding fails (retry next time)', async () => {
    const failing: EmbedTransport = async () => ({ ok: false, json: async () => ({}) });
    const store = await buildOrUpdateIndex([file('a.ts', 'export function x() {}')], {
      storePath,
      transport: failing,
    });
    expect(store.files['a.ts']).toBeUndefined(); // not committed on failure
  });

  it('resumes files split by the per-pass chunk budget', async () => {
    const files = Array.from({ length: 100 }, (_, fileIndex) =>
      file(
        `f${fileIndex}.ts`,
        Array.from(
          { length: 21 },
          (_, fnIndex) => `export function f${fileIndex}_${fnIndex}() { return ${fnIndex}; }`
        ).join('\n')
      )
    );

    const first = await buildOrUpdateIndex(files, { storePath, transport });
    const firstCount = Object.values(first.files).reduce((sum, entry) => sum + entry.chunks.length, 0);
    expect(firstCount).toBeLessThan(2100);

    const second = await buildOrUpdateIndex(files, { storePath, transport });
    const secondCount = Object.values(second.files).reduce((sum, entry) => sum + entry.chunks.length, 0);
    expect(secondCount).toBe(2100);

    embedCalls = [];
    await buildOrUpdateIndex(files, { storePath, transport });
    expect(embedCalls.flat()).toHaveLength(0);
  });
});

describe('searchIndex', () => {
  it('returns the chunk whose text best matches the query', async () => {
    const files = [
      file('auth.ts', 'export function handleAuthRetry() { /* retry auth */ }'),
      file('math.ts', 'export function addNumbers(a, b) { return a + b; }'),
    ];
    const store = await buildOrUpdateIndex(files, { storePath, transport });
    // query equals the auth chunk's embedded text → cosine 1 → top hit
    const authChunkText = store.files['auth.ts'].chunks[0].text;
    const hits = await searchIndex(store, authChunkText, { transport, k: 1 });
    expect(hits).toHaveLength(1);
    expect(hits[0].chunk.relPath).toBe('auth.ts');
    expect(hits[0].score).toBeCloseTo(1, 5);
  });

  it('returns [] when the query embedding fails', async () => {
    const store = await buildOrUpdateIndex([file('a.ts', 'export function x() {}')], {
      storePath,
      transport,
    });
    const failing: EmbedTransport = async () => ({ ok: false, json: async () => ({}) });
    expect(await searchIndex(store, 'q', { transport: failing })).toEqual([]);
  });
});
