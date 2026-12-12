/**
 * Reconcile freshly-extracted candidates against stored memories (pure): a candidate
 * that closely matches an existing item REINFORCES it (bumps salience + recency)
 * instead of inserting a near-duplicate; otherwise it is inserted. Keeps the store
 * from filling with restatements of the same preference.
 */

import { jaccard } from './similarity';
import type { MemoryCandidate, MemoryItem } from './types';

export interface ReconcileOptions {
  /** Candidates below this salience are dropped (the v3 "judge"). */
  minSalience?: number;
  /** Jaccard ≥ this against an existing item counts as a duplicate. */
  dupThreshold?: number;
}

export interface ReconcileResult {
  /** New candidates to insert. */
  insert: MemoryCandidate[];
  /** Existing items matched by a candidate — bump their salience to this value. */
  reinforce: Array<{ id: string; salience: number }>;
}

export function reconcileMemories(
  existing: readonly MemoryItem[],
  candidates: readonly MemoryCandidate[],
  options: ReconcileOptions = {}
): ReconcileResult {
  const { minSalience = 0.6, dupThreshold = 0.6 } = options;
  const insert: MemoryCandidate[] = [];
  const reinforce: ReconcileResult['reinforce'] = [];
  const usedExisting = new Set<string>();
  const insertedTexts: string[] = [];

  for (const candidate of candidates) {
    if (candidate.salience < minSalience) continue;

    // Match against existing stored items first.
    let match: MemoryItem | null = null;
    let bestSim = dupThreshold;
    for (const item of existing) {
      if (usedExisting.has(item.id)) continue;
      const sim = jaccard(candidate.text, item.text);
      if (sim >= bestSim) {
        bestSim = sim;
        match = item;
      }
    }
    if (match) {
      usedExisting.add(match.id);
      reinforce.push({
        id: match.id,
        salience: Math.min(1, Math.max(match.salience, candidate.salience) + 0.05),
      });
      continue;
    }

    // Avoid inserting two near-duplicate candidates from the same batch.
    if (insertedTexts.some((text) => jaccard(text, candidate.text) >= dupThreshold)) continue;
    insertedTexts.push(candidate.text);
    insert.push(candidate);
  }

  return { insert, reinforce };
}
