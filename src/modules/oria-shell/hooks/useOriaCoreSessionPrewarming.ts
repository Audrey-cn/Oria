import { useEffect, useMemo, useRef } from 'react';
import {
  projectOriaCoreHistory,
  projectOriaCoreProductMessages,
} from '../model/projectOriaCoreProductShell';
import { prewarmRecentSessions } from '../model/sessionHistoryCache';
import type { OriaCoreHistoryMessageView, OriaCoreSessionView } from '../model/types';

const FALLBACK_TIMESTAMP = new Date(0).toISOString();
const RECENT_PROMPT_LIMIT = 50;
const NO_SESSIONS: readonly OriaCoreSessionView[] = [];

export function useOriaCoreSessionPrewarming(
  listed: readonly OriaCoreSessionView[],
  enabled: boolean
): void {
  // Current bridges use bounded page prefetch. Skip the legacy sort and
  // timestamp index entirely while that path owns startup.
  const sessions = enabled ? listed : NO_SESSIONS;
  const timestampsRef = useRef(new Map<string, string>());
  useEffect(() => {
    timestampsRef.current = new Map(
      sessions.flatMap((session) =>
        session.updatedAt ? [[session.sessionId, session.updatedAt] as const] : []
      )
    );
  }, [sessions]);

  // Token events may replace the session objects without changing the queue.
  // Keep the effect keyed by the selected ids, rather than object identity.
  const recentSessionIds = useMemo(
    () =>
      JSON.stringify(
        [...sessions]
          .sort(
            (a, b) => (Date.parse(b.updatedAt ?? '') || 0) - (Date.parse(a.updatedAt ?? '') || 0)
          )
          .slice(0, 8)
          .map((session) => session.sessionId)
      ),
    [sessions]
  );

  useEffect(() => {
    if (!enabled) return;
    return prewarmRecentSessions(
      JSON.parse(recentSessionIds) as string[],
      async (sessionId, signal) => {
        const api = window.electronAPI.oriaCore;
        let history: OriaCoreHistoryMessageView[];
        if (api.getHistoryTimeline && api.getAnchoredHistory) {
          // Listed-session reads never activate or claim background ownership.
          // Timeline entries are human prompt anchors, not transcript rows.
          let afterRowId = 0;
          let recentPrompts: number[] = [];
          for (;;) {
            signal.throwIfAborted();
            const page = await api.getHistoryTimeline({ sessionId, afterRowId });
            signal.throwIfAborted();
            recentPrompts = [...recentPrompts, ...page.entries.map((entry) => entry.rowId)].slice(
              -RECENT_PROMPT_LIMIT
            );
            if (page.nextCursor === null) break;
            if (page.nextCursor <= afterRowId) throw new Error('Invalid history timeline cursor');
            afterRowId = page.nextCursor;
          }

          const newestPrompt = recentPrompts.at(-1);
          if (newestPrompt === undefined) {
            // An empty prompt index cannot prove an empty transcript.
            throw new Error('No human history anchor available for prewarm');
          }
          const newest = await api.getAnchoredHistory({ sessionId, rowId: newestPrompt });
          signal.throwIfAborted();
          if (newest.hasNewer === true) {
            // A single turn can exceed the endpoint's 100-row page. Its tail
            // requires foreground ownership; leave this session cold instead.
            throw new Error('Newest history turn exceeds the prewarm page');
          }
          history = newest.messages;

          // Try one bounded earlier anchor for a fuller suffix. Only accept it
          // when it also reaches the tail; otherwise retain the newest turn.
          if (recentPrompts.length > 1) {
            signal.throwIfAborted();
            const earlier = await api.getAnchoredHistory({
              sessionId,
              rowId: recentPrompts[0],
            });
            signal.throwIfAborted();
            if (earlier.hasNewer !== true) history = earlier.messages;
          }
        } else {
          // Legacy hosts may only allow already-owned sessions. A denial is
          // swallowed by the shared prewarmer and foreground hydration retries.
          signal.throwIfAborted();
          history = await api.getHistory(sessionId);
        }
        signal.throwIfAborted();
        const timestamp = timestampsRef.current.get(sessionId) ?? FALLBACK_TIMESTAMP;
        return projectOriaCoreProductMessages(
          projectOriaCoreHistory(history, sessionId, timestamp).messages,
          timestamp
        );
      }
    );
  }, [enabled, recentSessionIds]);
}
