// Deliberately an allowlist: a new or mutating RPC always gets its own dispatch.
const READ_ONLY_METHODS: ReadonlySet<string> = new Set([
  'session.list',
  'model.options',
  'profile.list',
  'projects.list',
  'toolsets.list',
  'skills.list',
  'mcp.list',
  'cron.list',
  // The current Gateway names these two read-only endpoints differently.
  'profiles.list',
  'newcc.profiles.catalog',
  'newcc.profiles.active.get',
  'projects.tree',
]);

/** JSON wire semantics, with object keys sorted recursively (array order matters). */
export function stableJsonStringify(params: Record<string, unknown>): string {
  return JSON.stringify(params, (_key, value: unknown) => {
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      const record = value as Record<string, unknown>;
      return Object.fromEntries(
        Object.keys(record)
          .sort()
          .map((key) => [key, record[key]])
      );
    }
    return value;
  });
}

/** Coalesce only pending reads; settled results are never cached. */
export class InFlightRpcDeduper {
  private readonly inFlight = new Map<string, Promise<unknown>>();

  // Intentionally not async: all coalesced callers receive the same Promise.
  run<T>(method: string, params: Record<string, unknown>, dispatch: () => Promise<T>): Promise<T> {
    try {
      if (!READ_ONLY_METHODS.has(method)) {
        // Do not serve a snapshot from before a profile write to a caller
        // refreshing the catalog afterwards. Never coalesce the write itself.
        if (
          /^(?:newcc\.)?profiles\.(?:active\.set|create|configure|rename|delete|import|set_asset|soul\.set)$/.test(
            method
          )
        ) {
          this.clear();
          return dispatch().finally(() => this.clear());
        }
        return dispatch();
      }
      const key = `${method}\0${stableJsonStringify(params)}`;
      const existing = this.inFlight.get(key);
      if (existing) return existing as Promise<T>;

      const pending = dispatch().finally(() => {
        // An old connection may settle after clear() and a new request's start.
        if (this.inFlight.get(key) === pending) this.inFlight.delete(key);
      });
      this.inFlight.set(key, pending);
      return pending;
    } catch (error) {
      return Promise.reject(error);
    }
  }

  /** Detach an old runtime generation; its requests still settle for their callers. */
  clear(): void {
    this.inFlight.clear();
  }
}
