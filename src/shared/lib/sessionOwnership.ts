/** Structural metadata shared by native sessions and product discovery views. */
export interface SessionOwnershipMetadata {
  id?: string;
  sessionId?: string;
  storedSessionId?: string;
  title?: string | null;
  workspaceKind?: 'project' | 'projectless';
  profile?: string | null;
  oriaCoreProfile?: string | null;
  parentSessionId?: string | null;
  discoveryOwner?: 'bot' | 'workbench';
  source?: string | null;
  kind?: string;
  conversationKind?: string;
  isGroup?: boolean;
  participants?: readonly string[];
  canonicalSessionId?: string | null;
  canonicalSessionResolvedId?: string | null;
}

export function isBotGroupConversation(value: SessionOwnershipMetadata): boolean {
  return (
    value.kind === 'group' ||
    value.conversationKind === 'group' ||
    value.isGroup === true ||
    value.source === 'group' ||
    value.source === 'multi-bot' ||
    (value.participants?.length ?? 0) > 1
  );
}

/** Canonical IDs are profile-wide hints; only the row matching one belongs to Bot. */
function directlyBotOwned(session: SessionOwnershipMetadata): boolean {
  if (session.discoveryOwner) return session.discoveryOwner === 'bot';
  if (session.workspaceKind !== 'projectless') return false;
  const identities = [session.id, session.sessionId, session.storedSessionId];
  const canonical = [session.canonicalSessionId, session.canonicalSessionResolvedId].some(
    (id) => typeof id === 'string' && id.length > 0 && identities.includes(id)
  );
  return (
    canonical ||
    session.title?.trim() === 'Bot Chat' ||
    isBotGroupConversation(session) ||
    session.kind === 'digest' ||
    session.conversationKind === 'digest' ||
    /^(?:bot(?:[.:_-]?(?:chat|group|digest))?|digest|cron|routine|scheduled)(?:[.:_-]|$)/i.test(
      session.source ?? ''
    )
  );
}

function profileKey(session: SessionOwnershipMetadata): string | null {
  const profile = session.profile !== undefined ? session.profile : session.oriaCoreProfile;
  return profile?.toLowerCase() === 'default' ? null : (profile ?? null);
}

function identityKey(session: SessionOwnershipMetadata, id: string): string {
  return JSON.stringify([profileKey(session), id]);
}

function navigationId(session: SessionOwnershipMetadata): string | undefined {
  return session.sessionId ?? session.id ?? session.storedSessionId;
}

/**
 * Discovery ownership includes Bot lineage/digest rows, while keeping the complete
 * source list intact for direct Inspect, navigation and runtime hydration.
 */
export function botOwnedSessionIds(
  sessions: readonly SessionOwnershipMetadata[]
): ReadonlySet<string> {
  const children = new Map<string, SessionOwnershipMetadata[]>();
  for (const session of sessions) {
    if (!session.parentSessionId) continue;
    const key = identityKey(session, session.parentSessionId);
    const siblings = children.get(key);
    if (siblings) siblings.push(session);
    else children.set(key, [session]);
  }
  const pending = sessions.filter(directlyBotOwned);
  const visited = new Set<SessionOwnershipMetadata>();
  const ids = new Set<string>();
  for (let index = 0; index < pending.length; index += 1) {
    const session = pending[index];
    if (visited.has(session)) continue;
    visited.add(session);
    const id = navigationId(session);
    if (id) ids.add(id);
    for (const identity of [session.id, session.sessionId, session.storedSessionId]) {
      if (!identity) continue;
      for (const child of children.get(identityKey(session, identity)) ?? []) {
        if (child.discoveryOwner === 'workbench' || child.workspaceKind !== 'projectless') continue;
        pending.push(child);
      }
    }
  }
  return ids;
}

/** Use only at discovery surfaces; never replace the runtime's session collection. */
export function workbenchDiscoverySessions<T extends SessionOwnershipMetadata>(
  sessions: readonly T[]
): T[] {
  const botIds = botOwnedSessionIds(sessions);
  return sessions.filter((session) => {
    const id = navigationId(session);
    return !id || !botIds.has(id);
  });
}
