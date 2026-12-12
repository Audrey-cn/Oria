import { readMigratedStorageItem, writeMigratedStorageItem } from '../../../shared/lib/oriaStorage';
/**
 * Oria Core chat 纯逻辑 authority（从 useOriaCoreChat.ts 提取，B4 拆分）。
 *
 * 承载 session 偏好持久化、relaunch 选择、归档删除账本、profile handoff
 * 变更与五个 Authority 类 —— 无 React 依赖，hook 本体在 useOriaCoreChat.ts。
 */

import type { ConversationProfileHandoffWorkflow } from '../../../entities/session';
import {
  hasRejectedReasoningEffort,
  isReasoningEffortRejection,
  markReasoningEffortRejected,
} from '../model/reasoningCapability';
import { rememberReasoningSessionModel } from '../model/reasoningRuntimeFallback';
import {
  runOriaCoreSessionBatch,
  type OriaCoreSessionBatchResult,
} from '../model/runOriaCoreSessionBatch';
import {
  isSelectableOriaCoreModelIdentity,
  type OriaCoreModelCatalog,
  type OriaCoreModelIdentity,
} from '../model/oriaCoreModelCatalog';
import type {
  OriaCoreApprovalChoice,
  OriaCoreApprovalTerminalStatus,
  OriaCoreChatProjection,
  OriaCoreHostEventView,
  OriaCorePermissionModeIdView,
  OriaCorePermissionModeStateView,
  OriaCoreProfileHandoffCatalog,
  OriaCoreRuntimeStatusView,
  OriaCoreSemanticArchiveOperationView,
  OriaCoreSessionWorkspaceRequest,
  OriaCoreSessionView,
} from '../model/types';

export const startingStatus: OriaCoreRuntimeStatusView = {
  state: 'starting',
  version: 'unknown',
  commit: 'unknown',
};

export const ORIA_CORE_ACTIVE_SESSION_STORAGE_KEY = 'oria:active-session:v1';
const LEGACY_ORIA_CORE_ACTIVE_SESSION_STORAGE_KEY = 'new-cc:hermes-active-session:v1';

export interface OriaCoreDurableSessionIdentity {
  profile: string | null;
  storedSessionId: string;
}

export type OriaCoreActiveSessionPreference =
  { status: 'absent' } | { status: 'valid'; identity: OriaCoreDurableSessionIdentity };

export interface OriaCoreWorkflowPosition {
  workflowId: string;
  ordinal: number;
}

export const emptySemanticArchiveOperation: OriaCoreSemanticArchiveOperationView = {
  selectedSessionId: null,
  phase: 'idle',
  operationId: null,
  progress: null,
  preview: null,
  archive: null,
  warnings: [],
  error: null,
};

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export interface OriaCoreSessionWorkspaceReassignmentRequest {
  sessionId: string;
  target:
    | {
        workspaceKind: 'project';
        project: { id: string; path: string; profile: string | null; isAuto: boolean };
      }
    | { workspaceKind: 'projectless' };
}

export interface OriaCoreSessionWorkspaceReassignmentPorts {
  reassign(input: OriaCoreSessionWorkspaceReassignmentRequest): Promise<unknown>;
  refresh(): Promise<unknown>;
}

export async function reassignOriaCoreSessionWorkspace(
  ports: OriaCoreSessionWorkspaceReassignmentPorts,
  input: OriaCoreSessionWorkspaceReassignmentRequest
): Promise<void> {
  await ports.reassign(input);
  await ports.refresh();
}

export function canonicalOriaCorePublicProfile(profile: string | null): string | null {
  return profile === 'default' ? null : profile;
}

export function sameDurableSession(
  left: OriaCoreDurableSessionIdentity,
  right: OriaCoreDurableSessionIdentity
): boolean {
  return (
    canonicalOriaCorePublicProfile(left.profile) ===
      canonicalOriaCorePublicProfile(right.profile) &&
    left.storedSessionId === right.storedSessionId
  );
}

