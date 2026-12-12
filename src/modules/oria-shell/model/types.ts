import type {
  ConversationProfileHandoffContext,
  ConversationProfileHandoffRef,
  OriaCoreMessageReaction,
} from '../../../entities/session';
import type {
  PublicOriaCoreGoalCommandReceipt,
  PublicOriaCoreGoalSetReceipt,
  PublicOriaCoreGoalSnapshot,
  PublicOriaCoreGoalStatus,
  PublicOriaCorePermissionModeId,
  PublicOriaCorePermissionModeOption,
  PublicOriaCorePermissionModeState,
  PublicOriaCoreTurnQueueItem,
  PublicOriaCoreTurnQueueItemStatus,
  PublicOriaCoreTurnQueueResult,
  PublicOriaCoreTurnQueueSnapshot,
  PublicOriaCoreTurnQueueState,
  PublicOriaCoreTurnControlReceipt,
} from '../../../types/electron-api-oria-core';
import type { SidebarAgentScope } from '../../../widgets/codex-shell';
import type { RunBlock } from '../../../entities/run';
import type { OriaCoreTurnSegment } from '../../../shared/lib/oria-core/oriaCoreTurnSegments';
export type { OriaCoreTurnSegment } from '../../../shared/lib/oria-core/oriaCoreTurnSegments';

export type OriaCoreSessionWorkspaceRequest =
  | { workspaceKind: 'project'; projectId: string; cwd: string; profile?: string | null }
  | { workspaceKind: 'projectless'; profile?: string | null };

export interface OriaCoreRuntimeStatusView {
  state: 'stopped' | 'starting' | 'ready' | 'stopping' | 'restarting' | 'crashed' | 'invalid';
  version: string;
  commit: string;
  pid?: number;
  failure?: { code: string; message: string; exitCode?: number | null };
  /** Attempts of the bounded automatic soft-restart ladder (0 outside one). */
  restartAttempt?: number;
  /** Forensics of the last crash that reached the repair gate. */
  lastCrash?: OriaCoreCrashReportView;
  /** Session-only reason the gateway is durably stopped (allowlisted token). */
  stopReason?: 'restore-failed' | 'user' | 'import-failed';
}

export interface OriaCoreCrashReportView {
  id: string;
  at: string;
  state: 'crashed' | 'invalid';
  failure: {
    code: string;
    message: string;
    exitCode?: number | null;
    signal?: string | null;
  };
  pid?: number;
  uptimeMs?: number;
  stderrTail: string[];
  lastRpc?: { method?: string; at?: string } | null;
  restartAttempt: number;
  recentRestarts: number[];
}

export interface OriaCoreSessionView {
  sessionId: string;
  storedSessionId: string;
  parentSessionId: string | null;
  title: string | null;
  workspaceKind: 'project' | 'projectless';
  /** Missing only in provisional legacy sidebar cache rows; runtime responses always provide it. */
  projectId?: string | null;
  cwd: string | null;
  profile: string | null;
  updatedAt: string | null;
  pinned: boolean;
  running?: boolean;
  /**
   * OriaCore source designation (desktop/cli/tool/kanban/...); tool/kanban are deny-listed
   * and missing only in provisional legacy sidebar cache rows, which default to openable.
   */
  source?: string | null;
  canonicalSessionId?: string;
  canonicalSessionResolvedId?: string;
  /** True when the session sits outside hermes' active conversation lists. */
  archived?: boolean;
  semanticArchive: OriaCoreSemanticArchiveSummaryView | null;
  workflowId?: string;
  handoffId?: string;
  handoffFrom?: ConversationProfileHandoffRef;
  handoffOrdinal?: number;
  handoffContext?: ConversationProfileHandoffContext;
}

export type OriaCoreProfileSessionIdentity = ConversationProfileHandoffRef;

