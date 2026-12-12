import { useEffect, useState } from 'react';
import type { ConnectorSnapshotEnvelope } from '../../../../electron/shared/connector-snapshot';

export interface ConnectorSnapshotApi {
  getSnapshot(): Promise<ConnectorSnapshotEnvelope>;
  onSnapshotChanged(listener: (snapshot: ConnectorSnapshotEnvelope) => void): () => void;
}

export function acceptConnectorSnapshot(
  current: ConnectorSnapshotEnvelope | undefined,
  candidate: ConnectorSnapshotEnvelope
): ConnectorSnapshotEnvelope {
  if (!current) return candidate;
  if (current.epoch === 'bootstrap') {
    return candidate.epoch === 'bootstrap' ? current : candidate;
  }
  if (candidate.epoch === 'bootstrap' || candidate.epoch !== current.epoch) return current;
  if (candidate.revision <= current.revision) return current;
  return candidate;
}

/**
 * Attach the publisher before fetching so an event emitted between those operations
 * cannot be overwritten by a stale bootstrap or lower-revision response.
 */
export function startConnectorSnapshotSubscription(
  api: ConnectorSnapshotApi,
  accept: (snapshot: ConnectorSnapshotEnvelope) => void
): () => void {
  let active = true;
  const unsubscribe = api.onSnapshotChanged((snapshot) => {
    if (active) accept(snapshot);
  });
  void api
    .getSnapshot()
    .then((snapshot) => {
      if (active) accept(snapshot);
    })
    .catch(() => {
      // Absence/failure is represented by no accepted snapshot, never fixture state.
    });
  return () => {
    active = false;
    unsubscribe();
  };
}

export function useConnectorSnapshots(enabled = true): ConnectorSnapshotEnvelope | undefined {
  const [snapshot, setSnapshot] = useState<ConnectorSnapshotEnvelope>();

  useEffect(() => {
    if (!enabled) {
      setSnapshot(undefined);
      return;
    }
    const api = window.electronAPI?.connectors;
    if (!api) {
      setSnapshot(undefined);
      return;
    }
    return startConnectorSnapshotSubscription(api, (candidate) => {
      setSnapshot((current) => acceptConnectorSnapshot(current, candidate));
    });
  }, [enabled]);

  return snapshot;
}
