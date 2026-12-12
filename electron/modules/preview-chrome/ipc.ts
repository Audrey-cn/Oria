import { ipcMain } from 'electron';

import {
  createPreviewShortcutListener,
  sendClosePreviewRequestedToWindow,
  setPreviewShortcutActiveState,
} from './index';

/**
 * Install the official ⌘W / Ctrl+W intercept on one window's webContents
 * (official `installPreviewShortcut`). The matching chord is ALWAYS claimed
 * (preventDefault) and the close-requested event is delivered to THIS
 * window's renderer — the renderer decides tab-vs-window. Non-matching
 * input passes through untouched.
 */
export function installPreviewShortcut(window: Electron.BrowserWindow): void {
  const listener = createPreviewShortcutListener({
    isMac: process.platform === 'darwin',
    // Official sends to the window owning the shortcut; destroyed
    // window/webContents are guarded inside the pure helper.
    sendCloseRequested: () => {
      sendClosePreviewRequestedToWindow(window);
    },
  });

  const webContents = window.webContents;
  webContents.on('before-input-event', (event, input) => {
    listener(event, input);
    if (
      input.type !== 'keyDown' ||
      input.key !== 'Escape' ||
      input.isComposing ||
      input.isAutoRepeat ||
      window.isDestroyed() ||
      webContents.isDestroyed()
    )
      return;

    // The parent DOM cannot receive key events from a focused sandboxed frame.
    // Only the renderer knows if that frame belongs to its active preview.
    const focusedFrame = webContents.focusedFrame;
    if (focusedFrame && focusedFrame !== webContents.mainFrame) {
      webContents.send('preview:frame-escape');
    }
  });
}

export function registerPreviewChromeIpc(): void {
  // Official `oria-core:previewShortcutActive` semantics: store `Boolean(active)`
  // in the module-level flag (vestigial upstream — written, never read).
  ipcMain.on('preview:set-shortcut-active', (_event, active: unknown) => {
    setPreviewShortcutActiveState(active);
  });
}
