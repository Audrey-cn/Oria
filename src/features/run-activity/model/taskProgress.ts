import type { ChatMessage } from '../../../entities/session';
import type { PlanStep, RunState } from '../../../entities/run';
import type { ThreadTodoList } from '../../../agent/types';
import type {
  TaskProgressList,
  TaskProgressStatus,
  TaskProgressStep,
  TaskProgressStepStatus,
} from './types';

export function taskProgressStatusFromPlanStep(step: PlanStep): TaskProgressStepStatus {
  if (step.failed) return 'error';
  if (step.completed) return 'complete';
  if (step.inProgress) return 'running';
  return 'pending';
}

export function buildTaskProgressFromPlanSteps(
  planSteps?: PlanStep[],
  options: { id?: string; runStatus?: RunState['status'] } = {}
): TaskProgressList | undefined {
  if (!planSteps?.length) return undefined;

  const steps: TaskProgressStep[] = reconcileStepStatuses(
    planSteps.map((step, index) => ({
      id: step.id || `${options.id ?? 'task'}:${index}`,
      title: step.description,
      status: taskProgressStatusFromPlanStep(step),
    })),
    options.runStatus
  );
  const completedCount = steps.filter((step) => step.status === 'complete').length;
  const hasError = steps.some((step) => step.status === 'error') || options.runStatus === 'error';
  const hasRunning =
    steps.some((step) => step.status === 'running') ||
    (options.runStatus === 'running' && completedCount < steps.length);
  const status: TaskProgressStatus = hasError
    ? 'error'
    : completedCount === steps.length
      ? 'complete'
      : hasRunning
        ? 'running'
        : 'idle';

  return {
    id: options.id ?? 'task-progress',
    steps,
    completedCount,
    totalCount: steps.length,
    status,
  };
}

export function buildTaskProgressFromThreadTodos(
  todos?: ThreadTodoList | null,
  options: { runStatus?: RunState['status'] } = {}
): TaskProgressList | undefined {
  if (!todos?.items.length) return undefined;

  const steps: TaskProgressStep[] = reconcileStepStatuses(
    todos.items.map((item) => ({
      id: item.id,
      title: item.content,
      status:
        item.status === 'completed'
          ? 'complete'
          : item.status === 'in_progress'
            ? 'running'
            : 'pending',
    })),
    options.runStatus
  );
  const completedCount = steps.filter((step) => step.status === 'complete').length;
  const hasError = steps.some((step) => step.status === 'error');
  const hasRunning = steps.some((step) => step.status === 'running');

  return {
    id: `thread-todos:${todos.threadId}`,
    steps,
    completedCount,
    totalCount: steps.length,
    status: hasError
      ? 'error'
      : completedCount === steps.length
        ? 'complete'
        : hasRunning
          ? 'running'
          : 'idle',
  };
}

export function findLatestTaskProgress(
  messages: Pick<ChatMessage, 'id' | 'planSteps'>[],
  runStatus?: RunState['status']
): TaskProgressList | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    const progress = buildTaskProgressFromPlanSteps(message?.planSteps, {
      id: message?.id,
      runStatus,
    });
    if (progress) return progress;
  }
  return undefined;
}

export function buildTaskProgressFromRunState(runState: RunState): TaskProgressList | undefined {
  const planStep = [...runState.steps]
    .reverse()
    .find((step) => step.type === 'plan' && extractNativeTaskPlanSteps(step.input).length > 0);
  if (!planStep) return undefined;

  const extractedSteps = extractNativeTaskPlanSteps(planStep.input).map((step, index) => ({
    id: step.id || `${planStep.id}:task:${index}`,
    title: step.title,
    status: step.status,
  }));
  const steps = normalizeNativeTaskProgressSteps(extractedSteps, {
    planStatus: planStep.status,
    runStatus: runState.status,
  });
  const completedCount = steps.filter((step) => step.status === 'complete').length;
  const hasError = steps.some((step) => step.status === 'error') || runState.status === 'error';
  const hasRunning =
    steps.some((step) => step.status === 'running') ||
    (runState.status === 'running' && completedCount < steps.length);
  const status: TaskProgressStatus = hasError
    ? 'error'
    : completedCount === steps.length
      ? 'complete'
      : hasRunning
        ? 'running'
        : 'idle';

  return {
    id: planStep.id,
    steps,
    completedCount,
    totalCount: steps.length,
    status,
  };
}

function normalizeNativeTaskProgressSteps(
  steps: TaskProgressStep[],
  options: {
    planStatus?: TaskProgressStepStatus;
    runStatus?: RunState['status'];
  }
): TaskProgressStep[] {
  if (steps.length === 0) return steps;

  if (options.planStatus === 'complete') {
    return steps.map((step) => ({ ...step, status: 'complete' }));
  }

  if (options.planStatus === 'error' || options.runStatus === 'error') {
    if (steps.some((step) => step.status === 'error')) {
      return steps.map((step) => ({
        ...step,
        status: step.status === 'error' ? 'error' : 'pending',
      }));
    }
    const index = firstOpenStepIndex(steps);
    return steps.map((step, stepIndex) => ({
      ...step,
      status: stepIndex === index ? 'error' : 'pending',
    }));
  }

  if (options.planStatus === 'running' || options.runStatus === 'running') {
    const sanitized: TaskProgressStep[] = steps.map((step) => ({
      ...step,
      status:
        step.status === 'complete' || step.status === 'error' || step.status === 'running'
          ? step.status
          : 'pending',
    }));
    if (sanitized.some((step) => step.status === 'running')) return sanitized;
    if (sanitized.every((step) => step.status === 'complete' || step.status === 'error')) {
      return sanitized;
    }
    const index = firstOpenStepIndex(sanitized);
    return sanitized.map((step, stepIndex) => ({
      ...step,
      status: stepIndex === index ? 'running' : 'pending',
    }));
  }

  return steps.map((step) => ({
    ...step,
    status: step.status === 'complete' ? 'pending' : step.status,
  }));
}

