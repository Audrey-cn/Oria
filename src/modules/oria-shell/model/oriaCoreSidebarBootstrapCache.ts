import { readMigratedStorageItem, writeMigratedStorageItem } from '../../../shared/lib/oriaStorage';
import type { ProjectItem } from '../../../entities/session';
import { validProvisionalProfileHandoffWorkflowIds } from './profileHandoffWorkflows';
import type { OriaCoreSessionView } from './types';
import type { SessionOwnershipMetadata } from '../../../shared/lib/sessionOwnership';

export const ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY = 'oria:sidebar-bootstrap:v1';
const LEGACY_ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY = 'new-cc-hermes-sidebar-bootstrap-v1';

const SESSION_LIMIT = 500;
const PROJECT_LIMIT = 100;

type SessionOwnershipSnapshot = Pick<
  SessionOwnershipMetadata,
  'discoveryOwner' | 'kind' | 'conversationKind' | 'isGroup' | 'participants'
> &
  Pick<OriaCoreSessionView, 'canonicalSessionId' | 'canonicalSessionResolvedId'>;

export interface OriaCoreSidebarSessionSnapshot extends SessionOwnershipSnapshot {
  sessionId: string;
  storedSessionId: string;
  parentSessionId: string | null;
  title: string | null;
  workspaceKind: 'project' | 'projectless';
  projectId: string | null;
  cwd: string | null;
  profile: string | null;
  updatedAt: string | null;
  pinned: boolean;
  source?: string | null;
  archived?: boolean;
  semanticArchive: null;
  workflowId?: string;
  handoffId?: string;
  handoffFrom?: { profile: string | null; storedSessionId: string };
  handoffOrdinal?: number;
}

export interface OriaCoreSidebarProjectSnapshot {
  id: string;
  oriaCoreProjectId?: string;
  name: string;
  rootPath: string;
  profile: string | null;
  isAuto: boolean;
  description: '';
  createdAt: Date;
  updatedAt: Date;
  lastOpenedAt?: Date;
}

export interface OriaCoreSidebarBootstrapSnapshot {
  version: 3;
  savedAt: number;
  sessions: OriaCoreSidebarSessionSnapshot[];
  projects: OriaCoreSidebarProjectSnapshot[];
}

interface StoredSessionSnapshot extends SessionOwnershipSnapshot {
  sessionId: string;
  storedSessionId: string;
  parentSessionId: string | null;
  title: string | null;
  workspaceKind: 'project' | 'projectless';
  projectId: string | null;
  cwd: string | null;
  profile: string | null;
  updatedAt: string | null;
  pinned: boolean;
  source?: string | null;
  archived?: boolean;
  workflowId?: string;
  handoffId?: string;
  handoffFrom?: { profile: string | null; storedSessionId: string };
  handoffOrdinal?: number;
}

interface StoredProjectSnapshot {
  id: string;
  oriaCoreProjectId?: string;
  name: string;
  rootPath: string;
  profile: string | null;
  isAuto: boolean;
  createdAt: string;
  updatedAt: string;
  lastOpenedAt?: string;
}

interface StoredEnvelope {
  version: 3;
  savedAt: number;
  sessions: StoredSessionSnapshot[];
  projects: StoredProjectSnapshot[];
}

interface ParsedStoredSession {
  stored: StoredSessionSnapshot;
  poisonWorkflowId?: string;
  poisonAllWorkflows: boolean;
}

