export type AppProtocolInvalidation = {
  kind: 'capability-state' | 'model-settings' | 'thread-data';
  sessionId?: string;
  source?: 'app-server' | 'automations' | 'mcp' | 'model-settings' | 'permissions' | 'plugins';
};

type Listener = (invalidation: AppProtocolInvalidation) => unknown;

const listeners = new Set<Listener>();
const pending = new Set<Promise<unknown>>();
let stopping = false;

// Snapshot refreshes can still be reading SQLite while the desktop is quitting.
// Stop accepting mutations first, then drain work under the normal quit deadline.
export async function stopAppProtocolInvalidations(): Promise<void> {
  stopping = true;
  listeners.clear();
  await Promise.allSettled(pending);
}

export function subscribeAppProtocolInvalidations(listener: Listener): () => void {
  if (stopping) return () => {};
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function emitCapabilityStateInvalidation(
  source: NonNullable<AppProtocolInvalidation['source']>
): void {
  emitAppProtocolInvalidation({ kind: 'capability-state', source });
}

export function emitAppProtocolInvalidation(invalidation: AppProtocolInvalidation): void {
  for (const listener of listeners) {
    try {
      const refresh = listener(invalidation);
      if (refresh instanceof Promise) {
        pending.add(refresh);
        void refresh.then(
          () => pending.delete(refresh),
          () => {
            pending.delete(refresh);
            console.warn('[AppProtocol] Snapshot refresh failed', invalidation.kind);
          }
        );
      }
    } catch {
      // Product-state observers must not interrupt the owning mutation.
    }
  }
}
