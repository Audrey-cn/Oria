import type { IpcRenderer } from 'electron';
import type { MemoryVaultApi } from '../../src/types/electron-api-features';
import { ch } from '../shared/ipc-channels';

export function createMemoryVaultApi(ipcRenderer: IpcRenderer): MemoryVaultApi {
  return {
    scanAgents: () => ipcRenderer.invoke(ch('memory:vault-scan-agents')),
    importAgents: () => ipcRenderer.invoke(ch('memory:vault-import-agents')),
    list: () => ipcRenderer.invoke(ch('memory:vault-list')),
    runDream: (language) => ipcRenderer.invoke(ch('memory:vault-dream-run'), language),
    getDreamSnapshot: () => ipcRenderer.invoke(ch('memory:vault-dream-snapshot')),
    onDreamChanged: (callback) => {
      const listener = () => callback();
      ipcRenderer.on(ch('memory:vault-dream-changed'), listener);
      return () => {
        ipcRenderer.removeListener(ch('memory:vault-dream-changed'), listener);
      };
    },
    listSparks: () => ipcRenderer.invoke(ch('memory:vault-sparks-list')),
    dismissSpark: (sparkId) => ipcRenderer.invoke(ch('memory:vault-spark-dismiss'), sparkId),
    save: (input) => ipcRenderer.invoke(ch('memory:vault-save'), input),
    delete: (id) => ipcRenderer.invoke(ch('memory:vault-delete'), id),
    openFolder: () => ipcRenderer.invoke(ch('memory:vault-open-folder')),
    setPath: (customPath) => ipcRenderer.invoke(ch('memory:vault-set-path'), customPath),
  };
}
