import type { DesktopPreferences } from '../shared/desktop-preferences';
import type { IpcRenderer } from 'electron';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

export function createStoreApi(ipcRenderer: IpcRenderer) {
  return {
    getSessions: () => ipcRenderer.invoke(ch('store:sessions:get')),
    saveSession: (session: unknown) => ipcRenderer.invoke(ch('store:sessions:save'), session),
    deleteSession: (id: string) => ipcRenderer.invoke(ch('store:sessions:delete'), id),
    syncPreferences: (patch: DesktopPreferences, initialize: boolean) =>
      ipcRenderer.invoke(ch('store:settings:sync'), patch, initialize),
    onSettingsChanged: (callback: (patch: DesktopPreferences) => void) => {
      const listener = (_event: unknown, patch: DesktopPreferences) => callback(patch);
      ipcRenderer.on('store:settings:changed', listener);
      return () => ipcRenderer.removeListener('store:settings:changed', listener);
    },
    getSettings: () => ipcRenderer.invoke(ch('store:settings:get')),
    saveSettings: (settings: unknown) => ipcRenderer.invoke(ch('store:settings:save'), settings),
    updateMessage: (sessionId: string, messageIndex: number, newContent: string) =>
      ipcRenderer.invoke(ch('session-store:update-message'), sessionId, messageIndex, newContent),
    resumeSession: (id: string) => ipcRenderer.invoke(ch('session-store:resume'), id),
    forkSession: (id: string, fromMessageIndex?: number) =>
      ipcRenderer.invoke(ch('session-store:fork'), id, fromMessageIndex),
    exportSession: (id: string, format?: 'json' | 'markdown') =>
      ipcRenderer.invoke(ch('session-store:export'), id, format),
  };
}