export interface OriaCoreProfileHandoffPreview {
  previewToken: string;
  workflowId: string;
  source: OriaCoreProfileSessionIdentity;
  targetProfile: string | null;
  packageHash: string;
  sourceRevision: string;
  context: ConversationProfileHandoffContext;
  capabilities: { profileAvailable: boolean; sameWorkspace: boolean };
  expiresAt: string;
}

export type OriaCoreProfileHandoffPhase =
  'idle' | 'preparing' | 'review' | 'committing' | 'recovery-required';

export interface OriaCoreProfileHandoffBeginInput {
  sourceSessionId: string;
  targetProfile: string | null;
  goal?: string;
  attachmentIds: string[];
}

export interface OriaCoreProfileHandoffController {
  preview: OriaCoreProfileHandoffPreview | null;
  phase: OriaCoreProfileHandoffPhase;
  recoveryTargetSessionId: string | null;
  approvedAttachments: Array<{ id: string; filename: string }>;
  begin(input: OriaCoreProfileHandoffBeginInput): Promise<boolean>;
  commit(): Promise<string | null>;
  cancel(): Promise<boolean>;
  reviseAttachments(attachments: Array<{ id: string; filename: string }>): Promise<boolean>;
  openRecoveryTarget(): Promise<boolean>;
}

export interface OriaCoreProfileHandoffReceipt {
  handoffId: string;
  workflowId: string;
  handoffOrdinal: number;
  source: OriaCoreProfileSessionIdentity;
  targetProfile: string | null;
  target: OriaCoreProfileSessionIdentity | null;
  context: ConversationProfileHandoffContext;
  packageHash: string;
  sourceRevision: string;
  title: string;
  status: 'prepared' | 'committing' | 'committed' | 'cancelled' | 'recovery_required';
  error: string | null;
  preparedAt: string | null;
  committingAt: string | null;
  committedAt: string | null;
  cancelledAt: string | null;
  recoveryRequiredAt: string | null;
  archived: boolean;
  archivedAt?: string | null;
  sourceTombstoneTitle: string | null;
}

export interface OriaCoreProfileHandoffCatalog {
  workflows: OriaCoreProfileHandoffReceipt[];
  handoffs: OriaCoreProfileHandoffReceipt[];
  tombstones: Array<
    OriaCoreProfileSessionIdentity & { title: string | null; recordedAt: string | null }
  >;
}

export interface OriaCoreManagedWorktreeBindingView {
  bindingId: string;
  owner: { profile: string | null; storedSessionId: string };
}

export interface OriaCoreProfileContext {
  name: string;
  profile: string | null;
  isDefault: boolean;
}

export interface OriaCoreProfileCatalogEntry extends OriaCoreProfileContext {
  path: string;
  gatewayRunning: boolean;
  model: string | null;
  provider: string | null;
  skillCount: number;
  description: string;
  descriptionAuto: boolean;
}

export type {
  OriaCoreMessagingCatalog,
  OriaCoreMessagingController,
  OriaCoreMessagingField,
  OriaCoreMessagingPairingCatalog,
  OriaCoreMessagingPlatform,
  OriaCoreMessagingSecretSubmission,
  OriaCoreMessagingUpdateInput,
  OriaCorePairingRequest,
} from '../../../features/oria-channels';

export type OriaCoreProfileCloneSource =
  { kind: 'none' } | { kind: 'profile'; profile: string | null };

export interface OriaCoreProfileMutationState {
  operation: 'create' | 'rename' | 'delete' | 'soul' | 'import' | 'export' | null;
  profile: string | null;
  pending: boolean;
  error: string | null;
}

export type OriaCoreProfileControllerErrorKind = 'catalog' | 'switch' | 'soul';

export interface OriaCoreProfileImportResult {
  cancelled: boolean;
  profile: OriaCoreProfileCatalogEntry | null;
}

export interface OriaCoreProfileExportResult {
  cancelled: boolean;
  filePath: string | null;
}

