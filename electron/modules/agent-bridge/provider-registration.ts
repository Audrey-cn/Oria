import type { AgentBridgeConfig } from './types-internal';
import { loggerService } from '../logger';

const log = loggerService.createModuleLogger('agent-bridge');

/** Keep the shared provider registry aligned with the model chosen for native runs. */
export async function registerProviderFromConfig(config: AgentBridgeConfig): Promise<void> {
  try {
    const { providerRegistryService } = await import('../provider-registry');
    const provider = await providerRegistryService.createFromConfig({
      providerId: config.providerId,
      providerType: config.providerId,
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
    });
    providerRegistryService.register(config.providerId, provider);
  } catch {
    /* Provider discovery is non-blocking; the native model client reports run errors. */
  }
  log.info('Agent configured', { providerId: config.providerId, modelId: config.modelId });
}
