import type { BrowserAssistanceResolver } from '../../shared/browser-assistance';
import type { OriaCoreRestEndpoint } from './rest-sidecar';
import type { OriaCoreServerRequest } from './json-rpc-client';
import type { OriaCoreGatewayEvent, OriaCoreRpcMethod } from './protocol';
import type { OriaCoreManagedWorktreeOwner } from '../worktree/types';
import type { OriaCoreCrashReport, OriaCoreRuntimeStatus } from './supervisor';
import type { OriaCoreEnvVarInfo } from './env-config';
import type {
  OriaCoreAutomationBlueprints,
  OriaCoreAchievement,
  OriaCoreAchievementsState,
  OriaCoreAchievementScanStatus,
  OriaCoreCronDeliveryTarget,
  OriaCoreCronJob,
  OriaCoreCronJobCreatePayload,
  OriaCoreCronJobUpdates,
  OriaCoreCuratorStatus,
  OriaCoreHubAction,
  OriaCoreHubActionStatus,
  OriaCoreKanbanBoard,
  OriaCoreKanbanBoardsResponse,
  OriaCoreKanbanStats,
  OriaCoreMcpCatalogState,
  OriaCoreMcpCatalogInstallResult,
  OriaCoreMcpOAuthFlow,
  OriaCoreMcpTestResult,
  OriaCoreMemoryProviderConfig,
  OriaCoreMemoryProviderOAuthStatus,
  OriaCoreMemoryStatus,
  OriaCoreSkillHubPreview,
  OriaCoreSkillHubScanResult,
  OriaCoreSkillHubSearch,
  OriaCoreSkillHubSources,
  OriaCoreSkillDetail,
  OriaCoreSkillSummary,
  OriaCoreUsageAnalytics,
  OriaCoreTerminalBackendState,
  OriaCoreTerminalBackendSelectResult,
  OriaCoreToolset,
  OriaCoreToolsetConfig,
  OriaCoreToolsetModels,
  OriaCoreToolsetProviderSelectResult,
  OriaCoreToolsetModelSelectResult,
  OriaCoreToolsetToggleResult,
  OriaCoreWebhookCreatePayload,
  OriaCoreWebhookCreateResponse,
  OriaCoreWebhookEnableResponse,
  OriaCoreWebhookRoute,
  OriaCoreWebhooksCatalog,
} from './capability-hubs';
import type { OriaCoreOpsAction, OriaCoreOpsStatus } from './ops-runner';
import type { OriaCoreChatConfigPatch, OriaCoreChatConfigValues } from './chat-config';
import type {
  OriaCoreWorkspaceConfigPatch,
  OriaCoreWorkspaceConfigValues,
} from './workspace-config';
import type { OriaCoreSafetyConfigPatch, OriaCoreSafetyConfigValues } from './safety-config';
import type { OriaCoreMemoryConfigPatch, OriaCoreMemoryConfigValues } from './memory-config';
import type { OriaCoreAdvancedConfigPatch, OriaCoreAdvancedConfigValues } from './advanced-config';
import type { OriaCoreStarmapGraph } from './starmap-graph';
import type { OriaCoreSetAuxiliaryModelInput } from './auxiliary-model-config';
import type {
  OriaCoreFallbackModel,
  OriaCoreGetFallbackModelsInput,
  OriaCoreSetFallbackModelsInput,
} from './fallback-model-config';

export type { OriaCoreSetAuxiliaryModelInput } from './auxiliary-model-config';
export type {
  OriaCoreFallbackModel,
  OriaCoreGetFallbackModelsInput,
  OriaCoreSetFallbackModelsInput,
} from './fallback-model-config';

export type {
  OriaCoreProfileCapabilities,
  OriaCoreUpstreamProfileSummary,
} from './profile-adapter';

export type {
  OriaCoreAutomationBlueprint,
  OriaCoreAutomationBlueprintField,
  OriaCoreAutomationBlueprints,
  OriaCoreAchievement,
  OriaCoreAchievementsState,
  OriaCoreAchievementScanStatus,
  OriaCoreAchievementTier,
  OriaCoreCronDeliveryTarget,
  OriaCoreCronJob,
  OriaCoreCronJobCreatePayload,
  OriaCoreCronJobSchedule,
  OriaCoreCronJobUpdates,
  OriaCoreCuratorStatus,
  OriaCoreHubAction,
  OriaCoreHubActionStatus,
  OriaCoreKanbanBoard,
  OriaCoreKanbanBoardMeta,
  OriaCoreKanbanBoardsResponse,
  OriaCoreKanbanColumn,
  OriaCoreKanbanStats,
  OriaCoreKanbanTask,
  OriaCoreMcpCatalogDiagnostic,
  OriaCoreMcpCatalogEntry,
  OriaCoreMcpCatalogInstallResult,
  OriaCoreMcpCatalogState,
  OriaCoreMcpOAuthFlow,
  OriaCoreMcpRequiredEnvField,
  OriaCoreMcpServer,
  OriaCoreMcpTestResult,
  OriaCoreMcpToolInfo,
  OriaCoreMemoryProviderConfig,
  OriaCoreMemoryProviderField,
  OriaCoreMemoryProviderOAuthStatus,
  OriaCoreMemoryProviderStatus,
  OriaCoreMemoryStatus,
  OriaCoreSkillDetail,
  OriaCoreSkillHubInstalledEntry,
  OriaCoreSkillHubPreview,
  OriaCoreSkillHubResult,
  OriaCoreSkillHubScanFinding,
  OriaCoreSkillHubScanResult,
  OriaCoreSkillHubSearch,
  OriaCoreSkillHubSource,
  OriaCoreSkillHubSources,
  OriaCoreSkillSummary,
  OriaCoreUsageAnalytics,
  OriaCoreUsageAnalyticsDailyEntry,
  OriaCoreUsageAnalyticsModelEntry,
  OriaCoreUsageAnalyticsTotals,
  OriaCoreTerminalBackend,
  OriaCoreTerminalBackendState,
  OriaCoreTerminalBackendStatus,
  OriaCoreTerminalBackendSelectResult,
  OriaCoreToolset,
  OriaCoreToolsetConfig,
  OriaCoreToolsetModel,
  OriaCoreToolsetModels,
  OriaCoreToolsetProvider,
  OriaCoreToolsetProviderEnv,
  OriaCoreToolsetProviderSelectResult,
  OriaCoreToolsetModelSelectResult,
  OriaCoreToolsetToggleResult,
  OriaCoreWebhookCreatePayload,
  OriaCoreWebhookCreateResponse,
  OriaCoreWebhookEnableResponse,
  OriaCoreWebhookRoute,
  OriaCoreWebhooksCatalog,
} from './capability-hubs';
export type { OriaCoreEnvVarInfo } from './env-config';
export type { OriaCoreOpsAction, OriaCoreOpsStatus } from './ops-runner';
export type {
  OriaCoreChatConfigKey,
  OriaCoreChatConfigPatch,
  OriaCoreChatConfigValues,
} from './chat-config';
export type {
  OriaCoreWorkspaceConfigKey,
  OriaCoreWorkspaceConfigPatch,
  OriaCoreWorkspaceConfigValues,
} from './workspace-config';
export type {
  OriaCoreSafetyConfigKey,
  OriaCoreSafetyConfigPatch,
  OriaCoreSafetyConfigValues,
} from './safety-config';
export type {
  OriaCoreMemoryConfigKey,
  OriaCoreMemoryConfigPatch,
  OriaCoreMemoryConfigValues,
} from './memory-config';
export type {
  OriaCoreAdvancedConfigKey,
  OriaCoreAdvancedConfigPatch,
  OriaCoreAdvancedConfigValues,
} from './advanced-config';
export type { OriaCoreCrashReport } from './crash-forensics';

export interface OriaCoreCapabilityHubProfileInput {
  profile: string | null;
}

export interface OriaCoreKanbanBoardInput {
  /** Board slug; omitted/null reads the server's current board. */
  board?: string | null;
}

export interface OriaCoreConnectionRevalidateResult {
  ok: boolean;
  /** Official Hermes returns true when a remote backend was rebuilt; New CC's
   *  local backend self-heals in the supervisor, so this stays false. */
  rebuilt: boolean;
}

export interface OriaCoreEnvVarSetInput {
  profile: string | null;
  key: string;
  value: string;
}

export interface OriaCoreEnvVarKeyInput {
  profile: string | null;
  key: string;
}

export interface OriaCoreCapabilityHubDetailInput extends OriaCoreCapabilityHubProfileInput {
  name: string;
}

export interface OriaCoreSkillDescriptionLocalizationInput {
  language: 'zh' | 'en';
  entries: Array<{ name: string; description: string }>;
}

export interface OriaCoreHubSkillToggleInput extends OriaCoreCapabilityHubProfileInput {
  name: string;
  enabled: boolean;
}

export interface OriaCoreSkillHubSearchInput extends OriaCoreCapabilityHubProfileInput {
  q: string;
  source?: string;
  limit?: number;
}

export interface OriaCoreSkillHubIdentifierInput extends OriaCoreCapabilityHubProfileInput {
  identifier: string;
}

export interface OriaCoreHubActionStatusInput extends OriaCoreCapabilityHubProfileInput {
  name: string;
  /** Tail size for the returned log snapshot; clamped by the service. */
  lines?: number;
}

export interface OriaCoreHubCronCreateInput extends OriaCoreCapabilityHubProfileInput {
  payload: OriaCoreCronJobCreatePayload;
}

export interface OriaCoreHubCronUpdateInput extends OriaCoreCapabilityHubProfileInput {
  id: string;
  updates: OriaCoreCronJobUpdates;
}

export interface OriaCoreHubCronIdInput extends OriaCoreCapabilityHubProfileInput {
  id: string;
}

export interface OriaCoreHubCronRedeliverInput extends OriaCoreHubCronIdInput {
  executionId: string;
}

export interface OriaCoreHubAutomationInstantiateInput extends OriaCoreCapabilityHubProfileInput {
  blueprint: string;
  values: Record<string, string>;
}

export type OriaCoreHubCronTriggerInput = OriaCoreCapabilityHubDetailInput;

export interface OriaCoreHubMcpCreateInput extends OriaCoreCapabilityHubDetailInput {
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  auth?: 'header';
  bearer_token?: string;
}

export interface OriaCoreHubMcpInstallInput extends OriaCoreCapabilityHubProfileInput {
  name: string;
  env: Record<string, string>;
  browserSignIn?: true;
}

export interface OriaCoreHubMcpOAuthFlowInput extends OriaCoreCapabilityHubProfileInput {
  flowId: string;
}

export interface OriaCoreHubMemoryResetInput extends OriaCoreCapabilityHubProfileInput {
  target: 'all' | 'memory' | 'user';
}

export interface OriaCoreMemoryProviderOAuthInput extends OriaCoreCapabilityHubProfileInput {
  provider: string;
}