export interface OriaCoreProfilesController {
  profiles: OriaCoreProfileCatalogEntry[];
  activeProfile: string | null;
  scope: SidebarAgentScope;
  loading: boolean;
  switching: boolean;
  error: string | null;
  errorKind: OriaCoreProfileControllerErrorKind | null;
  mutation: OriaCoreProfileMutationState;
  refresh(): Promise<boolean>;
  select(profile: string | null): Promise<boolean>;
  selectScope(scope: SidebarAgentScope): Promise<boolean>;
  create(input: {
    name: string;
    cloneSource: OriaCoreProfileCloneSource;
  }): Promise<OriaCoreProfileCatalogEntry | null>;
  rename(input: { profile: string; newName: string }): Promise<OriaCoreProfileCatalogEntry | null>;
  delete(profile: string): Promise<boolean>;
  getSoul(profile: string | null): Promise<{ content: string; exists: boolean } | null>;
  setSoul(profile: string | null, content: string): Promise<boolean>;
  importProfile(): Promise<OriaCoreProfileImportResult>;
  exportProfile(profile: string | null): Promise<OriaCoreProfileExportResult>;
}

export interface OriaCoreProjectView {
  id: string;
  path: string;
  profile: string | null;
  isAuto: boolean;
  name: string;
  sessionCount: number;
  lastActive: string | null;
}

export interface OriaCoreSemanticArchiveSummaryView {
  state: 'committed' | 'semantic_only' | 'stale';
  archiveId: string;
  generatedAt: string | null;
  purgeAfter: string | null;
  retainSource: boolean;
  sourcePurgedAt: string | null;
  staleReason: string | null;
  sourceMessageCount: number;
  cleanupError: string | null;
  memorySyncState: string;
  memorySyncError: string | null;
}

export interface OriaCoreSemanticArchiveRecordView extends OriaCoreSemanticArchiveSummaryView {
  logicalSessionId: string;
  sourceSessionIds: string[];
  content: Record<string, unknown>;
  generatorProvider: string | null;
  generatorModel: string | null;
}

export interface OriaCoreSemanticArchivePreviewView {
  previewToken: string;
  logicalSessionId: string;
  sourceSessionIds: string[];
  sourceMessageCount: number;
  content: Record<string, unknown>;
  createdAt: string | null;
  expiresAt: string | null;
  generatorProvider: string | null;
  generatorModel: string | null;
  memorySyncState: string;
  memorySyncError: string | null;
}

export type OriaCoreSemanticArchiveOperationPhase =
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

export interface OriaCoreSemanticArchiveOperationView {
  selectedSessionId: string | null;
  phase: OriaCoreSemanticArchiveOperationPhase;
  operationId: string | null;
  progress: 'started' | 'generating' | 'validating' | 'completed' | 'failed' | null;
  preview: OriaCoreSemanticArchivePreviewView | null;
  archive: OriaCoreSemanticArchiveRecordView | null;
  warnings: Array<{ kind: string; message: string }>;
  error: string | null;
}

export interface OriaCoreHostEventView {
  ownerId: number;
  receivedAt: number;
  type: string;
  payload: unknown;
  session_id?: string;
  transportFailure?: { code: string; message: string; exitCode?: number | null };
}

export type OriaCoreTurnQueueStateView = PublicOriaCoreTurnQueueState;
export type OriaCoreTurnQueueItemStatusView = PublicOriaCoreTurnQueueItemStatus;
export type OriaCoreTurnQueueItemView = PublicOriaCoreTurnQueueItem;
export type OriaCoreTurnQueueSnapshotView = PublicOriaCoreTurnQueueSnapshot;
export type OriaCoreTurnQueueResultView =
  PublicOriaCoreTurnQueueResult<OriaCoreTurnQueueSnapshotView>;
export type OriaCoreTurnControlReceiptView = PublicOriaCoreTurnControlReceipt;
export type OriaCoreGoalStatusView = PublicOriaCoreGoalStatus;
export type OriaCoreGoalSnapshotView = PublicOriaCoreGoalSnapshot;
export type OriaCoreGoalCommandReceiptView = PublicOriaCoreGoalCommandReceipt;
export type OriaCoreGoalSetReceiptView = PublicOriaCoreGoalSetReceipt;
export type OriaCorePermissionModeIdView = PublicOriaCorePermissionModeId;
export type OriaCorePermissionModeOptionView = PublicOriaCorePermissionModeOption;
export type OriaCorePermissionModeStateView = PublicOriaCorePermissionModeState;

