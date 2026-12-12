export type AutomationStatus =
  'pending' | 'running' | 'success' | 'error' | 'interrupted' | 'needs-review';
export type AutomationSchedule = 'manual' | 'interval' | 'cron' | 'rrule';
export type AutomationThreadMode = 'new-thread' | 'continue-thread';
export type AutomationRecoveryPolicy = 'needs-review' | 'retry-safe';
export type AutomationRunSource = 'manual' | 'schedule' | 'event' | 'recovery';
export type AutomationUnattendedCapability = 'shell' | 'agent-prompt';
export type AutomationExecutionFailureCode =
  | 'automation_needs_authorization'
  | 'automation_unattended_execution_disabled'
  | 'automation_unattended_workspace_mismatch'
  | 'automation_manual_context_required'
  | 'automation_execution_not_approved'
  | 'automation_execution_failed';

export interface ManualAutomationExecutionContext {
  sessionId: string;
  workspaceRoot: string;
  /** Durable attempt identity, generated and owned by the automation service. */
  runId?: string;
  /** Main-process identities populated only for a trusted scheduled run. */
  projectId?: string;
  automationId?: string;
}

// ── Event triggers (C-3) ────────────────────────────────────────────
export type AutomationTriggerKind = 'inbox-status' | 'file-change' | 'session-end';

/** Fire when an inbox item transitions INTO the given workflow status. */
export interface InboxStatusTrigger {
  kind: 'inbox-status';
  status: 'todo' | 'in-progress' | 'needs-review' | 'done';
  /** Optional: only inbox items of these types. */
  itemTypes?: string[];
}

/** Fire when a watched file/dir changes. */
export interface FileChangeTrigger {
  kind: 'file-change';
  path: string;
  /** fs events that fire it; defaults to add + change. */
  events?: Array<'add' | 'change' | 'unlink'>;
}

/** Fire when an agent run/session completes. */
export interface SessionEndTrigger {
  kind: 'session-end';
  /** Optional: restrict to a single session id. */
  sessionId?: string;
}

export type AutomationTrigger = InboxStatusTrigger | FileChangeTrigger | SessionEndTrigger;

/** A normalized event that may fire one or more automations. */
export type AutomationEvent =
  | { kind: 'inbox-status'; status: string; itemType?: string }
  | { kind: 'file-change'; path: string; event: 'add' | 'change' | 'unlink' }
  | { kind: 'session-end'; sessionId?: string };

export interface AutomationRunRecord {
  id: string;
  attempt: number;
  source: AutomationRunSource;
  recoveryPolicy: AutomationRecoveryPolicy;
  startedAt: string;
  finishedAt?: string;
  status: AutomationStatus;
  output?: string;
  error?: string;
  errorCode?: AutomationExecutionFailureCode;
  authorizationReason?: string;
  retryOfRunId?: string;
}

export interface AutomationItem {
  id: string;
  name: string;
  description: string;
  command: string;
  agentPrompt?: string;
  threadMode?: AutomationThreadMode;
  /** Session created and recorded by the service for a continuing agent prompt. */
  persistentThreadId?: string | null;
  modelProvider?: string;
  modelName?: string;
  modelIntelligence?: 'standard' | 'high';
  modelSpeed?: 'standard' | 'fast';
  modelThinkingMode?: 'auto' | 'on';
  enabled: boolean;
  schedule: AutomationSchedule;
  intervalMinutes?: number;
  cronExpression?: string;
  rrule?: string;
  heartbeat?: number;
  lastHeartbeatAt?: string;
  createdAt: string;
  updatedAt: string;
  nextRunAt?: string;
  status: AutomationStatus;
  recoveryPolicy?: AutomationRecoveryPolicy;
  /** Older definitions may omit the count. Registry reads normalize it to zero. */
  unreadRunCount?: number;
  lastRunSummary?: string | null;
  lastRunAt?: string;
  lastOutput?: string;
  lastError?: string;
  lastErrorCode?: AutomationExecutionFailureCode;
  lastAuthorizationReason?: string;
  runHistory?: AutomationRunRecord[];
  /** Event triggers that run this automation outside its time schedule (C-3). */
  triggers?: AutomationTrigger[];
}

export type CronInboxJob = Omit<AutomationItem, 'lastRunAt'> & {
  unreadRunCount: number;
  lastRunAt?: string | null;
};

export interface AutomationRegistry {
  automations: AutomationItem[];
  unattendedGrants?: AutomationUnattendedGrant[];
}

export interface AutomationUnattendedGrant {
  id: string;
  automationId: string;
  sessionId: string;
  projectId: string;
  workspaceRoot: string;
  capability: AutomationUnattendedCapability;
  grantedAt: string;
  expiresAt: string;
  revokedAt?: string;
  surfaces?: string[];
  ruleKey?: string;
  targetKeys?: string[];
  networkOrigins?: string[];
  createdBy?: string;
  policyVersion?: string;
  policyFingerprint?: string;
  active: boolean;
  inactiveReason?: string;
}

export interface CreateAutomationUnattendedPreviewInput {
  automationId: string;
  sessionId: string;
  capability: AutomationUnattendedCapability;
  expiresAt: string;
}

export interface AutomationUnattendedAuthorizationPreview {
  previewId: string;
  automationId: string;
  sessionId: string;
  projectId: string;
  workspaceRoot: string;
  capability: AutomationUnattendedCapability;
  surfaces: string[];
  ruleKey: string;
  targetKeys: string[];
  networkOrigins: string[];
  policyVersion: string;
  policyFingerprint: string;
  definitionFingerprint: string;
  previewFingerprint: string;
  expiresAt: string;
  previewExpiresAt: string;
}

/** Renderer confirmation. Every scope fact remains main-owned behind the opaque preview id. */
export interface GrantAutomationUnattendedRequest {
  previewId: string;
  expiresAt: string;
}

export interface AddAutomationRequest {
  name: string;
  description?: string;
  command: string;
  agentPrompt?: string;
  threadMode?: AutomationThreadMode;
  modelProvider?: string;
  modelName?: string;
  modelIntelligence?: 'standard' | 'high';
  modelSpeed?: 'standard' | 'fast';
  modelThinkingMode?: 'auto' | 'on';
  enabled?: boolean;
  schedule?: AutomationSchedule;
  intervalMinutes?: number;
  cronExpression?: string;
  rrule?: string;
  heartbeat?: number;
  triggers?: AutomationTrigger[];
  recoveryPolicy?: AutomationRecoveryPolicy;
}

export interface UpdateAutomationRequest {
  id: string;
  name?: string;
  description?: string;
  command?: string;
  agentPrompt?: string;
  threadMode?: AutomationThreadMode;
  modelProvider?: string;
  modelName?: string;
  modelIntelligence?: 'standard' | 'high';
  modelSpeed?: 'standard' | 'fast';
  modelThinkingMode?: 'auto' | 'on';
  enabled?: boolean;
  schedule?: AutomationSchedule;
  intervalMinutes?: number;
  cronExpression?: string;
  rrule?: string;
  heartbeat?: number;
  triggers?: AutomationTrigger[];
  recoveryPolicy?: AutomationRecoveryPolicy;
}
