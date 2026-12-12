import type { IpcRenderer } from 'electron';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

/**
 * Preview chrome pair (F9, official Hermes Desktop parity — flat top-level
 * shape matching the official preload's `onClosePreviewRequested` /
 * `setPreviewShortcutActive`). Main claims ⌘W/Ctrl+W on the main window and
 * emits `preview:close-requested`; the renderer decides tab-vs-window (close
 * the open right-rail preview, or fall back to closing the window).
 * `setPreviewShortcutActive` mirrors the official `Boolean(active)` preload
 * coercion; the main-side flag is vestigial upstream (written, never read)
 * and is kept for surface parity.
 */
export function createPreviewChromeApi(ipcRenderer: IpcRenderer) {
  return {
    setPreviewShortcutActive: (active: boolean) =>
      ipcRenderer.send(ch('preview:set-shortcut-active'), Boolean(active)),
    onPreviewFrameEscape: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on('preview:frame-escape', handler);
      return () => ipcRenderer.removeListener('preview:frame-escape', handler);
    },
    onClosePreviewRequested: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on('preview:close-requested', handler);
      return () => ipcRenderer.removeListener('preview:close-requested', handler);
    },
  };
}
