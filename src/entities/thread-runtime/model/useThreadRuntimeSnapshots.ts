import { useSyncExternalStore } from 'react';
import type {
  RendererAppProtocolEnvelope,
  RendererCapabilitySnapshot,
  RendererThreadSnapshot,
} from './types';

export interface AppProtocolSnapshotApi {
  getSnapshot: () => Promise<RendererAppProtocolEnvelope>;
  onSnapshotChanged: (listener: (snapshot: RendererAppProtocolEnvelope) => void) => () => void;
}

export type ThreadRuntimeSnapshotStatus = 'loading' | 'ready' | 'stale' | 'error' | 'unavailable';

export interface ThreadRuntimeSnapshotState {
  status: ThreadRuntimeSnapshotStatus;
  envelope?: RendererAppProtocolEnvelope;
  error?: string;
}

export interface ThreadRuntimeSnapshotStore {
  getSnapshot: () => ThreadRuntimeSnapshotState;
  subscribe: (listener: () => void) => () => void;
  retry: () => void;
}

export function acceptAppProtocolEnvelope(
  current: RendererAppProtocolEnvelope | undefined,
  candidate: RendererAppProtocolEnvelope
): RendererAppProtocolEnvelope {
  if (!current) return candidate;
  if (candidate.epoch !== current.epoch || candidate.revision <= current.revision) return current;
  return candidate;
}

export function startThreadRuntimeSnapshotSubscription(
  api: AppProtocolSnapshotApi,
  accept: (snapshot: RendererAppProtocolEnvelope) => void,
  reject: (error: unknown) => void = () => undefined
): () => void {
  let active = true;
  const handleSnapshot = (snapshot: RendererAppProtocolEnvelope) => {
    if (active) accept(snapshot);
  };
  const unsubscribe = api.onSnapshotChanged(handleSnapshot);
  void api
    .getSnapshot()
    .then(handleSnapshot)
    .catch((error) => {
      if (active) reject(error);
    });
  return () => {
    active = false;
    unsubscribe();
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createThreadRuntimeSnapshotStore(
  getApi: () => AppProtocolSnapshotApi | undefined | Promise<AppProtocolSnapshotApi | undefined>
): ThreadRuntimeSnapshotStore {
  let state: ThreadRuntimeSnapshotState = { status: 'loading' };
  let started = false;
  let attempt = 0;
  let dispose: (() => void) | undefined;
  const listeners = new Set<() => void>();

  const publish = (next: ThreadRuntimeSnapshotState) => {
    state = next;
    for (const listener of listeners) listener();
  };

  const reportError = (error: unknown) => {
    publish({
      status: state.envelope ? 'stale' : 'error',
      ...(state.envelope ? { envelope: state.envelope } : {}),
      error: errorMessage(error),
    });
  };

  const connect = (api: AppProtocolSnapshotApi | undefined) => {
    if (!api) {
      publish({ status: 'unavailable', error: 'App Protocol is unavailable.' });
      return;
    }
    dispose = startThreadRuntimeSnapshotSubscription(
      api,
      (candidate) => {
        const envelope = acceptAppProtocolEnvelope(state.envelope, candidate);
        publish({ status: 'ready', envelope });
      },
      reportError
    );
  };

  const start = () => {
    if (started) return;
    started = true;
    const currentAttempt = ++attempt;
    const api = getApi();
    if (api instanceof Promise) {
      void api
        .then((resolved) => {
          if (attempt === currentAttempt) connect(resolved);
        })
        .catch((error) => {
          if (attempt === currentAttempt) reportError(error);
        });
    } else {
      connect(api);
    }
  };

  return {
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      start();
      return () => listeners.delete(listener);
    },
    retry: () => {
      dispose?.();
      dispose = undefined;
      started = false;
      publish({
        status: state.envelope ? 'stale' : 'loading',
        ...(state.envelope ? { envelope: state.envelope } : {}),
      });
      start();
    },
  };
}

const initialServerState: ThreadRuntimeSnapshotState = { status: 'loading' };
const threadRuntimeSnapshotStore = createThreadRuntimeSnapshotStore(async () => {
  const api = typeof window === 'undefined' ? undefined : window.electronAPI;
  if (!api?.appProtocol) return undefined;
  const oriaCore = api.oriaCore;
  if (!oriaCore?.getAuthority) return api.appProtocol;
  // Shared workspace views can render without the legacy snapshot under Hermes.
  return (await oriaCore.getAuthority()) === 'legacy-dev' ? api.appProtocol : undefined;
});
const disabledThreadRuntimeSnapshotState: ThreadRuntimeSnapshotState = { status: 'unavailable' };
const disabledThreadRuntimeSnapshotStore: ThreadRuntimeSnapshotStore = {
  getSnapshot: () => disabledThreadRuntimeSnapshotState,
  subscribe: () => () => undefined,
  retry: () => undefined,
};

export function resolveThreadRuntimeSnapshotStore(
  enabled = true,
  enabledStore: ThreadRuntimeSnapshotStore = threadRuntimeSnapshotStore
) {
  return enabled ? enabledStore : disabledThreadRuntimeSnapshotStore;
}

export function useThreadRuntimeSnapshotState(enabled = true): ThreadRuntimeSnapshotState {
  const store = resolveThreadRuntimeSnapshotStore(enabled);
  return useSyncExternalStore(store.subscribe, store.getSnapshot, () =>
    enabled ? initialServerState : disabledThreadRuntimeSnapshotState
  );
}

export function useThreadRuntimeSnapshots(_refreshKey = '', enabled = true) {
  const state = useThreadRuntimeSnapshotState(enabled);
  const snapshots = state.envelope?.snapshot.threads ?? [];
  return Object.fromEntries(snapshots.map((snapshot) => [snapshot.id, snapshot]));
}

export function useThreadRuntimeSnapshot(
  threadId: string,
  enabled = true
): RendererThreadSnapshot | undefined {
  return useThreadRuntimeSnapshots('', enabled)[threadId];
}

export interface ThreadRuntimeCapabilityState {
  snapshot?: RendererCapabilitySnapshot;
  status: ThreadRuntimeSnapshotStatus;
  error?: string;
  retry: () => void;
}

export function useThreadRuntimeCapabilities(): ThreadRuntimeCapabilityState {
  const state = useThreadRuntimeSnapshotState();
  return {
    snapshot: state.envelope?.snapshot.capabilities,
    status: state.status,
    ...(state.error ? { error: state.error } : {}),
    retry: threadRuntimeSnapshotStore.retry,
  };
}