export function clearOriaCoreActiveSessionPreference(): void {
  try {
    window.localStorage?.removeItem(LEGACY_ORIA_CORE_ACTIVE_SESSION_STORAGE_KEY);
    window.localStorage?.removeItem(ORIA_CORE_ACTIVE_SESSION_STORAGE_KEY);
  } catch {
    // Local UI preference storage must not affect Oria Core session authority.
  }
}

export function readOriaCoreActiveSessionPreference(): OriaCoreActiveSessionPreference {
  try {
    const raw = readMigratedStorageItem(
      ORIA_CORE_ACTIVE_SESSION_STORAGE_KEY,
      LEGACY_ORIA_CORE_ACTIVE_SESSION_STORAGE_KEY,
      window.localStorage
    );
    if (!raw) return { status: 'absent' };
    const value = record(JSON.parse(raw));
    if (
      (value.profile !== null && typeof value.profile !== 'string') ||
      typeof value.storedSessionId !== 'string' ||
      !value.storedSessionId
    ) {
      clearOriaCoreActiveSessionPreference();
      return { status: 'absent' };
    }
    return {
      status: 'valid',
      identity: { profile: value.profile, storedSessionId: value.storedSessionId },
    };
  } catch {
    clearOriaCoreActiveSessionPreference();
    return { status: 'absent' };
  }
}

export function persistOriaCoreActiveSessionIdentity(
  identity: OriaCoreDurableSessionIdentity,
  catalog: OriaCoreProfileHandoffCatalog
): void {
  if (!workflowPositionForIdentity(catalog, identity)) {
    clearOriaCoreActiveSessionPreference();
    return;
  }
  try {
    writeMigratedStorageItem(
      ORIA_CORE_ACTIVE_SESSION_STORAGE_KEY,
      JSON.stringify(identity),
      LEGACY_ORIA_CORE_ACTIVE_SESSION_STORAGE_KEY,
      window.localStorage
    );
  } catch {
    // Selection persistence is a convenience; Oria Core session authority remains usable without it.
  }
}

export function identityAppearsInAuthoritativeWorkflow(
  catalog: OriaCoreProfileHandoffCatalog,
  identity: OriaCoreDurableSessionIdentity
): boolean {
  const authoritativeWorkflowIds = new Set(
    catalog.workflows.map((workflow) => workflow.workflowId)
  );
  return catalog.handoffs.some(
    (handoff) =>
      authoritativeWorkflowIds.has(handoff.workflowId) &&
      handoff.status === 'committed' &&
      (sameDurableSession(handoff.source, identity) ||
        (handoff.target !== null && sameDurableSession(handoff.target, identity)))
  );
}

export function workflowPositionForIdentity(
  catalog: OriaCoreProfileHandoffCatalog,
  identity: OriaCoreDurableSessionIdentity
): OriaCoreWorkflowPosition | null {
  const authoritativeWorkflowIds = new Set(
    catalog.workflows.map((workflow) => workflow.workflowId)
  );
  const positions: OriaCoreWorkflowPosition[] = [];
  for (const workflowId of authoritativeWorkflowIds) {
    const handoffs = catalog.handoffs
      .filter((handoff) => handoff.workflowId === workflowId && handoff.status === 'committed')
      .sort((left, right) => left.handoffOrdinal - right.handoffOrdinal);
    if (!handoffs.length) continue;
    const ordinals = new Set<number>();
    if (sameDurableSession(handoffs[0]!.source, identity)) ordinals.add(0);
    for (const handoff of handoffs) {
      if (handoff.target && sameDurableSession(handoff.target, identity)) {
        ordinals.add(handoff.handoffOrdinal);
      }
    }
    if (ordinals.size === 1) {
      positions.push({ workflowId, ordinal: [...ordinals][0]! });
    } else if (ordinals.size > 1) {
      return null;
    }
  }
  return positions.length === 1 ? positions[0]! : null;
}

