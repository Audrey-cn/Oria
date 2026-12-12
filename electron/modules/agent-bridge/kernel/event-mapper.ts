import type { AgentRunEventPayload, AgentTurnItemPhase, AgentTurnItemType } from '../types';
import type { AgentKernelEvent, KernelRunEventMappingContext } from './types';

function baseEvent(
  context: KernelRunEventMappingContext,
  event: Omit<AgentRunEventPayload, 'runId' | 'stepId' | 'order'>
): AgentRunEventPayload {
  return {
    ...event,
    runId: context.runId,
    stepId: context.stepId,
    order: context.order,
  };
}

function turnItem(
  context: KernelRunEventMappingContext,
  type: AgentTurnItemType,
  phase: AgentTurnItemPhase,
  fields: Partial<NonNullable<AgentRunEventPayload['turnItem']>> = {}
): NonNullable<AgentRunEventPayload['turnItem']> {
  return {
    itemId: context.stepId,
    type,
    phase,
    ...fields,
  };
}

function usageResult(inputTokens?: number, outputTokens?: number): string {
  const input = inputTokens ?? 0;
  const output = outputTokens ?? 0;
  return `Input ${input} tokens, output ${output} tokens`;
}

export function kernelEventToRunEvent(
  kernelEvent: AgentKernelEvent,
  context: KernelRunEventMappingContext
): AgentRunEventPayload {
  const mapped = mapKernelEventToRunEvent(kernelEvent, context);
  const runtimeEventMeta = kernelEvent.runtimeEventMeta;
  if (!runtimeEventMeta) return mapped;
  const stableScope = runtimeEventMeta.turnId ?? runtimeEventMeta.at;
  const stableEnvelope =
    runtimeEventMeta.seq !== undefined && stableScope
      ? {
          id: `runtime:${context.runId}:${stableScope}:${runtimeEventMeta.seq}`,
          ...(runtimeEventMeta.at ? { timestamp: runtimeEventMeta.at } : {}),
        }
      : {};
  return { ...mapped, ...stableEnvelope, runtimeEventMeta };
}

