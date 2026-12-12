/**
 * Select and render the memories relevant to the current turn (pure). Ranks by
 * salience, keyword overlap with the current query (prompt + focus files), and
 * recency, then keeps the top items within a count + character budget so injected
 * memory stays small.
 *
 * Also groups durable memories into Knowledge Items that carry conversation/note
 * provenance, so every injected fact can be traced back to where it was learned.
 */

import { overlapWithQuery, tokenize } from './similarity';
import { isKnownInternalMemoryArtifact } from './extractor';
import type { MemoryItem, MemoryKind } from './types';

export interface RetrievalOptions {
  maxItems?: number;
  maxChars?: number;
  /** Epoch ms; injected for deterministic tests. */
  now?: number;
}

const DAY_MS = 86_400_000;

function memoryScore(memory: MemoryItem, queryTokens: ReadonlySet<string>, now: number): number {
  const overlap = overlapWithQuery(memory.text, queryTokens);
  const ageDays = Math.max(0, (now - memory.updatedAt) / DAY_MS);
  const recency = 1 / (1 + ageDays / 30); // ~half-weight after a month
  return memory.salience * 0.5 + overlap * 0.4 + recency * 0.1;
}

export function selectRelevantMemories(
  memories: readonly MemoryItem[],
  query: string,
  options: RetrievalOptions = {}
): MemoryItem[] {
  const { maxItems = 8, maxChars = 1200, now = Date.now() } = options;
  const queryTokens = new Set(tokenize(query));

  const ranked = memories
    .map((memory) => ({ memory, score: memoryScore(memory, queryTokens, now) }))
    .filter(
      ({ memory }) => memory.source !== 'extracted' || !isKnownInternalMemoryArtifact(memory.text)
    )
    .sort((a, b) => b.score - a.score);

  const selected: MemoryItem[] = [];
  let chars = 0;
  for (const { memory } of ranked) {
    if (selected.length >= maxItems) break;
    if (selected.length > 0 && chars + memory.text.length > maxChars) break;
    selected.push(memory);
    chars += memory.text.length;
  }
  return selected;
}

/** Render selected memories as a compact prompt block. Empty string when none. */
export function renderMemories(memories: readonly MemoryItem[]): string {
  if (memories.length === 0) return '';
  const lines = memories.map((memory) => `- (${memory.kind}) ${memory.text}`);
  return [
    'Remembered context (durable notes from earlier sessions — apply when relevant, but defer to the current request):',
    'Remembered notes are not evidence that a capability is unavailable; use current instructions and observed tool results to determine availability.',
    ...lines,
  ].join('\n');
}

/** Optional provenance/category metadata carried by richer memory records. */
export interface KnowledgeMemoryMetadata {
  /** Explicit grouping label; takes precedence over category/tags. */
  topic?: string;
  category?: string;
  tags?: readonly string[];
  sourceConversationIds?: readonly string[];
  sourceNoteIds?: readonly string[];
}

export type MemoryItemWithProvenance = MemoryItem & KnowledgeMemoryMetadata;

export interface KnowledgeItemFact {
  memoryId: string;
  kind: MemoryKind;
  text: string;
  salience: number;
  /** Composite salience + query-overlap + recency score (0..1). */
  score: number;
  sourceConversationIds: string[];
  sourceNoteIds: string[];
}

export interface KnowledgeItem {
  id: string;
  topic: string;
  title: string;
  /** Deduplicated fact lines, most relevant first. */
  summary: string;
  kind: MemoryKind | 'mixed';
  facts: KnowledgeItemFact[];
  memoryIds: string[];
  tags: string[];
  /** Deduplicated provenance aggregated across the grouped facts. */
  sourceConversationIds: string[];
  sourceNoteIds: string[];
  /** Highest fact score, used to rank Knowledge Items. */
  relevanceScore: number;
}

function normalizeTextList(value: readonly string[] | undefined): string[] {
  return [...new Set((value ?? []).map((item) => item.trim()).filter(Boolean))];
}

/**
 * Group related memories into Knowledge Items by topic/category/tag (falling back
 * to kind), keeping per-fact and aggregated conversation/note provenance.
 */
export function buildKnowledgeItemsWithProvenance(
  memories: readonly MemoryItemWithProvenance[],
  query = ''
): KnowledgeItem[] {
  const now = Date.now();
  const queryTokens = new Set(tokenize(query));

  interface Group {
    topic: string;
    facts: KnowledgeItemFact[];
    tags: Set<string>;
    conversationIds: Set<string>;
    noteIds: Set<string>;
    kinds: Set<MemoryKind>;
  }

  const groups = new Map<string, Group>();
  for (const memory of memories) {
    if (memory.source === 'extracted' && isKnownInternalMemoryArtifact(memory.text)) continue;

    const tags = normalizeTextList(memory.tags);
    const topic = (memory.topic ?? memory.category ?? tags[0] ?? memory.kind).trim() || memory.kind;
    const key = topic.toLowerCase();

    let group = groups.get(key);
    if (!group) {
      group = {
        topic,
        facts: [],
        tags: new Set(),
        conversationIds: new Set(),
        noteIds: new Set(),
        kinds: new Set(),
      };
      groups.set(key, group);
    }

    const sourceConversationIds = normalizeTextList(memory.sourceConversationIds);
    const sourceNoteIds = normalizeTextList(memory.sourceNoteIds);
    for (const tag of tags) group.tags.add(tag);
    for (const id of sourceConversationIds) group.conversationIds.add(id);
    for (const id of sourceNoteIds) group.noteIds.add(id);
    group.kinds.add(memory.kind);
    group.facts.push({
      memoryId: memory.id,
      kind: memory.kind,
      text: memory.text,
      salience: memory.salience,
      score: memoryScore(memory, queryTokens, now),
      sourceConversationIds,
      sourceNoteIds,
    });
  }

  const items: KnowledgeItem[] = [];
  for (const [key, group] of groups) {
    const facts = group.facts.sort((a, b) => b.score - a.score);
    const seenTexts = new Set<string>();
    const lines: string[] = [];
    for (const fact of facts) {
      const normalized = fact.text.trim().replace(/\s+/g, ' ').toLowerCase();
      if (seenTexts.has(normalized)) continue;
      seenTexts.add(normalized);
      lines.push(`- ${fact.text.trim()}`);
    }

    items.push({
      id: `knowledge:${key}`,
      topic: group.topic,
      title: group.topic,
      summary: lines.join('\n'),
      kind: group.kinds.size === 1 ? facts[0].kind : 'mixed',
      facts,
      memoryIds: facts.map((fact) => fact.memoryId),
      tags: [...group.tags].sort(),
      sourceConversationIds: [...group.conversationIds].sort(),
      sourceNoteIds: [...group.noteIds].sort(),
      relevanceScore: facts[0]?.score ?? 0,
    });
  }

  return items.sort(
    (a, b) => b.relevanceScore - a.relevanceScore || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}