export function latestSurvivingWorkflowSession(
  sessions: readonly OriaCoreSessionView[],
  catalog: OriaCoreProfileHandoffCatalog,
  position: OriaCoreWorkflowPosition
): OriaCoreSessionView | null {
  const sessionsByIdentity = (identity: OriaCoreDurableSessionIdentity) =>
    sessions.find(
      (session) =>
        session.profile === identity.profile && session.storedSessionId === identity.storedSessionId
    );
  const tombstoned = (identity: OriaCoreDurableSessionIdentity) =>
    catalog.tombstones.some((tombstone) => sameDurableSession(tombstone, identity));
  const committedHandoffs = catalog.handoffs
    .filter(
      (handoff) => handoff.workflowId === position.workflowId && handoff.status === 'committed'
    )
    .sort((left, right) => left.handoffOrdinal - right.handoffOrdinal);
  const predecessors = committedHandoffs
    .filter((handoff) => handoff.target !== null && handoff.handoffOrdinal < position.ordinal)
    .sort((left, right) => right.handoffOrdinal - left.handoffOrdinal);
  for (const handoff of predecessors) {
    if (tombstoned(handoff.target!)) continue;
    const target = sessionsByIdentity(handoff.target!);
    if (target) return target;
  }
  const root = committedHandoffs[0]?.source;
  return root && !tombstoned(root) ? (sessionsByIdentity(root) ?? null) : null;
}

export function selectOriaCoreRelaunchSession(
  sessions: readonly OriaCoreSessionView[],
  catalog: OriaCoreProfileHandoffCatalog,
  preference: OriaCoreActiveSessionPreference
): OriaCoreSessionView | null {
  if (preference.status === 'absent') return sessions[0] ?? null;

  const persisted = preference.identity;
  const exactMatches = sessions.filter(
    (session) =>
      session.profile === persisted.profile && session.storedSessionId === persisted.storedSessionId
  );
  if (exactMatches.length > 1) return null;
  const position = workflowPositionForIdentity(catalog, persisted);
  if (exactMatches.length === 1) {
    if (position) return exactMatches[0]!;
    if (identityAppearsInAuthoritativeWorkflow(catalog, persisted)) return null;
    clearOriaCoreActiveSessionPreference();
    return sessions[0] ?? null;
  }
  if (!position) return null;
  return latestSurvivingWorkflowSession(sessions, catalog, position);
}

export function isMainWindowAccessError(cause: unknown): boolean {
  const message = errorMessage(cause);
  return (
    message === 'Main window access required.' || message.endsWith(': Main window access required.')
  );
}

export function isHandoffCatalogUnavailable(cause: unknown): boolean {
  return (
    isMainWindowAccessError(cause) ||
    /unknown method: session\.handoff\.(?:list|reconcile)(?:\s|$)/u.test(errorMessage(cause))
  );
}

export interface OriaCoreArchivedSessionDeletionPorts {
  deleteSession(sessionId: string): Promise<void>;
  recordProfileHandoffTombstone?(sessionId: string): Promise<unknown>;
  shouldRecordProfileHandoffTombstone?(sessionId: string): boolean;
  pendingTombstoneSessionIds?: Set<string>;
  deletionLedger?: OriaCoreArchivedSessionDeletionLedger;
  clearApprovalSession(sessionId: string): void;
  clearSessionTimestamp(sessionId: string): void;
  clearSessionCwd(sessionId: string): void;
  refreshSessions(): Promise<unknown>;
}

export interface OriaCoreArchivedSessionDeletionLedger {
  pendingTombstoneSessionIds: Set<string>;
  completedUnrefreshedSessionIds: Set<string>;
  inFlightBySessionId: Map<string, Promise<void>>;
  refreshInFlight: Promise<{ refreshError?: string }> | null;
}

export function createOriaCoreArchivedSessionDeletionLedger(): OriaCoreArchivedSessionDeletionLedger {
  return {
    pendingTombstoneSessionIds: new Set(),
    completedUnrefreshedSessionIds: new Set(),
    inFlightBySessionId: new Map(),
    refreshInFlight: null,
  };
}

