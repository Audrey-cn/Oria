import type {
  ChatSession,
  ConversationProfileHandoffRef,
  ConversationProfileHandoffSegment,
  ConversationProfileHandoffWorkflow,
} from '../../../entities/session';
import type { OriaCoreProfileHandoffCatalog, OriaCoreProfileHandoffReceipt } from './types';

const FALLBACK_SEGMENT_TITLE = 'Unavailable conversation';

function durableKey(identity: ConversationProfileHandoffRef): string {
  const profile =
    identity.profile === null ? 'null' : `profile:${identity.profile.length}:${identity.profile}`;
  return `${profile}\0${identity.storedSessionId.length}:${identity.storedSessionId}`;
}

function compareDurableKeys(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

export interface ProvisionalProfileHandoffSegmentMetadata {
  publicSessionId: string;
  storedSessionId: string;
  profile: string | null;
  workflowId?: string;
  handoffId?: string;
  handoffFrom?: ConversationProfileHandoffRef;
  handoffOrdinal?: number;
}

function canonicalIdentity(value: string): boolean {
  return value.length > 0 && value.trim() === value;
}

export function validProvisionalProfileHandoffWorkflowIds(
  sessions: readonly ProvisionalProfileHandoffSegmentMetadata[]
): ReadonlySet<string> {
  const groups = new Map<string, ProvisionalProfileHandoffSegmentMetadata[]>();
  for (const session of sessions) {
    if (!session.workflowId || !canonicalIdentity(session.workflowId)) continue;
    const group = groups.get(session.workflowId) ?? [];
    group.push(session);
    groups.set(session.workflowId, group);
  }

  const valid = new Set<string>();
  for (const [workflowId, group] of groups) {
    if (group.length < 2) continue;
    const publicIds = new Set<string>();
    const byDurable = new Map<string, ProvisionalProfileHandoffSegmentMetadata>();
    let ambiguous = false;
    for (const session of group) {
      const key = durableKey({
        profile: session.profile,
        storedSessionId: session.storedSessionId,
      });
      if (publicIds.has(session.publicSessionId) || byDurable.has(key)) {
        ambiguous = true;
        break;
      }
      publicIds.add(session.publicSessionId);
      byDurable.set(key, session);
    }
    if (ambiguous) continue;

    const roots = group.filter(
      (session) =>
        session.handoffOrdinal === 0 && !session.handoffId && session.handoffFrom === undefined
    );
    if (roots.length !== 1) continue;
    const root = roots[0]!;
    const rootKey = durableKey({ profile: root.profile, storedSessionId: root.storedSessionId });
    const byOrdinal = new Map<number, ProvisionalProfileHandoffSegmentMetadata>();
    const handoffIds = new Set<string>();
    byOrdinal.set(0, root);

    for (const session of group) {
      if (session === root) continue;
      const ordinal = session.handoffOrdinal;
      if (
        !session.handoffId ||
        !canonicalIdentity(session.handoffId) ||
        !session.handoffFrom ||
        !Number.isInteger(ordinal) ||
        ordinal! <= 0 ||
        byOrdinal.has(ordinal!) ||
        handoffIds.has(session.handoffId)
      ) {
        ambiguous = true;
        break;
      }
      byOrdinal.set(ordinal!, session);
      handoffIds.add(session.handoffId);
    }
    if (ambiguous || byOrdinal.size !== group.length) continue;
    if (
      [...byOrdinal.keys()]
        .sort((left, right) => left - right)
        .some((ordinal, index) => ordinal !== index)
    ) {
      continue;
    }

    const childrenBySource = new Map<string, string[]>();
    for (const session of group) {
      if (session === root) continue;
      const key = durableKey({
        profile: session.profile,
        storedSessionId: session.storedSessionId,
      });
      const sourceKey = durableKey(session.handoffFrom!);
      const source = byDurable.get(sourceKey);
      if (
        !source ||
        sourceKey === key ||
        source.handoffOrdinal === undefined ||
        source.handoffOrdinal >= session.handoffOrdinal!
      ) {
        ambiguous = true;
        break;
      }
      const children = childrenBySource.get(sourceKey) ?? [];
      children.push(key);
      childrenBySource.set(sourceKey, children);
    }
    if (ambiguous) continue;

    const reachable = new Set<string>();
    const visit = (key: string): void => {
      if (reachable.has(key)) return;
      reachable.add(key);
      for (const child of childrenBySource.get(key) ?? []) visit(child);
    };
    visit(rootKey);
    if (reachable.size === group.length) valid.add(workflowId);
  }
  return valid;
}

function archivedAt(receipt: OriaCoreProfileHandoffReceipt): Date | null {
  if (!receipt.archived) return null;
  const value = receipt.archivedAt ?? receipt.committedAt ?? receipt.preparedAt;
  if (!value) return new Date(0);
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? new Date(0) : parsed;
}

interface StructuralSegment {
  durable: ConversationProfileHandoffRef;
  handoffId: string | null;
  from: ConversationProfileHandoffRef | null;
  ordinal: number;
  fallbackTitle: string;
}

function compareHandoffs(
  left: OriaCoreProfileHandoffReceipt,
  right: OriaCoreProfileHandoffReceipt
): number {
  const leftIdentity = left.target ?? left.source;
  const rightIdentity = right.target ?? right.source;
  return (
    left.handoffOrdinal - right.handoffOrdinal ||
    durableKey(leftIdentity).localeCompare(durableKey(rightIdentity)) ||
    left.handoffId.localeCompare(right.handoffId)
  );
}

export function projectProfileHandoffWorkflows(
  sessions: readonly ChatSession[],
  catalog: OriaCoreProfileHandoffCatalog,
  availableProfiles: readonly (string | null)[]
): ConversationProfileHandoffWorkflow[] {
  const sessionsByDurable = new Map<string, ChatSession>();
  for (const session of sessions) {
    if (!session.storedSessionId) continue;
    const key = durableKey({
      profile: session.oriaCoreProfile ?? null,
      storedSessionId: session.storedSessionId,
    });
    if (!sessionsByDurable.has(key)) sessionsByDurable.set(key, session);
  }

  const tombstones = new Map(
    catalog.tombstones.map((entry) => [durableKey(entry), entry] as const)
  );
  const available = new Set(availableProfiles.map((profile) => profile ?? null));
  const seenWorkflows = new Set<string>();
  const projected: ConversationProfileHandoffWorkflow[] = [];

  for (const workflow of catalog.workflows) {
    if (seenWorkflows.has(workflow.workflowId)) continue;
    seenWorkflows.add(workflow.workflowId);
    const handoffs = catalog.handoffs
      .filter((handoff) => handoff.workflowId === workflow.workflowId)
      .sort(compareHandoffs);
    if (!handoffs.length) continue;

    const structural = new Map<string, StructuralSegment>();
    const root = handoffs[0]!.source;
    const rootKey = durableKey(root);
    structural.set(rootKey, {
      durable: root,
      handoffId: null,
      from: null,
      ordinal: 0,
      fallbackTitle: handoffs[0]!.sourceTombstoneTitle ?? workflow.title,
    });
    handoffs.forEach((handoff) => {
      if (!handoff.target) return;
      const targetKey = durableKey(handoff.target);
      structural.set(targetKey, {
        durable: handoff.target,
        handoffId: handoff.handoffId,
        from: handoff.source,
        ordinal: handoff.handoffOrdinal,
        fallbackTitle: handoff.title,
      });
    });

    if (structural.size < 2) continue;

    const segments = [...structural.values()]
      .sort(
        (left, right) =>
          left.ordinal - right.ordinal ||
          durableKey(left.durable).localeCompare(durableKey(right.durable))
      )
      .map<ConversationProfileHandoffSegment>((segment) => {
        const key = durableKey(segment.durable);
        const live = sessionsByDurable.get(key);
        const tombstone = tombstones.get(key);
        return {
          sessionId: live?.id ?? null,
          durable: segment.durable,
          handoffId: segment.handoffId,
          from: segment.from,
          ordinal: key === rootKey ? (live?.handoffOrdinal ?? 0) : segment.ordinal,
          title: live?.title ?? tombstone?.title ?? segment.fallbackTitle ?? FALLBACK_SEGMENT_TITLE,
          profileAvailable: available.has(segment.durable.profile),
          deleted: Boolean(tombstone),
        };
      });

    projected.push({
      workflowId: workflow.workflowId,
      title: workflow.title,
      root,
      segments,
      archivedAt: archivedAt(workflow),
    });
  }

  return projected;
}

/**
 * Builds a deliberately conservative first-frame workflow view from session-list metadata.
 * A partial or ambiguous chain stays as ordinary sidebar rows until the catalog is authoritative.
 */
export function projectProvisionalProfileHandoffWorkflows(
  sessions: readonly ChatSession[]
): ConversationProfileHandoffWorkflow[] {
  const rootSessions = sessions.filter(
    (session): session is ChatSession & { storedSessionId: string } =>
      session.kind !== 'subagent' && Boolean(session.storedSessionId)
  );
  const validWorkflowIds = validProvisionalProfileHandoffWorkflowIds(
    rootSessions.map((session) => ({
      publicSessionId: session.id,
      storedSessionId: session.storedSessionId,
      profile: session.oriaCoreProfile ?? null,
      ...(session.workflowId ? { workflowId: session.workflowId } : {}),
      ...(session.handoffId ? { handoffId: session.handoffId } : {}),
      ...(session.handoffFrom ? { handoffFrom: session.handoffFrom } : {}),
      ...(session.handoffOrdinal !== undefined ? { handoffOrdinal: session.handoffOrdinal } : {}),
    }))
  );
  const groups = new Map<string, ChatSession[]>();
  for (const session of rootSessions) {
    if (!session.workflowId || !validWorkflowIds.has(session.workflowId)) continue;
    const group = groups.get(session.workflowId) ?? [];
    group.push(session);
    groups.set(session.workflowId, group);
  }

  return [...groups.entries()]
    .sort(([left], [right]) => compareDurableKeys(left, right))
    .flatMap<ConversationProfileHandoffWorkflow>(([workflowId, candidates]) => {
      const byDurable = new Map<string, ChatSession>();
      for (const session of [...candidates].sort((left, right) =>
        compareDurableKeys(left.id, right.id)
      )) {
        const key = durableKey({
          profile: session.oriaCoreProfile ?? null,
          storedSessionId: session.storedSessionId!,
        });
        byDurable.set(key, session);
      }
      const rootSession = candidates.find((session) => session.handoffOrdinal === 0)!;

      const segments = [...byDurable.entries()]
        .sort(
          ([leftKey, left], [rightKey, right]) =>
            (left.handoffOrdinal ?? 0) - (right.handoffOrdinal ?? 0) ||
            compareDurableKeys(leftKey, rightKey)
        )
        .map<ConversationProfileHandoffSegment>(([, session]) => ({
          sessionId: session.id,
          durable: {
            profile: session.oriaCoreProfile ?? null,
            storedSessionId: session.storedSessionId!,
          },
          handoffId: session.handoffId ?? null,
          from: session.handoffFrom ?? null,
          ordinal: session.handoffOrdinal ?? 0,
          title: session.title,
          profileAvailable: true,
          deleted: false,
        }));

      return [
        {
          workflowId,
          title: rootSession.title,
          root: {
            profile: rootSession.oriaCoreProfile ?? null,
            storedSessionId: rootSession.storedSessionId!,
          },
          segments,
          archivedAt: null,
        },
      ];
    });
}
