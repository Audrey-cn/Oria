import type { BotCustomAppearance, getBotAppearance } from './botAppearance';
import type { BotMotionState } from './botMotion';
import type { BotBackendConfig } from './botBackendConfig';

/** All durable identities and conversation data come from the existing OriaCore bridge. */
type OriaCore = ElectronAPI['oriaCore'];
/** Optional conversation metadata can be supplied by a group-aware host. */
export interface BotConversationMetadata {
  kind?: 'direct' | 'group';
  conversationKind?: 'direct' | 'group';
  isGroup?: boolean;
  participants?: readonly string[];
  source?: string | null;
}
export type BotSession = Awaited<ReturnType<OriaCore['listSessions']>>[number] &
  BotConversationMetadata;
export type BotHistoryMessage = Awaited<ReturnType<OriaCore['getHistory']>>[number] & {
  source?: string;
  kind?: string;
};
export type BotHostEvent = Parameters<Parameters<OriaCore['onEvent']>[0]>[0];
export type BotSessionClaim = Promise<void | { running: boolean }>;
export type BotOriaCoreApi = Pick<
  OriaCore,
  | 'listProfiles'
  | 'listSessions'
  | 'createSession'
  | 'activateSession'
  | 'getHistory'
  | 'submitPrompt'
  | 'onEvent'
> &
  Partial<
    Pick<
      OriaCore,
      | 'getIpcProtocol'
      | 'getPromptReceipt'
      | 'respond'
      | 'prefetchHistoryWindow'
      | 'getProfileCatalog'
      | 'createProfile'
      | 'interrupt'
      | 'setSessionArchived'
      | 'listHubCronJobs'
      | 'getHubMemoryStatus'
      | 'getStarmapGraph'
      | 'listModelOptions'
      | 'setModel'
    >
  >;
export type BotLanguage = 'zh' | 'en';
export type BotDrawerTab =
  'inbox' | 'tasks' | 'memory' | 'routines' | 'archives' | 'artifacts' | 'settings';
export type BotInfoTab = BotDrawerTab;
export type BotScope = 'all' | 'direct' | 'groups';
export interface BotCreateInput {
  name: string;
  description?: string;
  soul?: string;
  model?: string;
  provider?: string;
  displayName?: string;
  appearance?: Partial<BotCustomAppearance>;
  backend?: BotBackendConfig;
}
export interface BotProfile extends BotConversationMetadata {
  profile: string | null;
  name: string;
  description?: string;
}
export interface BotRoutineSummary {
  id: string;
  profile: string | null;
  name: string;
  detail?: string;
  /** Last completed run (not merely the record's edit time). */
  updatedAt?: string | null;
  enabled?: boolean;
  state?: string | null;
  nextRunAt?: string | null;
  lastStatus?: string | null;
  lastError?: string | null;
  lastDeliveryError?: string | null;
  /** Saved delivery target id; names are resolved from the target catalog. */
  deliver?: string | null;
}
export interface BotCardView {
  id: string;
  profile: string | null;
  displayName: string;
  appearance?: ReturnType<typeof getBotAppearance>;
  subtitle: string;
  updatedAt: string | null;
  running: boolean;
  unread?: boolean;
  motionState?: BotMotionState;
  linkedSessionCount: number;
  linkedRoutineCount: number;
  kind: 'direct' | 'group';
  /** Session-backed groups remain distinct even when they share a profile. */
  sessionId?: string;
}
export type BotModelCatalog = Awaited<ReturnType<OriaCore['listModelOptions']>>;
export type BotModelIdentity = NonNullable<BotModelCatalog['current']>;
export interface BotModelState {
  catalog: BotModelCatalog | null;
  selection: BotModelIdentity | null;
  loading: boolean;
  saving: boolean;
  error: string | null;
  feedback: 'saved' | 'deferred' | null;
  confirmation: (BotModelIdentity & { message: string }) | null;
}
export type { BotCustomAppearance };
export interface BotToolStep {
  id: string;
  name: string;
  status: 'running' | 'complete' | 'error';
  summary?: string;
  changes?: BotFileChange[];
}
export interface BotFileChange {
  path: string;
  additions?: number;
  deletions?: number;
}
export interface BotMessage {
  id: string;
  messageUid?: string;
  absorbedMessageUids?: string[];
  turnId?: string;
  segment?: number;
  role: 'user' | 'assistant' | 'system';
  text: string;
  reasoning?: string;
  toolSteps?: BotToolStep[];
  timestamp?: string;
  pending?: boolean;
  kind?: 'chat' | 'digest' | 'context-archive';
  digestSource?: 'routine' | 'system';
  artifactPaths?: string[];
}
export interface BotThread {
  messages: BotMessage[];
  /** Local evidence until this reply is confirmed by history or a terminal event. */
  interruptedTurn?: { reply: BotMessage; notice: string | null; reconnecting?: boolean };
  draft: string;
  draftTurnId?: string;
  draftSegment?: number;
  draftMessageUid?: string;
  draftAbsorbedMessageUids?: string[];
  draftOffset?: number;
  draftChunks?: Array<{ offset: number; text: string }>;
  draftReasoning?: string;
  draftToolSteps?: BotToolStep[];
  /** Renderer-lifetime process evidence; only decorates matching durable messages. */
  settledProcessMessages?: BotMessage[];
  draftArtifactPaths?: string[];
  running: boolean;
  /** Transient tools in the current live turn, never hydrated from history. */
  activeToolIds?: readonly string[];
  /** Human-friendly activity, without internal tool names. */
  activeToolLabel?: string;
  loading: boolean;
  loaded: boolean;
  /** Advances when a durable history read replaces the visible snapshot. */
  historyRevision?: number;
  revision: number;
  error: string | null;
}
export interface BotInfoState {
  loading: boolean;
  memory: Awaited<ReturnType<OriaCore['getHubMemoryStatus']>> | null;
  memories: Awaited<ReturnType<OriaCore['getStarmapGraph']>>['graph']['memory'] | null;
  routines: BotRoutineSummary[] | null;
  errors: Partial<Record<BotInfoTab, string>>;
}
export interface BotProjectionInput {
  profiles: readonly BotProfile[];
  sessions: readonly BotSession[];
  routines?: readonly BotRoutineSummary[];
  runningSessionIds?: readonly string[];
  previews?: Readonly<Record<string, string>>;
}
