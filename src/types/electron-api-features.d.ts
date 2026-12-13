import type {
  LocalConnectorSourceId,
  LocalSourceResult,
  CodexAppCheck,
  ConnectorToolTarget,
  ConnectorOAuthTarget,
} from '../../electron/shared/local-connectors';
import type { RsiArchiveEntry, RsiProposal } from '../../electron/shared/rsi';
// Auto-extracted from vite-env.d.ts — domain-specific ElectronAPI declarations.
// Merges with other electron-api-*.d.ts files via TypeScript interface merging.

import type { ConnectorSnapshotEnvelope as PublicConnectorSnapshotEnvelope } from '../../electron/shared/connector-snapshot';
import type {
  ConnectorHookAuditPage,
  ConnectorHookConsentResult,
  ConnectorHookRevokeResult,
} from '../../electron/shared/connector-hook';
import type {
  AutomationRegistry,
  AutomationUnattendedGrant,
  AutomationUnattendedAuthorizationPreview,
  GrantAutomationUnattendedRequest,
} from '../../electron/modules/automations/types';

import type { DesktopPreferences } from '../../electron/shared/desktop-preferences';

type AgentApi = NonNullable<ElectronAPI['agent']>;
type ThreadTodoList = Awaited<ReturnType<NonNullable<AgentApi['getThreadTodos']>>>;

export type AgentPlanApi = AgentApi & {
  onThreadTodosChanged: (
    callback: (event: { sessionId: string; todos: ThreadTodoList }) => void
  ) => () => void;
};

type BrowserViewApi = NonNullable<ElectronAPI['browserView']>;

export interface BrowserViewElementPicked {
  scopeId: string;
  cancelled?: boolean;
  element?: {
    tagName: string;
    selector: string;
    text: string;
    outerHTML: string;
    imageSrc?: string;
    bounds: { x: number; y: number; width: number; height: number };
    displayName?: string;
    comment?: string;
    imageDataUrl?: string;
  };
}

export type BrowserViewWorkspaceApi = Omit<BrowserViewApi, 'hitTest'> & {
  toggleDevTools: (input: { scopeId: string }) => Promise<{ ok: boolean; opened: boolean }>;
  clearSiteData: (input: {
    scopeId?: string;
    origin?: string;
  }) => Promise<{ ok: boolean; origin?: string; error?: string }>;
  captureFrame?: (input: {
    scopeId: string;
  }) => Promise<{ ok: boolean; imageDataUrl?: string; error?: string }>;
  startElementPicker?: (input: {
    scopeId: string;
    language?: 'zh' | 'en';
  }) => Promise<{ ok: boolean; error?: string }>;
  stopElementPicker?: (input: { scopeId: string }) => Promise<{ ok: boolean; error?: string }>;
  onElementPicked?: (callback: (event: BrowserViewElementPicked) => void) => () => void;
  hitTest: (input: Parameters<BrowserViewApi['hitTest']>[0]) => Promise<{
    ok: boolean;
    hit?: {
      tagName: string;
      selector: string;
      text: string;
      outerHTML?: string;
      imageSrc?: string;
      bounds?: { x: number; y: number; width: number; height: number };
    } | null;
    error?: string;
  }>;
};

export type TerminalWorkspaceApi = NonNullable<ElectronAPI['terminal']> & {
  readBuffer: (
    sessionId: string,
    maxChars?: number
  ) => Promise<{ ok: boolean; output: string; error?: string }>;
  onDevServerDetected: (
    callback: (event: { sessionId: string; url: string }) => void
  ) => () => void;
};

type GitPanelApi = NonNullable<ElectronAPI['gitPanel']>;

export type GitPanelWorkspaceApi = Omit<GitPanelApi, 'commit' | 'applyHunkPatch'> & {
  commit: (request: {
    sessionId: string;
    message: string;
    amend?: boolean;
  }) => ReturnType<GitPanelApi['commit']>;
  applyHunkPatch: (request: {
    sessionId: string;
    patch: string;
    action: 'stage' | 'unstage' | 'revert';
  }) => ReturnType<GitPanelApi['applyHunkPatch']>;
  stashList: (request: { sessionId: string }) => Promise<{
    ok: boolean;
    entries: Array<{ ref: string; message: string; index: number }>;
    error?: string;
  }>;
  stashDrop: (request: {
    sessionId: string;
    ref?: string;
  }) => Promise<{ ok: boolean; error?: string }>;
};

type ConnectorToolRiskHint = 'read' | 'write' | 'network' | 'exec';
type ConnectorTransport = 'stdio' | 'http' | 'sse';

interface ConnectorDeclaredTool {
  name: string;
  description?: string;
  riskHint: ConnectorToolRiskHint;
}

interface ConnectorInstallManifest {
  id: string;
  name?: string;
  transport?: string;
  command?: string;
  args?: readonly string[];
  url?: string;
  env?: Record<string, string | undefined> | readonly string[];
  envKeys?: readonly string[];
  permissions?: readonly string[];
  tools?: readonly (Omit<ConnectorDeclaredTool, 'riskHint'> & {
    riskHint?: ConnectorToolRiskHint;
    annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean };
  })[];
}

interface ConnectorInstallPreview {
  connectorId: string;
  name: string;
  transport: ConnectorTransport | 'unknown';
  requiredEnvKeys: string[];
  commandOrUrl: string;
  declaredTools: ConnectorDeclaredTool[];
  warnings: string[];
}

type ConnectorRegistrySource =
  | { kind: 'inline'; label: string; json: string }
  | { kind: 'file'; path: string; label?: string }
  | { kind: 'url'; url: string; label?: string };

interface ConnectorRegistryMergeResult {
  connectors: readonly {
    source: string;
    id: string;
    name: string;
    description?: string;
    homepage?: string;
    transport: ConnectorTransport;
    command?: string;
    args?: readonly string[];
    url?: string;
    envKeys: readonly string[];
    permissions: readonly string[];
    tools: readonly ConnectorDeclaredTool[];
  }[];
  errors: readonly { source: string; message: string }[];
}

export type VaultCategory = 'preference' | 'project' | 'artifact' | 'conversation' | 'workflow';

export interface VaultSaveInput {
  id?: string;
  title?: string;
  body: string;
  category?: VaultCategory;
  source?: string;
  tags?: string[];
  artifact_refs?: string[];
  thread_refs?: string[];
  source_refs?: string[];
  /** The producer checked the deliverable referenced in artifact_refs. */
  artifactVerified?: boolean;
  /** Explicit authoring action by the user. The credential guard still applies. */
  userCreated?: boolean;
}