interface ParsedEnvelope {
  version: 3;
  savedAt: number;
  sessions: ParsedStoredSession[];
  projects: StoredProjectSnapshot[];
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function optionalNonEmptyString(value: unknown): value is string | undefined {
  return value === undefined || nonEmptyString(value);
}

function validTimestamp(value: unknown): value is string | null {
  return (
    value === null ||
    (typeof value === 'string' && value.length > 0 && Number.isFinite(Date.parse(value)))
  );
}

function validDate(value: unknown): value is Date {
  return value instanceof Date && Number.isFinite(value.getTime());
}

/** Keep only scalar ownership hints; cached conversation bodies remain excluded. */
function sessionOwnershipSnapshot(value: unknown): SessionOwnershipSnapshot {
  const input = record(value);
  if (!input) return {};
  const snapshot: SessionOwnershipSnapshot = {};
  for (const key of ['canonicalSessionId', 'canonicalSessionResolvedId'] as const) {
    if (nonEmptyString(input[key])) snapshot[key] = input[key];
  }
  if (input.discoveryOwner === 'bot' || input.discoveryOwner === 'workbench') {
    snapshot.discoveryOwner = input.discoveryOwner;
  }
  for (const key of ['kind', 'conversationKind'] as const) {
    if (input[key] === 'direct' || input[key] === 'group' || input[key] === 'digest') {
      snapshot[key] = input[key];
    }
  }
  if (typeof input.isGroup === 'boolean') snapshot.isGroup = input.isGroup;
  if (Array.isArray(input.participants) && input.participants.every(nonEmptyString)) {
    snapshot.participants = [...input.participants];
  }
  return snapshot;
}

function parseStoredSession(
  value: unknown,
  source: 'untrusted-cache' | 'runtime-write'
): ParsedStoredSession | null {
  const input = record(value);
  if (!input) return null;
  if (
    !nonEmptyString(input.sessionId) ||
    !nonEmptyString(input.storedSessionId) ||
    !(input.parentSessionId === null || nonEmptyString(input.parentSessionId)) ||
    !nullableString(input.title) ||
    (input.workspaceKind !== 'project' && input.workspaceKind !== 'projectless') ||
    !nullableString(input.cwd) ||
    !nullableString(input.profile) ||
    !validTimestamp(input.updatedAt) ||
    typeof input.pinned !== 'boolean'
  ) {
    return null;
  }
  if (input.profile === '') return null;

  const hasCanonicalProjectId = input.projectId === null || nonEmptyString(input.projectId);
  const contradictoryScope =
    input.projectId === undefined ||
    (input.workspaceKind === 'projectless' && (input.projectId !== null || input.cwd !== null)) ||
    (input.workspaceKind === 'project' &&
      (!nonEmptyString(input.cwd) || !nonEmptyString(input.projectId)));
  if (source === 'runtime-write' && contradictoryScope) return null;
  const poisonedScope =
    !hasCanonicalProjectId ||
    input.projectId === undefined ||
    (input.workspaceKind === 'projectless' && input.projectId !== null) ||
    (input.workspaceKind === 'projectless' && input.cwd !== null) ||
    (input.workspaceKind === 'project' && !nonEmptyString(input.cwd));
  const workspaceKind = poisonedScope ? 'projectless' : input.workspaceKind;
  const projectId = workspaceKind === 'project' ? (input.projectId as string | null) : null;

  const workflowId = nonEmptyString(input.workflowId) ? input.workflowId : undefined;
  const canonicalWorkflowId =
    workflowId && workflowId.trim() === workflowId ? workflowId : undefined;
  const sessionSource =
    input.source === undefined
      ? undefined
      : nullableString(input.source)
        ? input.source
        : undefined;
  const sessionArchived = typeof input.archived === 'boolean' ? input.archived : undefined;
  const handoffId = nonEmptyString(input.handoffId) ? input.handoffId : undefined;
  const handoffOrdinal =
    typeof input.handoffOrdinal === 'number' && Number.isFinite(input.handoffOrdinal)
      ? input.handoffOrdinal
      : undefined;
  let handoffFrom: StoredSessionSnapshot['handoffFrom'];
  let invalidHandoffFrom = false;
  if (input.handoffFrom !== undefined) {
    const identity = record(input.handoffFrom);
    if (
      identity &&
      nullableString(identity.profile) &&
      identity.profile !== '' &&
      nonEmptyString(identity.storedSessionId)
    ) {
      handoffFrom = {
        profile: identity.profile,
        storedSessionId: identity.storedSessionId,
      };
    } else {
      invalidHandoffFrom = true;
    }
  }

  const hasWorkflowEvidence =
    input.workflowId !== undefined ||
    input.handoffId !== undefined ||
    input.handoffFrom !== undefined ||
    input.handoffOrdinal !== undefined;
  const invalidOptionalStructure =
    (input.handoffId !== undefined && handoffId === undefined) ||
    invalidHandoffFrom ||
    (input.handoffOrdinal !== undefined && handoffOrdinal === undefined);
  const poisonAllWorkflows = hasWorkflowEvidence && canonicalWorkflowId === undefined;
  const poisonWorkflowId =
    (invalidOptionalStructure || poisonedScope) && canonicalWorkflowId
      ? canonicalWorkflowId
      : undefined;

  return {
    stored: {
      sessionId: input.sessionId,
      storedSessionId: input.storedSessionId,
      parentSessionId: input.parentSessionId,
      title: input.title,
      workspaceKind,
      projectId,
      cwd: workspaceKind === 'project' ? input.cwd : null,
      profile: input.profile,
      updatedAt: input.updatedAt,
      pinned: input.pinned,
      ...sessionOwnershipSnapshot(input),
      ...(sessionSource !== undefined ? { source: sessionSource } : {}),
      ...(sessionArchived !== undefined ? { archived: sessionArchived } : {}),
      ...(workflowId ? { workflowId } : {}),
      ...(handoffId ? { handoffId } : {}),
      ...(handoffFrom ? { handoffFrom } : {}),
      ...(handoffOrdinal !== undefined ? { handoffOrdinal } : {}),
    },
    ...(poisonWorkflowId ? { poisonWorkflowId } : {}),
    poisonAllWorkflows,
  };
}

function parseStoredProject(value: unknown): StoredProjectSnapshot | null {
  const input = record(value);
  const projectId = input?.oriaCoreProjectId ?? input?.hermesProjectId;
  if (
    !input ||
    !nonEmptyString(input.id) ||
    !optionalNonEmptyString(projectId) ||
    !nonEmptyString(input.name) ||
    !nonEmptyString(input.rootPath) ||
    !nullableString(input.profile) ||
    input.profile === '' ||
    typeof input.isAuto !== 'boolean' ||
    !validTimestamp(input.createdAt) ||
    input.createdAt === null ||
    !validTimestamp(input.updatedAt) ||
    input.updatedAt === null ||
    !(input.lastOpenedAt === undefined || validTimestamp(input.lastOpenedAt)) ||
    input.lastOpenedAt === null
  ) {
    return null;
  }
  return {
    id: input.id,
    ...(projectId ? { oriaCoreProjectId: projectId } : {}),
    name: input.name,
    rootPath: input.rootPath,
    profile: input.profile,
    isAuto: input.isAuto,
    createdAt: input.createdAt,
    updatedAt: input.updatedAt,
    ...(input.lastOpenedAt ? { lastOpenedAt: input.lastOpenedAt } : {}),
  };
}

function storedSession(
  session: OriaCoreSessionView,
  source: 'untrusted-cache' | 'runtime-write'
): ParsedStoredSession | null {
  return parseStoredSession(
    {
      sessionId: session.sessionId,
      storedSessionId: session.storedSessionId,
      parentSessionId: session.parentSessionId,
      title: session.title,
      workspaceKind: session.workspaceKind,
      projectId: session.projectId,
      cwd: session.cwd,
      profile: session.profile,
      updatedAt: session.updatedAt,
      pinned: session.pinned,
      ...sessionOwnershipSnapshot(session),
      ...(session.source !== undefined ? { source: session.source } : {}),
      ...(session.archived !== undefined ? { archived: session.archived } : {}),
      ...(session.workflowId !== undefined ? { workflowId: session.workflowId } : {}),
      ...(session.handoffId !== undefined ? { handoffId: session.handoffId } : {}),
      ...(session.handoffFrom !== undefined ? { handoffFrom: session.handoffFrom } : {}),
      ...(session.handoffOrdinal !== undefined ? { handoffOrdinal: session.handoffOrdinal } : {}),
    },
    source
  );
}

function storedProject(project: ProjectItem): StoredProjectSnapshot | null {
  if (!validDate(project.createdAt) || !validDate(project.updatedAt)) return null;
  if (project.lastOpenedAt !== undefined && !validDate(project.lastOpenedAt)) return null;
  return parseStoredProject({
    id: project.id,
    ...(project.oriaCoreProjectId ? { oriaCoreProjectId: project.oriaCoreProjectId } : {}),
    name: project.name,
    rootPath: project.rootPath,
    profile: project.profile ?? null,
    isAuto: project.isAuto ?? false,
    createdAt: project.createdAt.toISOString(),
    updatedAt: project.updatedAt.toISOString(),
    ...(project.lastOpenedAt ? { lastOpenedAt: project.lastOpenedAt.toISOString() } : {}),
  });
}

function sessionTime(session: StoredSessionSnapshot): number {
  return session.updatedAt ? Date.parse(session.updatedAt) : Number.NEGATIVE_INFINITY;
}

function compareIdentity(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function compareSessions(left: StoredSessionSnapshot, right: StoredSessionSnapshot): number {
  const time = sessionTime(right) - sessionTime(left);
  if (time !== 0) return time;
  const leftIdentity = `${left.profile ?? ''}\0${left.storedSessionId}\0${left.sessionId}`;
  const rightIdentity = `${right.profile ?? ''}\0${right.storedSessionId}\0${right.sessionId}`;
  return compareIdentity(leftIdentity, rightIdentity);
}

function projectTime(project: StoredProjectSnapshot): number {
  return Date.parse(project.lastOpenedAt ?? project.updatedAt);
}

function compareProjects(left: StoredProjectSnapshot, right: StoredProjectSnapshot): number {
  const time = projectTime(right) - projectTime(left);
  if (time !== 0) return time;
  const leftIdentity = `${left.profile ?? ''}\0${left.rootPath}\0${left.id}`;
  const rightIdentity = `${right.profile ?? ''}\0${right.rootPath}\0${right.id}`;
  return compareIdentity(leftIdentity, rightIdentity);
}

function stripWorkflowMetadata(session: StoredSessionSnapshot): StoredSessionSnapshot {
  return {
    sessionId: session.sessionId,
    storedSessionId: session.storedSessionId,
    parentSessionId: session.parentSessionId,
    title: session.title,
    workspaceKind: session.workspaceKind,
    projectId: session.projectId,
    cwd: session.cwd,
    profile: session.profile,
    updatedAt: session.updatedAt,
    pinned: session.pinned,
    ...sessionOwnershipSnapshot(session),
    ...(session.source !== undefined ? { source: session.source } : {}),
    ...(session.archived !== undefined ? { archived: session.archived } : {}),
  };
}

function workflowMemberCounts(
  sessions: readonly StoredSessionSnapshot[],
  workflowIds: ReadonlySet<string>
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const session of sessions) {
    if (!session.workflowId || !workflowIds.has(session.workflowId)) continue;
    counts.set(session.workflowId, (counts.get(session.workflowId) ?? 0) + 1);
  }
  return counts;
}

function canonicalizeSessions(
  sessions: readonly ParsedStoredSession[],
  preserveProvenWorkflows: boolean
): StoredSessionSnapshot[] {
  const roots = sessions
    .filter(({ stored }) => stored.parentSessionId === null)
    .sort((left, right) => compareSessions(left.stored, right.stored));
  const storedRoots = roots.map(({ stored }) => stored);
  if (!preserveProvenWorkflows) {
    return storedRoots.slice(0, SESSION_LIMIT).map(stripWorkflowMetadata);
  }

  const poisonAllWorkflows = roots.some((session) => session.poisonAllWorkflows);
  const poisonedWorkflowIds = new Set(
    roots.flatMap(({ poisonWorkflowId }) => (poisonWorkflowId ? [poisonWorkflowId] : []))
  );
  const validWorkflowIds = poisonAllWorkflows
    ? new Set<string>()
    : new Set(
        validProvisionalProfileHandoffWorkflowIds(
          storedRoots.map((session) => ({
            publicSessionId: session.sessionId,
            storedSessionId: session.storedSessionId,
            profile: session.profile,
            ...(session.workflowId ? { workflowId: session.workflowId } : {}),
            ...(session.handoffId ? { handoffId: session.handoffId } : {}),
            ...(session.handoffFrom ? { handoffFrom: session.handoffFrom } : {}),
            ...(session.handoffOrdinal !== undefined
              ? { handoffOrdinal: session.handoffOrdinal }
              : {}),
          }))
        )
      );
  for (const workflowId of poisonedWorkflowIds) validWorkflowIds.delete(workflowId);
  const retained = storedRoots.slice(0, SESSION_LIMIT);
  const fullCounts = workflowMemberCounts(storedRoots, validWorkflowIds);
  const retainedCounts = workflowMemberCounts(retained, validWorkflowIds);
  const completeWorkflowIds = new Set(
    [...validWorkflowIds].filter(
      (workflowId) => fullCounts.get(workflowId) === retainedCounts.get(workflowId)
    )
  );
  return retained.map((session) =>
    session.workflowId && completeWorkflowIds.has(session.workflowId)
      ? session
      : stripWorkflowMetadata(session)
  );
}

function serializeSessions(
  sessions: readonly OriaCoreSessionView[],
  source: 'untrusted-cache' | 'runtime-write' = 'runtime-write'
): StoredSessionSnapshot[] {
  const stored = sessions
    .filter((session) => session.parentSessionId === null)
    .map((session) => storedSession(session, source))
    .filter((session): session is ParsedStoredSession => session !== null);
  return canonicalizeSessions(stored, true);
}

function serializeProjects(projects: readonly ProjectItem[]): StoredProjectSnapshot[] {
  return projects
    .map(storedProject)
    .filter((project): project is StoredProjectSnapshot => project !== null)
    .sort(compareProjects)
    .slice(0, PROJECT_LIMIT);
}

function targetStorage(injected?: Storage): Storage | null {
  if (injected) return injected;
  try {
    return typeof window === 'undefined' ? null : (window.localStorage ?? null);
  } catch {
    return null;
  }
}

function removeInvalid(storage: Storage): void {
  try {
    storage.removeItem(LEGACY_ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY);
    storage.removeItem(ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY);
  } catch {
    // Bootstrap metadata is optional and must never affect runtime authority.
  }
}

function parsedEnvelope(value: unknown): ParsedEnvelope | null {
  const input = record(value);
  if (
    !input ||
    input.version !== 3 ||
    typeof input.savedAt !== 'number' ||
    !Number.isFinite(input.savedAt) ||
    input.savedAt < 0 ||
    !Array.isArray(input.sessions) ||
    !Array.isArray(input.projects)
  ) {
    return null;
  }
  const sessions = input.sessions.map((session) => parseStoredSession(session, 'untrusted-cache'));
  const projects = input.projects.map(parseStoredProject);
  if (
    sessions.some((session) => session === null) ||
    projects.some((project) => project === null)
  ) {
    return null;
  }
  return {
    version: input.version,
    savedAt: input.savedAt,
    sessions: sessions as ParsedStoredSession[],
    projects: projects as StoredProjectSnapshot[],
  };
}

function canonicalEnvelope(envelope: ParsedEnvelope): StoredEnvelope {
  return {
    version: 3,
    savedAt: envelope.savedAt,
    sessions: canonicalizeSessions(envelope.sessions, true),
    projects: envelope.projects.sort(compareProjects).slice(0, PROJECT_LIMIT),
  };
}

function rehydrate(envelope: StoredEnvelope): OriaCoreSidebarBootstrapSnapshot {
  return {
    version: 3,
    savedAt: envelope.savedAt,
    sessions: envelope.sessions.map((session) => ({ ...session, semanticArchive: null })),
    projects: envelope.projects.map((project) => ({
      id: project.id,
      ...(project.oriaCoreProjectId ? { oriaCoreProjectId: project.oriaCoreProjectId } : {}),
      name: project.name,
      rootPath: project.rootPath,
      profile: project.profile,
      isAuto: project.isAuto,
      description: '',
      createdAt: new Date(project.createdAt),
      updatedAt: new Date(project.updatedAt),
      ...(project.lastOpenedAt ? { lastOpenedAt: new Date(project.lastOpenedAt) } : {}),
    })),
  };
}

export function readOriaCoreSidebarBootstrap(
  storage?: Storage
): OriaCoreSidebarBootstrapSnapshot | null {
  const target = targetStorage(storage);
  if (!target) return null;
  try {
    const raw = readMigratedStorageItem(
      ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY,
      LEGACY_ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY,
      target
    );
    if (raw === null) return null;
    const parsed = parsedEnvelope(JSON.parse(raw));
    if (!parsed) {
      removeInvalid(target);
      return null;
    }
    const envelope = canonicalEnvelope(parsed);
    const canonicalRaw = JSON.stringify(envelope);
    if (canonicalRaw !== raw)
      writeMigratedStorageItem(
        ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY,
        canonicalRaw,
        LEGACY_ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY,
        target
      );
    return rehydrate(envelope);
  } catch {
    removeInvalid(target);
    return null;
  }
}

function writeEnvelope(
  storage: Storage | undefined,
  update: (current: OriaCoreSidebarBootstrapSnapshot | null) => StoredEnvelope
): void {
  const target = targetStorage(storage);
  if (!target) return;
  try {
    writeMigratedStorageItem(
      ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY,
      JSON.stringify(update(readOriaCoreSidebarBootstrap(target))),
      LEGACY_ORIA_CORE_SIDEBAR_BOOTSTRAP_KEY,
      target
    );
  } catch {
    // Bootstrap metadata is provisional UI only; storage failures are non-fatal.
  }
}

export function writeOriaCoreSidebarSessions(
  sessions: OriaCoreSessionView[],
  storage?: Storage
): void {
  writeEnvelope(storage, (current) => ({
    version: 3,
    savedAt: Date.now(),
    sessions: serializeSessions(sessions),
    projects: serializeProjects(current?.projects ?? []),
  }));
}

export function writeOriaCoreSidebarProjects(projects: ProjectItem[], storage?: Storage): void {
  writeEnvelope(storage, (current) => ({
    version: 3,
    savedAt: Date.now(),
    sessions: serializeSessions(current?.sessions ?? [], 'untrusted-cache'),
    projects: serializeProjects(projects),
  }));
}
