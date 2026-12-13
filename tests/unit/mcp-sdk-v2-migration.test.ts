import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

const sdkMockFiles = [
  'tests/unit/mcp-call-control.test.ts',
  'tests/unit/mcp-host-readiness.test.ts',
  'tests/unit/mcp-live-status-events.test.ts',
  'tests/unit/mcp-runtime-lifecycle-regressions.test.ts',
  'tests/unit/mcp-settings-reload.test.ts',
  'tests/unit/mcp-settings-transaction.test.ts',
  'tests/unit/mcp-settings-watcher-corruption.test.ts',
];

describe('MCP TypeScript SDK v2 migration contract', () => {
  it('uses only the stable split client package', () => {
    const packageJson = JSON.parse(read('package.json')) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };

    const clientVersion = packageJson.dependencies['@modelcontextprotocol/client'];
    const serverVersion = packageJson.devDependencies['@modelcontextprotocol/server'];
    expect(clientVersion).toMatch(/^2\.\d+\.\d+$/);
    expect(serverVersion).toBe(clientVersion);
    expect(packageJson.dependencies).not.toHaveProperty('@modelcontextprotocol/sdk');
  });

  it('uses v2 imports and schema-free spec requests without opting into 2026 negotiation', () => {
    const service = read('electron/modules/mcp/service.ts');
    const runtimeRegistry = read('electron/modules/mcp/runtime-registry.ts');
    const types = read('electron/modules/mcp/types.ts');
    const liveFixture = read('tools/mcp-live-echo-server.mjs');

    expect(runtimeRegistry).toContain("from '@modelcontextprotocol/client'");
    expect(runtimeRegistry).toContain("from '@modelcontextprotocol/client/stdio'");
    expect(types).toContain("from '@modelcontextprotocol/client'");
    expect(`${service}\n${runtimeRegistry}`).not.toContain('@modelcontextprotocol/sdk');
    expect(types).not.toContain('@modelcontextprotocol/sdk');
    expect(runtimeRegistry).not.toContain('CallToolResultSchema');
    expect(runtimeRegistry).not.toContain('ListToolsResultSchema');
    expect(runtimeRegistry).toContain('error instanceof SdkError');
    expect(runtimeRegistry).toContain('SdkErrorCode.RequestTimeout');
    expect(runtimeRegistry).not.toContain('versionNegotiation');
    expect(liveFixture).toContain("from '@modelcontextprotocol/server'");
    expect(liveFixture).toContain("from '@modelcontextprotocol/server/stdio'");
    expect(liveFixture).not.toContain('@modelcontextprotocol/sdk');
  });

  it('moves every MCP host mock to the v2 package paths', () => {
    for (const path of sdkMockFiles) {
      expect(read(path), path).not.toContain('@modelcontextprotocol/sdk');
    }
  });
});
