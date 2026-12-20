/**
 * Semantic search orchestration: chunk → embed (incremental, cached) → cosine search.
 * The indexing/search CORE takes injected files + transport + store path (testable);
 * `semanticSearch` is the Electron entry that wires the real gatherers + userData.
 *
 * OPT-IN (`NEW_CC_SEMANTIC_SEARCH=1`) — embedding a repo costs time + needs Ollama.
 */

import path from 'path';
import { chunkFile } from './chunking';
import {
  embedTexts,
  embedQuery,
  DEFAULT_EMBED_MODEL,
  type EmbedConfig,
  type EmbedTransport,
} from './embedder';
import {
  allChunks,
  contentHash,
  emptyStore,
  loadStore,
  saveStore,
  type SemanticStore,
} from './index-store';
import { topKChunks } from './similarity';
import type { RepoMapFileInput } from '../context-engine/repo-map';
import type { CodeChunk, EmbeddedChunk, SemanticHit } from './types';

const MAX_INDEX_FILES = 150;
const MAX_NEW_CHUNKS = 2000;
const EMBED_BATCH = 48;

export function semanticEnabled(): boolean {
  return process.env.NEW_CC_SEMANTIC_SEARCH === '1';
}

export interface IndexOptions {
  storePath: string;
  config?: EmbedConfig;
  transport?: EmbedTransport;
}

const updates = new Map<string, Promise<SemanticStore>>();

function matchesPrefix(saved: CodeChunk[], current: CodeChunk[]): boolean {
  return (
    saved.length <= current.length &&
    saved.every(
      (chunk, i) =>
        chunk.id === current[i].id &&
        chunk.startLine === current[i].startLine &&
        chunk.endLine === current[i].endLine &&
        chunk.text === current[i].text
    )
  );
}

/**
 * Build/update the index incrementally: only changed/new files (by content hash) are
 * re-chunked + re-embedded; a file whose embedding fails keeps its previous entry and
 * is retried next time. Returns the up-to-date store.
 */
export async function buildOrUpdateIndex(
  files: readonly RepoMapFileInput[],
  options: IndexOptions
): Promise<SemanticStore> {
  // Serialize the entire read/modify/write cycle, not just the final rename.
  const key = path.resolve(options.storePath);
  const previous = updates.get(key);
  const run = () => updateIndex(files, options);
  const update = previous ? previous.then(run, run) : run();
  updates.set(key, update);
  try {
    return await update;
  } finally {
    if (updates.get(key) === update) updates.delete(key);
  }
}

