export type DetailPanelView = 'changes' | 'preview' | 'terminal' | 'files';
export type RunBlockKind =
  | 'tool'
  | 'plan'
  | 'diff'
  | 'terminal'
  | 'preview'
  | 'model'
  | 'fallback'
  | 'thinking'
  | 'proposal'
  | 'approval'
  | 'artifact'
  | 'summary';
export type RunBlockStatus = 'pending' | 'running' | 'complete' | 'error';
export type RunStepType =
  | 'thinking'
  | 'model'
  | 'tool'
  | 'terminal'
  | 'diff'
  | 'fallback'
  | 'plan'
  | 'proposal'
  | 'approval'
  | 'artifact'
  | 'summary';
export type RunStateStatus = 'idle' | 'running' | 'complete' | 'error';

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

export interface AgentTurnItem {
  itemId: string;
  type: AgentTurnItemType;
  phase?: AgentTurnItemPhase;
  status?: RunBlockStatus;
  title?: string;
  summary?: string;
  content?: string;
  contentDelta?: string;
  output?: string;
  outputDelta?: string;
  target?: AgentTurnItemTarget;
  targets?: AgentTurnItemTarget[];
  artifacts?: AgentTurnArtifact[];
  diffSummary?: DiffSummary;
  /**
   * B8 批3：task-plan 载荷的可选步骤清单（形状按 chat-shell/turnItemBuilder.ts 既有声明
   * `{id,title,status}[]`；Host 工具结果内嵌 turn_item 元数据通道）。
   */
  steps?: { id?: string; title?: string; status?: string }[];
}

export interface ContextControlState {
  pinnedItemIds: string[];
  excludedItemIds: string[];
}

export interface RunContextItem {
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
  control?: { pinned?: boolean; locked?: boolean; reason?: string };
}

export interface RunContextPack {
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
  items: RunContextItem[];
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

export interface AgentRunEvent {
  /** Durable opener of the user turn when the event comes from transcript history. */
  anchorMessageId?: string;
  schemaVersion?: 1;
  id: string;
  sessionId: string;
  eventType?: AgentRunEventType;
  runId?: string;
  stepId?: string;
  order?: number;
  kind: string;
  title: string;
  detail?: string;
  summary?: string;
  input?: Record<string, unknown>;
  result?: string;
  turnItem?: AgentTurnItem;
  contextPack?: RunContextPack;
  tokenUsage?: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    cachedInputTokens: number;
    cacheWriteInputTokens: number;
    modelContextWindow?: number;
    source: 'provider';
  };
  diffSummary?: DiffSummary;
  error?: string;
  status: AgentRunEventStatus;
  executionStatus?: 'completed' | 'interrupted' | 'failed';
  outcomeStatus?:
    'satisfied' | 'partial' | 'waiting' | 'blocked' | 'budget_limited' | 'not_evaluated';
  timestamp: Date;
  toolUseId?: string;
  toolName?: string;
}

export type TerminalLineStream = 'stdout' | 'stderr' | 'system' | 'input';
export type TerminalStatus = 'idle' | 'starting' | 'running' | 'exited' | 'error' | 'unavailable';

export interface TerminalLine {
  id: string;
  stream: TerminalLineStream;
  text: string;
  timestamp: Date;
}

export interface ToolCallData {
  toolName: string;
  input: Record<string, unknown>;
  status: 'pending' | 'running' | 'complete' | 'error';
  result?: string;
  error?: string;
}

export interface PlanStep {
  id: string;
  description: string;
  completed: boolean;
  inProgress?: boolean;
  failed?: boolean;
}

export interface DiffSummaryFile {
  path: string;
  kind: 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked';
  additions?: number;
  deletions?: number;
  reviewStatus?: 'pending' | 'accepted' | 'reverted';
}

export interface DiffSummary {
  fileCount: number;
  additions: number;
  deletions: number;
  hasChanges: boolean;
  reviewRequired?: boolean;
  reviewStatus?: 'pending' | 'accepted' | 'reverted' | 'mixed';
  files: DiffSummaryFile[];
}

export interface RunStep {
  id: string;
  type: RunStepType;
  status: RunBlockStatus;
  title: string;
  titleKey?: string;
  summary?: string;
  summaryKey?: string;
  detail?: string;
  input?: Record<string, unknown>;
  output?: string;
  error?: string;
  toolUseId?: string;
  toolName?: string;
  diffSummary?: DiffSummary;
  /** B8 批3：task-plan / plan 步骤（由 AgentTurnItem.steps 映射，见 runActivity）。 */
  steps?: PlanStep[];
  proposal?: RunProposal;
  startedAt?: Date;
  updatedAt?: Date;
  endedAt?: Date;
}

export interface RunProposal {
  id?: string;
  kind: 'memory' | 'skill';
  sessionId: string;
  runId?: string;
  stepId?: string;
  kernelId?: string;
  scope?: 'user' | 'project' | 'kernel';
  name?: string;
  content: string;
  reason?: string;
}

export interface RunState {
  id: string;
  status: RunStateStatus;
  steps: RunStep[];
  currentStep?: RunStep;
  completedCount: number;
  failedCount: number;
  totalCount: number;
  startedAt?: Date;
  completedAt?: Date;
}

export interface RunBlock {
  id: string;
  kind: RunBlockKind;
  status: RunBlockStatus;
  /** Display-only. A tool invocation can begin before the operation is authorized. */
  approvalGate?: 'pending' | 'denied' | 'timed_out' | 'cancelled' | 'blocked';
  title: string;
  titleKey?: string;
  detail?: string;
  summary?: string;
  summaryKey?: string;
  timestamp?: Date;
  input?: Record<string, unknown>;
  result?: string;
  error?: string;
  toolName?: string;
  steps?: PlanStep[];
  diffSummary?: DiffSummary;
  diffText?: string;
  proposal?: RunProposal;
}
