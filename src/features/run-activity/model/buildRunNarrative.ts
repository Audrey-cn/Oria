import type { RunState, RunStep } from '../../../entities/run';
import type { RunNarrativeDigest, RunNarrativeItem, RunNarrativeKind } from './types';
import { pickFirstString, compactOneLine } from './textHelpers';
import { narrativeKindForStep } from './narrativeKind';
import { compactHumanRunSummary } from './runActivityText';

export function buildRunNarrative(runState: RunState): RunNarrativeDigest {
  const steps = runState.steps;
  const runningStep =
    steps.find((step) => step.status === 'running') ??
    (runState.status === 'running' ? runState.currentStep : undefined);
  const visibleItems: RunNarrativeItem[] = [];
  const grouped = new Map<RunNarrativeKind, RunStep[]>();
  const notableItems: RunNarrativeItem[] = [];

  steps.forEach((step) => {
    const kind = narrativeKindForStep(step);

    if (step.id === runningStep?.id) {
      return;
    }

    if (step.status === 'error') {
      notableItems.push(stepToNarrativeItem(step, 'error'));
      return;
    }

    if (
      kind === 'changes' ||
      kind === 'command' ||
      kind === 'summary' ||
      kind === 'model' ||
      kind === 'fallback' ||
      kind === 'plan' ||
      kind === 'approval'
    ) {
      notableItems.push(stepToNarrativeItem(step, kind));
      return;
    }

    if (kind === 'inspect' || kind === 'edit' || kind === 'tool' || kind === 'preview') {
      grouped.set(kind, [...(grouped.get(kind) ?? []), step]);
    }
  });

  if (runningStep) {
    visibleItems.push(stepToNarrativeItem(runningStep, 'current'));
  }

  for (const kind of ['inspect', 'edit', 'preview', 'tool'] as RunNarrativeKind[]) {
    const groupSteps = grouped.get(kind);
    if (groupSteps?.length) {
      visibleItems.push(groupToNarrativeItem(kind, groupSteps));
    }
  }

  const latestNotable = notableItems.slice(-4);
  visibleItems.push(...latestNotable);

  const maxVisibleItems = runState.status === 'running' ? 3 : 4;
  const finalItems = visibleItems.slice(-maxVisibleItems);
  const hiddenCount = Math.max(0, visibleItems.length - finalItems.length);
  const currentTitle = runningStep
    ? runningStep.title
    : runState.status === 'complete'
      ? 'Task complete'
      : runState.status === 'error'
        ? 'Task needs attention'
        : 'Task activity';
  const currentTitleKey = runningStep
    ? runningStep.titleKey
    : runState.status === 'complete'
      ? 'narrative.complete'
      : runState.status === 'error'
        ? 'narrative.error'
        : 'narrative.idle';
  const currentSummary = runningStep
    ? runningStep.summary || runningStep.detail
    : summarizeCompletedRun(runState);

  return {
    status: runState.status,
    title: currentTitle,
    titleKey: currentTitleKey,
    summary: currentSummary,
    completedCount: runState.completedCount,
    totalCount: runState.totalCount,
    hiddenCount,
    hasErrors: runState.failedCount > 0,
    hasChanges: steps.some((step) => step.diffSummary?.hasChanges),
    items: finalItems,
  };
}

function summarizeCompletedRun(runState: RunState): string | undefined {
  if (runState.status === 'idle') return undefined;
  if (runState.status === 'error')
    return 'One or more steps failed. Open details to inspect the failure.';
  const diffStep = [...runState.steps].reverse().find((step) => step.diffSummary);
  if (diffStep?.diffSummary?.hasChanges) {
    const diff = diffStep.diffSummary;
    return `${diff.fileCount} file${diff.fileCount === 1 ? '' : 's'} changed, +${diff.additions} -${diff.deletions}.`;
  }
  if (runState.totalCount > 0)
    return `${runState.completedCount} step${runState.completedCount === 1 ? '' : 's'} completed.`;
  return undefined;
}

function stepToNarrativeItem(step: RunStep, overrideKind?: RunNarrativeKind): RunNarrativeItem {
  const kind = overrideKind ?? narrativeKindForStep(step);
  return {
    id: `narrative:${step.id}`,
    kind,
    status: step.status,
    title: step.title,
    titleKey: step.titleKey,
    summary: compactNarrativeText(step.summary || step.error || step.detail || step.output),
    summaryKey: step.summaryKey,
    count: 1,
    targets: targetForStep(step) ? [targetForStep(step)!] : undefined,
    diffSummary: step.diffSummary,
    action: actionForNarrativeKind(kind),
    stepIds: [step.id],
  };
}

function groupToNarrativeItem(kind: RunNarrativeKind, steps: RunStep[]): RunNarrativeItem {
  const status = steps.some((step) => step.status === 'error')
    ? 'error'
    : steps.some((step) => step.status === 'running')
      ? 'running'
      : 'complete';
  const targets = Array.from(
    new Set(steps.map(targetForStep).filter((value): value is string => Boolean(value)))
  ).slice(0, 4);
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
  const summaries: Partial<Record<RunNarrativeKind, string>> = {
    inspect: `${steps.length} context step${steps.length === 1 ? '' : 's'} completed.`,
    edit: `${steps.length} edit step${steps.length === 1 ? '' : 's'} completed.`,
    preview: `${steps.length} preview check${steps.length === 1 ? '' : 's'} completed.`,
    tool: `${steps.length} tool step${steps.length === 1 ? '' : 's'} completed.`,
  };

  return {
    id: `narrative-group:${kind}:${steps.map((step) => step.id).join('|')}`,
    kind,
    status,
    title: titles[kind],
    titleKey: titleKeys[kind],
    summary: summaries[kind],
    count: steps.length,
    targets,
    action: actionForNarrativeKind(kind),
    stepIds: steps.map((step) => step.id),
  };
}

function actionForNarrativeKind(kind: RunNarrativeKind): RunNarrativeItem['action'] {
  if (kind === 'changes' || kind === 'edit') return 'changes';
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
