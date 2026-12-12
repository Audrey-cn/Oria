import { ipcMain } from 'electron';
import { isWslPath, convertPath, detectWslDistro } from './service';

export function registerWslPathIpc(): void {
  ipcMain.handle('wsl-path:convert', async (_event, path: string, target: 'wsl' | 'windows') => {
    try {
      return convertPath(path, target);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('wsl-path:detect-distro', async () => {
    try {
      return detectWslDistro();
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('wsl-path:is-wsl-path', async (_event, path: string) => {
    try {
      return isWslPath(path);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
}
