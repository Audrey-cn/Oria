import {
  buildBotCapabilityManifest,
  type BotCapabilityConnector,
  type BotCapabilityInput,
} from '../../../shared/lib/botCapabilityManifest';
import {
  CAPABILITIES_CHANGED_EVENT,
  isManagedBuiltinConnector,
} from '../../../shared/lib/capabilityLifecycle';
import { readBotBackendConfig } from '../../../shared/lib/botBackendStorage';

const TTL_MS = 60_000;
const READ_TIMEOUT_MS = 1_500;
const BOT_COMPANION_CHANGED_EVENT = 'oria:bot-companion-changed';
const DEFAULT_COMPANION_CHANGED_EVENT = 'oria:default-companion-changed';

type Entry = { at: number; value: Omit<BotCapabilityInput, 'slug' | 'engine'> };
const cache = new Map<string, Entry>();
let subscribed = false;

let warmSlugs: readonly string[] = [];

export function invalidateBotCapabilityCache(): void {
  // Entries stay usable as stale data for a send that cannot wait; refresh them in the background.
  for (const entry of cache.values()) entry.at = 0;
  if (warmSlugs.length) void warmBotCapabilities(warmSlugs);
}

/** Fills the cache ahead of a send. Never throws. */
export function warmBotCapabilities(slugs: readonly string[]): Promise<void> {
  warmSlugs = slugs;
  return readBotCapabilityManifest(slugs).then(
    () => undefined,
    () => undefined
  );
}

function cachedInputs(slugs: readonly string[]): BotCapabilityInput[] {
  return slugs.map((slug) => {
    const engine = readBotBackendConfig(slug).engine;
    const value = engine === 'oriaCore' ? cache.get(slug)?.value : undefined;
    return { slug, engine, ...(value ?? {}) };
  });
}

/** Send-path read: cached data (possibly stale) when the refresh is not ready within maxWaitMs. */
export async function readBotCapabilityManifestFast(
  slugs: readonly string[],
  maxWaitMs = 100
): Promise<Record<string, string>> {
  warmSlugs = slugs;
  const fresh = readBotCapabilityManifest(slugs);
  fresh.catch(() => undefined);
  const timeout = new Promise<undefined>((resolve) =>
    setTimeout(() => resolve(undefined), maxWaitMs)
  );
  return (await Promise.race([fresh, timeout])) ?? buildBotCapabilityManifest(cachedInputs(slugs));
}

function subscribe(): void {
  if (subscribed || typeof window === 'undefined') return;
  subscribed = true;
  window.addEventListener(CAPABILITIES_CHANGED_EVENT, invalidateBotCapabilityCache);
  window.addEventListener(BOT_COMPANION_CHANGED_EVENT, invalidateBotCapabilityCache);
  window.addEventListener(DEFAULT_COMPANION_CHANGED_EVENT, invalidateBotCapabilityCache);
  window.electronAPI?.oriaCoreRuntime?.onProfilesChanged?.(invalidateBotCapabilityCache);
}

function withTimeout<T>(promise: Promise<T>): Promise<T | undefined> {
  return Promise.race([
    promise.catch(() => undefined),
    new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), READ_TIMEOUT_MS)),
  ]);
}

async function readProfile(slug: string): Promise<Entry['value'] | undefined> {
  const api = window.electronAPI?.oriaCoreRuntime;
  if (!api?.describeProfile) return undefined;
  const profile = slug === 'default' ? null : slug;
  const [description, workspace] = await Promise.all([
    withTimeout(Promise.resolve(api.describeProfile({ profile }))),
    withTimeout(Promise.resolve(api.getWorkspaceConfig?.({ profile }))),
  ]);
  if (!description) return undefined;
  const connectors: BotCapabilityConnector[] = (description.mcpServers ?? [])
    .filter((server) => !isManagedBuiltinConnector(server.name))
    .map((server) => ({ id: server.name, enabled: server.enabled }));
  const values = workspace?.values;
  const cwd = values?.terminalCwd?.trim();
  // Alias only. A host address or user is never part of the summary.
  const alias = values?.sshHost?.trim() ? values.deviceAlias?.trim() : '';
  return {
    model: description.model?.default || undefined,
    connectors,
    ...(alias ? { sshAlias: alias } : {}),
    hasWorkspace: !!cwd && cwd !== '.',
  };
}

/** Connector facts for one Bot, cached; undefined when they cannot be read right now. */
export async function readBotConnectors(
  slug: string
): Promise<readonly BotCapabilityConnector[] | undefined> {
  subscribe();
  const hit = cache.get(slug);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value.connectors;
  const value = await readProfile(slug).catch(() => undefined);
  if (!value) return hit?.value.connectors;
  cache.set(slug, { at: Date.now(), value });
  return value.connectors;
}

/** Summaries for a roster; a Bot whose data cannot be read keeps engine-only facts. */
export async function readBotCapabilityManifest(
  slugs: readonly string[]
): Promise<Record<string, string>> {
  subscribe();
  const inputs = await Promise.all(
    slugs.map(async (slug): Promise<BotCapabilityInput> => {
      const engine = readBotBackendConfig(slug).engine;
      if (engine !== 'oriaCore') return { slug, engine };
      const hit = cache.get(slug);
      let value = hit && Date.now() - hit.at < TTL_MS ? hit.value : undefined;
      if (!value) {
        value = (await readProfile(slug).catch(() => undefined)) ?? hit?.value;
        if (value) cache.set(slug, { at: Date.now(), value });
      }
      return { slug, engine, ...(value ?? {}) };
    })
  );
  return buildBotCapabilityManifest(inputs);
}
