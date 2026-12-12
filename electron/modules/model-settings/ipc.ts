import { homedir } from 'node:os';
import { join } from 'node:path';
import { BrowserWindow, dialog, ipcMain } from 'electron';
import { z } from 'zod';
import { modelSettingsService } from './service';
import type { ProviderConfigUpdate } from './types';
import { windowRegistryService } from '../window-registry';
import { validateInput } from '../../shared/ipc-validation';
import { isLoopbackHost } from '../../shared/url-safety';

type ModelSettingsIpcEvent = {
  sender?: { id?: number; isDestroyed?: () => boolean };
};

function assertMainWindowAuthorized(event: ModelSettingsIpcEvent | null | undefined): void {
  const sender = event?.sender;
  if (
    sender?.isDestroyed?.() === true ||
    typeof sender?.id !== 'number' ||
    windowRegistryService.getByWebContentsId(sender.id)?.type !== 'main'
  ) {
    throw new Error('Main window access required.');
  }
}

// Ping, diagnose and refresh send the stored API key to this base URL, so a
// remote endpoint must be HTTPS. Local runtimes (Ollama, LM Studio, vLLM) ship
// plain-HTTP loopback defaults, which stay allowed.
const providerBaseUrlSchema = z.string().refine((value) => {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:') return true;
    return url.protocol === 'http:' && isLoopbackHost(url.hostname);
  } catch {
    return false;
  }
}, 'Provider base URL must use HTTPS, or HTTP for a localhost address.');

export function registerModelSettingsIpc(): void {
  // Path selection only. Neither draft grants workspace access or needs file contents.
  ipcMain.handle('settings:pick-local-path', async (event, purpose: unknown) => {
    assertMainWindowAuthorized(event);
    if (purpose !== 'ssh-private-key' && purpose !== 'plugin-source') {
      throw new TypeError('Unknown settings path purpose.');
    }
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (
      !owner ||
      owner.isDestroyed() ||
      !event.senderFrame ||
      event.senderFrame !== event.sender.mainFrame
    ) {
      throw new Error('Main window access required.');
    }
    const options: Electron.OpenDialogOptions =
      purpose === 'ssh-private-key'
        ? { properties: ['openFile', 'showHiddenFiles'], defaultPath: join(homedir(), '.ssh') }
        : { properties: ['openDirectory'] };
    const result = await dialog.showOpenDialog(owner, options);
    if (result.canceled || owner.isDestroyed()) return null;
    assertMainWindowAuthorized(event);
    if (event.senderFrame !== event.sender.mainFrame) return null;
    return result.filePaths[0] ?? null;
  });

  ipcMain.handle('settings:get', async () => {
    return modelSettingsService.get();
  });

  ipcMain.handle('settings:set', async (event, updates: Record<string, unknown>) => {
    assertMainWindowAuthorized(event);
    return modelSettingsService.set(updates);
  });

  ipcMain.handle('settings:provider:get', async (_event, providerId: string) => {
    return modelSettingsService.getProviderConfig(providerId);
  });

  ipcMain.handle('settings:model:context', async (_event, providerId: string, modelId: string) => {
    return modelSettingsService.getModelContext(providerId, modelId);
  });

  ipcMain.handle('settings:provider:set', async (event, update: ProviderConfigUpdate) => {
    assertMainWindowAuthorized(event);
    if (update.baseUrl !== undefined) {
      const check = validateInput(providerBaseUrlSchema, update.baseUrl);
      if (!check.ok) throw new Error(check.error);
    }
    return modelSettingsService.setProviderConfig(update);
  });

  ipcMain.handle('settings:provider:delete', async (event, providerId: string) => {
    assertMainWindowAuthorized(event);
    return modelSettingsService.deleteProviderConfig(providerId);
  });

  ipcMain.handle('settings:provider:models', async (event, providerId: string) => {
    assertMainWindowAuthorized(event);
    return modelSettingsService.listProviderModels(providerId);
  });

  ipcMain.handle('settings:provider:ping', async (event, providerId: string) => {
    assertMainWindowAuthorized(event);
    return modelSettingsService.pingProvider(providerId);
  });

  ipcMain.handle('settings:provider:diagnose', async (event, providerId: string) => {
    assertMainWindowAuthorized(event);
    return modelSettingsService.diagnoseProvider(providerId);
  });

  ipcMain.handle(
    'settings:provider:diagnose-draft',
    async (
      event,
      update: {
        providerId: string;
        providerType?: string;
        baseUrl?: string;
        modelListPath?: string;
        apiKey?: string;
      }
    ) => {
      assertMainWindowAuthorized(event);
      return modelSettingsService.diagnoseProviderDraft(update);
    }
  );

  ipcMain.handle('settings:provider:refresh-models', async (event, providerId: string) => {
    assertMainWindowAuthorized(event);
    return modelSettingsService.refreshProviderModels(providerId);
  });
}
