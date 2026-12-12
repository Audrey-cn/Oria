import type {
  AgentRunEvent,
  AgentTurnArtifact,
  AgentTurnItem,
  AgentTurnItemTarget,
  DiffSummary,
  DiffSummaryFile,
  PlanStep,
  RunBlock,
  RunBlockKind,
  RunState,
  RunStep,
  RunStepType,
} from '../../../entities/run';
import type {
  RawRunEvent,
  RunActivityHints,
  RunActivitySnapshot,
  RunThreadItemView,
  RunThreadView,
} from './types';
import { buildStatusDigest } from './statusDigest';
import { safeStringify } from '../../../shared/utils';
import { buildRunNarrative } from './buildRunNarrative';
import { buildRunThreadView } from './runThreadView';
import { describeEvent } from './describeEvent';
import { buildRunThreadViewFromTurnItems } from './turnItems';
import { pickFirstString, compactOneLine, parseDiffSummary } from './textHelpers';

export { pickFirstString, compactOneLine, parseDiffSummary };

export function normalizeRawRunEvent(event: RawRunEvent): AgentRunEvent {
  const turnItem = normalizeTurnItem(event.turnItem);
  const turnItemText = readableTurnItemText(turnItem);
  const reasoningText = isReasoningEvent(event.kind, event.stepId, turnItem)
    ? (turnItemText ?? toOptionalDisplayText(event.summary))
    : undefined;
  return {
    ...event,
    eventType: event.eventType,
    runId: toOptionalDisplayText(event.runId),
    stepId: toOptionalDisplayText(event.stepId),
    order: typeof event.order === 'number' ? event.order : undefined,
    title: toDisplayText(event.title, 'Run event'),
    detail: toOptionalDisplayText(event.detail ?? reasoningText),
    summary: toOptionalDisplayText(event.summary),
    input: toRecord(event.input),
    result: toOptionalDisplayText(event.result),
    turnItem,
    error: toOptionalDisplayText(event.error),
    diffSummary: normalizeDiffSummary(event.diffSummary),
    status: normalizeStatus(event.status),
    timestamp: new Date(event.timestamp),
    toolUseId: toOptionalDisplayText(event.toolUseId),
    toolName: toOptionalDisplayText(event.toolName),
  };
}

function readableTurnItemText(turnItem: AgentTurnItem | undefined): string | undefined {
  if (!turnItem) return undefined;
  if (turnItem.type !== 'reasoning') return undefined;
  return turnItem.content ?? turnItem.contentDelta ?? turnItem.output ?? turnItem.outputDelta;
}

function isReasoningEvent(
  kind: unknown,
  stepId: unknown,
  turnItem: AgentTurnItem | undefined
): boolean {
  return (
    kind === 'thinking' &&
    (/reasoning/i.test(typeof stepId === 'string' ? stepId : '') || turnItem?.type === 'reasoning')
  );
}

