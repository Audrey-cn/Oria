/** Host facts and parent references only. RPE retains all execution authority. */
export interface RpeHostCapabilities {
  schemaVersion: string;
  version: string;
  methods: string[];
  automaticConfirmation: boolean;
  automaticExecution: boolean;
  trustedConfirmationRequired: boolean;
  contracts?: string[];
  contractReadiness?: Record<
    string,
    { status: 'ready' | 'unsupported' | 'unavailable'; reason?: string }
  >;
  catalogSha256?: string;
  sandboxBackend?: string | null;
  mcpStdio?: boolean;
  scopedJson?: boolean;
}

export interface RpeWorkflowStatus {
  enabled: boolean;
  available: boolean;
  reason?: string;
  bundledOriaCoreVersion: string;
  rpeHostVersion: string | null;
  capabilities: RpeHostCapabilities | null;
}

export type RpeBoundaryState =
  | 'drafting'
  | 'awaiting_confirmation'
  | 'confirmed'
  | 'running'
  | 'succeeded'
  | 'missing'
  | 'conflict'
  | 'unsupported'
  | 'cancel_pending'
  | 'cancelled'
  | 'too_late'
  | 'unknown'
  | 'failed'
  | 'interrupted'
  | 'forbidden';

export type RpeTaskStatus = RpeBoundaryState | 'stale';

export interface RpeTaskLinkage {
  jobId: string;
  operationId: string;
  sessionId: string;
  ownerId: number;
  workspace: string;
  proposalId: string | null;
  digest: string | null;
  generation: number;
  confirmationId: string | null;
  runId: string | null;
  status: RpeTaskStatus;
  createdAt: string;
  updatedAt: string;
}

const builtinToolCategories = {
  'xlsx.inspect': 'spreadsheet',
  'tabular.deduplicate': 'tabular',
  'tabular.filter': 'tabular',
  'json.normalize': 'json',
  'json.patch': 'json',
  'env.patch': 'env',
  'sqlite.query_export': 'sqlite',
} as const;

export type RpeBuiltinCapability = keyof typeof builtinToolCategories;
// Keep built-in completions while allowing Host-registered plugin contracts.
export type RpeContractCapability = RpeBuiltinCapability | (string & {});
export type RpeToolCategory = (typeof builtinToolCategories)[RpeBuiltinCapability] | 'contract';

export function rpeToolCategoryForCapability(capability?: string): RpeToolCategory {
  return capability && Object.hasOwn(builtinToolCategories, capability)
    ? builtinToolCategories[capability as RpeBuiltinCapability]
    : 'contract';
}

type RpeContractExecution = Record<string, unknown> & { input_path?: string; output_path?: string };
type RpeWorkbookExecution = RpeContractExecution & {
  output_path: string;
  mode: 'rows' | 'sheets' | 'formulas';
  sheet?: string;
};

/** The default keeps the workbook form's execution options strongly typed. */
export interface RpeTaskDraft<Capability extends RpeContractCapability = 'xlsx.inspect'> {
  capability: Capability;
  constraints: unknown[];
  execution: Capability extends 'xlsx.inspect' ? RpeWorkbookExecution : RpeContractExecution;
  requirements: unknown[];
  unresolved: unknown[];
}

export interface RpeTaskView {
  jobId: string | null;
  operationId: string | null;
  status: RpeTaskStatus;
  hostStatus: string;
  proposalId: string | null;
  digest: string | null;
  generation: number | null;
  confirmationId: string | null;
  runId: string | null;
  draft: Record<string, unknown> | null;
  requirements: unknown[];
  provenance: Record<string, unknown>;
  source: Record<string, unknown> | null;
  sources: unknown[];
  missing: string[];
  errors: string[];
  summary: string | null;
  artifact: unknown;
  fallbackReason?: string;
  terminal: boolean | null;
  terminalState: string | null;
  cleanupState: string | null;
  allowedRecoveryActions: string[];
  businessRulesChecked: false;
  runtimeVersions: { bundledOriaCoreVersion: string; rpeHostVersion: string | null };
}

export interface RpeStartTaskInput {
  raw: string;
  sessionId: string;
  workspace: string;
  draft?: RpeTaskDraft<RpeContractCapability>;
  fromOperationId?: string;
}
export interface RpeShowTaskInput {
  operationId: string;
}
export interface RpeConfirmTaskInput extends RpeShowTaskInput {
  digest: string;
  generation: number;
}
export interface RpeReviewBinding {
  sessionId: string;
  reviewId: string;
  proposalId: string;
  digest: string;
  confirmationId: string | null;
}

export interface RpeCancelTaskInput extends RpeShowTaskInput {
  /** Internal Host clients may cancel by operation. Desktop IPC always requires the reviewed version. */
  reviewBinding?: RpeReviewBinding;
  expectedGeneration: number;
  reason?: string;
}
export type RpeReconcileTaskInput = RpeShowTaskInput;