export async function completeOriaCoreArchivedSessionDeletion(
  sessionId: string,
  ports: OriaCoreArchivedSessionDeletionPorts,
  ledger: OriaCoreArchivedSessionDeletionLedger
): Promise<void> {
  if (ledger.completedUnrefreshedSessionIds.has(sessionId)) return;
  const existing = ledger.inFlightBySessionId.get(sessionId);
  if (existing) return existing;

  const operation = Promise.resolve().then(async () => {
    const refreshFence = ledger.refreshInFlight;
    if (refreshFence) await refreshFence;
    if (ledger.completedUnrefreshedSessionIds.has(sessionId)) return;
    const deletionAlreadyConfirmed = ledger.pendingTombstoneSessionIds.has(sessionId);
    const recordTombstone = ports.recordProfileHandoffTombstone;
    const shouldRecordTombstone =
      deletionAlreadyConfirmed ||
      (recordTombstone !== undefined &&
        (ports.shouldRecordProfileHandoffTombstone?.(sessionId) ?? true));
    if (!deletionAlreadyConfirmed) {
      await ports.deleteSession(sessionId);
      if (shouldRecordTombstone) ledger.pendingTombstoneSessionIds.add(sessionId);
    }
    if (shouldRecordTombstone) {
      if (!recordTombstone) throw new Error('Profile handoff tombstone authority is unavailable');
      await recordTombstone(sessionId);
      ledger.pendingTombstoneSessionIds.delete(sessionId);
    }
    ledger.completedUnrefreshedSessionIds.add(sessionId);
  });
  ledger.inFlightBySessionId.set(sessionId, operation);
  try {
    await operation;
  } finally {
    if (ledger.inFlightBySessionId.get(sessionId) === operation) {
      ledger.inFlightBySessionId.delete(sessionId);
    }
  }
}

export async function refreshOriaCoreArchivedSessionDeletions(
  ports: OriaCoreArchivedSessionDeletionPorts,
  ledger: OriaCoreArchivedSessionDeletionLedger
): Promise<{ refreshError?: string }> {
  const existing = ledger.refreshInFlight;
  if (existing) return existing;
  if (
    ledger.pendingTombstoneSessionIds.size > 0 ||
    ledger.inFlightBySessionId.size > 0 ||
    ledger.completedUnrefreshedSessionIds.size === 0
  ) {
    return {};
  }

  const completedAtRefreshStart = [...ledger.completedUnrefreshedSessionIds];
  const refreshOperation = Promise.resolve().then(async () => {
    try {
      const refreshResult = await ports.refreshSessions();
      if (
        !refreshResult ||
        typeof refreshResult !== 'object' ||
        !('status' in refreshResult) ||
        refreshResult.status !== 'stale'
      ) {
        for (const sessionId of completedAtRefreshStart) {
          ledger.completedUnrefreshedSessionIds.delete(sessionId);
        }
      }
      return {};
    } catch (cause) {
      return { refreshError: errorMessage(cause) };
    }
  });
  ledger.refreshInFlight = refreshOperation;
  try {
    return await refreshOperation;
  } finally {
    if (ledger.refreshInFlight === refreshOperation) ledger.refreshInFlight = null;
  }
}

export async function deleteOriaCoreArchivedSessions(
  sessionIds: readonly string[],
  ports: OriaCoreArchivedSessionDeletionPorts
): Promise<OriaCoreSessionBatchResult> {
  const ledger =
    ports.deletionLedger ??
    ({
      ...createOriaCoreArchivedSessionDeletionLedger(),
      pendingTombstoneSessionIds: ports.pendingTombstoneSessionIds ?? new Set<string>(),
    } satisfies OriaCoreArchivedSessionDeletionLedger);
  const uniqueSessionIds = [...new Set(sessionIds)];
  const succeededIds: string[] = [];
  const failedIds: string[] = [];
  const errors: string[] = [];
  for (const sessionId of uniqueSessionIds) {
    try {
      await completeOriaCoreArchivedSessionDeletion(sessionId, ports, ledger);
      succeededIds.push(sessionId);
    } catch (cause) {
      failedIds.push(sessionId);
      errors.push(`${sessionId}: ${errorMessage(cause)}`);
    }
  }
  const result: OriaCoreSessionBatchResult = { succeededIds, failedIds, errors };
  for (const sessionId of result.succeededIds) {
    ports.clearApprovalSession(sessionId);
    ports.clearSessionTimestamp(sessionId);
    ports.clearSessionCwd(sessionId);
  }
  const refreshResult = await refreshOriaCoreArchivedSessionDeletions(ports, ledger);
  return refreshResult.refreshError
    ? { ...result, refreshError: refreshResult.refreshError }
    : result;
}

