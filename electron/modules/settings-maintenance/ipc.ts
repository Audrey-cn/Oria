import { ipcMain } from 'electron';
import { isMainWindowSender } from '../window-registry';
import {
  clearBrowsingHistory,
  clearCookies,
  clearDownloads,
  clearRuntimeCache,
  clearSiteData,
  exportLocalData,
} from './service';

export function registerSettingsMaintenanceIpc(): void {
  ipcMain.handle('settings-maintenance:export-data', async () => exportLocalData());
  ipcMain.handle('settings-maintenance:clear-cache', async () => clearRuntimeCache());
  ipcMain.handle('settings-maintenance:clear-browsing-history', async () => clearBrowsingHistory());
  ipcMain.handle('settings-maintenance:clear-cookies', async (event) => {
    if (!isMainWindowSender(event)) throw new Error('Main window access required.');
    return clearCookies();
  });
  ipcMain.handle('settings-maintenance:clear-site-data', async (event) => {
    if (!isMainWindowSender(event)) throw new Error('Main window access required.');
    return clearSiteData();
  });
  ipcMain.handle('settings-maintenance:clear-downloads', async () => clearDownloads());
}
