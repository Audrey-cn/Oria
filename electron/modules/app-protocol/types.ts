import type { ChatMessageDB, SubAgentTaskDB } from '../../services/database-types';
import type { QueuedThreadTurn, ThreadComposerState } from '../thread-state/service';
import type { OriaCoreTurnErrorCategory } from '../oria-engine/types';

export const APP_PROTOCOL_VERSION = 1 as const;

export type ThreadActiveFlag = 'waitingOnApproval' | 'waitingOnUserInput';

export type ThreadStatus =
  | { type: 'notLoaded' }
  | { type: 'idle' }
  | { type: 'systemError'; message?: string }
  | { type: 'active'; activeFlags: ThreadActiveFlag[] };

export type TurnStatus = 'completed' | 'interrupted' | 'failed' | 'inProgress';

export interface TurnSnapshot {
  id: string;
  status: TurnStatus;
  startedAt?: string;
  completedAt?: string;
  error?: string;
  /**
   * Typed classification of `error` (see `OriaCoreTurnErrorCategory`).
   * Populated by `classifyTurnError` whenever `error` is set so the shell
   * repair gate can branch on category without re-parsing free text.
   */
  errorCategory?: OriaCoreTurnErrorCategory;
}

export interface ModelRuntimeProfile {
  providerId: string;
  modelId: string;
  contextWindowTokens: number;
  budgetTokens: number;
  contextWindowSource: 'provider-metadata' | 'built-in-catalog' | 'manual-override' | 'fallback';
  maxOutputTokens?: number;
}

export interface ContextUsageSnapshot {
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

export interface SubagentSnapshot {
  id: string;
  childSessionId: string;
  role: SubAgentTaskDB['role'];
  description: string;
  status: SubAgentTaskDB['status'];
  error?: string;
  startedAt?: string;
  completedAt?: string;
}

export interface ThreadGoalSnapshot {
  objective: string;
  status?: NonNullable<import('../../services/database-types').ChatSessionDB['goal_status']>;
  tokenBudget?: number;
  tokensUsed: number;
  timeUsedSeconds: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface ThreadSnapshot {
  schemaVersion: typeof APP_PROTOCOL_VERSION;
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
  goal?: ThreadGoalSnapshot;
  status: ThreadStatus;
  latestTurn?: TurnSnapshot;
  pendingApprovalCount: number;
  model?: ModelRuntimeProfile;
  context?: ContextUsageSnapshot;
  subagents: SubagentSnapshot[];
}

export type CapabilityAvailability = 'available' | 'limited' | 'unavailable';

export interface CapabilityEntry {
  id:
    | 'app-server'
    | 'plugins'
    | 'mcp'
    | 'automations'
    | 'buddy-subagents'
    | 'remote-connections'
    | 'ssh'
    | 'voice-input';
  availability: CapabilityAvailability;
  summary: string;
  supportedActions: string[];
  futureDirection?: string;
}

export interface CapabilitySnapshot {
  schemaVersion: typeof APP_PROTOCOL_VERSION;
  generatedAt: string;
  entries: CapabilityEntry[];
}

export interface ThreadDetailSnapshot extends ThreadSnapshot {
  messages: ChatMessageDB[];
  composer: ThreadComposerState;
  queue: QueuedThreadTurn[];
}

export interface AppSnapshot {
  schemaVersion: typeof APP_PROTOCOL_VERSION;
  generatedAt: string;
  threads: ThreadSnapshot[];
  capabilities: CapabilitySnapshot;
}

export interface AppProtocolEnvelope {
  schemaVersion: typeof APP_PROTOCOL_VERSION;
  epoch: string;
  revision: number;
  generatedAt: string;
  snapshot: AppSnapshot;
}

export interface AppProtocolCursor {
  epoch: string;
  revision: number;
}

export interface AppProtocolReplay {
  reset: boolean;
  cursor: AppProtocolCursor;
  events: AppProtocolEnvelope[];
}
