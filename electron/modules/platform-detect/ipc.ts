import { ipcMain } from 'electron';
import { detectPlatform, checkDependency, suggestInstallations } from './service';

export function registerPlatformDetectIpc(): void {
  ipcMain.handle('platform-detect:info', async () => {
    try {
      return await detectPlatform();
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('platform-detect:check-dependency', async (_event, name: string) => {
    try {
      return await checkDependency(name);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('platform-detect:suggest-installations', async (_event, missing: string[]) => {
    try {
      return await suggestInstallations(missing);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
}
