import { useCallback } from 'react';
import {
  isUnconfirmedWorkbenchSend,
  submitWorkbenchPrompt,
} from '../model/workbenchPromptAdmission';
import { useAppStore } from '../../../stores/useAppStore';
import { observeReasoningRuntimeEvent } from '../model/reasoningRuntimeFallback';
import type { OriaCoreSessionWorkspaceRequest } from '../model/types';
import { addOriaCoreOptimisticCommittedSession } from '../model/projectOriaCoreProductShell';
import { replayBufferedPendingPrompt } from '../model/projectOriaCoreEvent';
import {
  emptyOriaCoreLiveTurn,
  forgetOriaCoreLiveTurn,
  parkOriaCoreLiveTurn,
} from '../model/oriaCoreLiveTurn';
import { OriaCoreSessionCreationAuthority, errorMessage } from './useOriaCoreChatAuthority';
import type {
  OriaCoreConversationStartInput,
  OriaCoreConversationStartResult,
  OriaCoreCreatedSession,
  OriaCoreSessionCreateOptions,
  OriaCoreSessionCreationIntent,
  OriaCoreSessionRefreshResult,
} from './useOriaCoreChatAuthority';

import type {
  OriaCoreChatStatePorts,
  OriaCoreHydrateSession,
  OriaCoreRefreshSessions,
} from './oriaCoreChatPorts';

