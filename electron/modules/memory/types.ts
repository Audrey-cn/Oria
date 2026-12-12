/**
 * Durable cross-session memory (gap closed vs WeSight's coworkMemoryExtractor/Judge).
 *
 * `context_summaries` only compress a SINGLE session; nothing carries stable user
 * preferences, project conventions, or decisions into FUTURE sessions. This module
 * extracts such durable facts from a conversation, dedupes/upserts them into a store,
 * and injects the relevant ones back into later sessions' context — the product-level
 * analogue of the harness's own MEMORY.md.
 *
 * v3 extraction is heuristic and deliberately conservative (better to remember a few
 * high-signal facts than to pollute memory with noise); an LLM judge can be layered
 * on later as the `judge` step.
 */

export type MemoryScope = 'global' | 'project';

export type MemoryKind = 'preference' | 'convention' | 'fact' | 'decision';

export type MemorySource = 'extracted' | 'manual';

export interface MemoryItem {
  id: string;
  scope: MemoryScope;
  /** Set when scope === 'project'. */
  projectId?: string;
  kind: MemoryKind;
  /** The remembered statement, normalized to a concise single line. */
  text: string;
  source: MemorySource;
  /** 0..1 confidence/importance; drives retrieval ranking and a storage threshold. */
  salience: number;
  createdAt: number;
  updatedAt: number;
}

/** A pre-storage candidate produced by the extractor (no id/timestamps yet). */
export interface MemoryCandidate {
  kind: MemoryKind;
  text: string;
  salience: number;
}
