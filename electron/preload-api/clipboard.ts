import type { IpcRenderer } from 'electron';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

/** Envelope for `clipboard:write` (F8 clipboard trio). */
export interface ClipboardWriteResponse {
  ok: boolean;
  /** Machine-readable failure code (present when not `ok`). */
  code?: string;
  error?: string;
}

/** Envelope for `clipboard:read` (F8 clipboard trio). */
export interface ClipboardReadResponse {
  ok: boolean;
  /** OS clipboard text (present when `ok`). */
  text?: string;
  /** Machine-readable failure code (present when not `ok`). */
  code?: string;
  error?: string;
}

/** Envelope for `clipboard:saveImageFromUrl` (F8 clipboard trio). */
export interface SaveImageFromUrlResponse {
  ok: boolean;
  /** Official boolean outcome: false when the save dialog was canceled. */
  saved?: boolean;
  /** File the image was written to (present when `saved`). */
  filePath?: string;
  /** Machine-readable failure code (present when not `ok`). */
  code?: string;
  error?: string;
}

/** Envelope for `clipboard:savePngDataUrl` (Oria-native PNG save). */
export interface SavePngDataUrlResponse {
  ok: boolean;
  /** False when the save dialog was canceled — nothing is written. */
  saved?: boolean;
  /** File the PNG was written to (present when `saved`). */
  filePath?: string;
  /** Machine-readable failure code (present when not `ok`). */
  code?: string;
  error?: string;
}

/**
 * Clipboard trio (F8, official Hermes Desktop parity — flat top-level shape
 * matching the official preload's `writeClipboard` / `readClipboard` /
 * `saveImageFromUrl`). `saveImageFromUrl` downloads only http/https URLs in
 * the main process (fixed 16 MB cap, atomic write); the official
 * `saveClipboardImage` is out of scope for this slice.
 */
export function createClipboardApi(ipcRenderer: IpcRenderer) {
  return {
    writeClipboard: (text: string) =>
      ipcRenderer.invoke(ch('clipboard:write'), text) as Promise<ClipboardWriteResponse>,
    readClipboard: () => ipcRenderer.invoke(ch('clipboard:read')) as Promise<ClipboardReadResponse>,
    saveImageFromUrl: (url: string) =>
      ipcRenderer.invoke(
        ch('clipboard:saveImageFromUrl'),
        url
      ) as Promise<SaveImageFromUrlResponse>,
    /**
     * Oria-native PNG save: sends a self-contained `data:image/png;base64,…`
     * screenshot plus a title hint (default filename only) to the main
     * process, which validates it and shows the system save dialog. No write
     * path crosses this boundary.
     */
    savePngDataUrl: (dataUrl: string, title?: string) =>
      ipcRenderer.invoke(
        ch('clipboard:savePngDataUrl'),
        dataUrl,
        title
      ) as Promise<SavePngDataUrlResponse>,
  };
}
