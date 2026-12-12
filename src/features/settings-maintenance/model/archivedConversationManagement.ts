import type {
  ChatSession,
  ConversationProfileHandoffWorkflow,
  ConversationSemanticArchiveBatchOperation,
  ConversationSemanticArchiveOperation,
} from '../../../entities/session';

export type ProfileHandoffWorkflowDeletionExclusionReason =
  'user_excluded' | 'not_archived' | 'tombstone' | 'unavailable';

export interface ProfileHandoffWorkflowDeletionPreflight {
  workflowId: string;
  title: string;
  includedIds: string[];
  profiles: Array<{ profile: string | null; includedIds: string[]; excludedCount: number }>;
  counts: {
    fullSource: number;
    semanticOnly: number;
    tombstone: number;
    unavailable: number;
    excluded: number;
  };
  exclusions: Array<{
    sessionId: string | null;
    profile: string | null;
    reason: ProfileHandoffWorkflowDeletionExclusionReason;
  }>;
}

function exactProfileSessionKey(profile: string | null, storedSessionId: string): string {
  const profileKey = profile === null ? 'launch' : `${profile.length}:${profile}`;
  return `${profileKey}\0${storedSessionId.length}:${storedSessionId}`;
}

export function buildProfileHandoffWorkflowDeletionPreflight(
  workflow: ConversationProfileHandoffWorkflow,
  archivedSessions: readonly ChatSession[],
  userExcludedIds: ReadonlySet<string> = new Set()
): ProfileHandoffWorkflowDeletionPreflight {
  const archivedByDurable = new Map(
    archivedSessions
      .filter((session) => session.storedSessionId)
      .map(
        (session) =>
          [
            exactProfileSessionKey(session.oriaCoreProfile ?? null, session.storedSessionId!),
            session,
          ] as const
      )
  );
  const profiles = new Map<
    string,
    { profile: string | null; includedIds: string[]; excludedCount: number }
  >();
  const includedIds: string[] = [];
  const exclusions: ProfileHandoffWorkflowDeletionPreflight['exclusions'] = [];
  const counts = { fullSource: 0, semanticOnly: 0, tombstone: 0, unavailable: 0, excluded: 0 };

  for (const segment of workflow.segments) {
    const profile = segment.durable.profile;
    const profileKey = profile ?? '\0launch';
    const group = profiles.get(profileKey) ?? { profile, includedIds: [], excludedCount: 0 };
    profiles.set(profileKey, group);
    const archived = archivedByDurable.get(
      exactProfileSessionKey(profile, segment.durable.storedSessionId)
    );
    let reason: ProfileHandoffWorkflowDeletionExclusionReason | null = null;
    if (segment.deleted) {
      reason = 'tombstone';
      counts.tombstone += 1;
    } else if (!segment.profileAvailable) {
      reason = 'unavailable';
      counts.unavailable += 1;
    } else if (!archived) {
      reason = 'not_archived';
    } else if (userExcludedIds.has(archived.id)) {
      reason = 'user_excluded';
    }

    if (reason) {
      group.excludedCount += 1;
      counts.excluded += 1;
      exclusions.push({ sessionId: archived?.id ?? null, profile, reason });
      continue;
    }

    group.includedIds.push(archived!.id);
    includedIds.push(archived!.id);
    if (
      archived!.semanticArchive?.state === 'semantic_only' ||
      archived!.semanticArchive?.sourcePurgedAt
    ) {
      counts.semanticOnly += 1;
    } else {
      counts.fullSource += 1;
    }
  }

  return {
    workflowId: workflow.workflowId,
    title: workflow.title,
    includedIds,
    profiles: [...profiles.values()],
    counts,
    exclusions,
  };
}

export type ArchivedConversationFilter =
  | 'all'
  | 'full_source'
  | 'refining'
  | 'review'
  | 'retained_until'
  | 'retained_forever'
  | 'semantic_only'
  | 'stale'
  | 'failed';

export interface VisibleArchivedSessionsOptions {
  query: string;
  filter: ArchivedConversationFilter;
  semanticMatchIds: ReadonlySet<string>;
  singleOperation?: ConversationSemanticArchiveOperation;
  batchOperation?: ConversationSemanticArchiveBatchOperation;
}

export type ArchiveRefinementExclusionReason = 'current_archive' | 'semantic_only';

export type ArchivedBatchAction = 'retain' | 'resume_cleanup' | 'purge' | 'export' | 'delete';

export type ArchivedBatchExclusionReason =
  'no_semantic_archive' | 'semantic_only' | 'stale' | 'source_already_purged';

