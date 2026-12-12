import { useCallback, useEffect, useMemo, useRef, type Dispatch, type SetStateAction } from 'react';
import type { AgentMode, ChatSession } from '../../../entities/session';
import { normalizeSessionMode } from '../../../features/session-management';

interface UseCurrentSessionDerivationParams {
  sessions: ChatSession[];
  currentSessionId: string;
  isLoading: boolean;
  drafts: Record<string, string>;
  setDrafts: Dispatch<SetStateAction<Record<string, string>>>;
}

function emptyCurrentSession(): ChatSession {
  return {
    id: '',
    title: '',
    description: '',
    updatedAt: new Date(),
    mode: 'auto',
    messages: [],
  };
}

function fallbackSession(): ChatSession {
  return {
    id: '',
    title: '',
    description: '',
    updatedAt: new Date(),
    mode: 'auto' as AgentMode,
    messages: [],
  };
}

export function useCurrentSessionDerivation({
  sessions,
  currentSessionId,
  isLoading,
  drafts,
  setDrafts,
}: UseCurrentSessionDerivationParams) {
  const currentSession = useMemo((): ChatSession => {
    if (isLoading) return emptyCurrentSession();

    const fallback = sessions[0] ?? fallbackSession();
    const session = sessions.find((item) => item.id === currentSessionId) ?? fallback;
    return { ...session, mode: normalizeSessionMode(session.mode) };
  }, [currentSessionId, sessions, isLoading]);

  const input = currentSession.id ? (drafts[currentSession.id] ?? '') : '';
  const inputRef = useRef(input);

  useEffect(() => {
    inputRef.current = input;
  }, [input]);

  const setInput = useCallback(
    (value: string) => {
      if (!currentSession.id) return;
      setDrafts((current) => ({ ...current, [currentSession.id]: value }));
    },
    [currentSession.id, setDrafts]
  );

  return {
    currentSession,
    input,
    inputRef,
    setInput,
  };
}
