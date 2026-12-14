import type { AppSettings } from '../../../../types';
import { readStoredProviderIds } from '../../../../shared/lib/providerStorageKeys';
import type { SelfCheckItem } from '../types';
import { passItem, failItem, warnItem, getElectronApi, elapsed } from '../check-utils';

export async function checkModelProviders(
  settings: AppSettings,
  profile: string | null = null
): Promise<SelfCheckItem> {
  const start = performance.now();
  const core = window.electronAPI?.oriaCore;
  if (typeof core?.listModelOptions === 'function') {
    try {
      const catalog = await core.listModelOptions({ profile, includeUnconfigured: false });
      const configured = catalog.providers.filter((provider) => provider.configured);
      if (configured.length > 0) {
        const active = catalog.sessionCurrent?.provider ?? catalog.current?.provider;
        return passItem(
          'provider-config',
          'provider',
          'Model providers',
          'Checks configured providers',
          `Oria Core providers: ${configured.length}${active ? `; active: ${active}` : ''}`,
          elapsed(start)
        );
      }
    } catch {
      // Retain legacy provider detection when the catalog is unavailable.
    }
  }
  const modelSettings = getElectronApi()?.modelSettings as Record<string, unknown> | undefined;
  const activeProvider = settings.modelProvider || '(none)';

  if (modelSettings?.get) {
    try {
      const result = await (modelSettings.get as () => Promise<Record<string, unknown>>)();
      const providers = result.providers as Record<string, unknown> | undefined;
      const providerCount = providers ? Object.keys(providers).length : 0;
      if (providerCount === 0) {
        return warnItem(
          'provider-config',
          'provider',
          'Model providers',
          'Checks configured providers',
          `No providers configured; active: ${activeProvider}`,
          'Add at least one provider in Settings.',
          elapsed(start)
        );
      }
      return passItem(
        'provider-config',
        'provider',
        'Model providers',
        'Checks configured providers',
        `Providers: ${providerCount}; active: ${activeProvider}`,
        elapsed(start)
      );
    } catch (error) {
      const item = failItem(
        'provider-config',
        'provider',
        'Model providers',
        'Checks configured providers',
        error instanceof Error ? error.message : String(error),
        'Check model settings service.',
        elapsed(start),
        true
      );
      return {
        ...item,
        fixFn: async () => {
          const result = await checkModelProviders(settings, profile);
          return { success: result.status === 'pass', message: result.detail };
        },
      };
    }
  }

  try {
    const storedIds = readStoredProviderIds();
    if (storedIds.length === 0) {
      return warnItem(
        'provider-config',
        'provider',
        'Model providers',
        'Checks configured providers',
        `No providers in local storage; active: ${activeProvider}`,
        'Add at least one provider in Settings.',
        elapsed(start)
      );
    }
    return passItem(
      'provider-config',
      'provider',
      'Model providers',
      'Checks configured providers',
      `Providers in local storage: ${storedIds.length}; active: ${activeProvider}`,
      elapsed(start)
    );
  } catch {
    return warnItem(
      'provider-config',
      'provider',
      'Model providers',
      'Checks configured providers',
      'Could not read provider IDs from local storage.',
      'Check localStorage access.',
      elapsed(start)
    );
  }
}