export interface ProfileHandoffWorkflowMutationResult {
  succeededIds: string[];
  failed: Array<{ sessionId: string; profile: string | null; error: string }>;
  workflowError?: string;
  refreshError?: string;
}

export interface ProfileHandoffWorkflowMutationPorts {
  setSessionArchived(sessionId: string, archived: boolean): Promise<void>;
  setWorkflowArchived(workflowId: string, archived: boolean): Promise<void>;
  refreshSessions(): Promise<unknown>;
}

export function batchErrorForSession(
  result: OriaCoreSessionBatchResult,
  sessionId: string
): string {
  const prefix = `${sessionId}: `;
  return result.errors.find((entry) => entry.startsWith(prefix))?.slice(prefix.length) ?? 'Failed';
}

export async function mutateOriaCoreProfileHandoffWorkflow(
  workflow: ConversationProfileHandoffWorkflow,
  archived: boolean,
  ports: ProfileHandoffWorkflowMutationPorts
): Promise<ProfileHandoffWorkflowMutationResult> {
  const eligible = workflow.segments.filter(
    (segment) => segment.sessionId && segment.profileAvailable && !segment.deleted
  );
  const profileBySessionId = new Map(
    eligible.map((segment) => [segment.sessionId!, segment.durable.profile] as const)
  );
  const batch = await runOriaCoreSessionBatch(
    eligible.map((segment) => segment.sessionId!),
    (sessionId) => ports.setSessionArchived(sessionId, archived)
  );
  const result: ProfileHandoffWorkflowMutationResult = {
    succeededIds: batch.succeededIds,
    failed: batch.failedIds.map((sessionId) => ({
      sessionId,
      profile: profileBySessionId.get(sessionId) ?? null,
      error: batchErrorForSession(batch, sessionId),
    })),
  };
  if (eligible.length > 0 && result.failed.length === 0) {
    try {
      await ports.setWorkflowArchived(workflow.workflowId, archived);
    } catch (cause) {
      result.workflowError = errorMessage(cause);
    }
  }
  try {
    await ports.refreshSessions();
  } catch (cause) {
    result.refreshError = errorMessage(cause);
  }
  return result;
}

export async function renameOriaCoreProfileHandoffWorkflow(
  workflow: ConversationProfileHandoffWorkflow,
  title: string,
  ports: {
    renameWorkflow(workflowId: string, title: string): Promise<void>;
    refreshSessions(): Promise<unknown>;
  }
): Promise<{ refreshError?: string }> {
  await ports.renameWorkflow(workflow.workflowId, title);
  try {
    await ports.refreshSessions();
    return {};
  } catch (cause) {
    return { refreshError: errorMessage(cause) };
  }
}

export function preserveProfileSessionIdentity(
  sessions: OriaCoreSessionView[]
): OriaCoreSessionView[] {
  return projectProfilePartition(sessions, new Set(), new Set());
}

// The default catalog includes named Profiles. A per-Profile lookup can repeat
// those rows. Deduplicate within the original partitions while reserving public
// ids across both so that a duplicate recent row never absorbs an archive.
export function projectProfileSessionPartitions(
  recent: OriaCoreSessionView[],
  archived: OriaCoreSessionView[]
) {
  const seen = new Set<string>();
  const seenExact = new Set<string>();
  return {
    sessions: projectProfilePartition(recent, seen, seenExact),
    archivedSessions: projectProfilePartition(archived, seen, seenExact),
  };
}

