import type { IpcRenderer } from 'electron';
import { ch } from '../shared/ipc-channels';
import type { SecretVaultApi } from '../shared/secret-vault';

export function createSecretVaultApi(ipcRenderer: IpcRenderer): SecretVaultApi {
  return {
    lookupSecret: (input) => ipcRenderer.invoke(ch('vault:lookup-secret'), input),
    storeSecret: (input) => ipcRenderer.invoke(ch('vault:store-secret'), input),
    authorizeBot: (input) => ipcRenderer.invoke(ch('vault:authorize-bot'), input),
    revokeSecret: (input) => ipcRenderer.invoke(ch('vault:revoke-secret'), input),
    listSecrets: () => ipcRenderer.invoke(ch('vault:list-secrets')),
  };
}
