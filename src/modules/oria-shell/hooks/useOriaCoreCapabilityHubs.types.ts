/**
 * Capability-hub 纯类型与常量（从 useOriaCoreCapabilityHubs.ts 提取，B4 拆分）。
 *
 * 只承载类型定义、模块常量与 controller 接口 —— 不含 React hook 实现或
 * 运行时逻辑。`ElectronAPI` 为全局环境类型（src/types/*.d.ts）。
 */

/**
 * Capability-hub inventory controller.
 *
 * Backed by the hermes-runtime REST sidecar: each hub's list + detail calls
 * map 1:1 onto window.electronAPI.oriaCore.* methods, and the mutation surface
 * (skills hub + webhooks) exposes fail-closed write paths for the panels.
 */

export type OriaCoreCapabilityHubKey =
  | 'skills'
  | 'cron'
  | 'mcp'
  | 'memory'
  | 'webhooks'
  | 'kanban'
  | 'achievements'
  | 'artifacts'
  | 'ops'
  | 'usage';

export type HubApi = ElectronAPI['oriaCore'];
export type HubSkillSummary = Awaited<ReturnType<HubApi['listHubSkills']>>[number];
export type HubCronJob = Awaited<ReturnType<HubApi['listHubCronJobs']>>[number];
export type HubMcpCatalogState = Awaited<ReturnType<HubApi['getHubMcpCatalog']>>;
export type HubMemoryStatus = Awaited<ReturnType<HubApi['getHubMemoryStatus']>>;
export type HubWebhooksCatalog = Awaited<ReturnType<HubApi['listWebhooks']>>;
export type HubSkillSources = Awaited<ReturnType<HubApi['listHubSkillSources']>>;
export type HubSkillSearch = Awaited<ReturnType<HubApi['searchSkillsHub']>>;
export type HubSkillPreview = Awaited<ReturnType<HubApi['previewSkillHub']>>;
export type HubSkillScan = Awaited<ReturnType<HubApi['scanSkillHub']>>;
export type HubSkillActionReceipt = Awaited<ReturnType<HubApi['installSkillFromHub']>>;
export type HubActionStatus = Awaited<ReturnType<HubApi['getHubActionStatus']>>;
export type WebhookEnableResult = Awaited<ReturnType<HubApi['enableHubWebhooks']>>;
export type WebhookCreateResult = Awaited<ReturnType<HubApi['createHubWebhook']>>;
export type WebhookCreatePayload = Parameters<HubApi['createHubWebhook']>[0]['payload'];
export type HubCronDeliveryTarget = Awaited<ReturnType<HubApi['getCronDeliveryTargets']>>[number];
export type HubAutomationBlueprint = Awaited<
  ReturnType<HubApi['getAutomationBlueprints']>
>['blueprints'][number];
export type HubAutomationBlueprintField = HubAutomationBlueprint['fields'][number];
export type HubCronJobCreatePayload = Parameters<HubApi['createHubCronJob']>[0]['payload'];
export type HubCronJobUpdates = Parameters<HubApi['updateHubCronJob']>[0]['updates'];
export type HubMcpTestResult = Awaited<ReturnType<HubApi['testMcpServer']>>;
export type HubMcpCatalogInstallResult = Awaited<ReturnType<HubApi['installHubMcpEntry']>>;
export type HubMcpOAuthFlow = Awaited<ReturnType<HubApi['authMcpServer']>>;
export type HubMemoryOAuthStatus = Awaited<ReturnType<HubApi['startMemoryProviderOAuth']>>;
export type HubCuratorStatus = Awaited<ReturnType<HubApi['getCuratorStatus']>>;
export type HubMemoryProviderField = Awaited<
  ReturnType<HubApi['getHubMemoryProviderConfig']>
