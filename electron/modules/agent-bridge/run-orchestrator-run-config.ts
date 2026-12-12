import type { AgentMessageRequest } from './types';
import type { AgentBridgeConfig } from './types-internal';
import type {
  ModelSettingsRunPort,
  RunOrchestratorCallbacks,
  RunOrchestratorPorts,
} from './run-orchestrator';
import { normalizeWireModelId } from './newcc-model/openai-translate';

/** Resolve only the native kernel's explicit per-provider list. Prompt text, tool output,
 * and renderer-supplied metadata cannot introduce another endpoint or credentials. */
export async function resolveNativeFallbackModels(
  settings: ModelSettingsRunPort,
  primary: AgentBridgeConfig,
  providerId: string | undefined,
  configured: Record<string, string[]> | undefined
): Promise<AgentBridgeConfig[]> {
  if (!providerId || !configured || !Object.hasOwn(configured, providerId)) return [];
  const ids = configured[providerId];
  if (!Array.isArray(ids) || !ids.length || ids.length > 3) return [];
  let available: Set<string>;
  try {
    const provider = (await settings.get()).providers[providerId];
    available = new Set(provider?.models?.map(({ id }) => id));
  } catch {
    // The primary binding is already usable even if the model list is unavailable.
    return [];
  }

  const seen = new Set([normalizeWireModelId(primary.modelId)]);
  const fallbacks: AgentBridgeConfig[] = [];
  for (const id of ids) {
    if (typeof id !== 'string' || !id.trim() || !available.has(id)) continue;
    const wireId = normalizeWireModelId(id);
    if (seen.has(wireId)) continue;
    seen.add(wireId);
    try {
      const candidate = await settings.getRuntimeConfig(providerId, id);
      // Multiple saved providers can share one wire format. A changed endpoint
      // or removed provider must not redirect a run already bound to the primary.
      if (
        candidate.modelId !== id ||
        candidate.providerId !== primary.providerId ||
        candidate.baseUrl !== primary.baseUrl ||
        candidate.chatCompletionPath !== primary.chatCompletionPath
      )
        continue;
      fallbacks.push({ ...candidate, apiKey: primary.apiKey, headers: primary.headers });
    } catch {
      // A stale or unavailable candidate must not block this run or later candidates.
    }
  }
  return fallbacks;
}

export async function resolveRunConfig(
  callbacks: RunOrchestratorCallbacks,
  ports: RunOrchestratorPorts,
  request: AgentMessageRequest
): Promise<{
  runConfig: AgentBridgeConfig | null;
  savedProviderId?: string;
  modelSelectionSource: AgentMessageRequest['modelSelectionSource'];
  trimmed: string;
}> {
  const trimmed = request.message.trim();
  let runConfig = request.runtimeModelConfig ?? null;
  // Runtime provider IDs can collapse several saved providers into one wire format.
  let savedProviderId = runConfig ? request.modelProvider?.trim() : undefined;
  let resolvedModelSelectionSource: AgentMessageRequest['modelSelectionSource'] | undefined =
    request.runtimeModelConfig ? 'request' : undefined;
  if (!runConfig) {
    try {
      const modelSettings = ports.modelSettings;
      const settings = await modelSettings.get();
      const requestedProvider = request.modelProvider?.trim();
      const requestedModel = request.modelName?.trim();
      const providerId = requestedProvider || settings.modelProvider;
      const providerConfig = settings.providers[providerId];
      const modelId =
        requestedModel ||
        (providerId === settings.modelProvider
          ? settings.modelName
          : providerConfig?.models?.[0]?.id);
      if (providerId && modelId) {
        runConfig = await modelSettings.getRuntimeConfig(providerId, modelId);
        savedProviderId = providerId;
        resolvedModelSelectionSource = requestedProvider || requestedModel ? 'request' : 'settings';
      }
    } catch {
      runConfig = null;
    }
  }
  runConfig = runConfig ?? callbacks.getConfig();
  const modelSelectionSource =
    request.modelSelectionSource ?? resolvedModelSelectionSource ?? 'configured-runtime';
  return { runConfig, savedProviderId, modelSelectionSource, trimmed };
}
