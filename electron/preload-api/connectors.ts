import type {
  LocalConnectorSourceId,
  LocalSourceResult,
  CodexAppCheck,
  ConnectorToolTarget,
  ConnectorOAuthTarget,
} from '../shared/local-connectors';
import type { IpcRenderer } from 'electron';
import type {
  ConnectorInstallManifest,
  ConnectorInstallPreview,
} from '../modules/connectors/connector-permission-policy';
import type {
  ConnectorRegistryMergeResult,
  ConnectorRegistrySource,
} from '../modules/connectors/connector-registry-sources';
import {
  serializeConnectorSnapshot,
  type ConnectorSnapshotEnvelope,
} from '../shared/connector-snapshot';
import {
  serializeConnectorHookAuditPage,
  serializeConnectorHookConsentResult,
  serializeConnectorHookRevokeResult,
} from '../shared/connector-hook';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

export function createConnectorsApi(ipcRenderer: IpcRenderer) {
  return {
    discoverLocalSources: (
      sources: readonly LocalConnectorSourceId[]
    ): Promise<LocalSourceResult[]> =>
      ipcRenderer.invoke(ch('connector:discover-local-sources'), sources),
    checkCodexApps: (): Promise<CodexAppCheck> =>
      ipcRenderer.invoke(ch('connector:check-codex-apps')),
    cancelMcpOAuthFlow: (flowId: ConnectorOAuthTarget): Promise<void> =>
      ipcRenderer.invoke(ch('connectors:cancel-mcp-oauth-flow'), flowId),
    getSnapshot: async (): Promise<ConnectorSnapshotEnvelope> =>
      serializeConnectorSnapshot(await ipcRenderer.invoke(ch('connector:get-snapshot'))),
    previewInstall: (manifest: ConnectorInstallManifest): Promise<ConnectorInstallPreview> =>
      ipcRenderer.invoke(ch('connector:preview-install'), manifest),
    getDisabledTools: (connectorId: ConnectorToolTarget): Promise<readonly string[]> =>
      ipcRenderer.invoke(ch('connector:get-disabled-tools'), connectorId),
    setDisabledTools: (
      connectorId: ConnectorToolTarget,
      disabledTools: readonly string[]
    ): Promise<readonly string[]> =>
      ipcRenderer.invoke(ch('connector:set-disabled-tools'), connectorId, disabledTools),
    loadRegistrySources: (
      sources: readonly ConnectorRegistrySource[]
    ): Promise<ConnectorRegistryMergeResult> =>
      ipcRenderer.invoke(ch('connector:load-registry-sources'), sources),
    grantHookConsent: async (entryId: string, hookId: string) =>
      serializeConnectorHookConsentResult(
        await ipcRenderer.invoke(ch('connector:grant-hook-consent'), { entryId, hookId })
      ),
    revokeHookConsent: async (entryId: string, hookId: string) =>
      serializeConnectorHookRevokeResult(
        await ipcRenderer.invoke(ch('connector:revoke-hook-consent'), { entryId, hookId })
      ),
    getHookAudit: async (input: { cursor?: string; limit: number }) =>
      serializeConnectorHookAuditPage(
        await ipcRenderer.invoke(ch('connector:get-hook-audit'), {
          ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
          limit: input.limit,
        })
      ),
    onSnapshotChanged: (callback: (snapshot: ConnectorSnapshotEnvelope) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, candidate: unknown) => {
        try {
          callback(serializeConnectorSnapshot(candidate));
        } catch {
          // Malformed main-to-renderer events are rejected at the preload boundary.
        }
      };
      ipcRenderer.on('connector:snapshot-changed', handler);
      return () => ipcRenderer.removeListener('connector:snapshot-changed', handler);
    },
  };
}