function normalizeTurnItem(value: unknown): AgentTurnItem | undefined {
  const record = toRecord(value);
  if (!record) return undefined;
  const itemId = toOptionalDisplayText(record.itemId);
  const type = record.type;
  if (!itemId || !isTurnItemType(type)) return undefined;

  const normalized: AgentTurnItem = {
    itemId,
    type,
  };
  const phase = record.phase;
  if (isTurnItemPhase(phase)) normalized.phase = phase;
  const status = record.status;
  if (status === 'pending' || status === 'running' || status === 'complete' || status === 'error') {
    normalized.status = status;
  }
  const title = toOptionalDisplayText(record.title);
  if (title) normalized.title = title;
  const summary = toOptionalDisplayText(record.summary);
  if (summary) normalized.summary = summary;
  const content = toOptionalDisplayText(record.content);
  if (content !== undefined) normalized.content = content;
  const contentDelta = toOptionalDisplayText(record.contentDelta);
  if (contentDelta !== undefined) normalized.contentDelta = contentDelta;
  const output = toOptionalDisplayText(record.output);
  if (output !== undefined) normalized.output = output;
  const outputDelta = toOptionalDisplayText(record.outputDelta);
  if (outputDelta !== undefined) normalized.outputDelta = outputDelta;
  const target = normalizeTurnItemTarget(record.target);
  if (target) normalized.target = target;
  const targets = Array.isArray(record.targets)
    ? record.targets
        .map(normalizeTurnItemTarget)
        .filter((target): target is AgentTurnItemTarget => Boolean(target))
    : undefined;
  if (targets?.length) normalized.targets = targets;
  const artifacts = Array.isArray(record.artifacts)
    ? record.artifacts
        .map(normalizeTurnArtifact)
        .filter((artifact): artifact is AgentTurnArtifact => Boolean(artifact))
    : undefined;
  if (artifacts?.length) normalized.artifacts = artifacts;
  const diffSummary = normalizeDiffSummary(record.diffSummary);
  if (diffSummary) normalized.diffSummary = diffSummary;
  // B8 批3（契约 §6.5）：task-plan 载荷保留可选步骤清单（形状按
  // chat-shell/turnItemBuilder.ts `{id,title,status}[]`；与 oriaCoreActivityAdapter.turnItem
  // 同规则，原生（agent-bridge）路径经此进入 RunBlock.steps）。
  const steps =
    type === 'task-plan' && Array.isArray(record.steps)
      ? record.steps.flatMap((value): NonNullable<AgentTurnItem['steps']> => {
          const step = toRecord(value);
          if (!step) return [];
          const id = toOptionalDisplayText(step.id);
          const title = toOptionalDisplayText(step.title);
          const status = toOptionalDisplayText(step.status);
          if (id === undefined && title === undefined && status === undefined) return [];
          return [
            { ...(id ? { id } : {}), ...(title ? { title } : {}), ...(status ? { status } : {}) },
          ];
        })
      : undefined;
  if (steps?.length) normalized.steps = steps;

  return normalized;
}

function normalizeTurnItemTarget(value: unknown): AgentTurnItemTarget | undefined {
  const record = toRecord(value);
  if (!record) return undefined;
  const type = record.type;
  const targetValue = toOptionalDisplayText(record.value);
  if (!targetValue || !isTurnTargetType(type)) return undefined;
  const target: AgentTurnItemTarget = {
    type,
    value: targetValue,
  };
  const title = toOptionalDisplayText(record.title);
  if (title) target.title = title;
  return target;
}

function normalizeTurnArtifact(value: unknown): AgentTurnArtifact | undefined {
  const record = toRecord(value);
  if (!record) return undefined;
  const id = toOptionalDisplayText(record.id);
  const type = record.type;
  const title = toOptionalDisplayText(record.title);
  const target = normalizeTurnItemTarget(record.target);
  if (!id || !title || !target || !isTurnTargetType(type)) return undefined;
  const artifact: AgentTurnArtifact = {
    id,
    type,
    title,
    target,
  };
  const summary = toOptionalDisplayText(record.summary);
  if (summary) artifact.summary = summary;
  return artifact;
}

function isTurnItemType(value: unknown): value is AgentTurnItem['type'] {
  return (
    value === 'assistant-message' ||
    value === 'reasoning' ||
    value === 'command' ||
    value === 'patch' ||
    value === 'tool' ||
    value === 'approval' ||
    value === 'task-plan' ||
    value === 'artifact' ||
    value === 'outcome'
  );
}

function isTurnItemPhase(value: unknown): value is NonNullable<AgentTurnItem['phase']> {
  return (
    value === 'start' ||
    value === 'delta' ||
    value === 'update' ||
    value === 'complete' ||
    value === 'error'
  );
}

function isTurnTargetType(value: unknown): value is AgentTurnItemTarget['type'] {
  return (
    value === 'file' ||
    value === 'url' ||
    value === 'terminal' ||
    value === 'changes' ||
    value === 'preview' ||
    value === 'progress' ||
    value === 'text'
  );
}