export interface OriaCoreWebhookCreateInput extends OriaCoreCapabilityHubProfileInput {
  payload: OriaCoreWebhookCreatePayload;
}

export interface OriaCoreWebhookEnabledInput extends OriaCoreCapabilityHubProfileInput {
  name: string;
  enabled: boolean;
}

export interface OriaCoreCuratorPausedInput extends OriaCoreCapabilityHubProfileInput {
  paused: boolean;
}

export interface OriaCoreTerminalBackendSelectInput extends OriaCoreCapabilityHubProfileInput {
  backend: string;
}

export interface OriaCoreToolsetNameInput extends OriaCoreCapabilityHubProfileInput {
  name: string;
}

export interface OriaCoreToolsetToggleInput extends OriaCoreToolsetNameInput {
  enabled: boolean;
}

export interface OriaCoreToolsetProviderSelectInput extends OriaCoreToolsetNameInput {
  provider: string;
  capability?: 'search' | 'extract';
}

export type OriaCoreWorkspaceConfigInput = OriaCoreCapabilityHubProfileInput;

export interface OriaCoreWorkspaceConfigSaveInput extends OriaCoreCapabilityHubProfileInput {
  /** Declared workspace keys only; unknown keys are rejected fail-closed. */
  patch: OriaCoreWorkspaceConfigPatch;
}

export interface OriaCoreWorkspaceConfig {
  profile: string | null;
  values: OriaCoreWorkspaceConfigValues;
}

export interface OriaCoreWorkspaceConfigSaveResult {
  ok: boolean;
  values: OriaCoreWorkspaceConfigValues;
}

export type OriaCoreChatConfigInput = OriaCoreCapabilityHubProfileInput;

export interface OriaCoreChatConfigSaveInput extends OriaCoreCapabilityHubProfileInput {
  /** Declared chat keys only; unknown keys are rejected fail-closed. */
  patch: OriaCoreChatConfigPatch;
}

export interface OriaCoreChatConfig {
  profile: string | null;
  values: OriaCoreChatConfigValues;
}

export interface OriaCoreChatConfigSaveResult {
  ok: boolean;
  values: OriaCoreChatConfigValues;
}

export type OriaCoreSafetyConfigInput = OriaCoreCapabilityHubProfileInput;

export interface OriaCoreSafetyConfigSaveInput extends OriaCoreCapabilityHubProfileInput {
  /** Declared safety keys only; unknown keys are rejected fail-closed. */
  patch: OriaCoreSafetyConfigPatch;
}

export interface OriaCoreSafetyConfig {
  profile: string | null;
  values: OriaCoreSafetyConfigValues;
}

export interface OriaCoreSafetyConfigSaveResult {
  ok: boolean;
  values: OriaCoreSafetyConfigValues;
}

export type OriaCoreMemoryConfigInput = OriaCoreCapabilityHubProfileInput;

export interface OriaCoreMemoryConfigSaveInput extends OriaCoreCapabilityHubProfileInput {
  /** Declared memory/context keys only; unknown keys are rejected fail-closed. */
  patch: OriaCoreMemoryConfigPatch;
}

export interface OriaCoreMemoryConfig {
  profile: string | null;
  values: OriaCoreMemoryConfigValues;
}

export interface OriaCoreMemoryConfigSaveResult {
  ok: boolean;
  values: OriaCoreMemoryConfigValues;
}

export type OriaCoreAdvancedConfigInput = OriaCoreCapabilityHubProfileInput;

export interface OriaCoreAdvancedConfigSaveInput extends OriaCoreCapabilityHubProfileInput {
  /** Declared advanced keys only; unknown keys are rejected fail-closed. */
  patch: OriaCoreAdvancedConfigPatch;
}

export interface OriaCoreAdvancedConfig {
  profile: string | null;
  values: OriaCoreAdvancedConfigValues;
}

export interface OriaCoreAdvancedConfigSaveResult {
  ok: boolean;
  values: OriaCoreAdvancedConfigValues;
}

export type OriaCoreStarmapGraphInput = OriaCoreCapabilityHubProfileInput;

export interface OriaCoreStarmapGraphResult {
  profile: string | null;
  graph: OriaCoreStarmapGraph;
}

export interface OriaCoreToolsetModelsInput extends OriaCoreToolsetNameInput {
  provider?: string;
}

export interface OriaCoreToolsetModelSelectInput extends OriaCoreToolsetNameInput {
  model: string;
  provider?: string;
}

/** Ops actions the renderer may ask the main process to spawn. Fixed
 * allowlist — no arguments ever cross the IPC boundary. */
export interface OriaCoreHubOpStartInput {
  action: OriaCoreOpsAction;
}

export interface OriaCoreHubOpStatusInput {
  action: OriaCoreOpsAction;
  /** Tail size for the returned log snapshot; clamped by the runner. */
  lines?: number;
}

export interface OriaCoreHubUsageAnalyticsInput extends OriaCoreCapabilityHubProfileInput {
  /** Lookback window in days; validated to 1..365 at the IPC boundary. */
  days: number;
}

/**
 * Port for the maintenance ops runner (direct `hermes <op>` spawns against
 * the bundled runtime). Deliberately separate from the REST backend port so
 * doctor stays available when the gateway/sidecar is down, and so the REST
 * client keeps its read-only-by-construction guarantee.
 */
export interface OriaCoreOpsRunnerPort {
  start(action: OriaCoreOpsAction): OriaCoreOpsStatus;
  status(action: OriaCoreOpsAction, lines?: number): OriaCoreOpsStatus;
  stop(options?: { graceMs?: number }): Promise<void>;
}

/**
 * One row of the gateway's `commands.catalog` — the slash-command registry
 * plus skill commands, flattened for the composer popover. Read-only.
 */
export interface OriaCoreSlashCommandEntry {
  /** The command with its leading slash, e.g. `/help`. */
  command: string;
  description: string;
  /** Registry category; skill commands land under `Skills`. */
  category: string;
  kind: 'command' | 'skill';
  /** Observed skill activity (use + view + patch); 0 for registry commands. */
  usage: number;
}

export interface OriaCoreSlashCommandCatalog {
  commands: OriaCoreSlashCommandEntry[];
}

export interface OriaCoreWorkspaceFileEntry {
  /** Path relative to the session workspace root, always `/`-separated. */
  relativePath: string;
  isDirectory: boolean;
}

export interface OriaCoreResolveUnknownInput {
  sessionId: string;
  submissionId: string;
  admissionId: string;
}

export interface OriaCorePromptReceipt {
  canResolve?: true;
  submissionId: string;
  admissionId?: string;
  status: 'queued' | 'started' | 'terminal' | 'unknown' | 'absent';
  outcome?: string;
}

export interface OriaCoreSupervisorPort {
  readonly promptOutboxDirectory?: string;
  onValidatedWake?(listener: () => void): () => void;
  hasProfileVault?(): Promise<boolean>;
  start(): Promise<OriaCoreRuntimeStatus>;
  getStatus(): OriaCoreRuntimeStatus;
  request<T>(
    method: OriaCoreRpcMethod | 'groups.members.update',
    params: Record<string, unknown>
  ): Promise<T>;
  authorizeManagedWorktree(input: {
    cwd: string;
    gitCommonDir: string;
    profile: string | null;
    projectId: string;
  }): Promise<unknown>;
  stop(options?: { graceMs?: number }): Promise<void>;
  onGatewayEvent(listener: (event: OriaCoreGatewayEvent) => void): () => void;
  replayServerRequests?(sessionId: string, snapshot: unknown): void;
  onServerRequest?(handler: (request: OriaCoreServerRequest) => boolean): () => void;
  onStatus(listener: (status: OriaCoreRuntimeStatus) => void): () => void;
  /** Persisted crash forensics (newest last); absent when unavailable. */
  readCrashForensics?(limit?: number): Promise<OriaCoreCrashReport[]>;
  getMessagingDependencies?(
    platformIds: string[]
  ): Promise<Record<string, OriaCoreMessagingDependencies>>;
  installMessagingDependencies?(platformId: string): Promise<OriaCoreMessagingDependencies>;
}

/**
 * Port for the lazily-managed Oria Core REST backend (`hermes serve` sidecar).
 * The runtime service resolves the endpoint on first hub request and keeps
 * every typed read or mutation inside the backend's request policy.
 */
export interface OriaCoreRestBackendPort {
  /** Only terminal close cancels reads. An issued write still drains normally. */
  readonly shutdownSignal?: AbortSignal;
  resolveEndpoint(profile?: string | null): Promise<OriaCoreRestEndpoint>;
  stop(options?: { graceMs?: number }): Promise<void>;
  /**
   * Terminal stop (composition closing / app shutdown): after this resolves,
   * resolveEndpoint must reject instead of ever spawning a new backend.
   * `stop()` stays resumable because import/restore maintenance stops the
   * runtime and later hub reads must be able to pull the backend back up.
   */
  close?(options?: { graceMs?: number }): Promise<void>;
}

interface OriaCoreSessionSummaryBase {
  sessionId: string;
  storedSessionId: string;
  parentSessionId: string | null;
  title: string | null;
  profile: string | null;
  updatedAt: string | null;
  pinned: boolean;
  /** Oria Core source designation (desktop/cli/tool/kanban/...); tool/kanban are deny-listed. */
  source: string | null;
  archived: boolean;
  semanticArchive: OriaCoreSemanticArchiveSummary | null;
  workflowId?: string;
  handoffId?: string;
  handoffFrom?: OriaCoreProfileSessionIdentity;
  handoffOrdinal?: number;
  handoffContext?: OriaCoreProfileHandoffContext;
}

export type OriaCoreSessionSummary = OriaCoreSessionSummaryBase &
  (
    | { workspaceKind: 'project'; projectId: string; cwd: string }
    | { workspaceKind: 'projectless'; projectId: null; cwd: null }
  );

export interface OriaCoreSessionMetadataPatch {
  title?: string;
  pinned?: boolean;
}

export interface OriaCoreProjectRef {
  id: string;
  path: string;
  profile: string | null;
  isAuto: boolean;
}

export interface OriaCoreProjectSummary extends OriaCoreProjectRef {
  name: string;
  sessionCount: number;
  lastActive: string | null;
}

export interface OriaCoreProjectRenameInput extends OriaCoreProjectRef {
  name: string;
}

export interface OriaCoreResolvedProject {
  projectId: string;
  profile: string | null;
  root: string;
  isAuto: boolean;
}

export interface OriaCoreSessionExportPayload {
  schemaVersion: 1;
  exportedAt: string;
  session: {
    id: string;
    title: string | null;
    cwd: string | null;
    profile: string | null;
    source: string | null;
    startedAt: string | null;
    updatedAt: string | null;
    archived: boolean;
    pinned: boolean;
  };
  messages: Array<Record<string, unknown>>;
}

export type OriaCoreArchivedConversationPayload =
  | { kind: 'full_source'; payload: OriaCoreSessionExportPayload }
  | { kind: 'semantic_source'; payload: Record<string, unknown> }
  | { kind: 'semantic_only'; payload: OriaCoreSemanticArchiveRecord };