>['fields'][number];
export type HubUsageAnalytics = Awaited<ReturnType<HubApi['getHubUsageAnalytics']>>;
export type HubKanbanBoard = Awaited<ReturnType<HubApi['getKanbanBoard']>>;
export type HubKanbanBoards = Awaited<ReturnType<HubApi['listKanbanBoards']>>;
export type HubKanbanStats = Awaited<ReturnType<HubApi['getKanbanStats']>>;
export type HubAchievementsState = Awaited<ReturnType<HubApi['getAchievements']>>;
export type HubAchievementScanStatus = Awaited<ReturnType<HubApi['getAchievementScanStatus']>>;
export type HubAchievement = Awaited<ReturnType<HubApi['getAchievementRecentUnlocks']>>[number];

export type OriaCoreHubOpsAction = Parameters<HubApi['startHubOp']>[0]['action'];
export type OriaCoreHubOpsStatus = Awaited<ReturnType<HubApi['getHubOpStatus']>>;

/** Maintenance ops exposed in the Ops hub, in display order. The main
 * process enforces the same allowlist — this is presentation only. */
export const ORIA_CORE_HUB_OPS: readonly OriaCoreHubOpsAction[] = [
  'doctor',
  'security-audit',
  'backup',
];

/** Per-action last-known run state, tailed live while an action runs. */
export interface OriaCoreHubOpsState {
  statuses: Partial<Record<OriaCoreHubOpsAction, OriaCoreHubOpsStatus>>;
  /** Action whose start IPC is in flight. */
  starting: OriaCoreHubOpsAction | null;
  /** Most recently launched action — its log tail is shown. */
  activeAction: OriaCoreHubOpsAction | null;
  error: string | null;
}

export const OPS_POLL_MS = 1_200;
export const OPS_POLL_LIMIT = 300; // ~6 minutes of tailing before giving up.
export const OPS_STATUS_LINES = 200;

export const SKILL_ACTION_POLL_MS = 1_200;
export const SKILL_ACTION_LINES = 200;
export const SKILL_ACTION_POLL_LIMIT = 300; // ~6 minutes before giving up, mirroring ops tailing.
export const BACKGROUND_ACTION_POLL_MS = 1_200;
export const BACKGROUND_ACTION_POLL_LIMIT = 300; // ~6 minutes before giving up on install/curator runs.
export const MCP_OAUTH_POLL_MS = 1_000;
export const MCP_OAUTH_POLL_LIMIT = 120; // ~2 minutes of waiting for the browser grant.
export const MCP_OAUTH_MAX_CONSECUTIVE_FAILURES = 3;
export const MEMORY_OAUTH_POLL_MS = 1_000;
export const MEMORY_OAUTH_POLL_LIMIT = 120; // ~2 minutes of waiting for the loopback grant.
export const ORIA_CORE_SKILL_UPDATE_ALL_KEY = '__update_all__';

export const ORIA_CORE_USAGE_DAY_OPTIONS: readonly number[] = [7, 30, 90];
export const DEFAULT_USAGE_DAYS = 30;

/** Oria Core account analytics state for the Usage hub. The panel merges this
 * with Oria's own per-session usage tracking, labelling both sources. */
export interface OriaCoreHubUsageState {
  days: number;
  analytics: HubUsageAnalytics | null;
}

export interface OriaCoreKanbanHubState {
  board: HubKanbanBoard | null;
  boards: HubKanbanBoards | null;
  stats: HubKanbanStats | null;
  selectedBoard: string | null;
  loading: boolean;
  error: string | null;
}

export interface OriaCoreAchievementsHubState {
  state: HubAchievementsState | null;
  scanStatus: HubAchievementScanStatus | null;
  recentUnlocks: HubAchievement[] | null;
  loading: boolean;
  rescanning: boolean;
  error: string | null;
}

export interface OriaCoreSkillHubActionState {
  running: boolean;
  status: HubActionStatus | null;
  error: string | null;
}

