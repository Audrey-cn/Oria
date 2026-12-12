import type { IpcRenderer } from 'electron';
import { onIpcEvent } from './helpers';
import { ch } from '../shared/ipc-channels'; // T-6: bare-literal guard

export interface ToolApprovalRequestEvent {
  requestId: string;
  sessionId: string;
  runId: string;
  toolCallId: string;
  toolName: string;
  input: unknown;
  risk: 'safe' | 'cautious' | 'dangerous';
  riskCategory?: 'read' | 'write' | 'shell' | 'destructive';
  riskReason: string;
  action: string;
  cwd?: string;
  workspaceRoot?: string;
  targets: Array<{ kind: string; value: string; normalizedValue: string; access?: string }>;
  ruleId: string;
  decisionSource: string;
  smartReviewReason?: string;
}

export type ToolApprovalResolutionAction =
  'allow-once' | 'allow-session' | 'allow-always' | 'deny-continue' | 'deny-stop';

export interface ToolApprovalResolvedEvent {
  sessionId: string;
  runId: string;
  toolCallId: string;
  status: 'approved' | 'rejected';
  reason:
    'auto' | 'user' | 'user-denied' | 'timeout' | 'cancelled' | 'policy-denied' | 'unavailable';
  action?: ToolApprovalResolutionAction;
}

export type ToolApprovalDecisionResult = { resolved: true } | { ok: false; error: string };

export type ToolRunMode = 'strict' | 'standard' | 'free' | 'full-auto';

export interface ToolPolicyAcknowledgement {
  runMode: ToolRunMode;
  policyVersion: string;
  profile?: {
    version: string;
    runMode: ToolRunMode;
    source: 'interactive' | 'automation' | 'subagent';
    environment: 'local' | 'container' | 'remote';
    allowRecoverableWithoutPrompt: boolean;
    requireApprovalForEffects: boolean;
    smartReviewEnabled: boolean;
    requireDurableGrantForUnattended: boolean;
  };
}

export interface ToolPermissionGrant {
  id: string;
  scope: 'once' | 'session' | 'always' | 'unattended';
  sessionId?: string;
  requestId?: string;
  toolCallId?: string;
  projectId?: string;
  workspaceRoot?: string;
  surfaces: string[];
  ruleKey: string;
  targetKeys: string[];
  networkOrigins: string[];
  createdBy: string;
  grantedAt: string;
  expiresAt?: string;
  revokedAt?: string;
  policyVersion: string;
  policyFingerprint: string;
}

export interface ToolCapabilityEvent {
  id: string;
  name: string;
  kind: 'tool' | 'skill' | 'command';
  source: 'core' | 'plugin';
  enabled: boolean;
  permissions: string[];
  pluginId?: string;
  pluginName?: string;
  manifestVersion?: string;
}

export interface ToolRiskPreviewEvent {
  risk: 'safe' | 'cautious' | 'dangerous';
  category: 'read' | 'write' | 'shell' | 'destructive';
  reason: string;
}

export interface PluginExecutionAuditEvent {
  id: string;
  timestamp: string;
  pluginId: string;
  toolName: string;
  status: 'attempt' | 'approved' | 'rejected' | 'completed' | 'error';
  sessionId?: string;
  runner?: 'script' | 'command';
  command?: string;
  scriptPath?: string;
  exitCode?: number | null;
  message?: string;
  error?: string;
}

export function createToolApi(ipcRenderer: IpcRenderer) {
  return {
    onRequestApproval: (callback: (data: ToolApprovalRequestEvent) => void) =>
      onIpcEvent(ipcRenderer, 'tool:request-approval', callback),
    onApprovalResolved: (callback: (data: ToolApprovalResolvedEvent) => void) =>
      onIpcEvent(ipcRenderer, 'tool:approval-resolved', callback),
    resolve: (
      toolCallId: string,
      action: ToolApprovalResolutionAction
    ): Promise<ToolApprovalDecisionResult> =>
      ipcRenderer.invoke(ch('tool:approve'), { toolCallId, action }),
    getPending: (): Promise<ToolApprovalRequestEvent[] | { ok: false; error: string }> =>
      ipcRenderer.invoke(ch('tool:get-pending')),
    setRunMode: (
      mode: ToolRunMode
    ): Promise<ToolPolicyAcknowledgement | { ok: false; error: string }> =>
      ipcRenderer.invoke(ch('tool:set-run-mode'), mode),
    getRunMode: (): Promise<ToolPolicyAcknowledgement | { ok: false; error: string }> =>
      ipcRenderer.invoke(ch('tool:get-run-mode')),
    listPermissionGrants: (): Promise<ToolPermissionGrant[] | { ok: false; error: string }> =>
      ipcRenderer.invoke(ch('tool:list-permission-grants')),
    revokePermissionGrant: (
      id: string
    ): Promise<ToolPermissionGrant | { ok: false; error: string }> =>
      ipcRenderer.invoke(ch('tool:revoke-permission-grant'), id),
    getCapabilities: (): Promise<ToolCapabilityEvent[]> =>
      ipcRenderer.invoke(ch('tool:get-capabilities')),
    getPluginExecutionAudit: (limit?: number): Promise<PluginExecutionAuditEvent[]> =>
      ipcRenderer.invoke(ch('tool:get-plugin-execution-audit'), limit),
    classifyRisk: (toolName: string, input: unknown): Promise<ToolRiskPreviewEvent> =>
      ipcRenderer.invoke(ch('tool:classify-risk'), { toolName, input }),
  };
}
