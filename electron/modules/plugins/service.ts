/**
 * Plugin service facade.
 *
 * All logic lives in:
 *   - plugin-registry.ts   — registry management, manifest reading, marketplace entries
 *   - plugin-lifecycle.ts  — install/update/uninstall, marketplace source CRUD, builtin plugins
 *
 * This file merges both into a single `pluginRegistryService` object so
 * consumers (ipc.ts) can continue importing from './service' unchanged.
 */

import { pluginRegistryService as registryCore } from './plugin-registry';
import { lifecycleMethods, type LifecycleMethods } from './plugin-lifecycle';
import { assertValidPluginId } from './plugin-paths';
import { emitCapabilityStateInvalidation } from '../../shared/app-protocol-signals';

const validatedLifecycleMethods: LifecycleMethods = {
  ...lifecycleMethods,
  setBuiltinEnabled: async (id: string, enabled: boolean) => {
    const validId = assertValidPluginId(id);
    if (typeof enabled !== 'boolean') {
      throw new TypeError('Plugin enabled must be a boolean.');
    }
    return lifecycleMethods.setBuiltinEnabled(validId, enabled);
  },
};

// Merge lifecycle methods into the core registry service.
// This is safe because pluginRegistryService is an object literal (not frozen),
// and lifecycle.ts imports it via a plain import (not a snapshot).
const capabilityMutationMethods = new Set<keyof LifecycleMethods>([
  'addLocal',
  'installLocalPackage',
  'remove',
  'addMarketplaceSource',
  'removeMarketplaceSource',
  'refreshMarketplaceSource',
  'installFromMarketplace',
  'updateFromMarketplace',
  'setBuiltinEnabled',
  'installOrUpdateBuiltin',
  'repairBuiltin',
  'repairBuiltinIntegration',
  'uninstallBuiltin',
  'requestBuiltinPermissions',
]);

const invalidatingLifecycleMethods = new Proxy(validatedLifecycleMethods, {
  get(target, property, receiver) {
    const value = Reflect.get(target, property, receiver) as unknown;
    if (
      typeof value !== 'function' ||
      !capabilityMutationMethods.has(property as keyof LifecycleMethods)
    ) {
      return value;
    }
    return async (...args: unknown[]) => {
      const result = await Reflect.apply(value, target, args);
      emitCapabilityStateInvalidation('plugins');
      return result;
    };
  },
});

Object.assign(registryCore, invalidatingLifecycleMethods);

/** Re-export the merged service. */
export const pluginRegistryService = registryCore as typeof registryCore & LifecycleMethods;

/** Re-export the entry type for marketplace listing consumers. */
export type { MarketplacePluginEntry } from './plugin-registry';
