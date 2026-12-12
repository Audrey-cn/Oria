import { useCallback } from 'react';
import type { PlanStep } from '../../../entities/run';
import type { AppSettings } from '../../../types';
import { planExecutionDetail, planExecutionSummary } from '../components/ChatShell.utils';
import type { useAgentActivity } from './useAgentActivity';

type AgentActivityBridge = Pick<ReturnType<typeof useAgentActivity>, 'appendLocalEvent'>;

interface PlanExecutionEvent {
  messageId: string;
  status: 'running' | 'complete' | 'error';
  steps: PlanStep[];
  error?: string;
}

interface UsePlanExecutionActivityOptions {
  agentActivity: AgentActivityBridge;
  language: AppSettings['language'];
}

export function usePlanExecutionActivity({
  agentActivity,
  language,
}: UsePlanExecutionActivityOptions) {
  return useCallback(
    (event: PlanExecutionEvent) => {
      const eventType =
        event.status === 'running'
          ? 'run:step:start'
          : event.status === 'complete'
            ? 'run:step:complete'
            : 'run:step:error';

      agentActivity.appendLocalEvent({
        eventType,
        runId: `plan:${event.messageId}`,
        stepId: `plan:${event.messageId}`,
        kind: 'plan',
        title:
          event.status === 'running'
            ? 'Executing approved plan'
            : event.status === 'complete'
              ? 'Approved plan complete'
              : 'Approved plan failed',
        detail: planExecutionDetail(event.steps),
        summary: planExecutionSummary(event.steps, event.status, language, event.error),
        input: {
          steps: event.steps.map((step, index) => ({
            index: index + 1,
            description: step.description,
            completed: step.completed,
            inProgress: Boolean(step.inProgress),
            failed: Boolean(step.failed),
          })),
        },
        error: event.error,
        status: event.status,
      });
    },
    [agentActivity, language]
  );
}
