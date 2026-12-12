// Renderer-local cache scoped to the bridge that owns the data. Failed reads
// leave the last successful snapshot available and can be retried.
export function createCapabilityResource<Scope extends object, Value>(
  fetch: (scope: Scope) => Promise<Value>
) {
  type Entry = { value?: Value; updatedAt?: number; pending?: Promise<Value> };
  const entries = new WeakMap<Scope, Entry>();
  return {
    peek(scope: Scope | undefined) {
      return scope ? entries.get(scope)?.value : undefined;
    },
    read(scope: Scope, freshForMs = 0): Promise<Value> {
      let entry = entries.get(scope);
      if (!entry) {
        entry = {};
        entries.set(scope, entry);
      }
      if (entry.pending) return entry.pending;
      if (
        entry.value !== undefined &&
        entry.updatedAt !== undefined &&
        Date.now() - entry.updatedAt < freshForMs
      ) {
        return Promise.resolve(entry.value);
      }
      const snapshot = entry;
      snapshot.pending = Promise.resolve()
        .then(() => fetch(scope))
        .then((value) => {
          snapshot.value = value;
          snapshot.updatedAt = Date.now();
          return value;
        })
        .finally(() => {
          snapshot.pending = undefined;
        });
      return snapshot.pending;
    },
    invalidate(scope: Scope, keepValue = true) {
      const value = keepValue ? entries.get(scope)?.value : undefined;
      entries.set(scope, { value });
    },
  };
}