export type RpeAttachmentPrecheckResult = 'ready' | 'removed_in_ui' | 'missing_on_disk';

export interface RpeExecuteOperationResult extends RpeTaskView {
  executionErrorCode: string | null;
}

export interface RpeHandoffOperationResult {
  operationId: string | null;
  status: RpeTaskStatus;
  errors: string[];
}

export interface RpeRuleSharing {
  recipients: { profile: string; name: string; token: string }[];
  sharedWith: string | null;
  revision: string;
  rule: string;
}

export interface RpeProposalReview {
  hostProposalId?: string;
  canWithdrawRule?: boolean;
  canShareRule?: boolean;
  sharedRule?: boolean;
  id: string;
  title: string;
  summary: string;
  content: string;
  status: 'pending' | 'approved' | 'rejected' | 'applied';
  operationId: string;
  state: RpeTaskStatus;
  digest: string | null;
  generation: number | null;
  confirmationId: string | null;
  runId: string | null;
  errors: string[];
}

export interface RpeWorkflowApi {
  component?(action: RpeComponentAction): Promise<RpeComponentState>;
  onComponentChanged?(callback: (state: RpeComponentState) => void): () => void;
  getStatus(): Promise<RpeWorkflowStatus>;
  setEnabled(input: { enabled: boolean }): Promise<RpeWorkflowStatus>;
  listTasks(): Promise<RpeTaskLinkage[]>;
  startTask(input: RpeStartTaskInput): Promise<RpeTaskView>;
  showTask(input: RpeShowTaskInput): Promise<RpeTaskView>;
  confirmTask(input: RpeConfirmTaskInput): Promise<RpeTaskView>;
  cancelTask(input: RpeCancelTaskInput): Promise<RpeTaskView>;
  reconcileTask(input: RpeReconcileTaskInput): Promise<RpeTaskView>;
  precheckAttachment?(input: {
    operationId: string;
    removedInUi: boolean;
  }): Promise<RpeAttachmentPrecheckResult>;
  executeOperation?(operationId: string): Promise<RpeExecuteOperationResult>;
  handoffOperation?(operationId: string, targetOwner: number): Promise<RpeHandoffOperationResult>;
  withdrawRule?(operationId: string): Promise<boolean>;
  getRuleSharing?(operationId: string): Promise<RpeRuleSharing | null>;
  setRuleSharing?(input: {
    operationId: string;
    revision: string;
    recipientToken: string | null;
  }): Promise<boolean>;
  checkBotReceipt?(input: { taskId: string }): Promise<void>;
  claimBotProposal?(input: {
    taskId: string;
    operationId: string;
  }): Promise<{ sessionId: string; operationId: string }>;
  listReviews?(input: { sessionId: string }): Promise<RpeProposalReview[]>;
  onReviewsChanged?(callback: (sessionId: string) => void): () => void;
}

export type RpeChannel = 'verified' | 'upstream' | 'preview';
export interface RpeBuild {
  version: string;
  revision: string;
  sha256: string;
  track: 'bundled' | RpeChannel;
  notes: string;
}
export interface RpeComponentState {
  current: RpeBuild;
  previous: RpeBuild | null;
  available: RpeBuild[];
  channel: RpeChannel;
  pinned: boolean;
  autoCheck: boolean;
  checkedAt: number | null;
  upstream: string | null;
  notice: boolean;
  phase: 'idle' | 'checking' | 'downloading' | 'testing' | 'switching';
  percent: number | null;
  problem:
    | 'offline'
    | 'untrusted'
    | 'incompatible'
    | 'busy'
    | 'failed'
    | 'review-required'
    | 'recovered'
    | 'development'
    | 'pinned'
    | null;
}
export type RpeComponentAction =
  | { type: 'state' | 'daily' | 'check' | 'dismiss' | 'restore' | 'rollback' | 'import' }
  | { type: 'channel'; channel: RpeChannel }
  | { type: 'pin' | 'autoCheck'; value: boolean }
  | { type: 'install'; sha256: string };

export const RPE_SCOPED_JSON_RECOVERY_OFFERED = 'rpe.scoped-json-recovery-offered';

export interface RpeScopedJsonRecoveryRef {
  sessionId: string;
  recoveryId: string;
}

export type RpeScopedJsonRecoveryDiscard = Pick<RpeScopedJsonRecoveryRef, 'sessionId'> &
  Partial<Pick<RpeScopedJsonRecoveryRef, 'recoveryId'>>;

export interface RpeScopedJsonRecoveryOffer extends RpeScopedJsonRecoveryRef {
  expiresAt: number;
  originalPrompt: string;
  plan:
    | { kind: 'read'; source: string }
    | { kind: 'copy'; source: string; target: string; style: 'pretty' | 'minify' };
}

export type RpeScopedJsonRecoveryResult =
  | { kind: 'preview'; text: string }
  | { kind: 'pending-review' }
  | { kind: 'unavailable' }
  | { kind: 'unconfirmed' };
