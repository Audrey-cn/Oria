import type { IpcRenderer } from 'electron';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

export function createProviderRegistryApi(ipcRenderer: IpcRenderer) {
  return {
    list: (): Promise<Array<{ providerId: string; kind: string }>> =>
      ipcRenderer.invoke(ch('provider-registry:list')),
    validate: (providerId: string): Promise<{ ok: boolean; latencyMs: number; error?: string }> =>
      ipcRenderer.invoke(ch('provider-registry:validate'), providerId),
    listModels: (
      providerId: string
    ): Promise<Array<{ id: string; name: string; capabilities?: Record<string, unknown> }>> =>
      ipcRenderer.invoke(ch('provider-registry:list-models'), providerId),
    chatCompletion: (
      providerId: string,
      config: Record<string, unknown>,
      options: Record<string, unknown>
    ): Promise<{
      content: string;
      inputTokens: number;
      outputTokens: number;
      model: string;
      finishReason?: string;
    }> => ipcRenderer.invoke(ch('provider-registry:chat-completion'), providerId, config, options),
    resolve: (
      providerId: string,
      config: Record<string, unknown>
    ): Promise<{ providerId: string; kind: string }> =>
      ipcRenderer.invoke(ch('provider-registry:resolve'), providerId, config),
  };
}