function mapKernelEventToRunEvent(
  kernelEvent: AgentKernelEvent,
  context: KernelRunEventMappingContext
): AgentRunEventPayload {
  switch (kernelEvent.type) {
    case 'message:start':
      return baseEvent(context, {
        eventType: 'run:step:start',
        kind: 'assistant',
        title: 'Assistant response',
        detail: kernelEvent.content,
        status: 'running',
        turnItem: turnItem(context, 'assistant-message', 'start', {
          itemId: context.stepId,
          type: 'assistant-message',
          phase: 'start',
          content: kernelEvent.content,
        }),
      });
    case 'message:delta':
      return baseEvent(context, {
        eventType: 'run:step:update',
        kind: 'assistant',
        title: 'Assistant response',
        status: 'running',
        turnItem: turnItem(context, 'assistant-message', 'delta', {
          itemId: context.stepId,
          type: 'assistant-message',
          phase: 'delta',
          contentDelta: kernelEvent.content,
        }),
      });
    case 'message:complete':
      return baseEvent(context, {
        eventType: 'run:step:complete',
        kind: 'assistant',
        title: 'Assistant response',
        result: kernelEvent.content,
        status: 'complete',
        turnItem: turnItem(context, 'assistant-message', 'complete', {
          itemId: context.stepId,
          type: 'assistant-message',
          phase: 'complete',
          content: kernelEvent.content,
          status: 'complete',
        }),
      });
    case 'reasoning:start':
    case 'reasoning:delta':
    case 'reasoning:complete': {
      const phase = kernelEvent.type.split(':')[1] as AgentTurnItemPhase;
      const isComplete = phase === 'complete';
      return baseEvent(context, {
        eventType: isComplete
          ? 'run:step:complete'
          : phase === 'start'
            ? 'run:step:start'
            : 'run:step:update',
        kind: 'thinking',
        title: 'Reasoning',
        detail: 'content' in kernelEvent ? kernelEvent.content : undefined,
        status: isComplete ? 'complete' : 'running',
        turnItem: turnItem(context, 'reasoning', phase, {
          itemId: context.stepId,
          type: 'reasoning',
          phase,
          content: phase !== 'delta' ? kernelEvent.content : undefined,
          contentDelta: phase === 'delta' ? kernelEvent.content : undefined,
          status: isComplete ? 'complete' : 'running',
        }),
      });
    }
    case 'tool_call:start':
      return baseEvent(context, {
        eventType: 'run:step:start',
        kind: 'tool',
        title: kernelEvent.toolName,
        input: kernelEvent.input,
        status: 'running',
        toolUseId: kernelEvent.toolUseId,
        toolName: kernelEvent.toolName,
        turnItem: turnItem(context, 'tool', 'start', {
          itemId: context.stepId,
          type: 'tool',
          phase: 'start',
          title: kernelEvent.toolName,
          status: 'running',
        }),
      });
    case 'tool_call:update':
      return baseEvent(context, {
        eventType: 'run:step:update',
        kind: 'tool',
        title: kernelEvent.toolName,
        result: kernelEvent.outputDelta,
        status: 'running',
        toolUseId: kernelEvent.toolUseId,
        toolName: kernelEvent.toolName,
        turnItem: turnItem(context, 'tool', 'update', {
          itemId: context.stepId,
          type: 'tool',
          phase: 'update',
          title: kernelEvent.toolName,
          outputDelta: kernelEvent.outputDelta,
          status: 'running',
        }),
      });
    case 'tool_call:complete':
      return baseEvent(context, {
        eventType: 'run:step:complete',
        kind: 'tool',
        title: kernelEvent.toolName,
        result: kernelEvent.output,
        status: 'complete',
        toolUseId: kernelEvent.toolUseId,
        toolName: kernelEvent.toolName,
        turnItem: turnItem(context, 'tool', 'complete', {
          itemId: context.stepId,
          type: 'tool',
          phase: 'complete',
          title: kernelEvent.toolName,
          output: kernelEvent.output,
          status: 'complete',
        }),
      });
    case 'tool_call:error':
      return baseEvent(context, {
        eventType: 'run:step:error',
        kind: 'tool',
        title: kernelEvent.toolName ?? 'Tool call',
        error: kernelEvent.error,
        failure: kernelEvent.failure,
        status: 'error',
        toolUseId: kernelEvent.toolUseId,
        toolName: kernelEvent.toolName,
        turnItem: turnItem(context, 'tool', 'error', {
          itemId: context.stepId,
          type: 'tool',
          phase: 'error',
          title: kernelEvent.toolName ?? 'Tool call',
          output: kernelEvent.error,
          status: 'error',
        }),
      });
    case 'approval_request':
      return baseEvent(context, {
        eventType: 'run:step:start',
        kind: 'approval',
        title: kernelEvent.toolName,
        detail: kernelEvent.reason,
        input: kernelEvent.input,
        status: 'running',
        toolUseId: kernelEvent.toolUseId,
        toolName: kernelEvent.toolName,
        turnItem: turnItem(context, 'approval', 'start', {
          itemId: context.stepId,
          type: 'approval',
          phase: 'start',
          title: kernelEvent.toolName,
          content: kernelEvent.reason,
          status: 'running',
        }),
      });
    case 'tool_gateway:request':
      return baseEvent(context, {
        eventType: 'run:step:start',
        kind: 'tool-gateway',
        title: kernelEvent.toolName,
        detail: kernelEvent.reason,
        input: {
          ...(kernelEvent.input ?? {}),
          risk: kernelEvent.risk,
          kernelId: context.kernelId,
        },
        status: 'running',
        toolUseId: kernelEvent.toolUseId,
        toolName: kernelEvent.toolName,
        turnItem: turnItem(context, 'tool', 'start', {
          itemId: context.stepId,
          type: 'tool',
          phase: 'start',
          title: kernelEvent.toolName,
          status: 'running',
        }),
      });
    case 'tool_gateway:cancel':
      return baseEvent(context, {
        eventType: 'run:step:complete',
        kind: 'tool-gateway',
        title: kernelEvent.toolName ?? 'Tool gateway',
        detail: kernelEvent.reason ?? 'Tool request cancelled.',
        status: 'complete',
        toolUseId: kernelEvent.toolUseId,
        toolName: kernelEvent.toolName,
        turnItem: turnItem(context, 'tool', 'complete', {
          itemId: context.stepId,
          type: 'tool',
          phase: 'complete',
          title: kernelEvent.toolName ?? 'Tool gateway',
          output: kernelEvent.reason ?? 'Tool request cancelled.',
          status: 'complete',
        }),
      });
    case 'diff':
      return baseEvent(context, {
        eventType: 'run:diff',
        kind: 'diff',
        title: 'Workspace changes',
        diffSummary: kernelEvent.diffSummary,
        status: 'complete',
      });
    case 'terminal':
      return baseEvent(context, {
        eventType: 'run:tool-result',
        kind: 'terminal',
        title: kernelEvent.command,
        result: kernelEvent.output,
        status: 'complete',
        turnItem: turnItem(context, 'command', 'complete', {
          itemId: context.stepId,
          type: 'command',
          phase: 'complete',
          title: kernelEvent.command,
          output: kernelEvent.output,
          target: { type: 'terminal', value: kernelEvent.command },
          status: 'complete',
        }),
      });
    case 'browser':
      return baseEvent(context, {
        eventType: 'run:tool-result',
        kind: 'browser',
        title: kernelEvent.title,
        detail: kernelEvent.url,
        summary: kernelEvent.summary,
        status: 'complete',
      });
    case 'artifact':
      return baseEvent(context, {
        eventType: 'run:tool-result',
        kind: 'artifact',
        title: kernelEvent.title ?? kernelEvent.value,
        result: kernelEvent.value,
        status: 'complete',
        turnItem: turnItem(context, 'artifact', 'complete', {
          itemId: context.stepId,
          type: 'artifact',
          phase: 'complete',
          title: kernelEvent.title ?? kernelEvent.value,
          target: {
            type: kernelEvent.kind === 'report' ? 'text' : kernelEvent.kind,
            value: kernelEvent.value,
          },
          status: 'complete',
        }),
      });
    case 'memory_proposal':
      return baseEvent(context, {
        eventType: 'run:tool-result',
        kind: 'memory',
        title: `Memory proposal: ${kernelEvent.scope}`,
        detail: kernelEvent.reason,
        input: {
          proposalId: kernelEvent.proposalId,
          proposalType: 'memory',
          scope: kernelEvent.scope,
          kernelId: context.kernelId,
        },
        result: kernelEvent.content,
        status: 'complete',
      });
    case 'skill_proposal':
      return baseEvent(context, {
        eventType: 'run:tool-result',
        kind: 'skill',
        title: `Skill proposal: ${kernelEvent.name}`,
        detail: kernelEvent.reason,
        input: {
          proposalId: kernelEvent.proposalId,
          proposalType: 'skill',
          name: kernelEvent.name,
          kernelId: context.kernelId,
        },
        result: kernelEvent.content,
        status: 'complete',
      });
    case 'usage': {
      const inputTokens = kernelEvent.inputTokens ?? 0;
      const outputTokens = kernelEvent.outputTokens ?? 0;
      return baseEvent(context, {
        eventType: 'run:tool-result',
        kind: 'usage',
        title: 'Token usage',
        input: {
          inputTokens,
          outputTokens,
        },
        tokenUsage: {
          inputTokens,
          outputTokens,
          totalTokens: inputTokens + outputTokens,
          cachedInputTokens: kernelEvent.cacheReadTokens ?? 0,
          cacheWriteInputTokens: kernelEvent.cacheWriteTokens ?? 0,
          ...(kernelEvent.modelContextWindow
            ? { modelContextWindow: kernelEvent.modelContextWindow }
            : {}),
          source: 'provider',
        },
        result: usageResult(kernelEvent.inputTokens, kernelEvent.outputTokens),
        status: 'complete',
      });
    }
    case 'model_call:start':
      return baseEvent(context, {
        eventType: 'run:step:start',
        kind: 'model-call',
        title: 'Provider request',
        input: {
          modelCallId: kernelEvent.modelCallId,
          attempt: kernelEvent.attempt,
          phase: 'start',
        },
        status: 'running',
      });
    case 'model_call:complete':
      return baseEvent(context, {
        eventType: kernelEvent.outcome === 'success' ? 'run:step:complete' : 'run:step:error',
        kind: 'model-call',
        title: 'Provider request',
        input: {
          modelCallId: kernelEvent.modelCallId,
          attempt: kernelEvent.attempt,
          phase: 'complete',
          outcome: kernelEvent.outcome,
        },
        status: kernelEvent.outcome === 'success' ? 'complete' : 'error',
      });
    case 'error':
      return baseEvent(context, {
        eventType: 'run:step:error',
        kind: 'error',
        title: 'Kernel error',
        error: kernelEvent.message,
        status: 'error',
      });
    case 'complete':
      return baseEvent(context, {
        eventType: 'run:complete',
        kind: 'complete',
        title: 'Run complete',
        input: kernelEvent.stopReason ? { stopReason: kernelEvent.stopReason } : undefined,
        result: kernelEvent.text,
        status: !kernelEvent.stopReason || kernelEvent.stopReason === 'stop' ? 'complete' : 'error',
      });
    default: {
      const unreachable: never = kernelEvent;
      return unreachable;
    }
  }
}
