export type RendererThreadActiveFlag = 'waitingOnApproval' | 'waitingOnUserInput';

export type RendererThreadStatus =
  | { type: 'notLoaded' }
  | { type: 'idle' }
  | { type: 'systemError'; message?: string }
  | { type: 'active'; activeFlags: RendererThreadActiveFlag[] };

export type RendererTurnStatus = 'completed' | 'interrupted' | 'failed' | 'inProgress';

export interface RendererTurnSnapshot {
  id: string;
  status: RendererTurnStatus;
  startedAt?: string;
  completedAt?: string;
  error?: string;
}

export interface RendererModelRuntimeProfile {
  providerId: string;
  modelId: string;
  contextWindowTokens: number;
  budgetTokens: number;
  contextWindowSource: 'provider-metadata' | 'built-in-catalog' | 'manual-override' | 'fallback';
  maxOutputTokens?: number;
}

export interface RendererContextUsageSnapshot {
  estimatedTokens: number;
  budgetTokens: number;
  contextWindowTokens: number;
  remainingTokens: number;
  usageRatio: number;
  source: 'live' | 'history';
  measurement: 'provider-reported' | 'estimated';
  measuredAt?: string;
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  cacheWriteInputTokens?: number;
}

export type RendererSubagentStatus =
  'pending' | 'running' | 'complete' | 'error' | 'cancelled' | 'timeout';

export interface RendererSubagentSnapshot {
  id: string;
  childSessionId: string;
  role: string;
  description: string;
  status: RendererSubagentStatus;
  error?: string;
  startedAt?: string;
  completedAt?: string;
}

export interface RendererThreadSnapshot {
  schemaVersion: 1;
  id: string;
  title: string;
  description: string;
  mode: string;
  updatedAt: string;
  workspaceRoot?: string;
  pinned: boolean;
  draftPresent: boolean;
  queuedTurnCount: number;
  revision: number;
  goal?: {
    objective: string;
    status?: 'active' | 'paused' | 'blocked' | 'usageLimited' | 'budgetLimited' | 'complete';
    tokenBudget?: number;
    tokensUsed: number;
    timeUsedSeconds: number;
    createdAt?: string;
    updatedAt?: string;
  };
  status: RendererThreadStatus;
  latestTurn?: RendererTurnSnapshot;
  pendingApprovalCount: number;
  model?: RendererModelRuntimeProfile;
  context?: RendererContextUsageSnapshot;
  subagents: RendererSubagentSnapshot[];
}

export type RendererCapabilityAvailability = 'available' | 'limited' | 'unavailable';
export type RendererCapabilityId =
  | 'app-server'
  | 'plugins'
  | 'mcp'
  | 'automations'
  | 'buddy-subagents'
  | 'remote-connections'
  | 'ssh'
  | 'voice-input';

export interface RendererCapabilityEntry {
  id: RendererCapabilityId;
  availability: RendererCapabilityAvailability;
  summary: string;
  supportedActions: string[];
  futureDirection?: string;
}

export interface RendererCapabilitySnapshot {
  schemaVersion: 1;
  generatedAt: string;
  entries: RendererCapabilityEntry[];
}

export interface RendererAppProtocolEnvelope {
  schemaVersion: 1;
  epoch: string;
  revision: number;
  generatedAt: string;
  snapshot: {
    schemaVersion: 1;
    generatedAt: string;
    threads: RendererThreadSnapshot[];
    capabilities: RendererCapabilitySnapshot;
  };
}
