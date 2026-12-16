import { getSecretProvider } from '../../../shared/lib/secretProviderCatalog';

type Core = NonNullable<typeof window.electronAPI>['oriaCore'];
export type SearchConfig = Awaited<ReturnType<Core['getToolsetConfig']>>;
type Provider = SearchConfig['providers'][number];

// Only bundled service/key pairs can receive a secret. A plugin's name, prompts or URLs
// must never decide which dashboard opens or which profile credential is written.
const services = [
  { backend: 'tavily', key: 'TAVILY_API_KEY' },
  { backend: 'brave-free', key: 'BRAVE_SEARCH_API_KEY' },
  {
    backend: 'exa',
    key: 'EXA_API_KEY',
    name: 'Exa',
    dashboard: 'https://dashboard.exa.ai/',
    tiered: true,
  },
  { backend: 'firecrawl', key: 'FIRECRAWL_API_KEY' },
  {
    backend: 'keenable',
    key: 'KEENABLE_API_KEY',
    name: 'Keenable',
    dashboard: 'https://app.keenable.ai/',
    tiered: true,
  },
  {
    backend: 'parallel',
    key: 'PARALLEL_API_KEY',
    name: 'Parallel',
    dashboard: 'https://platform.parallel.ai/',
    tiered: true,
  },
  {
    backend: 'perplexity',
    key: 'PERPLEXITY_API_KEY',
    name: 'Perplexity',
    dashboard: 'https://console.perplexity.ai/',
  },
  { backend: 'x_search', key: 'XAI_API_KEY' },
] as const;

// Free and paid rows share the same per-capability pin. Pinning a backend does
// not change the profile's tier, so don't offer a second, ineffective tier switch.
export function sharedTierName(backend: string | null) {
  const service = services.find((entry) => entry.backend === backend);
  if (service && 'tiered' in service) return service.name;
}

export function keylessTavily(provider: Provider) {
  return (
    provider.webBackend === 'tavily' &&
    provider.status === 'ready' &&
    provider.envVars?.some((env) => env.key === 'TAVILY_API_KEY' && env.isSet === false)
  );
}

export function searchKeyService(tool: string, provider: Provider) {
  if (provider.status !== 'needs_keys' && !keylessTavily(provider)) return;
  if (provider.envVars?.length !== 1 || provider.envVars[0].isSet !== false) return;
  const key = provider.envVars[0].key;
  const service = services.find((entry) => entry.key === key);
  if (!service) return;
  if (service.backend === 'x_search') {
    if (tool !== 'x_search') return;
  } else if (
    tool !== 'web' ||
    provider.webBackend !== service.backend ||
    !provider.capabilities.length
  ) {
    return;
  }
  const info = 'dashboard' in service ? service : getSecretProvider(key);
  if (info)
    return { key, name: info.name, dashboard: info.dashboard, optional: keylessTavily(provider) };
}

export function missingSearchKeys(config: SearchConfig) {
  const entries = new Map<string, NonNullable<ReturnType<typeof searchKeyService>>>();
  for (const provider of config.providers) {
    const entry = searchKeyService(config.name, provider);
    if (entry) entries.set(entry.key, entry);
  }
  for (const provider of config.providers) {
    for (const env of provider.envVars ?? []) {
      if (env.isSet) entries.delete(env.key);
    }
  }
  return services.flatMap(({ key }) => entries.get(key) ?? []);
}
