import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { AgentMode, ChatSession, MessageSource } from '../../../entities/session';
import type { ContextControlState, PlanStep } from '../../../entities/run';
import type { ModelPreferences } from '../../../types';
import type { AdvisoryDelegationHint } from '../../desktop-bridge';
import type { useDatabase } from '../../../hooks/useDatabase';
import {
  buildAssistantMessageTransition,
  buildPlanApprovalTransition,
  buildRegenerateTransition,
  buildSendMessageTransition,
  createTurnMessageIds,
  withMessageContentUpdated,
  withMessageRemoved,
  withPlanStepsUpdated,
  withSessionMode,
} from '../../../features/session-management';
import { buildAssistantResponse, type AssistantResponse } from '../services/assistantResponse';
import { errorMessage, markPlanStepsComplete, markPlanStepsFailed } from './sessionPlanState';
import {
  persistMessageContent,
  persistMessageDeletion,
  persistMessageWithSessionMetadata,
  persistPlanSteps,
  persistPlanStepsWithSessionMetadata,
  persistRegeneratedTurnWithSessionMetadata,
  persistSessionMetadata,
  rebaseSessionUpdate,
  resolvePersistedPlanFailureSession,
} from './sessionMessagePersistence';

type DatabaseController = ReturnType<typeof useDatabase>;
type SessionListSetter = (
  updater: ChatSession[] | ((items: ChatSession[]) => ChatSession[])
) => void;

function buildFinalAssistantMessageTransition(
  session: ChatSession,
  response: AssistantResponse,
  description: string,
  fallbackMessageId?: string
) {
  const transition = buildAssistantMessageTransition(
    session,
    response.content,
    response.planSteps,
    description,
    response.source,
    response.id ?? fallbackMessageId
  );
  if (response.metadata) {
    // The transition shares this new message with nextSession.messages.
    Object.assign(transition.assistantMessage, { metadata: response.metadata });
  }
  return transition;
}

export interface SendGuard {
  canUseAgent?: boolean;
  reason?: string;
}

export interface SendRuntimeContext {
  inputOverride?: string;
  displayInputOverride?: string;
  clearDraft?: boolean;
  projectContext?: {
    name: string;
    rootPath: string;
  };
  attachmentPaths?: string[];
  extraContextSections?: string[];
  displayContextLabels?: string[];
  recentFilePaths?: string[];
  contextControls?: ContextControlState;
  modelPreferences?: ModelPreferences;
  modelProvider?: string;
  modelName?: string;
  kernelId?: string;
  advisory?: AdvisoryDelegationHint;
}

export interface PlanExecutionObserver {
  onExecutionEvent?: (event: {
    messageId: string;
    status: 'running' | 'complete' | 'error';
    steps: PlanStep[];
    error?: string;
  }) => void;
}

interface UseSessionMessageActionsParams {
  db: DatabaseController;
  currentSession: ChatSession;
  currentSessionIdRef: MutableRefObject<string>;
  inputRef: MutableRefObject<string>;
  isApplyingPlanRef: MutableRefObject<boolean>;
  respondingSessionIdsRef: MutableRefObject<Set<string>>;
  sessionsRef: MutableRefObject<ChatSession[]>;
  setDrafts: Dispatch<SetStateAction<Record<string, string>>>;
  setSessionResponding: (sessionId: string, responding: boolean) => void;
  setSessions: SessionListSetter;
}

