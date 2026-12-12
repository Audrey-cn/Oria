/** Vector similarity for semantic retrieval (pure). */

import type { EmbeddedChunk, SemanticHit } from './types';

/** Cosine similarity of two equal-length vectors; 0 for empty/zero vectors. */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Top-K chunks by cosine similarity to the query vector, above `minScore`. At most
 * one hit per file by default — keeps results diverse instead of many chunks of the
 * same file.
 */
export function topKChunks(
  queryVector: readonly number[],
  chunks: readonly EmbeddedChunk[],
  options: { k?: number; minScore?: number; perFile?: number } = {}
): SemanticHit[] {
  const { k = 6, minScore = 0.2, perFile = 1 } = options;
  const scored: SemanticHit[] = chunks
    .map((chunk) => ({ chunk, score: cosineSimilarity(queryVector, chunk.vector) }))
    .filter((hit) => hit.score >= minScore)
    .sort((a, b) => b.score - a.score);

  const perFileCount = new Map<string, number>();
  const result: SemanticHit[] = [];
  for (const hit of scored) {
    if (result.length >= k) break;
    const used = perFileCount.get(hit.chunk.relPath) ?? 0;
    if (used >= perFile) continue;
    perFileCount.set(hit.chunk.relPath, used + 1);
    result.push(hit);
  }
  return result;
}
