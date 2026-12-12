import type { PlanStep, RunBlock, ToolCallData } from '../../run';

export type MessageRole = 'user' | 'assistant';
export type AgentMode = 'auto' | 'plan' | 'act';
export type SessionKind = 'root' | 'subagent';
export type ThreadGoalStatus =
  'active' | 'paused' | 'blocked' | 'usageLimited' | 'budgetLimited' | 'complete';

export interface ThreadGoal {
  threadId: string;
  objective: string;
  status: ThreadGoalStatus;
  tokenBudget: number | null;
  tokensUsed: number;
  timeUsedSeconds: number;
  createdAt: number;
  updatedAt: number;
}

export type MessageSource = 'newcc-native' | 'fallback' | 'browser-preview';

export interface OriaCoreMessageReaction {
  emoji: string;
  author: 'agent' | 'user';
  at: number;
}

export interface ChatMessage {
  id: string;
  role: MessageRole;
  midTurnSteer?: boolean;
  content: string;
  timestamp: Date;
  source?: MessageSource;
  toolCall?: ToolCallData;
  planSteps?: PlanStep[];
  runBlocks?: RunBlock[];
  oriaCoreRowId?: number;
  /** Local user row acknowledged by this history row, for restoring turn controls. */
  optimisticUserId?: string;
  reactions?: OriaCoreMessageReaction[];
  thinking?: { text: string; elapsedMs?: number };
  /** OriaCore chronological turn segments for interleave render. */
  turnSegments?: Array<
    | {
        id: string;
        kind: 'thinking';
        text: string;
        startedAt?: number;
        running?: boolean;
        elapsedMs?: number;
      }
    | { id: string; kind: 'text'; text: string; messageId?: string; interim?: boolean }
    | { id: string; kind: 'tools'; toolIds: string[] }
  >;
  /** Sealed mid-turn commentary (`message.interim`) — rendered without the
   *  action footer so only the turn's final reply carries copy/branch. 对齐
   *  Codex ChatMessage.interim（apps/desktop/src/lib/chat-messages/types.ts）。 */
  interim?: boolean;
}

export interface ConversationSemanticArchiveSummary {
  state: 'committed' | 'semantic_only' | 'stale';
  archiveId: string;
  generatedAt: Date | null;
  purgeAfter: Date | null;
  retainSource: boolean;
  sourcePurgedAt: Date | null;
  staleReason: string | null;
  sourceMessageCount: number;
  cleanupError: string | null;
  memorySyncState: string;
  memorySyncError: string | null;
}

export interface ConversationSemanticArchiveRecord extends ConversationSemanticArchiveSummary {
  logicalSessionId: string;
  sourceSessionIds: string[];
  content: Record<string, unknown>;
  generatorProvider: string | null;
  generatorModel: string | null;
}

export interface ConversationSemanticArchivePreview {
  previewToken: string;
  logicalSessionId: string;
  sourceSessionIds: string[];
  sourceMessageCount: number;
  content: Record<string, unknown>;
  createdAt: Date | null;
  expiresAt: Date | null;
  generatorProvider: string | null;
  generatorModel: string | null;
  memorySyncState: string;
  memorySyncError: string | null;
}

export interface ConversationSemanticArchiveOperation {
  selectedSessionId: string | null;
  phase:
    | 'idle'
    | 'loading'
    | 'generating'
    | 'review'
    | 'committing'
    | 'retaining'
    | 'purging'
    | 'exporting'
    | 'continuing'
    | 'error';
  operationId: string | null;
  progress: 'started' | 'generating' | 'validating' | 'completed' | 'failed' | null;
  preview: ConversationSemanticArchivePreview | null;
  archive: ConversationSemanticArchiveRecord | null;
  warnings: Array<{ kind: string; message: string }>;
  error: string | null;
}

export type ConversationSemanticArchiveBatchItemStatus =
  'pending' | 'running' | 'review' | 'succeeded' | 'failed' | 'excluded' | 'cancelled';

export type ConversationSemanticArchiveBatchRetry =
  | { action: 'refine'; previewToken: string | null }
  | { action: 'commit'; previewToken: string }
  | { action: 'retain' | 'resume_cleanup'; retain: boolean }
  | { action: 'purge' | 'export' | 'delete' }
  | null;

export interface ConversationSemanticArchiveBatchItem {
  sessionId: string;
  status: ConversationSemanticArchiveBatchItemStatus;
  preview: ConversationSemanticArchivePreview | null;
  archive: ConversationSemanticArchiveRecord | null;
  warnings: Array<{ kind: string; message: string }>;
  error: string | null;
  retry: ConversationSemanticArchiveBatchRetry;
}

export interface ConversationSemanticArchiveBatchOperation {
  action: 'refine' | 'commit' | 'retain' | 'resume_cleanup' | 'purge' | 'export' | 'delete' | null;
  running: boolean;
  items: ConversationSemanticArchiveBatchItem[];
}