export function buildRunActivity(
  sessionId: string,
  events: AgentRunEvent[],
  hints: RunActivityHints = {}
): RunActivitySnapshot {
  const currentRunEvents = selectCurrentRunEvents(events);
  const latestEvent = currentRunEvents.at(-1);
  const runState = buildRunState(sessionId, currentRunEvents);
  const narrative = buildRunNarrative(runState);
  const threadView = applyRunActivityHints(
    buildRunThreadViewFromTurnItems(currentRunEvents, runState, narrative) ??
      buildRunThreadView(runState, narrative),
    hints
  );
  const statusDigest = buildStatusDigest({
    activeToolCall: hints.activeToolCall,
    latestEvent,
    narrative,
    pendingApproval: hints.pendingApproval,
    runState,
  });
  const allRunBlocks = runState.steps.map(runStepToRunBlock);
  const recentRunBlocks = allRunBlocks.slice(-24);
  // Keep durable output blocks visible even when a long run exceeds the UI window.
  const durableOutputBlocks = allRunBlocks.filter(
    (block) => block.kind === 'artifact' || block.kind === 'diff'
  );
  const runBlocks = [
    ...recentRunBlocks,
    ...durableOutputBlocks.filter(
      (block) => !recentRunBlocks.some((recentBlock) => recentBlock.id === block.id)
    ),
  ];
  const runningCount = runState.steps.filter((step) => step.status === 'running').length;

  return {
    events: currentRunEvents,
    narrative,
    runBlocks: hints.includeFullTrace ? allRunBlocks : runBlocks,
    runState,
    threadView,
    statusDigest,
    latestEvent,
    runningCount,
    hasActivity: events.length > 0,
    isRunning: runState.status === 'running',
  };
}

function selectCurrentRunEvents(events: AgentRunEvent[]): AgentRunEvent[] {
  if (events.length <= 1) return events;

  const sorted = [...events].sort((left, right) => {
    const leftTime = left.timestamp.getTime();
    const rightTime = right.timestamp.getTime();
    if (leftTime !== rightTime) return leftTime - rightTime;
    return (left.order ?? 0) - (right.order ?? 0);
  });
  const latestStart = [...sorted].reverse().find((event) => event.eventType === 'run:start');
  if (!latestStart) return sorted;
  const runId = latestStart.runId;
  const startTime = latestStart.timestamp.getTime();

  return sorted.filter((event) => {
    if (event.timestamp.getTime() < startTime) return false;
    if (!runId) return true;
    return event.runId === runId;
  });
}

function applyRunActivityHints(threadView: RunThreadView, hints: RunActivityHints): RunThreadView {
  const pendingApproval = hints.pendingApproval;
  const activeToolCall = hints.activeToolCall;
  const hintedTool = pendingApproval ?? activeToolCall;
  if (!hintedTool) return threadView;

  const alreadyVisible = threadView.items.some(
    (item) =>
      item.status === 'running' &&
      (item.title === hintedTool.toolName || item.toolName === hintedTool.toolName)
  );
  if (alreadyVisible) return threadView;

  const item: RunThreadItemView = {
    id: pendingApproval
      ? `thread-hint:approval:${pendingApproval.toolCallId || pendingApproval.toolName}`
      : `thread-hint:tool:${activeToolCall?.toolName ?? hintedTool.toolName}`,
    kind: pendingApproval ? 'approval' : 'tool',
    status: 'running',
    title: hintedTool.toolName,
    summary: pendingApproval
      ? pendingApproval.riskReason || 'Waiting for permission before running this tool.'
      : 'Running tool.',
    targets: compactInputTargets(hintedTool.input),
    action: 'progress',
    input: toRecord(hintedTool.input),
    defaultExpanded: Boolean(pendingApproval),
    emphasis: pendingApproval ? 'attention' : 'active',
    stepIds: [
      pendingApproval
        ? `approval:${pendingApproval.toolCallId || pendingApproval.toolName}`
        : `active-tool:${activeToolCall?.toolName ?? hintedTool.toolName}`,
    ],
  };

  return {
    ...threadView,
    status: threadView.status === 'idle' ? 'running' : threadView.status,
    title: threadView.hasActivity ? threadView.title : 'Task activity',
    titleKey: threadView.hasActivity ? threadView.titleKey : 'narrative.idle',
    summary: threadView.hasActivity ? threadView.summary : item.summary,
    completedCount: threadView.completedCount,
    totalCount: Math.max(threadView.totalCount, 1),
    hasActivity: true,
    hasErrors: threadView.hasErrors || Boolean(pendingApproval?.risk === 'blocked'),
    items: [...threadView.items, item].slice(-7),
  };
}

