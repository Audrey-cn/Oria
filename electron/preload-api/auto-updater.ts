import type { IpcRenderer } from 'electron';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

export function createAutoUpdaterApi(ipcRenderer: IpcRenderer) {
  return {
    checkForUpdates: () =>
      ipcRenderer.invoke(ch('auto-updater:check-for-updates')) as Promise<{
        available: boolean;
        version?: string;
        status?: 'available' | 'current' | 'error' | 'downloading' | 'ready' | 'unavailable';
        canInstall?: boolean;
        percent?: number;
      }>,
    downloadUpdate: () =>
      ipcRenderer.invoke(ch('auto-updater:download-update')) as Promise<boolean>,
    quitAndInstall: () =>
      ipcRenderer.invoke(ch('auto-updater:quit-and-install')) as Promise<boolean>,
    isEnabled: () => ipcRenderer.invoke(ch('auto-updater:is-enabled')) as Promise<boolean>,
    onUpdateAvailable: (
      callback: (info: { version: string; canInstall?: boolean; releaseNotes?: string }) => void
    ) => {
      const handler = (_event: Electron.IpcRendererEvent, info: Parameters<typeof callback>[0]) =>
        callback(info);
      ipcRenderer.on('auto-updater:update-available', handler);
      return () => ipcRenderer.removeListener('auto-updater:update-available', handler);
    },
    onUpdateNotAvailable: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on('auto-updater:update-not-available', handler);
      return () => ipcRenderer.removeListener('auto-updater:update-not-available', handler);
    },
    onDownloadProgress: (
      callback: (progress: {
        percent: number;
        bytesPerSecond: number;
        transferred: number;
        total: number;
      }) => void
    ) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        progress: Parameters<typeof callback>[0]
      ) => callback(progress);
      ipcRenderer.on('auto-updater:download-progress', handler);
      return () => ipcRenderer.removeListener('auto-updater:download-progress', handler);
    },
    onUpdateDownloaded: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on('auto-updater:update-downloaded', handler);
      return () => ipcRenderer.removeListener('auto-updater:update-downloaded', handler);
    },
    onError: (callback: (error: { message: string }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, error: { message: string }) =>
        callback(error);
      ipcRenderer.on('auto-updater:error', handler);
      return () => ipcRenderer.removeListener('auto-updater:error', handler);
    },
  };
}