export interface ConversationSemanticArchiveSearchFailure {
  profile: string | null;
  sessionIds: string[];
  error: string;
}

export interface ConversationSemanticArchiveSearchResult {
  matchedSessionIds: string[];
  failed: ConversationSemanticArchiveSearchFailure[];
}

export interface ConversationSemanticArchiveBatchController {
  batchOperation: ConversationSemanticArchiveBatchOperation;
  onBatchRefine: (sessionIds: readonly string[]) => void | Promise<void>;
  onBatchCommitValid: () => void | Promise<void>;
  onBatchRetry: (sessionId: string) => void | Promise<void>;
  onBatchCancelPreview: (sessionId: string) => void | Promise<void>;
  onBatchRetainSource: (sessionIds: readonly string[], retain: boolean) => void | Promise<void>;
  onBatchPurgeSource: (sessionIds: readonly string[]) => void | Promise<void>;
  onBatchExport: (sessionIds: readonly string[]) => unknown | Promise<unknown>;
  onBatchDelete: (sessionIds: readonly string[]) => unknown | Promise<unknown>;
  onBatchReset: () => void | Promise<void>;
  onSearch: (
    query: string,
    sessionIds: readonly string[]
  ) => Promise<ConversationSemanticArchiveSearchResult>;
}

export interface ConversationArchiveBatchExportResult {
  cancelled: boolean;
  filePath: string | null;
  succeededIds: string[];
  failed: Array<{ sessionId: string; error: string }>;
}

export interface ConversationSemanticArchiveController {
  operation: ConversationSemanticArchiveOperation;
  onOpen: (sessionId: string) => void | Promise<void>;
  onCreate: (sessionId: string) => void | Promise<void>;
  onCommit: () => void | Promise<void>;
  onCancel: () => void | Promise<void>;
  onRetainSource: (sessionId: string, retain: boolean) => void | Promise<void>;
  onPurgeSource: (sessionId: string) => void | Promise<void>;
  onExportSource: (sessionId: string) => Promise<{
    cancelled: boolean;
    filePath: string | null;
    error?: string;
  }>;
  onContinue: (sessionId: string) => void | Promise<void>;
}

export interface ConversationProfileHandoffRef {
  profile: string | null;
  storedSessionId: string;
}

export interface ConversationProfileHandoffSegment {
  sessionId: string | null;
  durable: ConversationProfileHandoffRef;
  handoffId: string | null;
  from: ConversationProfileHandoffRef | null;
  ordinal: number;
  title: string;
  profileAvailable: boolean;
  deleted: boolean;
}

export interface ConversationProfileHandoffWorkflow {
  workflowId: string;
  title: string;
  root: ConversationProfileHandoffRef;
  segments: ConversationProfileHandoffSegment[];
  archivedAt: Date | null;
}

export interface ChatSession {
  /** Discovery ownership only; Bot sessions remain available for direct navigation. */
  discoveryOwner?: 'bot' | 'workbench';
  id: string;
  /** OriaCore durable identity within oriaCoreProfile; never use this as a navigation ID. */
  storedSessionId?: string;
  title: string;
  description: string;
  updatedAt: Date;
  messages: ChatMessage[];
  mode: AgentMode;
  pinned?: boolean;
  projectId?: string;
  workspaceRoot?: string;
  workspaceKind?: 'project' | 'projectless';
  /** Managed worktree ownership belongs only to a root task; workspaceKind remains project. */
  worktreeBindingId?: string;
  /** Navigation classification. Sub-agent sessions retain isolated history but are not root tasks. */
  kind?: SessionKind;
  parentSessionId?: string;
  oriaCoreProfile?: string | null;
  /** Current user-facing Agent name; oriaCoreProfile remains the immutable identity. */
  oriaCoreProfileLabel?: string;
  workflowId?: string;
  handoffId?: string;
  handoffFrom?: ConversationProfileHandoffRef;
  handoffOrdinal?: number;
  handoffContext?: ConversationProfileHandoffContext;
  archivedAt?: Date;
  semanticArchive?: ConversationSemanticArchiveSummary | null;
  goal?: ThreadGoal;
}

export interface ConversationProfileHandoffContext {
  schemaVersion: 1;
  objective: string;
  originalRequest: string;
  facts: string[];
  decisions: string[];
  completed: string[];
  remaining: string[];
  risks: string[];
  workspace: string | null;
  attachments: Array<{ id: string; filename: string }>;
}

export interface ProjectItem {
  id: string;
  /** OriaCore authority ID; omitted for Legacy projects whose UI and authority IDs are identical. */
  oriaCoreProjectId?: string;
  name: string;
  rootPath: string;
  profile?: string | null;
  isAuto?: boolean;
  description: string;
  createdAt: Date;
  updatedAt: Date;
  lastOpenedAt?: Date;
}

export interface SidebarProjectRestoreTarget {
  name?: string;
  rootPath: string;
  profile: string | null;
}
