import type { IpcRenderer } from 'electron';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

export function createSelfCheckApi(ipcRenderer: IpcRenderer) {
  return {
    runServerSide: () => ipcRenderer.invoke(ch('self-check:run-server-side')),
  };
}
