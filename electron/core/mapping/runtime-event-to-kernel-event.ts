import type { RuntimeEvent } from '@oria/agent-core';
import type { AgentKernelEvent } from '../../modules/agent-bridge/kernel/types';

/**
 * Outbound boundary map: core `RuntimeEvent` → `AgentKernelEvent`. The existing
 * `kernel/event-mapper.ts` then normalizes those into `AgentRunEventPayload` for
 * the renderer (reusing the stream coalescer). One small mapping is all the
 * owned native kernel needs while preserving the renderer event contract.
 */
export function runtimeEventToKernelEvents(event: RuntimeEvent): AgentKernelEvent[] {
  const mapped = mapRuntimeEvent(event);
  if (event.seq === undefined && event.at === undefined) return mapped;
  return mapped.map((kernelEvent) => ({
    ...kernelEvent,
    runtimeEventMeta: {
      ...(event.seq !== undefined ? { seq: event.seq } : {}),
      ...(event.at !== undefined ? { at: event.at } : {}),
      ...(event.turnId !== undefined ? { turnId: event.turnId } : {}),
    },
  }));
}

function mapRuntimeEvent(event: RuntimeEvent): AgentKernelEvent[] {
  switch (event.type) {
    case 'turn.start':
      return [{ type: 'message:start' }];
    case 'assistant.delta':
      return [{ type: 'message:delta', content: event.text }];
    case 'assistant.complete':
      return [{ type: 'message:complete', content: event.text }];
    case 'assistant.reasoning.start':
      return [{ type: 'reasoning:start' }];
    case 'assistant.reasoning.delta':
      return [{ type: 'reasoning:delta', content: event.text }];
    case 'assistant.reasoning.complete':
      return [{ type: 'reasoning:complete', content: event.text }];
    case 'tool_call.started':
      return [
        {
          type: 'tool_call:start',
          toolUseId: event.toolCallId,
          toolName: event.toolName,
          input: event.input,
        },
      ];
    case 'tool_call.finished': {
      if (event.isError) {
        return [
          {
            type: 'tool_call:error',
            toolUseId: event.toolCallId,
            toolName: event.toolName,
            error: event.output,
            ...(event.metadata?.failure ? { failure: event.metadata.failure } : {}),
          },
        ];
      }
      const completion: AgentKernelEvent = {
        type: 'tool_call:complete',
        toolUseId: event.toolCallId,
        toolName: event.toolName,
        output: event.output,
      };
      const skillProposal = parsePendingSkillProposal(event.toolName, event.output);
      return skillProposal ? [completion, skillProposal] : [completion];
    }
    case 'usage':
      return [
        {
          type: 'usage',
          inputTokens: event.inputTokens,
          outputTokens: event.outputTokens,
          cacheReadTokens: event.cacheReadTokens,
          cacheWriteTokens: event.cacheWriteTokens,
        },
      ];
    case 'model_call.started':
      return [{ type: 'model_call:start', modelCallId: event.modelCallId, attempt: event.attempt }];
    case 'model_call.completed':
      return [
        {
          type: 'model_call:complete',
          modelCallId: event.modelCallId,
          attempt: event.attempt,
          outcome: event.outcome,
        },
      ];
    case 'turn.completed':
      return [{ type: 'complete', text: event.text, stopReason: event.stopReason }];
    case 'error':
      return [{ type: 'error', message: event.message }];
    default:
      return [];
  }
}

function parsePendingSkillProposal(toolName: string, output: string): AgentKernelEvent | undefined {
  if (toolName !== 'skill.propose') return undefined;
  try {
    const value = JSON.parse(output) as Record<string, unknown>;
    if (
      value.kind !== 'skill' ||
      value.status !== 'pending' ||
      typeof value.id !== 'string' ||
      typeof value.name !== 'string' ||
      typeof value.content !== 'string'
    ) {
      return undefined;
    }
    return {
      type: 'skill_proposal',
      proposalId: value.id,
      name: value.name,
      content: value.content,
      reason: typeof value.reason === 'string' ? value.reason : '',
    };
    // Malformed pending-skill proposal is treated as no proposal.
  } catch {
    return undefined;
  }
}