export function useOriaCoreConversationCreation(
  state: Pick<
    OriaCoreChatStatePorts,
    | 'activeSessionRef'
    | 'activeWorkspaceSessionRef'
    | 'sessionTimestampRef'
    | 'sessionWorkspaceKindRef'
    | 'sessionProjectIdRef'
    | 'sessionCwdRef'
    | 'sessionIdentityRef'
    | 'sessionOrderRef'
    | 'hydrationGenerationRef'
    | 'userIntentGenerationRef'
    | 'pendingHydrationRef'
    | 'sessionRefreshVersionRef'
    | 'setProjection'
    | 'setError'
    | 'setQueueOwnerSessionId'
    | 'setProvisionalSessionId'
  >,
  hydrateSession: OriaCoreHydrateSession,
  refreshSessions: OriaCoreRefreshSessions
) {
  const {
    activeSessionRef,
    activeWorkspaceSessionRef,
    sessionTimestampRef,
    sessionWorkspaceKindRef,
    sessionProjectIdRef,
    sessionCwdRef,
    sessionIdentityRef,
    sessionOrderRef,
    hydrationGenerationRef,
    userIntentGenerationRef,
    pendingHydrationRef,
    sessionRefreshVersionRef,
    setProjection,
    setError,
    setQueueOwnerSessionId,
    setProvisionalSessionId,
  } = state;

  const beginSessionCreationIntent = useCallback(
    (): OriaCoreSessionCreationIntent => ({ generation: ++userIntentGenerationRef.current }),
    [userIntentGenerationRef]
  );
  const invalidateSessionCreationIntent = useCallback(() => {
    userIntentGenerationRef.current += 1;
  }, [userIntentGenerationRef]);
  const isSessionCreationIntentCurrent = useCallback(
    (intent: OriaCoreSessionCreationIntent) =>
      intent.generation === userIntentGenerationRef.current,
    [userIntentGenerationRef]
  );

  const enterNewConversationDraft = useCallback(() => {
    userIntentGenerationRef.current += 1;
    hydrationGenerationRef.current += 1;
    pendingHydrationRef.current = null;
    activeSessionRef.current = null;
    setQueueOwnerSessionId(null);
    setProjection((current) => ({
      ...parkOriaCoreLiveTurn(current),
      ...emptyOriaCoreLiveTurn(),
      activeSessionId: null,
      pendingPrompt: null,
    }));
  }, [
    activeSessionRef,
    hydrationGenerationRef,
    pendingHydrationRef,
    setProjection,
    setQueueOwnerSessionId,
    userIntentGenerationRef,
  ]);

  const closeCreatedRuntime = useCallback(
    async (api: ElectronAPI['oriaCore'], sessionId: string): Promise<string | null> => {
      try {
        if (window.electronAPI.oriaCore !== api) return null;
        await api.closeSession(sessionId);
        return null;
      } catch (cause) {
        return errorMessage(cause);
      }
    },
    []
  );

  const commitCreatedConversation = useCallback(
    (created: OriaCoreCreatedSession, optimisticUserMessage: string, createdAt: string) => {
      // A refresh that listed sessions before first-prompt acceptance must not publish afterward.
      sessionRefreshVersionRef.current += 1;
      sessionTimestampRef.current.set(created.sessionId, createdAt);
      sessionWorkspaceKindRef.current.set(created.sessionId, created.workspaceKind);
      sessionProjectIdRef.current.set(created.sessionId, created.projectId);
      sessionCwdRef.current.set(created.sessionId, created.cwd);
      sessionIdentityRef.current.set(created.sessionId, {
        profile: created.profile,
        storedSessionId: created.storedSessionId,
      });
      sessionOrderRef.current = [
        created.sessionId,
        ...sessionOrderRef.current.filter((sessionId) => sessionId !== created.sessionId),
      ];
      activeSessionRef.current = created.sessionId;
      activeWorkspaceSessionRef.current =
        created.workspaceKind === 'project' ? created.sessionId : null;
      setQueueOwnerSessionId(created.sessionId);
      setProvisionalSessionId(null);
      // R11-D06: the first prompt's clarify/sudo/secret request can arrive
      // before this commit — replay whatever was buffered for the session.
      setProjection((current) => {
        const live = current.liveTurnsBySession?.get(created.sessionId);
        const next = forgetOriaCoreLiveTurn(current, created.sessionId);
        return replayBufferedPendingPrompt(
          {
            ...(current.activeSessionId === created.sessionId ? next : parkOriaCoreLiveTurn(next)),
            ...emptyOriaCoreLiveTurn(),
            thinkingStartedAt: Date.now(),
            activeTurnStatus: 'running',
            ...live,
            sessions: [
              {
                sessionId: created.sessionId,
                storedSessionId: created.storedSessionId,
                parentSessionId: null,
                title: optimisticUserMessage.slice(0, 28),
                workspaceKind: created.workspaceKind,
                projectId: created.projectId,
                cwd: created.cwd,
                profile: created.profile,
                updatedAt: createdAt,
                pinned: false,
                semanticArchive: null,
              },
              ...current.sessions.filter((session) => session.sessionId !== created.sessionId),
            ],
            activeSessionId: created.sessionId,
            messages: [
              {
                id: `user-${Date.now()}`,
                role: 'user',
                content: optimisticUserMessage,
                timestamp: createdAt,
              },
              ...(live?.messages ?? []),
            ],
            pendingPrompt: null,
          },
          created.sessionId
        );
      });
    },
    [
      activeSessionRef,
      activeWorkspaceSessionRef,
      sessionCwdRef,
      sessionIdentityRef,
      sessionOrderRef,
      sessionProjectIdRef,
      sessionRefreshVersionRef,
      sessionTimestampRef,
      sessionWorkspaceKindRef,
      setProjection,
      setProvisionalSessionId,
      setQueueOwnerSessionId,
    ]
  );

  const startConversation = useCallback(
    async (input: OriaCoreConversationStartInput): Promise<OriaCoreConversationStartResult> => {
      const trimmed = input.text.trim();
      if (!trimmed) {
        const error = 'Oria Core conversation prompt is empty.';
        setError(error);
        return { status: 'failed', error };
      }
      if (!isSessionCreationIntentCurrent(input.intent)) return { status: 'abandoned' };

      setError(null);
      const api = window.electronAPI.oriaCore;
      let created: OriaCoreCreatedSession;
      try {
        created = await new OriaCoreSessionCreationAuthority({
          createSession: (creationInput) =>
            api.createSession({
              ...creationInput,
              workbenchStyle: true,
              ...(useAppStore.getState().settings.skillCreationMode === 'curated'
                ? { skillCreationMode: 'curated' as const }
                : {}),
            }),
        }).create(input.workspace, input.options);
      } catch (cause) {
        if (!isSessionCreationIntentCurrent(input.intent)) return { status: 'abandoned' };
        const error = errorMessage(cause);
        setError(error);
        return { status: 'failed', error };
      }

      if (window.electronAPI.oriaCore !== api) return { status: 'abandoned' };
      if (!isSessionCreationIntentCurrent(input.intent)) {
        const closeError = await closeCreatedRuntime(api, created.sessionId);
        if (closeError) setError(closeError);
        return { status: 'abandoned' };
      }

      let runtimeAcceptedByDraft = true;
      try {
        runtimeAcceptedByDraft = input.onRuntimeCreated?.() !== false;
      } catch (cause) {
        const closeError = await closeCreatedRuntime(api, created.sessionId);
        const error = [errorMessage(cause), closeError].filter(Boolean).join('; ');
        setError(error);
        return { status: 'failed', error };
      }
      if (!runtimeAcceptedByDraft) {
        const closeError = await closeCreatedRuntime(api, created.sessionId);
        if (closeError) setError(closeError);
        return { status: 'abandoned' };
      }

      // Bind security before the first admission. A draft is not an existing
      // session, and its policy must not depend on a later UI hydration effect.
      if (input.permissionMode) {
        try {
          const receipt = await api.setPermissionMode({
            sessionId: created.sessionId,
            ...input.permissionMode,
          });
          if (
            receipt.currentModeId !== input.permissionMode.modeId ||
            (input.permissionMode.executionPolicy &&
              receipt.executionPolicy !== input.permissionMode.executionPolicy)
          )
            throw new Error('Conversation security policy acknowledgement did not match.');
        } catch (cause) {
          const closeError = await closeCreatedRuntime(api, created.sessionId);
          const error = [errorMessage(cause), closeError].filter(Boolean).join('; ');
          setError(error);
          return { status: 'failed', error };
        }
        if (!isSessionCreationIntentCurrent(input.intent)) {
          const closeError = await closeCreatedRuntime(api, created.sessionId);
          if (closeError) setError(closeError);
          return { status: 'abandoned' };
        }
      }

      if (window.electronAPI.oriaCore !== api) return { status: 'abandoned' };
      try {
        const status = await submitWorkbenchPrompt(
          activeSessionRef,
          api,
          created.sessionId,
          created,
          trimmed,
          input.attachmentPaths ?? []
        );
        if (window.electronAPI.oriaCore !== api) return { status: 'accepted-stale' };
        if (status === 'completed') {
          if (!isSessionCreationIntentCurrent(input.intent)) return { status: 'accepted-stale' };
          // The existing conversation owns the completed turn. Hydrate its history without
          // fabricating another optimistic user row or a new running turn.
          return { status: 'accepted-reconciled', sessionId: created.sessionId };
        }
      } catch (cause) {
        if (window.electronAPI.oriaCore !== api)
          return { status: 'uncertain', error: 'ORIA_CORE_ADMISSION_UNKNOWN' };
        const submitError = errorMessage(cause);
        observeReasoningRuntimeEvent({
          session_id: created.sessionId,
          type: 'error',
          payload: { message: submitError },
          receivedAt: Date.now(),
        });
        // A catalog row proves only that the session was created. Missing rows can
        // also be hidden or capped. Neither is evidence about this submission.
        const uncertain = isUnconfirmedWorkbenchSend(cause);
        try {
          await refreshSessions({ requiredProfiles: [created.profile] });
        } catch {
          // A failed sidebar read cannot change the admission outcome.
        }
        if (uncertain || /(?:^|: )ORIA_CORE_ADMISSION_ENDED$/.test(submitError)) {
          const error = uncertain ? 'ORIA_CORE_ADMISSION_UNKNOWN' : 'ORIA_CORE_ADMISSION_ENDED';
          if (isSessionCreationIntentCurrent(input.intent)) setError(error);
          return { status: 'uncertain', error };
        }

        const closeError = await closeCreatedRuntime(api, created.sessionId);
        if (!isSessionCreationIntentCurrent(input.intent)) {
          if (closeError) setError(closeError);
          return { status: 'abandoned' };
        }
        const error = [submitError, closeError].filter(Boolean).join('; ');
        setError(error);
        return { status: 'failed', error };
      }

      if (!isSessionCreationIntentCurrent(input.intent)) {
        try {
          await refreshSessions({ requiredProfiles: [created.profile] });
        } catch (cause) {
          setError(errorMessage(cause));
        }
        return { status: 'accepted-stale' };
      }

      commitCreatedConversation(created, trimmed, new Date().toISOString());
      return { status: 'committed', sessionId: created.sessionId };
    },
    [
      activeSessionRef,
      closeCreatedRuntime,
      commitCreatedConversation,
      isSessionCreationIntentCurrent,
      refreshSessions,
      setError,
    ]
  );

  const createSession = useCallback(
    async (
      workspace: OriaCoreSessionWorkspaceRequest,
      options?: OriaCoreSessionCreateOptions,
      reservedIntent?: OriaCoreSessionCreationIntent
    ) => {
      const createUserIntent = reservedIntent?.generation ?? ++userIntentGenerationRef.current;
      setError(null);
      try {
        const created = await new OriaCoreSessionCreationAuthority({
          createSession: (input) =>
            window.electronAPI.oriaCore.createSession({
              ...input,
              workbenchStyle: true,
              ...(useAppStore.getState().settings.skillCreationMode === 'curated'
                ? { skillCreationMode: 'curated' as const }
                : {}),
            }),
        }).create(workspace, options, {
          generation: createUserIntent,
          isCurrent: (generation) => generation === userIntentGenerationRef.current,
        });
        if (createUserIntent !== userIntentGenerationRef.current) {
          try {
            await window.electronAPI.oriaCore.closeSession(created.sessionId);
          } catch (cause) {
            setError(cause instanceof Error ? cause.message : String(cause));
          }
          return null;
        }
        const createdAt = new Date().toISOString();
        sessionTimestampRef.current.set(created.sessionId, createdAt);
        sessionWorkspaceKindRef.current.set(created.sessionId, created.workspaceKind);
        sessionProjectIdRef.current.set(created.sessionId, created.projectId);
        sessionCwdRef.current.set(created.sessionId, created.cwd);
        sessionIdentityRef.current.set(created.sessionId, {
          profile: created.profile,
          storedSessionId: created.storedSessionId,
        });
        sessionOrderRef.current = [
          created.sessionId,
          ...sessionOrderRef.current.filter((sessionId) => sessionId !== created.sessionId),
        ];
        setProvisionalSessionId(created.sessionId);
        setProjection((current) =>
          addOriaCoreOptimisticCommittedSession(current, {
            sessionId: created.sessionId,
            storedSessionId: created.storedSessionId,
            parentSessionId: null,
            title: null,
            workspaceKind: created.workspaceKind,
            projectId: created.projectId,
            cwd: created.cwd,
            profile: created.profile,
            updatedAt: createdAt,
            pinned: false,
            semanticArchive: null,
          })
        );
        const hydration = await hydrateSession(created.sessionId, {
          expectedUserIntent: createUserIntent,
        });
        if (hydration.status === 'stale') {
          setProvisionalSessionId((current) => (current === created.sessionId ? null : current));
        }
        if (hydration.status === 'error') {
          let rollbackMessage = hydration.message;
          try {
            await window.electronAPI.oriaCore.closeSession(created.sessionId);
          } catch (cause) {
            rollbackMessage = `${rollbackMessage}; ${cause instanceof Error ? cause.message : String(cause)}`;
          }
          sessionTimestampRef.current.delete(created.sessionId);
          sessionProjectIdRef.current.delete(created.sessionId);
          sessionCwdRef.current.delete(created.sessionId);
          sessionOrderRef.current = sessionOrderRef.current.filter(
            (sessionId) => sessionId !== created.sessionId
          );
          let refreshed: OriaCoreSessionRefreshResult | null = null;
          try {
            refreshed = await refreshSessions();
          } catch (cause) {
            rollbackMessage = `${rollbackMessage}; ${cause instanceof Error ? cause.message : String(cause)}`;
          }
          if (createUserIntent !== userIntentGenerationRef.current) {
            if (!refreshed) {
              setProjection((current) => ({
                ...current,
                sessions: current.sessions.filter(
                  (session) => session.sessionId !== created.sessionId
                ),
              }));
            }
            return null;
          }
          if (refreshed?.status === 'stale') {
            setError(rollbackMessage);
            return null;
          }
          hydrationGenerationRef.current += 1;
          pendingHydrationRef.current = null;
          activeSessionRef.current = null;
          setQueueOwnerSessionId(null);
          setProjection((current) => ({
            ...current,
            sessions:
              refreshed?.sessions ??
              current.sessions.filter((session) => session.sessionId !== created.sessionId),
            activeSessionId: null,
            messages: [],
            streamingText: '',
            assistantStreamAccum: '',
            sealedStreamOffset: 0,
            streamSegmentId: 0,
            tools: [],
            pendingPrompt: null,
            activeTurnStatus: 'idle',
          }));
          setError(rollbackMessage);
          return null;
        }
        return created.sessionId;
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
        return null;
      }
    },
    [
      activeSessionRef,
      hydrateSession,
      hydrationGenerationRef,
      pendingHydrationRef,
      refreshSessions,
      sessionCwdRef,
      sessionIdentityRef,
      sessionOrderRef,
      sessionProjectIdRef,
      sessionTimestampRef,
      sessionWorkspaceKindRef,
      setError,
      setProjection,
      setProvisionalSessionId,
      setQueueOwnerSessionId,
      userIntentGenerationRef,
    ]
  );

  const branchSession = useCallback(
    async (sourceSessionId: string, anchorRowId?: number): Promise<boolean> => {
      const branchUserIntent = ++userIntentGenerationRef.current;
      setError(null);
      try {
        const created =
          anchorRowId === undefined
            ? await window.electronAPI.oriaCore.branchSession(sourceSessionId)
            : await window.electronAPI.oriaCore.branchSession(sourceSessionId, anchorRowId);
        if (branchUserIntent !== userIntentGenerationRef.current) return false;
        const createdAt = new Date().toISOString();
        sessionTimestampRef.current.set(created.sessionId, createdAt);
        sessionWorkspaceKindRef.current.set(created.sessionId, created.workspaceKind);
        sessionProjectIdRef.current.set(created.sessionId, created.projectId);
        sessionCwdRef.current.set(created.sessionId, created.cwd);
        sessionIdentityRef.current.set(created.sessionId, {
          profile: created.profile,
          storedSessionId: created.storedSessionId,
        });
        sessionOrderRef.current = [
          created.sessionId,
          ...sessionOrderRef.current.filter((sessionId) => sessionId !== created.sessionId),
        ];
        const refreshed = await refreshSessions();
        if (refreshed.status === 'stale') return false;
        const hydration = await hydrateSession(created.sessionId, {
          expectedUserIntent: branchUserIntent,
        });
        return hydration.status === 'success';
      } catch (cause) {
        if (branchUserIntent === userIntentGenerationRef.current) setError(errorMessage(cause));
        return false;
      }
    },
    [
      hydrateSession,
      refreshSessions,
      sessionCwdRef,
      sessionIdentityRef,
      sessionOrderRef,
      sessionProjectIdRef,
      sessionTimestampRef,
      sessionWorkspaceKindRef,
      setError,
      userIntentGenerationRef,
    ]
  );

  return {
    beginSessionCreationIntent,
    invalidateSessionCreationIntent,
    isSessionCreationIntentCurrent,
    enterNewConversationDraft,
    startConversation,
    createSession,
    branchSession,
  };
}