function compactInputTargets(input: unknown): string[] | undefined {
  const record = toRecord(input);
  if (!record) return undefined;

  return [
    'filePath',
    'relativePath',
    'path',
    'rootPath',
    'project',
    'workspace',
    'cwd',
    'command',
    'query',
    'pattern',
    'url',
  ]
    .map((key) => record[key])
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map(compactOneLine)
    .slice(0, 3);
}

function toOptionalDisplayText(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  return toDisplayText(value);
}

function toDisplayText(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  if (value instanceof Error) return value.message;

  const result = safeStringify(value);
  return result || fallback || String(value);
}

function toRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function normalizeStatus(status: unknown): AgentRunEvent['status'] {
  if (status === 'complete' || status === 'error' || status === 'running') return status;
  return 'running';
}

function normalizeDiffSummary(value: unknown): DiffSummary | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const rawFiles = Array.isArray(record.files) ? record.files : [];
  const files: DiffSummaryFile[] = [];
  for (const item of rawFiles) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const file = item as Record<string, unknown>;
    const path = typeof file.path === 'string' ? file.path : '';
    const kind = file.kind;
    if (!path || !isDiffSummaryKind(kind)) continue;
    const normalized: DiffSummaryFile = {
      path,
      kind,
    };
    const additions = toOptionalNumber(file.additions);
    const deletions = toOptionalNumber(file.deletions);
    if (additions !== undefined) normalized.additions = additions;
    if (deletions !== undefined) normalized.deletions = deletions;
    if (isDiffReviewFileStatus(file.reviewStatus)) normalized.reviewStatus = file.reviewStatus;
    files.push(normalized);
  }

  const additions =
    toOptionalNumber(record.additions) ??
    files.reduce((sum, file) => sum + (file.additions ?? 0), 0);
  const deletions =
    toOptionalNumber(record.deletions) ??
    files.reduce((sum, file) => sum + (file.deletions ?? 0), 0);

  return {
    fileCount: toOptionalNumber(record.fileCount) ?? files.length,
    additions,
    deletions,
    hasChanges: typeof record.hasChanges === 'boolean' ? record.hasChanges : files.length > 0,
    reviewRequired: typeof record.reviewRequired === 'boolean' ? record.reviewRequired : undefined,
    reviewStatus: isDiffReviewSummaryStatus(record.reviewStatus) ? record.reviewStatus : undefined,
    files,
  };
}

function isDiffReviewFileStatus(
  value: unknown
): value is NonNullable<DiffSummaryFile['reviewStatus']> {
  return value === 'pending' || value === 'accepted' || value === 'reverted';
}

function isDiffReviewSummaryStatus(
  value: unknown
): value is NonNullable<DiffSummary['reviewStatus']> {
  return value === 'pending' || value === 'accepted' || value === 'reverted' || value === 'mixed';
}

function isDiffSummaryKind(value: unknown): value is DiffSummaryFile['kind'] {
  return (
    value === 'added' ||
    value === 'modified' ||
    value === 'deleted' ||
    value === 'renamed' ||
    value === 'untracked'
  );
}

function toOptionalNumber(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
}

function planStepFromTodoStep(step: { id?: string; title?: string; status?: string }): PlanStep {
  const status = step.status;
  return {
    id: step.id ?? step.title ?? `todo-step`,
    description: step.title ?? '',
    completed: status === 'completed' || status === 'complete' || status === 'success',
    ...(status === 'in_progress' || status === 'running' ? { inProgress: true } : {}),
    ...(status === 'failed' || status === 'error' ? { failed: true } : {}),
  };
}