export interface OriaCoreSemanticArchiveSearchFailure {
  profile: string | null;
  sessionIds: string[];
  error: string;
}

export interface OriaCoreSemanticArchiveSearchResult {
  matchedSessionIds: string[];
  failed: OriaCoreSemanticArchiveSearchFailure[];
}

export type OriaCoreSemanticArchiveState = 'committed' | 'semantic_only' | 'stale';

export interface OriaCoreSemanticArchiveSummary {
  state: OriaCoreSemanticArchiveState;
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

export interface OriaCoreSemanticArchiveRecord extends OriaCoreSemanticArchiveSummary {
  logicalSessionId: string;
  sourceSessionIds: string[];
  content: Record<string, unknown>;
  generatorProvider: string | null;
  generatorModel: string | null;
}

export interface OriaCoreSemanticArchivePreview {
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

export interface OriaCoreSemanticArchiveProgress {
  operationId: string;
  status: 'started' | 'generating' | 'validating' | 'completed' | 'failed';
  errorKind?: string;
}

export interface OriaCoreSemanticArchiveCreateResult {
  operationId: string;
  state: 'preview';
  preview: OriaCoreSemanticArchivePreview;
  warnings: Array<{ kind: string; message: string }>;
}

export interface OriaCoreSemanticArchiveGetResult {
  state: 'preview' | OriaCoreSemanticArchiveState;
  preview?: OriaCoreSemanticArchivePreview;
  archive?: OriaCoreSemanticArchiveRecord;
}

export interface OriaCoreSemanticArchiveContinueResult {
  sessionId: string;
  storedSessionId: string;
  archiveId: string;
  continuedFromLogicalSessionId: string;
  title: string;
  workspaceKind: 'project' | 'projectless';
  projectId: string | null;
  cwd: string | null;
  lossy: true;
  restored: false;
}

export type OriaCoreArchiveFilter = 'exclude' | 'only' | 'include';

export interface OriaCoreSessionListOptions {
  archived?: OriaCoreArchiveFilter;
  /** Omit for the aggregate catalog, null for just the default profile. */
  profile?: string | null;
}

export interface OriaCoreProfileSessionIdentity {
  profile: string | null;
  storedSessionId: string;
}

export interface OriaCoreProfileContext {
  name: string;
  profile: string | null;
  isDefault: boolean;
}

export interface OriaCoreProfileContextState {
  activeProfile: string | null;
  profiles: OriaCoreProfileContext[];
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

export interface OriaCoreProfileCatalogState {
  activeProfile: string | null;
  profiles: OriaCoreProfileCatalogEntry[];
}

export interface OriaCoreProfileDescription {
  name: string;
  description: string;
  soul: string;
  model: { provider: string; default: string };
  reasoningEffort?:
    'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra' | null;
  skills: Array<{ name: string; enabled: boolean }>;
  toolsets: Array<{ name: string; enabled: boolean }>;
  toolsetsPinned: boolean;
  mcpServers: Array<{ name: string; enabled: boolean; transport: string }>;
}

export interface OriaCoreProfileConfigureInput {
  profile: string | null;
  description?: string;
  soul?: string;
  model?: string;
  provider?: string;
  reasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';
  disabledSkills?: string[];
  enabledToolsets?: string[];
  enabledMcpServers?: string[];
  confirmExpensiveModel?: boolean;
}

export interface OriaCoreProfileConfigureResult {
  ok: boolean;
  applied: Record<string, boolean>;
  confirmRequired?: boolean;
  confirmMessage?: string;
}

export interface OriaCoreProfilesChangedEvent {
  reason: 'fs-watch' | 'mutation';
  timestamp: number;
}

export interface OriaCoreMessagingField {
  key: string;
  label: string;
  description: string;
  required: boolean;
  advanced: boolean;
  isSet: boolean;
}

export interface OriaCoreMessagingPlatform {
  id: string;
  name: string;
  enabled: boolean;
  configured: boolean;
  state: string | null;
  gatewayRunning: boolean;
  errorMessage: string | null;
  restartGeneration: string | null;
  qrAvailable?: boolean;
  fields: OriaCoreMessagingField[];
  dependencies?: OriaCoreMessagingDependencies;
}

export interface OriaCoreMessagingDependencies {
  ready: boolean;
  missingPackages: string[];
  extraName: string | null;
}

export interface OriaCoreMessagingCatalog {
  profile: string | null;
  platforms: OriaCoreMessagingPlatform[];
  pendingPairingCount: number;
}

export interface OriaCoreMessagingUpdateInput {
  profile: string | null;
  platformId: string;
  enabled: boolean | null;
  fields: Record<string, string>;
  clearFields: string[];
  /** Explicit user action: install locked SDKs, enable, save and restart. */
  installDependencies?: boolean;
}

export interface OriaCoreMessagingMutationReceipt {
  ok: true;
  profile: string | null;
  platformId: string;
  generation: string;
}

export interface OriaCoreMessagingRestartInput {
  profile: string | null;
  platformId: string;
  generation: string;
}

export interface OriaCoreMessagingTestReceipt {
  ok: boolean;
  profile: string | null;
  platformId: string;
  state: string | null;
  message: string;
}

export interface OriaCorePairingRequest {
  profile: string | null;
  platform: string;
  requestId: string;
  userId: string;
  userName: string | null;
}

export interface OriaCoreMessagingPairingCatalog {
  profile: string | null;
  pending: OriaCorePairingRequest[];
  approved: OriaCorePairingRequest[];
}

export interface OriaCorePairingApprovalReceipt {
  ok: true;
  profile: string | null;
  platform: string;
  requestId: string;
  userId: string;
}

export interface OriaCorePairingRevokeReceipt {
  ok: true;
  profile: string | null;
  platform: string;
  userId: string;
}

export interface OriaCoreCreateProfileInput {
  name: string;
  cloneSource?: { kind: 'none' } | { kind: 'profile'; profile: string | null };
  description?: string;
  soul?: string;
  model?: string;
  provider?: string;
}

export interface OriaCoreRenameProfileInput {
  profile: string;
  newName: string;
}

export interface OriaCoreSetActiveProfileInput {
  profile: string | null;
}

export interface OriaCoreProfileHandoffContext {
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

export interface OriaCoreProfileHandoffPreview {
  previewToken: string;
  workflowId: string;
  source: OriaCoreProfileSessionIdentity;
  targetProfile: string | null;
  packageHash: string;
  sourceRevision: string;
  context: OriaCoreProfileHandoffContext;
  capabilities: { profileAvailable: boolean; sameWorkspace: boolean };
  expiresAt: string;
}

export type OriaCoreProfileHandoffStatus =
  'prepared' | 'committing' | 'committed' | 'cancelled' | 'recovery_required';

export interface OriaCoreProfileHandoffReceipt {
  handoffId: string;
  workflowId: string;
  handoffOrdinal: number;
  source: OriaCoreProfileSessionIdentity;
  targetProfile: string | null;
  target: OriaCoreProfileSessionIdentity | null;
  context: OriaCoreProfileHandoffContext;
  packageHash: string;
  sourceRevision: string;
  title: string;
  status: OriaCoreProfileHandoffStatus;
  error: string | null;
  preparedAt: string | null;
  committingAt: string | null;
  committedAt: string | null;
  cancelledAt: string | null;
  recoveryRequiredAt: string | null;
  archived: boolean;
  sourceTombstoneTitle: string | null;
}

export interface OriaCoreProfileHandoffWorkflow extends OriaCoreProfileHandoffReceipt {
  archived: boolean;
}

export interface OriaCoreProfileHandoffTombstone extends OriaCoreProfileSessionIdentity {
  title: string | null;
  recordedAt: string | null;
}

export interface OriaCoreProfileHandoffCatalog {
  workflows: OriaCoreProfileHandoffWorkflow[];
  handoffs: OriaCoreProfileHandoffReceipt[];
  tombstones: OriaCoreProfileHandoffTombstone[];
}

export interface OriaCoreProfileHandoffReconcileResult {
  repaired: OriaCoreProfileHandoffReceipt[];
  recoveryRequired: OriaCoreProfileHandoffReceipt[];
}

export type OriaCoreResolvedPreviewTarget =
  | { kind: 'url'; source: string; label: string; url: string }
  | {
      kind: 'file';
      source: string;
      label: string;
      path: string;
      previewKind: 'text' | 'binary';
      language: string;
      content: string;
      byteSize: number;
      truncated: boolean;
      /** Verified main-read bytes are valid UTF-8; false previews stay read-only. */
      utf8Valid?: boolean;
    };

export interface OriaCoreWorkspaceChanges {
  rootPath: string;
  backend: 'git' | 'filesystem';
  changedFiles: Array<{
    path: string;
    kind: 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked';
    additions?: number;
    deletions?: number;
  }>;
  summaryText: string;
}

export interface OriaCoreWorkspaceFileDiff {
  filePath: string;
  content: string;
  source: 'git' | 'computed' | 'preview' | 'unavailable';
}

export interface OriaCoreHistoryMessage {
  messageUid?: string;
  absorbedMessageUids?: string[];
  toolCallUids?: string[];
  turnId?: string;
  segment?: number;
  source?: string;
  kind?: string;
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

export type OriaCoreDesktopReadKind = 'terminal' | 'preview' | 'previewAct' | 'window';

export interface OriaCoreDesktopReadResponse {
  sessionId: string;
  kind: OriaCoreDesktopReadKind;
  requestId: string;
  text: string;
}

export interface OriaCoreMessageReaction {
  emoji: string;
  author: 'agent' | 'user';
  at: number;
}

export type OriaCoreApprovalChoice = 'once' | 'session' | 'always' | 'deny';
export type OriaCoreApprovalTerminalStatus =
  | 'approved_once'
  | 'approved_session'
  | 'approved_always'
  | 'denied'
  | 'timed_out'
  | 'interrupted'
  | 'cancelled';

export interface OriaCoreApprovalRecord {
  approvalId: string;
  command: string;
  description: string;
  choices: OriaCoreApprovalChoice[];
  createdAt: number;
  expiresAt: number;
  status: 'pending';
  toolId?: string;
  toolName?: string;
  cwd?: string;
}

export interface OriaCoreApprovalResponseInput {
  sessionId: string;
  approvalId: string;
  choice: OriaCoreApprovalChoice;
}

export interface OriaCoreApprovalResolution {
  resolved: number;
  approvalId: string;
  choice: OriaCoreApprovalChoice;
}

export interface OriaCoreSessionCreateOptions {
  title?: string;
  profile?: string;
  model?: string;
  provider?: string;
  reasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';
  fast?: boolean;
  /** Opt-in from Workbench surfaces; Bot companion sessions omit this. */
  workbenchStyle?: boolean;
  skillCreationMode?: 'auto' | 'curated';
  skills?: string[];
}

export type OriaCoreSessionCreateInput = OriaCoreSessionCreateOptions &
  ({ workspaceKind: 'project'; projectId: string; cwd: string } | { workspaceKind: 'projectless' });

export type OriaCoreManagedSessionCreateInput = OriaCoreSessionCreateOptions & {
  cwd: string;
  gitCommonDir: string;
  projectId: string;
};

interface OriaCoreSessionCreateResultBase {
  sessionId: string;
  storedSessionId: string;
  profile: string | null;
}

export type OriaCoreSessionCreateResult = OriaCoreSessionCreateResultBase &
  (
    | { workspaceKind: 'project'; projectId: string; cwd: string }
    | { workspaceKind: 'projectless'; projectId: null; cwd: null }
  );

export type OriaCoreSessionWorkspaceTarget =
  { workspaceKind: 'project'; project: OriaCoreProjectRef } | { workspaceKind: 'projectless' };

export interface OriaCoreSessionWorkspaceReassignmentInput {
  sessionId: string;
  target: OriaCoreSessionWorkspaceTarget;
}

interface OriaCoreSessionWorkspaceReassignmentResultBase {
  sessionId: string;
  storedSessionId: string;
  cwd: string;
  profile: string | null;
}

export type OriaCoreSessionWorkspaceReassignmentResult =
  OriaCoreSessionWorkspaceReassignmentResultBase &
    (
      | { workspaceKind: 'project'; projectId: string }
      | { workspaceKind: 'projectless'; projectId: null }
    );

export type OriaCoreModelScope = 'profile' | 'session' | 'once';

export interface OriaCoreComposerRewriteInput {
  sessionId?: string;
  profile?: string | null;
  mainModel?: OriaCoreModelIdentity;
  preferMainModel?: true;
  requestId: string;
  input: string;
  language: string;
  workspaceName?: string;
  gitBranch?: string;
  recentTurns?: Array<{ role: string; summary: string }>;
  botRole?: string;
  attachments?: string[];
}

export interface OriaCoreComposerRewriteResult {
  suggestion: string | null;
  error?: string;
}

export interface OriaCoreModelIdentity {
  provider: string;
  model: string;
}

export interface OriaCoreModelOption extends OriaCoreModelIdentity {
  name: string;
  featured: boolean;
  supportsFast: boolean;
  supportsReasoning: boolean;
  reasoningEfforts?: Array<
    'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra'
  >;
  contextWindow: number | null;
  inputPrice: number | null;
  outputPrice: number | null;
  warning: string | null;
}

export interface OriaCoreModelProvider {
  slug: string;
  name: string;
  source: 'builtin' | 'custom' | 'local';
  configured: boolean;
  authenticated: boolean;
  available: boolean;
  current: boolean;
  userDefined: boolean;
  authKind: 'none' | 'api_key' | 'oauth' | 'local';
  warning: string | null;
  customConfig?: {
    baseUrl: string;
    apiMode: 'chat_completions' | 'anthropic_messages' | 'codex_responses';
    defaultModel: string;
    models: string[];
    discovery: boolean;
  };
  models: OriaCoreModelOption[];
}

export interface OriaCoreModelCatalog {
  profileCredentials?: boolean;
  profile: string | null;
  current: OriaCoreModelIdentity | null;
  sessionReasoningEffort?:
    'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';
  sessionCurrent: OriaCoreModelIdentity | null;
  deferred: OriaCoreModelIdentity | null;
  providers: OriaCoreModelProvider[];
  refreshedAt: string;
}

export interface OriaCoreAuxiliaryModelTask {
  task: string;
  provider: string;
  model: string;
  baseUrl: string;
}

export interface OriaCoreAdvancedModelSettings {
  profile: string | null;
  auxiliary: {
    main: OriaCoreModelIdentity;
    tasks: OriaCoreAuxiliaryModelTask[];
  };
  moa: {
    defaultPreset: string;
    activePreset: string;
    presetCount: number;
    enabledPresetCount: number;
    defaultPresetComplete: boolean;
    enabled: boolean;
    aggregator: OriaCoreModelIdentity;
    referenceModelCount: number;
  };
}

export interface OriaCoreSetModelInput extends OriaCoreModelIdentity {
  profile: string | null;
  sessionId?: string;
  scope: OriaCoreModelScope;
  confirmExpensiveModel?: boolean;
}

export interface OriaCoreSetModelResult extends OriaCoreModelIdentity {
  scope: OriaCoreModelScope;
  deferred: boolean;
  confirmationRequired: boolean;
  confirmationMessage: string | null;
}

export type OriaCoreSessionModelCapabilityInput =
  | {
      profile: string | null;
      sessionId: string;
      capability: 'fast';
      value: boolean;
    }
  | {
      profile: string | null;
      sessionId: string;
      capability: 'reasoning';
      value: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';
    };

export type OriaCoreSessionModelCapabilityResult = OriaCoreSessionModelCapabilityInput;

export interface OriaCoreModelAuthAttempt {
  attemptId: string;
  kind: 'browser';
  authorizationUrl: string;
  userCode: string | null;
  expiresAt: string;
}

export interface OriaCoreModelAuthStatus {
  attemptId: string;
  status: 'pending' | 'connected' | 'failed' | 'cancelled' | 'expired';
}

export interface OriaCoreCustomProviderMutation {
  profile: string | null;
  provider?: string;
  name: string;
  baseUrl: string;
  apiMode: 'chat_completions' | 'anthropic_messages' | 'codex_responses';
  defaultModel: string;
  models: string[];
  discovery: boolean;
  preview?: { auto: boolean; apiKey?: string };
}

export interface OriaCoreConnectionTestResult {
  ok: boolean;
  reachable: boolean;
  models: string[];
  entries?: { id: string; featured?: boolean; capabilities?: unknown }[];
  apiMode?: OriaCoreCustomProviderMutation['apiMode'];
  quarantined?: string[];
}

export interface OriaCoreProviderTarget {
  profile: string | null;
  provider: string;
}

export type OriaCoreProviderConnectionTestInput = OriaCoreProviderTarget;

export interface OriaCoreProviderConnectionTestResult {
  provider: string;
  ok: boolean;
  reachable: boolean;
  authenticated: boolean;
  message: string | null;
  checkedAt: string;
}

export interface OriaCoreProviderDeleteImpact {
  provider: string;
  profileDefault: boolean;
  sessionCount: number;
  automationCount: number;
  fallbackCount: number;
  auxiliaryCount: number;
  requiresConfirmation: boolean;
  revision: string;
}

export interface OriaCoreProviderDeleteRequest extends OriaCoreProviderTarget {
  revision: string;
  confirm: boolean;
}

export interface OriaCoreProfileCopyTarget {
  sourceProfile: string | null;
  targetProfile: string | null;
  providers: string[];
}

export type OriaCoreProfileCopyCredentialEffect =
  'unchanged' | 'copied_by_oria_core' | 'requires_auth';

export interface OriaCoreProfileCopyProviderResult {
  provider: string;
  ok: boolean;
  credentialEffect: OriaCoreProfileCopyCredentialEffect;
  error?: string;
}

export interface OriaCoreProfileCopyPreflight {
  providers: OriaCoreProfileCopyProviderResult[];
  continuousSync: boolean;
}

export type OriaCoreProfileCopyRequest = OriaCoreProfileCopyTarget;
export type OriaCoreProfileCopyResult = OriaCoreProfileCopyPreflight;

export interface OriaCoreSessionModelRepairRequest extends OriaCoreProviderTarget {
  sessionId: string;
}

export interface OriaCoreSessionModelRepairResult extends OriaCoreModelIdentity {
  status: 'repaired';
  profile: string | null;
  sessionId: string;
}

export type OriaCoreGoalStatus = 'active' | 'paused' | 'done' | 'cleared';

export interface OriaCoreGoalSnapshot {
  sessionId: string;
  objective: string;
  status: OriaCoreGoalStatus;
  turnsUsed: number;
  maxTurns: number;
  pausedReason: string | null;
}

export interface OriaCoreGoalCommandReceipt {
  goal: OriaCoreGoalSnapshot | null;
  notice: string;
}

export interface OriaCoreGoalSetReceipt extends OriaCoreGoalCommandReceipt {
  goal: OriaCoreGoalSnapshot;
  kickoffPrompt: string;
}

export type OriaCoreExecutionPolicy = 'strict' | 'balanced' | 'trusted' | 'full-auto';

export type OriaCorePermissionModeId = 'default' | 'accept_edits' | 'dont_ask';

export interface OriaCorePermissionModeOption {
  id: OriaCorePermissionModeId;
  name: string;
  description: string;
}

export interface OriaCorePermissionModeState {
  executionPolicy?: OriaCoreExecutionPolicy;
  currentModeId: OriaCorePermissionModeId;
  availableModes: OriaCorePermissionModeOption[];
}

export type OriaCoreTurnQueueState = 'active' | 'paused-by-stop' | 'paused-by-error';
export type OriaCoreTurnQueueItemStatus = 'queued' | 'dispatching' | 'consumed';

export interface OriaCoreTurnQueueItem {
  queueItemId: string;
  position: number;
  text: string;
  status: OriaCoreTurnQueueItemStatus;
  dispatchToken: string | null;
  turnId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface OriaCoreTurnQueueSnapshot {
  profile: string | null;
  storedSessionId: string;
  state: OriaCoreTurnQueueState;
  revision: number;
  pauseReason: string | null;
  items: OriaCoreTurnQueueItem[];
}

export class OriaCoreTurnQueueConflictError extends Error {
  readonly kind = 'turn_queue_revision_conflict' as const;

