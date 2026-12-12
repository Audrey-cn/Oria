import type { MemoryStarmapIndexEntry, SessionPromptContext } from './promptCacheBuckets';

export interface ContextPackPromptInput {
  session?: SessionPromptContext;
  activeRpeStep?: string;
  /** Index entries selected for this session by the caller. */
  memoryNotes?: readonly MemoryStarmapIndexEntry[];
}

export type ContextItemKind =
  | 'system'
  | 'project'
  | 'project-instruction'
  | 'memory'
  | 'compact-summary'
  | 'history'
  | 'attachment'
  | 'repo-map'
  | 'semantic-code'
  | 'tool-digest'
  | 'active-request';

export type ContextBudgetBucket =
  | 'systemRules'
  | 'projectInstructions'
  | 'recentMessages'
  | 'compactSummaries'
  | 'filesAndTools'
  | 'reserved';

export type ContextBudgetPressure = 'normal' | 'warning' | 'critical' | 'over-limit';

export interface ContextProject {
  name: string;
  rootPath: string;
}

export interface ContextChangedFile {
  path: string;
  status: string;
  additions?: number;
  deletions?: number;
}

export interface ContextItemTarget {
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
}

export interface ContextControlState {
  pinnedItemIds?: string[];
  excludedItemIds?: string[];
}

export interface ContextItemControl {
  pinned?: boolean;
  locked?: boolean;
  reason?: 'user-pinned' | 'locked-system-item';
}

export interface ContextItem {
  id: string;
  kind: ContextItemKind;
  title: string;
  content: string;
  source?: string;
  target?: ContextItemTarget;
  priority: number;
  estimatedTokens: number;
  truncated?: boolean;
  control?: ContextItemControl;
}

export interface ContextBudgetReport {
  budgetTokens: number;
  estimatedTokens: number;
  remainingTokens: number;
  usageRatio: number;
  warningThreshold: number;
  compactThreshold: number;
  pressure: ContextBudgetPressure;
  itemCount: number;
  truncatedItemCount: number;
  byKind: Partial<Record<ContextItemKind, number>>;
  byBucket: Record<
    ContextBudgetBucket,
    {
      label: string;
      budgetTokens: number;
      usedTokens: number;
      ratio: number;
      overBudget: boolean;
    }
  >;
}

export interface ContextCompactionResult {
  status: 'created' | 'existing' | 'skipped' | 'error';
  reason:
    'manual' | 'history-window' | 'warning-threshold' | 'force-threshold' | 'not-needed' | 'error';
  sessionId: string;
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
}

export interface ContextPack {
  version: 1;
  sessionId: string;
  createdAt: string;
  model?: ContextModelProfile;
  items: ContextItem[];
  budget: ContextBudgetReport;
  summary: string;
  compaction?: ContextCompactionResult;
  promptContext?: ContextPackPromptInput;
  gitClean?: boolean;
}

export interface ContextModelProfile {
  providerId: string;
  modelId: string;
  contextWindowTokens?: number;
  contextWindowSource?: 'provider-metadata' | 'built-in-catalog' | 'manual-override' | 'fallback';
}

export interface BuildContextPackRequest {
  sessionId: string;
  userMessage: string;
  /**
   * Include persisted conversation summaries, tool digests, and recent messages.
   * Native agent runs set this to false because Agent Core already owns and
   * compacts the canonical ThreadItem history.
   */
  includeSessionHistory?: boolean;
  /** Include the active request as a context item. Callers that pass the same
   * request as the model user message disable this to avoid duplicate intent. */
  includeActiveRequest?: boolean;
  mode?: 'chat' | 'code' | 'side-chat' | 'plan';
  parentSessionId?: string;
  parentTitle?: string;
  projectContext?: ContextProject;
  /** Runtime workspace policy. Disabled memory is neither migrated nor injected. */
  memoryPolicy?: 'disabled' | 'proposal' | 'project-auto';
  changedFiles?: ContextChangedFile[];
  promptContext?: ContextPackPromptInput;
  attachmentPaths?: string[];
  recentFilePaths?: string[];
  contextControls?: ContextControlState;
  model?: ContextModelProfile;
  budgetTokens?: number;
}

export interface CompactContextRequest {
  sessionId: string;
  reason?: 'manual' | 'history-window' | 'warning-threshold' | 'force-threshold';
  keepRecentMessages?: number;
  strategy?: 'extractive' | 'llm' | 'hybrid';
}

export interface RecordToolDigestRequest {
  sessionId: string;
  runId?: string;
  stepId?: string;
  toolName: string;
  status: 'complete' | 'error';
  input?: unknown;
  rawResult?: unknown;
  error?: string;
}
