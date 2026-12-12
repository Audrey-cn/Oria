import { describe, it, expect } from 'vitest';
import {
  extractMemoryCandidates,
  reconcileMemories,
  selectRelevantMemories,
  renderMemories,
  jaccard,
  type MemoryItem,
} from '@electron/modules/memory';

function mem(partial: Partial<MemoryItem> & { id: string; text: string }): MemoryItem {
  return {
    scope: 'global',
    kind: 'preference',
    source: 'extracted',
    salience: 0.8,
    createdAt: 0,
    updatedAt: 0,
    ...partial,
  };
}

describe('extractMemoryCandidates', () => {
  it('captures explicit preference directives (English)', () => {
    const out = extractMemoryCandidates([
      'From now on use pnpm instead of npm for this repo.',
      'Always run the tests before committing.',
    ]);
    expect(out.length).toBeGreaterThanOrEqual(2);
    expect(out[0].kind).toBe('preference');
    expect(out.some((c) => /pnpm/.test(c.text))).toBe(true);
    expect(out.some((c) => /tests before committing/i.test(c.text))).toBe(true);
  });

  it('captures Chinese preference and convention signals', () => {
    const out = extractMemoryCandidates(['以后都用中文回复我。', '我们项目用 vitest 做单测。']);
    expect(out.some((c) => c.kind === 'preference' && /中文/.test(c.text))).toBe(true);
    expect(out.some((c) => c.kind === 'convention' && /vitest/.test(c.text))).toBe(true);
  });

  it('ignores questions and tiny fragments', () => {
    expect(extractMemoryCandidates(['Should I use npm?', 'ok', 'thanks!'])).toEqual([]);
  });

  it('ignores known internal plan-wrapper artifacts', () => {
    expect(
      extractMemoryCandidates([
        'Do not call tools.',
        'Do not include prefaces, markdown tables, code fences, or final implementation.',
        'Do not call any other tools for this planning turn.',
      ])
    ).toEqual([]);
  });

  it('keeps a specific negative tooling preference', () => {
    const out = extractMemoryCandidates([
      "Please don't use npm; use pnpm instead.",
      "Please don't commit directly to main.",
      'Do not call tools that upload source code.',
    ]);

    expect(out.map((candidate) => candidate.text)).toEqual(
      expect.arrayContaining([
        "Please don't use npm; use pnpm instead",
        "Please don't commit directly to main",
        'Do not call tools that upload source code',
      ])
    );
  });

  it('dedupes repeated statements, keeping the strongest salience', () => {
    const out = extractMemoryCandidates(['Always use tabs.', 'always use tabs']);
    expect(out).toHaveLength(1);
  });

  it('returns candidates sorted by salience descending', () => {
    const out = extractMemoryCandidates([
      'The config is located in the root.', // fact 0.5
      'From now on, never push to main directly.', // preference 0.9
    ]);
    expect(out[0].salience).toBeGreaterThanOrEqual(out[out.length - 1].salience);
    expect(out[0].kind).toBe('preference');
  });
});

describe('reconcileMemories', () => {
  it('inserts novel candidates and drops low-salience ones', () => {
    const result = reconcileMemories(
      [],
      [
        { kind: 'preference', text: 'use pnpm not npm', salience: 0.8 },
        { kind: 'fact', text: 'something minor', salience: 0.4 },
      ]
    );
    expect(result.insert.map((c) => c.text)).toEqual(['use pnpm not npm']);
    expect(result.reinforce).toHaveLength(0);
  });

  it('reinforces an existing near-duplicate instead of inserting', () => {
    const existing = [mem({ id: 'm1', text: 'always use pnpm instead of npm', salience: 0.7 })];
    const result = reconcileMemories(existing, [
      { kind: 'preference', text: 'use pnpm instead of npm always', salience: 0.85 },
    ]);
    expect(result.insert).toHaveLength(0);
    expect(result.reinforce).toEqual([{ id: 'm1', salience: expect.any(Number) }]);
    expect(result.reinforce[0].salience).toBeGreaterThan(0.85);
  });

  it('collapses near-duplicate candidates within one batch', () => {
    const result = reconcileMemories(
      [],
      [
        { kind: 'preference', text: 'reply to me in Chinese', salience: 0.8 },
        { kind: 'preference', text: 'reply in Chinese to me', salience: 0.75 },
      ]
    );
    expect(result.insert).toHaveLength(1);
  });
});