export type OriaCoreTurnQueuePendingAction =
  | { kind: 'refresh' | 'enqueue' | 'resume' | 'reorder'; queueItemId?: never }
  | {
      kind: 'edit' | 'move' | 'remove' | 'send-now';
      queueItemId: string;
    };

export interface OriaCoreProjectedMessage {
  id: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  timestamp?: string;
  status?: 'complete' | 'interrupted' | 'error';
  metadata?: Record<string, unknown>;
  rowId?: number;
  /** Local user row acknowledged by this history row, for restoring turn controls. */
  optimisticUserId?: string;
  reactions?: OriaCoreMessageReaction[];
  thinking?: OriaCoreMessageThinking;
  /** Sealed mid-turn commentary（`message.interim`）—— 渲染时不带 action footer，
   *  只有 turn 的最终回复带复制/分支按钮。对齐 Codex ChatMessage.interim。 */
  interim?: boolean;
  midTurnSteer?: boolean;
  /** Full-turn chronological segments (thinking|text|tools) for OriaCore interleave. */
  turnSegments?: OriaCoreTurnSegment[];
  runBlocks?: RunBlock[];
}

export interface OriaCoreProjectedTool {
  id: string;
  name: string;
  status: 'running' | 'complete' | 'interrupted';
  order: number;
  context?: string;
  args?: Record<string, unknown>;
  result?: unknown;
  receivedAt: number;
  payload: Record<string, unknown>;
}

export interface OriaCoreHistoryMessageView {
  /** Display-safe reasoning sidecars, retained verbatim until frontend normalization. */
  thinking?: unknown;
  reasoning?: unknown;
  reasoning_content?: unknown;
  reasoning_details?: unknown;
  toolCalls?: unknown[];
  tool_calls?: unknown[];
  is_error?: boolean;
  display_kind?: string;

  role: 'user' | 'assistant' | 'system' | 'tool';
  content: unknown;
  timestamp?: string;
  tool_call_id?: string;
  toolId?: string;
  toolName?: string;
  toolContext?: string;
  toolArgs?: Record<string, unknown>;
  toolResult?: unknown;
  toolStatus?: 'running' | 'complete' | 'error';
  rowId?: number;
  reactions?: OriaCoreMessageReaction[];
}

interface PromptBase {
  sessionId: string;
  payload: Record<string, unknown>;
}

export type OriaCorePendingPrompt =
  | (PromptBase & { kind: 'clarify'; requestId: string })
  | (PromptBase & { kind: 'sudo'; requestId: string })
  | (PromptBase & { kind: 'secret'; requestId: string });

export type OriaCoreApprovalChoice = 'once' | 'session' | 'always' | 'deny';
export type OriaCoreApprovalTerminalStatus =
  | 'approved_once'
  | 'approved_session'
  | 'approved_always'
  | 'denied'
  | 'timed_out'
  | 'interrupted'
  | 'cancelled';
export type OriaCoreApprovalLocalStatus = 'pending' | OriaCoreApprovalTerminalStatus | 'stale';

export interface OriaCoreApprovalView {
  approvalId: string;
  sessionId: string;
  command: string;
  description: string;
  choices: OriaCoreApprovalChoice[];
  createdAt: number;
  expiresAt: number;
  status: OriaCoreApprovalLocalStatus;
  toolId?: string;
  toolName?: string;
  cwd?: string;
  choice?: OriaCoreApprovalChoice;
  submittingChoice?: OriaCoreApprovalChoice;
  error?: string;
}

export type OriaCoreApprovalCollection = Record<string, Record<string, OriaCoreApprovalView>>;