export interface OriaCoreSkillHubState {
  sources: HubSkillSources | null;
  sourcesLoading: boolean;
  sourcesOffline: boolean;
  searchOffline: boolean;
  query: string;
  search: HubSkillSearch | null;
  searching: boolean;
  preview: HubSkillPreview | null;
  previewLoading: boolean;
  previewError: string | null;
  scan: HubSkillScan | null;
  scanning: boolean;
  scanError: string | null;
  actions: Record<string, OriaCoreSkillHubActionState>;
  toggling: Record<string, boolean>;
  pendingDelete: { key: string; name: string; provenance: 'agent' | 'hub' } | null;
  error: string | null;
}

export interface OriaCoreWebhookMutationState {
  enabling: boolean;
  enableResult: WebhookEnableResult | null;
  creating: boolean;
  /** One-time webhook create response; the secret is cleared on dismiss. */
  created: WebhookCreateResult | null;
  deleteTarget: string | null;
  deleting: boolean;
  toggling: Record<string, boolean>;
  error: string | null;
}

export interface OriaCoreCronMutationState {
  deliveryTargets: HubCronDeliveryTarget[] | null;
  deliveryTargetsLoading: boolean;
  blueprints: HubAutomationBlueprint[] | null;
  blueprintsLoading: boolean;
  /** Incremented after every successful create/update/instantiate. */
  saveCount: number;
  saving: boolean;
  pausing: Record<string, boolean>;
  triggering: Record<string, boolean>;
  deleteTarget: string | null;
  deleting: boolean;
  instantiating: boolean;
  error: string | null;
}

export interface OriaCoreMcpServerTestState {
  testing: boolean;
  result: HubMcpTestResult | null;
  error: string | null;
}

export interface OriaCoreMcpInstallState {
  installing: boolean;
  status: HubActionStatus | null;
  result: HubMcpCatalogInstallResult | null;
  error: string | null;
}

export interface OriaCoreMcpOAuthState {
  flow: HubMcpOAuthFlow | null;
  starting: boolean;
  polling: boolean;
  error: string | null;
}

export interface OriaCoreMcpMutationState {
  tests: Record<string, OriaCoreMcpServerTestState>;
  toggling: Record<string, boolean>;
  installs: Record<string, OriaCoreMcpInstallState>;
  oauth: Record<string, OriaCoreMcpOAuthState>;
  error: string | null;
}

export interface OriaCoreMemoryOAuthState {
  status: HubMemoryOAuthStatus | null;
  starting: boolean;
  polling: boolean;
  error: string | null;
}

export interface OriaCoreMemoryMutationState {
  oauth: Record<string, OriaCoreMemoryOAuthState>;
  resetTarget: 'all' | 'memory' | 'user' | null;
  resetting: boolean;
  resetResult: { ok: boolean; deleted: string[] } | null;
  error: string | null;
}

export interface OriaCoreCuratorState {
  status: HubCuratorStatus | null;
  statusLoading: boolean;
  toggling: boolean;
  running: boolean;
  /** Run now is armed and waiting for explicit confirmation. */
  runConfirm: boolean;
  action: HubActionStatus | null;
  error: string | null;
}

export interface OriaCoreHubSkillDetailRecord {
  content: string;
  path: string;
}

export interface OriaCoreHubCronJobDetailRecord {
  prompt: string | null;
  scheduleDisplay: string | null;
  enabled: boolean;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastError: string | null;
  lastDeliveryError: string | null;
  redelivery?: HubCronJob['redelivery'];
  nextRunAt: string | null;
  state: string | null;
  deliver: string | null;
  model: string | null;
  provider: string | null;
  workdir: string | null;
  approvalPolicy?: 'deny' | null;
  terminalBackend?: string | null;
}

export interface OriaCoreHubMemoryProviderDetailRecord {
  label: string;
  docsUrl: string;
  fields: HubMemoryProviderField[];
}

