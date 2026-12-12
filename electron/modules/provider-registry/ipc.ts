import { ipcMain } from 'electron';
import { isMainWindowSender } from '../window-registry';
import { providerRegistryService } from './service';
import type { RuntimeModelConfig } from '../model-settings/types';
import type { ChatCompletionOptions } from './types';

export function registerProviderRegistryIpc(): void {
  ipcMain.handle('provider-registry:list', async () => {
    return providerRegistryService.list();
  });

  ipcMain.handle('provider-registry:validate', async (_event, providerId: string) => {
    const provider = providerRegistryService.get(providerId);
    if (!provider) return { ok: false, latencyMs: 0, error: 'Provider not registered.' };
    return provider.validate();
  });

  ipcMain.handle('provider-registry:list-models', async (_event, providerId: string) => {
    const provider = providerRegistryService.get(providerId);
    if (!provider) throw new Error('Provider not registered.');
    return provider.listModels();
  });

  ipcMain.handle(
    'provider-registry:chat-completion',
    async (
      event,
      providerId: string,
      _config: RuntimeModelConfig,
      options: ChatCompletionOptions
    ) => {
      if (!isMainWindowSender(event)) throw new Error('Main window access required.');
      // Never trust renderer-supplied baseUrl/apiKey overrides; use only registered main-process providers.
      const registered = providerRegistryService.get(providerId);
      if (!registered) {
        throw new Error(`Provider "${providerId}" is not registered.`);
      }
      return registered.chatCompletion(options);
    }
  );

  ipcMain.handle(
    'provider-registry:resolve',
    async (_event, providerId: string, config: RuntimeModelConfig) => {
      const provider = providerRegistryService.resolveProvider(providerId, config);
      return { providerId, kind: provider.kind };
    }
  );
}
