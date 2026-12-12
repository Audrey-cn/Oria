import { describe, expect, it } from 'vitest';

import {
  buildAgentMcpInventory,
  fingerprintMcpServerConfig,
  parseCodexMcpServers,
  parseOriaCoreMcpServers,
} from '../../electron/modules/mcp/agent-config-import';

describe('agent MCP config import', () => {
  it('normalizes enabled Codex stdio and HTTP servers without provider metadata', () => {
    expect(
      parseCodexMcpServers([
        {
          name: 'local',
          enabled: true,
          transport: {
            type: 'stdio',
            command: 'node',
            args: ['server.js'],
            cwd: '/workspace',
            env: { TOKEN: 'secret' },
          },
          startup_timeout_sec: 12,
        },
        {
          name: 'remote',
          enabled: true,
          transport: { type: 'streamable_http', url: 'https://example.com/mcp' },
        },
        {
          name: 'disabled',
          enabled: false,
          transport: { type: 'stdio', command: 'node', args: ['disabled.js'] },
        },
      ])
    ).toEqual({
      local: {
        type: 'stdio',
        command: 'node',
        args: ['server.js'],
        cwd: '/workspace',
        env: { TOKEN: 'secret' },
        timeout: 12_000,
      },
      remote: { type: 'streamableHttp', url: 'https://example.com/mcp' },
    });
  });

  it('normalizes Hermes mcp_servers and ignores disabled entries', () => {
    expect(
      parseOriaCoreMcpServers({
        mcp_servers: {
          local: {
            command: 'python3',
            args: ['-m', 'server'],
            cwd: '/workspace',
            env: { API_KEY: '${MCP_LOCAL_API_KEY}' },
          },
          remote: { url: 'https://example.com/sse', transport: 'sse' },
          disabled: { command: 'node', enabled: false },
        },
      })
    ).toEqual({
      local: {
        type: 'stdio',
        command: 'python3',
        args: ['-m', 'server'],
        cwd: '/workspace',
        env: { API_KEY: '${MCP_LOCAL_API_KEY}' },
      },
      remote: { type: 'sse', url: 'https://example.com/sse' },
    });
  });

  it('fingerprints runtime identity without including secrets or policy settings', () => {
    const left = fingerprintMcpServerConfig({
      type: 'stdio',
      command: '/opt/tool',
      args: ['mcp'],
      env: { TOKEN: 'first' },
      timeout: 1_000,
      autoApprove: ['read'],
    });
    const right = fingerprintMcpServerConfig({
      type: 'stdio',
      command: '/opt/tool',
      args: ['mcp'],
      env: { TOKEN: 'second' },
      timeout: 60_000,
    });

    expect(left).toBe(right);
    expect(left).not.toContain('first');
    expect(left).not.toContain('second');
    expect(
      fingerprintMcpServerConfig({ type: 'stdio', command: '/opt/tool', args: ['other'] })
    ).not.toBe(left);
  });

  it('groups the same runtime discovered from multiple agents', () => {
    const shared = { type: 'stdio' as const, command: '/opt/shared', args: ['mcp'] };
    const inventory = buildAgentMcpInventory([
      { source: 'newcc', servers: { primary: shared } },
      { source: 'codex', servers: { codexShared: { ...shared, env: { TOKEN: 'x' } } } },
      { source: 'hermes', servers: { oriaCoreShared: shared } },
    ]);

    expect(inventory).toHaveLength(3);
    expect(inventory[0].duplicateSources).toEqual(['codex', 'hermes', 'newcc']);
    expect(new Set(inventory.map((entry) => entry.fingerprint)).size).toBe(1);
    expect(JSON.stringify(inventory)).not.toContain('TOKEN');
  });
});