function projectProfilePartition(
  sessions: OriaCoreSessionView[],
  seen: Set<string>,
  seenExact: Set<string>
): OriaCoreSessionView[] {
  const result: OriaCoreSessionView[] = [];
  for (const session of sessions) {
    const exactKey = JSON.stringify([session.profile, session.storedSessionId, session.sessionId]);
    if (seenExact.has(exactKey)) continue;
    seenExact.add(exactKey);
    if (!seen.has(session.sessionId)) {
      seen.add(session.sessionId);
      result.push(session);
      continue;
    }
    const base = `oria-core-profile:${encodeURIComponent(session.profile ?? 'launch')}:${encodeURIComponent(session.sessionId)}`;
    let sessionId = base;
    if (seen.has(sessionId)) {
      sessionId = `${base}:${encodeURIComponent(session.storedSessionId)}`;
    }
    let suffix = 2;
    while (seen.has(sessionId)) {
      sessionId = `${base}:${encodeURIComponent(session.storedSessionId)}:${suffix}`;
      suffix += 1;
    }
    seen.add(sessionId);
    result.push({ ...session, sessionId });
  }
  return result;
}

export type OriaCoreHydrationResult =
  { status: 'success' } | { status: 'stale' } | { status: 'error'; message: string };

export type OriaCoreSessionRefreshResult =
  | {
      status: 'committed';
      sessions: OriaCoreSessionView[];
      archivedSessions: OriaCoreSessionView[];
    }
  | { status: 'stale' };

export type OriaCoreCommittedSessionCloseReceipt = {
  status: 'committed';
  successor: { publicSessionId: string; profile: string | null } | null;
};

export type OriaCoreSessionCloseReceipt =
  OriaCoreCommittedSessionCloseReceipt | { status: 'stale' };

export interface OriaCoreSessionModelOverride {
  catalog: OriaCoreModelCatalog;
  identity: OriaCoreModelIdentity;
}

export type OriaCoreSessionCreateOptions = {
  reasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';
  fast?: boolean;
  modelOverride?: OriaCoreSessionModelOverride;
};

export interface OriaCoreSessionCreationIntent {
  generation: number;
}

export interface OriaCoreConversationStartInput {
  workspace: OriaCoreSessionWorkspaceRequest;
  options?: OriaCoreSessionCreateOptions;
  text: string;
  attachmentPaths?: readonly string[];
  intent: OriaCoreSessionCreationIntent;
  onRuntimeCreated?: () => boolean;
  permissionMode?: {
    modeId: OriaCorePermissionModeIdView;
    executionPolicy?: NonNullable<OriaCorePermissionModeStateView['executionPolicy']>;
  };
}

export type OriaCoreConversationStartResult =
  | { status: 'committed'; sessionId: string }
  | { status: 'accepted-reconciled'; sessionId: string }
  | { status: 'accepted-stale' }
  | { status: 'failed'; error: string }
  | { status: 'uncertain'; error: string }
  | { status: 'abandoned' };

export type OriaCoreSessionCreateInput = {
  model?: string;
  provider?: string;
  reasoningEffort?: OriaCoreSessionCreateOptions['reasoningEffort'];
  fast?: boolean;
} & (
  | { workspaceKind: 'project'; projectId: string; cwd: string; profile?: string }
  | { workspaceKind: 'projectless'; profile?: string }
);

export interface OriaCoreRuntimeCreatedSession {
  sessionId: string;
  storedSessionId: string;
  workspaceKind: 'project' | 'projectless';
  projectId: string | null;
  cwd: string | null;
  profile?: string | null;
}

export type OriaCoreCreatedSession = Omit<OriaCoreRuntimeCreatedSession, 'profile'> & {
  profile: string | null;
};

export interface OriaCoreSessionHydrationInput<T> {
  sessionId: string;
  workspaceKind(): OriaCoreSessionWorkspaceRequest['workspaceKind'];
  isCurrent(): boolean;
  activateSession(): Promise<void>;
  loadHistory(): Promise<T>;
  expectedCwd(): string | null | undefined;
  activeSessionId(): string | null;
  commit(history: T, cwd: string | null): void;
}