export function useSessionMessageActions({
  db,
  currentSession,
  currentSessionIdRef,
  inputRef,
  isApplyingPlanRef,
  respondingSessionIdsRef,
  sessionsRef,
  setDrafts,
  setSessionResponding,
  setSessions,
}: UseSessionMessageActionsParams) {
  const replaceSessionById = useCallback(
    (sessionId: string, baseSession: ChatSession, nextSession: ChatSession) => {
      if (!sessionId) return;

      setSessions((items) =>
        items.map((session) =>
          session.id === sessionId
            ? rebaseSessionUpdate(baseSession, session, nextSession)
            : session
        )
      );
    },
    [setSessions]
  );

  const updateSessionById = useCallback(
    async (sessionId: string, updater: (session: ChatSession) => ChatSession): Promise<boolean> => {
      if (!sessionId) return false;

      const session = sessionsRef.current.find((item) => item.id === sessionId);
      if (!session) return false;

      const updated = updater(session);
      if (!(await persistSessionMetadata(db, updated))) return false;

      replaceSessionById(sessionId, session, updated);
      return true;
    },
    [db, replaceSessionById, sessionsRef]
  );

  const updateCurrentSession = useCallback(
    (updater: (session: ChatSession) => ChatSession): Promise<boolean> => {
      return updateSessionById(currentSessionIdRef.current, updater);
    },
    [currentSessionIdRef, updateSessionById]
  );

  const generateAssistantResponse = useCallback(
    async (
      sessionId: string,
      prompt: string,
      promptForPlan: string,
      activeMode: AgentMode,
      guard?: SendGuard,
      runtimeContext?: SendRuntimeContext,
      messageIds?: { user: string; assistant: string }
    ): Promise<AssistantResponse> => {
      return buildAssistantResponse({
        sessionId,
        prompt,
        promptForPlan,
        activeMode,
        guard,
        runtimeContext,
        messageIds,
      });
    },
    []
  );

  const appendAssistantMessage = useCallback(
    async (
      response: AssistantResponse,
      description: string,
      targetSessionId = currentSessionIdRef.current,
      fallbackMessageId?: string
    ) => {
      if (!targetSessionId) return false;

      const targetSession = sessionsRef.current.find((session) => session.id === targetSessionId);
      if (!targetSession) return false;

      const { assistantMessage, nextSession } = buildFinalAssistantMessageTransition(
        targetSession,
        response,
        description,
        fallbackMessageId
      );

      if (
        !(await persistMessageWithSessionMetadata({
          db,
          message: assistantMessage,
          sessionId: targetSessionId,
          nextSession,
        }))
      )
        return false;

      replaceSessionById(targetSessionId, targetSession, nextSession);
      return true;
    },
    [currentSessionIdRef, db, replaceSessionById, sessionsRef]
  );

  const appendAgentError = useCallback(
    async (
      error: unknown,
      description = 'AgentBridge failed',
      source?: MessageSource,
      targetSessionId?: string,
      messageId?: string
    ) => {
      const message = error instanceof Error ? error.message : 'Unknown AgentBridge error';
      return appendAssistantMessage(
        { id: messageId, content: `AgentBridge failed: ${message}`, source },
        description,
        targetSessionId
      );
    },
    [appendAssistantMessage]
  );

  const setCurrentSessionMode = useCallback(
    async (mode: AgentMode) => {
      await updateCurrentSession((session) => withSessionMode(session, mode));
    },
    [updateCurrentSession]
  );

  const editMessage = useCallback(
    async (messageId: string, newContent: string) => {
      if (!(await persistMessageContent(db, messageId, newContent))) return;
      replaceSessionById(
        currentSessionIdRef.current,
        currentSession,
        withMessageContentUpdated(currentSession, messageId, newContent)
      );
    },
    [currentSession, currentSessionIdRef, db, replaceSessionById]
  );

  const deleteMessage = useCallback(
    async (messageId: string) => {
      if (!(await persistMessageDeletion(db, messageId))) return;
      replaceSessionById(
        currentSessionIdRef.current,
        currentSession,
        withMessageRemoved(currentSession, messageId)
      );
    },
    [currentSession, currentSessionIdRef, db, replaceSessionById]
  );

  const editMessageAndRegenerate = useCallback(
    async (
      messageId: string,
      newContent: string,
      guard?: SendGuard,
      runtimeContext?: SendRuntimeContext
    ) => {
      const trimmed = newContent.trim();
      const targetSession = currentSession;
      const targetSessionId = targetSession.id;
      if (!trimmed || !targetSessionId || respondingSessionIdsRef.current.size > 0) return;

      const regenTransition = buildRegenerateTransition(targetSession, messageId, trimmed);
      if (!regenTransition) return;
      const originalMessage = targetSession.messages.find((message) => message.id === messageId);
      if (!originalMessage) return;
      const turnMessageIds = createTurnMessageIds(messageId);
      setSessionResponding(targetSessionId, true);

      try {
        if (
          !(await persistRegeneratedTurnWithSessionMetadata({
            db,
            originalMessage,
            replacementContent: trimmed,
            messagesToDelete: regenTransition.messagesToDelete,
            sessionId: targetSessionId,
            nextSession: regenTransition.session,
          }))
        ) {
          throw new Error('Unable to persist regenerated messages.');
        }
        replaceSessionById(targetSessionId, targetSession, regenTransition.session);

        const response = await generateAssistantResponse(
          targetSessionId,
          regenTransition.trimmed,
          trimmed,
          targetSession.mode,
          guard,
          runtimeContext,
          turnMessageIds
        );
        if (
          !(await appendAssistantMessage(
            response,
            'Assistant regenerated',
            targetSessionId,
            turnMessageIds.assistant
          ))
        ) {
          throw new Error('Unable to persist regenerated assistant response.');
        }
      } catch (error) {
        await appendAgentError(
          error,
          'Regenerate failed',
          'fallback',
          targetSessionId,
          turnMessageIds.assistant
        );
      } finally {
        setSessionResponding(targetSessionId, false);
      }
    },
    [
      appendAgentError,
      appendAssistantMessage,
      currentSession,
      db,
      generateAssistantResponse,
      replaceSessionById,
      respondingSessionIdsRef,
      setSessionResponding,
    ]
  );

  const applyPlan = useCallback(
    async (
      messageId: string,
      guard?: SendGuard,
      runtimeContext?: SendRuntimeContext,
      observer?: PlanExecutionObserver
    ) => {
      const latestSession =
        sessionsRef.current.find((session) => session.id === currentSessionIdRef.current) ??
        currentSession;
      const targetSessionId = latestSession.id;
      const approval = buildPlanApprovalTransition(latestSession, messageId);
      const planMessage = latestSession.messages.find((message) => message.id === messageId);
      if (
        !approval ||
        !planMessage?.planSteps ||
        !targetSessionId ||
        isApplyingPlanRef.current ||
        respondingSessionIdsRef.current.size > 0
      )
        return;

      isApplyingPlanRef.current = true;
      setSessionResponding(targetSessionId, true);
      let executionSession = approval.nextSession;
      let committedSession = latestSession;
      let assistantIdForTurn: string | undefined;

      try {
        if (
          !(await persistPlanStepsWithSessionMetadata({
            db,
            messageId,
            nextPlanSteps: approval.updatedPlanSteps,
            previousPlanSteps: planMessage.planSteps,
            nextSession: approval.nextSession,
          }))
        ) {
          throw new Error('Unable to persist plan approval.');
        }
        replaceSessionById(targetSessionId, latestSession, executionSession);
        committedSession = executionSession;
        observer?.onExecutionEvent?.({
          messageId,
          status: 'running',
          steps: approval.updatedPlanSteps,
        });

        const draft = buildSendMessageTransition(
          approval.nextSession,
          approval.executionPrompt,
          [],
          'act',
          approval.displayPrompt
        );
        if (!draft) return;
        const turnMessageIds = createTurnMessageIds(draft.userMessage.id);
        assistantIdForTurn = turnMessageIds.assistant;

        if (
          !(await persistMessageWithSessionMetadata({
            db,
            message: draft.userMessage,
            sessionId: targetSessionId,
            nextSession: draft.session,
          }))
        ) {
          throw new Error('Unable to persist plan execution request.');
        }
        executionSession = draft.session;
        replaceSessionById(targetSessionId, committedSession, executionSession);
        committedSession = executionSession;

        const response = await generateAssistantResponse(
          targetSessionId,
          draft.messageWithContext,
          draft.trimmed,
          'act',
          guard,
          runtimeContext,
          turnMessageIds
        );
        const completedPlanSteps = markPlanStepsComplete(approval.updatedPlanSteps);
        const completedSession = withPlanStepsUpdated(
          executionSession,
          messageId,
          completedPlanSteps
        );
        if (!(await persistPlanSteps(db, messageId, completedPlanSteps))) {
          throw new Error('Unable to persist completed plan steps.');
        }
        replaceSessionById(targetSessionId, executionSession, completedSession);
        committedSession = completedSession;
        observer?.onExecutionEvent?.({
          messageId,
          status: 'complete',
          steps: completedPlanSteps,
        });
        const { assistantMessage, nextSession } = buildFinalAssistantMessageTransition(
          completedSession,
          response,
          'Plan executed',
          turnMessageIds.assistant
        );
        if (
          !(await persistMessageWithSessionMetadata({
            db,
            message: assistantMessage,
            sessionId: targetSessionId,
            nextSession,
          }))
        ) {
          throw new Error('Unable to persist plan execution response.');
        }
        replaceSessionById(targetSessionId, completedSession, nextSession);
        committedSession = nextSession;
      } catch (error) {
        const failedPlanSteps = markPlanStepsFailed(approval.updatedPlanSteps);
        const failedSession = withPlanStepsUpdated(committedSession, messageId, failedPlanSteps);
        const failedStepsPersisted = await persistPlanSteps(db, messageId, failedPlanSteps);
        const sessionForFallback = resolvePersistedPlanFailureSession(
          committedSession,
          failedSession,
          failedStepsPersisted
        );
        if (failedStepsPersisted) {
          replaceSessionById(targetSessionId, committedSession, failedSession);
          committedSession = failedSession;
          observer?.onExecutionEvent?.({
            messageId,
            status: 'error',
            steps: failedPlanSteps,
            error: errorMessage(error),
          });
        }
        const { assistantMessage, nextSession } = buildAssistantMessageTransition(
          sessionForFallback,
          `AgentBridge failed: ${errorMessage(error)}`,
          undefined,
          'Plan execution failed',
          'fallback',
          assistantIdForTurn
        );
        if (
          await persistMessageWithSessionMetadata({
            db,
            message: assistantMessage,
            sessionId: targetSessionId,
            nextSession,
          })
        ) {
          replaceSessionById(targetSessionId, sessionForFallback, nextSession);
          committedSession = nextSession;
        }
      } finally {
        isApplyingPlanRef.current = false;
        setSessionResponding(targetSessionId, false);
      }
    },
    [
      currentSession,
      currentSessionIdRef,
      db,
      generateAssistantResponse,
      isApplyingPlanRef,
      replaceSessionById,
      respondingSessionIdsRef,
      sessionsRef,
      setSessionResponding,
    ]
  );

  const sendMessage = useCallback(
    async (
      modeOverride?: AgentMode,
      guard?: SendGuard,
      runtimeContext?: SendRuntimeContext
    ): Promise<boolean> => {
      const rawInput = runtimeContext?.inputOverride ?? inputRef.current;
      const trimmed = rawInput.trim();
      const displayInput = (runtimeContext?.displayInputOverride ?? rawInput).trim();
      const extraContextSections =
        runtimeContext?.extraContextSections?.filter((item) => item.trim()) ?? [];
      const targetSession = currentSession;
      const targetSessionId = targetSession.id;
      if (
        (!trimmed && extraContextSections.length === 0) ||
        !targetSessionId ||
        respondingSessionIdsRef.current.size > 0
      )
        return false;

      const activeMode = modeOverride ?? targetSession.mode;
      const attachmentPaths = runtimeContext?.attachmentPaths ?? [];
      const displayContextLabels =
        runtimeContext?.displayContextLabels?.filter((item) => item.trim()) ?? [];
      const displayPrompt = [displayInput, ...displayContextLabels.map((label) => `[${label}]`)]
        .filter(Boolean)
        .join('\n\n');
      const promptWithHiddenContext = [trimmed || displayPrompt, ...extraContextSections]
        .filter(Boolean)
        .join('\n\n');
      const draft = buildSendMessageTransition(
        targetSession,
        promptWithHiddenContext,
        attachmentPaths,
        activeMode,
        displayPrompt
      );
      if (!draft) return false;

      if (
        !(await persistMessageWithSessionMetadata({
          db,
          message: draft.userMessage,
          sessionId: targetSessionId,
          nextSession: draft.session,
        }))
      )
        return false;
      replaceSessionById(targetSessionId, targetSession, draft.session);

      if (runtimeContext?.clearDraft !== false) {
        setDrafts((current) => {
          const next = { ...current };
          delete next[targetSessionId];
          return next;
        });
      }
      setSessionResponding(targetSessionId, true);
      const turnMessageIds = createTurnMessageIds(draft.userMessage.id);

      void (async () => {
        try {
          const response = await generateAssistantResponse(
            targetSessionId,
            draft.messageWithContext,
            draft.trimmed,
            draft.activeMode,
            guard,
            runtimeContext,
            turnMessageIds
          );
          if (
            !(await appendAssistantMessage(
              response,
              'Assistant responded',
              targetSessionId,
              turnMessageIds.assistant
            ))
          ) {
            throw new Error('Unable to persist assistant response.');
          }
        } catch (error) {
          await appendAgentError(
            error,
            'AgentBridge failed',
            'fallback',
            targetSessionId,
            turnMessageIds.assistant
          );
        } finally {
          setSessionResponding(targetSessionId, false);
        }
      })().catch((error) => {
        console.warn('[ChatShell] Unable to record agent failure:', error);
      });
      return true;
    },
    [
      appendAgentError,
      appendAssistantMessage,
      currentSession,
      db,
      generateAssistantResponse,
      inputRef,
      replaceSessionById,
      respondingSessionIdsRef,
      setDrafts,
      setSessionResponding,
    ]
  );

  return {
    applyPlan,
    deleteMessage,
    editMessage,
    editMessageAndRegenerate,
    sendMessage,
    setCurrentSessionMode,
  };
}
