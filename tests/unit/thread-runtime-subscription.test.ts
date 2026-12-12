import { describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { RendererAppProtocolEnvelope } from '../../src/entities/thread-runtime';
import {
  acceptAppProtocolEnvelope,
  createThreadRuntimeSnapshotStore,
  resolveThreadRuntimeSnapshotStore,
  startThreadRuntimeSnapshotSubscription,
  useThreadRuntimeCapabilities,
} from '../../src/entities/thread-runtime/model/useThreadRuntimeSnapshots';

function envelope(epoch: string, revision: number): RendererAppProtocolEnvelope {
  return {
    schemaVersion: 1,
    epoch,
    revision,
    generatedAt: `2026-08-01T00:00:0${revision}.000Z`,
    snapshot: {
      schemaVersion: 1,
      generatedAt: `2026-08-01T00:00:0${revision}.000Z`,
      threads: [],
      capabilities: { schemaVersion: 1, generatedAt: '2026-08-01T00:00:00.000Z', entries: [] },
    },
  };
}

describe('thread runtime App Protocol subscription', () => {
  it('opens App Protocol only when the desktop reports legacy authority', async () => {
    const appProtocol = {
      getSnapshot: vi.fn().mockResolvedValue(envelope('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 1)),
      onSnapshotChanged: vi.fn(() => vi.fn()),
    };
    const getAuthority = vi.fn<() => Promise<'oriaCore' | 'legacy-dev'>>();
    getAuthority.mockResolvedValue('oriaCore');
    vi.stubGlobal('electronAPI', { appProtocol, oriaCore: { getAuthority } });
    const { result, unmount } = renderHook(() => useThreadRuntimeCapabilities());
    try {
      await waitFor(() => expect(result.current.status).toBe('unavailable'));
      expect(appProtocol.getSnapshot).not.toHaveBeenCalled();
      expect(appProtocol.onSnapshotChanged).not.toHaveBeenCalled();

      getAuthority.mockResolvedValue('legacy-dev');
      act(() => result.current.retry());
      await waitFor(() => expect(result.current.status).toBe('ready'));
      expect(appProtocol.getSnapshot).toHaveBeenCalledOnce();
      expect(appProtocol.onSnapshotChanged).toHaveBeenCalledOnce();
    } finally {
      unmount();
      vi.unstubAllGlobals();
    }
  });

  it('keeps a pushed revision when the initial fetch resolves late', async () => {
    let resolveInitial!: (value: RendererAppProtocolEnvelope) => void;
    let listener: ((value: RendererAppProtocolEnvelope) => void) | undefined;
    let current: RendererAppProtocolEnvelope | undefined;
    const order: string[] = [];
    const api = {
      getSnapshot: vi.fn(() => {
        order.push('fetch');
        return new Promise<RendererAppProtocolEnvelope>((resolve) => {
          resolveInitial = resolve;
        });
      }),
      onSnapshotChanged: vi.fn((next: (value: RendererAppProtocolEnvelope) => void) => {
        order.push('subscribe');
        listener = next;
        return vi.fn();
      }),
    };

    const dispose = startThreadRuntimeSnapshotSubscription(api, (candidate) => {
      current = acceptAppProtocolEnvelope(current, candidate);
    });
    expect(order).toEqual(['subscribe', 'fetch']);

    listener?.(envelope('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 2));
    resolveInitial(envelope('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 1));
    await Promise.resolve();

    expect(current?.revision).toBe(2);
    dispose();
  });

  it('rejects old revisions and a different process epoch', () => {
    const current = envelope('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 3);

    expect(
      acceptAppProtocolEnvelope(current, envelope('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 2))
    ).toBe(current);
    expect(
      acceptAppProtocolEnvelope(current, envelope('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 4))
    ).toBe(current);
  });

  it('shares one protocol subscription across renderer consumers', async () => {
    const api = {
      getSnapshot: vi.fn().mockResolvedValue(envelope('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 1)),
      onSnapshotChanged: vi.fn(() => vi.fn()),
    };
    const store = createThreadRuntimeSnapshotStore(() => api);

    const unsubscribeHeader = store.subscribe(vi.fn());
    const unsubscribeComposer = store.subscribe(vi.fn());
    await Promise.resolve();

    expect(api.onSnapshotChanged).toHaveBeenCalledTimes(1);
    expect(api.getSnapshot).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().status).toBe('ready');
    unsubscribeHeader();
    unsubscribeComposer();
  });

  it('does not start App Protocol when a runtime snapshot consumer is disabled', async () => {
    const api = {
      getSnapshot: vi.fn().mockResolvedValue(envelope('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 1)),
      onSnapshotChanged: vi.fn(() => vi.fn()),
    };
    const enabledStore = createThreadRuntimeSnapshotStore(() => api);

    const unsubscribeDisabled = resolveThreadRuntimeSnapshotStore(false, enabledStore).subscribe(
      vi.fn()
    );
    await Promise.resolve();
    expect(api.onSnapshotChanged).not.toHaveBeenCalled();
    expect(api.getSnapshot).not.toHaveBeenCalled();
    unsubscribeDisabled();

    const unsubscribeEnabled = resolveThreadRuntimeSnapshotStore(true, enabledStore).subscribe(
      vi.fn()
    );
    await Promise.resolve();
    expect(api.onSnapshotChanged).toHaveBeenCalledTimes(1);
    expect(api.getSnapshot).toHaveBeenCalledTimes(1);
    unsubscribeEnabled();
  });

  it('fails closed on an initial read error and keeps last-good data stale after a later error', async () => {
    const initialError = new Error('protocol offline');
    const api = {
      getSnapshot: vi.fn().mockRejectedValueOnce(initialError),
      onSnapshotChanged: vi.fn(() => vi.fn()),
    };
    const store = createThreadRuntimeSnapshotStore(() => api);
    const unsubscribe = store.subscribe(vi.fn());
    await Promise.resolve();
    await Promise.resolve();

    expect(store.getSnapshot()).toMatchObject({
      status: 'error',
      error: 'protocol offline',
    });
    expect(store.getSnapshot().envelope).toBeUndefined();

    api.getSnapshot.mockResolvedValueOnce(envelope('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 1));
    store.retry();
    await Promise.resolve();
    await Promise.resolve();
    expect(store.getSnapshot().status).toBe('ready');

    api.getSnapshot.mockRejectedValueOnce(new Error('refresh failed'));
    store.retry();
    await Promise.resolve();
    await Promise.resolve();
    expect(store.getSnapshot()).toMatchObject({
      status: 'stale',
      error: 'refresh failed',
    });
    expect(store.getSnapshot().envelope?.revision).toBe(1);
    unsubscribe();
  });
});
