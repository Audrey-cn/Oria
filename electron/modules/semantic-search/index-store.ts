/**
 * Persistent semantic index (JSON). Embeddings are keyed per file by a content hash
 * so re-indexing only re-embeds changed files (incremental). Resets if the embedding
 * model changes (vectors aren't comparable across models).
 */

import { mkdir, readFile, writeFile } from 'fs/promises';
import path from 'path';
import { createHash } from 'crypto';
import type { EmbeddedChunk } from './types';

export interface FileIndexEntry {
  hash: string;
  chunks: EmbeddedChunk[];
  pending?: {
    hash: string;
    embedded: EmbeddedChunk[];
  };
}

export interface SemanticStore {
  version: number;
  model: string;
  files: Record<string, FileIndexEntry>;
}

// Version 1 could mark a budget-limited prefix as a complete file.
export const STORE_VERSION = 2;

export function contentHash(content: string): string {
  return createHash('sha1').update(content).digest('hex');
}

export function emptyStore(model: string): SemanticStore {
  return { version: STORE_VERSION, model, files: {} };
}

export async function loadStore(filePath: string): Promise<SemanticStore | null> {
  try {
    const data = JSON.parse(await readFile(filePath, 'utf8')) as SemanticStore;
    if (data?.version !== STORE_VERSION || typeof data.files !== 'object') return null;
    return data;
  } catch {
    return null;
  }
}

export async function saveStore(filePath: string, store: SemanticStore): Promise<void> {
  try {
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, JSON.stringify(store));
  } catch {
    /* best-effort: a cache write failure must not break search */
  }
}

/** All embedded chunks across the store, flattened. */
export function allChunks(store: SemanticStore): EmbeddedChunk[] {
  return Object.values(store.files).flatMap((entry) => entry.chunks);
}