export interface VaultNote {
  id: string;
  title: string;
  category: VaultCategory;
  source: string;
  confidence: number;
  tags: string[];
  links: string[];
  artifact_refs: string[];
  thread_refs: string[];
  source_refs?: string[];
  classifier_rule: string;
  created_at: string;
  updated_at: string;
  content_hash: string;
  deleted_at?: string;
  body: string;
  relativePath: string;
  backlinks: string[];
  tokenEstimate: number;
}

export interface VaultInjectionRecord {
  payload: string;
  tokens: number;
  confidence: number;
  lastInjectedAt: string;
  injectionCount: number;
  conversationCount: number;
  contextTokens?: number;
  ttl?: string;
}

export interface VaultListing {
  vaultPath: string;
  notes: VaultNote[];
  injections?: Record<string, VaultInjectionRecord>;
  nodes: Array<{ id: string; label: string; category: VaultCategory }>;
  edges: Array<{ source: string; target: string }>;
}

export interface VaultConfig {
  vaultPath: string;
  customPath: string | null;
}

export interface VaultOpenResult {
  ok: boolean;
  vaultPath: string;
  error?: string;
}

export interface AgentMemorySource {
  id: 'claude-code' | 'codex' | 'cursor' | 'local-legacy';
  label: string;
  candidateCount: number;
}

export type WorkspaceMigrationSourceId =
  'claude-code' | 'codex' | 'cursor' | 'openclaw' | 'windsurf';

export type WorkspaceMigrationCategory = 'config' | 'history' | 'memories' | 'tasks';

export interface WorkspaceMigrationSource {
  id: WorkspaceMigrationSourceId;
  label: string;
  detected: boolean;
  configCount: number;
  historyFileCount: number;
  memoryCount: number;
  skillCount: number;
  redactedSecretCount: number;
}

export interface WorkspaceMigrationImportOptions {
  sourceIds?: WorkspaceMigrationSourceId[];
  categories?: WorkspaceMigrationCategory[];
}

export interface WorkspaceMigrationImportResult {
  imported: number;
  duplicates: number;
  memoriesDistilled: number;
  redactedSecretCount: number;
}

export interface WorkspaceMigrationApi {
  scan: () => Promise<WorkspaceMigrationSource[]>;
  import: (input?: WorkspaceMigrationImportOptions) => Promise<WorkspaceMigrationImportResult>;
}

export interface AgentMemoryScanResult {
  vaultPath: string;
  sources: AgentMemorySource[];
}

export interface AgentMemoryImportResult {
  imported: number;
  duplicates: number;
}

export interface DreamSpark {
  qualityVersion?: 1;
  id: string;
  projectId?: string;
  workspacePath?: string;
  workspaceName?: string;
  mode?: 'light-model' | 'research-brief';
  title: string;
  insight: string;
  linkedNodeIds: string[];
  actionPrompt: string;
  confidence: number;
  createdAt: string;
  dismissed: boolean;
}

export interface DreamRunStatus {
  ranAt: string;
  scannedNotes: number;
  candidatePairs: number;
  proposals: number;
  /** Absent on older run summaries. Corrections count as calls, not new proposals. */
  calls?: number;
  repairs?: number;
  recoveries?: number;
  outcome:
    | 'no-pairs'
    | 'model-empty'
    | 'filtered'
    | 'duplicate'
    | 'changed'
    | 'generated'
    | 'model-call'
    | 'invalid-response'
    | 'truncated'
    | 'reasoning-only'
    | 'blocked';
}

export interface DreamConsolidationResult {
  runStatus?: DreamRunStatus;
  ok: boolean;
  /** The vault links were saved, but the optional model phase did not finish. */
  generationError?: 'model-call' | 'invalid-response' | 'truncated' | 'reasoning-only' | 'blocked';
  scannedNotes: number;
  newLinksAdded: number;
  indexTokenEstimate: number;
  sparksGenerated: number;
  sparks: DreamSpark[];
  ranAt: string;
}

export interface MemoryVaultApi {
  scanAgents: () => Promise<AgentMemoryScanResult>;
  importAgents: () => Promise<AgentMemoryImportResult>;
  list: () => Promise<VaultListing>;
  runDream: (language?: 'zh' | 'en') => Promise<DreamConsolidationResult>;
  listSparks: () => Promise<DreamSpark[]>;
  getDreamSnapshot?: () => Promise<{ sparks: DreamSpark[]; lastRun?: DreamRunStatus }>;
  onDreamChanged?: (listener: () => void) => () => void;
  dismissSpark: (sparkId: string) => Promise<{ ok: boolean }>;
  save: (input: VaultSaveInput) => Promise<VaultNote>;
  delete: (id: string) => Promise<{ ok: boolean }>;
  openFolder: () => Promise<VaultOpenResult>;
  setPath: (customPath: string | null) => Promise<VaultConfig>;
}

export type DefaultRemoteHostPreference =
  { source: 'saved'; id: string } | { source: 'ssh-config' | 'tailscale'; host: string };

export type CliAgentEngine = 'codex-cli' | 'claude-code' | 'antigravity-cli' | 'grok-cli';

export interface CliEngineConfig {
  authMode: 'local-native' | 'oria-inject';
  injectedProviderId?: string;
  injectedModelId?: string;
  customBinaryPath?: string;
  extraEnv?: Record<string, string>;
}

export type { RsiArchiveEntry, RsiProposal };
export type RsiProposalAction = 'accept' | 'dismiss' | 'rollback';

export interface RsiReviewSnapshot {
  proposals: RsiProposal[];
  archiveCount: number;
  archive: RsiArchiveEntry[];
}

export interface RsiReviewApi {
  rsiListProposals: () => Promise<RsiReviewSnapshot>;
  rsiScanProposals: () => Promise<RsiReviewSnapshot>;
  rsiResolveProposal: (id: string, action: RsiProposalAction) => Promise<{ ok: boolean }>;
}

export type CliRoutingSlot = 'architecture' | 'frontend' | 'coding' | 'docs' | 'fast_utility';
export type CliRoutingEngine = 'oria-core' | CliAgentEngine;
export type CliRoutingModel = 'default' | `api:${string}/${string}`;
export interface CliRoutingSelection {
  engine: CliRoutingEngine;
  model: CliRoutingModel;
}
export type CliRoutingTarget =
  | 'oria-default'
  | `cli:${CliAgentEngine}`
  | `cli:${CliAgentEngine}:api:${string}/${string}`
  | Exclude<CliRoutingModel, 'default'>;

