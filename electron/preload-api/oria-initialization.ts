import type { IpcRenderer } from 'electron';
import { ch } from '../shared/ipc-channels';
import type {
  OriaCoreInitializationPreloadApi,
  OriaCoreImportProgress,
} from '../shared/oria-initialization';
export function createOriaCoreInitializationApi(
  ipcRenderer: IpcRenderer
): OriaCoreInitializationPreloadApi {
  return {
    status: (purpose) =>
      purpose === 'launch'
        ? ipcRenderer.invoke(ch('oria-core-initialization:status'), purpose)
        : ipcRenderer.invoke(ch('oria-core-initialization:status')),
    initialize: (input) => ipcRenderer.invoke(ch('oria-core-initialization:initialize'), input),
    cancel: () => ipcRenderer.invoke(ch('oria-core-initialization:cancel')),
    setBackupPinned: (input) =>
      ipcRenderer.invoke(ch('oria-core-initialization:set-backup-pinned'), input),
    startGateway: () => ipcRenderer.invoke(ch('oria-core-initialization:start-gateway')),
    onProgress: (listener: (progress: OriaCoreImportProgress) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, progress: OriaCoreImportProgress) =>
        listener(progress);
      ipcRenderer.on(ch('oria-core-initialization:progress'), handler);
      return () => {
        ipcRenderer.removeListener(ch('oria-core-initialization:progress'), handler);
      };
    },
  };
}