function buildRunState(sessionId: string, events: AgentRunEvent[]): RunState {
  const steps = new Map<string, RunStep>();
  // Backend emits a monotonic `order` per run-event; track the earliest order
  // seen for each step so we can sort by it (timestamp is only a fallback, which
  // breaks on same-millisecond or out-of-order emits).
  const stepOrder = new Map<string, number>();
  const terminalEvent = [...events]
    .reverse()
    .find(
      (event) =>
        event.eventType === 'run:complete' ||
        event.eventType === 'run:cancelled' ||
        event.kind === 'done' ||
        event.kind === 'cancelled' ||
        event.kind === 'error'
    );
  const hasRunStart = events.some((event) => event.eventType === 'run:start');

  events.forEach((event) => {
    if (event.eventType === 'run:start') return;

    const key = getRunEventStepKey(event);
    if (typeof event.order === 'number') {
      const prevOrder = stepOrder.get(key);
      stepOrder.set(key, prevOrder === undefined ? event.order : Math.min(prevOrder, event.order));
    }
    const previous = steps.get(key);
    const shouldCloseRunningEvent =
      event.status === 'running' &&
      terminalEvent &&
      event.timestamp.getTime() <= terminalEvent.timestamp.getTime();
    const incomingStatus = shouldCloseRunningEvent ? terminalEvent.status : event.status;
    const status =
      previous && (previous.status === 'complete' || previous.status === 'error')
        ? previous.status
        : incomingStatus;

    const readable = describeEvent(event, status);
    const turnItemText = readableTurnItemText(event.turnItem);
    const reasoningText = isReasoningEvent(event.kind, event.stepId, event.turnItem)
      ? turnItemText || event.summary
      : undefined;
    // B8 批3（契约 §6.5）：task-plan / plan 载荷步骤 → PlanStep[]（title→description，
    // status 完成态→completed、in_progress/running→inProgress、failed/error→failed），
    // 关闭 RunBlock.steps 自声明以来无生产者的缺口。
    const planSteps =
      event.kind === 'plan' || event.turnItem?.type === 'task-plan'
        ? event.turnItem?.steps?.map(planStepFromTodoStep)
        : undefined;

    steps.set(key, {
      id: previous?.id || key,
      type: mapRunStepType(event.kind),
      status,
      title: readable.title,
      titleKey: readable.titleKey,
      detail: event.detail || reasoningText || previous?.detail,
      summary: readable.summary,
      summaryKey: readable.summaryKey,
      input: event.input || previous?.input,
      output:
        event.result || event.turnItem?.output || event.turnItem?.outputDelta || previous?.output,
      error: event.error || previous?.error,
      toolUseId: event.toolUseId || previous?.toolUseId,
      toolName: event.toolName || previous?.toolName,
      diffSummary:
        event.kind === 'diff'
          ? (event.diffSummary ?? parseDiffSummary(event.detail))
          : previous?.diffSummary,
      ...(planSteps && planSteps.length ? { steps: planSteps } : {}),
      proposal:
        event.kind === 'memory' || event.kind === 'skill'
          ? proposalFromEvent(event)
          : previous?.proposal,
      startedAt: previous?.startedAt || event.timestamp,
      updatedAt: event.timestamp,
      endedAt: status === 'running' ? previous?.endedAt : event.timestamp,
    });
  });

  const orderedSteps = Array.from(steps.values()).sort((a, b) => {
    const orderA = stepOrder.get(a.id);
    const orderB = stepOrder.get(b.id);
    if (orderA !== undefined && orderB !== undefined && orderA !== orderB) {
      return orderA - orderB;
    }
    return (a.startedAt?.getTime() ?? 0) - (b.startedAt?.getTime() ?? 0);
  });
  const runningSteps = orderedSteps.filter((step) => step.status === 'running');
  const failedSteps = orderedSteps.filter((step) => step.status === 'error');
  const completedSteps = orderedSteps.filter((step) => step.status === 'complete');
  const currentStep = runningSteps.at(-1) || orderedSteps.at(-1);
  const inferredStatus =
    orderedSteps.length === 0
      ? 'idle'
      : failedSteps.length > 0 && runningSteps.length === 0
        ? 'error'
        : runningSteps.length > 0
          ? 'running'
          : 'complete';
  const status = hasRunStart && !terminalEvent ? 'running' : inferredStatus;

  return {
    id: `${sessionId}:${events[0]?.timestamp.getTime() || 'idle'}`,
    status,
    steps: orderedSteps,
    currentStep,
    completedCount: completedSteps.length,
    failedCount: failedSteps.length,
    totalCount: orderedSteps.length,
    startedAt: orderedSteps[0]?.startedAt,
    completedAt:
      status === 'complete' || status === 'error' ? orderedSteps.at(-1)?.endedAt : undefined,
  };
}

