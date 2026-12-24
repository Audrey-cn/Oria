import type { OriaCoreIpcProtocol } from '../../electron/shared/oria-core-ipc-protocol';

interface PublicOriaCoreCrashReport {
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

interface PublicOriaCoreRuntimeStatus {
  state: 'stopped' | 'starting' | 'ready' | 'stopping' | 'restarting' | 'crashed' | 'invalid';
  version: string;
  commit: string;
  pid?: number;
  failure?: { code: string; message: string; exitCode?: number | null };
  restartAttempt?: number;
  lastCrash?: PublicOriaCoreCrashReport;
  /** Session-only reason the gateway is durably stopped (allowlisted token). */
  stopReason?: 'restore-failed' | 'user' | 'import-failed';
  capabilities?: {
    perSessionExclusiveSubmit: boolean;
    declinesNotShown: boolean;
    canonicalClarifyBatch: boolean;
  };
}

interface PublicOriaCoreConnectionRevalidateResult {
  ok: boolean;
  rebuilt: boolean;
}

interface PublicOriaCoreSessionSummaryBase {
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
  semanticArchive: PublicOriaCoreSemanticArchiveSummary | null;
  workflowId?: string;
  handoffId?: string;
  handoffFrom?: PublicOriaCoreProfileSessionIdentity;
  handoffOrdinal?: number;
  handoffContext?: PublicOriaCoreProfileHandoffContext;
}

type PublicOriaCoreSessionSummary = PublicOriaCoreSessionSummaryBase &
  (
    | { workspaceKind: 'project'; projectId: string; cwd: string }
    | { workspaceKind: 'projectless'; projectId: null; cwd: null }
  );

interface PublicOriaCoreProjectRef {
  id: string;
  path: string;
  profile: string | null;
  isAuto: boolean;
}

interface PublicOriaCoreProjectSummary extends PublicOriaCoreProjectRef {
  name: string;
  sessionCount: number;
  lastActive: string | null;
}

interface PublicOriaCoreProfileContext {
  name: string;
  profile: string | null;
  isDefault: boolean;
}

interface PublicOriaCoreProfileContextState {
  activeProfile: string | null;
  profiles: PublicOriaCoreProfileContext[];
}

interface PublicOriaCoreProfileCatalogEntry extends PublicOriaCoreProfileContext {
  path: string;
  gatewayRunning: boolean;
  model: string | null;
  provider: string | null;
  skillCount: number;
  description: string;
  descriptionAuto: boolean;
}

interface PublicOriaCoreProfileCatalogState {
  activeProfile: string | null;
  profiles: PublicOriaCoreProfileCatalogEntry[];
}

interface PublicOriaCoreProfileDescription {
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

interface PublicOriaCoreProfileConfigureInput {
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

interface PublicOriaCoreProfileConfigureResult {
  ok: boolean;
  applied: Record<string, boolean>;
  confirmRequired?: boolean;
  confirmMessage?: string;
}

interface PublicOriaCoreProfilesChangedEvent {
  reason: 'fs-watch' | 'mutation';
  timestamp: number;
}

interface PublicOriaCoreMessagingField {
  key: string;
  label: string;
  description: string;
  required: boolean;
  advanced: boolean;
  isSet: boolean;
}

interface PublicOriaCoreMessagingPlatform {
  id: string;
  name: string;
  enabled: boolean;
  configured: boolean;
  state: string | null;
  gatewayRunning: boolean;
  errorMessage: string | null;
  restartGeneration: string | null;
  qrAvailable?: boolean;
  fields: PublicOriaCoreMessagingField[];
}

interface PublicOriaCoreMessagingCatalog {
  profile: string | null;
  platforms: PublicOriaCoreMessagingPlatform[];
  pendingPairingCount: number;
}

interface PublicOriaCoreMessagingUpdateInput {
  profile: string | null;
  platformId: string;
  enabled: boolean | null;
  fields: Record<string, string>;
  clearFields: string[];
}

interface PublicOriaCoreMessagingMutationReceipt {
  ok: true;
  profile: string | null;
  platformId: string;
  generation: string;
}

interface PublicOriaCoreMessagingRestartInput {
  profile: string | null;
  platformId: string;
  generation: string;
}

interface PublicOriaCoreMessagingTestReceipt {
  ok: boolean;
  profile: string | null;
  platformId: string;
  state: string | null;
  message: string;
}

interface PublicOriaCorePairingRequest {
  profile: string | null;
  platform: string;
  requestId: string;
  userId: string;
  userName: string | null;
}

interface PublicOriaCoreMessagingPairingCatalog {
  profile: string | null;
  pending: PublicOriaCorePairingRequest[];
  approved: PublicOriaCorePairingRequest[];
}

interface PublicOriaCorePairingApprovalReceipt {
  ok: true;
  profile: string | null;
  platform: string;
  requestId: string;
  userId: string;
}

interface PublicOriaCorePairingRevokeReceipt {
  ok: true;
  profile: string | null;
  platform: string;
  userId: string;
}

interface PublicOriaCoreResolvedProject {
  projectId: string;
  profile: string | null;
  root: string;
  isAuto: boolean;
}

type PublicOriaCoreResolvedPreviewTarget =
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

interface PublicOriaCoreWorkspaceChanges {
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

interface PublicOriaCoreWorkspaceFileDiff {
  filePath: string;
  content: string;
  source: 'git' | 'computed' | 'preview' | 'unavailable';
}

interface PublicOriaCoreSemanticArchiveSummary {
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

interface PublicOriaCoreSemanticArchiveRecord extends PublicOriaCoreSemanticArchiveSummary {
  logicalSessionId: string;
  sourceSessionIds: string[];
  content: Record<string, unknown>;
  generatorProvider: string | null;
  generatorModel: string | null;
}

interface PublicOriaCoreSemanticArchivePreview {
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

type PublicOriaCoreSemanticArchiveGetResult =
  | { state: 'preview'; preview: PublicOriaCoreSemanticArchivePreview }
  | {
      state: 'committed' | 'semantic_only' | 'stale';
      archive: PublicOriaCoreSemanticArchiveRecord;
    };

interface PublicOriaCoreProfileSessionIdentity {
  profile: string | null;
  storedSessionId: string;
}

interface PublicOriaCoreProfileHandoffContext {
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

interface PublicOriaCoreProfileHandoffPreview {
  previewToken: string;
  workflowId: string;
  source: PublicOriaCoreProfileSessionIdentity;
  targetProfile: string | null;
  packageHash: string;
  sourceRevision: string;
  context: PublicOriaCoreProfileHandoffContext;
  capabilities: { profileAvailable: boolean; sameWorkspace: boolean };
  expiresAt: string;
}

type PublicOriaCoreProfileHandoffStatus =
  'prepared' | 'committing' | 'committed' | 'cancelled' | 'recovery_required';

interface PublicOriaCoreProfileHandoffReceipt {
  handoffId: string;
  workflowId: string;
  handoffOrdinal: number;
  source: PublicOriaCoreProfileSessionIdentity;
  targetProfile: string | null;
  target: PublicOriaCoreProfileSessionIdentity | null;
  context: PublicOriaCoreProfileHandoffContext;
  packageHash: string;
  sourceRevision: string;
  title: string;
  status: PublicOriaCoreProfileHandoffStatus;
  error: string | null;
  preparedAt: string | null;
  committingAt: string | null;
  committedAt: string | null;
  cancelledAt: string | null;
  recoveryRequiredAt: string | null;
  archived: boolean;
  sourceTombstoneTitle: string | null;
}

interface PublicOriaCoreProfileHandoffCatalog {
  workflows: PublicOriaCoreProfileHandoffReceipt[];
  handoffs: PublicOriaCoreProfileHandoffReceipt[];
  tombstones: PublicOriaCoreProfileHandoffTombstone[];
}

interface PublicOriaCoreProfileHandoffTombstone extends PublicOriaCoreProfileSessionIdentity {
  title: string | null;
  recordedAt: string | null;
}

interface PublicOriaCoreProfileHandoffReconcileResult {
  repaired: PublicOriaCoreProfileHandoffReceipt[];
  recoveryRequired: PublicOriaCoreProfileHandoffReceipt[];
}

interface PublicOriaCoreCapabilityHubProfileInput {
  profile: string | null;
}

interface PublicOriaCoreCapabilityHubDetailInput extends PublicOriaCoreCapabilityHubProfileInput {
  name: string;
}

interface PublicOriaCoreSkillDescriptionLocalizationInput {
  language: 'zh' | 'en';
  entries: Array<{ name: string; description: string }>;
}

interface PublicOriaCoreKanbanBoardInput {
  board?: string | null;
}

interface PublicOriaCoreKanbanTask {
  id: string;
  title: string;
  body: string | null;
  status: string;
  assignee: string | null;
  priority: number | null;
  tenant: string | null;
  createdAt: number | null;
  latestSummary: string | null;
  commentCount: number;
  linkCounts: { parents: number; children: number } | null;
  progress: { done: number; total: number } | null;
  warnings: { count: number; highestSeverity: string | null } | null;
  startedAt: number | null;
  workerPid: number | null;
  lastHeartbeatAt: number | null;
}

interface PublicOriaCoreKanbanColumn {
  name: string;
  tasks: PublicOriaCoreKanbanTask[];
}

interface PublicOriaCoreKanbanBoard {
  columns: PublicOriaCoreKanbanColumn[];
  tenants: string[];
  assignees: string[];
  latestEventId: number;
  now: number;
}

interface PublicOriaCoreKanbanBoardMeta {
  slug: string;
  name: string | null;
  description: string | null;
  isCurrent: boolean;
  total: number | null;
  defaultWorkdir: string | null;
  defaultWorkspaceKind: string | null;
  projectId: string | null;
  projectName: string | null;
}

interface PublicOriaCoreKanbanBoardsResponse {
  boards: PublicOriaCoreKanbanBoardMeta[];
  current: string;
}

interface PublicOriaCoreKanbanStats {
  byStatus: Record<string, number>;
  byAssignee: Record<string, Record<string, number>>;
  oldestReadyAgeSeconds: number | null;
  now: number;
}

interface PublicOriaCoreAchievement {
  id: string;
  name: string;
  description: string;
  category: string;
  kind: string;
  icon: string;
  state: string;
  unlocked: boolean;
  tier: string | null;
  progress: number | null;
  progressPct: number | null;
  nextTier: string | null;
  nextThreshold: number | null;
  unlockedAt: number | null;
  criteria: string | null;
  tiers: { name: string; threshold: number }[] | null;
}

interface PublicOriaCoreAchievementScanStatus {
  state: string;
  startedAt: number | null;
  finishedAt: number | null;
  lastError: string | null;
  lastDurationMs: number | null;
  runCount: number;
  ttlSeconds: number;
  snapshotGeneratedAt: number | null;
  snapshotAgeSeconds: number | null;
  snapshotStale: boolean;
}

interface PublicOriaCoreEnvVarInfo {
  advanced: boolean;
  category: string;
  channelManaged: boolean;
  custom: boolean;
  description: string;
  isPassword: boolean;
  isSet: boolean;
  provider: string;
  providerLabel: string;
  redactedValue: string | null;
  tools: string[];
  url: string | null;
}

interface PublicOriaCoreAchievementsState {
  achievements: PublicOriaCoreAchievement[];
  unlockedCount: number;
  discoveredCount: number;
  secretCount: number;
  totalCount: number;
  error: string | null;
  generatedAt: number;
  isStale: boolean;
  scanStatus: PublicOriaCoreAchievementScanStatus;
}

interface PublicOriaCoreSkillHubToggleInput extends PublicOriaCoreCapabilityHubProfileInput {
  name: string;
  enabled: boolean;
}

interface PublicOriaCoreSkillHubSearchInput extends PublicOriaCoreCapabilityHubProfileInput {
  q: string;
  source?: string;
  limit?: number;
}

interface PublicOriaCoreSkillHubIdentifierInput extends PublicOriaCoreCapabilityHubProfileInput {
  identifier: string;
}

interface PublicOriaCoreHubAction {
  name: string;
  ok: boolean;
  pid: number | null;
  actionId: string | null;
  alreadyRunning: boolean;
}

interface PublicOriaCoreSkillHubSource {
  id: string;
  label: string;
  available: boolean;
  rateLimited: boolean;
  searchable: boolean;
}

interface PublicOriaCoreSkillHubInstalledEntry {
  name: string | null;
  trustLevel: string | null;
  scanVerdict: string | null;
}

interface PublicOriaCoreSkillHubResult {
  name: string;
  description: string;
  source: string;
  identifier: string;
  trustLevel: string;
  repo: string | null;
  tags: string[];
}

interface PublicOriaCoreSkillHubSources {
  sources: PublicOriaCoreSkillHubSource[];
  indexAvailable: boolean;
  featured: PublicOriaCoreSkillHubResult[];
  installed: Record<string, PublicOriaCoreSkillHubInstalledEntry>;
}

interface PublicOriaCoreSkillHubSearch {
  results: PublicOriaCoreSkillHubResult[];
  sourceCounts: Record<string, number>;
  timedOut: string[];
  installed: Record<string, PublicOriaCoreSkillHubInstalledEntry>;
}

interface PublicOriaCoreSkillHubPreview {
  name: string;
  description: string;
  source: string;
  identifier: string;
  trustLevel: string;
  repo: string | null;
  tags: string[];
  skillMd: string;
  files: string[];
}

interface PublicOriaCoreSkillHubScanFinding {
  severity: string;
  category: string;
  file: string;
  line: number | null;
  description: string;
}

interface PublicOriaCoreSkillHubScanResult {
  name: string;
  identifier: string;
  source: string;
  trustLevel: string;
  verdict: string;
  summary: string;
  policy: 'allow' | 'ask' | 'block';
  policyReason: string | null;
  findings: PublicOriaCoreSkillHubScanFinding[];
  severityCounts: Record<string, number>;
}

interface PublicOriaCoreCronJobCreatePayload {
  prompt: string;
  schedule: string;
  deliver?: string;
  model?: string;
  provider?: string;
  name?: string;
  workdir?: string;
  approval_policy?: 'deny';
  terminal_backend?: string;
}

interface PublicOriaCoreCronJobUpdates {
  deliver?: string;
  enabled?: boolean;
  model?: string | null;
  name?: string;
  prompt?: string;
  provider?: string | null;
  schedule?: string;
  workdir?: string | null;
  approval_policy?: 'deny' | null;
  terminal_backend?: string | null;
}

interface PublicOriaCoreHubCronCreateInput extends PublicOriaCoreCapabilityHubProfileInput {
  payload: PublicOriaCoreCronJobCreatePayload;
}

interface PublicOriaCoreHubCronUpdateInput extends PublicOriaCoreCapabilityHubProfileInput {
  id: string;
  updates: PublicOriaCoreCronJobUpdates;
}

interface PublicOriaCoreHubCronIdInput extends PublicOriaCoreCapabilityHubProfileInput {
  id: string;
}

interface PublicOriaCoreHubCronRedeliverInput extends PublicOriaCoreHubCronIdInput {
  executionId: string;
}

interface PublicOriaCoreCronDeliveryTarget {
  id: string;
  name: string;
  homeTargetSet: boolean;
  homeEnvVar: string | null;
}

interface PublicOriaCoreAutomationBlueprintField {
  name: string;
  type: 'enum' | 'text' | 'time' | 'weekdays';
  label: string;
  default: string | null;
  options: string[];
  optional: boolean;
  strict: boolean;
  help: string;
}

interface PublicOriaCoreAutomationBlueprint {
  key: string;
  title: string;
  description: string;
  category: string;
  tags: string[];
  fields: PublicOriaCoreAutomationBlueprintField[];
  command: string;
  appUrl: string;
}

interface PublicOriaCoreAutomationBlueprints {
  blueprints: PublicOriaCoreAutomationBlueprint[];
}

interface PublicOriaCoreHubAutomationInstantiateInput extends PublicOriaCoreCapabilityHubProfileInput {
  blueprint: string;
  values: Record<string, string>;
}

interface PublicOriaCoreMcpToolInfo {
  name: string;
  description: string;
}

interface PublicOriaCoreMcpTestResult {
  ok: boolean;
  error: string | null;
  tools: PublicOriaCoreMcpToolInfo[];
  prompts: number;
  resources: number;
}

interface PublicOriaCoreMcpOAuthFlow {
  flowId: string;
  serverName: string;
  status: 'starting' | 'authorization_required' | 'approved' | 'error';
  authorizationUrl: string | null;
  userCode?: string;
  error: string | null;
  tools: PublicOriaCoreMcpToolInfo[] | null;
}

interface PublicOriaCoreMcpCatalogInstallResult {
  ok: boolean;
  name: string | null;
  pid: number | null;
  action: string | null;
  background: boolean;
}

interface PublicOriaCoreHubMcpInstallInput extends PublicOriaCoreCapabilityHubProfileInput {
  name: string;
  env: Record<string, string>;
  browserSignIn?: true;
}

interface PublicOriaCoreHubMcpOAuthFlowInput extends PublicOriaCoreCapabilityHubProfileInput {
  flowId: string;
}

interface PublicOriaCoreMemoryProviderOAuthStatus {
  auth: 'apikey' | 'oauth' | null;
  connected: boolean;
  detail: string;
  state: 'connected' | 'error' | 'idle' | 'pending';
}

interface PublicOriaCoreMemoryProviderOAuthInput extends PublicOriaCoreCapabilityHubProfileInput {
  provider: string;
}

interface PublicOriaCoreWebhookCreatePayload {
  name: string;
  description?: string;
  events?: string[];
  prompt?: string;
  skills?: string[];
  deliver?: string;
  deliverOnly?: boolean;
  deliverChatId?: string;
}

interface PublicOriaCoreWebhookCreateInput extends PublicOriaCoreCapabilityHubProfileInput {
  payload: PublicOriaCoreWebhookCreatePayload;
}

interface PublicOriaCoreWebhookCreateResponse extends PublicOriaCoreWebhookRoute {
  secret: string;
}

interface PublicOriaCoreWebhookEnableResponse {
  ok: boolean;
  platform: string;
  enabled: boolean;
  needsRestart: boolean;
  restartAction: string | null;
  restartError: string | null;
  restartPid: number | null;
  restartStarted: boolean;
}

interface PublicOriaCoreWebhookEnabledInput extends PublicOriaCoreCapabilityHubProfileInput {
  name: string;
  enabled: boolean;
}

interface PublicOriaCoreCuratorStatus {
  enabled: boolean;
  paused: boolean;
  intervalHours: number | null;
  lastRunAt: string | null;
  minIdleHours: number | null;
  staleAfterDays: number | null;
  archiveAfterDays: number | null;
}

interface PublicOriaCoreCuratorPausedInput extends PublicOriaCoreCapabilityHubProfileInput {
  paused: boolean;
}

interface PublicOriaCoreHubActionStatusInput extends PublicOriaCoreCapabilityHubProfileInput {
  name: string;
  lines?: number;
}

interface PublicOriaCoreHubActionStatus {
  name: string;
  running: boolean;
  exitCode: number | null;
  pid: number | null;
  lines: string[];
}

interface PublicOriaCoreSkillSummary {
  name: string;
  description: string;
  category: string | null;
  enabled: boolean;
  usage: number;
  provenance: 'agent' | 'bundled' | 'hub';
}

interface PublicOriaCoreSkillDetail {
  name: string;
  content: string;
  path: string;
}

interface PublicOriaCoreCronJobSchedule {
  kind: string | null;
  expr: string | null;
  display: string | null;
}

interface PublicOriaCoreCronJob {
  id: string;
  name: string | null;
  prompt: string | null;
  schedule: PublicOriaCoreCronJobSchedule | null;
  scheduleDisplay: string | null;
  enabled: boolean;
  deliver: string | null;
  model: string | null;
  provider: string | null;
  workdir: string | null;
  approvalPolicy?: 'deny' | null;
  terminalBackend?: string | null;
  lastRunAt: string | null;
  lastStatus?: string | null;
  lastError: string | null;
  canRunOncePaused?: boolean;
  lastDeliveryError?: string | null;
  nextRunAt: string | null;
  state: string | null;
  redelivery?: {
    executionId: string;
    state: 'available' | 'pending' | 'delivered' | 'failed' | 'unknown';
  } | null;
}

interface PublicOriaCoreMcpServer {
  name: string;
  transport: string;
  auth?: string;
  browserSignInUnavailable?: boolean;
  matchesLocalTemplate?: true;
  command: string | null;
  args: string[];
  url: string | null;
  enabled: boolean;
  tools: string[] | null;
}

interface PublicOriaCoreMcpCatalogEntry {
  name: string;
  browserSignIn?: 'google' | 'microsoft' | 'github' | 'x';
  description: string;
  source: string;
  transport: string;
  authType: string;
  installed: boolean;
  enabled: boolean;
  needsInstall: boolean;
  requiredEnv: PublicOriaCoreMcpRequiredEnvField[];
}

interface PublicOriaCoreMcpCatalogDiagnostic {
  name: string;
  kind: string;
  message: string;
}

interface PublicOriaCoreMcpRequiredEnvField {
  name: string;
  prompt: string | null;
  required: boolean;
}

interface PublicOriaCoreMcpCatalogState {
  servers: PublicOriaCoreMcpServer[];
  entries: PublicOriaCoreMcpCatalogEntry[];
  diagnostics: PublicOriaCoreMcpCatalogDiagnostic[];
}

interface PublicOriaCoreMemoryProviderStatus {
  name: string;
  description: string;
  configured: boolean;
}

interface PublicOriaCoreMemoryStatus {
  active: string;
  providers: PublicOriaCoreMemoryProviderStatus[];
  builtinMemoryBytes: number;
  builtinUserBytes: number;
}

interface PublicOriaCoreMemoryProviderField {
  key: string;
  label: string;
  kind: string;
  description: string;
  group: string;
  isSet: boolean;
  value: string;
}

interface PublicOriaCoreMemoryProviderConfig {
  name: string;
  label: string;
  docsUrl: string;
  fields: PublicOriaCoreMemoryProviderField[];
}

interface PublicOriaCoreWebhookRoute {
  name: string;
  description: string;
  events: string[];
  deliver: string;
  deliverOnly: boolean;
  prompt: string;
  script: string;
  skills: string[];
  createdAt: string | null;
  url: string;
  secretSet: boolean;
  enabled: boolean;
}

interface PublicOriaCoreWebhooksCatalog {
  enabled: boolean;
  baseUrl: string;
  subscriptions: PublicOriaCoreWebhookRoute[];
}

type PublicOriaCoreOpsAction = 'doctor' | 'security-audit' | 'backup';

interface PublicOriaCoreOpsStatus {
  action: PublicOriaCoreOpsAction;
  running: boolean;
  pid: number | null;
  startedAt: string | null;
  exitCode: number | null;
  error: string | null;
  archive: string | null;
  lines: string[];
}

interface PublicOriaCoreUsageAnalyticsTotals {
  totalSessions: number;
  totalInput: number | null;
  totalOutput: number | null;
  totalCacheRead: number | null;
  totalReasoning: number | null;
  totalApiCalls: number | null;
  totalEstimatedCost: number;
  totalActualCost: number;
}

interface PublicOriaCoreUsageAnalyticsDailyEntry {
  day: string;
  sessions: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  reasoningTokens: number;
  apiCalls: number;
  estimatedCost: number;
  actualCost: number;
}

interface PublicOriaCoreUsageAnalyticsModelEntry {
  model: string;
  sessions: number;
  inputTokens: number;
  outputTokens: number;
  apiCalls: number;
  estimatedCost: number;
}

interface PublicOriaCoreUsageAnalytics {
  periodDays: number;
  totals: PublicOriaCoreUsageAnalyticsTotals;
  daily: PublicOriaCoreUsageAnalyticsDailyEntry[];
  byModel: PublicOriaCoreUsageAnalyticsModelEntry[];
}

interface PublicOriaCoreSlashCommandEntry {
  command: string;
  description: string;
  category: string;
  kind: 'command' | 'skill';
  usage: number;
}

interface PublicOriaCoreSlashCommandCatalog {
  commands: PublicOriaCoreSlashCommandEntry[];
}

interface PublicOriaCoreWorkspaceFileEntry {
  relativePath: string;
  isDirectory: boolean;
}

interface PublicOriaCoreHistoryMessage {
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
  reactions?: PublicOriaCoreMessageReaction[];
}

interface PublicOriaCoreDesktopReadResponse {
  sessionId: string;
  kind: 'terminal' | 'preview' | 'previewAct' | 'window';
  requestId: string;
  text: string;
}

interface PublicOriaCoreMessageReaction {
  emoji: string;
  author: 'agent' | 'user';
  at: number;
}

export type PublicOriaCoreTurnQueueState = 'active' | 'paused-by-stop' | 'paused-by-error';
export type PublicOriaCoreTurnQueueItemStatus = 'queued' | 'dispatching' | 'consumed';

export interface PublicOriaCoreTurnQueueItem {
  queueItemId: string;
  position: number;
  text: string;
  status: PublicOriaCoreTurnQueueItemStatus;
  dispatchToken: string | null;
  turnId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface PublicOriaCoreTurnQueueSnapshot {
  profile: string | null;
  storedSessionId: string;
  state: PublicOriaCoreTurnQueueState;
  revision: number;
  pauseReason: string | null;
  items: PublicOriaCoreTurnQueueItem[];
}

export type PublicOriaCoreTurnQueueResult<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      error: {
        kind: 'turn_queue_revision_conflict';
        message: string;
        queue: PublicOriaCoreTurnQueueSnapshot;
      };
    };

export type PublicOriaCoreTurnControlReceipt =
  | {
      accepted: true;
      status: 'queued' | 'steered' | 'interrupted';
      queue?: PublicOriaCoreTurnQueueSnapshot;
    }
  | {
      accepted: false;
      status: 'rejected';
      reason: string;
      queue?: PublicOriaCoreTurnQueueSnapshot;
    };

export interface PublicOriaCoreTurnQueueRevisionInput {
  sessionId: string;
  expectedRevision: number;
}

export interface PublicOriaCoreTurnQueueItemInput extends PublicOriaCoreTurnQueueRevisionInput {
  queueItemId: string;
}

export type PublicOriaCoreGoalStatus = 'active' | 'paused' | 'done' | 'cleared';

export interface PublicOriaCoreGoalSnapshot {
  sessionId: string;
  objective: string;
  status: PublicOriaCoreGoalStatus;
  turnsUsed: number;
  maxTurns: number;
  pausedReason: string | null;
}

export interface PublicOriaCoreGoalCommandReceipt {
  goal: PublicOriaCoreGoalSnapshot | null;
  notice: string;
}

export interface PublicOriaCoreGoalSetReceipt extends PublicOriaCoreGoalCommandReceipt {
  goal: PublicOriaCoreGoalSnapshot;
  kickoffPrompt: string;
}

export type PublicOriaCorePermissionModeId = 'default' | 'accept_edits' | 'dont_ask';

export interface PublicOriaCorePermissionModeOption {
  id: PublicOriaCorePermissionModeId;
  name: string;
  description: string;
}

export interface PublicOriaCorePermissionModeState {
  executionPolicy?: 'strict' | 'balanced' | 'trusted' | 'full-auto';
  currentModeId: PublicOriaCorePermissionModeId;
  availableModes: PublicOriaCorePermissionModeOption[];
}

type PublicOriaCoreApprovalChoice = 'once' | 'session' | 'always' | 'deny';
interface PublicOriaCoreApprovalRecord {
  approvalId: string;
  command: string;
  description: string;
  choices: PublicOriaCoreApprovalChoice[];
  createdAt: number;
  expiresAt: number;
  status: 'pending';
  toolId?: string;
  toolName?: string;
  cwd?: string;
}
interface PublicOriaCoreApprovalResolution {
  resolved: number;
  approvalId: string;
  choice: PublicOriaCoreApprovalChoice;
}

type PublicOriaCorePromptResponse =
  | { kind: 'clarify'; sessionId: string; requestId: string; answer: string }
  | { kind: 'sudo'; sessionId: string; requestId: string; password: string | null }
  | { kind: 'secret'; sessionId: string; requestId: string; value: string | null }
  | { kind: 'secret'; sessionId: string; requestId: string; vaultEnvVar: string };

interface PublicOriaCoreHostEvent {
  ownerId: number;
  receivedAt: number;
  type: string;
  payload: unknown;
  session_id?: string;
  transportFailure?: { code: string; message: string; exitCode?: number | null };
}

interface PublicWindowBelowResult {
  frontmost: { app: string; title: string } | null;
  note?: string;
  platform: string;
  window: {
    app: string;
    bounds: { x: number; y: number; width: number; height: number };
    id: number;
    title: string;
  } | null;
}

interface PublicWindowBelowUnavailable {
  error: string;
  platform: string;
}

type PublicOriaCoreSessionCreateOptions = {
  title?: string;
  profile?: string;
  model?: string;
  provider?: string;
  reasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';
  fast?: boolean;
  workbenchStyle?: boolean;
  skillCreationMode?: 'auto' | 'curated';
  skills?: string[];
};

type PublicOriaCoreSessionCreateInput = PublicOriaCoreSessionCreateOptions &
  ({ workspaceKind: 'project'; projectId: string; cwd: string } | { workspaceKind: 'projectless' });

type PublicOriaCoreSessionCreateResult = {
  sessionId: string;
  storedSessionId: string;
  profile: string | null;
} & (
  | { workspaceKind: 'project'; projectId: string; cwd: string }
  | { workspaceKind: 'projectless'; projectId: null; cwd: null }
);

type PublicOriaCoreSessionWorkspaceTarget =
  | { workspaceKind: 'project'; project: PublicOriaCoreProjectRef }
  | { workspaceKind: 'projectless' };

interface PublicOriaCoreSessionWorkspaceReassignmentInput {
  sessionId: string;
  target: PublicOriaCoreSessionWorkspaceTarget;
}

type PublicOriaCoreSessionWorkspaceReassignmentResult = {
  sessionId: string;
  storedSessionId: string;
  profile: string | null;
  cwd: string;
} & (
  | { workspaceKind: 'project'; projectId: string }
  | { workspaceKind: 'projectless'; projectId: null }
);

type PublicOriaCoreModelScope = 'profile' | 'session' | 'once';

interface PublicOriaCoreModelIdentity {
  provider: string;
  model: string;
}

interface PublicOriaCoreModelOption extends PublicOriaCoreModelIdentity {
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

interface PublicOriaCoreModelProvider {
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
  models: PublicOriaCoreModelOption[];
}

interface PublicOriaCoreModelCatalog {
  profileCredentials?: boolean;
  profile: string | null;
  current: PublicOriaCoreModelIdentity | null;
  sessionReasoningEffort?:
    'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';
  sessionCurrent: PublicOriaCoreModelIdentity | null;
  deferred: PublicOriaCoreModelIdentity | null;
  providers: PublicOriaCoreModelProvider[];
  refreshedAt: string;
}

interface PublicOriaCoreAuxiliaryModelTask {
  task: string;
  provider: string;
  model: string;
  baseUrl: string;
}

interface PublicOriaCoreAdvancedModelSettings {
  profile: string | null;
  auxiliary: {
    main: PublicOriaCoreModelIdentity;
    tasks: PublicOriaCoreAuxiliaryModelTask[];
  };
  moa: {
    defaultPreset: string;
    activePreset: string;
    presetCount: number;
    enabledPresetCount: number;
    defaultPresetComplete: boolean;
    enabled: boolean;
    aggregator: PublicOriaCoreModelIdentity;
    referenceModelCount: number;
  };
}

interface PublicOriaCoreSetModelInput extends PublicOriaCoreModelIdentity {
  profile: string | null;
  sessionId?: string;
  scope: PublicOriaCoreModelScope;
  confirmExpensiveModel?: boolean;
}

interface PublicOriaCoreSetModelResult extends PublicOriaCoreModelIdentity {
  scope: PublicOriaCoreModelScope;
  deferred: boolean;
  confirmationRequired: boolean;
  confirmationMessage: string | null;
}

type PublicOriaCoreSessionModelCapabilityInput =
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

type PublicOriaCoreSessionModelCapabilityResult = PublicOriaCoreSessionModelCapabilityInput;

interface PublicOriaCoreModelAuthAttempt {
  attemptId: string;
  kind: 'browser';
  authorizationUrl: string;
  userCode: string | null;
  expiresAt: string;
}

interface PublicOriaCoreModelAuthStatus {
  attemptId: string;
  status: 'pending' | 'connected' | 'failed' | 'cancelled' | 'expired';
}

interface PublicOriaCoreCustomProviderMutation {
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

interface PublicOriaCoreConnectionTestResult {
  ok: boolean;
  reachable: boolean;
  models: string[];
  entries?: { id: string; featured?: boolean; capabilities?: unknown }[];
  apiMode?: PublicOriaCoreCustomProviderMutation['apiMode'];
  quarantined?: string[];
}

interface PublicOriaCoreProviderTarget {
  profile: string | null;
  provider: string;
}

type PublicOriaCoreProviderConnectionTestInput = PublicOriaCoreProviderTarget;

interface PublicOriaCoreProviderConnectionTestResult {
  provider: string;
  ok: boolean;
  reachable: boolean;
  authenticated: boolean;
  message: string | null;
  checkedAt: string;
}

interface PublicOriaCoreProviderDeleteImpact {
  provider: string;
  profileDefault: boolean;
  sessionCount: number;
  automationCount: number;
  fallbackCount: number;
  auxiliaryCount: number;
  requiresConfirmation: boolean;
  revision: string;
}

interface PublicOriaCoreProviderDeleteRequest extends PublicOriaCoreProviderTarget {
  revision: string;
  confirm: boolean;
}

interface PublicOriaCoreProfileCopyTarget {
  sourceProfile: string | null;
  targetProfile: string | null;
  providers: string[];
}

type PublicOriaCoreProfileCopyCredentialEffect =
  'unchanged' | 'copied_by_oria_core' | 'requires_auth';

interface PublicOriaCoreProfileCopyProviderResult {
  provider: string;
  ok: boolean;
  credentialEffect: PublicOriaCoreProfileCopyCredentialEffect;
  error?: string;
}

interface PublicOriaCoreProfileCopyResult {
  providers: PublicOriaCoreProfileCopyProviderResult[];
  continuousSync: boolean;
}

interface PublicOriaCoreSessionModelRepairRequest extends PublicOriaCoreProviderTarget {
  sessionId: string;
}

interface PublicOriaCoreSessionModelRepairResult extends PublicOriaCoreModelIdentity {
  status: 'repaired';
  profile: string | null;
  sessionId: string;
}

type PublicOriaCoreTerminalBackendStatus = 'ready' | 'needs_setup' | 'unavailable';

interface PublicOriaCoreTerminalBackend {
  sshTarget?: { host: string; user: string; port: number };
  name: string;
  label: string;
  description: string;
  active: boolean;
  status: PublicOriaCoreTerminalBackendStatus;
  detail: string;
}

interface PublicOriaCoreTerminalBackendState {
  active: string;
  backends: PublicOriaCoreTerminalBackend[];
}

interface PublicOriaCoreTerminalBackendSelectInput {
  profile: string | null;
  backend: string;
}

interface PublicOriaCoreTerminalBackendSelectResult {
  ok: boolean;
  backend: string;
}

interface PublicOriaCoreToolset {
  name: string;
  label: string;
  description: string;
  platform: string;
  platformLabel: string;
  enabled: boolean;
  available: boolean;
  configured: boolean;
  tools: string[];
}

interface PublicOriaCoreToolsetProviderEnv {
  key: string;
  prompt: string;
  url: string | null;
  defaultValue: string | null;
  isSet: boolean;
}

interface PublicOriaCoreToolsetProvider {
  name: string;
  badge: string;
  tag: string;
  envVars: PublicOriaCoreToolsetProviderEnv[];
  postSetup: string | null;
  requiresNousAuth: boolean;
  isActive: boolean;
  status: string;
  webBackend: string | null;
  capabilities: string[];
}

interface PublicOriaCoreToolsetConfig {
  name: string;
  hasCategory: boolean;
  providers: PublicOriaCoreToolsetProvider[];
  activeProvider: string | null;
  searchPinned?: boolean;
  extractPinned?: boolean;
  activeSearchBackend: string | null;
  activeExtractBackend: string | null;
}

interface PublicOriaCoreToolsetModel {
  id: string;
  display: string;
  speed: string;
  strengths: string;
  price: string;
}

interface PublicOriaCoreToolsetModels {
  name: string;
  hasModels: boolean;
  provider: string | null;
  plugin: string | null;
  models: PublicOriaCoreToolsetModel[];
  current: string | null;
  default: string | null;
}

interface PublicOriaCoreToolsetNameInput {
  profile: string | null;
  name: string;
}

interface PublicOriaCoreToolsetToggleInput extends PublicOriaCoreToolsetNameInput {
  enabled: boolean;
}

interface PublicOriaCoreToolsetProviderSelectInput extends PublicOriaCoreToolsetNameInput {
  provider: string;
  capability?: 'search' | 'extract';
}

interface PublicOriaCoreToolsetModelsInput extends PublicOriaCoreToolsetNameInput {
  provider?: string;
}

interface PublicOriaCoreToolsetModelSelectInput extends PublicOriaCoreToolsetNameInput {
  model: string;
  provider?: string;
}

interface PublicOriaCoreToolsetToggleResult {
  ok: boolean;
  name: string;
  platform: string;
  enabled: boolean;
}

interface PublicOriaCoreToolsetProviderSelectResult {
  ok: boolean;
  name: string;
  provider: string;
  capability: string | null;
}

interface PublicOriaCoreToolsetModelSelectResult {
  ok: boolean;
  name: string;
  model: string;
  plugin: string | null;
}

/** Declared Oria Core workspace config keys (typed bridge slice of /api/config). */
interface PublicOriaCoreWorkspaceConfigValues {
  terminalCwd: string | null;
  dockerImage: string | null;
  sshHost: string | null;
  sshUser: string | null;
  sshPort: number | null;
  deviceAlias: string | null;
  remoteVncPort: number | null;
  /** Local path to an identity file. */
  sshKey: string | null;
  repoScanEnabled: boolean | null;
  repoScanRoots: string[] | null;
  repoScanExcludePaths: string[] | null;
  codeExecutionMode: 'project' | 'strict' | null;
  persistentShell: boolean | null;
  envPassthrough: string[] | null;
  fileReadMaxChars: number | null;
}

interface PublicOriaCoreWorkspaceConfigInput {
  profile: string | null;
}

interface PublicOriaCoreWorkspaceConfigSaveInput extends PublicOriaCoreWorkspaceConfigInput {
  patch: {
    [K in keyof PublicOriaCoreWorkspaceConfigValues]?: NonNullable<
      PublicOriaCoreWorkspaceConfigValues[K]
    >;
  };
}

interface PublicOriaCoreWorkspaceConfig {
  profile: string | null;
  values: PublicOriaCoreWorkspaceConfigValues;
}

interface PublicOriaCoreWorkspaceConfigSaveResult {
  ok: boolean;
  values: PublicOriaCoreWorkspaceConfigValues;
}

/** Declared Oria Core chat config keys (typed bridge slice of /api/config). */
interface PublicOriaCoreChatConfigValues {
  personality: string | null;
  timezone: string | null;
  showReasoning: boolean | null;
  imageInputMode: 'auto' | 'native' | 'text' | null;
}

interface PublicOriaCoreChatConfigInput {
  profile: string | null;
}

interface PublicOriaCoreChatConfigSaveInput extends PublicOriaCoreChatConfigInput {
  patch: Partial<PublicOriaCoreChatConfigValues>;
}

interface PublicOriaCoreChatConfig {
  profile: string | null;
  values: PublicOriaCoreChatConfigValues;
}

interface PublicOriaCoreChatConfigSaveResult {
  ok: boolean;
  values: PublicOriaCoreChatConfigValues;
}

/** Declared Oria Core safety config keys (typed bridge slice of /api/config). */
interface PublicOriaCoreSafetyConfigValues {
  executionPolicy: 'strict' | 'balanced' | 'trusted' | 'full-auto' | null;
  approvalsMode: 'manual' | 'smart' | 'off' | null;
  approvalsTimeout: number | null;
  mcpReloadConfirm: boolean | null;
  commandAllowlist: string[] | null;
  redactSecrets: boolean | null;
  securityAllowPrivateUrls: boolean | null;
  browserAllowPrivateUrls: boolean | null;
  browserAutoLocalForPrivateUrls: boolean | null;
  checkpointsEnabled: boolean | null;
}

interface PublicOriaCoreSafetyConfigInput {
  profile: string | null;
}

interface PublicOriaCoreSafetyConfigSaveInput extends PublicOriaCoreSafetyConfigInput {
  patch: Partial<PublicOriaCoreSafetyConfigValues>;
}

interface PublicOriaCoreSafetyConfig {
  profile: string | null;
  values: PublicOriaCoreSafetyConfigValues;
}

interface PublicOriaCoreSafetyConfigSaveResult {
  ok: boolean;
  values: PublicOriaCoreSafetyConfigValues;
}

/** Declared Oria Core memory/context config keys (typed bridge slice of /api/config). */
interface PublicOriaCoreMemoryConfigValues {
  memoryEnabled: boolean | null;
  userProfileEnabled: boolean | null;
  memoryCharLimit: number | null;
  contextEngine: 'compressor' | 'default' | 'custom' | null;
  compressionEnabled: boolean | null;
  compressionThreshold: number | null;
  compressionTargetRatio: number | null;
  compressionProtectLastN: number | null;
}

interface PublicOriaCoreMemoryConfigInput {
  profile: string | null;
}

interface PublicOriaCoreMemoryConfigSaveInput extends PublicOriaCoreMemoryConfigInput {
  patch: Partial<PublicOriaCoreMemoryConfigValues>;
}

interface PublicOriaCoreMemoryConfig {
  profile: string | null;
  values: PublicOriaCoreMemoryConfigValues;
}

interface PublicOriaCoreMemoryConfigSaveResult {
  ok: boolean;
  values: PublicOriaCoreMemoryConfigValues;
}

/** Declared Oria Core advanced config keys (typed bridge slice of /api/config). */
interface PublicOriaCoreAdvancedConfigValues {
  toolOutputMaxBytes: number | null;
  toolOutputMaxLines: number | null;
  toolOutputMaxLineLength: number | null;
  agentMaxTurns: number | null;
  agentApiMaxRetries: number | null;
  delegationModel: string | null;
  delegationProvider: string | null;
  delegationMaxIterations: number | null;
  delegationMaxConcurrentChildren: number | null;
  delegationChildTimeoutSeconds: number | null;
  delegationReasoningEffort:
    '' | 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra' | null;
}

interface PublicOriaCoreAdvancedConfigInput {
  profile: string | null;
}

interface PublicOriaCoreAdvancedConfigSaveInput extends PublicOriaCoreAdvancedConfigInput {
  patch: Partial<PublicOriaCoreAdvancedConfigValues>;
}

interface PublicOriaCoreAdvancedConfig {
  profile: string | null;
  values: PublicOriaCoreAdvancedConfigValues;
}

interface PublicOriaCoreAdvancedConfigSaveResult {
  ok: boolean;
  values: PublicOriaCoreAdvancedConfigValues;
}

/** Oria Core learning-graph bridge (`GET /api/learning/graph`). */
export interface PublicOriaCoreStarmapNode {
  id: string;
  label: string;
  kind: 'memory' | 'skill';
  memorySource?: 'memory' | 'profile';
  timestamp?: number | null;
  category: string;
  useCount: number;
  state: string;
  createdBy: string | null;
  pinned: boolean;
}

export interface PublicOriaCoreStarmapEdge {
  source: string;
  target: string;
}

export interface PublicOriaCoreStarmapCluster {
  category: string;
  count: number;
}

export interface PublicOriaCoreStarmapMemoryCard {
  source: 'memory' | 'profile';
  timestamp?: number | null;
  title: string;
  body: string;
}

export interface PublicOriaCoreStarmapGraph {
  nodes: PublicOriaCoreStarmapNode[];
  edges: PublicOriaCoreStarmapEdge[];
  clusters: PublicOriaCoreStarmapCluster[];
  memory: PublicOriaCoreStarmapMemoryCard[];
  stats: Record<string, unknown>;
}

export interface PublicOriaCoreStarmapGraphInput {
  profile: string | null;
}

export interface PublicOriaCoreStarmapGraphResult {
  profile: string | null;
  graph: PublicOriaCoreStarmapGraph;
}

/** Native hosted-room wire values; field names intentionally match groups.* JSON-RPC. */
export type PublicOriaCoreGroupJsonValue =
  | string
  | number
  | boolean
  | null
  | PublicOriaCoreGroupJsonValue[]
  | { [key: string]: PublicOriaCoreGroupJsonValue };
export type PublicOriaCoreGroupJsonObject = { [key: string]: PublicOriaCoreGroupJsonValue };

/** Roster rows stay open for legacy rooms and gateway-owned member metadata. */
export interface PublicOriaCoreGroupMember {
  member_id?: string | null;
  profile?: string | null;
  handle?: string | null;
  display_name?: string | null;
  target?: PublicOriaCoreGroupJsonObject | null;
  [key: string]: PublicOriaCoreGroupJsonValue | undefined;
}
export interface PublicOriaCoreGroupMemberInput {
  member_id: string;
  profile: string;
  handle: string;
  display_name?: string;
  target?: PublicOriaCoreGroupJsonObject | null;
}
export interface PublicOriaCoreGroupActor {
  kind: string;
  id: string;
  profile?: string | null;
  display_name?: string | null;
  connection_id?: string | null;
}
export interface PublicOriaCoreGroupEvent {
  room_id: string;
  seq: number;
  event_id: string;
  kind: string;
  actor: PublicOriaCoreGroupActor;
  authority_epoch?: number | null;
  payload: PublicOriaCoreGroupJsonObject;
  created_at: number;
  idempotent?: boolean;
}
export interface PublicOriaCoreGroupRoom {
  room_id: string;
  name: string;
  members: PublicOriaCoreGroupMember[];
  authority_gateway_id: string;
  authority_epoch: number;
  revision: number;
  created_at: number;
  updated_at: number;
  idempotent?: boolean;
  disbanded_at?: number | null;
  latest_seq?: number | null;
  adopted?: boolean | null;
  claim_event?: PublicOriaCoreGroupEvent | null;
  authority_claim?: PublicOriaCoreGroupEvent | null;
  event?: PublicOriaCoreGroupEvent | null;
}
export interface PublicOriaCoreGroupContext {
  purpose: string;
  notes: string;
  routing: 'everyone' | 'lead';
  lead_member_id: string;
}
export interface PublicOriaCoreGroupMemberActivity {
  member_id: string;
  status: string;
  thread_id?: string | null;
  round_index?: number | null;
  started_at?: number | null;
  tool?: string | null;
  progress_at?: number | null;
}
export interface PublicOriaCoreGroupDriverStatus {
  running: boolean;
  working: boolean;
  blocked: boolean;
  counts: Record<string, number>;
  pending_actions: PublicOriaCoreGroupJsonObject[];
  member_activity?: PublicOriaCoreGroupMemberActivity[];
  last_error?: string | null;
  max_rounds?: number | null;
  peer_routes: { room_id: string; member_id: string; status: string }[];
}
export interface PublicOriaCoreGroupRoomLinkEndpoint {
  available: boolean;
  url?: string | null;
  transport_security?: string | null;
  reason?: string | null;
}
export interface PublicOriaCoreGroupRoomLinkCatalog {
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
  endpoint?: PublicOriaCoreGroupRoomLinkEndpoint | null;
}
export interface PublicOriaCoreGroupCapabilities {
  protocol_version: number;
  driver: boolean;
  persistent_process: boolean;
  authority_gateway_id: string;
  room_link: {
    enabled: boolean;
    profile?: string | null;
    catalog?: PublicOriaCoreGroupRoomLinkCatalog | null;
    endpoint?: PublicOriaCoreGroupRoomLinkEndpoint | null;
    reason?: string | null;
  };
  features: string[];
  methods: string[];
  max_log_limit: number;
  seatable_profiles?: string[] | null;
}
export interface PublicOriaCoreGroupProfileInput {
  profile?: string | null;
}
export interface PublicOriaCoreGroupRoomInput extends PublicOriaCoreGroupProfileInput {
  room_id: string;
}
export interface PublicOriaCoreGroupListInput extends PublicOriaCoreGroupProfileInput {
  include_disbanded?: boolean;
  limit?: number;
  offset?: number;
}
export interface PublicOriaCoreGroupListResult {
  rooms: PublicOriaCoreGroupRoom[];
  next_offset?: number | null;
}
export interface PublicOriaCoreGroupCreateInput extends PublicOriaCoreGroupRoomInput {
  name: string;
  members: PublicOriaCoreGroupMemberInput[];
}
export interface PublicOriaCoreGroupCreateResult {
  room: PublicOriaCoreGroupRoom;
}
export interface PublicOriaCoreGroupStateInput extends PublicOriaCoreGroupRoomInput {
  include_disbanded?: boolean;
}
export interface PublicOriaCoreGroupStateResult {
  room: PublicOriaCoreGroupRoom;
  driver_status?: PublicOriaCoreGroupDriverStatus | null;
  context?: PublicOriaCoreGroupContext | null;
}
export interface PublicOriaCoreGroupLogInput extends PublicOriaCoreGroupStateInput {
  since_seq?: number;
  limit?: number;
}
export interface PublicOriaCoreGroupLogResult {
  events: PublicOriaCoreGroupEvent[];
  cursor: number;
  latest_seq: number;
  has_more: boolean;
  authority: { gateway_id: string; epoch: number };
}
export interface PublicOriaCoreGroupRenameInput extends PublicOriaCoreGroupRoomInput {
  event_id: string;
  name: string;
}
export interface PublicOriaCoreGroupRenameResult {
  room: PublicOriaCoreGroupRoom;
}
export interface PublicOriaCoreGroupMembersUpdateInput extends PublicOriaCoreGroupRoomInput {
  add_members?: string[];
  remove_members?: string[];
  lead?: string | null;
  expected_version?: number;
}
export interface PublicOriaCoreGroupContextInput extends PublicOriaCoreGroupRoomInput {
  event_id: string;
  purpose: string;
  notes: string;
  routing?: 'everyone' | 'lead' | null;
  lead_member_id?: string | null;
}
export interface PublicOriaCoreGroupContextResult {
  context: PublicOriaCoreGroupContext;
  event: PublicOriaCoreGroupEvent;
}
export interface PublicOriaCoreGroupDisbandInput extends PublicOriaCoreGroupRoomInput {
  cancel_id?: string | null;
}
export interface PublicOriaCoreGroupDisbandResult {
  tombstone: {
    room_id: string;
    disbanded_at: number;
    idempotent: boolean;
    history_expired?: boolean | null;
    event?: PublicOriaCoreGroupEvent | null;
  };
}
/** Send accepts a manifest, not the additional fields in an upload receipt. */
export interface PublicOriaCoreGroupAttachmentManifestEntry {
  attachment_id: string;
  kind: 'image' | 'pdf' | 'file';
  name: string;
  size: number;
  mime: string;
}
export interface PublicOriaCoreGroupMessagePayload {
  text: string;
  thread_id: string;
  attachments?: PublicOriaCoreGroupAttachmentManifestEntry[];
}
export interface PublicOriaCoreGroupSendInput extends PublicOriaCoreGroupRoomInput {
  event_id: string;
  payload: PublicOriaCoreGroupMessagePayload;
}
export interface PublicOriaCoreGroupSendResult {
  event: PublicOriaCoreGroupEvent;
  client_event_id?: string | null;
  accepted: boolean;
  driver_started: boolean;
}
export interface PublicOriaCoreGroupStopInput extends PublicOriaCoreGroupRoomInput {
  cancel_id?: string | null;
}
export interface PublicOriaCoreGroupStopResult {
  cancelled: number;
}
/** The standard gateway fences every retry/discard to this exact attempt. */
export interface PublicOriaCoreGroupTaskInput extends PublicOriaCoreGroupRoomInput {
  member_id: string;
  task_id: string;
  execution_generation: number;
}
export interface PublicOriaCoreGroupTaskReceipt {
  room_id: string;
  task_id: string;
  thread_id: string;
  turn_id: string;
  status: string;
  execution_generation: number;
  cancel_generation: number;
}
export type PublicOriaCoreGroupRetryInput = PublicOriaCoreGroupTaskInput;
export interface PublicOriaCoreGroupRetryResult {
  retried: boolean;
  task: PublicOriaCoreGroupTaskReceipt;
}
export type PublicOriaCoreGroupDiscardInput = PublicOriaCoreGroupTaskInput;
export interface PublicOriaCoreGroupDiscardResult {
  discarded: boolean;
  task: PublicOriaCoreGroupTaskReceipt;
}
export interface PublicOriaCoreGroupApproveInput extends PublicOriaCoreGroupTaskInput {
  choice: 'once' | 'deny';
  request_id: string;
}
export interface PublicOriaCoreGroupApproveResult {
  approved: boolean;
  result: PublicOriaCoreGroupJsonObject;
}
export interface PublicOriaCoreGroupAttachment {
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
export interface PublicOriaCoreGroupAttachmentUploadInput extends PublicOriaCoreGroupRoomInput {
  upload_id: string;
  kind: 'image' | 'pdf' | 'file';
  name: string;
  mime: string;
  data_base64: string;
}
export type PublicOriaCoreGroupAttachmentUploadResult = PublicOriaCoreGroupAttachment;
export interface PublicOriaCoreGroupAttachmentDownloadInput extends PublicOriaCoreGroupRoomInput {
  event_id: string;
  attachment_id: string;
}
export interface PublicOriaCoreGroupAttachmentDownloadResult extends PublicOriaCoreGroupAttachment {
  data_base64: string;
}
export interface PublicOriaCoreGroupApi {
  getGroupCapabilities(): Promise<PublicOriaCoreGroupCapabilities>;
  listGroups(input?: PublicOriaCoreGroupListInput): Promise<PublicOriaCoreGroupListResult>;
  createGroup(input: PublicOriaCoreGroupCreateInput): Promise<PublicOriaCoreGroupCreateResult>;
  getGroupState(input: PublicOriaCoreGroupStateInput): Promise<PublicOriaCoreGroupStateResult>;
  getGroupLog(input: PublicOriaCoreGroupLogInput): Promise<PublicOriaCoreGroupLogResult>;
  renameGroup(input: PublicOriaCoreGroupRenameInput): Promise<PublicOriaCoreGroupRenameResult>;
  updateGroupMembers(
    input: PublicOriaCoreGroupMembersUpdateInput
  ): Promise<PublicOriaCoreGroupRenameResult>;
  updateGroupContext(
    input: PublicOriaCoreGroupContextInput
  ): Promise<PublicOriaCoreGroupContextResult>;
  disbandGroup(input: PublicOriaCoreGroupDisbandInput): Promise<PublicOriaCoreGroupDisbandResult>;
  sendGroupMessage(input: PublicOriaCoreGroupSendInput): Promise<PublicOriaCoreGroupSendResult>;
  stopGroup(input: PublicOriaCoreGroupStopInput): Promise<PublicOriaCoreGroupStopResult>;
  retryGroupTask(input: PublicOriaCoreGroupRetryInput): Promise<PublicOriaCoreGroupRetryResult>;
  discardGroupTask(
    input: PublicOriaCoreGroupDiscardInput
  ): Promise<PublicOriaCoreGroupDiscardResult>;
  approveGroupTask(
    input: PublicOriaCoreGroupApproveInput
  ): Promise<PublicOriaCoreGroupApproveResult>;
  uploadGroupAttachment(
    input: PublicOriaCoreGroupAttachmentUploadInput
  ): Promise<PublicOriaCoreGroupAttachmentUploadResult>;
  downloadGroupAttachment(
    input: PublicOriaCoreGroupAttachmentDownloadInput
  ): Promise<PublicOriaCoreGroupAttachmentDownloadResult>;
}

declare global {
  interface ElectronAPI {
    oriaCoreRuntime: ElectronAPI['oriaCore'];
    oriaCore: PublicOriaCoreGroupApi & {
      /** Absent on pre-negotiation preload bundles. */
      getIpcProtocol?: () => Promise<OriaCoreIpcProtocol>;
      getAuthority: () => Promise<'oriaCore' | 'legacy-dev'>;
      getStatus: () => Promise<PublicOriaCoreRuntimeStatus>;
      revalidateConnection: () => Promise<PublicOriaCoreConnectionRevalidateResult>;
      getCrashForensics: (input?: { limit?: number }) => Promise<PublicOriaCoreCrashReport[]>;
      rewriteComposerPrompt: (input: {
        sessionId?: string;
        profile?: string | null;
        mainModel?: { provider: string; model: string };
        preferMainModel?: true;
        requestId: string;
        input: string;
        language: string;
        workspaceName?: string;
        gitBranch?: string;
        recentTurns?: Array<{ role: string; summary: string }>;
        botRole?: string;
        attachments?: string[];
      }) => Promise<{ suggestion: string | null; error?: string }>;
      cancelComposerRewrite: (input: {
        sessionId?: string;
        profile?: string | null;
        requestId: string;
      }) => Promise<void>;
      listModelOptions: (input: {
        profile: string | null;
        sessionId?: string;
        includeUnconfigured?: boolean;
        refresh?: boolean;
        explicitOnly?: boolean;
      }) => Promise<PublicOriaCoreModelCatalog>;
      listAdvancedModelSettings: (input: {
        profile: string | null;
      }) => Promise<PublicOriaCoreAdvancedModelSettings>;
      getAdvancedModelSettings?: (input: {
        profile: string | null;
      }) => Promise<PublicOriaCoreAdvancedModelSettings>;
      saveAuxiliaryModel?: (input: {
        profile: string | null;
        task: string;
        provider: string | null;
        model: string | null;
      }) => Promise<void>;
      getFallbackModels: (input: {
        profile: string | null;
      }) => Promise<Array<{ provider: string; model: string }>>;
      setFallbackModels: (input: {
        profile: string | null;
        models: Array<{ provider: string; model: string }>;
      }) => Promise<void>;
      setAuxiliaryModel: (input: {
        profile: string | null;
        task: string;
        provider: string | null;
        model: string | null;
      }) => Promise<void>;
      setModel: (input: PublicOriaCoreSetModelInput) => Promise<PublicOriaCoreSetModelResult>;
      setSessionModelCapability: (
        input: PublicOriaCoreSessionModelCapabilityInput
      ) => Promise<PublicOriaCoreSessionModelCapabilityResult>;
      saveModelProviderKey: (input: {
        profile: string | null;
        provider: string;
        apiKey: string;
      }) => Promise<void>;
      disconnectModelProvider: (input: PublicOriaCoreProviderTarget) => Promise<void>;
      startModelProviderAuth: (
        input: PublicOriaCoreProviderTarget
      ) => Promise<PublicOriaCoreModelAuthAttempt>;
      getModelProviderAuthStatus: (
        input: PublicOriaCoreProviderTarget & { attemptId: string }
      ) => Promise<PublicOriaCoreModelAuthStatus>;
      completeModelProviderAuth: (
        input: PublicOriaCoreProviderTarget & { attemptId: string; authorizationCode: string }
      ) => Promise<PublicOriaCoreModelAuthStatus>;
      cancelModelProviderAuth: (
        input: PublicOriaCoreProviderTarget & { attemptId: string }
      ) => Promise<void>;
      testModelProvider: (
        input: PublicOriaCoreProviderConnectionTestInput
      ) => Promise<PublicOriaCoreProviderConnectionTestResult>;
      testCustomModelProvider: (
        input: PublicOriaCoreCustomProviderMutation
      ) => Promise<PublicOriaCoreConnectionTestResult>;
      upsertCustomModelProvider: (
        input: PublicOriaCoreCustomProviderMutation
      ) => Promise<PublicOriaCoreModelProvider>;
      preflightDeleteCustomModelProvider: (
        input: PublicOriaCoreProviderTarget
      ) => Promise<PublicOriaCoreProviderDeleteImpact>;
      deleteCustomModelProvider: (input: PublicOriaCoreProviderDeleteRequest) => Promise<void>;
      preflightCopyProfileModels: (
        input: PublicOriaCoreProfileCopyTarget
      ) => Promise<PublicOriaCoreProfileCopyResult>;
      copyProfileModels: (
        input: PublicOriaCoreProfileCopyTarget
      ) => Promise<PublicOriaCoreProfileCopyResult>;
      repairSessionModelIdentity: (
        input: PublicOriaCoreSessionModelRepairRequest
      ) => Promise<PublicOriaCoreSessionModelRepairResult>;
      listSessions: (options?: {
        archived?: 'exclude' | 'only' | 'include';
        /** Omit for the aggregate catalog, null for just the default profile. */
        profile?: string | null;
      }) => Promise<PublicOriaCoreSessionSummary[]>;
      listProfiles: () => Promise<string[]>;
      getProfileContext: () => Promise<PublicOriaCoreProfileContextState>;
      setActiveProfile: (input: {
        profile: string | null;
      }) => Promise<PublicOriaCoreProfileContextState>;
      getProfileCatalog: () => Promise<PublicOriaCoreProfileCatalogState>;
      describeProfile: (input: {
        profile: string | null;
      }) => Promise<PublicOriaCoreProfileDescription>;
      configureProfile: (
        input: PublicOriaCoreProfileConfigureInput
      ) => Promise<PublicOriaCoreProfileConfigureResult>;
      messagingOnboarding?: (input: {
        profile: string | null;
        platformId: 'telegram' | 'weixin' | 'whatsapp' | 'feishu' | 'dingtalk' | 'wecom' | 'qqbot';
        action: 'start' | 'status' | 'apply' | 'cancel' | 'open';
        attempt: string;
      }) => Promise<{
        attempt: string;
        status:
          | 'starting'
          | 'waiting'
          | 'scanned'
          | 'ready'
          | 'saved'
          | 'failed'
          | 'bridge_missing'
          | 'expired'
          | 'cancelled';
        expiresAt: number;
        qr: string;
        identity: string;
      }>;
      listMessagingPlatforms: (input: {
        profile: string | null;
      }) => Promise<PublicOriaCoreMessagingCatalog>;
      updateMessagingPlatform: (
        input: PublicOriaCoreMessagingUpdateInput
      ) => Promise<PublicOriaCoreMessagingMutationReceipt>;
      restartMessagingPlatform: (
        input: PublicOriaCoreMessagingRestartInput
      ) => Promise<PublicOriaCoreMessagingMutationReceipt>;
      testMessagingPlatform: (input: {
        profile: string | null;
        platformId: string;
      }) => Promise<PublicOriaCoreMessagingTestReceipt>;
      listMessagingPairings: (input: {
        profile: string | null;
      }) => Promise<PublicOriaCoreMessagingPairingCatalog>;
      approveMessagingPairing: (
        input: PublicOriaCorePairingRequest
      ) => Promise<PublicOriaCorePairingApprovalReceipt>;
      revokeMessagingPairing: (
        input: PublicOriaCorePairingRequest
      ) => Promise<PublicOriaCorePairingRevokeReceipt>;
      createProfile: (input: {
        name: string;
        cloneSource?: { kind: 'none' } | { kind: 'profile'; profile: string | null };
        description?: string;
        soul?: string;
        model?: string;
        provider?: string;
      }) => Promise<PublicOriaCoreProfileCatalogEntry>;
      renameProfile: (input: {
        profile: string;
        newName: string;
      }) => Promise<PublicOriaCoreProfileCatalogEntry>;
      deleteProfile: (input: { profile: string }) => Promise<{ deletedProfile: string }>;
      getProfileSoul: (input: {
        profile: string | null;
      }) => Promise<{ content: string; exists: boolean }>;
      setProfileSoul: (input: { profile: string | null; content: string }) => Promise<{ ok: true }>;
      importProfile: () => Promise<{
        cancelled: boolean;
        profile: PublicOriaCoreProfileCatalogEntry | null;
      }>;
      exportProfile: (input: {
        profile: string | null;
      }) => Promise<{ cancelled: boolean; filePath: string | null }>;
      listProjects: (profile?: string | null) => Promise<PublicOriaCoreProjectSummary[]>;
      upsertProjectPath: (input: {
        path: string;
        profile: string | null;
        name?: string;
      }) => Promise<PublicOriaCoreProjectRef>;
      renameProject: (
        input: PublicOriaCoreProjectRef & { name: string }
      ) => Promise<PublicOriaCoreProjectRef>;
      removeProject: (ref: PublicOriaCoreProjectRef) => Promise<void>;
      resolveProject: (ref: PublicOriaCoreProjectRef) => Promise<PublicOriaCoreResolvedProject>;
      reassignSessionWorkspace: (
        input: PublicOriaCoreSessionWorkspaceReassignmentInput
      ) => Promise<PublicOriaCoreSessionWorkspaceReassignmentResult>;
      openProjectFolder: (
        ref: PublicOriaCoreProjectRef
      ) => Promise<{ ok: boolean; error?: string }>;
      createSession: (
        input: PublicOriaCoreSessionCreateInput
      ) => Promise<PublicOriaCoreSessionCreateResult>;
      branchSession: (
        sessionId: string,
        anchorRowId?: number
      ) => Promise<PublicOriaCoreSessionCreateResult>;
      activateSession: (sessionId: string) => Promise<void | { running: boolean }>;
      activateWorkspace: (sessionId: string) => Promise<{ ok: true; cwd: string }>;
      resolvePreviewTarget: (input: {
        sessionId: string;
        target: string;
        preferBrowser?: boolean;
      }) => Promise<PublicOriaCoreResolvedPreviewTarget | null>;
      readWorkspaceChanges: (sessionId: string) => Promise<PublicOriaCoreWorkspaceChanges>;
      readWorkspaceFileDiff: (input: {
        sessionId: string;
        filePath: string;
      }) => Promise<PublicOriaCoreWorkspaceFileDiff>;
      getHistory: (sessionId: string) => Promise<PublicOriaCoreHistoryMessage[]>;
      getHistoryWindow?: (input: { sessionId: string; beforeRowId?: number }) => Promise<{
        messages: PublicOriaCoreHistoryMessage[];
        previousCursor: number | null;
      }>;
      prefetchHistoryWindow?: (input: { sessionId: string }) => Promise<{
        messages: PublicOriaCoreHistoryMessage[];
        previousCursor: number | null;
      }>;
      getHistoryTimeline?: (input: { sessionId: string; afterRowId: number }) => Promise<{
        entries: Array<{ rowId: number; preview: string; timestamp: string }>;
        nextCursor: number | null;
      }>;
      getAnchoredHistory?: (input: { sessionId: string; rowId: number }) => Promise<{
        messages: PublicOriaCoreHistoryMessage[];
        hasOlder: boolean;
        hasNewer: boolean;
      }>;
      resolveUnknownPrompt?: (input: {
        sessionId: string;
        submissionId: string;
        admissionId: string;
      }) => Promise<{ outcome: string }>;
      getPromptReceipt?: (input: { sessionId: string; submissionId?: string }) => Promise<{
        canResolve?: true;
        submissionId: string;
        admissionId?: string;
        status: 'queued' | 'started' | 'terminal' | 'unknown' | 'absent';
        outcome?: string;
      } | null>;
      submitPrompt: (input: {
        sessionId: string;
        submissionId?: string;
        text: string;
        attachmentIds?: string[];
        workbenchContext?: true;
        engineeringStrictMode?: true;
      }) => Promise<{ accepted: true }>;
      reviewJsonDraft?: (
        input: import('../../electron/shared/rpe-json-review').JsonReviewRequest
      ) => Promise<import('../../electron/shared/rpe-json-review').JsonReviewReply>;
      getScopedJsonRecovery?: (
        sessionId: string
      ) => Promise<import('../../electron/shared/rpe-workflow').RpeScopedJsonRecoveryOffer | null>;
      continueScopedJsonRecovery?: (
        input: import('../../electron/shared/rpe-workflow').RpeScopedJsonRecoveryRef
      ) => Promise<import('../../electron/shared/rpe-workflow').RpeScopedJsonRecoveryResult>;
      discardScopedJsonRecovery?: (
        input: import('../../electron/shared/rpe-workflow').RpeScopedJsonRecoveryDiscard
      ) => Promise<boolean>;
      getGoalStatus: (input: { sessionId: string }) => Promise<PublicOriaCoreGoalCommandReceipt>;
      setGoal: (input: {
        sessionId: string;
        objective: string;
      }) => Promise<PublicOriaCoreGoalSetReceipt>;
      draftGoal: (input: {
        sessionId: string;
        objective: string;
      }) => Promise<PublicOriaCoreGoalSetReceipt>;
      pauseGoal: (input: { sessionId: string }) => Promise<PublicOriaCoreGoalCommandReceipt>;
      resumeGoal: (input: { sessionId: string }) => Promise<PublicOriaCoreGoalCommandReceipt>;
      clearGoal: (input: { sessionId: string }) => Promise<PublicOriaCoreGoalCommandReceipt>;
      getPermissionMode: (input: {
        sessionId: string;
      }) => Promise<PublicOriaCorePermissionModeState>;
      setPermissionMode: (input: {
        sessionId: string;
        modeId: PublicOriaCorePermissionModeId;
        executionPolicy?: 'strict' | 'balanced' | 'trusted' | 'full-auto';
        botLease?:
          { mode: 'ttl'; expiresAt: number } | { mode: 'until-task-end'; grantedAt: number };
        botSubmissionId?: string;
      }) => Promise<PublicOriaCorePermissionModeState>;
      listTurnQueue: (
        sessionId: string
      ) => Promise<PublicOriaCoreTurnQueueResult<PublicOriaCoreTurnQueueSnapshot>>;
      enqueueTurn: (
        input: PublicOriaCoreTurnQueueRevisionInput & { text: string; idempotencyKey: string }
      ) => Promise<PublicOriaCoreTurnQueueResult<PublicOriaCoreTurnQueueSnapshot>>;
      editQueuedTurn: (
        input: PublicOriaCoreTurnQueueItemInput & { text: string }
      ) => Promise<PublicOriaCoreTurnQueueResult<PublicOriaCoreTurnQueueSnapshot>>;
      moveQueuedTurn: (
        input: PublicOriaCoreTurnQueueItemInput & { direction: 'up' | 'down' }
      ) => Promise<PublicOriaCoreTurnQueueResult<PublicOriaCoreTurnQueueSnapshot>>;
      removeQueuedTurn: (
        input: PublicOriaCoreTurnQueueItemInput
      ) => Promise<PublicOriaCoreTurnQueueResult<PublicOriaCoreTurnQueueSnapshot>>;
      sendQueuedTurnNow: (
        input: PublicOriaCoreTurnQueueItemInput
      ) => Promise<PublicOriaCoreTurnQueueResult<PublicOriaCoreTurnQueueSnapshot>>;
      pauseTurnQueue: (
        input: PublicOriaCoreTurnQueueRevisionInput
      ) => Promise<PublicOriaCoreTurnQueueResult<PublicOriaCoreTurnQueueSnapshot>>;
      resumeTurnQueue: (
        input: PublicOriaCoreTurnQueueRevisionInput
      ) => Promise<PublicOriaCoreTurnQueueResult<PublicOriaCoreTurnQueueSnapshot>>;
      interrupt: (sessionId: string) => Promise<PublicOriaCoreTurnControlReceipt>;
      steer: (input: {
        sessionId: string;
        text: string;
      }) => Promise<PublicOriaCoreTurnControlReceipt>;
      respond: (input: PublicOriaCorePromptResponse) => Promise<void>;
      listApprovals: (sessionId: string) => Promise<PublicOriaCoreApprovalRecord[]>;
      respondApproval: (input: {
        sessionId: string;
        approvalId: string;
        choice: PublicOriaCoreApprovalChoice;
      }) => Promise<PublicOriaCoreApprovalResolution>;
      respondDesktopRead: (input: PublicOriaCoreDesktopReadResponse) => Promise<void>;
      readWindowBelow: () => Promise<PublicWindowBelowResult | PublicWindowBelowUnavailable | null>;
      closeSession: (sessionId: string) => Promise<void>;
      setSessionArchived: (sessionId: string, archived: boolean) => Promise<void>;
      updateSessionMetadata: (
        sessionId: string,
        patch: { title?: string; pinned?: boolean }
      ) => Promise<void>;
      exportSession: (
        sessionId: string
      ) => Promise<{ cancelled: boolean; filePath: string | null; error?: string }>;
      searchSemanticArchives: (input: { query: string; sessionIds: string[] }) => Promise<{
        matchedSessionIds: string[];
        failed: Array<{ profile: string | null; sessionIds: string[]; error: string }>;
      }>;
      exportArchivedConversations: (sessionIds: string[]) => Promise<{
        cancelled: boolean;
        filePath: string | null;
        succeededIds: string[];
        failed: Array<{ sessionId: string; error: string }>;
      }>;
      deleteSession: (sessionId: string) => Promise<void>;
      createSemanticArchive: (sessionId: string) => Promise<{
        operationId: string;
        state: 'preview';
        preview: PublicOriaCoreSemanticArchivePreview;
        warnings: Array<{ kind: string; message: string }>;
      }>;
      getSemanticArchive: (input: {
        sessionId?: string;
        previewToken?: string;
      }) => Promise<PublicOriaCoreSemanticArchiveGetResult>;
      commitSemanticArchive: (
        previewToken: string
      ) => Promise<PublicOriaCoreSemanticArchiveGetResult>;
      cancelSemanticArchive: (input: {
        sessionId?: string;
        previewToken?: string;
      }) => Promise<void>;
      retainSemanticArchiveSource: (
        sessionId: string,
        retain: boolean
      ) => Promise<PublicOriaCoreSemanticArchiveRecord>;
      purgeSemanticArchiveSource: (sessionId: string) => Promise<Record<string, unknown>>;
      purgeDueSemanticArchives: (batchSize?: number) => Promise<Record<string, unknown>>;
      exportSemanticArchiveSource: (sessionId: string) => Promise<{
        cancelled: boolean;
        filePath: string | null;
        error?: string;
      }>;
      continueFromSemanticArchive: (sessionId: string) => Promise<{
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
      }>;
      prepareProfileHandoff: (input: {
        sourceSessionId: string;
        targetProfile: string | null;
        goal?: string;
        attachmentIds: string[];
      }) => Promise<PublicOriaCoreProfileHandoffPreview>;
      cancelProfileHandoff: (input: { previewToken: string }) => Promise<void>;
      commitProfileHandoff: (input: { previewToken: string }) => Promise<{
        sessionId: string;
        storedSessionId: string;
        profile: string | null;
        workflowId: string;
        handoffId: string;
      }>;
      listProfileHandoffWorkflows: () => Promise<PublicOriaCoreProfileHandoffCatalog>;
      reconcileProfileHandoffs: () => Promise<PublicOriaCoreProfileHandoffReconcileResult>;
      renameProfileHandoffWorkflow: (input: { workflowId: string; title: string }) => Promise<void>;
      archiveProfileHandoffWorkflow: (input: {
        workflowId: string;
        archived: boolean;
      }) => Promise<void>;
      recordProfileHandoffTombstone: (input: {
        sessionId: string;
      }) => Promise<PublicOriaCoreProfileHandoffTombstone>;
      listHubSkills: (
        input: PublicOriaCoreCapabilityHubProfileInput
      ) => Promise<PublicOriaCoreSkillSummary[]>;
      getHubSkillDetail: (
        input: PublicOriaCoreCapabilityHubDetailInput
      ) => Promise<PublicOriaCoreSkillDetail>;
      listHubCronJobs: (
        input: PublicOriaCoreCapabilityHubProfileInput
      ) => Promise<PublicOriaCoreCronJob[]>;
      getHubCronJob: (
        input: PublicOriaCoreCapabilityHubDetailInput
      ) => Promise<PublicOriaCoreCronJob>;
      getHubMcpCatalog: (
        input: PublicOriaCoreCapabilityHubProfileInput
      ) => Promise<PublicOriaCoreMcpCatalogState>;
      getHubMemoryStatus: (
        input: PublicOriaCoreCapabilityHubProfileInput
      ) => Promise<PublicOriaCoreMemoryStatus>;
      getHubMemoryProviderConfig: (
        input: PublicOriaCoreCapabilityHubDetailInput
      ) => Promise<PublicOriaCoreMemoryProviderConfig>;
      listWebhooks: (
        input: PublicOriaCoreCapabilityHubProfileInput
      ) => Promise<PublicOriaCoreWebhooksCatalog>;
      getWebhookDetail: (
        input: PublicOriaCoreCapabilityHubDetailInput
      ) => Promise<PublicOriaCoreWebhookRoute>;
      getKanbanBoard: (input: PublicOriaCoreKanbanBoardInput) => Promise<PublicOriaCoreKanbanBoard>;
      listKanbanBoards: () => Promise<PublicOriaCoreKanbanBoardsResponse>;
      getKanbanStats: (input: PublicOriaCoreKanbanBoardInput) => Promise<PublicOriaCoreKanbanStats>;
      getAchievements: () => Promise<PublicOriaCoreAchievementsState>;
      getAchievementScanStatus: () => Promise<PublicOriaCoreAchievementScanStatus>;
      getAchievementRecentUnlocks: () => Promise<PublicOriaCoreAchievement[]>;
      rescanAchievements: () => Promise<PublicOriaCoreAchievementsState>;
      listEnvVars: (
        input: PublicOriaCoreCapabilityHubProfileInput
      ) => Promise<Record<string, PublicOriaCoreEnvVarInfo>>;
      setEnvVar: (input: {
        profile: string | null;
        key: string;
        value: string;
      }) => Promise<{ ok: boolean }>;
      deleteEnvVar: (input: { profile: string | null; key: string }) => Promise<{ ok: boolean }>;
      revealEnvVar: (input: {
        profile: string | null;
        key: string;
      }) => Promise<{ key: string; value: string }>;
      startHubOp: (input: { action: PublicOriaCoreOpsAction }) => Promise<PublicOriaCoreOpsStatus>;
      getHubOpStatus: (input: {
        action: PublicOriaCoreOpsAction;
        lines?: number;
      }) => Promise<PublicOriaCoreOpsStatus>;
      getHubUsageAnalytics: (input: {
        profile: string | null;
        days: number;
      }) => Promise<PublicOriaCoreUsageAnalytics>;
      listSlashCommands: (
        input: PublicOriaCoreCapabilityHubProfileInput
      ) => Promise<PublicOriaCoreSlashCommandCatalog>;
      listWorkspaceFiles: (input: {
        sessionId: string;
        prefix: string;
      }) => Promise<PublicOriaCoreWorkspaceFileEntry[]>;
      toggleHubSkill: (
        input: PublicOriaCoreSkillHubToggleInput
      ) => Promise<{ ok: boolean; name: string; enabled: boolean }>;
      deleteLocalSkill: (
        input: PublicOriaCoreCapabilityHubDetailInput
      ) => Promise<{ ok: boolean; message: string }>;
      localizeSkillDescriptions: (
        input: PublicOriaCoreSkillDescriptionLocalizationInput
      ) => Promise<Record<string, string>>;
      listHubSkillSources: (
        input: PublicOriaCoreCapabilityHubProfileInput
      ) => Promise<PublicOriaCoreSkillHubSources>;
      searchSkillsHub: (
        input: PublicOriaCoreSkillHubSearchInput
      ) => Promise<PublicOriaCoreSkillHubSearch>;
      previewSkillHub: (
        input: PublicOriaCoreSkillHubIdentifierInput
      ) => Promise<PublicOriaCoreSkillHubPreview>;
      scanSkillHub: (
        input: PublicOriaCoreSkillHubIdentifierInput
      ) => Promise<PublicOriaCoreSkillHubScanResult>;
      installSkillFromHub: (
        input: PublicOriaCoreSkillHubIdentifierInput
      ) => Promise<PublicOriaCoreHubAction>;
      uninstallSkillFromHub: (
        input: PublicOriaCoreCapabilityHubDetailInput
      ) => Promise<PublicOriaCoreHubAction>;
      updateSkillsFromHub: (
        input: PublicOriaCoreCapabilityHubProfileInput
      ) => Promise<PublicOriaCoreHubAction>;
      getCronDeliveryTargets: (
        input: PublicOriaCoreCapabilityHubProfileInput
      ) => Promise<PublicOriaCoreCronDeliveryTarget[]>;
      createHubCronJob: (input: PublicOriaCoreHubCronCreateInput) => Promise<PublicOriaCoreCronJob>;
      updateHubCronJob: (input: PublicOriaCoreHubCronUpdateInput) => Promise<PublicOriaCoreCronJob>;
      pauseHubCronJob: (input: PublicOriaCoreHubCronIdInput) => Promise<PublicOriaCoreCronJob>;
      resumeHubCronJob: (input: PublicOriaCoreHubCronIdInput) => Promise<PublicOriaCoreCronJob>;
      triggerHubCronJob: (input: PublicOriaCoreHubCronIdInput) => Promise<PublicOriaCoreCronJob>;
      runOncePausedHubCronJob: (
        input: PublicOriaCoreHubCronIdInput
      ) => Promise<PublicOriaCoreCronJob>;
      redeliverHubCronJob: (
        input: PublicOriaCoreHubCronRedeliverInput
      ) => Promise<PublicOriaCoreCronJob>;
      deleteHubCronJob: (input: PublicOriaCoreHubCronIdInput) => Promise<{ ok: boolean }>;
      getAutomationBlueprints: (
        input: PublicOriaCoreCapabilityHubProfileInput
      ) => Promise<PublicOriaCoreAutomationBlueprints>;
      instantiateAutomationBlueprint: (
        input: PublicOriaCoreHubAutomationInstantiateInput
      ) => Promise<PublicOriaCoreCronJob>;
      addHubMcpServer: (
        input: PublicOriaCoreCapabilityHubDetailInput & {
          command?: string;
          args?: string[];
          url?: string;
          env?: Record<string, string>;
          auth?: 'header';
          bearer_token?: string;
        }
      ) => Promise<void>;
      removeHubMcpServer: (
        input: PublicOriaCoreCapabilityHubDetailInput
      ) => Promise<{ ok: boolean }>;
      testMcpServer: (
        input: PublicOriaCoreCapabilityHubDetailInput
      ) => Promise<PublicOriaCoreMcpTestResult>;
      setMcpServerEnabled: (
        input: PublicOriaCoreSkillHubToggleInput
      ) => Promise<{ ok: boolean; name: string; enabled: boolean }>;
      installHubMcpEntry: (
        input: PublicOriaCoreHubMcpInstallInput
      ) => Promise<PublicOriaCoreMcpCatalogInstallResult>;
      authMcpServer: (
        input: PublicOriaCoreCapabilityHubDetailInput
      ) => Promise<PublicOriaCoreMcpOAuthFlow>;
      getMcpOAuthFlow: (
        input: PublicOriaCoreHubMcpOAuthFlowInput
      ) => Promise<PublicOriaCoreMcpOAuthFlow>;
      resetHubMemory: (input: {
        profile: string | null;
        target: 'all' | 'memory' | 'user';
      }) => Promise<{ ok: boolean; deleted: string[] }>;
      startMemoryProviderOAuth: (
        input: PublicOriaCoreMemoryProviderOAuthInput
      ) => Promise<PublicOriaCoreMemoryProviderOAuthStatus>;
      getMemoryProviderOAuthStatus: (
        input: PublicOriaCoreMemoryProviderOAuthInput
      ) => Promise<PublicOriaCoreMemoryProviderOAuthStatus>;
      enableHubWebhooks: (
        input: PublicOriaCoreCapabilityHubProfileInput
      ) => Promise<PublicOriaCoreWebhookEnableResponse>;
      createHubWebhook: (
        input: PublicOriaCoreWebhookCreateInput
      ) => Promise<PublicOriaCoreWebhookCreateResponse>;
      deleteHubWebhook: (input: PublicOriaCoreCapabilityHubDetailInput) => Promise<{ ok: boolean }>;
      setHubWebhookEnabled: (
        input: PublicOriaCoreWebhookEnabledInput
      ) => Promise<{ ok: boolean; name: string; enabled: boolean }>;
      getCuratorStatus: (
        input: PublicOriaCoreCapabilityHubProfileInput
      ) => Promise<PublicOriaCoreCuratorStatus>;
      setCuratorPaused: (
        input: PublicOriaCoreCuratorPausedInput
      ) => Promise<{ ok: boolean; paused: boolean }>;
      runCurator: (
        input: PublicOriaCoreCapabilityHubProfileInput
      ) => Promise<PublicOriaCoreHubAction>;
      getHubActionStatus: (
        input: PublicOriaCoreHubActionStatusInput
      ) => Promise<PublicOriaCoreHubActionStatus>;
      restartOriaCoreGateway: () => Promise<PublicOriaCoreHubAction>;
      getTerminalBackends: (
        input: PublicOriaCoreCapabilityHubProfileInput
      ) => Promise<PublicOriaCoreTerminalBackendState>;
      selectTerminalBackend: (
        input: PublicOriaCoreTerminalBackendSelectInput
      ) => Promise<PublicOriaCoreTerminalBackendSelectResult>;
      listToolsets: (
        input: PublicOriaCoreCapabilityHubProfileInput
      ) => Promise<PublicOriaCoreToolset[]>;
      setToolsetEnabled: (
        input: PublicOriaCoreToolsetToggleInput
      ) => Promise<PublicOriaCoreToolsetToggleResult>;
      getToolsetConfig: (
        input: PublicOriaCoreToolsetNameInput
      ) => Promise<PublicOriaCoreToolsetConfig>;
      selectToolsetProvider: (
        input: PublicOriaCoreToolsetProviderSelectInput
      ) => Promise<PublicOriaCoreToolsetProviderSelectResult>;
      getToolsetModels: (
        input: PublicOriaCoreToolsetModelsInput
      ) => Promise<PublicOriaCoreToolsetModels>;
      selectToolsetModel: (
        input: PublicOriaCoreToolsetModelSelectInput
      ) => Promise<PublicOriaCoreToolsetModelSelectResult>;
      getWorkspaceConfig: (
        input: PublicOriaCoreWorkspaceConfigInput
      ) => Promise<PublicOriaCoreWorkspaceConfig>;
      saveWorkspaceConfig: (
        input: PublicOriaCoreWorkspaceConfigSaveInput
      ) => Promise<PublicOriaCoreWorkspaceConfigSaveResult>;
      getChatConfig: (input: PublicOriaCoreChatConfigInput) => Promise<PublicOriaCoreChatConfig>;
      saveChatConfig: (
        input: PublicOriaCoreChatConfigSaveInput
      ) => Promise<PublicOriaCoreChatConfigSaveResult>;
      getSafetyConfig: (
        input: PublicOriaCoreSafetyConfigInput
      ) => Promise<PublicOriaCoreSafetyConfig>;
      saveSafetyConfig: (
        input: PublicOriaCoreSafetyConfigSaveInput
      ) => Promise<PublicOriaCoreSafetyConfigSaveResult>;
      getMemoryConfig: (
        input: PublicOriaCoreMemoryConfigInput
      ) => Promise<PublicOriaCoreMemoryConfig>;
      saveMemoryConfig: (
        input: PublicOriaCoreMemoryConfigSaveInput
      ) => Promise<PublicOriaCoreMemoryConfigSaveResult>;
      getAdvancedConfig: (
        input: PublicOriaCoreAdvancedConfigInput
      ) => Promise<PublicOriaCoreAdvancedConfig>;
      saveAdvancedConfig: (
        input: PublicOriaCoreAdvancedConfigSaveInput
      ) => Promise<PublicOriaCoreAdvancedConfigSaveResult>;
      getStarmapGraph: (
        input: PublicOriaCoreStarmapGraphInput
      ) => Promise<PublicOriaCoreStarmapGraphResult>;
      onEvent: (listener: (event: PublicOriaCoreHostEvent) => void) => () => void;
      onStatus: (listener: (status: PublicOriaCoreRuntimeStatus) => void) => () => void;
      onStatusChanged: (listener: (status: PublicOriaCoreRuntimeStatus) => void) => () => void;
      onProfilesChanged: (
        listener: (event: PublicOriaCoreProfilesChangedEvent) => void
      ) => () => void;
    };
  }
}

export {};
