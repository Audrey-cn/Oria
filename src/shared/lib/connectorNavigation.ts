import { normalizeCapabilityId } from './capabilityLifecycle';

export const INSPECT_CONNECTOR_EVENT = 'oria:inspect-connector';

let pendingConnectorId: string | null = null;

export function openConnectorInSettings(connectorId: string): void {
  const trimmed = connectorId.trim();
  if (!trimmed || typeof window === 'undefined') return;
  pendingConnectorId = trimmed;
  window.dispatchEvent(
    new CustomEvent('oria:open-settings', { detail: { view: 'mcp', connectorId: trimmed } })
  );
  window.dispatchEvent(
    new CustomEvent(INSPECT_CONNECTOR_EVENT, { detail: { connectorId: trimmed } })
  );
}

export function consumePendingConnectorInspect(): string | null {
  const next = pendingConnectorId;
  pendingConnectorId = null;
  return next;
}

export function subscribeConnectorInspect(listener: (connectorId: string) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const onInspect = (event: Event) => {
    const id = (event as CustomEvent<{ connectorId?: string }>).detail?.connectorId?.trim();
    if (!id) return;
    pendingConnectorId = null;
    listener(id);
  };
  window.addEventListener(INSPECT_CONNECTOR_EVENT, onInspect);
  return () => window.removeEventListener(INSPECT_CONNECTOR_EVENT, onInspect);
}

export function normalizeConnectorTargetId(connectorId: string): string {
  return normalizeCapabilityId(connectorId);
}
