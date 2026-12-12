import {
  useEffect,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import type { ChatSession } from '../../../entities/session';
import type { useDatabase } from '../../../hooks/useDatabase';
import { createAutoSession } from '../../../features/session-management';
import { initialSessions } from '../services/mockSessions';
import { hydratePersistedSessions, resolveSessionsAfterHydration } from './sessionPersistence';
import {
  createHydrationCoordinator,
  readHydrationSnapshotUntilStable,
} from './hydrationCoordinator';

type DatabaseController = ReturnType<typeof useDatabase>;

interface UseSessionHydrationParams {
  db: DatabaseController;
  hydrationAttempt: number;
  sessionMembershipVersionRef: MutableRefObject<number>;
  sessionsRef: MutableRefObject<ChatSession[]>;
  hydrateMessages: (session: ChatSession) => Promise<ChatSession>;
  requestedSessionIdRef: MutableRefObject<string>;
  setArchivedSessions: Dispatch<SetStateAction<ChatSession[]>>;
  setCurrentSessionId: Dispatch<SetStateAction<string>>;
  setHydrationError: Dispatch<SetStateAction<Error | null>>;
  setIsLoading: Dispatch<SetStateAction<boolean>>;
  setSessions: Dispatch<SetStateAction<ChatSession[]>>;
}

export function useSessionHydration({
  db,
  hydrationAttempt,
  sessionMembershipVersionRef,
  sessionsRef,
  hydrateMessages,
  requestedSessionIdRef,
  setArchivedSessions,
  setCurrentSessionId,
  setHydrationError,
  setIsLoading,
  setSessions,
}: UseSessionHydrationParams) {
  const coordinatorRef = useRef<ReturnType<typeof createHydrationCoordinator> | null>(null);
  if (!coordinatorRef.current) {
    coordinatorRef.current = createHydrationCoordinator();
  }

  useEffect(() => {
    let disposed = false;

    const loadSessions = async () => {
      setIsLoading(true);

      while (!disposed) {
        const hydrated = await coordinatorRef.current!.run(() =>
          readHydrationSnapshotUntilStable(
            () =>
              hydratePersistedSessions({
                db,
                hydrateMessages,
                initialSessions,
                requestedSessionId: requestedSessionIdRef.current,
                createAutoSession,
              }),
            () => sessionMembershipVersionRef.current
          )
        );
        if (disposed) return;

        // A mutation can finish in the microtask gap after the stable read
        // resolves. Do not commit that now-stale snapshot; read again instead.
        if (hydrated.membershipVersion !== sessionMembershipVersionRef.current) continue;

        const result = hydrated.snapshot;
        const latestSessions = resolveSessionsAfterHydration(result, sessionsRef.current);
        if (!result.error) {
          setSessions((current) => resolveSessionsAfterHydration(result, current));
          setArchivedSessions(result.archivedSessions);
        }
        setHydrationError(result.error);
        setCurrentSessionId((current) =>
          result.error
            ? current
            : latestSessions.some((session) => session.id === current)
              ? current
              : result.currentSessionId
        );
        setIsLoading(false);
        return;
      }
    };

    void loadSessions();

    return () => {
      disposed = true;
    };
  }, [
    db,
    hydrationAttempt,
    sessionMembershipVersionRef,
    sessionsRef,
    hydrateMessages,
    requestedSessionIdRef,
    setArchivedSessions,
    setCurrentSessionId,
    setHydrationError,
    setIsLoading,
    setSessions,
  ]);
}
