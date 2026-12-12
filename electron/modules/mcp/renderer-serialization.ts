import type {
  McpConnection,
  McpServerConfig,
  SseConfig,
  StdioConfig,
  StreamableHttpConfig,
} from './types';

export type RendererMcpServerConfig =
  | Omit<StdioConfig, 'env' | 'credentials'>
  | Omit<SseConfig, 'headers' | 'auth' | 'credentials'>
  | Omit<StreamableHttpConfig, 'headers' | 'auth' | 'credentials'>;

export type RendererMcpConnection = Omit<McpConnection, 'client' | 'server' | 'transport'> & {
  server: Omit<McpConnection['server'], 'config'> & {
    config: RendererMcpServerConfig;
  };
  client: null;
  transport: null;
};

function serializeMcpServerConfig(config: McpServerConfig): RendererMcpServerConfig {
  const shared = {
    ...(config.disabled !== undefined ? { disabled: config.disabled } : {}),
    ...(config.autoApprove !== undefined ? { autoApprove: [...config.autoApprove] } : {}),
    ...(config.timeout !== undefined ? { timeout: config.timeout } : {}),
  };

  if (config.type === 'stdio') {
    return {
      type: 'stdio',
      command: config.command,
      ...(config.args !== undefined ? { args: [...config.args] } : {}),
      ...(config.cwd !== undefined ? { cwd: config.cwd } : {}),
      ...shared,
    };
  }

  return {
    type: config.type,
    url: config.url,
    ...shared,
  };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function serializeResource(value: unknown): Record<string, unknown> | undefined {
  const resource = record(value);
  if (!resource) return undefined;
  return {
    ...(typeof resource.uri === 'string' ? { uri: resource.uri } : {}),
    ...(typeof resource.name === 'string' ? { name: resource.name } : {}),
    ...(typeof resource.description === 'string' ? { description: resource.description } : {}),
    ...(typeof resource.mimeType === 'string' ? { mimeType: resource.mimeType } : {}),
  };
}

function serializePrompt(value: unknown): Record<string, unknown> | undefined {
  const prompt = record(value);
  if (!prompt) return undefined;
  const args = Array.isArray(prompt.arguments)
    ? prompt.arguments.flatMap((value) => {
        const argument = record(value);
        if (!argument || typeof argument.name !== 'string') return [];
        return [
          {
            name: argument.name,
            ...(typeof argument.description === 'string'
              ? { description: argument.description }
              : {}),
            ...(typeof argument.required === 'boolean' ? { required: argument.required } : {}),
          },
        ];
      })
    : undefined;
  return {
    ...(typeof prompt.name === 'string' ? { name: prompt.name } : {}),
    ...(typeof prompt.description === 'string' ? { description: prompt.description } : {}),
    ...(args !== undefined ? { arguments: args } : {}),
  };
}

export function serializeMcpConnectionForRenderer(
  connection: McpConnection
): RendererMcpConnection {
  const server = connection.server;
  return {
    server: {
      name: server.name,
      status: server.status,
      config: serializeMcpServerConfig(server.config),
      ...(server.disabled !== undefined ? { disabled: server.disabled } : {}),
      ...(server.tools !== undefined
        ? {
            tools: server.tools.map((tool) => ({
              name: tool.name,
              ...(tool.description !== undefined ? { description: tool.description } : {}),
              ...(tool.inputSchema !== undefined
                ? { inputSchema: structuredClone(tool.inputSchema) }
                : {}),
              ...(tool.autoApprove !== undefined ? { autoApprove: tool.autoApprove } : {}),
            })),
          }
        : {}),
      ...(server.resources !== undefined
        ? { resources: server.resources.flatMap((value) => serializeResource(value) ?? []) }
        : {}),
      ...(server.prompts !== undefined
        ? { prompts: server.prompts.flatMap((value) => serializePrompt(value) ?? []) }
        : {}),
      ...(server.error !== undefined ? { error: server.error } : {}),
    },
    status: connection.status,
    ...(connection.auth
      ? {
          auth: {
            state: connection.auth.state,
            canAuthorize: connection.auth.canAuthorize,
            canCancel: connection.auth.canCancel,
            canClear: connection.auth.canClear,
            ...(connection.auth.expiresAt !== undefined
              ? { expiresAt: connection.auth.expiresAt }
              : {}),
            ...(connection.auth.errorCode !== undefined
              ? { errorCode: connection.auth.errorCode }
              : {}),
          },
        }
      : {}),
    client: null,
    transport: null,
  };
}
