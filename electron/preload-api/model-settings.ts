import type { IpcRenderer } from 'electron';
import type {
  ProviderConfigUpdate,
  ProviderDiagnosticResult,
  ModelContextProfile,
  ProviderModel,
} from '../modules/model-settings/types';

import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard
export function createModelSettingsApi(ipcRenderer: IpcRenderer) {
  return {
    get: () => ipcRenderer.invoke(ch('settings:get')),
    set: (updates: unknown) => ipcRenderer.invoke(ch('settings:set'), updates),
    getProviderConfig: (providerId: string) =>
      ipcRenderer.invoke(ch('settings:provider:get'), providerId),
    getModelContext: (providerId: string, modelId: string) =>
      ipcRenderer.invoke(
        ch('settings:model:context'),
        providerId,
        modelId
      ) as Promise<ModelContextProfile>,
    setProviderConfig: (update: ProviderConfigUpdate) =>
      ipcRenderer.invoke(ch('settings:provider:set'), update),
    deleteProviderConfig: (providerId: string) =>
      ipcRenderer.invoke(ch('settings:provider:delete'), providerId),
    listProviderModels: (providerId: string) =>
      ipcRenderer.invoke(ch('settings:provider:models'), providerId),
    pingProvider: (providerId: string) =>
      ipcRenderer.invoke(ch('settings:provider:ping'), providerId) as Promise<{
        ok: boolean;
        error?: string;
        latencyMs?: number;
      }>,
    diagnoseProvider: (providerId: string) =>
      ipcRenderer.invoke(
        ch('settings:provider:diagnose'),
        providerId
      ) as Promise<ProviderDiagnosticResult>,
    diagnoseProviderDraft: (update: ProviderConfigUpdate) =>
      ipcRenderer.invoke(
        ch('settings:provider:diagnose-draft'),
        update
      ) as Promise<ProviderDiagnosticResult>,
    refreshProviderModels: (providerId: string) =>
      ipcRenderer.invoke(ch('settings:provider:refresh-models'), providerId) as Promise<
        ProviderModel[]
      >,
    pickLocalPath: (purpose: 'ssh-private-key' | 'plugin-source') =>
      ipcRenderer.invoke(ch('settings:pick-local-path'), purpose) as Promise<string | null>,
    // Official Hermes Desktop `settings` trio (F16 — default project dir).
    getDefaultProjectDir: () =>
      ipcRenderer.invoke(ch('settings:defaultProjectDir:get')) as Promise<{
        dir: string | null;
        unavailableDir?: string;
        defaultLabel: string;
        resolvedCwd: string;
      }>,
    setDefaultProjectDir: (dir: string | null) =>
      ipcRenderer.invoke(ch('settings:defaultProjectDir:set'), dir) as Promise<
        { ok: true; dir: string | null } | { ok: false; error: string }
      >,
    pickDefaultProjectDir: () =>
      ipcRenderer.invoke(ch('settings:defaultProjectDir:pick')) as Promise<{
        canceled: boolean;
        dir: string | null;
      }>,
  };
}
