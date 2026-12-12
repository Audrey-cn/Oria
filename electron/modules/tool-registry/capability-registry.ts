/**
 * Capability registry — manage plugin capability descriptors and handles.
 *
 * Extracted from ToolRegistryService so capability registration and lookup can
 * evolve independently of tool building and approval.
 */

import type {
  PluginCapabilityDescriptor,
  CapabilityHandle,
  CapabilitiesRegistry,
  PluginCapabilityRegistration,
  ToolCapability,
  ToolCapabilityKind,
} from './types';

export class CapabilityRegistry {
  private capabilityDescriptors: Map<string, PluginCapabilityDescriptor> = new Map();
  private capabilityHandles: Map<string, CapabilityHandle> = new Map();

  // ── Descriptor / handle CRUD ──────────────────────────────────────────────

  registerCapability(descriptor: PluginCapabilityDescriptor, handle: CapabilityHandle): void {
    this.capabilityDescriptors.set(descriptor.id, descriptor);
    this.capabilityHandles.set(descriptor.id, handle);
  }

  unregisterCapability(capabilityId: string): void {
    this.capabilityDescriptors.delete(capabilityId);
    this.capabilityHandles.delete(capabilityId);
  }

  unregisterPluginCapabilities(pluginId: string): void {
    for (const [id, desc] of this.capabilityDescriptors) {
      if (desc.pluginId === pluginId) {
        this.capabilityDescriptors.delete(id);
        this.capabilityHandles.delete(id);
      }
    }
  }

  getCapabilityDescriptor(name: string): PluginCapabilityDescriptor | undefined {
    for (const desc of this.capabilityDescriptors.values()) {
      if (desc.name === name) return desc;
    }
    return undefined;
  }

  getCapabilityHandle<T = unknown>(name: string): CapabilityHandle<T> | undefined {
    return this.capabilityHandles.get(name) as CapabilityHandle<T> | undefined;
  }

  getCapabilitiesRegistry(): CapabilitiesRegistry {
    return {
      get: <T = unknown>(name: string): Promise<CapabilityHandle<T>> => {
        const handle = this.getCapabilityHandle<T>(name);
        if (!handle) {
          return Promise.reject(
            new Error(
              `Capability "${name}" is not available. No plugin has registered this capability.`
            )
          );
        }
        return Promise.resolve(handle);
      },
      list: (): Promise<PluginCapabilityDescriptor[]> =>
        Promise.resolve(Array.from(this.capabilityDescriptors.values())),
    };
  }
}

// ── Plugin capabilities ─────────────────────────────────────────────────────

export class PluginCapabilityStore {
  private capabilities: Map<string, ToolCapability> = new Map();

  setPluginCapabilities(registrations: PluginCapabilityRegistration[]): ToolCapability[] {
    const nextCapabilities = new Map<string, ToolCapability>();

    for (const registration of registrations) {
      if (!registration.enabled) continue;

      const base = {
        source: 'plugin' as const,
        enabled: true,
        pluginId: registration.pluginId,
        pluginName: registration.pluginName,
        manifestVersion: registration.manifestVersion,
        permissions: [...registration.permissions],
      };

      const toolContracts = new Map(
        (registration.toolContracts ?? []).map((contract) => [contract.name, contract])
      );
      for (const capability of buildPluginCapabilities(
        registration.tools,
        'tool',
        base,
        toolContracts
      )) {
        nextCapabilities.set(capability.id, capability);
      }
      for (const capability of buildPluginCapabilities(registration.skills, 'skill', base)) {
        nextCapabilities.set(capability.id, capability);
      }
      for (const capability of buildPluginCapabilities(registration.commands, 'command', base)) {
        nextCapabilities.set(capability.id, capability);
      }
    }

    this.capabilities = nextCapabilities;
    return this.getVisibleCapabilities();
  }

  getVisibleCapabilities(): ToolCapability[] {
    return Array.from(this.capabilities.values()).sort((a, b) => {
      const source = a.source.localeCompare(b.source);
      if (source !== 0) return source;
      const plugin = (a.pluginName || '').localeCompare(b.pluginName || '');
      if (plugin !== 0) return plugin;
      const kind = a.kind.localeCompare(b.kind);
      if (kind !== 0) return kind;
      return a.name.localeCompare(b.name);
    });
  }

  getCapabilities(): Map<string, ToolCapability> {
    return this.capabilities;
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function buildPluginCapabilities(
  names: string[],
  kind: ToolCapabilityKind,
  base: Omit<ToolCapability, 'id' | 'name' | 'kind'>,
  toolContracts: ReadonlyMap<string, import('./types').PluginToolContract> = new Map()
): ToolCapability[] {
  return names
    .map((name) => name.trim())
    .filter(Boolean)
    .map((name) => {
      const contract = kind === 'tool' ? toolContracts.get(name) : undefined;
      return {
        ...base,
        id: `plugin:${base.pluginId}:${kind}:${normalizeCapabilityId(name)}`,
        name,
        kind,
        ...(contract?.description ? { description: contract.description } : {}),
        ...(contract?.inputSchema ? { inputSchema: contract.inputSchema } : {}),
      };
    });
}

function normalizeCapabilityId(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