export interface OriaCoreHubWebhookDetailRecord {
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

export type OriaCoreHubDetailRecord =
  | { hub: 'skills'; name: string; detail: OriaCoreHubSkillDetailRecord }
  | { hub: 'cron'; name: string; detail: OriaCoreHubCronJobDetailRecord }
  | { hub: 'memory'; name: string; detail: OriaCoreHubMemoryProviderDetailRecord }
  | { hub: 'webhooks'; name: string; detail: OriaCoreHubWebhookDetailRecord };

export interface OriaCoreHubListState {
  skills: HubSkillSummary[] | null;
  cron: HubCronJob[] | null;
  mcp: HubMcpCatalogState | null;
  memory: HubMemoryStatus | null;
  webhooks: HubWebhooksCatalog | null;
}

export interface OriaCoreCapabilityHubsController {
  open: boolean;
  hub: OriaCoreCapabilityHubKey | null;
  loading: boolean;
  error: string | null;
  lists: OriaCoreHubListState;
  detail: OriaCoreHubDetailRecord | null;
  detailLoading: boolean;
  detailError: string | null;
  usage: OriaCoreHubUsageState;
  skillsHub: OriaCoreSkillHubState;
  webhookMutation: OriaCoreWebhookMutationState;
  cronMutation: OriaCoreCronMutationState;
  cronProfile: string | null;
  setCronProfile(profile: string | null): void;
  mcpProfile?: string | null;
  mcpMutation: OriaCoreMcpMutationState;
  memoryMutation: OriaCoreMemoryMutationState;
  curator: OriaCoreCuratorState;
  openHub(hub: OriaCoreCapabilityHubKey): void;
  activateHub?(hub: OriaCoreCapabilityHubKey): void;
  refresh(): void;
  refreshCronJobs(): void;
  close(): void;
  openSkillDetail(name: string): void;
  openCronJobDetail(id: string): void;
  openMemoryProviderDetail(name: string): void;
  openWebhookDetail(name: string): void;
  closeDetail(): void;
  setUsageDays(days: number): void;
  toggleSkill(name: string, enabled: boolean): void;
  loadSkillHubSources(force?: boolean): void;
  searchSkillHub(query: string): void;
  previewSkillHub(identifier: string): void;
  scanSkillHub(identifier: string): void;
  installSkill(identifier: string): void;
  requestSkillDelete(key: string, name: string, provenance: 'agent' | 'hub'): void;
  cancelSkillDelete(): void;
  confirmSkillDelete(): void;
  updateSkills(): void;
  closeSkillHubPreview(): void;
  enableWebhooks(): void;
  createWebhook(payload: WebhookCreatePayload): void;
  requestWebhookDelete(name: string): void;
  cancelWebhookDelete(): void;
  confirmWebhookDelete(): void;
  toggleWebhook(name: string, enabled: boolean): void;
  clearWebhookCreated(): void;
  loadCronFormData(): void;
  createCronJob(payload: HubCronJobCreatePayload): void;
  updateCronJob(id: string, updates: HubCronJobUpdates): void;
  pauseCronJob(id: string): void;
  resumeCronJob(id: string): void;
  triggerCronJob(id: string): void;
  /** Runs a paused routine once without resuming its schedule. */
  runOncePausedCronJob(id: string): void;
  requestCronDelete(id: string): void;
  cancelCronDelete(): void;
  confirmCronDelete(): void;
  instantiateBlueprint(blueprint: string, values: Record<string, string>): void;
  testMcpServer(name: string): void;
  toggleMcpServer(name: string, enabled: boolean): void;
  installMcpEntry(name: string, env: Record<string, string>): void;
  startMcpOAuth(name: string): void;
  startMemoryProviderOAuth(provider: string): void;
  refreshMemoryProviderOAuth(provider: string): void;
  requestMemoryReset(target: 'all' | 'memory' | 'user'): void;
  cancelMemoryReset(): void;
  confirmMemoryReset(): void;
  dismissMemoryResetResult(): void;
  loadCuratorStatus(): void;
  setCuratorPaused(paused: boolean): void;
  requestRunCurator(): void;
  cancelRunCurator(): void;
  confirmRunCurator(): void;
}
