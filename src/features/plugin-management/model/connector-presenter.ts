import type {
  ConnectorRuntimeSnapshot,
  ConnectorRuntimeStatus,
  ConnectorSnapshotEnvelope,
} from '../../../../electron/shared/connector-snapshot';
import { serializeConnectorSnapshot } from '../../../../electron/shared/connector-snapshot';

export const connectorStatusCopy: Readonly<Record<ConnectorRuntimeStatus, string>> = Object.freeze({
  disabled: 'Disabled',
  'needs-setup': 'Setup required',
  connecting: 'Connecting',
  discovering: 'Discovering tools',
  ready: 'Ready',
  degraded: 'Degraded',
  error: 'Unavailable',
});

export interface ConnectorSnapshotRow {
  source: 'connector-snapshot';
  id: string;
  pluginId: string;
  kind: ConnectorRuntimeSnapshot['kind'];
  status: ConnectorRuntimeStatus;
  statusLabel: string;
  requiredComponents: readonly string[];
  accountState: ConnectorRuntimeSnapshot['accountState'];
  toolCount?: number;
  errorCode?: ConnectorRuntimeSnapshot['errorCode'];
  action?: never;
}

export function projectConnectorSnapshotRows(
  snapshot: ConnectorSnapshotEnvelope | undefined
): ConnectorSnapshotRow[] {
  if (!snapshot || snapshot.epoch === 'bootstrap') return [];
  const safeSnapshot = serializeConnectorSnapshot(snapshot);
  return safeSnapshot.entries
    .map((entry) => ({
      source: 'connector-snapshot' as const,
      id: entry.entryId,
      pluginId: entry.pluginId,
      kind: entry.kind,
      status: entry.status,
      statusLabel: connectorStatusCopy[entry.status],
      requiredComponents: [...entry.requiredComponents],
      accountState: entry.accountState,
      ...(entry.kind === 'mcp' && entry.status === 'ready' && entry.toolCount !== undefined
        ? { toolCount: entry.toolCount }
        : {}),
      ...(entry.errorCode ? { errorCode: entry.errorCode } : {}),
    }))
    .sort((left, right) => {
      const plugin = left.pluginId.localeCompare(right.pluginId);
      const kind = left.kind.localeCompare(right.kind);
      return plugin || kind || left.id.localeCompare(right.id);
    });
}
