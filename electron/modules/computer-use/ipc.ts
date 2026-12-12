import { app, BrowserWindow, globalShortcut, ipcMain } from 'electron';
import { browserRuntimeService } from '../browser/service';
import {
  configureComputerUseEmergencyStop,
  emergencyStopComputerUse,
  registerComputerUseEmergencyStopListener,
  startComputerUse,
  updateScreenshot,
  getComputerUseState,
  subscribeStateChange,
} from './service';
import type { ComputerUseState } from './service';
import { windowRegistryService } from '../window-registry';
import { isEnabled } from '../../shared/featureFlags';

const MAX_SCREENSHOT_BYTES = 16 * 1024 * 1024;
const MAX_SCREENSHOT_BASE64_LENGTH = Math.ceil(MAX_SCREENSHOT_BYTES / 3) * 4 + 4;
const SCREENSHOT_DATA_URL_PATTERN = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/;

type ComputerUseIpcEvent = {
  sender: { id: number; isDestroyed?: () => boolean };
};

function isMainWindow(event: ComputerUseIpcEvent): boolean {
  return (
    event.sender.isDestroyed?.() !== true &&
    windowRegistryService.getByWebContentsId(event.sender.id)?.type === 'main'
  );
}

function mainWindowRequired() {
  return { ok: false as const, error: 'Main window access required.' };
}

function requireComputerUseFlag(): void {
  if (!isEnabled('enableComputerUse')) {
    throw new Error('Computer Use is disabled by feature flag enableComputerUse.');
  }
}

function validateScreenshotDataUrl(dataUrl: unknown): string {
  if (typeof dataUrl !== 'string') throw new Error('Screenshot must be an image data URL.');
  const match = SCREENSHOT_DATA_URL_PATTERN.exec(dataUrl);
  if (!match) throw new Error('Screenshot must be a PNG, JPEG, or WebP data URL.');
  const [, mimeSubtype, encoded] = match;
  if (encoded.length > MAX_SCREENSHOT_BASE64_LENGTH) {
    throw new Error('Screenshot exceeds the 16 MiB limit.');
  }
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length === 0 || bytes.length > MAX_SCREENSHOT_BYTES) {
    throw new Error('Screenshot exceeds the 16 MiB limit.');
  }
  const hasExpectedSignature =
    (mimeSubtype === 'png' &&
      bytes.length >= 8 &&
      bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) ||
    (mimeSubtype === 'jpeg' &&
      bytes.length >= 3 &&
      bytes[0] === 0xff &&
      bytes[1] === 0xd8 &&
      bytes[2] === 0xff) ||
    (mimeSubtype === 'webp' &&
      bytes.length >= 12 &&
      bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
      bytes.subarray(8, 12).toString('ascii') === 'WEBP');
  if (!hasExpectedSignature) throw new Error('Screenshot image signature does not match its MIME.');
  return dataUrl;
}

function broadcastState(state: ComputerUseState): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (windowRegistryService.getByWebContentsId(win.webContents.id)?.type !== 'main') continue;
    win.webContents.send('computer-use:state-changed', state);
  }
}

export function registerComputerUseIpc(): void {
  subscribeStateChange(broadcastState);
  const disposeShortcuts = configureComputerUseEmergencyStop(globalShortcut);
  const disposeBrowserStop = registerComputerUseEmergencyStopListener(() =>
    browserRuntimeService.close()
  );
  app.once('will-quit', () => {
    disposeBrowserStop();
    disposeShortcuts();
  });

  ipcMain.handle('computer-use:start', async (event, action: string) => {
    if (!isMainWindow(event)) return mainWindowRequired();
    requireComputerUseFlag();
    try {
      if (typeof action !== 'string' || !action.trim() || action.length > 2_048) {
        throw new Error('Computer Use action must be between 1 and 2048 characters.');
      }
      startComputerUse(action.trim(), 'ipc');
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('computer-use:stop', async (event) => {
    if (!isMainWindow(event)) return mainWindowRequired();
    requireComputerUseFlag();
    try {
      await emergencyStopComputerUse();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  ipcMain.handle('computer-use:get-state', async (event) => {
    if (!isMainWindow(event)) return mainWindowRequired();
    requireComputerUseFlag();
    return getComputerUseState();
  });

  ipcMain.handle('computer-use:update-screenshot', async (event, dataUrl: string) => {
    if (!isMainWindow(event)) return mainWindowRequired();
    requireComputerUseFlag();
    try {
      updateScreenshot(validateScreenshotDataUrl(dataUrl));
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
}
