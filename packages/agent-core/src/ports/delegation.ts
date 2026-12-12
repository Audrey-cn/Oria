/**
 * DelegationHost port — "second-level" callable agents (sub-agents).
 *
 * The owned native loop is the sole orchestrator. Child runs are bounded,
 * **result-only** delegation workers: the host runs one to completion and returns
 * its final text. No peer kernel, shared loop, or external CLI is involved.
 *
 * Pure contract; the concrete host is an Electron-side adapter wired at the
 * composition root.
 */

export interface DelegationAgentInfo {
  id: string;
  displayName: string;
  description?: string;
}

export interface DelegationRequest {
  /** Which configured sub-agent to run. */
  agentId: string;
  /** Short task summary (for labels/audit). */
  description: string;
  /** The full instructions handed to the sub-agent. */
  prompt: string;
  /** Working directory for the sub-agent, when applicable. */
  cwd?: string;
  /** Coordinator-owned child identity. Batch delegation always supplies both. */
  sessionId?: string;
  contextId?: string;
  /** Audit ownership for the descendant run. */
  ownerId?: string;
  parentId?: string;
  /** Frozen, least-privilege workspace/tool view inherited from the parent. */
  capabilities?: DelegationCapabilitySnapshot;
}

/** Portable subset of the workspace contract; adapters map it to their runtime contract. */
export interface DelegationCapabilitySnapshot {
  readonly workspaceRoot: string;
  readonly readablePaths: readonly string[];
  readonly writablePaths: readonly string[];
  readonly blockedPaths: readonly string[];
  readonly allowedTools: readonly string[];
  /** Host-owned, run-local permission ceiling. Model input cannot construct this boundary. */
  readonly permissionBoundary?: DelegationPermissionBoundary;
}

export type DelegationPermissionSurface =
  'shell' | 'file' | 'network' | 'browser' | 'desktop' | 'mcp' | 'subagent';

export interface DelegationPermissionBoundary {
  readonly rootSessionId: string;
  readonly rootRunId: string;
  readonly active: boolean;
  readonly allowedSurfaces: readonly DelegationPermissionSurface[];
}

export type DelegationStatus = 'completed' | 'failed' | 'timeout' | 'cancelled';

export interface DelegationUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface DelegationResult {
  status: DelegationStatus;
  /** The sub-agent's final output text (result-only). */
  text: string;
  error?: string;
  /**
   * Token usage accumulated from the sub-agent's run, when it reported any.
   * Delegated spend would otherwise be invisible (the event stream is discarded).
   */
  usage?: DelegationUsage;
}

export interface DelegationRunOptions {
  signal?: AbortSignal;
  /** Hard wall-clock bound; the host cancels the sub-agent past this. */
  timeoutMs?: number;
}

export interface DelegationHost {
  listAgents(): Promise<DelegationAgentInfo[]>;
  run(request: DelegationRequest, options?: DelegationRunOptions): Promise<DelegationResult>;
}