export interface CliRoutingSlotConfig extends CliRoutingSelection {
  /** Migrated from earlier policies. External failures always use Oria Core. */
  fallback?: CliRoutingSelection;
}

export interface CliRoutingPolicy {
  routingEnabled: boolean;
  engines: Record<CliAgentEngine, CliEngineConfig>;
  slots: Record<CliRoutingSlot, CliRoutingSlotConfig>;
}

export interface CliTestEngineInput {
  engine: CliAgentEngine;
  /** Empty string tests automatic discovery, including when a saved override exists. */
  customBinaryPath?: string;
}

export interface CliEngineProbe {
  ok: boolean;
  path?: string;
  version?: string;
  latencyMs: number;
  error?: string;
}

export interface CliAgentBinaryStatus {
  engine: CliAgentEngine;
  available: boolean;
  path?: string;
  version?: string;
}

export interface CliAgentRunInput {
  engine: CliAgentEngine;
  prompt: string;
  sessionKey: string;
  cwd?: string;
  permissionMode?: 'read-only' | 'workspace-write';
  permissionLease?:
    { mode: 'ttl'; expiresAt: number; runId: string } | { mode: 'until-task-end'; runId: string };
  maxDurationMs?: number;
  detachFromSenderLifecycle?: boolean;
}

export interface CliAgentEvent {
  runId: string;
  sessionKey: string;
  engine: CliAgentEngine;
  type: 'delta' | 'stderr' | 'done' | 'error';
  text?: string;
  exitCode?: number | null;
  error?: string;
}

export interface CliAgentBotApi {
  detect: () => Promise<CliAgentBinaryStatus[]>;
  getRoutingPolicy: () => Promise<CliRoutingPolicy>;
  saveRoutingPolicy: (policy: CliRoutingPolicy) => Promise<CliRoutingPolicy>;
  testEngine: (input: CliTestEngineInput) => Promise<CliEngineProbe>;
  run: (
    input: CliAgentRunInput
  ) => Promise<{ ok: true; runId: string } | { ok: false; error: string }>;
  cancel: (runId: string) => Promise<{ ok: boolean }>;
  onEvent: (listener: (event: CliAgentEvent) => void) => () => void;
}

type PublicCliAgentBinaryStatus = CliAgentBinaryStatus;
type PublicCliAgentRunInput = CliAgentRunInput;
type PublicCliAgentEvent = CliAgentEvent;
type PublicCliAgentBotApi = CliAgentBotApi;