export class OriaCoreSessionHydrationAuthority {
  private workspaceTail: Promise<void> = Promise.resolve();

  constructor(
    private readonly ports: {
      activateWorkspace(sessionId: string): Promise<{ ok: true; cwd: string }>;
    }
  ) {}

  async hydrate<T>(input: OriaCoreSessionHydrationInput<T>): Promise<'success' | 'stale'> {
    await input.activateSession();
    const history = await input.loadHistory();
    if (!input.isCurrent()) return 'stale';

    if (input.workspaceKind() === 'projectless') {
      if (!input.isCurrent()) return 'stale';
      input.commit(history, null);
      return 'success';
    }

    const operation = this.workspaceTail.then(async () => {
      if (!input.isCurrent()) return 'stale' as const;
      try {
        const workspace = await this.ports.activateWorkspace(input.sessionId);
        const expectedCwd = input.expectedCwd();
        if (expectedCwd && expectedCwd !== workspace.cwd) {
          throw new Error(
            `Oria Core returned workspace ${workspace.cwd}; expected ${expectedCwd}.`
          );
        }
        if (!input.isCurrent()) {
          await this.restoreActiveWorkspace(input.activeSessionId(), input.sessionId);
          return 'stale' as const;
        }
        input.commit(history, workspace.cwd);
        return 'success' as const;
      } catch (cause) {
        await this.restoreActiveWorkspace(input.activeSessionId(), input.sessionId);
        throw cause;
      }
    });
    this.workspaceTail = operation.then(
      () => undefined,
      () => undefined
    );
    return operation;
  }

  private async restoreActiveWorkspace(
    activeSessionId: string | null,
    attemptedSessionId: string
  ): Promise<void> {
    if (activeSessionId && activeSessionId !== attemptedSessionId) {
      await this.ports.activateWorkspace(activeSessionId);
    }
  }
}

export class OriaCoreSessionActionAuthority {
  constructor(
    private readonly ports: {
      getPinned(sessionId: string): boolean | undefined;
      updateSessionMetadata(
        sessionId: string,
        patch: { title?: string; pinned?: boolean }
      ): Promise<void>;
      exportSession(sessionId: string): Promise<{
        cancelled: boolean;
        filePath: string | null;
        error?: string;
      }>;
      refreshSessions(): Promise<unknown>;
      reportError(message: string | null): void;
    }
  ) {}

  async rename(sessionId: string, title: string): Promise<boolean> {
    return this.mutate(sessionId, { title });
  }

  async togglePinned(sessionId: string): Promise<boolean> {
    return this.mutate(sessionId, { pinned: !this.ports.getPinned(sessionId) });
  }

  async export(sessionId: string): Promise<boolean> {
    this.ports.reportError(null);
    try {
      const result = await this.ports.exportSession(sessionId);
      if (result.error) throw new Error(result.error);
      return !result.cancelled;
    } catch (cause) {
      this.ports.reportError(errorMessage(cause));
      return false;
    }
  }

  private async mutate(
    sessionId: string,
    patch: { title?: string; pinned?: boolean }
  ): Promise<boolean> {
    this.ports.reportError(null);
    try {
      await this.ports.updateSessionMetadata(sessionId, patch);
      await this.ports.refreshSessions();
      return true;
    } catch (cause) {
      this.ports.reportError(errorMessage(cause));
      return false;
    }
  }
}

export class OriaCoreApprovalSnapshotAuthority {
  private readonly versions = new Map<string, number>();

  begin(sessionId: string): number {
    const version = (this.versions.get(sessionId) ?? 0) + 1;
    this.versions.set(sessionId, version);
    return version;
  }

  invalidate(sessionId: string): void {
    this.begin(sessionId);
  }

  isCurrent(sessionId: string, version: number): boolean {
    return this.versions.get(sessionId) === version;
  }
}