export type OriaCoreSubagentActivityStatus =
  'active' | 'updated' | 'done' | 'interrupted' | 'error' | 'timeout';

export interface OriaCoreSubagentActivityDoc {
  id: string;
  displayName: string;
  status: OriaCoreSubagentActivityStatus;
  /** 子任务目标（gateway payload.goal）→ 摘要行 objective/副标题（契约勘误三 B1）。 */
  objective?: string;
  /** 完成摘要（complete payload.summary || output_tail）→ 摘要行 result（契约勘误三 B2）。 */
  result?: string;
  /** 首事件接收时刻 ISO（事件 receivedAt）→ 摘要行 startedAt/时长（契约勘误三 B3）。 */
  startedAt?: string;
  /** 完成事件接收时刻 ISO → 摘要行 completedAt（契约勘误三 B3）。 */
  completedAt?: string;
  /** Bounded execution evidence from native subagent.tool events. */
  toolCalls?: Array<{ name: string; preview?: string }>;
}

export interface OriaCoreSubagentActivityGroup {
  anchorMessageId: string;
  items: OriaCoreSubagentActivityDoc[];
}

export interface OriaCoreSubagentActivityProjection {
  open: OriaCoreSubagentActivityDoc[];
  groups: OriaCoreSubagentActivityGroup[];
}

export interface OriaCoreMessageThinking {
  text: string;
  elapsedMs?: number;
}

export interface OriaCoreLiveTurnSnapshot {
  subagentActivity?: OriaCoreSubagentActivityProjection;
  /** Interim rows are also reducer input for stream prefix and segment reconciliation. */
  messages: OriaCoreProjectedMessage[];
  streamingText: string;
  /** Full assistant text accum for this turn (deltas). Live UI shows slice(sealedStreamOffset). */
  assistantStreamAccum: string;
  /** Exclusive offset into assistantStreamAccum already sealed into interim messages. */
  sealedStreamOffset: number;
  /** Monotonic segment id; increments on each interim seal (atomic handoff). */
  streamSegmentId: number;
  thinkingText: string;
  thinkingStartedAt: number | null;
  tools: OriaCoreProjectedTool[];
  activeTurnStatus: 'idle' | 'running' | 'reconnecting' | 'complete' | 'interrupted' | 'error';
  /** The history read may observe a committed reply before its final event arrives. */
  resumedReplyId?: string;
  /** Whether an interim bubble was sealed in this turn. */
  interimBoundaryPending: boolean;
  /** Event-order turn timeline: thinking | text | tools (consecutive tools grouped). */
  turnSegments: OriaCoreTurnSegment[];
}

export interface OriaCoreChatProjection extends OriaCoreLiveTurnSnapshot {
  status: OriaCoreRuntimeStatusView;
  sessions: OriaCoreSessionView[];
  archivedSessions?: OriaCoreSessionView[];
  profileHandoffCatalog?: OriaCoreProfileHandoffCatalog;
  availableProfiles?: Array<string | null>;
  activeSessionId: string | null;
  liveTurnsBySession?: ReadonlyMap<string, OriaCoreLiveTurnSnapshot>;
  /** Completion receipts are kept outside visible history for background-process status. */
  processLifecycle?: { sessionId: string; completedProcessIds: string[] };
  /** Older rows remaining in the legacy cache, or 1 when a gateway cursor is available. */
  hiddenMessageCount: number;
  pendingPrompt: OriaCorePendingPrompt | null;
  /**
   * R11-D06: prompt requests (clarify/sudo/secret) seen for a session that is
   * not yet the active projection — keyed by session id, latest wins. The
   * first-send race emits the request in the same tick as the prompt.submit
   * response, before the created conversation is committed as active; these
   * are replayed at activation instead of being lost forever.
   */
  pendingPromptBuffer: Record<string, OriaCorePendingPrompt>;
  approvalsBySession: OriaCoreApprovalCollection;
  subagentActivity: OriaCoreSubagentActivityProjection;
}
