import type { IpcRenderer } from 'electron';
import type {
  DaemonCatchUpRequest,
  DaemonMarkReadRequest,
  DaemonSyncStatus,
} from '../modules/daemon-sync/ipc';
import type { DaemonCatchUp } from '../modules/daemon-sync/event-log';
import { ch } from '../shared/ipc-channels';

export interface DaemonSyncApi {
  catchUp(request: DaemonCatchUpRequest): Promise<DaemonCatchUp>;
  markRead(request: DaemonMarkReadRequest): Promise<{ ok: true }>;
  setAutoStart(enabled: boolean): Promise<{ ok: true }>;
  status(): Promise<DaemonSyncStatus>;
}

declare global {
  interface ElectronAPI {
    daemonSync: DaemonSyncApi;
  }
}

export function createDaemonSyncApi(ipcRenderer: IpcRenderer): DaemonSyncApi {
  return {
    catchUp: (request) => ipcRenderer.invoke(ch('daemon-sync:catch-up'), request),
    markRead: (request) => ipcRenderer.invoke(ch('daemon-sync:mark-read'), request),
    setAutoStart: (enabled) => ipcRenderer.invoke(ch('daemon-sync:set-autostart'), { enabled }),
    status: () => ipcRenderer.invoke(ch('daemon-sync:status')),
  };
}