describe('selectRelevantMemories + renderMemories', () => {
  const memories: MemoryItem[] = [
    mem({ id: 'a', text: 'use pnpm instead of npm', salience: 0.9, updatedAt: 1000 }),
    mem({ id: 'b', text: 'reply in Chinese', salience: 0.6, updatedAt: 1000 }),
    mem({
      id: 'c',
      text: 'the api lives under electron/ipc',
      kind: 'fact',
      salience: 0.5,
      updatedAt: 1000,
    }),
  ];

  it('ranks query-relevant memories higher', () => {
    const selected = selectRelevantMemories(memories, 'how do I install with pnpm', {
      now: 1000,
    });
    expect(selected[0].id).toBe('a');
  });

  it('respects the item budget', () => {
    const selected = selectRelevantMemories(memories, 'anything', { maxItems: 2, now: 1000 });
    expect(selected).toHaveLength(2);
  });

  it('falls back to salience/recency when the query does not overlap', () => {
    const selected = selectRelevantMemories(memories, 'zzzzz unrelated', { now: 1000 });
    expect(selected[0].id).toBe('a'); // highest salience
  });

  it('does not inject unrelated operational restrictions into a turn', () => {
    const selected = selectRelevantMemories(
      [...memories, mem({ id: 'op', text: 'Do not call tools', salience: 1, updatedAt: 1000 })],
      'compare the latest MacBook specifications',
      { now: 1000 }
    );

    expect(selected.some((memory) => memory.id === 'op')).toBe(false);
  });

  it('keeps legitimate and manual negative preferences for unrelated queries', () => {
    const durable = mem({
      id: 'durable-negative',
      text: 'Never use curl; use Web Fetch instead',
      salience: 1,
      updatedAt: 1000,
    });
    const manual = mem({
      id: 'manual-negative',
      text: 'Do not call tools',
      source: 'manual',
      salience: 0.9,
      updatedAt: 1000,
    });

    expect(
      selectRelevantMemories([durable, manual], 'an unrelated question', { now: 1000 })
    ).toEqual([durable, manual]);
  });

  it('retains a legitimate negative tooling preference', () => {
    const preference = mem({
      id: 'negative-preference',
      text: "Please don't use npm; use pnpm instead",
      salience: 0.9,
      updatedAt: 1000,
    });
    const selected = selectRelevantMemories([preference], 'install dependencies with pnpm', {
      now: 1000,
    });

    expect(selected).toEqual([preference]);
  });

  it('renders a compact block with kinds, empty when none', () => {
    const block = renderMemories(memories.slice(0, 2));
    expect(block).toContain('Remembered context');
    expect(block).toContain('(preference) use pnpm instead of npm');
    expect(renderMemories([])).toBe('');
  });
});

describe('jaccard', () => {
  it('scores identical text 1 and disjoint text 0', () => {
    expect(jaccard('use pnpm', 'use pnpm')).toBe(1);
    expect(jaccard('use pnpm', 'reply chinese')).toBe(0);
  });

  it('uses CJK bigrams so distinct Chinese phrases do not falsely overlap', () => {
    // Single-char tokens would share 用/我 etc.; bigrams keep distinct phrases apart.
    expect(jaccard('用中文回复', '安装依赖包')).toBe(0);
    // A shared phrase still registers similarity.
    expect(jaccard('总是用中文回复我', '用中文回复我')).toBeGreaterThan(0.5);
  });
});
