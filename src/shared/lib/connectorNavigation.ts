import { normalizeCapabilityId } from './capabilityLifecycle';

export const INSPECT_CONNECTOR_EVENT = 'oria:inspect-connector';

interface ConnectorTarget {
  connectorId: string;
  /** Omitted follows the composer. Explicit null selects the default profile. */
  profile?: string | null;
}

let pending: ConnectorTarget | null = null;

export function openConnectorInSettings(connectorId: string, profile?: string | null): void {
  const trimmed = connectorId.trim();
  if (!trimmed || typeof window === 'undefined') return;
  const target: ConnectorTarget = {
    connectorId: trimmed,
    ...(profile !== undefined && { profile: profile === 'default' ? null : profile }),
  };
  pending = target;
  window.dispatchEvent(
    new CustomEvent('oria:open-settings', { detail: { view: 'mcp', ...target } })
  );
  window.dispatchEvent(new CustomEvent(INSPECT_CONNECTOR_EVENT, { detail: target }));
}

/** Opens the connector center on a specific Bot's connectors, without inspecting one connector. */
export function openProfileConnectorsInSettings(profile: string | null): void {
  if (typeof window === 'undefined') return;
  clearPendingConnectorInspect();
  window.dispatchEvent(
    new CustomEvent('oria:open-settings', {
      detail: { view: 'mcp', profile: profile === 'default' ? null : profile },
    })
  );
}

function matchesProfile(target: ConnectorTarget, profile?: string | null): boolean {
  return (
    profile === undefined ||
    target.profile === undefined ||
    target.profile === (profile === 'default' ? null : profile)
  );
}

export function clearPendingConnectorInspect(): void {
  pending = null;
}

export function consumePendingConnectorInspect(profile?: string | null): string | null {
  if (!pending || !matchesProfile(pending, profile)) return null;
  const { connectorId } = pending;
  clearPendingConnectorInspect();
  return connectorId;
}

export function subscribeConnectorInspect(
  listener: (connectorId: string) => void,
  profile?: string | null
): () => void {
  if (typeof window === 'undefined') return () => {};
  const onInspect = (event: Event) => {
    // A previous profile's storefront may still be mounted while the settings
    // transition is loading. Leave this request for the intended storefront.
    const target = (event as CustomEvent<ConnectorTarget>).detail;
    if (!target?.connectorId?.trim() || !matchesProfile(target, profile)) return;
    clearPendingConnectorInspect();
    listener(target.connectorId.trim());
  };
  window.addEventListener(INSPECT_CONNECTOR_EVENT, onInspect);
  return () => window.removeEventListener(INSPECT_CONNECTOR_EVENT, onInspect);
}

export function normalizeConnectorTargetId(connectorId: string): string {
  return normalizeCapabilityId(connectorId);
}
