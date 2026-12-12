/**
 * JSON-file-backed durable memory store. Platform-agnostic (just a file path + an
 * injectable clock) so it is unit-testable against a temp file; the Electron
 * singleton lives in `service.ts`. A flat JSON file is adequate for v3 — memories are
 * few and low-frequency; this can move to a SQLite table later without touching the
 * pure core or callers.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { reconcileMemories } from './reconcile';
import { isKnownInternalMemoryArtifact } from './extractor';
import type { MemoryCandidate, MemoryItem, MemoryScope } from './types';

interface MemoryFile {
  version: number;
  items: MemoryItem[];
}

const MEMORY_FILE_VERSION = 3;
/** Hard cap so the store (and injected prompt) can't grow unbounded. */
const MAX_ITEMS = 500;

export class MemoryStore {
  private items: MemoryItem[] = [];

  constructor(
    private readonly filePath: string,
    private readonly clock: () => number = () => Date.now()
  ) {
    this.load();
  }

  private load(): void {
    try {
      const data = JSON.parse(fs.readFileSync(this.filePath, 'utf-8')) as MemoryFile;
      this.items = Array.isArray(data?.items) ? data.items : [];
      if ((data.version ?? 1) < MEMORY_FILE_VERSION) {
        this.items = this.items.filter(
          (item) => item.source !== 'extracted' || !isKnownInternalMemoryArtifact(item.text)
        );
        this.persist();
      }
    } catch {
      this.items = [];
    }
  }

  private persist(): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(
        this.filePath,
        JSON.stringify({ version: MEMORY_FILE_VERSION, items: this.items }, null, 2)
      );
    } catch {
      /* best-effort: memory is an enhancement, never block the run on a write error */
    }
  }

  all(): MemoryItem[] {
    return [...this.items];
  }

  /** Memories in scope for a turn: all global + the current project's, if any. */
  forContext(projectId?: string): MemoryItem[] {
    return this.items.filter(
      (item) => item.scope === 'global' || (projectId !== undefined && item.projectId === projectId)
    );
  }

  /**
   * Extract-time persistence: reconcile candidates against what's stored, insert the
   * novel ones, reinforce matched ones, and prune to the cap. Returns the inserted
   * items.
   */
  record(
    candidates: readonly MemoryCandidate[],
    scope: MemoryScope,
    projectId?: string
  ): MemoryItem[] {
    const inScope = this.forContext(scope === 'project' ? projectId : undefined).filter(
      (item) => item.scope === scope
    );
    const { insert, reinforce } = reconcileMemories(inScope, candidates);
    const now = this.clock();

    for (const { id, salience } of reinforce) {
      const item = this.items.find((m) => m.id === id);
      if (item) {
        item.salience = salience;
        item.updatedAt = now;
      }
    }

    const inserted: MemoryItem[] = insert.map((candidate) => ({
      id: randomUUID(),
      scope,
      projectId: scope === 'project' ? projectId : undefined,
      kind: candidate.kind,
      text: candidate.text,
      source: 'extracted',
      salience: candidate.salience,
      createdAt: now,
      updatedAt: now,
    }));
    this.items.push(...inserted);
    this.prune();
    this.persist();
    return inserted;
  }

  remove(id: string): boolean {
    const before = this.items.length;
    this.items = this.items.filter((item) => item.id !== id);
    const changed = this.items.length !== before;
    if (changed) this.persist();
    return changed;
  }

  /** Keep the highest-salience / most-recent items when over the cap. */
  private prune(): void {
    if (this.items.length <= MAX_ITEMS) return;
    this.items = this.items
      .slice()
      .sort((a, b) => b.salience - a.salience || b.updatedAt - a.updatedAt)
      .slice(0, MAX_ITEMS);
  }
}
