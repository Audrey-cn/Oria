import type { IpcRenderer } from 'electron';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

export function createCoreApi(ipcRenderer: IpcRenderer) {
  return {
    ping: () => ipcRenderer.invoke(ch('ping')) as Promise<string>,
    getAppVersion: () => ipcRenderer.invoke(ch('app:get-version')) as Promise<string>,
    openDataDirectory: () =>
      ipcRenderer.invoke(ch('app:open-data-directory')) as Promise<{
        ok: boolean;
        path: string;
        error?: string;
      }>,
    openExternalUrl: (url: string) =>
      ipcRenderer.invoke(ch('app:open-external-url'), url) as Promise<{ ok: boolean }>,
    openFilePath: (filePath: string, sessionId?: string) =>
      ipcRenderer.invoke(ch('app:open-file-path'), filePath, sessionId) as Promise<{
        ok: boolean;
        error?: string;
      }>,
    showItemInFolder: (filePath: string, sessionId?: string) =>
      ipcRenderer.invoke(ch('app:show-item-in-folder'), filePath, sessionId) as Promise<{
        ok: boolean;
        error?: string;
      }>,
    openThreadWindow: (sessionId: string) =>
      ipcRenderer.invoke(ch('app:open-thread-window'), sessionId) as Promise<{
        ok: boolean;
        error?: string;
      }>,
    toggleQuickWindow: () => ipcRenderer.send(ch('toggle:quick-window')),
  };
}

export function createSandboxModeApi(ipcRenderer: IpcRenderer) {
  return {
    getMode: () =>
      ipcRenderer.invoke(ch('sandbox:get-mode')) as Promise<{ mode: 'strict' | 'compat' }>,
    setMode: (mode: 'strict' | 'compat') =>
      ipcRenderer.invoke(ch('sandbox:set-mode'), mode) as Promise<{
        mode: 'strict' | 'compat';
        restartRequired: boolean;
        error?: string;
      }>,
    getWebPreferences: () =>
      ipcRenderer.invoke(ch('sandbox:get-web-preferences')) as Promise<{
        mode: 'strict' | 'compat';
        preferences: {
          sandbox: boolean;
          contextIsolation: boolean;
          nodeIntegration: boolean;
          webviewTag: boolean;
        };
        restartRequired: boolean;
      }>,
  };
}