declare global {
  type CliAgentBinaryStatus = PublicCliAgentBinaryStatus;
  type CliAgentRunInput = PublicCliAgentRunInput;
  type CliAgentEvent = PublicCliAgentEvent;
  type CliAgentBotApi = PublicCliAgentBotApi;

  interface PublicWorktreeBindingSnapshot {
    id: string;
    worktreeRoot: string;
    branch: string;
    state: 'ready' | 'dirty' | 'missing' | 'orphaned' | 'removing';
    owner?: { profile: string | null; storedSessionId: string };
    project?: { profile: string | null; projectId: string };
  }

  interface PublicWorktreeTaskResult {
    ok: boolean;
    reason?:
      | 'project-missing'
      | 'create-failed'
      | 'cleanup-failed'
      | 'claim-missing'
      | 'session-missing'
      | 'session-mismatch'
      | 'binding-missing'
      | 'binding-not-ready'
      | 'task-active'
      | 'remove-failed'
      | 'partial-cleanup'
      | 'cleanup-receipt-missing'
      | 'removal-incomplete';
    error?: string;
    creationId?: string;
    sessionId?: string;
    binding?: PublicWorktreeBindingSnapshot;
    bindings?: PublicWorktreeBindingSnapshot[];
    worktreeRemoved?: boolean;
  }

  interface PublicOriaCoreWorktreeTaskResult {
    ok: boolean;
    reason?: string;
    error?: string;
    publicSessionId?: string;
    owner?: { profile: string | null; storedSessionId: string };
    binding?: PublicWorktreeBindingSnapshot;
    bindings?: PublicWorktreeBindingSnapshot[];
    worktreeRemoved?: boolean;
  }

  interface PublicTerminalProjectRef {
    id: string;
    path: string;
    profile: string | null;
    isAuto: boolean;
  }

  interface PublicTerminalProjectCreateRequest {
    project: PublicTerminalProjectRef;
    name?: string;
    cols?: number;
    rows?: number;
  }

  interface PublicTerminalProjectReconnectRequest {
    project: PublicTerminalProjectRef;
  }

  interface ElectronMcpConnection {
    server: {
      name: string;
      config: unknown;
      status: 'connecting' | 'connected' | 'disconnected' | 'error';
      disabled?: boolean;
      tools?: Array<{
        name: string;
        description?: string;
        inputSchema?: unknown;
        autoApprove?: boolean;
      }>;
      resources?: unknown[];
      prompts?: unknown[];
      error?: string;
    };
    status: 'connecting' | 'connected' | 'disconnected' | 'error';
    auth?: ElectronMcpAuthState;
  }

  interface ElectronMcpConnectionSnapshot {
    revision: number;
    connections: ElectronMcpConnection[];
  }

  interface ElectronMcpAuthState {
    state:
      | 'none'
      | 'auth-required'
      | 'discovering'
      | 'awaiting-callback'
      | 'exchanging'
      | 'authorized'
      | 'refreshing'
      | 'cancelled'
      | 'expired'
      | 'error';
    canAuthorize: boolean;
    canCancel: boolean;
    canClear: boolean;
    expiresAt?: string;
    errorCode?: string;
  }

  interface ElectronAPI {
    memoryVault?: MemoryVaultApi;
    rsiListProposals?: RsiReviewApi['rsiListProposals'];
    rsiScanProposals?: RsiReviewApi['rsiScanProposals'];
    rsiResolveProposal?: RsiReviewApi['rsiResolveProposal'];
    cliAgentBot?: CliAgentBotApi;
    worktree?: {
      beginCreate: (request: {
        projectId: string;
        baseRef: string;
        branchName: string;
      }) => Promise<PublicWorktreeTaskResult>;
      finalizeCreate: (request: {
        creationId: string;
        sessionId: string;
      }) => Promise<PublicWorktreeTaskResult>;
      abortCreate: (creationId: string) => Promise<PublicWorktreeTaskResult>;
      deleteTask: (sessionId: string) => Promise<PublicWorktreeTaskResult>;
      retryTaskRecordCleanup: (sessionId: string) => Promise<PublicWorktreeTaskResult>;
      reconcileTasks: () => Promise<PublicWorktreeTaskResult>;
      oriaCore?: {
        create: (project: {
          id: string;
          path: string;
          profile: string | null;
          isAuto: boolean;
          skillCreationMode?: 'auto' | 'curated';
        }) => Promise<PublicOriaCoreWorktreeTaskResult>;
        delete: (request: {
          sessionId: string;
          bindingId: string;
        }) => Promise<PublicOriaCoreWorktreeTaskResult>;
        retryCleanup: (request: {
          sessionId: string;
          bindingId: string;
        }) => Promise<PublicOriaCoreWorktreeTaskResult>;
        reconcile: () => Promise<PublicOriaCoreWorktreeTaskResult>;
        merge: (request: {
          sessionId: string;
          bindingId: string;
        }) => Promise<{ ok: boolean; error?: string }>;
        prune: (request: {
          sessionId: string;
        }) => Promise<{ ok: boolean; pruned: number; error?: string }>;
        listAll: () => Promise<{
          ok: boolean;
          error?: string;
          bindings?: PublicWorktreeBindingSnapshot[];
        }>;
      };
    };
    connectors?: {
      getSnapshot: () => Promise<PublicConnectorSnapshotEnvelope>;
      discoverLocalSources?: (
        sources: readonly LocalConnectorSourceId[]
      ) => Promise<LocalSourceResult[]>;
      checkCodexApps?: () => Promise<CodexAppCheck>;
      cancelMcpOAuthFlow?: (flowId: ConnectorOAuthTarget) => Promise<void>;
      previewInstall?: (manifest: ConnectorInstallManifest) => Promise<ConnectorInstallPreview>;
      getDisabledTools?: (connectorId: ConnectorToolTarget) => Promise<readonly string[]>;
      setDisabledTools?: (
        connectorId: ConnectorToolTarget,
        disabledTools: readonly string[]
      ) => Promise<readonly string[]>;
      loadRegistrySources?: (
        sources: readonly ConnectorRegistrySource[]
      ) => Promise<ConnectorRegistryMergeResult>;
      grantHookConsent: (entryId: string, hookId: string) => Promise<ConnectorHookConsentResult>;
      revokeHookConsent: (entryId: string, hookId: string) => Promise<ConnectorHookRevokeResult>;
      getHookAudit: (input: { cursor?: string; limit: number }) => Promise<ConnectorHookAuditPage>;
      onSnapshotChanged: (
        callback: (snapshot: PublicConnectorSnapshotEnvelope) => void
      ) => () => void;
    };
    automations?: {
      list: () => Promise<{
        automations: Array<{
          id: string;
          name: string;
          description: string;
          command: string;
          agentPrompt?: string;
          modelProvider?: string;
          modelName?: string;
          modelIntelligence?: 'standard' | 'high';
          modelSpeed?: 'standard' | 'fast';
          modelThinkingMode?: 'auto' | 'on';
          enabled: boolean;
          schedule: 'manual' | 'interval' | 'cron' | 'rrule';
          intervalMinutes?: number;
          cronExpression?: string;
          rrule?: string;
          heartbeat?: number;
          lastHeartbeatAt?: string;
          createdAt: string;
          updatedAt: string;
          nextRunAt?: string;
          status: 'pending' | 'running' | 'success' | 'error';
          lastRunAt?: string;
          lastOutput?: string;
          lastError?: string;
          runHistory?: Array<{
            id: string;
            startedAt: string;
            finishedAt: string;
            status: 'pending' | 'running' | 'success' | 'error';
            output?: string;
            error?: string;
          }>;
        }>;
      }>;
      add: (request: {
        name: string;
        description?: string;
        command: string;
        agentPrompt?: string;
        modelProvider?: string;
        modelName?: string;
        modelIntelligence?: 'standard' | 'high';
        modelSpeed?: 'standard' | 'fast';
        modelThinkingMode?: 'auto' | 'on';
        enabled?: boolean;
        schedule?: 'manual' | 'interval' | 'cron' | 'rrule';
        intervalMinutes?: number;
        cronExpression?: string;
        rrule?: string;
        heartbeat?: number;
      }) => Promise<{
        id: string;
        name: string;
        description: string;
        command: string;
        agentPrompt?: string;
        modelProvider?: string;
        modelName?: string;
        modelIntelligence?: 'standard' | 'high';
        modelSpeed?: 'standard' | 'fast';
        modelThinkingMode?: 'auto' | 'on';
        enabled: boolean;
        schedule: 'manual' | 'interval' | 'cron' | 'rrule';
        intervalMinutes?: number;
        cronExpression?: string;
        rrule?: string;
        heartbeat?: number;
        lastHeartbeatAt?: string;
        createdAt: string;
        updatedAt: string;
        nextRunAt?: string;
        status: 'pending' | 'running' | 'success' | 'error';
        lastRunAt?: string;
        lastOutput?: string;
        lastError?: string;
        runHistory?: Array<{
          id: string;
          startedAt: string;
          finishedAt: string;
          status: 'pending' | 'running' | 'success' | 'error';
          output?: string;
          error?: string;
        }>;
      }>;
      update: (request: {
        id: string;
        name?: string;
        description?: string;
        command?: string;
        agentPrompt?: string;
        modelProvider?: string;
        modelName?: string;
        modelIntelligence?: 'standard' | 'high';
        modelSpeed?: 'standard' | 'fast';
        modelThinkingMode?: 'auto' | 'on';
        enabled?: boolean;
        schedule?: 'manual' | 'interval' | 'cron' | 'rrule';
        intervalMinutes?: number;
        cronExpression?: string;
        rrule?: string;
        heartbeat?: number;
      }) => Promise<{
        id: string;
        name: string;
        description: string;
        command: string;
        agentPrompt?: string;
        modelProvider?: string;
        modelName?: string;
        modelIntelligence?: 'standard' | 'high';
        modelSpeed?: 'standard' | 'fast';
        modelThinkingMode?: 'auto' | 'on';
        enabled: boolean;
        schedule: 'manual' | 'interval' | 'cron' | 'rrule';
        intervalMinutes?: number;
        cronExpression?: string;
        rrule?: string;
        heartbeat?: number;
        lastHeartbeatAt?: string;
        createdAt: string;
        updatedAt: string;
        nextRunAt?: string;
        status: 'pending' | 'running' | 'success' | 'error';
        lastRunAt?: string;
        lastOutput?: string;
        lastError?: string;
        runHistory?: Array<{
          id: string;
          startedAt: string;
          finishedAt: string;
          status: 'pending' | 'running' | 'success' | 'error';
          output?: string;
          error?: string;
        }>;
      }>;
      setEnabled: (
        id: string,
        enabled: boolean
      ) => Promise<{
        id: string;
        name: string;
        description: string;
        command: string;
        agentPrompt?: string;
        modelProvider?: string;
        modelName?: string;
        modelIntelligence?: 'standard' | 'high';
        modelSpeed?: 'standard' | 'fast';
        modelThinkingMode?: 'auto' | 'on';
        enabled: boolean;
        schedule: 'manual' | 'interval' | 'cron' | 'rrule';
        intervalMinutes?: number;
        cronExpression?: string;
        rrule?: string;
        heartbeat?: number;
        lastHeartbeatAt?: string;
        createdAt: string;
        updatedAt: string;
        nextRunAt?: string;
        status: 'pending' | 'running' | 'success' | 'error';
        lastRunAt?: string;
        lastOutput?: string;
        lastError?: string;
        runHistory?: Array<{
          id: string;
          startedAt: string;
          finishedAt: string;
          status: 'pending' | 'running' | 'success' | 'error';
          output?: string;
          error?: string;
        }>;
      }>;
      remove: (id: string) => Promise<{ ok: boolean }>;
      runNow: (
        id: string,
        sessionId: string
      ) => Promise<{
        id: string;
        name: string;
        description: string;
        command: string;
        agentPrompt?: string;
        enabled: boolean;
        schedule: 'manual' | 'interval' | 'cron' | 'rrule';
        intervalMinutes?: number;
        cronExpression?: string;
        rrule?: string;
        heartbeat?: number;
        lastHeartbeatAt?: string;
        createdAt: string;
        updatedAt: string;
        nextRunAt?: string;
        status: 'pending' | 'running' | 'success' | 'error';
        lastRunAt?: string;
        lastOutput?: string;
        lastError?: string;
        runHistory?: Array<{
          id: string;
          startedAt: string;
          finishedAt: string;
          status: 'pending' | 'running' | 'success' | 'error';
          output?: string;
          error?: string;
        }>;
      }>;
      listUnattendedGrants: (
        sessionId: string,
        automationId?: string
      ) => Promise<AutomationUnattendedGrant[]>;
      previewUnattended: (request: {
        automationId: string;
        sessionId: string;
        capability: 'shell' | 'agent-prompt';
        expiresAt: string;
      }) => Promise<AutomationUnattendedAuthorizationPreview>;
      grantUnattended: (
        request: GrantAutomationUnattendedRequest
      ) => Promise<AutomationUnattendedGrant>;
      revokeUnattended: (grantId: string, sessionId: string) => Promise<AutomationUnattendedGrant>;
      readMemory: (id: string) => Promise<string>;
      writeMemory: (id: string, content: string) => Promise<{ ok: boolean }>;
      checkHealth: (id: string) => Promise<'healthy' | 'stale' | 'dead'>;
      onUpdated?: (callback: (registry: AutomationRegistry) => void) => () => void;
    };
    plugins?: {
      getPathForFile?: (file: File) => string;
      list: () => Promise<{
        plugins: Array<{
          id: string;
          name: string;
          description: string;
          source: 'bundled-reference' | 'local';
          enabled: boolean;
          status: 'available' | 'missing' | 'disabled';
          path?: string;
          version?: string;
          marketplaceSourceId?: string;
          updatedAt: string;
          manifest?: {
            name?: string;
            version?: string;
            permissions: string[];
            tools: string[];
            skills: Array<{ name: string; description: string }>;
          };
          error?: { code: 'manifest_unavailable'; message: string };
        }>;
        marketplaceSources?: Array<{
          id: string;
          name: string;
          kind?: 'builtin' | 'codex-bundled' | 'local' | 'git';
          pluginCount: number;
          canUpgrade: boolean;
          canRemove: boolean;
          addedAt?: string;
          lastRefreshAt?: string;
          error?: { code: 'marketplace_unavailable'; message: string };
        }>;
      }>;
      setEnabled: (pluginId: string, enabled: boolean) => Promise<unknown>;
      addLocal: (request: {
        id: string;
        name: string;
        description?: string;
        path?: string;
      }) => Promise<unknown>;
      selectLocalPackage?: () => Promise<string | null>;
      installLocalPackage?: (request: { path: string }) => Promise<unknown>;
      remove: (pluginId: string) => Promise<unknown>;
      getPluginDetails: (pluginId: string) => Promise<{
        id: string;
        name: string;
        description: string;
        source: 'bundled-reference' | 'local';
        enabled: boolean;
        status: 'available' | 'missing' | 'disabled';
        path?: string;
        version?: string;
        updatedAt: string;
        manifest?: {
          name?: string;
          version?: string;
          permissions: string[];
          tools: string[];
          skills: Array<{ name: string; description: string }>;
        };
        error?: { code: 'manifest_unavailable'; message: string };
        tools: string[];
        skills: Array<{ name: string; description: string }>;
        executionStats: { totalCalls: number; lastCalledAt?: string };
      } | null>;
      listMarketplace: () => Promise<
        Array<{
          id: string;
          name: string;
          description: string;
          category: string;
          version: string;
          author: string;
          installation: 'AVAILABLE' | 'ON_REQUEST' | 'NOT_AVAILABLE';
          authentication: 'NONE' | 'ON_INSTALL' | 'ON_USE';
          installed: boolean;
          downloads: number;
          rating: number;
          tags: string[];
          sourceId?: string;
          sourceName?: string;
          tools?: string[];
          skills?: string[];
          compatibility?: 'supported' | 'needs-adapter';
          unsupportedCapabilities?: Array<
            | 'agents'
            | 'apps'
            | 'browserExtensions'
            | 'commands'
            | 'hooks'
            | 'mcpServers'
            | 'manifest'
            | 'unknown'
          >;
        }>
      >;
      listMarketplaceSources?: () => Promise<
        Array<{
          id: string;
          name: string;
          kind?: 'builtin' | 'codex-bundled' | 'local' | 'git';
          pluginCount: number;
          canUpgrade: boolean;
          canRemove: boolean;
          addedAt?: string;
          lastRefreshAt?: string;
          error?: { code: 'marketplace_unavailable'; message: string };
        }>
      >;
      addMarketplaceSource?: (request: {
        source: string;
        refName?: string;
        sparsePaths?: string;
      }) => Promise<
        Array<{
          id: string;
          name: string;
          kind?: 'builtin' | 'codex-bundled' | 'local' | 'git';
          pluginCount: number;
          canUpgrade: boolean;
          canRemove: boolean;
          addedAt?: string;
          lastRefreshAt?: string;
          error?: { code: 'marketplace_unavailable'; message: string };
        }>
      >;
      removeMarketplaceSource?: (sourceId: string) => Promise<
        Array<{
          id: string;
          name: string;
          kind?: 'builtin' | 'codex-bundled' | 'local' | 'git';
          pluginCount: number;
          canUpgrade: boolean;
          canRemove: boolean;
          addedAt?: string;
          lastRefreshAt?: string;
          error?: { code: 'marketplace_unavailable'; message: string };
        }>
      >;
      refreshMarketplaceSource?: (sourceId: string) => Promise<
        Array<{
          id: string;
          name: string;
          kind?: 'builtin' | 'codex-bundled' | 'local' | 'git';
          pluginCount: number;
          canUpgrade: boolean;
          canRemove: boolean;
          addedAt?: string;
          lastRefreshAt?: string;
          error?: { code: 'marketplace_unavailable'; message: string };
        }>
      >;
      installFromMarketplace: (pluginId: string) => Promise<unknown>;
      updateFromMarketplace?: (pluginId: string) => Promise<unknown>;
      listBuiltin?: () => Promise<
        Array<{
          id: string;
          name: string;
          description: string;
          kind: 'tool-group' | 'skills-package' | 'local-bundle' | 'external-mcp';
          enabled: boolean;
          status: 'available' | 'not-installed';
          installed: boolean;
          installable: boolean;
          canUninstall: boolean;
          installationSource: 'builtin' | 'bundled' | 'verified-release' | 'system' | 'git';
          version?: string;
          repository?: string;
          homepage?: string;
          canUpdate: boolean;
          approvedVersion?: string;
          releaseChannel?: 'stable' | 'prerelease';
          updateAvailable?: boolean;
          canRepair?: boolean;
          canRepairIntegration?: boolean;
          canInstallManaged?: boolean;
          updatePolicy?: 'application';
          path?: string;
          skills?: Array<{ name: string; description: string; directory: string }>;
          runtimeHealth?: {
            status:
              'missing' | 'available' | 'connecting' | 'ready' | 'degraded' | 'external' | 'error';
            toolCount: number;
            permissionStatus?: 'ready' | 'required' | 'unknown' | 'not-applicable';
            accessibility?: boolean;
            screenRecording?: boolean;
            message?: string;
          };
        }>
      >;
      setBuiltinEnabled?: (id: string, enabled: boolean) => Promise<unknown>;
      installOrUpdateBuiltin?: (id: string) => Promise<unknown>;
      repairBuiltin?: (id: string) => Promise<unknown>;
      repairBuiltinIntegration?: (id: string) => Promise<unknown>;
      uninstallBuiltin?: (id: string) => Promise<unknown>;
      requestBuiltinPermissions?: (id: string) => Promise<unknown>;
    };
    skill?: {
      list: () => Promise<
        Array<{
          id: string;
          name: string;
          filePath: string;
          enabled: boolean;
          tags: string[];
          contentLength: number;
        }>
      >;
      getContent: (skillId: string) => Promise<string | null>;
      match: (message: string) => Promise<Array<{ id: string; name: string; tags: string[] }>>;
      buildInjection: (message: string) => Promise<string>;
      rescan: () => Promise<
        Array<{
          id: string;
          name: string;
          filePath: string;
          enabled: boolean;
          tags: string[];
          contentLength: number;
        }>
      >;
      listMarketplace?: (query?: {
        page?: number;
        pageSize?: number;
        keyword?: string;
        category?: string;
        sortBy?: 'score' | 'downloads' | 'stars' | 'updated_at';
        order?: 'asc' | 'desc';
      }) => Promise<{
        skills: Array<{
          id: string;
          slug: string;
          name: string;
          description: string;
          category: string;
          source: string;
          author: string;
          version: string;
          downloads: number;
          installs: number;
          stars: number;
          score: number;
          requiresApiKey: boolean;
          iconUrl?: string | null;
          homepage?: string;
          updatedAt?: string;
          installed: boolean;
          installedVersion?: string;
          updateAvailable?: boolean;
        }>;
        total: number;
        sources: Array<{
          id: string;
          name: string;
          source: string;
          kind: 'skillhub';
          skillCount: number;
          canRemove: boolean;
          canInstall: boolean;
        }>;
      }>;
      getMarketplaceDetail?: (slug: string) => Promise<{
        id: string;
        slug: string;
        name: string;
        description: string;
        summary: string;
        category: string;
        source: string;
        author: string;
        version: string;
        latestVersion?: string;
        releaseNote?: string;
        downloads: number;
        installs: number;
        stars: number;
        score: number;
        requiresApiKey: boolean;
        iconUrl?: string | null;
        updatedAt?: string;
        installed: boolean;
        installedVersion?: string;
        updateAvailable?: boolean;
        ownerHandle?: string;
        securityReports: Array<{
          vendor: string;
          status: string;
          statusText: string;
          reportUrl?: string;
        }>;
      }>;
      listMarketplaceSources?: () => Promise<
        Array<{
          id: string;
          name: string;
          source: string;
          kind: 'skillhub';
          skillCount: number;
          canRemove: boolean;
          canInstall: boolean;
        }>
      >;
      listInstalledRecords?: () => Promise<
        Array<{
          id: string;
          slug: string;
          name: string;
          version: string;
          sourceId: string;
          source: 'skillhub' | 'local';
          scope: 'global' | 'workspace' | 'session';
          path: string;
          installedAt: string;
          updatedAt: string;
          fileCount: number;
          requiresApiKey: boolean;
          enabled?: boolean;
          sourcePath?: string;
          securityStatus?: string;
          securityVerdict?: 'safe' | 'review' | 'block';
        }>
      >;
      installFromMarketplace?: (request: {
        slug: string;
        version?: string;
        scope?: 'global' | 'workspace' | 'session';
      }) => Promise<{
        ok: boolean;
        skill: {
          id: string;
          slug: string;
          name: string;
          version: string;
          sourceId: string;
          source: 'skillhub' | 'local';
          scope: 'global' | 'workspace' | 'session';
          path: string;
          installedAt: string;
          updatedAt: string;
          fileCount: number;
          requiresApiKey: boolean;
          enabled?: boolean;
          sourcePath?: string;
          securityStatus?: string;
          securityVerdict?: 'safe' | 'review' | 'block';
        };
        filesInstalled: number;
      }>;
      selectLocalPackage?: () => Promise<string | null>;
      installFromLocalPath?: (request: {
        path: string;
        scope?: 'global' | 'workspace' | 'session';
      }) => Promise<{
        ok: boolean;
        skill: {
          id: string;
          slug: string;
          name: string;
          version: string;
          sourceId: string;
          source: 'skillhub' | 'local';
          scope: 'global' | 'workspace' | 'session';
          path: string;
          installedAt: string;
          updatedAt: string;
          fileCount: number;
          requiresApiKey: boolean;
          enabled?: boolean;
          sourcePath?: string;
          securityStatus?: string;
          securityVerdict?: 'safe' | 'review' | 'block';
        };
        filesInstalled: number;
      }>;
      uninstall?: (slug: string) => Promise<{ ok: boolean }>;
      setEnabled?: (
        slug: string,
        enabled: boolean
      ) => Promise<{
        id: string;
        slug: string;
        name: string;
        version: string;
        sourceId: string;
        source: 'skillhub' | 'local';
        scope: 'global' | 'workspace' | 'session';
        path: string;
        installedAt: string;
        updatedAt: string;
        fileCount: number;
        requiresApiKey: boolean;
        enabled: boolean;
        sourcePath?: string;
        securityStatus?: string;
        securityVerdict?: 'safe' | 'review' | 'block';
      }>;
      update?: (slug: string) => Promise<{
        ok: boolean;
        skill: {
          id: string;
          slug: string;
          name: string;
          version: string;
          sourceId: string;
          source: 'skillhub' | 'local';
          scope: 'global' | 'workspace' | 'session';
          path: string;
          installedAt: string;
          updatedAt: string;
          fileCount: number;
          requiresApiKey: boolean;
          enabled: boolean;
          sourcePath?: string;
          securityStatus?: string;
          securityVerdict?: 'safe' | 'review' | 'block';
        };
        filesInstalled: number;
      }>;
    };
    mcp?: {
      addServer: (
        name: string,
        config: unknown
      ) => Promise<{ ok: boolean; id?: string; error?: string }>;
      updateServer: (
        name: string,
        config: unknown,
        nextName?: string
      ) => Promise<{ ok: boolean; id?: string; error?: string }>;
      removeServer: (name: string) => Promise<{ ok: boolean; error?: string }>;
      restartServer: (name: string) => Promise<{ ok: boolean; error?: string }>;
      toggleServerDisabled: (
        name: string,
        disabled: boolean
      ) => Promise<{ ok: boolean; error?: string }>;
      toggleToolAutoApprove: (
        serverName: string,
        toolNames: string[],
        shouldAllow: boolean
      ) => Promise<{ ok: boolean; error?: string }>;
      callTool: (
        serverName: string,
        toolName: string,
        args?: Record<string, unknown>
      ) => Promise<{ ok: boolean; result?: unknown; error?: string }>;
      getConnections: () => Promise<ElectronMcpConnectionSnapshot>;
      getTools: () => Promise<
        Array<{
          name: string;
          description?: string;
          inputSchema?: unknown;
          autoApprove?: boolean;
        }>
      >;
      discoverTools: (name: string) => Promise<
        | Array<{
            name: string;
            description?: string;
            inputSchema?: unknown;
            autoApprove?: boolean;
          }>
        | { ok: false; error: string }
      >;
      initiateOAuth: (serverName: string) => Promise<{ ok: boolean; error?: string }>;
      cancelOAuth: (serverName: string) => Promise<{ ok: boolean; error?: string }>;
      clearOAuth: (serverName: string) => Promise<{
        ok: boolean;
        localDeleted?: boolean;
        remoteRevoked?: boolean;
        error?: string;
      }>;
      importFromClaudeCode: () => Promise<{
        ok: boolean;
        imported: number;
        skipped: number;
        error?: string;
      }>;
      discoverAgentCapabilities: () => Promise<{
        ok: boolean;
        inventory?: Array<{
          source: 'newcc' | 'codex' | 'claude' | 'hermes';
          name: string;
          transport: 'stdio' | 'sse' | 'streamableHttp';
          fingerprint: string;
          duplicateSources: Array<'newcc' | 'codex' | 'claude' | 'hermes'>;
        }>;
        error?: string;
      }>;
      importFromAgent: (source: 'codex' | 'claude' | 'hermes') => Promise<{
        ok: boolean;
        imported: number;
        skipped: number;
        incompatible: number;
        error?: string;
      }>;
      onConnectionsChanged: (
        callback: (snapshot: ElectronMcpConnectionSnapshot) => void
      ) => () => void;
    };
    store?: {
      getSessions: () => Promise<unknown[]>;
      saveSession: (session: unknown) => Promise<{ saved: boolean }>;
      deleteSession: (id: string) => Promise<{ deleted: boolean }>;
      syncPreferences: (
        patch: DesktopPreferences,
        initialize: boolean
      ) => Promise<
        | { ok: true; settings: DesktopPreferences }
        | { ok: false; error: string; requires_confirmation: boolean }
      >;
      onSettingsChanged: (callback: (patch: DesktopPreferences) => void) => () => void;
      getSettings: () => Promise<unknown>;
      saveSettings: (settings: unknown) => Promise<unknown>;
      updateMessage: (
        sessionId: string,
        messageIndex: number,
        newContent: string
      ) => Promise<{ ok: boolean; error?: string }>;
      resumeSession: (id: string) => Promise<{
        ok: boolean;
        data?: {
          sessionId: string;
          lastMessage: {
            id: string;
            role: 'user' | 'assistant';
            content: string;
            timestamp: string;
          } | null;
          messageCount: number;
        };
        error?: string;
      }>;
      forkSession: (
        id: string,
        fromMessageIndex?: number
      ) => Promise<{
        ok: boolean;
        data?: {
          id: string;
          title: string;
          description: string;
          updatedAt: string;
          messages: {
            id: string;
            role: 'user' | 'assistant';
            content: string;
            timestamp: string;
          }[];
        };
        error?: string;
      }>;
      exportSession: (
        id: string,
        format?: 'json' | 'markdown'
      ) => Promise<{
        ok: boolean;
        data?: string;
        error?: string;
      }>;
    };
    database?: {
      getAllSessions: () => Promise<
        Array<{
          id: string;
          title: string;
          description?: string;
          updated_at: string;
          mode: string;
          project_id?: string | null;
          workspace_root?: string | null;
          workspace_kind?: 'project' | 'projectless' | string | null;
          worktree_binding_id?: string | null;
          session_kind?: 'root' | 'subagent' | string | null;
          parent_session_id?: string | null;
          archived_at?: string | null;
          pinned?: number;
          goal_objective?: string | null;
          goal_status?:
            'active' | 'paused' | 'blocked' | 'usageLimited' | 'budgetLimited' | 'complete' | null;
          goal_token_budget?: number | null;
          goal_tokens_used?: number;
          goal_time_used_seconds?: number;
          goal_created_at?: string | null;
          goal_updated_at?: string | null;
        }>
      >;
      getArchivedSessions: () => Promise<
        Array<{
          id: string;
          title: string;
          description?: string;
          updated_at: string;
          mode: string;
          project_id?: string | null;
          workspace_root?: string | null;
          workspace_kind?: 'project' | 'projectless' | string | null;
          worktree_binding_id?: string | null;
          session_kind?: 'root' | 'subagent' | string | null;
          parent_session_id?: string | null;
          archived_at?: string | null;
          pinned?: number;
        }>
      >;
      getSessionById: (sessionId: string) => Promise<
        | {
            id: string;
            title: string;
            description?: string;
            updated_at: string;
            mode: string;
            project_id?: string | null;
            workspace_root?: string | null;
            workspace_kind?: 'project' | 'projectless' | string | null;
            worktree_binding_id?: string | null;
            session_kind?: 'root' | 'subagent' | string | null;
            parent_session_id?: string | null;
            archived_at?: string | null;
            pinned?: number;
            goal_objective?: string | null;
            goal_status?:
              | 'active'
              | 'paused'
              | 'blocked'
              | 'usageLimited'
              | 'budgetLimited'
              | 'complete'
              | null;
            goal_token_budget?: number | null;
            goal_tokens_used?: number;
            goal_time_used_seconds?: number;
            goal_created_at?: string | null;
            goal_updated_at?: string | null;
          }
        | undefined
      >;
      createSession: (session: {
        id: string;
        title: string;
        description: string;
        mode: string;
        projectId?: string;
        workspaceRoot?: string;
        workspaceKind?: 'project' | 'projectless';
        worktreeBindingId?: string;
        kind?: 'root' | 'subagent';
        parentSessionId?: string;
      }) => Promise<boolean>;
      updateSession: (
        sessionId: string,
        updates: {
          title?: string;
          description?: string;
          mode?: string;
          projectId?: string | null;
          workspaceRoot?: string | null;
          workspaceKind?: 'project' | 'projectless';
          kind?: 'root' | 'subagent';
          parentSessionId?: string | null;
          archivedAt?: string | null;
        }
      ) => Promise<boolean>;
      deleteSession: (sessionId: string) => Promise<boolean>;
      archiveSession: (sessionId: string) => Promise<boolean>;
      unarchiveSession: (sessionId: string) => Promise<boolean>;
      getMessages: (sessionId: string) => Promise<
        Array<{
          id: string;
          session_id: string;
          role: 'user' | 'assistant';
          content: string;
          timestamp: string;
          tool_call?: string;
          plan_steps?: string;
          source?: string;
        }>
      >;
      getMessagesPage: (params: { sessionId: string; limit?: number; before?: string }) => Promise<{
        messages: Array<{
          id: string;
          session_id: string;
          role: 'user' | 'assistant';
          content: string;
          timestamp: string;
          tool_call?: string;
          plan_steps?: string;
          source?: string;
        }>;
        hasMore: boolean;
      }>;
      createMessage: (message: {
        id: string;
        session_id: string;
        role: 'user' | 'assistant';
        content: string;
        tool_call?: string;
        plan_steps?: string;
        source?: string;
      }) => Promise<boolean>;
      deleteMessage: (messageId: string) => Promise<boolean>;
      updateMessage: (messageId: string, content: string) => Promise<boolean>;
      updateMessagePlanSteps: (messageId: string, planSteps?: string) => Promise<boolean>;
      getRunEvents: (
        sessionId: string,
        limit?: number
      ) => Promise<
        Array<{
          id: string;
          session_id: string;
          event_json: string;
          timestamp: string;
          created_at: string;
        }>
      >;
      replaceRunEvents: (
        sessionId: string,
        events: Array<{
          id: string;
          event_json: string;
          timestamp: string;
          created_at?: string;
        }>
      ) => Promise<boolean>;
      appendRunEvents: (
        sessionId: string,
        events: Array<{
          id: string;
          event_json: string;
          timestamp: string;
          created_at?: string;
        }>
      ) => Promise<boolean>;
      hasSessions: () => Promise<boolean>;
      getProjects: () => Promise<
        Array<{
          id: string;
          name: string;
          root_path: string;
          description?: string;
          created_at: string;
          updated_at: string;
          last_opened_at?: string;
        }>
      >;
      createProject: (project: {
        id: string;
        name: string;
        rootPath: string;
        description?: string;
      }) => Promise<{
        id: string;
        name: string;
        root_path: string;
        description?: string;
        created_at: string;
        updated_at: string;
        last_opened_at?: string;
      }>;
      touchProject: (projectId: string) => Promise<boolean>;
      deleteProject: (projectId: string) => Promise<boolean>;
    };
  }
}

