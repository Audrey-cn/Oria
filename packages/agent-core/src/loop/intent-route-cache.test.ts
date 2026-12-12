import { describe, expect, it, vi } from 'vitest';
import { IntentRouteCache, normalizeIntentFingerprint } from './intent-route-cache';
import type { IntentRouteDecision } from './intent-route-cache';

const route = (): IntentRouteDecision => ({
  targetSlot: 'workbench',
  recommendedSkills: ['review'],
  rpeContractHint: 'review-code',
});

function deferred() {
  let resolve!: (value: IntentRouteDecision) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<IntentRouteDecision>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe('normalizeIntentFingerprint', () => {
  it('normalizes case, whitespace, Unicode width and punctuation deterministically', () => {
    const key = normalizeIntentFingerprint({ text: '  REVIEW,\n My\tCode!!! ' });
    expect(key).not.toBeNull();
    expect(key).toBe(normalizeIntentFingerprint({ text: 'review my code' }));
    expect(key).toBe(normalizeIntentFingerprint({ text: 'ＲＥＶＩＥＷ my code。' }));
    expect(normalizeIntentFingerprint({ text: '检查，代码！' })).toBe(
      normalizeIntentFingerprint({ text: '检查 代码' })
    );
  });

  it('separates workspace modes and attachment presence', () => {
    const input = { text: 'review code' };
    const key = normalizeIntentFingerprint(input);
    expect(key).toBe(normalizeIntentFingerprint({ ...input, hasAttachments: false }));
    expect(key).not.toBe(normalizeIntentFingerprint({ ...input, hasAttachments: true }));
    expect(key).not.toBe(normalizeIntentFingerprint({ ...input, workspaceMode: 'workbench' }));
    expect(normalizeIntentFingerprint({ ...input, workspaceMode: 'a:b' })).not.toBe(
      normalizeIntentFingerprint({ text: 'b review code', workspaceMode: 'a' })
    );
  });

  it('bypasses empty and overlong input before normalization', () => {
    for (const text of ['', ' \n\t ', '!!!', 'x'.repeat(241), ' '.repeat(241)]) {
      expect(normalizeIntentFingerprint({ text })).toBeNull();
    }
    expect(normalizeIntentFingerprint({ text: 'x'.repeat(240) })).not.toBeNull();
  });

  it.each([
    '```ts\nlet x = 1\n```',
    'const x = 1',
    'x = 3',
    'console.log("hello")',
    'def hello():\n  pass',
    '{"status": 500}',
    'a => a + 1',
    '<div>Hello</div>',
    'Traceback: failed',
    'TypeError: undefined',
    '    at run (app.ts:4:1)',
    '[ERROR] failed to connect',
    '2026-12-04T10:11:12 connection closed',
    '$ npm test',
    'ｃｏｎｓｔ x ＝ 1',
  ])('bypasses code/log-like input: %s', (text) => {
    expect(normalizeIntentFingerprint({ text })).toBeNull();
  });

  it('retains meaningful symbols and accepts ordinary short intents', () => {
    expect(normalizeIntentFingerprint({ text: 'Explain C++' })).not.toBe(
      normalizeIntentFingerprint({ text: 'Explain C' })
    );
    expect(normalizeIntentFingerprint({ text: 'Please review my code.' })).not.toBeNull();
  });
});

describe('IntentRouteCache', () => {
  it('counts hits and misses, and stores routing fields only', () => {
    const cache = new IntentRouteCache();
    expect(cache.get('a')).toBeUndefined();
    cache.set('a', { ...route(), answer: 'never cache this' } as IntentRouteDecision);
    expect(cache.get('a')).toEqual(route());
    expect(cache.stats()).toEqual({ hits: 1, misses: 1, coalesced: 0, entries: 1 });
  });

  it('isolates stored decisions from caller mutation', () => {
    const cache = new IntentRouteCache();
    const decision = route();
    cache.set('a', decision);
    decision.recommendedSkills.push('other');
    cache.get('a')!.recommendedSkills.push('another');
    expect(cache.get('a')).toEqual(route());
  });

  it('expires exactly at TTL without extending it on reads', () => {
    let now = 0;
    const cache = new IntentRouteCache({ ttlMs: 10, now: () => now });
    cache.set('a', route());
    now = 9;
    expect(cache.get('a')).toEqual(route());
    now = 10;
    expect(cache.get('a')).toBeUndefined();
    expect(cache.stats()).toEqual({ hits: 1, misses: 1, coalesced: 0, entries: 0 });
  });

  it('defaults to a 24-hour TTL', () => {
    let now = 0;
    const cache = new IntentRouteCache({ now: () => now });
    cache.set('a', route());
    now = 24 * 60 * 60 * 1000 - 1;
    expect(cache.get('a')).toEqual(route());
    now++;
    expect(cache.get('a')).toBeUndefined();
  });

  it('coalesces three concurrent calls into the same promise and one fetch', async () => {
    const cache = new IntentRouteCache();
    const task = deferred();
    const fetcher = vi.fn(() => task.promise);
    const a = cache.resolve('a', fetcher);
    const b = cache.resolve('a', fetcher);
    const c = cache.resolve('a', fetcher);
    expect(a).toBe(b);
    expect(b).toBe(c);
    await Promise.resolve();
    expect(fetcher).toHaveBeenCalledTimes(1);
    task.resolve(route());
    expect(await Promise.all([a, b, c])).toEqual([route(), route(), route()]);
    expect(await cache.resolve('a', fetcher)).toEqual(route());
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(cache.stats()).toEqual({ hits: 1, misses: 1, coalesced: 2, entries: 1 });
  });

  it('shares failures, removes failed flights, and permits retry', async () => {
    const cache = new IntentRouteCache();
    const task = deferred();
    const fetcher = vi.fn(() => task.promise);
    const a = cache.resolve('a', fetcher);
    const b = cache.resolve('a', fetcher);
    const failure = new Error('router unavailable');
    const checked = expect(Promise.all([a, b])).rejects.toBe(failure);
    task.reject(failure);
    await checked;
    expect(cache.stats().entries).toBe(0);
    expect(await cache.resolve('a', async () => route())).toEqual(route());
    expect(cache.stats()).toEqual({ hits: 0, misses: 2, coalesced: 1, entries: 1 });
  });

  it('handles synchronous fetcher throws and keeps different keys independent', async () => {
    const cache = new IntentRouteCache();
    await expect(
      cache.resolve('a', () => {
        throw new Error('sync');
      })
    ).rejects.toThrow('sync');
    const fetcher = vi.fn(async () => route());
    await Promise.all([cache.resolve('a', fetcher), cache.resolve('b', fetcher)]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('refreshes expired routes through a new single flight', async () => {
    let now = 0;
    const cache = new IntentRouteCache({ ttlMs: 10, now: () => now });
    const fetcher = vi.fn(async () => route());
    await cache.resolve('a', fetcher);
    now = 10;
    await Promise.all([cache.resolve('a', fetcher), cache.resolve('a', fetcher)]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(cache.stats()).toEqual({ hits: 0, misses: 2, coalesced: 1, entries: 1 });
  });

  it('evicts the least recently used entry and refreshes recency on set', () => {
    const cache = new IntentRouteCache({ maxEntries: 2 });
    cache.set('a', route());
    cache.set('b', route());
    cache.get('a');
    cache.set('c', route());
    expect(cache.get('b')).toBeUndefined();
    cache.set('a', route());
    cache.set('d', route());
    expect(cache.get('c')).toBeUndefined();
    expect(cache.get('a')).toEqual(route());
    expect(cache.stats()).toEqual({ hits: 2, misses: 2, coalesced: 0, entries: 2 });
  });

  it('defaults to a maximum of 256 entries', () => {
    const cache = new IntentRouteCache();
    for (let i = 0; i < 257; i++) cache.set(String(i), route());
    expect(cache.stats().entries).toBe(256);
    expect(cache.get('0')).toBeUndefined();
    expect(cache.get('256')).toEqual(route());
  });

  it('prunes expired entries for accurate stats and before eviction', () => {
    let now = 0;
    const cache = new IntentRouteCache({ maxEntries: 2, ttlMs: 10, now: () => now });
    cache.set('a', route());
    now = 5;
    cache.set('b', route());
    cache.get('a');
    now = 10;
    cache.set('c', route());
    expect(cache.get('b')).toEqual(route());
    now = 20;
    expect(cache.stats()).toEqual({ hits: 2, misses: 0, coalesced: 0, entries: 0 });
  });

  it('invalidates entries and clears without resetting counters', () => {
    const cache = new IntentRouteCache();
    cache.set('a', route());
    cache.set('b', route());
    cache.invalidate('a');
    expect(cache.get('a')).toBeUndefined();
    expect(cache.get('b')).toEqual(route());
    cache.clear();
    expect(cache.stats()).toEqual({ hits: 1, misses: 1, coalesced: 0, entries: 0 });
  });

  it.each(['invalidate', 'clear'] as const)(
    '%s prevents stale flight repopulation',
    async (action) => {
      const cache = new IntentRouteCache();
      const task = deferred();
      const fetcher = vi.fn(() => task.promise);
      const a = cache.resolve('a', fetcher);
      if (action === 'clear') cache.clear();
      else cache.invalidate('a');
      expect(cache.resolve('a', fetcher)).toBe(a);
      task.resolve(route());
      await a;
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(cache.get('a')).toBeUndefined();
    }
  );

  it('keeps an explicit set when an older flight completes', async () => {
    const cache = new IntentRouteCache();
    const task = deferred();
    const pending = cache.resolve('a', () => task.promise);
    const newer = { targetSlot: 'companion', recommendedSkills: [] };
    cache.set('a', newer);
    expect(await cache.resolve('a', async () => route())).toEqual(newer);
    task.resolve(route());
    await pending;
    expect(cache.get('a')).toEqual(newer);
  });

  it.each([{ maxEntries: 0 }, { ttlMs: 0 }])('supports disabled storage: %o', async (options) => {
    const cache = new IntentRouteCache(options);
    const fetcher = vi.fn(async () => route());
    await Promise.all([cache.resolve('a', fetcher), cache.resolve('a', fetcher)]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(cache.stats().entries).toBe(0);
  });

  it.each([
    { maxEntries: -1 },
    { maxEntries: 1.5 },
    { maxEntries: Infinity },
    { maxEntries: NaN },
    { ttlMs: -1 },
    { ttlMs: Infinity },
    { ttlMs: NaN },
  ])('rejects invalid bounds: %o', (options) => {
    expect(() => new IntentRouteCache(options)).toThrow(RangeError);
  });
});
