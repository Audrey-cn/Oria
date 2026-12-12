import type { McpServerConfig } from './useMcpConnections';

export interface McpJsonImportEntry {
  name: string;
  config: McpServerConfig;
}

interface McpJsonInstallerApi {
  addServer: (name: string, config: McpServerConfig) => Promise<unknown>;
  removeServer: (name: string) => Promise<unknown>;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function optionalStringRecord(
  value: unknown,
  serverName: string,
  field: string
): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  const record = asRecord(value);
  if (!record || Object.values(record).some((entry) => typeof entry !== 'string')) {
    throw new Error(`MCP server "${serverName}" ${field} must contain only string values.`);
  }
  return record as Record<string, string>;
}

function optionalStringArray(
  value: unknown,
  serverName: string,
  field: string
): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string')) {
    throw new Error(`MCP server "${serverName}" ${field} must be an array of strings.`);
  }
  return [...value];
}

function sharedConfig(config: Record<string, unknown>, serverName: string) {
  const disabled = config.disabled;
  if (disabled !== undefined && typeof disabled !== 'boolean') {
    throw new Error(`MCP server "${serverName}" disabled must be a boolean.`);
  }
  const timeout = config.timeout;
  if (timeout !== undefined && (typeof timeout !== 'number' || !Number.isFinite(timeout))) {
    throw new Error(`MCP server "${serverName}" timeout must be a finite number.`);
  }
  return {
    ...(disabled !== undefined ? { disabled } : {}),
    ...(timeout !== undefined ? { timeout } : {}),
    ...(config.autoApprove !== undefined
      ? { autoApprove: optionalStringArray(config.autoApprove, serverName, 'autoApprove') }
      : {}),
  };
}

function parseServerConfig(name: string, value: unknown): McpServerConfig {
  const config = asRecord(value);
  if (!config) throw new Error(`MCP server "${name}" config must be an object.`);

  const type = config.type;
  if (type === 'sse' || type === 'streamableHttp' || (type === undefined && 'url' in config)) {
    if (typeof config.url !== 'string' || !config.url.trim()) {
      throw new Error(`MCP server "${name}" URL is required.`);
    }
    const transport = type === 'sse' ? 'sse' : 'streamableHttp';
    return {
      type: transport,
      url: config.url.trim(),
      ...(config.headers !== undefined
        ? { headers: optionalStringRecord(config.headers, name, 'headers') }
        : {}),
      ...sharedConfig(config, name),
    };
  }

  if (type !== undefined && type !== 'stdio') {
    throw new Error(`MCP server "${name}" has unsupported transport type "${String(type)}".`);
  }
  if (typeof config.command !== 'string' || !config.command.trim()) {
    throw new Error(`MCP server "${name}" command is required.`);
  }
  if (config.cwd !== undefined && typeof config.cwd !== 'string') {
    throw new Error(`MCP server "${name}" cwd must be a string.`);
  }

  return {
    type: 'stdio',
    command: config.command.trim(),
    ...(config.args !== undefined ? { args: optionalStringArray(config.args, name, 'args') } : {}),
    ...(config.cwd !== undefined ? { cwd: config.cwd } : {}),
    ...(config.env !== undefined ? { env: optionalStringRecord(config.env, name, 'env') } : {}),
    ...sharedConfig(config, name),
  };
}

export function parseMcpJsonImport(value: unknown): McpJsonImportEntry[] {
  const root = asRecord(value);
  if (!root) throw new Error('MCP JSON import must be an object.');

  if (typeof root.name === 'string' && !('mcpServers' in root)) {
    const name = root.name.trim();
    if (!name) throw new Error('MCP server name is required.');
    const { name: _name, ...config } = root;
    return [{ name, config: parseServerConfig(name, config) }];
  }

  const rawServers = 'mcpServers' in root ? asRecord(root.mcpServers) : root;
  if (!rawServers) throw new Error('mcpServers must be an object.');

  const entries = Object.entries(rawServers).map(([rawName, config]) => {
    const name = rawName.trim();
    if (!name) throw new Error('MCP server name is required.');
    return { name, config: parseServerConfig(name, config) };
  });
  if (entries.length === 0) throw new Error('No MCP servers were found in the JSON import.');
  return entries;
}

function assertSuccessfulResult(result: unknown, action: string): void {
  if (result && typeof result === 'object' && 'ok' in result && result.ok === false) {
    const error = 'error' in result && typeof result.error === 'string' ? result.error : action;
    throw new Error(error);
  }
}

export async function installMcpJsonEntries(
  entries: McpJsonImportEntry[],
  api: McpJsonInstallerApi
): Promise<void> {
  const added: string[] = [];
  try {
    for (const entry of entries) {
      const result = await api.addServer(entry.name, entry.config);
      assertSuccessfulResult(result, `Failed to add MCP server "${entry.name}".`);
      added.push(entry.name);
    }
  } catch (error) {
    const rollbackErrors: unknown[] = [];
    for (const name of [...added].reverse()) {
      try {
        const result = await api.removeServer(name);
        assertSuccessfulResult(result, `Failed to roll back MCP server "${name}".`);
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
    }
    if (rollbackErrors.length > 0) {
      throw new AggregateError(
        [error, ...rollbackErrors],
        'MCP JSON import failed and one or more added servers could not be rolled back.'
      );
    }
    throw error;
  }
}
