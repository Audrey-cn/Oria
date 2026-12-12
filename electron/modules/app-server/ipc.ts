import { ipcMain } from 'electron';
import { isMainWindowSender } from '../window-registry';
import {
  startAppServer,
  stopAppServer,
  isAppServerRunning,
  getAppServerConfig,
  updateAppServerConfig,
} from './service';

export function registerAppServerIpc(): void {
  ipcMain.handle('app-server:start', async (event, customConfig?) => {
    if (!isMainWindowSender(event)) throw new Error('Main window access required.');
    await startAppServer(customConfig);
    return true;
  });

  ipcMain.handle('app-server:stop', async (event) => {
    if (!isMainWindowSender(event)) throw new Error('Main window access required.');
    await stopAppServer();
    return true;
  });

  ipcMain.handle('app-server:status', async () => {
    return isAppServerRunning();
  });

  ipcMain.handle('app-server:get-config', async (event) => {
    if (!isMainWindowSender(event)) throw new Error('Main window access required.');
    return getAppServerConfig();
  });

  ipcMain.handle('app-server:update-config', async (event, updates) => {
    if (!isMainWindowSender(event)) throw new Error('Main window access required.');
    updateAppServerConfig(updates);
    return getAppServerConfig();
  });
}
