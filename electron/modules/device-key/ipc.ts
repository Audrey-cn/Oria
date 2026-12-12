import { ipcMain } from 'electron';
import { getDeviceKey, generateDeviceKey, rotateDeviceKey, signPayload } from './service';
import { windowRegistryService } from '../window-registry';

type DeviceKeyIpcEvent = {
  sender?: { id?: number; isDestroyed?: () => boolean };
};

function mainWindowAuthorized(event: DeviceKeyIpcEvent | null | undefined): boolean {
  const sender = event?.sender;
  if (sender?.isDestroyed?.() === true || typeof sender?.id !== 'number') return false;
  return windowRegistryService.getByWebContentsId(sender.id)?.type === 'main';
}

export function registerDeviceKeyIpc(): void {
  ipcMain.handle('device-key:get', async () => {
    try {
      const pair = getDeviceKey();
      if (!pair) return null;
      return {
        deviceId: pair.deviceId,
        createdAt: pair.createdAt,
        lastUsedAt: pair.lastUsedAt,
      };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('device-key:generate', async (event) => {
    try {
      if (!mainWindowAuthorized(event)) throw new Error('Main window access required.');
      const pair = generateDeviceKey();
      return {
        deviceId: pair.deviceId,
        createdAt: pair.createdAt,
        lastUsedAt: pair.lastUsedAt,
      };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('device-key:rotate', async (event) => {
    try {
      if (!mainWindowAuthorized(event)) throw new Error('Main window access required.');
      const pair = rotateDeviceKey();
      return {
        deviceId: pair.deviceId,
        createdAt: pair.createdAt,
        lastUsedAt: pair.lastUsedAt,
      };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('device-key:sign', async (event, payload: string) => {
    try {
      if (!mainWindowAuthorized(event)) throw new Error('Main window access required.');
      return signPayload(payload);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
}
