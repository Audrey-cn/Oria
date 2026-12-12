import type { IpcRenderer } from 'electron';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

export function createAppServerApi(ipcRenderer: IpcRenderer) {
  return {
    start: (customConfig?: {
      port?: number;
      host?: string;
      authToken?: string | null;
      corsOrigins?: string[];
    }) => ipcRenderer.invoke(ch('app-server:start'), customConfig) as Promise<boolean>,
    stop: () => ipcRenderer.invoke(ch('app-server:stop')) as Promise<boolean>,
    status: () => ipcRenderer.invoke(ch('app-server:status')) as Promise<boolean>,
    getConfig: () =>
      ipcRenderer.invoke(ch('app-server:get-config')) as Promise<{
        port: number;
        host: string;
        authToken: string | null;
        corsOrigins: string[];
      }>,
    updateConfig: (updates: {
      port?: number;
      host?: string;
      authToken?: string | null;
      corsOrigins?: string[];
    }) =>
      ipcRenderer.invoke(ch('app-server:update-config'), updates) as Promise<{
        port: number;
        host: string;
        authToken: string | null;
        corsOrigins: string[];
      }>,
  };
}
