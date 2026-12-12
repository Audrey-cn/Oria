import type { AgentMode, MessageSource } from '../../../entities/session';
import type { ContextControlState, PlanStep } from '../../../entities/run';
import type { ModelPreferences } from '../../../types';
import type { AdvisoryDelegationHint } from '../../desktop-bridge';
import {
  buildAgentUnavailableMessage,
  buildPlanModeResponse,
  buildPlanPrompt,
  extractPlanSteps,
} from '../../../features/session-management';
import { sendAgentMessage } from '../../desktop-bridge';
import type { ChatMessage } from '../types';

interface SendGuard {
  canUseAgent?: boolean;
  reason?: string;
}

interface SendRuntimeContext {
  displayInputOverride?: string;
  projectContext?: {
    name: string;
    rootPath: string;
  };
  attachmentPaths?: string[];
  recentFilePaths?: string[];
  contextControls?: ContextControlState;
  modelPreferences?: ModelPreferences;
  modelProvider?: string;
  modelName?: string;
  kernelId?: string;
  advisory?: AdvisoryDelegationHint;
}

export interface AssistantResponseParams {
  sessionId: string;
  prompt: string;
  promptForPlan: string;
  activeMode: AgentMode;
  guard?: SendGuard;
  runtimeContext?: SendRuntimeContext;
  messageIds?: {
    user: string;
    assistant: string;
  };
}

export interface AssistantResponse {
  id?: string;
  content: string;
  planSteps?: PlanStep[];
  source?: MessageSource;
  metadata?: ChatMessage['metadata'];
}

async function sendAgentMessageWithMetadata(input: Parameters<typeof sendAgentMessage>[0]) {
  type Metadata = ChatMessage['metadata'];
  let finishMetadata: Metadata;
  const unsubscribe = window.electronAPI?.agent?.onFinish?.(
    (event: { sessionId: string; metadata?: Metadata }) => {
      if (event.sessionId === input.sessionId && event.metadata) {
        finishMetadata = event.metadata;
      }
    }
  );

  try {
    const response: AgentMessageResponse & { metadata?: Metadata } = await sendAgentMessage(input);
    const metadata = finishMetadata
      ? { ...finishMetadata, ...response.metadata }
      : response.metadata;
    return { ...response, metadata };
  } finally {
    unsubscribe?.();
  }
}

export async function buildAssistantResponse(
  params: AssistantResponseParams
): Promise<AssistantResponse> {
  const { sessionId, prompt, promptForPlan, activeMode, guard, runtimeContext, messageIds } =
    params;

  if (guard?.canUseAgent === false) {
    return activeMode === 'plan'
      ? { id: messageIds?.assistant, ...buildPlanModeResponse(promptForPlan), source: 'fallback' }
      : {
          id: messageIds?.assistant,
          content: buildAgentUnavailableMessage(guard.reason),
          source: 'fallback',
        };
  }

  if (activeMode === 'plan') {
    try {
      const { id, content, source, metadata } = await sendAgentMessageWithMetadata({
        sessionId,
        message: buildPlanPrompt(promptForPlan || prompt),
        originalUserMessage: runtimeContext?.displayInputOverride ?? (promptForPlan || prompt),
        mode: 'plan',
        projectContext: runtimeContext?.projectContext,
        attachmentPaths: runtimeContext?.attachmentPaths,
        recentFilePaths: runtimeContext?.recentFilePaths,
        contextControls: runtimeContext?.contextControls,
        modelProvider: runtimeContext?.modelProvider,
        modelName: runtimeContext?.modelName,
        kernelId: runtimeContext?.kernelId,
        advisory: runtimeContext?.advisory,
        messageIds,
        modelPreferences: {
          intelligence: runtimeContext?.modelPreferences?.intelligence ?? 'standard',
          speed: 'fast',
          thinking: 'auto',
        },
      });
      const planSteps = extractPlanSteps(content);
      if (planSteps.length > 0) {
        return { id, content, planSteps, source, ...(metadata ? { metadata } : {}) };
      }
      const fallbackPlan = buildPlanModeResponse(promptForPlan);
      return {
        id: messageIds?.assistant ?? id,
        // The bridge has already persisted response.content under this ID.
        // Keep that canonical text and fall back only for plan metadata.
        content,
        planSteps: fallbackPlan.planSteps,
        source,
        ...(metadata ? { metadata } : {}),
      };
    } catch {
      return {
        id: messageIds?.assistant,
        ...buildPlanModeResponse(promptForPlan),
        source: 'fallback',
      };
    }
  }

  const { id, content, source, metadata } = await sendAgentMessageWithMetadata({
    sessionId,
    message: activeMode === 'act' ? `Act on this request: ${prompt}` : prompt,
    originalUserMessage: runtimeContext?.displayInputOverride ?? (promptForPlan || prompt),
    projectContext: runtimeContext?.projectContext,
    attachmentPaths: runtimeContext?.attachmentPaths,
    recentFilePaths: runtimeContext?.recentFilePaths,
    contextControls: runtimeContext?.contextControls,
    modelPreferences: runtimeContext?.modelPreferences,
    modelProvider: runtimeContext?.modelProvider,
    modelName: runtimeContext?.modelName,
    kernelId: runtimeContext?.kernelId,
    advisory: runtimeContext?.advisory,
    messageIds,
  });

  return { id, content, source, ...(metadata ? { metadata } : {}) };
}
