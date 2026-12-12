import type { IpcRenderer, IpcRendererEvent } from 'electron';
import type { FindInPageOptions, FoundInPageResult } from '../modules/find-in-page';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

export interface FindInPageResponse {
  ok: boolean;
  error?: string;
}

/**
 * Find-in-page trio (Cmd/Ctrl+F). Delegates to Electron's
 * `webContents.findInPage` on the IPC sender's window so a Cmd+F pressed in
 * a secondary window searches THAT window, not the primary. `onFoundInPage`
 * returns an unsubscribe fn; the renderer's FindInPageBar wires it while it
 * is mounted and tears it down on unmount.
 */
export function createFindInPageApi(ipcRenderer: IpcRenderer) {
  return {
    findInPage: (query: string, options?: FindInPageOptions) =>
      ipcRenderer.invoke(ch('find-in-page:start'), query, options) as Promise<FindInPageResponse>,
    stopFindInPage: () =>
      ipcRenderer.invoke(ch('find-in-page:stop')) as Promise<FindInPageResponse>,
    onFoundInPage: (callback: (result: FoundInPageResult) => void) => {
      const handler = (_event: IpcRendererEvent, result: FoundInPageResult) => callback(result);
      ipcRenderer.on('find-in-page:result', handler);
      return () => ipcRenderer.removeListener('find-in-page:result', handler);
    },
  };
}
