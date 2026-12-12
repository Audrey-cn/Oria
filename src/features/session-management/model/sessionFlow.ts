import type { ChatMessage, ChatSession, AgentMode, MessageSource } from '../../../entities/session';
import type { PlanStep } from '../../../entities/run';
import {
  withMessagesTruncatedToMessageIndex,
  withSessionMeta,
  withMessageAdded,
  withPlanStepsUpdated,
  withSessionMode,
} from './sessionUpdates';
import { createUserMessage, createAssistantMessage, NEW_CHAT_TITLE } from './sessionMessages';

interface PreparedUserPromptParams {
  prompt: string;
  attachmentPaths?: string[];
}

interface PreparedUserMessageResult {
  userMessage: ChatMessage;
  session: ChatSession;
}

interface RegenerationTarget {
  messagesToDelete: ChatMessage[];
  session: ChatSession;
}

interface PlanApprovalTransition {
  nextSession: ChatSession;
  updatedPlanSteps: PlanStep[];
  executionPrompt: string;
  displayPrompt: string;
}

interface SendMessageTransition {
  trimmed: string;
  activeMode: AgentMode;
  messageWithContext: string;
  userMessage: ChatMessage;
  session: ChatSession;
}

interface RegenerateTransition {
  trimmed: string;
  messagesToDelete: ChatMessage[];
  session: ChatSession;
}

interface AssistantMessageTransition {
  assistantMessage: ChatMessage;
  nextSession: ChatSession;
}

export function buildUserPromptWithAttachments({
  prompt,
  attachmentPaths = [],
}: PreparedUserPromptParams): string {
  const attachmentBlock = attachmentPaths.length
    ? `\n\nAttached files for this turn:\n${attachmentPaths.map((filePath) => `- ${filePath}`).join('\n')}`
    : '';

  return `${prompt}${attachmentBlock}`;
}

export function buildSendMessageTransition(
  session: ChatSession,
  rawInput: string,
  attachmentPaths?: string[],
  modeOverride?: AgentMode,
  displayInput?: string
): SendMessageTransition | undefined {
  const trimmed = rawInput.trim();
  if (!trimmed) return undefined;

  const activeMode = modeOverride ?? session.mode;
  const displayTrimmed = displayInput?.trim() || trimmed;
  const messageWithContext = buildUserPromptWithAttachments({
    prompt: trimmed,
    attachmentPaths,
  });
  const { userMessage, session: nextSession } = addUserMessageToSession(
    session,
    displayTrimmed,
    messageWithContext,
    displayTrimmed
  );

  return {
    trimmed: displayTrimmed,
    activeMode,
    messageWithContext,
    userMessage,
    session: nextSession,
  };
}

export function addUserMessageToSession(
  session: ChatSession,
  rawPrompt: string,
  promptWithContext: string,
  displayContent = promptWithContext
): PreparedUserMessageResult {
  const userMessage = createUserMessage(displayContent);

  let nextSession = withMessageAdded(session, userMessage);
  nextSession = withSessionMeta(nextSession, { description: 'Updated just now' });

  if (session.title === NEW_CHAT_TITLE) {
    nextSession = withSessionMeta(nextSession, { title: rawPrompt.slice(0, 28) });
  }

  return { userMessage, session: nextSession };
}

export function buildRegenerateTransition(
  session: ChatSession,
  messageId: string,
  newContent: string
): RegenerateTransition | undefined {
  const regenTarget = prepareRegenerateTarget(session, messageId, newContent);
  if (!regenTarget) return undefined;

  return {
    trimmed: newContent.trim(),
    messagesToDelete: regenTarget.messagesToDelete,
    session: regenTarget.session,
  };
}

export function buildAssistantMessageTransition(
  session: ChatSession,
  content: string,
  planSteps?: PlanStep[],
  description = 'Assistant responded',
  source?: MessageSource,
  messageId?: string
): AssistantMessageTransition {
  const assistantMessage = createAssistantMessage(content, planSteps, source, messageId);

  return {
    assistantMessage,
    nextSession: withSessionMeta(withMessageAdded(session, assistantMessage), {
      description,
    }),
  };
}

function prepareRegenerateTarget(
  session: ChatSession,
  messageId: string,
  newContent: string
): RegenerationTarget | undefined {
  const messageIndex = session.messages.findIndex((message) => message.id === messageId);
  if (messageIndex < 0) return undefined;

  const targetMessage = session.messages[messageIndex];
  if (!targetMessage || targetMessage.role !== 'user') return undefined;

  const messagesToDelete = session.messages.slice(messageIndex + 1);
  const replacement = { ...targetMessage, content: newContent };

  const nextSession = withSessionMeta(
    withMessagesTruncatedToMessageIndex(session, messageIndex, replacement),
    { description: 'Regenerating response' }
  );

  return { messagesToDelete, session: nextSession };
}

export function buildPlanApprovalTransition(
  session: ChatSession,
  messageId: string
): PlanApprovalTransition | undefined {
  const planMessage = session.messages.find((message) => message.id === messageId);
  if (!planMessage?.planSteps) {
    return undefined;
  }

  const updatedPlanSteps = planMessage.planSteps.map((step, index) => ({
    ...step,
    inProgress: index === 0,
  }));
  const numberedPlan = planMessage.planSteps
    .map((step, index) => `${index + 1}. ${step.description}`)
    .join('\n');
  const executionPrompt = [
    'Act on the approved plan below.',
    'Use it as the execution checklist, update files or run tools only as needed, and verify the result before reporting back.',
    '',
    'Approved plan:',
    numberedPlan,
  ].join('\n');
  const displayPrompt = ['Execute approved plan:', '', numberedPlan].join('\n');

  return {
    nextSession: withSessionMode(withPlanStepsUpdated(session, messageId, updatedPlanSteps), 'act'),
    updatedPlanSteps,
    executionPrompt,
    displayPrompt,
  };
}

export function buildPlanApprovedNotice(): string {
  return 'Plan approved. Starting execution now.';
}
