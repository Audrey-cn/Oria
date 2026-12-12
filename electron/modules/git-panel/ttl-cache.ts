// TTL cache for git-panel read-only queries. The environment summary panel
// polls getSummary/listBranches every 2s and shipInfo every 30s; without a
// cache every poll re-runs binaries (and, for shipInfo, hits the GitHub API
// through two `gh` invocations). The cache shells live in the service layer so
// the pure, runner-injectable review* functions in git-review-ops.ts stay
// untouched.

interface TtlCacheEntry {
  value: unknown;
  expiresAt: number;
  pending: Promise<unknown> | null;
}

export class TtlCache {
  private readonly entries = new Map<string, TtlCacheEntry>();

  // Returns the cached value for `key` while it is still fresh; otherwise runs
  // `load`, caches the fulfilled value for `ttlMs`, and returns it. Concurrent
  // calls for the same key share one in-flight load. Rejections are not cached,
  // so a transient failure (e.g. `gh` flaking) retries on the next call — a
  // cached error would read as a fake "loaded" state.
  getOrRun<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
    const entry = this.entries.get(key);

    if (entry) {
      if (entry.pending) return entry.pending as Promise<T>;
      if (Date.now() < entry.expiresAt) return Promise.resolve(entry.value as T);
    }

    const pending = load().then(
      (value) => {
        if (this.entries.get(key)?.pending === pending) {
          this.entries.set(key, { value, expiresAt: Date.now() + ttlMs, pending: null });
        }
        return value;
      },
      (error: unknown) => {
        if (this.entries.get(key)?.pending === pending) this.entries.delete(key);
        throw error;
      }
    );
    this.entries.set(key, { value: undefined, expiresAt: 0, pending });
    return pending;
  }

  delete(key: string): void {
    this.entries.delete(key);
  }
}
