import type {
  AgentRunEvent,
  DiffSummary,
  RunBlock,
  RunBlockStatus,
  RunState,
} from '../../../entities/run';

export type RawRunEvent = Omit<
  AgentRunEvent,
  | 'detail'
  | 'error'
  | 'input'
  | 'order'
  | 'result'
  | 'runId'
  | 'status'
  | 'stepId'
  | 'summary'
  | 'timestamp'
  | 'title'
  | 'turnItem'
> & {
  detail?: unknown;
  diffSummary?: unknown;
  error?: unknown;
  input?: unknown;
  order?: unknown;
  result?: unknown;
  runId?: unknown;
  status?: unknown;
  stepId?: unknown;
  summary?: unknown;
  timestamp: string;
  title?: unknown;
  turnItem?: unknown;
  /** IPC delivery metadata; excluded from activity presentation. */
  mainPersistence?: 'persisted' | 'fallback';
};

export interface RunActivitySnapshot {
  events: AgentRunEvent[];
  narrative: RunNarrativeDigest;
  runBlocks: RunBlock[];
  runState: RunState;
  threadView: RunThreadView;
  statusDigest: RunStatusDigest;
  latestEvent?: AgentRunEvent;
  runningCount: number;
  hasActivity: boolean;
  isRunning: boolean;
  approvalPlacements?: Record<string, { toolId: string } | { standalone: true }>;
}

export interface RunEventReadState {
  status: 'loading' | 'ready' | 'stale' | 'error';
  error?: string;
}

export type RunApprovalRisk = 'safe' | 'cautious' | 'dangerous' | 'blocked';

export interface RunPendingApproval {
  sessionId: string;
  toolCallId: string;
  toolName: string;
  input: unknown;
  risk?: RunApprovalRisk;
  riskReason?: string;
}

export interface RunActiveToolCall {
  sessionId: string;
  toolName: string;
  input: unknown;
}

export interface RunActivityHints {
  /** Transcript segments retain references to operations outside the recent activity window. */
  includeFullTrace?: boolean;
  activeToolCall?: RunActiveToolCall | null;
  pendingApproval?: RunPendingApproval | null;
}

export type RunNarrativeKind =
  | 'current'
  | 'inspect'
  | 'edit'
  | 'command'
  | 'changes'
  | 'model'
  | 'fallback'
  | 'plan'
  | 'proposal'
  | 'approval'
  | 'summary'
  | 'error'
  | 'preview'
  | 'tool';

export type RunNarrativeAction = 'changes' | 'terminal' | 'progress' | 'preview';

export interface RunNarrativeItem {
  id: string;
  kind: RunNarrativeKind;
  status: RunBlockStatus;
  title: string;
  titleKey?: string;
  summary?: string;
  summaryKey?: string;
  count?: number;
  targets?: string[];
  diffSummary?: DiffSummary;
  action?: RunNarrativeAction;
  stepIds: string[];
}

export interface RunNarrativeDigest {
  status: RunState['status'];
  title: string;
  titleKey?: string;
  summary?: string;
  summaryKey?: string;
  completedCount: number;
  totalCount: number;
  hiddenCount: number;
  hasErrors: boolean;
  hasChanges: boolean;
  items: RunNarrativeItem[];
}

export type RunViewAction = 'changes' | 'terminal' | 'progress' | 'preview';
export type RunViewEmphasis = 'active' | 'normal' | 'attention' | 'outcome';

export interface RunPatchFileView {
  path: string;
  kind: DiffSummary['files'][number]['kind'];
  additions?: number;
  deletions?: number;
  status: 'pending' | 'applied' | 'accepted' | 'reverted';
}

export interface RunOutcomeArtifactView {
  id: string;
  type: 'file' | 'url' | 'terminal' | 'changes' | 'preview' | 'progress' | 'text';
  title: string;
  value: string;
  summary?: string;
}

export interface RunThreadItemView {
  id: string;
  kind: RunNarrativeKind | 'patch';
  status: RunBlockStatus;
  title: string;
  titleKey?: string;
  summary?: string;
  summaryKey?: string;
  count?: number;
  targets?: string[];
  action?: RunViewAction;
  diffSummary?: DiffSummary;
  patchFiles?: RunPatchFileView[];
  input?: Record<string, unknown>;
  output?: string;
  error?: string;
  toolUseId?: string;
  toolName?: string;
  defaultExpanded: boolean;
  emphasis: RunViewEmphasis;
  stepIds: string[];
}

export interface RunOutcomeView {
  id: string;
  status: RunState['status'];
  title: string;
  titleKey?: string;
  summary?: string;
  summaryKey?: string;
  diffSummary?: DiffSummary;
  changedFiles: RunPatchFileView[];
  artifacts?: RunOutcomeArtifactView[];
  hasErrors: boolean;
}

export interface RunThreadView {
  id: string;
  status: RunState['status'];
  title: string;
  titleKey?: string;
  summary?: string;
  summaryKey?: string;
  completedCount: number;
  totalCount: number;
  hiddenCount: number;
  hasActivity: boolean;
  hasChanges: boolean;
  hasErrors: boolean;
  items: RunThreadItemView[];
  outcome?: RunOutcomeView;
}

export type RunStatusDigestTone = 'idle' | 'running' | 'complete' | 'error' | 'waiting';

export type RunStatusDigestItemKind = RunNarrativeKind | 'approval' | 'attention' | 'outcome';

export interface RunStatusDigestItem {
  id: string;
  kind: RunStatusDigestItemKind;
  status: RunBlockStatus;
  title: string;
  titleKey?: string;
  summary?: string;
  summaryKey?: string;
  count?: number;
  metric?: string;
  targets?: string[];
  diffSummary?: DiffSummary;
}

export interface RunStatusDigest {
  tone: RunStatusDigestTone;
  title: string;
  titleKey?: string;
  subtitle?: string;
  subtitleKey?: string;
  metric?: string;
  current?: RunStatusDigestItem;
  attention?: RunStatusDigestItem;
  highlights: RunStatusDigestItem[];
  outcome?: RunStatusDigestItem;
  hiddenCount: number;
  hasActivity: boolean;
  hasActionRequired: boolean;
}

export type TaskProgressStatus = 'idle' | 'running' | 'complete' | 'error';
export type TaskProgressStepStatus = 'pending' | 'running' | 'complete' | 'error';

export interface TaskProgressStep {
  id: string;
  title: string;
  status: TaskProgressStepStatus;
}

export interface TaskProgressList {
  id: string;
  steps: TaskProgressStep[];
  completedCount: number;
  totalCount: number;
  status: TaskProgressStatus;
}
