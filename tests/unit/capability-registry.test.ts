import { describe, expect, it, vi } from 'vitest';
import {
  CapabilityRegistry,
  PluginCapabilityStore,
} from '../../electron/modules/tool-registry/capability-registry';
import type {
  PluginCapabilityDescriptor,
  CapabilityHandle,
  PluginCapabilityRegistration,
} from '../../electron/modules/tool-registry/types';

// ── CapabilityRegistry ─────────────────────────────────────────────────

function makeDescriptor(
  overrides: Partial<PluginCapabilityDescriptor> = {}
): PluginCapabilityDescriptor {
  return {
    id: 'cap-1',
    name: 'test-cap',
    description: 'A test capability',
    pluginId: 'plugin-1',
    fields: [],
    ...overrides,
  };
}

function makeHandle(): CapabilityHandle {
  return {
    get: vi.fn().mockResolvedValue('value'),
    set: vi.fn().mockResolvedValue(undefined),
  };
}

describe('CapabilityRegistry', () => {
  describe('registerCapability / getCapabilityDescriptor', () => {
    it('registers and retrieves by name', () => {
      const reg = new CapabilityRegistry();
      const desc = makeDescriptor();
      const handle = makeHandle();
      reg.registerCapability(desc, handle);

      expect(reg.getCapabilityDescriptor('test-cap')).toEqual(desc);
    });

    it('returns undefined for unknown name', () => {
      const reg = new CapabilityRegistry();
      expect(reg.getCapabilityDescriptor('unknown')).toBeUndefined();
    });
  });

  describe('getCapabilityHandle', () => {
    it('returns registered handle', () => {
      const reg = new CapabilityRegistry();
      const desc = makeDescriptor();
      const handle = makeHandle();
      reg.registerCapability(desc, handle);

      expect(reg.getCapabilityHandle('cap-1')).toBe(handle);
    });

    it('returns undefined for unknown id', () => {
      const reg = new CapabilityRegistry();
      expect(reg.getCapabilityHandle('unknown')).toBeUndefined();
    });
  });

  describe('unregisterCapability', () => {
    it('removes descriptor and handle', () => {
      const reg = new CapabilityRegistry();
      const desc = makeDescriptor();
      const handle = makeHandle();
      reg.registerCapability(desc, handle);
      reg.unregisterCapability('cap-1');

      expect(reg.getCapabilityDescriptor('test-cap')).toBeUndefined();
      expect(reg.getCapabilityHandle('cap-1')).toBeUndefined();
    });
  });

  describe('unregisterPluginCapabilities', () => {
    it('removes all capabilities for a plugin', () => {
      const reg = new CapabilityRegistry();
      reg.registerCapability(
        makeDescriptor({ id: 'c1', name: 'cap-a', pluginId: 'p1' }),
        makeHandle()
      );
      reg.registerCapability(
        makeDescriptor({ id: 'c2', name: 'cap-b', pluginId: 'p1' }),
        makeHandle()
      );
      reg.registerCapability(
        makeDescriptor({ id: 'c3', name: 'cap-c', pluginId: 'p2' }),
        makeHandle()
      );

      reg.unregisterPluginCapabilities('p1');

      expect(reg.getCapabilityDescriptor('cap-a')).toBeUndefined();
      expect(reg.getCapabilityDescriptor('cap-b')).toBeUndefined();
      expect(reg.getCapabilityDescriptor('cap-c')).toBeDefined();
    });
  });

  describe('getCapabilitiesRegistry', () => {
    it('get() resolves handle for registered capability', async () => {
      const reg = new CapabilityRegistry();
      const handle = makeHandle();
      reg.registerCapability(makeDescriptor({ id: 'cap-1', name: 'test-cap' }), handle);

      const registry = reg.getCapabilitiesRegistry();
      // get() passes name to getCapabilityHandle which looks up by id
      const result = await registry.get('cap-1');
      expect(result).toBe(handle);
    });

    it('get() rejects for unknown capability', async () => {
      const reg = new CapabilityRegistry();
      const registry = reg.getCapabilitiesRegistry();
      await expect(registry.get('unknown')).rejects.toThrow(
        'Capability "unknown" is not available'
      );
    });

    it('list() returns all descriptors', async () => {
      const reg = new CapabilityRegistry();
      reg.registerCapability(makeDescriptor({ id: 'c1', name: 'a' }), makeHandle());
      reg.registerCapability(makeDescriptor({ id: 'c2', name: 'b' }), makeHandle());

      const registry = reg.getCapabilitiesRegistry();
      const list = await registry.list();
      expect(list).toHaveLength(2);
    });

    it('list() returns empty array when nothing registered', async () => {
      const reg = new CapabilityRegistry();
      const registry = reg.getCapabilitiesRegistry();
      const list = await registry.list();
      expect(list).toEqual([]);
    });
  });
});

