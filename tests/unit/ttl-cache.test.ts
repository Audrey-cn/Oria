import { afterEach, describe, expect, it, vi } from 'vitest';
import { TtlCache } from '@electron/modules/git-panel/ttl-cache';

afterEach(() => {
  vi.useRealTimers();
});

describe('TtlCache', () => {
  it('serves the cached value for the TTL window without re-running the load', async () => {
    vi.useFakeTimers();
    const cache = new TtlCache();
    const load = vi.fn(async () => 'value');

    const first = await cache.getOrRun('key', 10_000, load);
    const second = await cache.getOrRun('key', 10_000, load);

    expect(first).toBe('value');
    expect(second).toBe('value');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('re-runs the load once the TTL has elapsed', async () => {
    vi.useFakeTimers();
    const cache = new TtlCache();
    const load = vi.fn(async () => 'value');

    await cache.getOrRun('key', 10_000, load);
    expect(load).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(10_001);

    await cache.getOrRun('key', 10_000, load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('shares one in-flight load between concurrent callers', async () => {
    const cache = new TtlCache();
    let resolveLoad: (value: string) => void = () => {};
    const load = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveLoad = resolve;
        })
    );

    const first = cache.getOrRun('key', 10_000, load);
    const second = cache.getOrRun('key', 10_000, load);

    expect(load).toHaveBeenCalledTimes(1);
    resolveLoad('shared');
    await expect(first).resolves.toBe('shared');
    await expect(second).resolves.toBe('shared');
  });

  it('does not cache rejections so a transient failure retries', async () => {
    const cache = new TtlCache();
    const load = vi.fn(async () => {
      throw new Error('boom');
    });

    await expect(cache.getOrRun('key', 10_000, load)).rejects.toThrow('boom');
    await expect(cache.getOrRun('key', 10_000, load)).rejects.toThrow('boom');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('delete evicts the entry immediately', async () => {
    const cache = new TtlCache();
    const load = vi.fn(async () => 'value');

    await cache.getOrRun('key', 10_000, load);
    cache.delete('key');
    await cache.getOrRun('key', 10_000, load);

    expect(load).toHaveBeenCalledTimes(2);
  });
});
