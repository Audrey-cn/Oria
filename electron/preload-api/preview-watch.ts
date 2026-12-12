import type { IpcRenderer, IpcRendererEvent } from 'electron';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

export interface PreviewWatchResponse {
  ok: boolean;
  /** Unguessable watch id (present when `ok`). */
  id?: string;
  /** Absolute path actually being watched (present when `ok`). */
  path?: string;
  error?: string;
}

export interface PreviewWatchStopResponse {
  ok: boolean;
  /** Whether a watch with that id existed and was closed. */
  stopped?: boolean;
  error?: string;
}

/** Debounced change event for one preview watch. */
export interface PreviewFileChangedPayload {
  id: string;
  path: string;
  url: string;
}

/**
 * Preview file-watch quartet (F4 right-rail live reload). `watchPreviewFile`
 * accepts the preview's path or `file://` URL; change events stream back on
 * `preview-watch:changed` keyed by the watch id so each preview only reacts
 * to its own watch. `onPreviewFileChanged` returns an unsubscribe fn; the
 * renderer wires it while the preview is open and stops the watch on
 * close/unmount.
 */
export function createPreviewWatchApi(ipcRenderer: IpcRenderer) {
  return {
    watchPreviewFile: (url: string) =>
      ipcRenderer.invoke(ch('preview-watch:file'), url) as Promise<PreviewWatchResponse>,
    watchDirectory: (dir: string) =>
      ipcRenderer.invoke(ch('preview-watch:directory'), dir) as Promise<PreviewWatchResponse>,
    stopPreviewFileWatch: (id: string) =>
      ipcRenderer.invoke(ch('preview-watch:stop'), id) as Promise<PreviewWatchStopResponse>,
    onPreviewFileChanged: (callback: (payload: PreviewFileChangedPayload) => void) => {
      const handler = (_event: IpcRendererEvent, payload: PreviewFileChangedPayload) =>
        callback(payload);
      ipcRenderer.on('preview-watch:changed', handler);
      return () => ipcRenderer.removeListener('preview-watch:changed', handler);
    },
  };
}
