import { normalizeCapabilityId } from '../../../electron/shared/connector-discovery';

export {
  isManagedBuiltinConnector,
  normalizeCapabilityId,
} from '../../../electron/shared/connector-discovery';

export const CAPABILITIES_CHANGED_EVENT = 'oria:capabilities-changed';

export function notifyCapabilitiesChanged(): void {
  window.dispatchEvent(new Event(CAPABILITIES_CHANGED_EVENT));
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
