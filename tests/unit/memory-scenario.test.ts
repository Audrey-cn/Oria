/**
 * Scenario verification: a durable preference stated in one "session" is remembered
 * and surfaced in a later one. Exercises extractor → store → retrieval → render with
 * a real temp-file store (the same pieces the agent-bridge wiring uses).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { extractMemoryCandidates } from '@electron/modules/memory/extractor';
import { selectRelevantMemories, renderMemories } from '@electron/modules/memory/retrieval';
import { MemoryStore } from '@electron/modules/memory/store';

let dir: string;
let file: string;
let now: number;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-scn-'));
  file = path.join(dir, 'memories.json');
  now = 1_000_000;
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('durable memory scenario', () => {
  it('remembers a Chinese-reply preference across sessions', () => {
    // Session 1: user states a durable preference.
    const session1Store = new MemoryStore(file, () => now);
    const candidates = extractMemoryCandidates(['以后都用中文回复我，不要用英文。']);
    expect(candidates.length).toBeGreaterThan(0);
    session1Store.record(candidates, 'project', '/proj/demo');

    // Session 2: a brand-new store reads the persisted memory from disk.
    now += 60_000;
    const session2Store = new MemoryStore(file, () => now);
    const inScope = session2Store.forContext('/proj/demo');
    const selected = selectRelevantMemories(inScope, 'help me write a function', { now });
    const block = renderMemories(selected);

    expect(block).toContain('Remembered context');
    expect(block).toMatch(/中文/);
  });

  it('remembers a tooling convention and surfaces it on a related query', () => {
    const store = new MemoryStore(file, () => now);
    store.record(
      extractMemoryCandidates(['From now on always use pnpm instead of npm in this repo.']),
      'project',
      '/proj/demo'
    );

    const selected = selectRelevantMemories(
      store.forContext('/proj/demo'),
      'how do I install deps with pnpm',
      {
        now,
      }
    );
    expect(renderMemories(selected)).toMatch(/pnpm/);
  });

  it('does not remember idle chit-chat', () => {
    const store = new MemoryStore(file, () => now);
    const inserted = store.record(
      extractMemoryCandidates(['thanks, that works!', 'ok cool']),
      'global'
    );
    expect(inserted).toHaveLength(0);
    expect(store.all()).toHaveLength(0);
  });

  it('migrates known plan artifacts out of a legacy memory file', () => {
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        items: [
          {
            id: 'transient',
            scope: 'global',
            kind: 'preference',
            text: 'Do not call tools',
            source: 'extracted',
            salience: 0.8,
            createdAt: now,
            updatedAt: now,
          },
          {
            id: 'manual',
            scope: 'global',
            kind: 'preference',
            text: 'Do not call tools',
            source: 'manual',
            salience: 0.8,
            createdAt: now,
            updatedAt: now,
          },
          {
            id: 'negative-preference',
            scope: 'global',
            kind: 'preference',
            text: "Please don't use npm; use pnpm instead",
            source: 'extracted',
            salience: 0.8,
            createdAt: now,
            updatedAt: now,
          },
          {
            id: 'durable',
            scope: 'global',
            kind: 'preference',
            text: 'Always run the tests before committing',
            source: 'extracted',
            salience: 0.9,
            createdAt: now,
            updatedAt: now,
          },
        ],
      })
    );

    const store = new MemoryStore(file, () => now);

    expect(store.all().map((item) => item.id)).toEqual([
      'manual',
      'negative-preference',
      'durable',
    ]);
    expect(JSON.parse(fs.readFileSync(file, 'utf-8')).version).toBe(3);
  });
});
