import type { OriaCoreSessionView } from './types';

/**
 * Carried straight from the hermes gateway (tui_gateway.methods_session.session.list):
 * tool/kanban sources are deny-listed and archived sessions sit outside the active
 * list. The gateway keeps this authoritative — this predicate only prevents the
 * renderer from showing clickable rows hermes would never surface to a user.
 */
export const ORIA_CORE_DENIED_SESSION_SOURCES = new Set(['tool', 'kanban']);

export function isOriaCoreSessionOpenable(
  session: Pick<OriaCoreSessionView, 'source' | 'archived'>
): boolean {
  if (session.archived === true) return false;
  if (session.source != null && ORIA_CORE_DENIED_SESSION_SOURCES.has(session.source)) return false;
  return true;
}

export function openableOriaCoreSessions(
  sessions: readonly OriaCoreSessionView[]
): OriaCoreSessionView[] {
  return sessions.filter(isOriaCoreSessionOpenable);
}

/**
 * Resolves the deep-link target while keeping the gateway the openability authority:
 * a linked session that is absent from the recent list may still be present in the
 * archived partition (opened as-is), and a session absent from both lists (e.g. a
 * deny-listed tool session) still resolves to null so the caller can ask the gateway
 * directly instead of pre-refusing with a hard error.
 */
export function resolveOriaCoreLinkedSession(
  linkedSessionId: string,
  sessions: readonly OriaCoreSessionView[],
  archivedSessions: readonly OriaCoreSessionView[] | undefined
): OriaCoreSessionView | null {
  return (
    sessions.find((session) => session.sessionId === linkedSessionId) ??
    archivedSessions?.find((session) => session.sessionId === linkedSessionId) ??
    null
  );
}
