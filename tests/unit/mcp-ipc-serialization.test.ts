import { describe, expect, it } from 'vitest';
import { serializeMcpConnectionForRenderer } from '../../electron/modules/mcp/renderer-serialization';
import type { McpConnection } from '../../electron/modules/mcp/types';

describe('mcp ipc serialization', () => {
  it('strips live client and transport objects before returning connections to the renderer', () => {
    const connection = {
      status: 'connected',
      client: { close: async () => undefined },
      transport: { close: async () => undefined },
      server: {
        name: 'verify',
        status: 'connected',
        config: { type: 'stdio', command: 'node' },
        tools: [{ name: 'echo' }],
      },
    } as unknown as McpConnection;

    expect(serializeMcpConnectionForRenderer(connection)).toEqual({
      status: 'connected',
      client: null,
      transport: null,
      server: {
        name: 'verify',
        status: 'connected',
        config: { type: 'stdio', command: 'node' },
        tools: [{ name: 'echo' }],
      },
    });
  });

  it('does not serialize internal runtime source, generation, owner, discovery, or role fields', () => {
    const connection = {
      status: 'connected',
      client: null,
      transport: null,
      runtimeKey: { sourceKind: 'user-settings', sourceId: 'internal-user-source' },
      generation: 91,
      ownerGeneration: 44,
      discovery: 'succeeded',
      role: 'trusted-cua-built-in',
      server: {
        name: 'visible-name',
        status: 'connected',
        config: { type: 'stdio', command: 'node' },
        tools: [{ name: 'echo' }],
        runtimeKey: { sourceKind: 'user-settings', sourceId: 'nested-internal-source' },
        generation: 91,
        role: 'trusted-cua-built-in',
      },
    } as unknown as McpConnection;

    const serialized = serializeMcpConnectionForRenderer(connection);
    const snapshot = JSON.stringify(serialized);

    expect(snapshot).not.toContain('runtimeKey');
    expect(snapshot).not.toContain('generation');
    expect(snapshot).not.toContain('ownerGeneration');
    expect(snapshot).not.toContain('discovery');
    expect(snapshot).not.toContain('trusted-cua-built-in');
    expect(snapshot).not.toContain('internal-user-source');
  });

  it('never exposes stdio environment values to the renderer', () => {
    const connection = {
      status: 'connected',
      client: null,
      transport: null,
      server: {
        name: 'secure-stdio',
        status: 'connected',
        config: {
          type: 'stdio',
          command: 'node',
          args: ['server.mjs'],
          cwd: '/workspace',
          env: {
            API_TOKEN: 'stdio-secret-value',
          },
          disabled: false,
          autoApprove: ['read'],
          timeout: 30_000,
        },
        tools: [{ name: 'read' }],
      },
    } as unknown as McpConnection;

    const serialized = serializeMcpConnectionForRenderer(connection);

    expect(serialized.server.config).toEqual({
      type: 'stdio',
      command: 'node',
      args: ['server.mjs'],
      cwd: '/workspace',
      disabled: false,
      autoApprove: ['read'],
      timeout: 30_000,
    });
    expect(JSON.stringify(serialized)).not.toContain('stdio-secret-value');
  });

  it.each([
    ['sse', 'https://mcp.example.test/events'],
    ['streamableHttp', 'https://mcp.example.test/messages'],
  ] as const)('never exposes %s header values to the renderer', (type, url) => {
    const connection = {
      status: 'connected',
      client: null,
      transport: null,
      server: {
        name: `secure-${type}`,
        status: 'connected',
        config: {
          type,
          url,
          headers: {
            Authorization: 'Bearer header-secret-value',
          },
          disabled: false,
          autoApprove: ['search'],
          timeout: 45_000,
        },
        tools: [{ name: 'search' }],
      },
    } as unknown as McpConnection;

    const serialized = serializeMcpConnectionForRenderer(connection);

    expect(serialized.server.config).toEqual({
      type,
      url,
      disabled: false,
      autoApprove: ['search'],
      timeout: 45_000,
    });
    expect(JSON.stringify(serialized)).not.toContain('header-secret-value');
  });

  it('exposes only the sanitized OAuth state and hides the credential reference', () => {
    const connection = {
      status: 'error',
      client: null,
      transport: null,
      auth: {
        state: 'auth-required',
        canAuthorize: true,
        canCancel: false,
        canClear: true,
        errorCode: 'oauth_failed',
      },
      server: {
        name: 'linear',
        status: 'error',
        config: {
          type: 'streamableHttp',
          url: 'https://mcp.linear.app/mcp',
          auth: { kind: 'oauth', credentialRef: 'secret-reference' },
        },
      },
    } as unknown as McpConnection;
    const serialized = serializeMcpConnectionForRenderer(connection);
    expect(serialized.auth).toEqual(connection.auth);
    expect(serialized.server.config).toEqual({
      type: 'streamableHttp',
      url: 'https://mcp.linear.app/mcp',
    });
    expect(JSON.stringify(serialized)).not.toContain('secret-reference');
  });

  it('allowlists nested auth, tool, resource, and prompt fields', () => {
    const connection = {
      status: 'connected',
      client: null,
      transport: null,
      auth: {
        state: 'authorized',
        canAuthorize: false,
        canCancel: false,
        canClear: true,
        expiresAt: '2026-08-01T00:00:00.000Z',
        errorCode: 'safe-code',
        credentialRef: 'auth-secret-reference',
        runtimeKey: 'auth-runtime-key',
      },
      server: {
        name: 'nested-boundary',
        status: 'connected',
        config: { type: 'stdio', command: 'node' },
        tools: [
          {
            name: 'echo',
            description: 'Echo input',
            inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
            autoApprove: false,
            credentialRef: 'tool-secret-reference',
            runtimeKey: 'tool-runtime-key',
          },
        ],
        resources: [
          {
            uri: 'fixture://resource',
            name: 'Fixture',
            description: 'Fixture resource',
            mimeType: 'text/plain',
            credentialRef: 'resource-secret-reference',
            runtimeKey: 'resource-runtime-key',
          },
        ],
        prompts: [
          {
            name: 'fixture-prompt',
            description: 'Fixture prompt',
            arguments: [
              {
                name: 'topic',
                description: 'Prompt topic',
                required: true,
                credentialRef: 'argument-secret-reference',
              },
            ],
            credentialRef: 'prompt-secret-reference',
            runtimeKey: 'prompt-runtime-key',
          },
        ],
      },
    } as unknown as McpConnection;

    const serialized = serializeMcpConnectionForRenderer(connection);

    expect(serialized.auth).toEqual({
      state: 'authorized',
      canAuthorize: false,
      canCancel: false,
      canClear: true,
      expiresAt: '2026-08-01T00:00:00.000Z',
      errorCode: 'safe-code',
    });
    expect(serialized.server.tools).toEqual([
      {
        name: 'echo',
        description: 'Echo input',
        inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
        autoApprove: false,
      },
    ]);
    expect(serialized.server.resources).toEqual([
      {
        uri: 'fixture://resource',
        name: 'Fixture',
        description: 'Fixture resource',
        mimeType: 'text/plain',
      },
    ]);
    expect(serialized.server.prompts).toEqual([
      {
        name: 'fixture-prompt',
        description: 'Fixture prompt',
        arguments: [{ name: 'topic', description: 'Prompt topic', required: true }],
      },
    ]);
    const snapshot = JSON.stringify(serialized);
    expect(snapshot).not.toContain('credentialRef');
    expect(snapshot).not.toContain('runtimeKey');
    expect(snapshot).not.toContain('secret-reference');
  });
});
