import type { Client } from '@modelcontextprotocol/client';

export interface McpStaticCredentialBinding {
  kind: 'mcp-static';
  /** Main-process-only opaque identity. Removed from every Renderer snapshot. */
  credentialRef: string;
  /** Present only while a legacy plaintext migration is recoverable. */
  migration?: 'pending';
}

export interface StdioConfig {
  type: 'stdio';
  command: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  credentials?: McpStaticCredentialBinding;
  disabled?: boolean;
  autoApprove?: string[];
  timeout?: number;
}

export interface SseConfig {
  type: 'sse';
  url: string;
  headers?: Record<string, string>;
  credentials?: McpStaticCredentialBinding;
  disabled?: boolean;
  autoApprove?: string[];
  timeout?: number;
  auth?: McpOAuthConfig;
}

export interface StreamableHttpConfig {
  type: 'streamableHttp';
  url: string;
  headers?: Record<string, string>;
  credentials?: McpStaticCredentialBinding;
  disabled?: boolean;
  autoApprove?: string[];
  timeout?: number;
  auth?: McpOAuthConfig;
}

export interface McpOAuthConfig {
  kind: 'oauth';
  /** Main-process-only opaque identity. Removed from every Renderer snapshot. */
  credentialRef: string;
}

export type SanitizedMcpAuthStateName =
  | 'none'
  | 'auth-required'
  | 'discovering'
  | 'awaiting-callback'
  | 'exchanging'
  | 'authorized'
  | 'refreshing'
  | 'cancelled'
  | 'expired'
  | 'error';

export interface SanitizedMcpAuthState {
  state: SanitizedMcpAuthStateName;
  canAuthorize: boolean;
  canCancel: boolean;
  canClear: boolean;
  expiresAt?: string;
  errorCode?: string;
}

export type McpServerConfig = StdioConfig | SseConfig | StreamableHttpConfig;

export interface McpTool {
  name: string;
  description?: string;
  inputSchema?: unknown;
  /** Host-declared MCP effect hints. They describe the effect; they never grant consent. */
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
  autoApprove?: boolean;
}

export interface McpServer {
  name: string;
  config: McpServerConfig;
  status: 'connecting' | 'connected' | 'disconnected' | 'error';
  disabled?: boolean;
  tools?: McpTool[];
  resources?: unknown[];
  prompts?: unknown[];
  error?: string;
}

export interface McpConnection {
  server: McpServer;
  client: Client | null;
  transport: unknown | null;
  status: 'connecting' | 'connected' | 'disconnected' | 'error';
  auth?: SanitizedMcpAuthState;
}

export interface McpSettingsFile {
  mcpServers: Record<string, McpServerConfig>;
}

export type RuntimeSourceKind = 'user-settings' | 'connector';

export type RuntimeKey = Readonly<{
  sourceKind: RuntimeSourceKind;
  sourceId: string;
}>;

export type RuntimeRole = 'normal' | 'trusted-cua-built-in';

export type RuntimeDiscoveryState = 'not-run' | 'succeeded' | 'failed';

export type DiscoveryErrorCode = 'discovery_failed' | 'cancelled' | 'timed_out' | 'stale';

export type DiscoveryResult =
  | {
      ok: true;
      runtimeGeneration: number;
      tools: readonly McpTool[];
    }
  | {
      ok: false;
      runtimeGeneration: number;
      errorCode: DiscoveryErrorCode;
    };

export interface RuntimeObservation {
  key: RuntimeKey;
  displayName: string;
  generation: number;
  ownerGeneration: number;
  connectionState: McpConnection['status'];
  discovery: RuntimeDiscoveryState;
  /** Monotonic per-runtime discovery attempt accepted by current tool leases. */
  discoveryGeneration: number;
  discoveryErrorCode?: DiscoveryErrorCode;
  role: RuntimeRole;
  connection: McpConnection;
}

declare const runtimeToolLeaseBrand: unique symbol;

/**
 * An opaque call capability minted only after current-generation discovery.
 * Runtime validation also uses factory-private object identity, so a structural
 * TypeScript cast cannot forge a callable lease.
 */
export type RuntimeToolLease = Readonly<{
  readonly [runtimeToolLeaseBrand]: true;
  runtimeKey: RuntimeKey;
  runtimeGeneration: number;
  discoveryGeneration: number;
  ownerGeneration: number;
  discoveredToolId: string;
}>;
