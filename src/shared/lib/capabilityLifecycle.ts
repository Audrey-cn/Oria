export const CAPABILITIES_CHANGED_EVENT = 'oria:capabilities-changed';

export function notifyCapabilitiesChanged(): void {
  window.dispatchEvent(new Event(CAPABILITIES_CHANGED_EVENT));
}

export function normalizeCapabilityId(id: string): string {
  const name = id.trim().toLowerCase();
  return name.replace(/[^\p{L}\p{N}]/gu, '') || name;
}

// These capabilities are managed by the Plugins UI, even when the runtime
// also exposes a matching MCP server or discovery entry.
export function isManagedBuiltinConnector(id: string): boolean {
  const normalized = normalizeCapabilityId(id);
  return normalized === 'cuadriver' || normalized === 'superpowers';
}

/** The desktop install path only activates files shipped with the application. */
export async function activateBundledSuperpowers(): Promise<void> {
  const plugins = window.electronAPI?.plugins;
  if (!plugins?.installOrUpdateBuiltin) return;
  const builtins = await plugins.listBuiltin?.();
  if (
    builtins?.some(({ id, installed }) => normalizeCapabilityId(id) === 'superpowers' && installed)
  ) {
    return;
  }
  await plugins.installOrUpdateBuiltin('superpowers');
  notifyCapabilitiesChanged();
}
