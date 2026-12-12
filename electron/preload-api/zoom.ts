import type { IpcRenderer, IpcRendererEvent } from 'electron';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

/** Reply envelope for `zoom:get` (F10 zoom trio). */
export interface ZoomGetResponse {
  ok: boolean;
  /** Chromium zoom level of the asking window (factor = 1.2 ^ level). */
  level: number;
  /** User-facing percent (100 = Chromium actual size; ship default 90). */
  percent: number;
}

/** Payload of every `zoom:changed` event. */
export interface ZoomChangedPayload {
  level: number;
  percent: number;
}

/**
 * Zoom trio (F10, official Hermes Desktop parity — the official namespaced
 * `zoom: { get, setPercent, onChanged }` shape). Main owns
 * `webContents.setZoomLevel`; every change path (this API, the View menu,
 * the Ctrl/Cmd shortcuts, Ctrl+wheel) funnels through one clamped,
 * persisted scale, and `onChanged` fires on ALL of them so a UI Scale
 * control can never drift from the applied level.
 */
export function createZoomApi(ipcRenderer: IpcRenderer) {
  return {
    /** Current zoom of this window, as `{ level, percent }`. */
    get: () => ipcRenderer.invoke(ch('zoom:get')) as Promise<ZoomGetResponse>,
    /** Set zoom by percent (fire-and-forget; clamped in main). */
    setPercent: (percent: number) => ipcRenderer.send(ch('zoom:set-percent'), percent),
    /**
     * Fires on every zoom change, including the Ctrl/Cmd +/-/0 shortcuts
     * and Ctrl+wheel, so a settings UI can stay in sync with the keyboard.
     * Returns an unsubscribe fn.
     */
    onChanged: (callback: (payload: ZoomChangedPayload) => void) => {
      const handler = (_event: IpcRendererEvent, payload: ZoomChangedPayload) => callback(payload);
      ipcRenderer.on('zoom:changed', handler);
      return () => ipcRenderer.removeListener('zoom:changed', handler);
    },
  };
}
