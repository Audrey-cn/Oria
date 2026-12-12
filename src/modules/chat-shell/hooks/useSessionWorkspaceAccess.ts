import { useEffect, useState } from 'react';

export type SessionWorkspaceAccessStatus = 'idle' | 'activating' | 'ready' | 'error';

export interface SessionWorkspaceAccessState {
  sessionId: string;
  status: SessionWorkspaceAccessStatus;
  ready: boolean;
  error: string;
}

interface SessionWorkspaceActivationResult {
  ok: boolean;
  workspaceKind?: 'project' | 'projectless';
  error?: string;
}

export const initialSessionWorkspaceAccess: SessionWorkspaceAccessState = {
  sessionId: '',
  status: 'idle',
  ready: false,
  error: '',
};

export function beginSessionWorkspaceActivation(
  _current: SessionWorkspaceAccessState,
  sessionId: string
): SessionWorkspaceAccessState {
  return { sessionId, status: 'activating', ready: false, error: '' };
}

export function completeSessionWorkspaceActivation(
  current: SessionWorkspaceAccessState,
  sessionId: string,
  result: SessionWorkspaceActivationResult
): SessionWorkspaceAccessState {
  if (current.sessionId !== sessionId) return current;
  if (!result.ok) {
    return {
      sessionId,
      status: 'error',
      ready: false,
      error: result.error || 'Workspace activation failed.',
    };
  }
  return { sessionId, status: 'ready', ready: true, error: '' };
}

export function failSessionWorkspaceActivation(
  current: SessionWorkspaceAccessState,
  sessionId: string,
  error: unknown
): SessionWorkspaceAccessState {
  if (current.sessionId !== sessionId) return current;
  return {
    sessionId,
    status: 'error',
    ready: false,
    error: error instanceof Error ? error.message : 'Workspace activation failed.',
  };
}

export function useSessionWorkspaceAccess({
  sessionId,
  isElectron,
}: {
  sessionId: string;
  isElectron: boolean;
}): SessionWorkspaceAccessState {
  const [state, setState] = useState(initialSessionWorkspaceAccess);

  useEffect(() => {
    if (!sessionId) {
      setState(initialSessionWorkspaceAccess);
      return;
    }
    if (!isElectron) return;

    const activate = window.electronAPI?.filesystem?.activateSessionWorkspace;
    setState((current) => beginSessionWorkspaceActivation(current, sessionId));
    if (!activate) {
      setState((current) =>
        failSessionWorkspaceActivation(
          current,
          sessionId,
          new Error('Session workspace activation is unavailable.')
        )
      );
      return;
    }

    let cancelled = false;
    void activate(sessionId)
      .then((result) => {
        if (cancelled) return;
        setState((current) => completeSessionWorkspaceActivation(current, sessionId, result));
      })
      .catch((error) => {
        if (cancelled) return;
        setState((current) => failSessionWorkspaceActivation(current, sessionId, error));
      });
    return () => {
      cancelled = true;
    };
  }, [isElectron, sessionId]);

  if (!sessionId) return initialSessionWorkspaceAccess;
  if (!isElectron) return { sessionId, status: 'ready', ready: true, error: '' };
  if (state.sessionId !== sessionId) {
    return { sessionId, status: 'activating', ready: false, error: '' };
  }
  return state;
}