export function findTaskProgressForConversation(
  messages: Pick<ChatMessage, 'id' | 'role' | 'content' | 'planSteps'>[],
  runState: RunState
): TaskProgressList | undefined {
  if (runState.status === 'idle') return undefined;

  // A live update_plan event is authoritative for the current run. It carries
  // the agent's latest per-step statuses, while an approved plan message is the
  // static checklist that originally started the run.
  const nativePlan = buildTaskProgressFromRunState(runState);
  if (nativePlan) return nativePlan;

  const latestUserIndex = findLatestUserMessageIndex(messages);
  const latestPlanIndex = findLatestPlanMessageIndex(messages);
  const latestUserMessage = latestUserIndex >= 0 ? messages[latestUserIndex] : undefined;
  const explicitPlanIsCurrent =
    latestPlanIndex >= 0 &&
    (latestPlanIndex > latestUserIndex ||
      isApprovedPlanExecutionMessage(latestUserMessage?.content ?? ''));

  if (explicitPlanIsCurrent) {
    const planMessage = messages[latestPlanIndex];
    const explicit = buildTaskProgressFromPlanSteps(planMessage?.planSteps, {
      id: planMessage?.id,
      runStatus: runState.status,
    });
    if (explicit) return explicit;
  }

  // No synthetic step generation — only show plans maintained by the agent or
  // an explicitly approved plan attached to the conversation.
  return undefined;
}

export function resolveTaskProgressForConversation(
  messages: Pick<ChatMessage, 'id' | 'role' | 'content' | 'planSteps'>[],
  runState: RunState,
  threadTodos?: ThreadTodoList | null
): TaskProgressList | undefined {
  return (
    findTaskProgressForConversation(messages, runState) ??
    buildTaskProgressFromThreadTodos(threadTodos, { runStatus: runState.status })
  );
}

function findLatestUserMessageIndex(messages: Pick<ChatMessage, 'role' | 'content'>[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === 'user' && message.content.trim()) return index;
  }
  return -1;
}

function findLatestPlanMessageIndex(messages: Pick<ChatMessage, 'planSteps'>[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.planSteps?.length) return index;
  }
  return -1;
}

function isApprovedPlanExecutionMessage(content: string) {
  return /^(?:execute approved plan|act on the approved plan|\u6267\u884c\u5df2\u6279\u51c6\u8ba1\u5212)[:\uff1a]/i.test(
    content.trim()
  );
}

function extractNativeTaskPlanSteps(input?: Record<string, unknown>): TaskProgressStep[] {
  if (!input) return [];
  const planRecord = toRecord(input.taskPlan);
  const rawSteps = Array.isArray(planRecord?.steps)
    ? planRecord.steps
    : Array.isArray(input.steps)
      ? input.steps
      : [];

  return rawSteps
    .map((rawStep, index) => {
      const record = toRecord(rawStep);
      if (!record) return undefined;
      const title = readString(record.title) || readString(record.description);
      if (!title) return undefined;
      return {
        id: readString(record.id) || `native-task:${index}`,
        title,
        status: normalizeTaskProgressStepStatus(record.status),
      };
    })
    .filter((step): step is TaskProgressStep => Boolean(step));
}

function toRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function normalizeTaskProgressStepStatus(value: unknown): TaskProgressStepStatus {
  if (value === 'complete' || value === 'running' || value === 'error' || value === 'pending') {
    return value;
  }
  return 'pending';
}

// Codex: progress is purely event-driven. No synthetic step generation.

export function buildTaskProgressFromPrompt(
  _prompt: string,
  _options: { id?: string; runState: RunState }
): TaskProgressList | undefined {
  return undefined;
}

function reconcileStepStatuses(
  steps: TaskProgressStep[],
  runStatus?: RunState['status']
): TaskProgressStep[] {
  if (!runStatus || runStatus === 'idle' || steps.length === 0) return steps;
  if (runStatus === 'complete') {
    return steps.map((step) => ({
      ...step,
      status: step.status === 'error' ? 'error' : 'complete',
    }));
  }
  if (runStatus === 'error' && !steps.some((step) => step.status === 'error')) {
    const index = firstOpenStepIndex(steps);
    return steps.map((step, stepIndex) =>
      stepIndex === index ? { ...step, status: 'error' } : step
    );
  }
  if (runStatus === 'running' && !steps.some((step) => step.status === 'running')) {
    const index = firstOpenStepIndex(steps);
    return steps.map((step, stepIndex) =>
      stepIndex === index ? { ...step, status: 'running' } : step
    );
  }
  return steps;
}

function firstOpenStepIndex(steps: TaskProgressStep[]) {
  const index = steps.findIndex((step) => step.status === 'pending');
  return index >= 0 ? index : Math.max(0, steps.length - 1);
}
