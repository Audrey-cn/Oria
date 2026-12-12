/**
 * IPC handlers for Electron Sandbox Mode management.
 *
 * These handlers allow the renderer process to query and change the sandbox
 * mode that controls BrowserWindow webPreferences. Because sandbox mode
 * is set at window creation time, a restart is required after changing it.
 */
import { ipcMain } from 'electron';
import {
  getSandboxMode,
  setSandboxMode,
  getWebPreferences,
  RESTART_REQUIRED,
  type SandboxMode,
} from '../shared/sandbox-mode';
import { windowRegistryService } from '../modules/window-registry';

type SandboxModeIpcEvent = {
  sender?: { id?: number; isDestroyed?: () => boolean };
};

function mainWindowAuthorized(event: SandboxModeIpcEvent | null | undefined): boolean {
  const sender = event?.sender;
  if (sender?.isDestroyed?.() === true || typeof sender?.id !== 'number') return false;
  return windowRegistryService.getByWebContentsId(sender.id)?.type === 'main';
}

export function registerSandboxModeIpc(): void {
  ipcMain.handle('sandbox:get-mode', async () => {
    return { mode: getSandboxMode() };
  });

  ipcMain.handle('sandbox:set-mode', async (event, mode: SandboxMode) => {
    try {
      // Flipping to `compat` disables the sandbox for every window created
      // afterwards, so only the main window may change it.
      if (!mainWindowAuthorized(event)) throw new Error('Main window access required.');
      const restartRequired = setSandboxMode(mode);
      return { mode: getSandboxMode(), restartRequired };
    } catch (err) {
      return {
        mode: getSandboxMode(),
        restartRequired: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  ipcMain.handle('sandbox:get-web-preferences', async () => {
    const mode = getSandboxMode();
    const prefs = getWebPreferences(mode);
    return { mode, preferences: prefs, restartRequired: RESTART_REQUIRED };
  });
}
