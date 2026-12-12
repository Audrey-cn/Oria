import type { AgentKernelEvent } from './types';

export interface KernelStepIdResolverOptions {
  getStableStepId: (key: string, prefix: string) => string;
  nextStepId: (prefix: string) => string;
}

export function createKernelStepIdResolver({
  getStableStepId,
  nextStepId,
}: KernelStepIdResolverOptions): (event: AgentKernelEvent) => string {
  let activeReasoningStepId: string | undefined;

  return (event) => {
    if (event.type.startsWith('reasoning:')) {
      if (event.type === 'reasoning:start' || !activeReasoningStepId) {
        activeReasoningStepId = nextStepId('thinking');
      }
      const stepId = activeReasoningStepId;
      if (event.type === 'reasoning:complete') activeReasoningStepId = undefined;
      return stepId;
    }
    if (event.type.startsWith('message:')) {
      return getStableStepId('kernel:message', 'model');
    }
    if (event.type.startsWith('tool_call:')) {
      const toolUseId = 'toolUseId' in event ? event.toolUseId : undefined;
      return getStableStepId(`kernel:tool:${toolUseId ?? event.type}`, 'tool');
    }
    if (event.type === 'approval_request') {
      return getStableStepId(`kernel:approval:${event.toolUseId}`, 'approval');
    }
    return getStableStepId(`kernel:${event.type}`, 'kernel');
  };
}
