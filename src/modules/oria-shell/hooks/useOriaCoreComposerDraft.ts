import { useCallback, useState, type SetStateAction } from 'react';
import type { OriaCoreChatProjection } from '../model/types';

/** Keep unsent text in this window. Late submit receipts update their original owner. */
export function useOriaCoreComposerDraft(projection: OriaCoreChatProjection) {
  const { activeSessionId } = projection;
  const session =
    projection.sessions.find((item) => item.sessionId === activeSessionId) ??
    projection.archivedSessions?.find((item) => item.sessionId === activeSessionId);
  const owner = session
    ? JSON.stringify(['stored', session.profile, session.storedSessionId])
    : JSON.stringify(['unresolved', activeSessionId]);
  const [drafts, setDrafts] = useState(() => new Map<string, string>());
  const setDraft = useCallback(
    (update: SetStateAction<string>) => {
      setDrafts((previous) => {
        const current = previous.get(owner) ?? '';
        const text = typeof update === 'function' ? update(current) : update;
        if (current === text) return previous;
        const next = new Map(previous);
        if (text) next.set(owner, text);
        else next.delete(owner);
        return next;
      });
    },
    [owner]
  );
  return [drafts.get(owner) ?? '', setDraft] as const;
}
