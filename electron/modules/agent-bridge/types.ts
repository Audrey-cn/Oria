import type { ModelPreferences, RuntimeModelConfig } from '../model-settings';
import type { ExecutionFailureMetadata } from '@oria/agent-core';
import type { AdvisoryAgentId } from './advisory/types';
import type {
  AgentKernelDescriptor as KernelDescriptor,
  AgentWorkspaceMode as KernelWorkspaceMode,
  WorkspaceContract,
} from './kernel/types';

export type AgentKernelDescriptor = KernelDescriptor;
export type AgentWorkspaceMode = KernelWorkspaceMode;

export interface AgentKernelDiagnostics {
  activeKernelId: string;
  activeKernel?: AgentKernelDescriptor;
  workspaceMode: AgentWorkspaceMode;
  activeRun?: AgentActiveRunDiagnostics;
  workspaceContract: WorkspaceContract;
}

export interface AgentActiveRunDiagnostics {
  runId: string;
  sessionId: string;
  kernelId: string;
  startedAt: string;
  projectRoot?: string;
  cancelable: boolean;
  status: 'running' | 'cancelled';
  recovered?: boolean;
  /** User message that started the run; replayed to resume after interruption. */
  lastMessage?: string;
}

export interface ContextControlState {
  pinnedItemIds?: string[];
  excludedItemIds?: string[];
}

export interface AgentMessageRequest {
  sessionId: string;
  message: string;
  /** Original renderer-visible user text when message contains an internal wrapper. */
  originalUserMessage?: string;
  mode?: 'chat' | 'code' | 'side-chat' | 'plan';
  /** Optional preset agent (coding persona) whose instruction is injected this run. */
  presetAgentId?: string;
  parentSessionId?: string;
  parentTitle?: string;
  attachmentPaths?: string[];
  recentFilePaths?: string[];
  projectContext?: {
    name: string;
    rootPath: string;
  };
  contextControls?: ContextControlState;
  modelPreferences?: ModelPreferences;
  modelProvider?: string;
  modelName?: string;
  runtimeModelConfig?: RuntimeModelConfig;
  modelSelectionSource?: 'request' | 'settings' | 'configured-runtime';
  kernelId?: string;
  messageIds?: {
    user: string;
    assistant?: string;
  };
  advisory?: {
    agentId: AdvisoryAgentId;
    mode: 'read-only-advisory';
    source: 'user-mention';
  };
  /** Set when this run is a delegated sub-agent task. Such runs are isolated:
   * they do not clobber the main run's diagnostics or approval routing. */
  subAgent?: { taskId: string };
}

export interface AgentMessageResponse {
  id: string;
  role: 'assistant';
  content: string;
  createdAt: string;
  source: 'fallback' | 'newcc-native';
}

export type AgentRunEventType =
  | 'run:start'
  | 'run:step:start'
  | 'run:step:update'
  | 'run:step:complete'
  | 'run:step:error'
  | 'run:tool-result'
  | 'run:diff'
  | 'run:cancelled'
  | 'run:complete';

export type AgentRunEventStatus = 'running' | 'complete' | 'error';

export type AgentRunExecutionStatus = 'completed' | 'interrupted' | 'failed';
export type AgentRunOutcomeStatus =
  'satisfied' | 'partial' | 'waiting' | 'blocked' | 'budget_limited' | 'not_evaluated';

export type AgentTurnItemType =
  | 'assistant-message'
  | 'reasoning'
  | 'command'
  | 'patch'
  | 'tool'
  | 'approval'
  | 'task-plan'
  | 'artifact'
  | 'outcome';

export type AgentTurnItemPhase = 'start' | 'delta' | 'update' | 'complete' | 'error';

export interface AgentTurnItemTarget {
  type: 'file' | 'url' | 'terminal' | 'changes' | 'preview' | 'progress' | 'text';
  value: string;
  title?: string;
}

export interface AgentTurnArtifact {
  id: string;
  type: AgentTurnItemTarget['type'];
  title: string;
  target: AgentTurnItemTarget;
  summary?: string;
}

export interface AgentRunDiffSummaryFile {
  path: string;
  kind: 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked';
  additions?: number;
  deletions?: number;
  reviewStatus?: 'pending' | 'accepted' | 'reverted';
}

