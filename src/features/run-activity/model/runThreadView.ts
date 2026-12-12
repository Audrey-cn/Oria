import type { DiffSummary, DiffSummaryFile, RunState, RunStep } from '../../../entities/run';
import type {
  RunNarrativeAction,
  RunNarrativeDigest,
  RunNarrativeItem,
  RunNarrativeKind,
  RunPatchFileView,
  RunThreadItemView,
  RunThreadView,
  RunViewAction,
} from './types';
import { compactOneLine, pickFirstString } from './textHelpers';
import { narrativeKindForStep, isNotableStep } from './narrativeKind';
import { compactHumanRunSummary } from './runActivityText';

const MAX_VISIBLE_ITEMS = 7;

const groupedKinds: RunNarrativeKind[] = ['inspect', 'edit', 'preview', 'tool'];

export function buildRunThreadView(
  runState: RunState,
  narrative: RunNarrativeDigest
): RunThreadView {
  const runningStep = runState.steps.filter((step) => step.status === 'running').at(-1);
  const latestDiff = latestDiffSummary(runState.steps);
  const outcome = buildOutcome(runState, latestDiff);

  if (runState.status === 'running') {
    const items = buildStreamingItems(runState.steps);
    const visibleItems = items.slice(-MAX_VISIBLE_ITEMS);
    const hiddenCount = Math.max(0, items.length - visibleItems.length) + narrative.hiddenCount;

    return {
      id: runState.id,
      status: runState.status,
      title: narrative.title,
      titleKey: narrative.titleKey,
      summary: narrative.summary,
      summaryKey: narrative.summaryKey,
      completedCount: runState.completedCount,
      totalCount: runState.totalCount,
      hiddenCount,
      hasActivity: runState.steps.length > 0,
      hasChanges: Boolean(latestDiff?.hasChanges),
      hasErrors: runState.failedCount > 0,
      items: visibleItems,
      outcome,
    };
  }

  const grouped = groupCompletedSteps(runState.steps, runningStep?.id);
  const notableItems = runState.steps
    .filter((step) => step.id !== runningStep?.id)
    .filter((step) => step.status === 'error' || isNotableStep(step))
    .map((step) => stepToThreadItem(step));

  const items = [
    ...(runningStep ? [stepToThreadItem(runningStep, { active: true })] : []),
    ...grouped,
    ...notableItems.slice(-3),
  ];
  const visibleItems = dedupeById(items).slice(-MAX_VISIBLE_ITEMS);
  const hiddenCount = Math.max(0, items.length - visibleItems.length) + narrative.hiddenCount;

  return {
    id: runState.id,
    status: runState.status,
    title: narrative.title,
    titleKey: narrative.titleKey,
    summary: narrative.summary,
    summaryKey: narrative.summaryKey,
    completedCount: runState.completedCount,
    totalCount: runState.totalCount,
    hiddenCount,
    hasActivity: runState.steps.length > 0,
    hasChanges: Boolean(latestDiff?.hasChanges),
    hasErrors: runState.failedCount > 0,
    items: visibleItems,
    outcome,
  };
}

function buildStreamingItems(steps: RunStep[]): RunThreadItemView[] {
  return steps
    .filter((step) => step.status === 'running' || step.status === 'error' || isActivityStep(step))
    .map((step) => stepToThreadItem(step, { active: step.status === 'running' }));
}

function isActivityStep(step: RunStep) {
  if (step.type === 'thinking') return false;
  const kind = narrativeKindForStep(step);
  if (kind === 'inspect' || kind === 'edit' || kind === 'preview' || kind === 'tool') return true;
  return isNotableStep(step);
}

function groupCompletedSteps(steps: RunStep[], runningStepId?: string): RunThreadItemView[] {
  const groups = new Map<RunNarrativeKind, RunStep[]>();

  for (const step of steps) {
    if (step.id === runningStepId || step.status === 'error' || isNotableStep(step)) continue;
    const kind = narrativeKindForStep(step);
    if (!groupedKinds.includes(kind)) continue;
    groups.set(kind, [...(groups.get(kind) ?? []), step]);
  }

  return groupedKinds
    .map((kind) => {
      const groupSteps = groups.get(kind);
      if (!groupSteps?.length) return null;
      return groupToThreadItem(kind, groupSteps);
    })
    .filter((item): item is RunThreadItemView => Boolean(item));
}

function stepToThreadItem(step: RunStep, options: { active?: boolean } = {}): RunThreadItemView {
  const kind = step.type === 'diff' ? 'patch' : narrativeKindForStep(step);
  const isActive = options.active || step.status === 'running';
  const isError = step.status === 'error';
  const diffSummary = step.diffSummary;

  return {
    id: `thread-item:${step.id}`,
    kind,
    status: step.status,
    title: step.title,
    titleKey: step.titleKey,
    summary: compactNarrativeText(step.summary || step.error || step.detail || step.output),
    summaryKey: step.summaryKey,
    targets: targetForStep(step) ? [targetForStep(step)!] : undefined,
    action: actionForKind(kind),
    diffSummary,
    patchFiles: diffSummaryToPatchFiles(diffSummary),
    input: step.input,
    output: step.output,
    error: step.error,
    toolUseId: step.toolUseId,
    toolName: step.toolName,
    defaultExpanded: isActive || isError,
    emphasis: isActive ? 'active' : isError ? 'attention' : 'normal',
    stepIds: [step.id],
  };
}

