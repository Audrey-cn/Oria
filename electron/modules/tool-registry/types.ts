import type { ToolRisk, ToolRiskCategory } from '@oria/agent-core';
import type {
  PermissionDecision,
  PermissionRunMode,
  PermissionTarget,
  PromptResolutionAction,
} from '../execution-policy';

export type { ToolRisk, ToolRiskCategory };
export type ToolCapabilityKind = 'tool' | 'skill' | 'command';
export type ToolCapabilitySource = 'core' | 'plugin';

export type WorkerDangerousToolPolicy = 'deny' | 'forward' | 'allowlist';

export interface ToolPermissionPolicy {
  runMode: PermissionRunMode;
  /**
   * How the headless worker agent handles `dangerous`-classified tool calls.
   *
   * - `deny` (default): the worker immediately rejects dangerous tools and
   *   logs a warning — never silently passing them. This preserves the
   *   pre-existing conservative behaviour and requires no UI surface.
   * - `forward`: dangerous tools are NOT early-rejected; they fall through to
   *   the normal `requestApprovalDetailed` flow, which pops the main-window
   *   approval UI (the worker reuses the Main-process ApprovalManager).
   * - `allowlist`: only tool names present in `workerDangerousToolAllowlist`
   *   are forwarded to the approval flow; everything else is denied like the
   *   `deny` case.
   *
   * This policy is opt-in and can only be changed via `setPermissionPolicy`.
   */
  workerDangerousToolPolicy?: WorkerDangerousToolPolicy;
  /**
   * Tool names permitted to be forwarded for approval when
   * `workerDangerousToolPolicy` is `'allowlist'`. Matched exactly (case-sensitive).
   */
  workerDangerousToolAllowlist?: string[];
}

export interface ToolCapability {
  id: string;
  name: string;
  kind: ToolCapabilityKind;
  source: ToolCapabilitySource;
  enabled: boolean;
  permissions: string[];
  pluginId?: string;
  pluginName?: string;
  manifestVersion?: string;
  description?: string;
  inputSchema?: import('@oria/agent-core').JsonSchema;
}

export interface PluginToolContract {
  name: string;
  description?: string;
  inputSchema?: import('@oria/agent-core').JsonSchema;
}

export interface PluginCapabilityRegistration {
  pluginId: string;
  pluginName: string;
  enabled: boolean;
  manifestVersion?: string;
  permissions: string[];
  tools: string[];
  toolContracts?: PluginToolContract[];
  skills: string[];
  commands: string[];
}

export interface PendingToolCall {
  requestId?: string;
  sessionId: string;
  runId?: string;
  toolCallId: string;
  toolName: string;
  input: unknown;
  risk: ToolRisk;
  riskCategory: ToolRiskCategory;
  riskReason: string;
  action?: string;
  cwd?: string;
  workspaceRoot?: string;
  targets?: PermissionTarget[];
  ruleId?: string;
  decisionSource?: PermissionDecision['decisionSource'];
  smartReviewReason?: string;
  status: 'pending' | 'approved' | 'rejected' | 'executing' | 'completed' | 'error';
  result?: unknown;
  error?: string;
}

export type PluginExecutionAuditStatus =
  'attempt' | 'approved' | 'rejected' | 'completed' | 'error';

export interface PluginExecutionAuditRecord {
  id: string;
  timestamp: string;
  pluginId: string;
  toolName: string;
  status: PluginExecutionAuditStatus;
  sessionId?: string;
  runner?: 'script' | 'command';
  command?: string;
  scriptPath?: string;
  exitCode?: number | null;
  message?: string;
  error?: string;
}

export type ToolApprovalCallback = (toolCallId: string, action: PromptResolutionAction) => void;

export interface PluginCapabilityDescriptor {
  id: string;
  name: string;
  description: string;
  pluginId: string;
  fields: string[];
}

export interface CapabilityHandle<T = unknown> {
  get(): Promise<T>;
  set(value: T): Promise<void>;
}

export interface CapabilitiesRegistry {
  get<T = unknown>(name: string): Promise<CapabilityHandle<T>>;
  list(): Promise<PluginCapabilityDescriptor[]>;
}
