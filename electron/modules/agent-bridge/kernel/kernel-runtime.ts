import {
  classifyExecutionFailure,
  type ExecutionFailureCode,
  type ExecutionFailureMetadata,
} from '@oria/agent-core';
import type { AgentRunEventPayload } from '../types';
import type { AgentRunResultLike } from '../types-internal';
import { isWorkspaceContractViolationMessage, workspaceContractViolationRunEvent } from '../utils';
import { kernelEventToRunEvent } from './event-mapper';
import { createFileArtifactTracker } from './file-artifact-tracker';
import type { AgentKernelEvent, AgentKernelInput, AgentKernelRunHandle } from './types';

type ToolGatewayRequest = Extract<AgentKernelEvent, { type: 'tool_gateway:request' }>;
type ToolGatewayCancel = Extract<AgentKernelEvent, { type: 'tool_gateway:cancel' }>;
type ApprovalRequest = Extract<AgentKernelEvent, { type: 'approval_request' }>;

export type KernelRuntimeFailureCode = ExecutionFailureCode;

/** Stable task-level error that survives the kernel/orchestrator boundary. */
export class KernelRuntimeError extends Error {
  readonly name = 'KernelRuntimeError';

  constructor(
    readonly failure: ExecutionFailureMetadata,
    message: string,
    readonly detail?: string,
    readonly stopReason?: string
  ) {
    super(message);
  }

  get code(): KernelRuntimeFailureCode {
    return this.failure.code;
  }

  get retryable(): boolean {
    return this.failure.retryable;
  }
}

function classifyKernelFailure(
  detail?: string,
  structuredFailure?: ExecutionFailureMetadata,
  stopReason?: string
): KernelRuntimeError {
  const raw = structuredFailure?.message.trim() || detail?.trim();
  if (!raw) {
    return new KernelRuntimeError(
      classifyExecutionFailure('', { origin: 'model_provider' }),
      'The task stopped before the runtime returned an error detail. Check the run logs and retry.',
      undefined,
      stopReason
    );
  }
  const failure = structuredFailure ?? classifyExecutionFailure(raw, { origin: 'model_provider' });
  const message = (() => {
    switch (failure.code) {
      case 'authentication':
        return `Model authentication failed. Check the provider and API key settings. ${raw}`;
      case 'authorization':
        return `The model provider denied access. Check account and model permissions. ${raw}`;
      case 'rate_limited':
        return `The model provider rate limit was reached after bounded retries. Retry later or switch provider. ${raw}`;
      case 'timeout':
        return `The task timed out after bounded retries. Retry, or check the provider and network. ${raw}`;
      case 'policy_denied':
        return `A required action was blocked by policy. Use an allowed tool or update the policy explicitly. ${raw}`;
      case 'upstream_unavailable':
        return `The model provider remained unavailable after bounded retries. ${raw}`;
      default:
        return raw;
    }
  })();
  return new KernelRuntimeError(failure, message, raw, stopReason);
}

export interface KernelRuntimeOptions {
  runId: string;
  artifactBasePath?: string;
  stepIdFor: (event: AgentKernelEvent) => string;
  order: () => number;
  emitRunEvent: (event: AgentRunEventPayload) => void;
  streamText?: (text: string, accumulated: string) => void;
  executeToolGatewayRequest?: (
    event: ToolGatewayRequest,
    context: {
      onOutputDelta: (
        outputDelta: string,
        stream?: 'stdout' | 'stderr' | 'system'
      ) => Promise<void>;
    }
  ) => Promise<{ output?: unknown; error?: string }>;
  executeApprovalRequest?: (
    event: ApprovalRequest
  ) => Promise<{ approved: boolean; reason?: string }>;
  cancelToolGatewayRequest?: (event: ToolGatewayCancel) => Promise<void>;
  sendKernelInput?: (input: AgentKernelInput) => Promise<void>;
  onTelemetry?: (telemetry: { toolCallCount: number }) => void;
}