export interface ArchivedBatchPreflight {
  eligibleIds: string[];
  excluded: Array<{ sessionId: string; reason: ArchivedBatchExclusionReason }>;
}

export interface ArchivedBatchDeletionSummary {
  fullSourceCount: number;
  semanticArchiveCount: number;
  semanticOnlyCount: number;
}

export function archivedBatchPreflight(
  sessions: readonly ChatSession[],
  action: ArchivedBatchAction
): ArchivedBatchPreflight {
  if (action === 'export' || action === 'delete') {
    return { eligibleIds: sessions.map((session) => session.id), excluded: [] };
  }

  const result: ArchivedBatchPreflight = { eligibleIds: [], excluded: [] };
  for (const session of sessions) {
    const archive = session.semanticArchive;
    let reason: ArchivedBatchExclusionReason | null = null;
    if (!archive) reason = 'no_semantic_archive';
    else if (archive.state === 'semantic_only') reason = 'semantic_only';
    else if (archive.state === 'stale') reason = 'stale';
    else if (archive.sourcePurgedAt) reason = 'source_already_purged';

    if (reason) result.excluded.push({ sessionId: session.id, reason });
    else result.eligibleIds.push(session.id);
  }
  return result;
}

export function archivedBatchDeletionSummary(
  sessions: readonly ChatSession[]
): ArchivedBatchDeletionSummary {
  return {
    fullSourceCount: sessions.filter(
      (session) =>
        !session.semanticArchive ||
        (session.semanticArchive.state !== 'semantic_only' &&
          !session.semanticArchive.sourcePurgedAt)
    ).length,
    semanticArchiveCount: sessions.filter((session) => Boolean(session.semanticArchive)).length,
    semanticOnlyCount: sessions.filter(
      (session) => session.semanticArchive?.state === 'semantic_only'
    ).length,
  };
}

export function archiveRefinementEligibility(
  session: ChatSession
):
  { eligible: true; reason: null } | { eligible: false; reason: ArchiveRefinementExclusionReason } {
  const archive = session.semanticArchive;
  if (!archive || archive.state === 'stale') return { eligible: true, reason: null };
  return {
    eligible: false,
    reason: archive.state === 'semantic_only' ? 'semantic_only' : 'current_archive',
  };
}

export function archiveFilterForSession(
  session: ChatSession,
  singleOperation?: ConversationSemanticArchiveOperation,
  batchOperation?: ConversationSemanticArchiveBatchOperation
): Exclude<ArchivedConversationFilter, 'all'> {
  const singleIsSelected = singleOperation?.selectedSessionId === session.id;
  const batchItem = batchOperation?.items.find((item) => item.sessionId === session.id);

  if (
    (singleIsSelected && singleOperation.phase === 'error') ||
    batchItem?.status === 'failed' ||
    batchItem?.error ||
    session.semanticArchive?.cleanupError
  ) {
    return 'failed';
  }
  if (
    (singleIsSelected && singleOperation.phase === 'generating') ||
    (batchOperation?.action === 'refine' && batchItem?.status === 'running')
  ) {
    return 'refining';
  }
  if ((singleIsSelected && singleOperation.phase === 'review') || batchItem?.status === 'review') {
    return 'review';
  }

  const archive = session.semanticArchive;
  if (!archive) return 'full_source';
  if (archive.state === 'stale') return 'stale';
  if (archive.state === 'semantic_only') return 'semantic_only';
  return archive.retainSource ? 'retained_forever' : 'retained_until';
}

export function visibleArchivedSessions(
  sessions: readonly ChatSession[],
  options: VisibleArchivedSessionsOptions
): ChatSession[] {
  const query = options.query.trim().toLocaleLowerCase();
  return sessions.filter((session) => {
    if (session.kind === 'subagent') return false;
    if (
      options.filter !== 'all' &&
      archiveFilterForSession(session, options.singleOperation, options.batchOperation) !==
        options.filter
    ) {
      return false;
    }
    if (!query) return true;
    return (
      session.title.toLocaleLowerCase().includes(query) ||
      session.description.toLocaleLowerCase().includes(query) ||
      options.semanticMatchIds.has(session.id)
    );
  });
}

export function toggleSelectedId(selectedIds: ReadonlySet<string>, sessionId: string): Set<string> {
  const next = new Set(selectedIds);
  if (next.has(sessionId)) next.delete(sessionId);
  else next.add(sessionId);
  return next;
}

export function reconcileVisibleSelection(
  selectedIds: ReadonlySet<string>,
  availableIds: readonly string[]
): Set<string> {
  const available = new Set(availableIds);
  return new Set([...selectedIds].filter((sessionId) => available.has(sessionId)));
}
