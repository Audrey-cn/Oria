import type { AgentRunEventPayload } from './types';
import { normalizePlanInput, resolvePlanRunState } from './plan-tracker';
import type { RunOrchestratorCallbacks } from './run-orchestrator';

export function createRunEventEmitters(
  callbacks: RunOrchestratorCallbacks,
  sessionId: string,
  runId: string
) {
  const runStartTime = Date.now();
  let runOrder = 0;
  const namedSteps = new Map<string, string>();
  const nextStepId = (prefix: string) => `${runId}:${prefix}:${++runOrder}`;
  const getNamedStepId = (key: string, prefix: string) => {
    const existing = namedSteps.get(key);
    if (existing) return existing;
    const stepId = nextStepId(prefix);
    namedSteps.set(key, stepId);
    return stepId;
  };
  const emitRunEvent = (event: Omit<AgentRunEventPayload, 'runId' | 'order'>) => {
    callbacks.sendRunEvent(sessionId, { ...event, runId, order: runOrder });
  };
  const emitNamedStep = (
    key: string,
    prefix: string,
    event: Omit<AgentRunEventPayload, 'runId' | 'order' | 'stepId'>
  ) => {
    emitRunEvent({ ...event, stepId: getNamedStepId(key, prefix) });
  };
  const emitPlanFromToolInput = (toolName: string, input?: Record<string, unknown>) => {
    if (toolName !== 'update_plan' || !input) return;
    const plan = normalizePlanInput(input);
    if (!plan) return;
    const completed = plan.steps.filter((step) => step.status === 'complete').length;
    const planRunState = resolvePlanRunState(plan);
    emitRunEvent({
      eventType: planRunState.eventType,
      stepId: getNamedStepId('task-plan', 'plan'),
      kind: 'plan',
      title: plan.summary || 'Task plan',
      summary: `${completed}/${plan.steps.length}`,
      input: {
        taskPlan: { source: 'agent-bridge', summary: plan.summary ?? '', steps: plan.steps },
        steps: plan.steps,
      },
      status: planRunState.status,
    });
  };
  const getRunOrder = () => runOrder;
  return {
    runStartTime,
    emitRunEvent,
    emitNamedStep,
    emitPlanFromToolInput,
    getNamedStepId,
    nextStepId,
    getRunOrder,
  };
}