export function approvalSessionsToRefresh(
  activeSessionId: string | null,
  knownPendingSessionIds: ReadonlySet<string>,
  approvalsBySession: OriaCoreChatProjection['approvalsBySession']
): string[] {
  const sessionIds = new Set(knownPendingSessionIds);
  if (activeSessionId) sessionIds.add(activeSessionId);
  for (const [sessionId, approvals] of Object.entries(approvalsBySession)) {
    if (Object.values(approvals).some((approval) => approval.status === 'pending')) {
      sessionIds.add(sessionId);
    }
  }
  return [...sessionIds];
}

export function approvalStatusForChoice(
  choice: OriaCoreApprovalChoice
): OriaCoreApprovalTerminalStatus {
  const statuses: Record<OriaCoreApprovalChoice, OriaCoreApprovalTerminalStatus> = {
    once: 'approved_once',
    session: 'approved_session',
    always: 'approved_always',
    deny: 'denied',
  };
  return statuses[choice];
}

export class OriaCoreSessionCreationAuthority {
  constructor(
    private readonly ports: {
      createSession(input: OriaCoreSessionCreateInput): Promise<OriaCoreRuntimeCreatedSession>;
    }
  ) {}

  async create(
    workspace: OriaCoreSessionWorkspaceRequest,
    options?: OriaCoreSessionCreateOptions,
    intent?: { generation: number; isCurrent(generation: number): boolean }
  ): Promise<OriaCoreCreatedSession> {
    const profile = canonicalOriaCorePublicProfile(workspace.profile ?? null);
    const modelOverride = options?.modelOverride;
    const runtimeOptions = {
      ...(options?.reasoningEffort === undefined
        ? {}
        : { reasoningEffort: options.reasoningEffort }),
      ...(options?.fast === undefined ? {} : { fast: options.fast }),
    };
    if (intent && !intent.isCurrent(intent.generation)) {
      throw new Error('Oria Core session options no longer belong to the current create intent');
    }
    let modelOptions: Pick<OriaCoreSessionCreateInput, 'provider' | 'model'> = {};
    if (modelOverride) {
      const configuredProvider = modelOverride.catalog.providers.find(
        (provider) => provider.slug === modelOverride.identity.provider && provider.configured
      );
      if (
        modelOverride.catalog.profile !== profile ||
        !configuredProvider ||
        !isSelectableOriaCoreModelIdentity(modelOverride.catalog, modelOverride.identity)
      ) {
        throw new Error('Oria Core model override is not in the fresh committed Profile catalog');
      }
      modelOptions = {
        provider: modelOverride.identity.provider,
        model: modelOverride.identity.model,
      };
    }
    const identity = modelOverride?.identity;
    if (identity && hasRejectedReasoningEffort(identity)) delete runtimeOptions.reasoningEffort;
    let created: OriaCoreRuntimeCreatedSession;
    try {
      created = await this.ports.createSession({
        ...(workspace.workspaceKind === 'project'
          ? {
              workspaceKind: 'project' as const,
              projectId: workspace.projectId,
              cwd: workspace.cwd,
            }
          : { workspaceKind: 'projectless' as const }),
        ...(profile ? { profile } : {}),
        ...runtimeOptions,
        ...modelOptions,
      });
    } catch (cause) {
      if (
        identity &&
        runtimeOptions.reasoningEffort !== undefined &&
        isReasoningEffortRejection(cause)
      ) {
        markReasoningEffortRejected(identity);
      }
      // Do not replay session creation: a transport error can leave an accepted session behind.
      throw cause;
    }
    if (identity) rememberReasoningSessionModel(created.sessionId, identity);
    return {
      ...created,
      profile: canonicalOriaCorePublicProfile(created.profile ?? profile),
    };
  }
}

export class OriaCoreHostEventRelay {
  private readonly listeners = new Set<(event: OriaCoreHostEventView) => void>();

  subscribe(listener: (event: OriaCoreHostEventView) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  publish(event: OriaCoreHostEventView): void {
    for (const listener of this.listeners) listener(event);
  }
}