function groupToThreadItem(kind: RunNarrativeKind, steps: RunStep[]): RunThreadItemView {
  const status = steps.some((step) => step.status === 'running')
    ? 'running'
    : steps.some((step) => step.status === 'error')
      ? 'error'
      : 'complete';
  const titles: Record<RunNarrativeKind, string> = {
    current: 'Working',
    inspect: 'Inspected context',
    edit: 'Edited files',
    command: 'Ran commands',
    changes: 'Reviewed changes',
    model: 'Generated response',
    fallback: 'Used fallback model',
    plan: 'Ran approved plan',
    proposal: 'Reviewed proposals',
    approval: 'Resolved approval',
    summary: 'Prepared summary',
    error: 'Needs attention',
    preview: 'Checked preview',
    tool: 'Ran tools',
  };
  const titleKeys: Partial<Record<RunNarrativeKind, string>> = {
    inspect: 'narrative.inspect',
    edit: 'narrative.edit',
    preview: 'narrative.preview',
    tool: 'narrative.tool',
  };
  const targets = Array.from(
    new Set(steps.map(targetForStep).filter((value): value is string => Boolean(value)))
  ).slice(0, 4);
  const singleStep = steps.length === 1 ? steps[0] : undefined;
  const singleSummary = compactNarrativeText(
    singleStep?.summary || singleStep?.error || singleStep?.detail || singleStep?.output
  );

  return {
    id: `thread-group:${kind}:${steps.map((step) => step.id).join('|')}`,
    kind,
    status,
    title: titles[kind],
    titleKey: titleKeys[kind],
    summary: singleSummary || `${steps.length} ${steps.length === 1 ? 'step' : 'steps'} completed.`,
    summaryKey: singleSummary ? undefined : 'narrative.stepsCompleted',
    count: steps.length,
    targets,
    action: actionForKind(kind),
    input: singleStep?.input,
    output: singleStep?.output,
    error: singleStep?.error,
    toolUseId: singleStep?.toolUseId,
    toolName: singleStep?.toolName,
    defaultExpanded: false,
    emphasis: 'normal',
    stepIds: steps.map((step) => step.id),
  };
}

function buildOutcome(runState: RunState, diffSummary?: DiffSummary): RunThreadView['outcome'] {
  if (runState.status === 'idle' || runState.status === 'running' || runState.steps.length === 0)
    return undefined;

  const hasErrors = runState.failedCount > 0;
  return {
    id: `outcome:${runState.id}`,
    status: runState.status,
    title: hasErrors ? 'Task needs attention' : 'Task complete',
    titleKey: hasErrors ? 'narrative.error' : 'narrative.complete',
    summary: outcomeSummary(runState, diffSummary),
    diffSummary,
    changedFiles: diffSummaryToPatchFiles(diffSummary) ?? [],
    artifacts: [],
    hasErrors,
  };
}

function outcomeSummary(runState: RunState, diffSummary?: DiffSummary) {
  if (runState.failedCount > 0)
    return 'One or more steps failed. Open details to inspect the failure.';
  if (diffSummary?.hasChanges) {
    return `${diffSummary.fileCount} ${diffSummary.fileCount === 1 ? 'file' : 'files'} changed, +${diffSummary.additions} -${diffSummary.deletions}.`;
  }
  return `${runState.completedCount} ${runState.completedCount === 1 ? 'step' : 'steps'} completed.`; // localized via narrative.stepsCompleted / RunNarrativeHeader
}

function latestDiffSummary(steps: RunStep[]) {
  return [...steps].reverse().find((step) => step.diffSummary)?.diffSummary;
}

function diffSummaryToPatchFiles(diffSummary?: DiffSummary): RunPatchFileView[] | undefined {
  if (!diffSummary?.files.length) return undefined;
  return diffSummary.files.map((file) => ({
    path: file.path,
    kind: file.kind,
    additions: file.additions,
    deletions: file.deletions,
    status: 'pending',
  }));
}

function actionForKind(kind: RunNarrativeKind | 'patch'): RunViewAction {
  if (kind === 'changes' || kind === 'edit' || kind === 'patch') return 'changes';
  if (kind === 'command') return 'terminal';
  if (kind === 'preview') return 'preview';
  return 'progress';
}

function targetForStep(step: RunStep): string | undefined {
  const input = step.input ?? {};
  const target = pickFirstString(input, [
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
  ]);
  if (target) return compactOneLine(target);
  if (step.diffSummary?.files[0]?.path) return step.diffSummary.files[0].path;
  return undefined;
}

function compactNarrativeText(value?: string): string | undefined {
  return compactHumanRunSummary(value);
}

function dedupeById(items: RunThreadItemView[]) {
  const seen = new Set<string>();
  const result: RunThreadItemView[] = [];
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    result.push(item);
  }
  return result;
}

export function patchKindLabel(kind: DiffSummaryFile['kind']) {
  return kind === 'added'
    ? 'Added'
    : kind === 'deleted'
      ? 'Deleted'
      : kind === 'renamed'
        ? 'Renamed'
        : kind === 'untracked'
          ? 'Untracked'
          : 'Modified';
}

export function narrativeActionFromItem(item: RunNarrativeItem): RunViewAction | undefined {
  return item.action as RunNarrativeAction | undefined;
}