async function updateIndex(
  files: readonly RepoMapFileInput[],
  options: IndexOptions
): Promise<SemanticStore> {
  const model = options.config?.model || DEFAULT_EMBED_MODEL;
  let store = (await loadStore(options.storePath)) ?? emptyStore(model);
  if (store.model !== model) store = emptyStore(model); // model changed → vectors invalid

  const current = files.slice(0, MAX_INDEX_FILES);
  const currentPaths = new Set(current.map((f) => f.relPath));
  for (const relPath of Object.keys(store.files)) {
    if (!currentPaths.has(relPath)) delete store.files[relPath];
  }

  // Queue changed/new files' chunks within the chunk budget. Keep a persisted
  // pending prefix so files split by the budget resume instead of being marked
  // complete after only their first slice.
  const pending: Array<{
    relPath: string;
    hash: string;
    total: number;
    chunks: CodeChunk[];
    embedded: EmbeddedChunk[];
  }> = [];
  let chunkBudget = MAX_NEW_CHUNKS;
  for (const file of current) {
    const hash = contentHash(file.content);
    const existing = store.files[file.relPath];
    if (existing?.hash === hash && !existing.needsValidation) {
      // A change being indexed may have been reverted.
      delete existing.pending;
      continue;
    }
    const chunks = chunkFile(file.relPath, file.content, file.symbols);
    if (
      existing?.needsValidation &&
      existing.hash === hash &&
      existing.chunks.length === chunks.length &&
      matchesPrefix(existing.chunks, chunks)
    ) {
      delete existing.needsValidation;
      delete existing.pending;
      continue;
    }
    if (chunks.length === 0) {
      store.files[file.relPath] = { hash, chunks: [] };
      continue;
    }
    if (chunkBudget <= 0) break;
    const prefix = existing?.pending;
    const embedded =
      prefix?.hash === hash &&
      prefix.embedded.length < chunks.length &&
      matchesPrefix(prefix.embedded, chunks)
        ? prefix.embedded
        : [];
    const capped = chunks.slice(embedded.length, embedded.length + chunkBudget);
    chunkBudget -= capped.length;
    pending.push({ relPath: file.relPath, hash, total: chunks.length, chunks: capped, embedded });
  }

  // Embed all pending chunks in batches.
  const flat: Array<{ fileIdx: number; chunk: CodeChunk }> = [];
  pending.forEach((entry, fileIdx) =>
    entry.chunks.forEach((chunk) => flat.push({ fileIdx, chunk }))
  );
  const vectors: Array<number[] | null> = new Array(flat.length).fill(null);
  for (let i = 0; i < flat.length; i += EMBED_BATCH) {
    const batch = flat.slice(i, i + EMBED_BATCH);
    const result = await embedTexts(
      batch.map((b) => b.chunk.text),
      options.config,
      options.transport
    );
    if (result) result.forEach((vec, j) => (vectors[i + j] = vec));
  }

  // Commit a file only when ALL its chunks embedded (else keep old + retry later).
  const embeddedByFile = new Map<number, EmbeddedChunk[]>();
  flat.forEach((item, idx) => {
    const vec = vectors[idx];
    if (!vec) return;
    const list = embeddedByFile.get(item.fileIdx) ?? [];
    list.push({ ...item.chunk, vector: vec });
    embeddedByFile.set(item.fileIdx, list);
  });
  pending.forEach((entry, fileIdx) => {
    const embedded = embeddedByFile.get(fileIdx);
    // A failed batch can leave a gap. Never use a sparse result as a resume offset.
    if (!embedded || embedded.length !== entry.chunks.length) return;
    const combined = [...entry.embedded, ...embedded];
    if (combined.length === entry.total) {
      store.files[entry.relPath] = { hash: entry.hash, chunks: combined };
    } else {
      const previous = store.files[entry.relPath];
      store.files[entry.relPath] = {
        ...(previous ?? { hash: '', chunks: [] }),
        pending: {
          hash: entry.hash,
          embedded: combined,
        },
      };
    }
  });

  await saveStore(options.storePath, store);
  return store;
}

export async function searchIndex(
  store: SemanticStore,
  query: string,
  options: { config?: EmbedConfig; transport?: EmbedTransport; k?: number } = {}
): Promise<SemanticHit[]> {
  const vector = await embedQuery(query, options.config, options.transport);
  if (!vector) return [];
  return topKChunks(vector, allChunks(store), { k: options.k ?? 6 });
}

// ── Electron entry ────────────────────────────────────────────────────────────

/** Search the project's semantic index for `query`. Best-effort; `[]` when disabled/unavailable. */
export async function semanticSearch(
  rootPath: string,
  query: string,
  config?: EmbedConfig
): Promise<SemanticHit[]> {
  if (!semanticEnabled() || !rootPath || !query.trim()) return [];
  try {
    const { app } = await import('electron');
    const storePath = path.join(
      app.getPath('userData'),
      'semantic',
      `${contentHash(rootPath).slice(0, 16)}.json`
    );
    const { gatherRepoMapFiles } = await import('../context-engine/repo-map-source');
    const { attachTreeSitterSymbols } = await import('../context-engine/repo-map-treesitter');
    const raw = await gatherRepoMapFiles(rootPath);
    const files = await attachTreeSitterSymbols(raw);
    const store = await buildOrUpdateIndex(files, { storePath, config });
    return searchIndex(store, query, { config, k: 6 });
  } catch {
    return [];
  }
}
