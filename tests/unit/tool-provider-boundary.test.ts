import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { AgentTool } from '@oria/agent-core';
import { describe, expect, it, vi } from 'vitest';
import * as toolBuilder from '@electron/modules/tool-registry/tool-builder';

type DesktopToolProviders = {
  buildBrowserTools: () => AgentTool[];
  buildComputerUseTools: () => AgentTool[];
};

type ResolveDesktopTools = (
  providers: DesktopToolProviders,
  options: {
    browserEnabled: boolean;
    connections: Array<{
      status: string;
      server: { name: string; tools?: unknown[] };
    }>;
  }
) => AgentTool[];

function sentinelTool(name: string): AgentTool {
  return {
    name,
    description: name,
    inputSchema: { type: 'object', properties: {} },
    execute: async () => name,
  } as AgentTool;
}

function resolver(): ResolveDesktopTools | undefined {
  return (
    toolBuilder as unknown as {
      resolveDesktopTools?: ResolveDesktopTools;
    }
  ).resolveDesktopTools;
}

describe('desktop tool provider boundary', () => {
  it('keeps Browser tools before legacy Computer Use tools when fallback is required', () => {
    const buildBrowserTools = vi.fn(() => [sentinelTool('browser-provider')]);
    const buildComputerUseTools = vi.fn(() => [sentinelTool('computer-use-provider')]);

    const tools = resolver()?.(
      { buildBrowserTools, buildComputerUseTools },
      { browserEnabled: true, connections: [] }
    );

    expect(tools?.map(({ name }) => name)).toEqual(['browser-provider', 'computer-use-provider']);
    expect(buildBrowserTools).toHaveBeenCalledOnce();
    expect(buildComputerUseTools).toHaveBeenCalledOnce();
  });

  it('does not construct legacy Computer Use tools when live CUA tools are connected', () => {
    const buildBrowserTools = vi.fn(() => [sentinelTool('browser-provider')]);
    const buildComputerUseTools = vi.fn(() => [sentinelTool('computer-use-provider')]);

    const tools = resolver()?.(
      { buildBrowserTools, buildComputerUseTools },
      {
        browserEnabled: true,
        connections: [
          {
            status: 'connected',
            runtimeRole: 'trusted-cua-built-in',
            server: { name: 'cua-driver', tools: [{ name: 'click' }] },
          },
        ],
      }
    );

    expect(tools?.map(({ name }) => name)).toEqual(['browser-provider']);
    expect(buildComputerUseTools).not.toHaveBeenCalled();
  });

  it('keeps tool-builder independent from concrete Browser providers', () => {
    const source = readFileSync(
      resolve(__dirname, '../../electron/modules/tool-registry/tool-builder.ts'),
      'utf8'
    );

    expect(source).not.toMatch(/from ['"]\.\.\/browser\/browser-tools['"]/);
    expect(source).not.toMatch(/from ['"]\.\.\/browser\/computer-use-tools['"]/);
  });

  it('keeps Browser providers independent from the composite tool-builder', () => {
    const browserSource = readFileSync(
      resolve(__dirname, '../../electron/modules/browser/browser-tools.ts'),
      'utf8'
    );
    const computerUseSource = readFileSync(
      resolve(__dirname, '../../electron/modules/browser/computer-use-tools.ts'),
      'utf8'
    );

    expect(browserSource).not.toMatch(/tool-registry\/tool-builder/);
    expect(computerUseSource).not.toMatch(/tool-registry\/tool-builder/);
  });
});