  constructor(
    message: string,
    readonly queue: OriaCoreTurnQueueSnapshot
  ) {
    super(message);
    this.name = 'OriaCoreTurnQueueConflictError';
  }
}

export type OriaCoreTurnQueueResult<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      error: {
        kind: 'turn_queue_revision_conflict';
        message: string;
        queue: OriaCoreTurnQueueSnapshot;
      };
    };

export type OriaCoreTurnControlReceipt =
  | {
      accepted: true;
      status: 'queued' | 'steered' | 'interrupted';
      queue?: OriaCoreTurnQueueSnapshot;
    }
  | {
      accepted: false;
      status: 'rejected';
      reason: string;
      queue?: OriaCoreTurnQueueSnapshot;
    };

export interface OriaCoreTurnQueueRevisionInput {
  sessionId: string;
  expectedRevision: number;
}

export interface OriaCoreTurnQueueItemInput extends OriaCoreTurnQueueRevisionInput {
  queueItemId: string;
}

export type OriaCorePromptResponse =
  | { kind: 'clarify'; sessionId: string; requestId: string; answer: string }
  | { kind: 'sudo'; sessionId: string; requestId: string; password: string | null }
  | { kind: 'secret'; sessionId: string; requestId: string; value: string | null }
  | { kind: 'secret'; sessionId: string; requestId: string; vaultEnvVar: string };

export interface OriaCoreHostEvent {
  /** Preserve the gateway attempt fence for task executors and subscribers. */
  execution_generation?: number;
  ownerId: number;
  receivedAt: number;
  type: string;
  payload: unknown;
  session_id?: string;
  transportFailure?: { code: string; message: string; exitCode?: number | null };
}

/**
 * The service as observed through `gateOriaCoreInitialization` (R9N-D01): every
 * gated call returns a Promise — including the two historically synchronous cwd
 * accessors. Callers must `await` these before handing the value to fs/path
 * APIs, and this type makes a raw sync use a compile error.
 */
export type GatedOriaCoreRuntimeService = Omit<
  OriaCoreRuntimeService,
  'getOwnedSessionCwd' | 'getOwnedProjectSessionCwd'
> & {
  getOwnedSessionCwd(ownerId: number, sessionId: string): Promise<string>;
  getOwnedProjectSessionCwd(ownerId: number, sessionId: string): Promise<string>;
};

export interface OriaCoreRuntimeService extends OriaCoreGroupApi {
  initialize(): Promise<OriaCoreRuntimeStatus>;
  getStatus(): OriaCoreRuntimeStatus;
  /** Bounded crash-forensics tail for the repair gate (newest last). */
  getCrashForensics(input: { limit?: number }): Promise<OriaCoreCrashReport[]>;
  /** Bounded crash-forensics tail for the repair gate (newest last). */
  getCrashForensics(input: { limit?: number }): Promise<OriaCoreCrashReport[]>;
  rewriteComposerPrompt(
    input: OriaCoreComposerRewriteInput
  ): Promise<OriaCoreComposerRewriteResult>;
  cancelComposerRewrite(
    input: Pick<OriaCoreComposerRewriteInput, 'sessionId' | 'profile' | 'requestId'>
  ): Promise<void>;
  listModelOptions(input: {
    profile: string | null;
    sessionId?: string;
    includeUnconfigured?: boolean;
    refresh?: boolean;
    explicitOnly?: boolean;
  }): Promise<OriaCoreModelCatalog>;
  listAdvancedModelSettings(input: {
    profile: string | null;
  }): Promise<OriaCoreAdvancedModelSettings>;
  getFallbackModels(input: OriaCoreGetFallbackModelsInput): Promise<OriaCoreFallbackModel[]>;
  setFallbackModels(input: OriaCoreSetFallbackModelsInput): Promise<void>;
  setAuxiliaryModel(input: OriaCoreSetAuxiliaryModelInput): Promise<void>;
  setModel(input: OriaCoreSetModelInput): Promise<OriaCoreSetModelResult>;
  setSessionModelCapability(
    input: OriaCoreSessionModelCapabilityInput
  ): Promise<OriaCoreSessionModelCapabilityResult>;
  saveModelProviderKey(input: {
    profile: string | null;
    provider: string;
    apiKey: string;
  }): Promise<void>;
  disconnectModelProvider(input: OriaCoreProviderTarget): Promise<void>;
  startModelProviderAuth(input: OriaCoreProviderTarget): Promise<OriaCoreModelAuthAttempt>;
  getModelProviderAuthStatus(
    input: OriaCoreProviderTarget & { attemptId: string }
  ): Promise<OriaCoreModelAuthStatus>;
  completeModelProviderAuth(
    input: OriaCoreProviderTarget & { attemptId: string; authorizationCode: string }
  ): Promise<OriaCoreModelAuthStatus>;
  cancelModelProviderAuth(input: OriaCoreProviderTarget & { attemptId: string }): Promise<void>;
  testModelProvider(
    input: OriaCoreProviderConnectionTestInput
  ): Promise<OriaCoreProviderConnectionTestResult>;
  testCustomModelProvider(
    input: OriaCoreCustomProviderMutation
  ): Promise<OriaCoreConnectionTestResult>;
  upsertCustomModelProvider(input: OriaCoreCustomProviderMutation): Promise<OriaCoreModelProvider>;
  preflightDeleteCustomModelProvider(
    input: OriaCoreProviderTarget
  ): Promise<OriaCoreProviderDeleteImpact>;
  deleteCustomModelProvider(input: OriaCoreProviderDeleteRequest): Promise<void>;
  preflightCopyProfileModels(
    input: OriaCoreProfileCopyTarget
  ): Promise<OriaCoreProfileCopyPreflight>;
  copyProfileModels(input: OriaCoreProfileCopyRequest): Promise<OriaCoreProfileCopyResult>;
  repairSessionModelIdentity(
    input: OriaCoreSessionModelRepairRequest
  ): Promise<OriaCoreSessionModelRepairResult>;
  listSessions(
    ownerId: number,
    options?: OriaCoreSessionListOptions
  ): Promise<OriaCoreSessionSummary[]>;
  listProjects(ownerId: number, profile?: string | null): Promise<OriaCoreProjectSummary[]>;
  listProfiles(ownerId: number): Promise<string[]>;
  getProfileContext(ownerId: number): Promise<OriaCoreProfileContextState>;
  setActiveProfile(
    ownerId: number,
    input: OriaCoreSetActiveProfileInput
  ): Promise<OriaCoreProfileContextState>;
  getProfileCatalog(ownerId: number): Promise<OriaCoreProfileCatalogState>;
  describeProfile(
    ownerId: number,
    input: { profile: string | null }
  ): Promise<OriaCoreProfileDescription>;
  configureProfile(
    ownerId: number,
    input: OriaCoreProfileConfigureInput
  ): Promise<OriaCoreProfileConfigureResult>;
  messagingOnboarding(
    ownerId: number,
    input: import('./messaging-onboarding-contract').MessagingOnboardingInput
  ): Promise<import('./messaging-onboarding-contract').MessagingOnboardingResult>;
  listMessagingPlatforms(
    ownerId: number,
    input: { profile: string | null }
  ): Promise<OriaCoreMessagingCatalog>;
  updateMessagingPlatform(
    ownerId: number,
    input: OriaCoreMessagingUpdateInput
  ): Promise<OriaCoreMessagingMutationReceipt>;
  restartMessagingPlatform(
    ownerId: number,
    input: OriaCoreMessagingRestartInput
  ): Promise<OriaCoreMessagingMutationReceipt>;
  testMessagingPlatform(
    ownerId: number,
    input: { profile: string | null; platformId: string }
  ): Promise<OriaCoreMessagingTestReceipt>;
  listMessagingPairings(
    ownerId: number,
    input: { profile: string | null }
  ): Promise<OriaCoreMessagingPairingCatalog>;
  approveMessagingPairing(
    ownerId: number,
    input: OriaCorePairingRequest
  ): Promise<OriaCorePairingApprovalReceipt>;
  revokeMessagingPairing(
    ownerId: number,
    input: OriaCorePairingRequest
  ): Promise<OriaCorePairingRevokeReceipt>;
  createProfile(
    ownerId: number,
    input: OriaCoreCreateProfileInput
  ): Promise<OriaCoreProfileCatalogEntry>;
  renameProfile(
    ownerId: number,
    input: OriaCoreRenameProfileInput
  ): Promise<OriaCoreProfileCatalogEntry>;
  deleteProfile(ownerId: number, input: { profile: string }): Promise<{ deletedProfile: string }>;
  getProfileSoul(
    ownerId: number,
    input: { profile: string | null }
  ): Promise<{ content: string; exists: boolean }>;
  setProfileSoul(
    ownerId: number,
    input: { profile: string | null; content: string }
  ): Promise<{ ok: true }>;
  importProfile(ownerId: number, archivePath: string): Promise<OriaCoreProfileCatalogEntry>;
  exportProfile(
    ownerId: number,
    input: { profile: string | null; outputPath: string }
  ): Promise<{ filePath: string }>;
  upsertProjectPath(
    ownerId: number,
    input: { path: string; profile: string | null; name?: string }
  ): Promise<OriaCoreProjectRef>;
  renameProject(ownerId: number, input: OriaCoreProjectRenameInput): Promise<OriaCoreProjectRef>;
  removeProject(ownerId: number, ref: OriaCoreProjectRef): Promise<void>;
  resolveProject(ownerId: number, ref: OriaCoreProjectRef): Promise<OriaCoreResolvedProject>;
  reassignSessionWorkspace(
    ownerId: number,
    input: OriaCoreSessionWorkspaceReassignmentInput
  ): Promise<OriaCoreSessionWorkspaceReassignmentResult>;
  createSession(
    ownerId: number,
    input: OriaCoreSessionCreateInput
  ): Promise<OriaCoreSessionCreateResult>;
  branchSession(
    ownerId: number,
    sessionId: string,
    anchorRowId?: number
  ): Promise<OriaCoreSessionCreateResult>;
  createManagedSession(
    ownerId: number,
    input: OriaCoreManagedSessionCreateInput
  ): Promise<{ publicSessionId: string; storedSessionId: string }>;
  deleteDurableSession(ownerId: number, owner: OriaCoreManagedWorktreeOwner): Promise<void>;
  resolveManagedSessionOwner(
    ownerId: number,
    publicSessionId: string
  ): Promise<OriaCoreManagedWorktreeOwner>;
  durableSessionExists(owner: OriaCoreManagedWorktreeOwner): Promise<boolean>;
  hasActiveSessionTree(owner: OriaCoreManagedWorktreeOwner): Promise<boolean>;
  activateSession(
    ownerId: number,
    sessionId: string,
    options?: { expectedProfile?: string | null; expectedCwd?: string | null }
  ): Promise<void | { running: boolean }>;
  getOwnedSessionCwd(ownerId: number, sessionId: string): string;
  getOwnedProjectSessionCwd(ownerId: number, sessionId: string): string;
  resolvePreviewTarget(
    ownerId: number,
    input: { sessionId: string; target: string; preferBrowser?: boolean }
  ): Promise<OriaCoreResolvedPreviewTarget>;
  getHistory(ownerId: number, sessionId: string): Promise<OriaCoreHistoryMessage[]>;
  getHistoryWindow(
    ownerId: number,
    input: { sessionId: string; beforeRowId?: number }
  ): Promise<{
    messages: OriaCoreHistoryMessage[];
    previousCursor: number | null;
  }>;
  prefetchHistoryWindow(
    ownerId: number,
    input: { sessionId: string }
  ): ReturnType<OriaCoreRuntimeService['getHistoryWindow']>;
  getHistoryTimeline(
    ownerId: number,
    input: { sessionId: string; afterRowId: number }
  ): Promise<{
    entries: Array<{ rowId: number; preview: string; timestamp: string }>;
    nextCursor: number | null;
  }>;
  getAnchoredHistory(
    ownerId: number,
    input: { sessionId: string; rowId: number }
  ): Promise<{
    messages: OriaCoreHistoryMessage[];
    hasOlder: boolean;
    hasNewer: boolean;
  }>;
  resolveUnknownPrompt(
    ownerId: number,
    input: OriaCoreResolveUnknownInput
  ): Promise<{ outcome: string }>;
  getPromptReceipt(
    ownerId: number,
    input: { sessionId: string; submissionId?: string }
  ): Promise<OriaCorePromptReceipt | null>;
  submitPrompt(
    ownerId: number,
    input: {
      sessionId: string;
      text: string;
      submissionId?: string;
      attachmentIds?: string[];
      workbenchContext?: true;
      engineeringStrictMode?: true;
    }
  ): Promise<{ accepted: true }>;
  reviewJsonDraft(
    ownerId: number,
    input: import('../../shared/rpe-json-review').JsonReviewRequest
  ): Promise<import('../../shared/rpe-json-review').JsonReviewReply>;
  getScopedJsonRecovery(
    ownerId: number,
    sessionId: string
  ): Promise<import('../../shared/rpe-workflow').RpeScopedJsonRecoveryOffer | null>;
  continueScopedJsonRecovery(
    ownerId: number,
    input: import('../../shared/rpe-workflow').RpeScopedJsonRecoveryRef
  ): Promise<import('../../shared/rpe-workflow').RpeScopedJsonRecoveryResult>;
  discardScopedJsonRecovery(
    ownerId: number,
    input: import('../../shared/rpe-workflow').RpeScopedJsonRecoveryDiscard
  ): Promise<boolean>;
  getGoalStatus(ownerId: number, input: { sessionId: string }): Promise<OriaCoreGoalCommandReceipt>;
  setGoal(
    ownerId: number,
    input: { sessionId: string; objective: string }
  ): Promise<OriaCoreGoalSetReceipt>;
  draftGoal(
    ownerId: number,
    input: { sessionId: string; objective: string }
  ): Promise<OriaCoreGoalSetReceipt>;
  pauseGoal(ownerId: number, input: { sessionId: string }): Promise<OriaCoreGoalCommandReceipt>;
  resumeGoal(ownerId: number, input: { sessionId: string }): Promise<OriaCoreGoalCommandReceipt>;
  clearGoal(ownerId: number, input: { sessionId: string }): Promise<OriaCoreGoalCommandReceipt>;
  getPermissionMode(
    ownerId: number,
    input: { sessionId: string }
  ): Promise<OriaCorePermissionModeState>;
  setPermissionMode(
    ownerId: number,
    input: {
      sessionId: string;
      modeId: OriaCorePermissionModeId;
      executionPolicy?: OriaCoreExecutionPolicy;
      botLease?: { mode: 'ttl'; expiresAt: number } | { mode: 'until-task-end'; grantedAt: number };
      botSubmissionId?: string;
    }
  ): Promise<OriaCorePermissionModeState>;
  listTurnQueue(ownerId: number, sessionId: string): Promise<OriaCoreTurnQueueSnapshot>;
  enqueueTurn(
    ownerId: number,
    input: OriaCoreTurnQueueRevisionInput & {
      text: string;
      idempotencyKey: string;
      dispatchWhenIdle?: boolean;
      engineeringStrictMode?: true;
    }
  ): Promise<OriaCoreTurnQueueSnapshot>;
  editQueuedTurn(
    ownerId: number,
    input: OriaCoreTurnQueueItemInput & { text: string }
  ): Promise<OriaCoreTurnQueueSnapshot>;
  moveQueuedTurn(
    ownerId: number,
    input: OriaCoreTurnQueueItemInput & { direction: 'up' | 'down' }
  ): Promise<OriaCoreTurnQueueSnapshot>;
  removeQueuedTurn(
    ownerId: number,
    input: OriaCoreTurnQueueItemInput
  ): Promise<OriaCoreTurnQueueSnapshot>;
  sendQueuedTurnNow(
    ownerId: number,
    input: OriaCoreTurnQueueItemInput
  ): Promise<OriaCoreTurnQueueSnapshot>;
  pauseTurnQueue(
    ownerId: number,
    input: OriaCoreTurnQueueRevisionInput
  ): Promise<OriaCoreTurnQueueSnapshot>;
  resumeTurnQueue(
    ownerId: number,
    input: OriaCoreTurnQueueRevisionInput
  ): Promise<OriaCoreTurnQueueSnapshot>;
  interrupt(ownerId: number, sessionId: string): Promise<OriaCoreTurnControlReceipt>;
  steer(
    ownerId: number,
    input: { sessionId: string; text: string }
  ): Promise<OriaCoreTurnControlReceipt>;
  respond(ownerId: number, input: OriaCorePromptResponse): Promise<void>;
  listApprovals(ownerId: number, sessionId: string): Promise<OriaCoreApprovalRecord[]>;
  respondApproval(
    ownerId: number,
    input: OriaCoreApprovalResponseInput
  ): Promise<OriaCoreApprovalResolution>;
  resolveBrowserAssistance: BrowserAssistanceResolver;
  respondDesktopRead(ownerId: number, input: OriaCoreDesktopReadResponse): Promise<void>;
  closeSession(ownerId: number, sessionId: string): Promise<void>;
  setSessionArchived(ownerId: number, sessionId: string, archived: boolean): Promise<void>;
  updateSessionMetadata(
    ownerId: number,
    sessionId: string,
    patch: OriaCoreSessionMetadataPatch
  ): Promise<void>;
  exportSessionPayload(ownerId: number, sessionId: string): Promise<OriaCoreSessionExportPayload>;
  searchSemanticArchives(
    ownerId: number,
    input: { query: string; sessionIds: string[] }
  ): Promise<OriaCoreSemanticArchiveSearchResult>;
  exportArchivedConversationPayload(
    ownerId: number,
    sessionId: string
  ): Promise<OriaCoreArchivedConversationPayload>;
  deleteSession(ownerId: number, sessionId: string): Promise<string>;
  createSemanticArchive(
    ownerId: number,
    sessionId: string
  ): Promise<OriaCoreSemanticArchiveCreateResult>;
  getSemanticArchive(
    ownerId: number,
    input: { sessionId?: string; previewToken?: string }
  ): Promise<OriaCoreSemanticArchiveGetResult>;
  commitSemanticArchive(
    ownerId: number,
    previewToken: string
  ): Promise<OriaCoreSemanticArchiveGetResult>;
  cancelSemanticArchive(
    ownerId: number,
    input: { sessionId?: string; previewToken?: string }
  ): Promise<void>;
  retainSemanticArchiveSource(
    ownerId: number,
    sessionId: string,
    retain: boolean
  ): Promise<OriaCoreSemanticArchiveRecord>;
  purgeSemanticArchiveSource(ownerId: number, sessionId: string): Promise<Record<string, unknown>>;
  purgeDueSemanticArchives(ownerId: number, batchSize?: number): Promise<Record<string, unknown>>;
  exportSemanticArchiveSource(ownerId: number, sessionId: string): Promise<Record<string, unknown>>;
  continueFromSemanticArchive(
    ownerId: number,
    sessionId: string
  ): Promise<OriaCoreSemanticArchiveContinueResult>;
  prepareProfileHandoff(
    ownerId: number,
    input: {
      sourceSessionId: string;
      targetProfile: string | null;
      goal?: string;
      attachmentIds: string[];
    }
  ): Promise<OriaCoreProfileHandoffPreview>;
  cancelProfileHandoff(ownerId: number, previewToken: string): Promise<void>;
  commitProfileHandoff(
    ownerId: number,
    previewToken: string
  ): Promise<{
    sessionId: string;
    storedSessionId: string;
    profile: string | null;
    workflowId: string;
    handoffId: string;
  }>;
  listProfileHandoffWorkflows(ownerId: number): Promise<OriaCoreProfileHandoffCatalog>;
  reconcileProfileHandoffs(ownerId: number): Promise<OriaCoreProfileHandoffReconcileResult>;
  renameProfileHandoffWorkflow(ownerId: number, workflowId: string, title: string): Promise<void>;
  setProfileHandoffWorkflowArchived(
    ownerId: number,
    workflowId: string,
    archived: boolean
  ): Promise<void>;
  recordProfileHandoffTombstone(
    ownerId: number,
    sessionId: string
  ): Promise<OriaCoreProfileHandoffTombstone>;
  revalidateConnection(ownerId: number): Promise<OriaCoreConnectionRevalidateResult>;
  listHubSkills(
    ownerId: number,
    input: OriaCoreCapabilityHubProfileInput
  ): Promise<OriaCoreSkillSummary[]>;
  getHubSkillDetail(
    ownerId: number,
    input: OriaCoreCapabilityHubDetailInput
  ): Promise<OriaCoreSkillDetail>;
  listHubCronJobs(
    ownerId: number,
    input: OriaCoreCapabilityHubProfileInput
  ): Promise<OriaCoreCronJob[]>;
  getHubCronJob(ownerId: number, input: OriaCoreCapabilityHubDetailInput): Promise<OriaCoreCronJob>;
  getHubMcpCatalog(
    ownerId: number,
    input: OriaCoreCapabilityHubProfileInput
  ): Promise<OriaCoreMcpCatalogState>;
  getHubMemoryStatus(
    ownerId: number,
    input: OriaCoreCapabilityHubProfileInput
  ): Promise<OriaCoreMemoryStatus>;
  getHubMemoryProviderConfig(
    ownerId: number,
    input: OriaCoreCapabilityHubDetailInput
  ): Promise<OriaCoreMemoryProviderConfig>;
  listWebhooks(
    ownerId: number,
    input: OriaCoreCapabilityHubProfileInput
  ): Promise<OriaCoreWebhooksCatalog>;
  getWebhookDetail(
    ownerId: number,
    input: OriaCoreCapabilityHubDetailInput
  ): Promise<OriaCoreWebhookRoute>;
  getKanbanBoard(ownerId: number, input: OriaCoreKanbanBoardInput): Promise<OriaCoreKanbanBoard>;
  listKanbanBoards(ownerId: number): Promise<OriaCoreKanbanBoardsResponse>;
  getKanbanStats(ownerId: number, input: OriaCoreKanbanBoardInput): Promise<OriaCoreKanbanStats>;
  getAchievements(ownerId: number): Promise<OriaCoreAchievementsState>;
  getAchievementScanStatus(ownerId: number): Promise<OriaCoreAchievementScanStatus>;
  getAchievementRecentUnlocks(ownerId: number): Promise<OriaCoreAchievement[]>;
  rescanAchievements(ownerId: number): Promise<OriaCoreAchievementsState>;
  listEnvVars(
    ownerId: number,
    input: OriaCoreCapabilityHubProfileInput
  ): Promise<Record<string, OriaCoreEnvVarInfo>>;
  setEnvVar(ownerId: number, input: OriaCoreEnvVarSetInput): Promise<{ ok: boolean }>;
  deleteEnvVar(ownerId: number, input: OriaCoreEnvVarKeyInput): Promise<{ ok: boolean }>;
  revealEnvVar(
    ownerId: number,
    input: OriaCoreEnvVarKeyInput
  ): Promise<{ key: string; value: string }>;
  startHubOp(ownerId: number, input: OriaCoreHubOpStartInput): Promise<OriaCoreOpsStatus>;
  getHubOpStatus(ownerId: number, input: OriaCoreHubOpStatusInput): Promise<OriaCoreOpsStatus>;
  getHubUsageAnalytics(
    ownerId: number,
    input: OriaCoreHubUsageAnalyticsInput
  ): Promise<OriaCoreUsageAnalytics>;
  listSlashCommands(
    ownerId: number,
    input: OriaCoreCapabilityHubProfileInput
  ): Promise<OriaCoreSlashCommandCatalog>;
  listWorkspaceFiles(
    ownerId: number,
    input: { sessionId: string; prefix: string }
  ): Promise<OriaCoreWorkspaceFileEntry[]>;
  toggleHubSkill(
    ownerId: number,
    input: OriaCoreHubSkillToggleInput
  ): Promise<{ ok: boolean; name: string; enabled: boolean }>;
  deleteLocalSkill(
    ownerId: number,
    input: OriaCoreCapabilityHubDetailInput
  ): Promise<{ ok: boolean; message: string }>;
  localizeSkillDescriptions(
    ownerId: number,
    input: OriaCoreSkillDescriptionLocalizationInput
  ): Promise<Record<string, string>>;
  listHubSkillSources(
    ownerId: number,
    input: OriaCoreCapabilityHubProfileInput
  ): Promise<OriaCoreSkillHubSources>;
  searchSkillsHub(
    ownerId: number,
    input: OriaCoreSkillHubSearchInput
  ): Promise<OriaCoreSkillHubSearch>;
  previewSkillHub(
    ownerId: number,
    input: OriaCoreSkillHubIdentifierInput
  ): Promise<OriaCoreSkillHubPreview>;
  scanSkillHub(
    ownerId: number,
    input: OriaCoreSkillHubIdentifierInput
  ): Promise<OriaCoreSkillHubScanResult>;
  installSkillFromHub(
    ownerId: number,
    input: OriaCoreSkillHubIdentifierInput
  ): Promise<OriaCoreHubAction>;
  uninstallSkillFromHub(
    ownerId: number,
    input: OriaCoreCapabilityHubDetailInput
  ): Promise<OriaCoreHubAction>;
  updateSkillsFromHub(
    ownerId: number,
    input: OriaCoreCapabilityHubProfileInput
  ): Promise<OriaCoreHubAction>;
  getCronDeliveryTargets(
    ownerId: number,
    input: OriaCoreCapabilityHubProfileInput
  ): Promise<OriaCoreCronDeliveryTarget[]>;
  createHubCronJob(ownerId: number, input: OriaCoreHubCronCreateInput): Promise<OriaCoreCronJob>;
  updateHubCronJob(ownerId: number, input: OriaCoreHubCronUpdateInput): Promise<OriaCoreCronJob>;
  pauseHubCronJob(ownerId: number, input: OriaCoreHubCronIdInput): Promise<OriaCoreCronJob>;
  resumeHubCronJob(ownerId: number, input: OriaCoreHubCronIdInput): Promise<OriaCoreCronJob>;
  triggerHubCronJob(ownerId: number, input: OriaCoreHubCronIdInput): Promise<OriaCoreCronJob>;
  /** Runs a paused routine once without resuming its schedule. */
  runOncePausedHubCronJob(ownerId: number, input: OriaCoreHubCronIdInput): Promise<OriaCoreCronJob>;
  redeliverHubCronJob(
    ownerId: number,
    input: OriaCoreHubCronRedeliverInput
  ): Promise<OriaCoreCronJob>;
  deleteHubCronJob(ownerId: number, input: OriaCoreHubCronIdInput): Promise<{ ok: boolean }>;
  getAutomationBlueprints(
    ownerId: number,
    input: OriaCoreCapabilityHubProfileInput
  ): Promise<OriaCoreAutomationBlueprints>;
  instantiateAutomationBlueprint(
    ownerId: number,
    input: OriaCoreHubAutomationInstantiateInput
  ): Promise<OriaCoreCronJob>;
  addHubMcpServer(ownerId: number, input: OriaCoreHubMcpCreateInput): Promise<void>;
  removeHubMcpServer(
    ownerId: number,
    input: OriaCoreCapabilityHubDetailInput
  ): Promise<{ ok: boolean }>;
  testMcpServer(
    ownerId: number,
    input: OriaCoreCapabilityHubDetailInput
  ): Promise<OriaCoreMcpTestResult>;
  setMcpServerEnabled(
    ownerId: number,
    input: OriaCoreHubSkillToggleInput
  ): Promise<{ ok: boolean; name: string; enabled: boolean }>;
  installHubMcpEntry(
    ownerId: number,
    input: OriaCoreHubMcpInstallInput
  ): Promise<OriaCoreMcpCatalogInstallResult>;
  authMcpServer(
    ownerId: number,
    input: OriaCoreCapabilityHubDetailInput
  ): Promise<OriaCoreMcpOAuthFlow>;
  getMcpOAuthFlow(
    ownerId: number,
    input: OriaCoreHubMcpOAuthFlowInput
  ): Promise<OriaCoreMcpOAuthFlow>;
  resetHubMemory(
    ownerId: number,
    input: OriaCoreHubMemoryResetInput
  ): Promise<{ ok: boolean; deleted: string[] }>;
  startMemoryProviderOAuth(
    ownerId: number,
    input: OriaCoreMemoryProviderOAuthInput
  ): Promise<OriaCoreMemoryProviderOAuthStatus>;
  getMemoryProviderOAuthStatus(
    ownerId: number,
    input: OriaCoreMemoryProviderOAuthInput
  ): Promise<OriaCoreMemoryProviderOAuthStatus>;
  enableHubWebhooks(
    ownerId: number,
    input: OriaCoreCapabilityHubProfileInput
  ): Promise<OriaCoreWebhookEnableResponse>;
  createHubWebhook(
    ownerId: number,
    input: OriaCoreWebhookCreateInput
  ): Promise<OriaCoreWebhookCreateResponse>;
  deleteHubWebhook(
    ownerId: number,
    input: OriaCoreCapabilityHubDetailInput
  ): Promise<{ ok: boolean }>;
  setHubWebhookEnabled(
    ownerId: number,
    input: OriaCoreWebhookEnabledInput
  ): Promise<{ ok: boolean; name: string; enabled: boolean }>;
  getCuratorStatus(
    ownerId: number,
    input: OriaCoreCapabilityHubProfileInput
  ): Promise<OriaCoreCuratorStatus>;
  setCuratorPaused(
    ownerId: number,
    input: OriaCoreCuratorPausedInput
  ): Promise<{ ok: boolean; paused: boolean }>;
  runCurator(ownerId: number, input: OriaCoreCapabilityHubProfileInput): Promise<OriaCoreHubAction>;
  getHubActionStatus(
    ownerId: number,
    input: OriaCoreHubActionStatusInput
  ): Promise<OriaCoreHubActionStatus>;
  restartOriaCoreGateway(ownerId: number): Promise<OriaCoreHubAction>;
  getTerminalBackends(
    ownerId: number,
    input: OriaCoreCapabilityHubProfileInput
  ): Promise<OriaCoreTerminalBackendState>;
  selectTerminalBackend(
    ownerId: number,
    input: OriaCoreTerminalBackendSelectInput
  ): Promise<OriaCoreTerminalBackendSelectResult>;
  listToolsets(
    ownerId: number,
    input: OriaCoreCapabilityHubProfileInput
  ): Promise<OriaCoreToolset[]>;
  setToolsetEnabled(
    ownerId: number,
    input: OriaCoreToolsetToggleInput
  ): Promise<OriaCoreToolsetToggleResult>;
  getToolsetConfig(
    ownerId: number,
    input: OriaCoreToolsetNameInput
  ): Promise<OriaCoreToolsetConfig>;
  selectToolsetProvider(
    ownerId: number,
    input: OriaCoreToolsetProviderSelectInput
  ): Promise<OriaCoreToolsetProviderSelectResult>;
  getToolsetModels(
    ownerId: number,
    input: OriaCoreToolsetModelsInput
  ): Promise<OriaCoreToolsetModels>;
  selectToolsetModel(
    ownerId: number,
    input: OriaCoreToolsetModelSelectInput
  ): Promise<OriaCoreToolsetModelSelectResult>;
  getOriaCoreWorkspaceConfig(
    ownerId: number,
    input: OriaCoreWorkspaceConfigInput
  ): Promise<OriaCoreWorkspaceConfig>;
  saveOriaCoreWorkspaceConfig(
    ownerId: number,
    input: OriaCoreWorkspaceConfigSaveInput
  ): Promise<OriaCoreWorkspaceConfigSaveResult>;
  getChatConfig(ownerId: number, input: OriaCoreChatConfigInput): Promise<OriaCoreChatConfig>;
  saveChatConfig(
    ownerId: number,
    input: OriaCoreChatConfigSaveInput
  ): Promise<OriaCoreChatConfigSaveResult>;
  getSafetyConfig(ownerId: number, input: OriaCoreSafetyConfigInput): Promise<OriaCoreSafetyConfig>;
  saveSafetyConfig(
    ownerId: number,
    input: OriaCoreSafetyConfigSaveInput
  ): Promise<OriaCoreSafetyConfigSaveResult>;
  getMemoryConfig(ownerId: number, input: OriaCoreMemoryConfigInput): Promise<OriaCoreMemoryConfig>;
  saveMemoryConfig(
    ownerId: number,
    input: OriaCoreMemoryConfigSaveInput
  ): Promise<OriaCoreMemoryConfigSaveResult>;
  getAdvancedConfig(
    ownerId: number,
    input: OriaCoreAdvancedConfigInput
  ): Promise<OriaCoreAdvancedConfig>;
  saveAdvancedConfig(
    ownerId: number,
    input: OriaCoreAdvancedConfigSaveInput
  ): Promise<OriaCoreAdvancedConfigSaveResult>;
  getStarmapGraph(
    ownerId: number,
    input: OriaCoreStarmapGraphInput
  ): Promise<OriaCoreStarmapGraphResult>;
  releaseOwner(ownerId: number): Promise<void>;
  stopLocalDaemon?(): Promise<void>;
  shutdown(): Promise<void>;
  onEvent(listener: (event: OriaCoreHostEvent) => void): () => void;
  subscribeIpcEvents(
    ownerId: number,
    send: (payload: OriaCoreHostEvent | OriaCoreHostEvent[]) => void
  ): { flush(): void; dispose(): void };
  onStatus(listener: (status: OriaCoreRuntimeStatus) => void): () => void;
  onProfilesChanged(listener: (event: OriaCoreProfilesChangedEvent) => void): () => void;
}

/** Native hosted-room wire values; field names intentionally match groups.* JSON-RPC. */
export type OriaCoreGroupJsonValue =
  | string
  | number
  | boolean
  | null
  | OriaCoreGroupJsonValue[]
  | { [key: string]: OriaCoreGroupJsonValue };
export type OriaCoreGroupJsonObject = { [key: string]: OriaCoreGroupJsonValue };

/** Roster rows stay open for legacy rooms and gateway-owned member metadata. */
export interface OriaCoreGroupMember {
  member_id?: string | null;
  profile?: string | null;
  handle?: string | null;
  display_name?: string | null;
  target?: OriaCoreGroupJsonObject | null;
  [key: string]: OriaCoreGroupJsonValue | undefined;
}
export interface OriaCoreGroupMemberInput {
  member_id: string;
  profile: string;
  handle: string;
  display_name?: string;
  target?: OriaCoreGroupJsonObject | null;
}
export interface OriaCoreGroupActor {
  kind: string;
  id: string;
  profile?: string | null;
  display_name?: string | null;
  connection_id?: string | null;
}
export interface OriaCoreGroupEvent {
  room_id: string;
  seq: number;
  event_id: string;
  kind: string;
  actor: OriaCoreGroupActor;
  authority_epoch?: number | null;
  payload: OriaCoreGroupJsonObject;
  created_at: number;
  idempotent?: boolean;
}
export interface OriaCoreGroupRoom {
  room_id: string;
  name: string;
  members: OriaCoreGroupMember[];
  authority_gateway_id: string;
  authority_epoch: number;
  revision: number;
  created_at: number;
  updated_at: number;
  idempotent?: boolean;
  disbanded_at?: number | null;
  latest_seq?: number | null;
  adopted?: boolean | null;
  claim_event?: OriaCoreGroupEvent | null;
  authority_claim?: OriaCoreGroupEvent | null;
  event?: OriaCoreGroupEvent | null;
}
export interface OriaCoreGroupContext {
  purpose: string;
  notes: string;
  routing: 'everyone' | 'lead';
  lead_member_id: string;
}
export interface OriaCoreGroupMemberActivity {
  member_id: string;
  status: string;
  thread_id?: string | null;
  round_index?: number | null;
  started_at?: number | null;
  tool?: string | null;
  progress_at?: number | null;
}
export interface OriaCoreGroupDriverStatus {
  running: boolean;
  working: boolean;
  blocked: boolean;
  counts: Record<string, number>;
  pending_actions: OriaCoreGroupJsonObject[];
  member_activity?: OriaCoreGroupMemberActivity[];
  last_error?: string | null;
  max_rounds?: number | null;
  peer_routes: { room_id: string; member_id: string; status: string }[];
}
export interface OriaCoreGroupRoomLinkEndpoint {
  available: boolean;
  url?: string | null;
  transport_security?: string | null;
  reason?: string | null;
}
export interface OriaCoreGroupRoomLinkCatalog {
  installation_id: string;
  protocol_versions: number[];
  link_modes: string[];
  persistent_process: boolean;
  text: boolean;
  attachments: boolean;
  execution_policy: {
    version: number;
    target_profile: string;
    enabled_toolsets: string[];
    approval_mode: string;
    max_iterations: number;
    policy_digest: string;
  };
  catalog_digest: string;
  endpoint?: OriaCoreGroupRoomLinkEndpoint | null;
}
export interface OriaCoreGroupCapabilities {
  protocol_version: number;
  driver: boolean;
  persistent_process: boolean;
  authority_gateway_id: string;
  room_link: {
    enabled: boolean;
    profile?: string | null;
    catalog?: OriaCoreGroupRoomLinkCatalog | null;
    endpoint?: OriaCoreGroupRoomLinkEndpoint | null;
    reason?: string | null;
  };
  features: string[];
  methods: string[];
  max_log_limit: number;
  seatable_profiles?: string[] | null;
}
export interface OriaCoreGroupProfileInput {
  profile?: string | null;
}
export interface OriaCoreGroupRoomInput extends OriaCoreGroupProfileInput {
  room_id: string;
}
export interface OriaCoreGroupListInput extends OriaCoreGroupProfileInput {
  include_disbanded?: boolean;
  limit?: number;
  offset?: number;
}
export interface OriaCoreGroupListResult {
  rooms: OriaCoreGroupRoom[];
  next_offset?: number | null;
}
export interface OriaCoreGroupCreateInput extends OriaCoreGroupRoomInput {
  name: string;
  members: OriaCoreGroupMemberInput[];
}
export interface OriaCoreGroupCreateResult {
  room: OriaCoreGroupRoom;
}
export interface OriaCoreGroupStateInput extends OriaCoreGroupRoomInput {
  include_disbanded?: boolean;
}
export interface OriaCoreGroupStateResult {
  room: OriaCoreGroupRoom;
  driver_status?: OriaCoreGroupDriverStatus | null;
  context?: OriaCoreGroupContext | null;
}
export interface OriaCoreGroupLogInput extends OriaCoreGroupStateInput {
  since_seq?: number;
  limit?: number;
}
export interface OriaCoreGroupLogResult {
  events: OriaCoreGroupEvent[];
  cursor: number;
  latest_seq: number;
  has_more: boolean;
  authority: { gateway_id: string; epoch: number };
}
export interface OriaCoreGroupRenameInput extends OriaCoreGroupRoomInput {
  event_id: string;
  name: string;
}
export interface OriaCoreGroupRenameResult {
  room: OriaCoreGroupRoom;
}
export interface OriaCoreGroupMembersUpdateInput extends OriaCoreGroupRoomInput {
  add_members?: string[];
  remove_members?: string[];
  lead?: string | null;
  expected_version?: number;
}
export interface OriaCoreGroupContextInput extends OriaCoreGroupRoomInput {
  event_id: string;
  purpose: string;
  notes: string;
  routing?: 'everyone' | 'lead' | null;
  lead_member_id?: string | null;
}
export interface OriaCoreGroupContextResult {
  context: OriaCoreGroupContext;
  event: OriaCoreGroupEvent;
}
export interface OriaCoreGroupDisbandInput extends OriaCoreGroupRoomInput {
  cancel_id?: string | null;
}
export interface OriaCoreGroupDisbandResult {
  tombstone: {
    room_id: string;
    disbanded_at: number;
    idempotent: boolean;
    history_expired?: boolean | null;
    event?: OriaCoreGroupEvent | null;
  };
}
/** Send accepts a manifest, not the additional fields in an upload receipt. */
export interface OriaCoreGroupAttachmentManifestEntry {
  attachment_id: string;
  kind: 'image' | 'pdf' | 'file';
  name: string;
  size: number;
  mime: string;
}
export interface OriaCoreGroupMessagePayload {
  text: string;
  thread_id: string;
  attachments?: OriaCoreGroupAttachmentManifestEntry[];
}
export interface OriaCoreGroupSendInput extends OriaCoreGroupRoomInput {
  event_id: string;
  payload: OriaCoreGroupMessagePayload;
}
export interface OriaCoreGroupSendResult {
  event: OriaCoreGroupEvent;
  client_event_id?: string | null;
  accepted: boolean;
  driver_started: boolean;
}
export interface OriaCoreGroupStopInput extends OriaCoreGroupRoomInput {
  cancel_id?: string | null;
}
export interface OriaCoreGroupStopResult {
  cancelled: number;
}
/** The standard gateway fences every retry/discard to this exact attempt. */
export interface OriaCoreGroupTaskInput extends OriaCoreGroupRoomInput {
  member_id: string;
  task_id: string;
  execution_generation: number;
}
export interface OriaCoreGroupTaskReceipt {
  room_id: string;
  task_id: string;
  thread_id: string;
  turn_id: string;
  status: string;
  execution_generation: number;
  cancel_generation: number;
}
export type OriaCoreGroupRetryInput = OriaCoreGroupTaskInput;
export interface OriaCoreGroupRetryResult {
  retried: boolean;
  task: OriaCoreGroupTaskReceipt;
}
export type OriaCoreGroupDiscardInput = OriaCoreGroupTaskInput;
export interface OriaCoreGroupDiscardResult {
  discarded: boolean;
  task: OriaCoreGroupTaskReceipt;
}
export interface OriaCoreGroupApproveInput extends OriaCoreGroupTaskInput {
  choice: 'once' | 'deny';
  request_id: string;
}
export interface OriaCoreGroupApproveResult {
  approved: boolean;
  result: OriaCoreGroupJsonObject;
}
export interface OriaCoreGroupAttachment {
  attachment_id: string;
  kind: 'image' | 'pdf' | 'file';
  name: string;
  size: number;
  mime: string;
  sha256: string;
  state: string;
  created_at: number;
  idempotent: boolean;
  event_id?: string | null;
}
export interface OriaCoreGroupAttachmentUploadInput extends OriaCoreGroupRoomInput {
  upload_id: string;
  kind: 'image' | 'pdf' | 'file';
  name: string;
  mime: string;
  data_base64: string;
}
export type OriaCoreGroupAttachmentUploadResult = OriaCoreGroupAttachment;
export interface OriaCoreGroupAttachmentDownloadInput extends OriaCoreGroupRoomInput {
  event_id: string;
  attachment_id: string;
}
export interface OriaCoreGroupAttachmentDownloadResult extends OriaCoreGroupAttachment {
  data_base64: string;
}
export interface OriaCoreGroupApi {
  getGroupCapabilities(): Promise<OriaCoreGroupCapabilities>;
  listGroups(input?: OriaCoreGroupListInput): Promise<OriaCoreGroupListResult>;
  createGroup(input: OriaCoreGroupCreateInput): Promise<OriaCoreGroupCreateResult>;
  getGroupState(input: OriaCoreGroupStateInput): Promise<OriaCoreGroupStateResult>;
  getGroupLog(input: OriaCoreGroupLogInput): Promise<OriaCoreGroupLogResult>;
  renameGroup(input: OriaCoreGroupRenameInput): Promise<OriaCoreGroupRenameResult>;
  updateGroupMembers(input: OriaCoreGroupMembersUpdateInput): Promise<OriaCoreGroupRenameResult>;
  updateGroupContext(input: OriaCoreGroupContextInput): Promise<OriaCoreGroupContextResult>;
  disbandGroup(input: OriaCoreGroupDisbandInput): Promise<OriaCoreGroupDisbandResult>;
  sendGroupMessage(input: OriaCoreGroupSendInput): Promise<OriaCoreGroupSendResult>;
  stopGroup(input: OriaCoreGroupStopInput): Promise<OriaCoreGroupStopResult>;
  retryGroupTask(input: OriaCoreGroupRetryInput): Promise<OriaCoreGroupRetryResult>;
  discardGroupTask(input: OriaCoreGroupDiscardInput): Promise<OriaCoreGroupDiscardResult>;
  approveGroupTask(input: OriaCoreGroupApproveInput): Promise<OriaCoreGroupApproveResult>;
  uploadGroupAttachment(
    input: OriaCoreGroupAttachmentUploadInput
  ): Promise<OriaCoreGroupAttachmentUploadResult>;
  downloadGroupAttachment(
    input: OriaCoreGroupAttachmentDownloadInput
  ): Promise<OriaCoreGroupAttachmentDownloadResult>;
}
