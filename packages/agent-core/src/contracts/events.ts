/**
 * RuntimeEvent — the seq-able runtime event the loop publishes to the EventBus.
 * The Electron side maps these to
 * `AgentKernelEvent` (then the existing event-mapper → `AgentRunEventPayload`).
 */

import type { AgentToolResult } from './tools';

export type StopReason = 'stop' | 'max_tokens' | 'max_steps' | 'tool_storm' | 'aborted' | 'error';

/**
 * Envelope stamped onto every event at emit time by the RuntimeEventRecorder:
 * an owning turn id, a monotonic per-turn sequence number, and an ISO timestamp. Lets a consumer
 * that reads the persisted backlog then subscribes detect/repair gaps.
 */
export interface RuntimeEventMeta {
  seq?: number;
  at?: string;
  turnId?: string;
}

export interface TurnStartEvent {
  type: 'turn.start';
  turnId: string;
}

export interface AssistantDeltaEvent {
  type: 'assistant.delta';
  text: string;
}

export interface AssistantCompleteEvent {
  type: 'assistant.complete';
  text: string;
}

export interface AssistantReasoningStartEvent {
  type: 'assistant.reasoning.start';
}

export interface AssistantReasoningDeltaEvent {
  type: 'assistant.reasoning.delta';
  text: string;
}

export interface AssistantReasoningCompleteEvent {
  type: 'assistant.reasoning.complete';
  text: string;
}

export interface ToolCallStartedEvent {
  type: 'tool_call.started';
  toolCallId: string;
  toolName: string;
  input: Record<string, unknown>;
}

export interface ToolCallFinishedEvent {
  type: 'tool_call.finished';
  toolCallId: string;
  toolName: string;
  output: string;
  isError?: boolean;
  /** Risk classification and approval decision returned by the execution boundary. */
  metadata?: NonNullable<AgentToolResult['metadata']>;
}

export interface UsageEvent {
  type: 'usage';
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export interface ModelCallStartedEvent {
  type: 'model_call.started';
  modelCallId: string;
  attempt: number;
}

export interface ModelCallCompletedEvent {
  type: 'model_call.completed';
  modelCallId: string;
  attempt: number;
  outcome: 'success' | 'error' | 'aborted';
}

export interface TurnCompletedEvent {
  type: 'turn.completed';
  turnId: string;
  text: string;
  stopReason: StopReason;
}

export interface ErrorEvent {
  type: 'error';
  message: string;
}

/** Emitted once per distinct capability downshift caused by runtime repair feedback. */
export interface HarnessProfileAdaptedEvent {
  type: 'harness.profile.adapted';
  wireFormat: string;
  toolCallingTier: string;
  maxRecommendedTools: number;
  supportsParallelToolCalls: boolean;
  repairCount: number;
  malformedErrorCount: number;
}

export type WorkflowStepEventStatus = 'started' | 'completed' | 'failed';

/**
 * Live workflow-orchestrator progress. Workflow steps run outside a turn's
 * EventBus, so this is forwarded by the composition root to the renderer's
 * runtime run-event stream instead of being a `RuntimeEvent` union member.
 */
export interface WorkflowStepEvent {
  workflowId: string;
  stepId: string;
  phase?: string;
  status: WorkflowStepEventStatus;
  durationMs: number;
  summary?: string;
  error?: string;
}

export type RuntimeEvent = (
  | TurnStartEvent
  | AssistantDeltaEvent
  | AssistantCompleteEvent
  | AssistantReasoningStartEvent
  | AssistantReasoningDeltaEvent
  | AssistantReasoningCompleteEvent
  | ToolCallStartedEvent
  | ToolCallFinishedEvent
  | ModelCallStartedEvent
  | ModelCallCompletedEvent
  | UsageEvent
  | TurnCompletedEvent
  | HarnessProfileAdaptedEvent
  | ErrorEvent
) &
  RuntimeEventMeta;
