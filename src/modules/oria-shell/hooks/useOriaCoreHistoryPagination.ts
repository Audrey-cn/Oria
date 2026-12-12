import { useCallback } from 'react';
import {
  mergeOriaCoreHistoryProjection,
  prependOlderOriaCoreHistory,
  projectOriaCoreHistory,
} from '../model/projectOriaCoreProductShell';
import { errorMessage } from './useOriaCoreChatAuthority';
import { readWorkbenchSnapshot } from '../model/workbenchSessionReads';
import type { OriaCoreChatStatePorts } from './oriaCoreChatPorts';

export function useOriaCoreHistoryPagination(
  state: Pick<
    OriaCoreChatStatePorts,
    | 'activeSessionRef'
    | 'sessionTimestampRef'
    | 'cachedHistoryRef'
    | 'historyPageRef'
    | 'setProjection'
    | 'setError'
  >
) {
  const {
    activeSessionRef,
    sessionTimestampRef,
    cachedHistoryRef,
    historyPageRef,
    setProjection,
    setError,
  } = state;

  const loadMoreMessages = useCallback(async () => {
    const sessionId = activeSessionRef.current;
    if (!sessionId) return false;
    const fallbackTimestamp =
      sessionTimestampRef.current.get(sessionId) ?? new Date(0).toISOString();
    const page = historyPageRef.current;
    const api = window.electronAPI.oriaCore;
    const readWindow = api.getHistoryWindow;
    if (page?.sessionId === sessionId && readWindow) {
      const cursor = page.cursor;
      if (cursor === null || page.pending) return false;
      const isCurrent = () =>
        historyPageRef.current === page &&
        activeSessionRef.current === sessionId &&
        window.electronAPI.oriaCore === api;
      page.pending = true;
      try {
        const older = await readWorkbenchSnapshot(
          () => readWindow({ sessionId, beforeRowId: cursor }),
          isCurrent,
          sessionId
        );
        if (!isCurrent()) return false;
        page.cursor = older.previousCursor;
        const recent = cachedHistoryRef.current.get(sessionId) ?? [];
        const recentRows = new Set(
          recent.flatMap((message) => (message.rowId === undefined ? [] : [message.rowId]))
        );
        const history = [
          ...older.messages.filter(
            (message) => message.rowId === undefined || !recentRows.has(message.rowId)
          ),
          ...recent,
        ];
        cachedHistoryRef.current.set(sessionId, history);
        const projected = projectOriaCoreHistory(history, sessionId, fallbackTimestamp);
        setProjection((current) => {
          if (historyPageRef.current !== page || current.activeSessionId !== sessionId)
            return current;
          return {
            ...current,
            ...mergeOriaCoreHistoryProjection(current, projected),
            hiddenMessageCount: Number(older.previousCursor !== null),
          };
        });
        return projected.messages.length > 0;
      } catch (cause) {
        if (isCurrent()) setError((current) => current ?? errorMessage(cause));
        return false;
      } finally {
        page.pending = false;
      }
    }
    const history = cachedHistoryRef.current.get(sessionId);
    if (!history) return false;
    setProjection((current) =>
      cachedHistoryRef.current.get(sessionId) === history
        ? prependOlderOriaCoreHistory(current, history, sessionId, fallbackTimestamp)
        : current
    );
    return true;
  }, [
    activeSessionRef,
    cachedHistoryRef,
    historyPageRef,
    sessionTimestampRef,
    setError,
    setProjection,
  ]);

  return loadMoreMessages;
}
