import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { buildOrUpdateIndex, searchIndex } from '@electron/modules/semantic-search/service';
import { loadStore, saveStore } from '@electron/modules/semantic-search/index-store';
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

function functions(relPath: string, count: number): RepoMapFileInput {
  const symbols = Array.from({ length: count }, (_, i) => ({
    kind: 'function' as const,
    line: i + 1,
    name: `f${i}`,
    signature: `export function f${i}() { return ${i}; }`,
  }));
  return { relPath, content: symbols.map((s) => s.signature).join('\n'), symbols };
}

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
    const files = Array.from({ length: 100 }, (_, i) => functions(`f${i}.ts`, 21));
    await buildOrUpdateIndex(files, { storePath, transport });
    expect(embedCalls.flat()).toHaveLength(2000);

    embedCalls = [];
    const second = await buildOrUpdateIndex(files, { storePath, transport });
    const ids = Object.values(second.files).flatMap((entry) => entry.chunks.map((c) => c.id));
    expect(ids).toHaveLength(2100);
    expect(new Set(ids).size).toBe(2100);
    expect(second.files['f95.ts'].chunks).toHaveLength(21);
    expect(embedCalls.flat()).toHaveLength(100);

    embedCalls = [];
    await buildOrUpdateIndex(files, { storePath, transport });
    expect(embedCalls.flat()).toHaveLength(0);
  });

  it('discards the pending prefix when a change is reverted', async () => {
    const original = [functions('a.ts', 1)];
    const previous = await buildOrUpdateIndex(original, { storePath, transport });
    const partial = await buildOrUpdateIndex([functions('a.ts', 2001)], { storePath, transport });
    expect(partial.files['a.ts'].chunks).toEqual(previous.files['a.ts'].chunks);
    expect(partial.files['a.ts'].pending?.embedded).toHaveLength(2000);
    embedCalls = [];
    const reverted = await buildOrUpdateIndex(original, { storePath, transport });
    expect(reverted.files).toEqual(previous.files);
    expect(embedCalls).toHaveLength(0);
  });

  it('restarts a partial file if symbol boundaries change without a content change', async () => {
    const input = functions('a.ts', 2001);
    await buildOrUpdateIndex([input], { storePath, transport });
    const updated = await buildOrUpdateIndex([file(input.relPath, input.content)], {
      storePath,
      transport,
    });
    const entry = updated.files['a.ts'];
    expect(entry.pending).toBeUndefined();
    expect(entry.chunks[0].endLine).toBe(50);
    expect(entry.chunks.at(-1)?.endLine).toBe(2001);
  });

  it('keeps the previous file on a failed middle batch and retries without holes', async () => {
    const previous = await buildOrUpdateIndex([functions('a.ts', 1)], { storePath, transport });
    const files = [functions('a.ts', 100)];
    let batch = 0;
    const interrupted = await buildOrUpdateIndex(files, {
      storePath,
      transport: (url, body) =>
        ++batch === 2 ? Promise.reject(new Error('offline')) : transport(url, body),
    });
    expect(interrupted.files['a.ts'].chunks).toEqual(previous.files['a.ts'].chunks);
    const retried = await buildOrUpdateIndex(files, { storePath, transport });
    expect(retried.files['a.ts'].chunks.map((chunk) => chunk.startLine)).toEqual(
      Array.from({ length: 100 }, (_, i) => i + 1)
    );
  });

  it('repairs a legacy cache with a complete hash and only a prefix of the file', async () => {
    const files = [functions('a.ts', 21)];
    const legacy = await buildOrUpdateIndex(files, { storePath, transport });
    legacy.version = 1;
    legacy.files['a.ts'].chunks.length = 5;
    await saveStore(storePath, legacy);
    const repaired = await buildOrUpdateIndex(files, { storePath, transport });
    expect(repaired.files['a.ts'].chunks).toHaveLength(21);
  });

  it('keeps legacy results offline and revalidates each file before trusting its hash', async () => {
    const files = [functions('a.ts', 4), functions('b.ts', 21)];
    const legacy = await buildOrUpdateIndex(files, { storePath, transport });
    legacy.version = 1;
    legacy.files['b.ts'].chunks.length = 5;
    await saveStore(storePath, legacy);

    const offline = await buildOrUpdateIndex(files, {
      storePath,
      transport: async () => {
        throw new Error('offline');
      },
    });
    expect(offline.files['a.ts']?.chunks).toEqual(legacy.files['a.ts'].chunks);
    expect(offline.files['b.ts']?.chunks).toEqual(legacy.files['b.ts'].chunks);
    expect(await loadStore(storePath)).toEqual(offline);

    embedCalls = [];
    const recovered = await buildOrUpdateIndex(files, { storePath, transport });
    expect(recovered.files['b.ts'].chunks).toHaveLength(21);
    expect(embedCalls.flat().length).toBeGreaterThan(0);
    expect(embedCalls.flat().every((text) => text.startsWith('b.ts'))).toBe(true);
  });

  it('checks legacy boundaries even when the number of chunks matches', async () => {
    const files = [functions('a.ts', 4)];
    const legacy = await buildOrUpdateIndex(files, { storePath, transport });
    legacy.version = 1;
    legacy.files['a.ts'].chunks[2].endLine = 4;
    await saveStore(storePath, legacy);
    const repaired = await buildOrUpdateIndex(files, { storePath, transport });
    expect(repaired.files['a.ts'].chunks[2].endLine).toBe(3);
  });

  it('never serves legacy vectors from another model during an outage', async () => {
    const files = [functions('a.ts', 4)];
    const legacy = await buildOrUpdateIndex(files, { storePath, transport });
    legacy.version = 1;
    await saveStore(storePath, legacy);
    const updated = await buildOrUpdateIndex(files, {
      storePath,
      config: { model: 'another-model' },
      transport: async () => {
        throw new Error('offline');
      },
    });
    expect(updated.files).toEqual({});
  });

  it('serializes overlapping passes for one store without blocking other stores', async () => {
    const files = [functions('large.ts', 4001)];
    await buildOrUpdateIndex(files, { storePath, transport });
    embedCalls = [];
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const delayed = buildOrUpdateIndex(files, {
      storePath,
      transport: async (url, body) => {
        started.resolve();
        await release.promise;
        return transport(url, body);
      },
    });
    await started.promise;
    const next = buildOrUpdateIndex(files, { storePath, transport });
    const last = buildOrUpdateIndex(files, { storePath, transport });
    try {
      const other = await buildOrUpdateIndex([functions('other.ts', 1)], {
        storePath: path.join(dir, 'other.json'),
        transport,
      });
      expect(other.files['other.ts'].chunks).toHaveLength(1);
    } finally {
      release.resolve();
      await Promise.all([delayed, next, last]);
    }
    const entry = (await loadStore(storePath))?.files['large.ts'];
    expect(entry?.chunks).toHaveLength(4001);
    expect(entry?.pending).toBeUndefined();
    expect(embedCalls.flat().filter((text) => text.startsWith('large.ts'))).toHaveLength(2001);
  });

  it('publishes a new file instead of overwriting the previous snapshot in place', async () => {
    const original = await buildOrUpdateIndex([functions('a.ts', 1)], { storePath, transport });
    const snapshot = path.join(dir, 'snapshot.json');
    fs.linkSync(storePath, snapshot);
    const updated = await buildOrUpdateIndex([functions('a.ts', 2)], { storePath, transport });
    expect(await loadStore(snapshot)).toEqual(original);
    expect(await loadStore(storePath)).toEqual(updated);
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
