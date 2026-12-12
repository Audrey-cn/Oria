import type { SelfCheckItem } from '../types';
import { passItem, failItem, warnItem, skipItem, getElectronApi, elapsed } from '../check-utils';

interface McpConnectionEntry {
  server: {
    name: string;
    status: 'connecting' | 'connected' | 'disconnected' | 'error';
    disabled?: boolean;
    error?: string;
  };
  status: 'connecting' | 'connected' | 'disconnected' | 'error';
}

interface McpConnectionSnapshot {
  revision: number;
  connections: McpConnectionEntry[];
}

export async function checkMcpHealth(): Promise<SelfCheckItem> {
  const start = performance.now();
  const mcp = getElectronApi()?.mcp as Record<string, unknown> | undefined;

  if (!mcp || typeof mcp.getConnections !== 'function') {
    return skipItem(
      'mcp-health',
      'connections',
      'MCP servers',
      'Reports MCP server connection status',
      'MCP API is unavailable in browser preview.'
    );
  }

  try {
    const result = await (
      mcp.getConnections as () => Promise<McpConnectionSnapshot | McpConnectionEntry[]>
    )();
    const connections = Array.isArray(result) ? result : result.connections;

    if (!Array.isArray(connections) || connections.length === 0) {
      return passItem(
        'mcp-health',
        'connections',
        'MCP servers',
        'Reports MCP server connection status',
        'No MCP servers configured.',
        elapsed(start)
      );
    }

    const enabled = connections.filter((c) => !c.server.disabled);
    const connected = enabled.filter((c) => c.status === 'connected');
    const total = enabled.length;

    if (total === 0) {
      return passItem(
        'mcp-health',
        'connections',
        'MCP servers',
        'Reports MCP server connection status',
        `${connections.length} server(s) configured, all disabled.`,
        elapsed(start)
      );
    }

    if (connected.length === total) {
      return passItem(
        'mcp-health',
        'connections',
        'MCP servers',
        'Reports MCP server connection status',
        `${connected.length}/${total} enabled server(s) connected.`,
        elapsed(start)
      );
    }

    if (connected.length > 0) {
      const disconnected = enabled
        .filter((c) => c.status !== 'connected')
        .map((c) => `${c.server.name} (${c.status})`);
      return warnItem(
        'mcp-health',
        'connections',
        'MCP servers',
        'Reports MCP server connection status',
        `${connected.length}/${total} connected. Disconnected: ${disconnected.join(', ')}`,
        'Check server logs and restart disconnected servers.',
        elapsed(start)
      );
    }

    // No servers connected
    const names = enabled.map((c) => `${c.server.name} (${c.status})`);
    return failItem(
      'mcp-health',
      'connections',
      'MCP servers',
      'Reports MCP server connection status',
      `0/${total} connected: ${names.join(', ')}`,
      'Check MCP server configurations and logs.',
      elapsed(start)
    );
  } catch (error) {
    return failItem(
      'mcp-health',
      'connections',
      'MCP servers',
      'Reports MCP server connection status',
      error instanceof Error ? error.message : String(error),
      'Check MCP service in the main process.',
      elapsed(start)
    );
  }
}