export async function runKernelHandle(
  handle: AgentKernelRunHandle,
  options: KernelRuntimeOptions
): Promise<AgentRunResultLike> {
  let accumulatedText = '';
  let completedText = '';
  let latestKernelError = '';
  let terminalStopReason: string | undefined;
  const activeToolTasks = new Set<Promise<void>>();
  const completedToolCallIds = new Set<string>();
  const artifactTracker = createFileArtifactTracker({ basePath: options.artifactBasePath });

  const processToolGatewayRequest = async (kernelEvent: ToolGatewayRequest): Promise<void> => {
    const stepId = options.stepIdFor(kernelEvent);
    options.emitRunEvent(
      kernelEventToRunEvent(kernelEvent, {
        runId: options.runId,
        stepId,
        order: options.order(),
      })
    );

    if (!options.executeToolGatewayRequest || !options.sendKernelInput) return;

    try {
      const toolResult = await options.executeToolGatewayRequest?.(kernelEvent, {
        onOutputDelta: async (outputDelta, stream) => {
          await options.sendKernelInput?.({
            type: 'tool_output_delta',
            toolUseId: kernelEvent.toolUseId,
            toolName: kernelEvent.toolName,
            outputDelta,
            stream,
          });
          options.emitRunEvent(
            kernelEventToRunEvent(
              {
                type: 'tool_call:update',
                toolUseId: kernelEvent.toolUseId,
                toolName: kernelEvent.toolName,
                outputDelta,
              },
              {
                runId: options.runId,
                stepId,
                order: options.order(),
              }
            )
          );
        },
      });
      let output = toolResult?.output;
      let error = toolResult?.error;
      if (!error && typeof output === 'string' && isWorkspaceContractViolationMessage(output)) {
        error = output;
        output = undefined;
      }
      await options.sendKernelInput?.({
        type: 'tool_result',
        toolUseId: kernelEvent.toolUseId,
        toolName: kernelEvent.toolName,
        output,
        error,
      });

      const completionEvent: AgentKernelEvent = error
        ? {
            type: 'tool_call:error',
            toolUseId: kernelEvent.toolUseId,
            toolName: kernelEvent.toolName,
            error,
          }
        : {
            type: 'tool_call:complete',
            toolUseId: kernelEvent.toolUseId,
            toolName: kernelEvent.toolName,
            output: typeof output === 'string' ? output : JSON.stringify(output ?? null),
          };

      if (completionEvent.type === 'tool_call:complete') {
        completedToolCallIds.add(completionEvent.toolUseId);
      }

      if (error && isWorkspaceContractViolationMessage(error)) {
        options.emitRunEvent(
          workspaceContractViolationRunEvent({
            runId: options.runId,
            stepId,
            order: options.order(),
            toolName: kernelEvent.toolName,
            input: kernelEvent.input,
            message: error,
          })
        );
      } else {
        options.emitRunEvent(
          kernelEventToRunEvent(completionEvent, {
            runId: options.runId,
            stepId,
            order: options.order(),
          })
        );
      }

      if (!error) {
        artifactTracker.recordGatewaySuccess(kernelEvent, output);
        const diffSummary = extractDiffSummary(output);
        if (diffSummary?.hasChanges) {
          options.emitRunEvent(
            kernelEventToRunEvent(
              {
                type: 'diff',
                diffSummary,
              },
              {
                runId: options.runId,
                stepId,
                order: options.order(),
              }
            )
          );
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await options.sendKernelInput?.({
        type: 'tool_result',
        toolUseId: kernelEvent.toolUseId,
        toolName: kernelEvent.toolName,
        error: message,
      });
      options.emitRunEvent(
        kernelEventToRunEvent(
          {
            type: 'tool_call:error',
            toolUseId: kernelEvent.toolUseId,
            toolName: kernelEvent.toolName,
            error: message,
          },
          {
            runId: options.runId,
            stepId,
            order: options.order(),
          }
        )
      );
    }
  };

  for await (const kernelEvent of handle.events) {
    if (kernelEvent.type !== 'tool_gateway:cancel' && activeToolTasks.size > 0) {
      await Promise.all(activeToolTasks);
    }

    artifactTracker.observe(kernelEvent);

    if (kernelEvent.type === 'tool_call:complete') {
      completedToolCallIds.add(kernelEvent.toolUseId);
    }

    if (kernelEvent.type === 'message:delta') {
      accumulatedText += kernelEvent.content;
      options.streamText?.(kernelEvent.content, accumulatedText);
    }

    if (kernelEvent.type === 'message:complete' && kernelEvent.content !== undefined) {
      completedText = kernelEvent.content;
      accumulatedText = kernelEvent.content;
    }

    if (kernelEvent.type === 'error') {
      latestKernelError = kernelEvent.message;
    }

    if (kernelEvent.type === 'complete') {
      terminalStopReason = kernelEvent.stopReason ?? terminalStopReason;
      if (
        kernelEvent.text !== undefined &&
        !(accumulatedText && isKernelStopReasonText(kernelEvent.text))
      ) {
        completedText = kernelEvent.text;
      }
      continue;
    }

    if (kernelEvent.type === 'tool_gateway:request') {
      if (kernelEvent.toolName === 'shell.run') {
        const task = processToolGatewayRequest(kernelEvent);
        activeToolTasks.add(task);
        task.finally(() => activeToolTasks.delete(task)).catch(() => undefined);
      } else {
        await processToolGatewayRequest(kernelEvent);
      }
      continue;
    }

    if (kernelEvent.type === 'tool_gateway:cancel') {
      await options.cancelToolGatewayRequest?.(kernelEvent);
      continue;
    }

    if (kernelEvent.type === 'approval_request') {
      const stepId = options.stepIdFor(kernelEvent);
      options.emitRunEvent(
        kernelEventToRunEvent(kernelEvent, {
          runId: options.runId,
          stepId,
          order: options.order(),
        })
      );

      if (options.executeApprovalRequest && options.sendKernelInput) {
        try {
          const decision = await options.executeApprovalRequest(kernelEvent);
          await options.sendKernelInput({
            type: 'approval',
            toolUseId: kernelEvent.toolUseId,
            approved: decision.approved,
            reason: decision.reason,
          });
          const output = decision.reason ?? (decision.approved ? 'approved' : 'rejected');
          options.emitRunEvent({
            eventType: decision.approved ? 'run:step:complete' : 'run:step:error',
            runId: options.runId,
            stepId,
            order: options.order(),
            kind: 'approval',
            title: kernelEvent.toolName,
            detail: kernelEvent.reason,
            result: decision.approved ? output : undefined,
            error: decision.approved ? undefined : output,
            status: decision.approved ? 'complete' : 'error',
            toolUseId: kernelEvent.toolUseId,
            toolName: kernelEvent.toolName,
            turnItem: {
              itemId: stepId,
              type: 'approval',
              phase: decision.approved ? 'complete' : 'error',
              title: kernelEvent.toolName,
              output,
              status: decision.approved ? 'complete' : 'error',
            },
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          await options.sendKernelInput({
            type: 'approval',
            toolUseId: kernelEvent.toolUseId,
            approved: false,
            reason: message,
          });
          options.emitRunEvent({
            eventType: 'run:step:error',
            runId: options.runId,
            stepId,
            order: options.order(),
            kind: 'approval',
            title: kernelEvent.toolName,
            detail: kernelEvent.reason,
            error: message,
            status: 'error',
            toolUseId: kernelEvent.toolUseId,
            toolName: kernelEvent.toolName,
            turnItem: {
              itemId: stepId,
              type: 'approval',
              phase: 'error',
              title: kernelEvent.toolName,
              output: message,
              status: 'error',
            },
          });
        }
      }
      continue;
    }

    options.emitRunEvent(
      kernelEventToRunEvent(kernelEvent, {
        runId: options.runId,
        stepId: options.stepIdFor(kernelEvent),
        order: options.order(),
      })
    );
  }

  await Promise.all(activeToolTasks);
  for (const artifactEvent of artifactTracker.finalArtifacts()) {
    options.emitRunEvent(
      kernelEventToRunEvent(artifactEvent, {
        runId: options.runId,
        stepId: options.stepIdFor(artifactEvent),
        order: options.order(),
      })
    );
  }
  const result = await handle.result;
  const stopReason = result.stopReason ?? terminalStopReason;
  try {
    options.onTelemetry?.({ toolCallCount: completedToolCallIds.size });
  } catch {
    // Telemetry observers must never change kernel execution semantics.
  }
  if (result.status === 'cancelled') {
    return {
      text: selectAssistantText({
        accumulatedText,
        completedText,
        resultText: result.text,
      }),
      finishReason: 'cancelled',
      stopReason,
      metadata: result.metadata,
    };
  }
  if (result.status === 'error') {
    throw classifyKernelFailure(result.error || latestKernelError, result.failure, stopReason);
  }

  return {
    text:
      result.status === 'limited'
        ? (result.text ?? '')
        : selectAssistantText({
            accumulatedText,
            completedText,
            resultText: result.text,
          }),
    stopReason,
    metadata: result.metadata,
  };
}

function selectAssistantText({
  accumulatedText,
  completedText,
  resultText,
}: {
  accumulatedText: string;
  completedText: string;
  resultText?: string;
}): string {
  if (completedText) return completedText;
  if (resultText && !(accumulatedText && isKernelStopReasonText(resultText))) return resultText;
  return accumulatedText || resultText || '';
}

function isKernelStopReasonText(value: string): boolean {
  return new Set(['end_turn', 'max_tokens', 'stop_sequence', 'tool_use']).has(value.trim());
}

function extractDiffSummary(
  output: unknown
): Extract<AgentKernelEvent, { type: 'diff' }>['diffSummary'] | undefined {
  const value = typeof output === 'string' ? parseJsonObject(output) : asRecord(output);
  const diffSummary = asRecord(value?.diffSummary);
  if (!diffSummary) return undefined;
  return diffSummary as unknown as Extract<AgentKernelEvent, { type: 'diff' }>['diffSummary'];
}

function parseJsonObject(value: string): Record<string, unknown> | undefined {
  try {
    return asRecord(JSON.parse(value));
    // Malformed kernel JSON is treated as no parsed object.
  } catch {
    return undefined;
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
