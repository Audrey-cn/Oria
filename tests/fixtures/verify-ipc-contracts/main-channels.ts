const ORIA_CORE_RUNTIME_CHANNELS = {
  readWindowBelow: 'oria-engine:read-window-below',
};
const FIXED_CHANNEL = 'fixture:fixed';

ipcMain.handle('fixture:string', () => undefined);
ipcMain.handle(ch('fixture:wrapped-handle'), () => undefined);
ipcMain.on(ch('fixture:wrapped-on'), () => undefined);
ipcMain.handle(FIXED_CHANNEL, () => undefined);
ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.readWindowBelow, () => undefined);
ipcMain.handle(ORIA_CORE_RUNTIME_CHANNELS.readWindowBelwo, () => undefined);
ipcMain.handle(OTHER_CHANNELS.readWindowBelow, () => undefined);