export {};

export interface WorkspaceContentSearchOptions {
  limit?: number;
  regex?: boolean;
  caseSensitive?: boolean;
}

export interface WorkspaceContentSearchResult {
  ok: boolean;
  matches: Array<{
    path: string;
    relativePath: string;
    line: number;
    column: number;
    text: string;
  }>;
  truncated: boolean;
  error?: string;
}

export interface WorkspaceFsChange {
  watchId: string;
  rootPath: string;
  paths: string[];
}

export interface WorkspaceFilesystemApi {
  readFile(
    filePath: string,
    sessionId?: string
  ): Promise<{ success: boolean; content: string; error?: string }>;
  createDirectory(
    dirPath: string,
    sessionId?: string
  ): Promise<{ success: boolean; error?: string }>;
  renamePath(
    targetPath: string,
    newName: string,
    sessionId?: string
  ): Promise<{ success: boolean; path?: string; error?: string }>;
  deleteFile(filePath: string, sessionId?: string): Promise<{ success: boolean; error?: string }>;
  trashPath(targetPath: string, sessionId?: string): Promise<{ success: boolean; error?: string }>;
  searchContent(
    rootPath: string,
    query: string,
    options?: WorkspaceContentSearchOptions & { sessionId?: string },
    sessionId?: string
  ): Promise<WorkspaceContentSearchResult>;
  movePath(
    sourcePath: string,
    destinationDir: string,
    sessionId?: string
  ): Promise<{ ok: boolean; newPath?: string; error?: string }>;
  watchWorkspace(
    rootPath: string,
    sessionId?: string
  ): Promise<{ ok: boolean; watchId?: string; error?: string }>;
  unwatchWorkspace(watchId: string): Promise<{ ok: boolean }>;
  onWorkspaceFsChanged(callback: (change: WorkspaceFsChange) => void): () => void;
}
