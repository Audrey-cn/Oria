import { useCallback, useEffect, useRef, useState } from 'react';

export type TransportType = 'stdio' | 'sse' | 'streamable-http';

export type McpServerConfig =
  | {
      type: 'stdio';
      command: string;
      args?: string[];
      cwd?: string;
      env?: Record<string, string>;
      disabled?: boolean;
      autoApprove?: string[];
      timeout?: number;
      auth?: { kind: 'oauth' };
      secretPatch?: { operation: 'preserve' | 'replace' | 'clear' };
    }
  | {
      type: 'sse';
      url: string;
      headers?: Record<string, string>;
      disabled?: boolean;
      autoApprove?: string[];
      timeout?: number;
      auth?: { kind: 'oauth' };
      secretPatch?: { operation: 'preserve' | 'replace' | 'clear' };
    }
  | {
      type: 'streamableHttp';
      url: string;
      headers?: Record<string, string>;
      disabled?: boolean;
      autoApprove?: string[];
      timeout?: number;
      secretPatch?: { operation: 'preserve' | 'replace' | 'clear' };
    };

export type McpConnectionStatus = 'connecting' | 'connected' | 'disconnected' | 'error';

export interface McpConnection {
  server: {
    name: string;
    config: McpServerConfig;
    status: McpConnectionStatus;
    disabled?: boolean;
    tools?: Array<{ name: string; description?: string }>;
    error?: string;
  };
  status: McpConnectionStatus;
  auth?: ElectronMcpAuthState;
}

export interface McpConnectionSnapshot {
  revision: number;
  connections: McpConnection[];
}

function readMcpConnectionSnapshot(value: unknown): McpConnectionSnapshot | null {
  if (Array.isArray(value)) {
    return { revision: 0, connections: value as McpConnection[] };
  }
  if (!value || typeof value !== 'object') return null;

  const snapshot = value as { revision?: unknown; connections?: unknown };
  if (
    typeof snapshot.revision !== 'number' ||
    !Number.isSafeInteger(snapshot.revision) ||
    snapshot.revision < 0 ||
    !Array.isArray(snapshot.connections)
  ) {
    return null;
  }

  return {
    revision: snapshot.revision,
    connections: snapshot.connections as McpConnection[],
  };
}

export interface UseMcpConnections {
  connections: McpConnection[];
  error: string;
  /** False when the MCP bridge is unavailable (i.e. not running in the desktop app). */
  available: boolean;
  refresh: () => Promise<void>;
  saveServer: (
    editingName: string | null,
    name: string,
    config: McpServerConfig
  ) => Promise<boolean>;
  removeServer: (name: string) => Promise<void>;
  toggleConnection: (connection: McpConnection) => Promise<void>;
  discoverTools: (name: string) => Promise<void>;
  authorizeOAuth: (name: string) => Promise<void>;
  cancelOAuth: (name: string) => Promise<void>;
  clearOAuth: (name: string) => Promise<void>;
}

/**
 * Owns the live MCP server connection list and lifecycle operations against
 * `window.electronAPI.mcp`. Single source of truth shared by the Plugins-hub
 * MCP manager and any surface that needs the configured-server count.
 */
export function useMcpConnections(
  noDesktopMessage: string,
  onLiveConnectionsChanged?: () => void
): UseMcpConnections {
  const [connections, setConnections] = useState<McpConnection[]>([]);
  const [error, setError] = useState('');
  const [available, setAvailable] = useState(true);
  const latestRevisionRef = useRef(-1);

  const applySnapshot = useCallback((snapshot: McpConnectionSnapshot): boolean => {
    if (snapshot.revision < latestRevisionRef.current) return false;
    latestRevisionRef.current = snapshot.revision;
    setConnections(snapshot.connections);
    return true;
  }, []);

  const refresh = useCallback(async () => {
    const api = window.electronAPI?.mcp;
    if (!api?.getConnections) {
      setAvailable(false);
      setError(noDesktopMessage);
      setConnections([]);
      return;
    }
    const startedAtRevision = latestRevisionRef.current;
    try {
      setError('');
      setAvailable(true);
      const result = await api.getConnections();
      const snapshot = readMcpConnectionSnapshot(result);
      if (snapshot) {
        applySnapshot(snapshot);
        return;
      }
      if (latestRevisionRef.current !== startedAtRevision) return;
      const message =
        result &&
        typeof result === 'object' &&
        'error' in result &&
        typeof result.error === 'string'
          ? result.error
          : 'Failed to load MCP connections.';
      setError(message);
      setConnections([]);
    } catch (err) {
      if (latestRevisionRef.current !== startedAtRevision) return;
      setError(err instanceof Error ? err.message : 'Failed to load MCP connections.');
      setConnections([]);
    }
  }, [applySnapshot, noDesktopMessage]);

  useEffect(() => {
    const api = window.electronAPI?.mcp;
    const unsubscribe = api?.onConnectionsChanged?.((nextSnapshot) => {
      const snapshot = readMcpConnectionSnapshot(nextSnapshot);
      if (!snapshot || !applySnapshot(snapshot)) return;
      setError('');
      setAvailable(true);
      onLiveConnectionsChanged?.();
    });
    void refresh();
    return unsubscribe;
  }, [applySnapshot, onLiveConnectionsChanged, refresh]);

  const saveServer = useCallback(
    async (editingName: string | null, name: string, config: McpServerConfig) => {
      const api = window.electronAPI?.mcp;
      if (!api?.addServer) {
        setError(noDesktopMessage);
        return false;
      }
      try {
        setError('');
        if (editingName && api.updateServer) {
          await api.updateServer(editingName, config, name);
        } else {
          await api.addServer(name, config);
        }
        await refresh();
        return true;
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to save MCP server.');
        return false;
      }
    },
    [refresh, noDesktopMessage]
  );

  const removeServer = useCallback(
    async (name: string) => {
      const api = window.electronAPI?.mcp;
      if (!api?.removeServer) return;
      try {
        setError('');
        await api.removeServer(name);
        await refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to remove MCP server.');
      }
    },
    [refresh]
  );

  const toggleConnection = useCallback(
    async (connection: McpConnection) => {
      const api = window.electronAPI?.mcp;
      if (!api) return;
      try {
        setError('');
        const name = connection.server.name;
        await api.toggleServerDisabled(name, !connection.server.disabled);
        await refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to toggle MCP connection.');
      }
    },
    [refresh]
  );

  const discoverTools = useCallback(
    async (name: string) => {
      const api = window.electronAPI?.mcp;
      if (!api?.discoverTools) return;
      try {
        setError('');
        await api.discoverTools(name);
        await refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to discover tools.');
      }
    },
    [refresh]
  );

  const runOAuthAction = useCallback(
    async (name: string, action: 'initiateOAuth' | 'cancelOAuth' | 'clearOAuth') => {
      const api = window.electronAPI?.mcp;
      const operation = api?.[action];
      if (!operation) return;
      try {
        setError('');
        await operation(name);
        await refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'MCP OAuth operation failed.');
      }
    },
    [refresh]
  );

  return {
    connections,
    error,
    available,
    refresh,
    saveServer,
    removeServer,
    toggleConnection,
    discoverTools,
    authorizeOAuth: (name) => runOAuthAction(name, 'initiateOAuth'),
    cancelOAuth: (name) => runOAuthAction(name, 'cancelOAuth'),
    clearOAuth: (name) => runOAuthAction(name, 'clearOAuth'),
  };
}