function runStepToRunBlock(step: RunStep): RunBlock {
  return {
    id: step.id,
    kind: mapRunBlockKind(step.type),
    status: step.status,
    title: step.title,
    titleKey: step.titleKey,
    detail: step.detail,
    summary: step.summary,
    summaryKey: step.summaryKey,
    input: step.input,
    result: step.output,
    error: step.error,
    toolName: step.toolName,
    timestamp: step.updatedAt,
    diffSummary: step.diffSummary,
    ...(step.steps?.length ? { steps: step.steps } : {}),
    proposal: step.proposal,
  };
}

export function getRunEventStepKey(event: AgentRunEvent): string {
  if (event.stepId) return event.stepId;
  if (event.kind === 'tool') return `tool:${event.toolUseId || event.toolName || event.title}`;
  if (event.kind === 'model') return 'model:response';
  if (event.kind === 'thinking') return 'thinking:prepare';
  if (event.kind === 'fallback') return 'fallback:chat-completion';
  if (event.kind === 'plan') return 'plan:approved';
  if (event.kind === 'diff') return 'diff:workspace';
  if (event.kind === 'memory' || event.kind === 'skill') {
    return `proposal:${event.kind}:${event.stepId || event.title}`;
  }
  if (event.kind === 'done') return 'summary:final';
  if (event.kind === 'error') return 'summary:error';
  return `${event.kind}:${event.title}`;
}

function mapRunBlockKind(type: RunStepType): RunBlockKind {
  if (type === 'tool') return 'tool';
  if (type === 'terminal') return 'terminal';
  if (type === 'diff') return 'diff';
  if (type === 'model') return 'model';
  if (type === 'fallback') return 'fallback';
  if (type === 'plan') return 'plan';
  if (type === 'thinking') return 'thinking';
  if (type === 'proposal') return 'proposal';
  if (type === 'approval') return 'approval';
  if (type === 'artifact') return 'artifact';
  return 'summary';
}

function mapRunStepType(kind: string): RunStepType {
  if (kind === 'tool') return 'tool';
  if (kind === 'terminal') return 'terminal';
  if (kind === 'diff') return 'diff';
  if (kind === 'fallback') return 'fallback';
  if (kind === 'model') return 'model';
  if (kind === 'plan') return 'plan';
  if (kind === 'memory' || kind === 'skill') return 'proposal';
  if (kind === 'approval') return 'approval';
  if (kind === 'artifact') return 'artifact';
  if (kind === 'done' || kind === 'error') return 'summary';
  return 'thinking';
}

function proposalFromEvent(event: AgentRunEvent): RunStep['proposal'] {
  const input = event.input ?? {};
  if (event.kind === 'memory') {
    return {
      id: typeof input.proposalId === 'string' ? input.proposalId : undefined,
      kind: 'memory',
      sessionId: event.sessionId,
      runId: event.runId,
      stepId: event.stepId,
      kernelId: typeof input.kernelId === 'string' ? input.kernelId : undefined,
      scope:
        input.scope === 'user' || input.scope === 'project' || input.scope === 'kernel'
          ? input.scope
          : undefined,
      content: event.result ?? '',
      reason: event.detail,
    };
  }

  return {
    id: typeof input.proposalId === 'string' ? input.proposalId : undefined,
    kind: 'skill',
    sessionId: event.sessionId,
    runId: event.runId,
    stepId: event.stepId,
    kernelId: typeof input.kernelId === 'string' ? input.kernelId : undefined,
    name:
      typeof input.name === 'string' ? input.name : event.title.replace(/^Skill proposal:\s*/i, ''),
    content: event.result ?? '',
    reason: event.detail,
  };
}