// ── PluginCapabilityStore ──────────────────────────────────────────────

function makeRegistration(
  overrides: Partial<PluginCapabilityRegistration> = {}
): PluginCapabilityRegistration {
  return {
    pluginId: 'plugin-1',
    pluginName: 'TestPlugin',
    enabled: true,
    permissions: ['read'],
    tools: ['tool-a', 'tool-b'],
    skills: ['skill-x'],
    commands: ['cmd-y'],
    ...overrides,
  };
}

describe('PluginCapabilityStore', () => {
  describe('setPluginCapabilities', () => {
    it('registers tools, skills, and commands', () => {
      const store = new PluginCapabilityStore();
      const result = store.setPluginCapabilities([makeRegistration()]);

      expect(result.length).toBe(4); // 2 tools + 1 skill + 1 command
      const kinds = result.map((c) => c.kind);
      expect(kinds).toContain('tool');
      expect(kinds).toContain('skill');
      expect(kinds).toContain('command');
    });

    it('skips disabled registrations', () => {
      const store = new PluginCapabilityStore();
      const result = store.setPluginCapabilities([makeRegistration({ enabled: false })]);
      expect(result).toEqual([]);
    });

    it('replaces previous capabilities', () => {
      const store = new PluginCapabilityStore();
      store.setPluginCapabilities([makeRegistration()]);
      const result = store.setPluginCapabilities([
        makeRegistration({ tools: ['only-one'], skills: [], commands: [] }),
      ]);
      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('only-one');
    });

    it('generates correct plugin IDs', () => {
      const store = new PluginCapabilityStore();
      const result = store.setPluginCapabilities([makeRegistration()]);
      for (const cap of result) {
        expect(cap.id).toMatch(/^plugin:plugin-1:/);
      }
    });

    it('sets source to plugin', () => {
      const store = new PluginCapabilityStore();
      const result = store.setPluginCapabilities([makeRegistration()]);
      for (const cap of result) {
        expect(cap.source).toBe('plugin');
      }
    });
  });

  describe('getVisibleCapabilities', () => {
    it('sorts by source, pluginName, kind, name', () => {
      const store = new PluginCapabilityStore();
      store.setPluginCapabilities([
        makeRegistration({
          pluginId: 'p1',
          pluginName: 'ZPlugin',
          tools: ['z-tool'],
          skills: [],
          commands: [],
        }),
        makeRegistration({
          pluginId: 'p2',
          pluginName: 'APlugin',
          tools: ['a-tool'],
          skills: [],
          commands: [],
        }),
      ]);

      const result = store.getVisibleCapabilities();
      expect(result[0].name).toBe('a-tool');
      expect(result[1].name).toBe('z-tool');
    });
  });

  describe('getCapabilities', () => {
    it('returns the internal map', () => {
      const store = new PluginCapabilityStore();
      store.setPluginCapabilities([makeRegistration()]);
      const map = store.getCapabilities();
      expect(map.size).toBe(4);
    });
  });
});
