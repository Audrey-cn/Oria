import { describe, expect, it } from 'vitest';
import { assertValidMcpServerConfig } from '../../electron/modules/mcp/settings-store';

describe('MCP static credential settings schema', () => {
  it('accepts active references and recoverable pending migrations', () => {
    expect(() =>
      assertValidMcpServerConfig('active', {
        type: 'stdio',
        command: 'npx',
        credentials: {
          kind: 'mcp-static',
          credentialRef: '11111111-1111-4111-8111-111111111111',
        },
      })
    ).not.toThrow();
    expect(() =>
      assertValidMcpServerConfig('pending', {
        type: 'streamableHttp',
        url: 'https://example.test/mcp',
        headers: { Authorization: 'Bearer recoverable' },
        credentials: {
          kind: 'mcp-static',
          credentialRef: '22222222-2222-4222-8222-222222222222',
          migration: 'pending',
        },
      })
    ).not.toThrow();
  });

  it.each([
    {
      type: 'stdio',
      command: 'npx',
      env: { TOKEN: 'must-not-coexist' },
      credentials: {
        kind: 'mcp-static',
        credentialRef: '11111111-1111-4111-8111-111111111111',
      },
    },
    {
      type: 'streamableHttp',
      url: 'https://example.test/mcp',
      credentials: { kind: 'mcp-static', credentialRef: 'attacker-controlled' },
    },
    {
      type: 'streamableHttp',
      url: 'https://example.test/mcp',
      auth: {
        kind: 'oauth',
        credentialRef: '33333333-3333-4333-8333-333333333333',
      },
      credentials: {
        kind: 'mcp-static',
        credentialRef: '44444444-4444-4444-8444-444444444444',
      },
    },
  ])('rejects ambiguous or forged bindings', (config) => {
    expect(() => assertValidMcpServerConfig('invalid', config)).toThrow(/credential|binding/i);
  });
});