export interface AgentRunDiffSummary {
  rootPath?: string;
  backend?: 'git' | 'filesystem';
  fileCount: number;
  additions: number;
  deletions: number;
  hasChanges: boolean;
  reviewRequired?: boolean;
  reviewStatus?: 'pending' | 'accepted' | 'reverted' | 'mixed';
  files: AgentRunDiffSummaryFile[];
}

export interface AgentRunTokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedInputTokens: number;
  cacheWriteInputTokens: number;
  modelContextWindow?: number;
  source: 'provider';
}

export interface AgentRunContextItem {
  id: string;
  kind: string;
  title: string;
  source?: string;
  target?: {
    type: 'file' | 'message-range' | 'session' | 'tool' | 'workspace' | 'current-turn';
    sessionId?: string;
    path?: string;
    relativePath?: string;
    rootPath?: string;
    rangeStartMessageId?: string;
    rangeEndMessageId?: string;
    toolDigestId?: string;
    runId?: string | null;
    stepId?: string | null;
  };
  estimatedTokens: number;
  truncated?: boolean;
  control?: {
    pinned?: boolean;
    locked?: boolean;
    reason?: string;
  };
}

export interface AgentRunContextPack {
  version: number;
  createdAt: string;
  model?: {
    providerId: string;
    modelId: string;
    contextWindowTokens?: number;
    contextWindowSource?: 'provider-metadata' | 'built-in-catalog' | 'manual-override' | 'fallback';
  };
  summary: string;
  budget: {
    budgetTokens: number;
    estimatedTokens: number;
    remainingTokens: number;
    usageRatio: number;
    warningThreshold: number;
    compactThreshold: number;
    pressure: 'normal' | 'warning' | 'critical' | 'over-limit';
    itemCount: number;
    truncatedItemCount: number;
    byKind: Record<string, number>;
    byBucket: Record<
      string,
      {
        label: string;
        budgetTokens: number;
        usedTokens: number;
        ratio: number;
        overBudget: boolean;
      }
    >;
  };
  items: AgentRunContextItem[];
  compaction?: {
    status: 'created' | 'existing' | 'skipped' | 'error';
    reason: string;
    summaryId?: string;
    rangeStartMessageId?: string;
    rangeEndMessageId?: string;
    compressedMessageCount: number;
    tokensBefore?: number;
    tokensAfter?: number;
    decisionsCount?: number;
    todosCount?: number;
    filesCount?: number;
    openQuestionsCount?: number;
    decisions?: string[];
    todos?: string[];
    files?: string[];
    openQuestions?: string[];
    error?: string;
  };
}

export interface AgentRunEventPayload {
  /** Stable envelope fields when the source runtime already provides identity/time. */
  id?: string;
  timestamp?: string;
  /** Native RuntimeEvent provenance retained for deterministic replay correlation. */
  runtimeEventMeta?: {
    seq?: number;
    at?: string;
  };
  schemaVersion?: 1;
  /** Internal delivery metadata; never rendered as task activity. */
  mainPersistence?: 'persisted' | 'fallback';
  eventType: AgentRunEventType;
  runId: string;
  stepId: string;
  order: number;
  kind: string;
  title: string;
  detail?: string;
  summary?: string;
  input?: Record<string, unknown>;
  result?: string;
  turnItem?: {
    itemId: string;
    type: AgentTurnItemType;
    phase?: AgentTurnItemPhase;
    status?: 'pending' | AgentRunEventStatus;
    title?: string;
    summary?: string;
    content?: string;
    contentDelta?: string;
    output?: string;
    outputDelta?: string;
    target?: AgentTurnItemTarget;
    targets?: AgentTurnItemTarget[];
    artifacts?: AgentTurnArtifact[];
    diffSummary?: AgentRunDiffSummary;
    risk?: 'safe' | 'cautious' | 'dangerous' | 'blocked';
  };
  contextPack?: AgentRunContextPack;
  tokenUsage?: AgentRunTokenUsage;
  diffSummary?: AgentRunDiffSummary;
  error?: string;
  failure?: ExecutionFailureMetadata;
  status: AgentRunEventStatus;
  executionStatus?: AgentRunExecutionStatus;
  outcomeStatus?: AgentRunOutcomeStatus;
  toolUseId?: string;
  toolName?: string;
}
