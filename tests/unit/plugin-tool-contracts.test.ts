import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { readPluginManifest } from '../../electron/modules/plugins/plugin-manifest';
import { PluginCapabilityStore } from '../../electron/modules/tool-registry/capability-registry';
import { buildPluginAgentTools } from '../../electron/modules/tool-registry/tool-builder';

const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('typed plugin tool contracts', () => {
  it('reads typed contracts while retaining the legacy tool-name list', () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-plugin-contract-'));
    temporaryRoots.push(root);
    mkdirSync(join(root, '.codex-plugin'));
    writeFileSync(
      join(root, '.codex-plugin', 'plugin.json'),
      JSON.stringify({
        name: 'typed-plugin',
        tools: [
          {
            name: 'inspect',
            description: 'Inspect a typed resource.',
            inputSchema: {
              type: 'object',
              properties: { resource: { type: 'string' } },
              required: ['resource'],
            },
          },
          'legacy',
        ],
      })
    );

    const manifest = readPluginManifest(root).manifest;
    expect(manifest?.tools).toEqual(['inspect', 'legacy']);
    expect(manifest?.toolContracts).toEqual([
      {
        name: 'inspect',
        description: 'Inspect a typed resource.',
        inputSchema: {
          type: 'object',
          properties: { resource: { type: 'string' } },
          required: ['resource'],
        },
      },
      { name: 'legacy' },
    ]);
  });

  it('preserves typed contracts through capability registration and execution', async () => {
    const store = new PluginCapabilityStore();
    const capabilities = store.setPluginCapabilities([
      {
        pluginId: 'typed',
        pluginName: 'Typed Plugin',
        enabled: true,
        permissions: ['read'],
        tools: ['inspect'],
        toolContracts: [
          {
            name: 'inspect',
            description: 'Inspect a typed resource.',
            inputSchema: {
              type: 'object',
              properties: { resource: { type: 'string' } },
              required: ['resource'],
            },
          },
        ],
        skills: [],
        commands: [],
      },
    ]);
    const execute = vi.fn(async () => 'ok');
    const [tool] = buildPluginAgentTools(
      new Map(capabilities.map((capability) => [capability.id, capability])),
      execute
    );

    expect(tool.description).toBe('Inspect a typed resource.');
    expect(tool.inputSchema).toEqual({
      type: 'object',
      properties: { resource: { type: 'string' } },
      required: ['resource'],
    });
    await expect(
      tool.execute({ resource: 'project' }, { agentId: 'test', iteration: 1, sessionId: 'session' })
    ).resolves.toBe('ok');
    expect(execute).toHaveBeenCalledWith(
      'typed',
      'inspect',
      { resource: 'project' },
      expect.objectContaining({ agentId: 'test', iteration: 1, sessionId: 'session' })
    );
  });
});
