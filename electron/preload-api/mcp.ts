import type { IpcRenderer } from 'electron';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

const MCP_OPERATION_FAILED = 'MCP operation failed.';

export interface McpConnectionSnapshot<T = unknown> {
  revision: number;
  connections: T[];
}

async function unwrapMcpInvocation<T>(invocation: Promise<T>): Promise<T> {
  const result: unknown = await invocation;
  if (result && typeof result === 'object' && 'ok' in result && result.ok === false) {
    const error = 'error' in result ? result.error : undefined;
    throw new Error(
      typeof error === 'string' && error.trim().length > 0 ? error : MCP_OPERATION_FAILED
    );
  }
  return result as T;
}

export function createMcpApi(ipcRenderer: IpcRenderer) {
  return {
    addServer: (name: string, config: unknown) =>
      unwrapMcpInvocation(ipcRenderer.invoke(ch('mcp:add-server'), name, config)),
    updateServer: (name: string, config: unknown, nextName?: string) =>
      unwrapMcpInvocation(ipcRenderer.invoke(ch('mcp:update-server'), name, config, nextName)),
    removeServer: (name: string) =>
      unwrapMcpInvocation(ipcRenderer.invoke(ch('mcp:remove-server'), name)),
    restartServer: (name: string) =>
      unwrapMcpInvocation(ipcRenderer.invoke(ch('mcp:restart-server'), name)),
    toggleServerDisabled: (name: string, disabled: boolean) =>
      unwrapMcpInvocation(ipcRenderer.invoke(ch('mcp:toggle-server-disabled'), name, disabled)),
    toggleToolAutoApprove: (serverName: string, toolNames: string[], shouldAllow: boolean) =>
      unwrapMcpInvocation(
        ipcRenderer.invoke(ch('mcp:toggle-tool-auto-approve'), serverName, toolNames, shouldAllow)
      ),
    callTool: (serverName: string, toolName: string, args?: Record<string, unknown>) =>
      unwrapMcpInvocation(ipcRenderer.invoke(ch('mcp:call-tool'), serverName, toolName, args)),
    getConnections: () =>
      unwrapMcpInvocation<McpConnectionSnapshot>(ipcRenderer.invoke(ch('mcp:get-connections'))),
    getTools: () => unwrapMcpInvocation(ipcRenderer.invoke(ch('mcp:get-tools'))),
    discoverTools: (name: string) =>
      unwrapMcpInvocation(ipcRenderer.invoke(ch('mcp:discover-tools'), name)),
    initiateOAuth: (serverName: string) =>
      unwrapMcpInvocation(ipcRenderer.invoke(ch('mcp:initiate-oauth'), serverName)),
    cancelOAuth: (serverName: string) =>
      unwrapMcpInvocation(ipcRenderer.invoke(ch('mcp:cancel-oauth'), serverName)),
    clearOAuth: (serverName: string) =>
      unwrapMcpInvocation(ipcRenderer.invoke(ch('mcp:clear-oauth'), serverName)),
    importFromClaudeCode: () =>
      unwrapMcpInvocation(ipcRenderer.invoke(ch('mcp:import-from-claude-code'))),
    discoverAgentCapabilities: () =>
      unwrapMcpInvocation(ipcRenderer.invoke(ch('mcp:discover-agent-capabilities'))),
    importFromAgent: (source: 'codex' | 'claude' | 'hermes') =>
      unwrapMcpInvocation(ipcRenderer.invoke(ch('mcp:import-from-agent'), source)),
    onConnectionsChanged: (callback: (snapshot: McpConnectionSnapshot) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, snapshot: unknown) => {
        callback(snapshot as McpConnectionSnapshot);
      };
      ipcRenderer.on('mcp:connections-changed', handler);
      return () => ipcRenderer.removeListener('mcp:connections-changed', handler);
    },
  };
}
