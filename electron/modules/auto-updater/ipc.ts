import { ipcMain } from 'electron';
import { autoUpdaterService } from './service';
import { isMainWindowSender } from '../window-registry';

export function registerAutoUpdaterIpc(): void {
  ipcMain.handle('auto-updater:check-for-updates', async (event) => {
    if (!isMainWindowSender(event)) throw new Error('Main window access required.');
    return autoUpdaterService.checkForUpdates();
  });

  ipcMain.handle('auto-updater:download-update', async (event) => {
    if (!isMainWindowSender(event)) throw new Error('Main window access required.');
    return autoUpdaterService.downloadUpdate();
  });

  ipcMain.handle('auto-updater:quit-and-install', async (event) => {
    if (!isMainWindowSender(event)) throw new Error('Main window access required.');
    return autoUpdaterService.quitAndInstall();
  });

  ipcMain.handle('auto-updater:is-enabled', async () => {
    return autoUpdaterService.isEnabled();
  });
}
