import type { RunStep } from '../../../entities/run';
import type { RunNarrativeKind } from './types';

/**
 * Classify a run step into a narrative kind for display grouping.
 *
 * Tools are categorized by their title or titleKey into:
 *   - inspect  → read, list, search, directory operations
 *   - edit     → write, patch, save, modify operations
 *   - command  → terminal, shell, test, build operations
 *   - preview  → browser, preview operations
 *   - tool     → everything else
 * Non-tool steps map to their type directly.
 */
export function narrativeKindForStep(step: RunStep): RunNarrativeKind {
  if (step.type === 'approval') return 'approval';
  if (step.type === 'diff') return 'changes';
  if (step.type === 'terminal') return 'command';
  if (step.type === 'model') return 'model';
  if (step.type === 'fallback') return 'fallback';
  if (step.type === 'plan') return 'plan';
  if (step.type === 'proposal') return 'proposal';
  if (step.type === 'summary') return step.status === 'error' ? 'error' : 'summary';
  if (step.type !== 'tool') return 'tool';

  const key = step.titleKey || '';
  const title = step.title.toLowerCase();
  if (
    key.includes('tool.read') ||
    key.includes('tool.list') ||
    key.includes('tool.search') ||
    /read|directory|search|inspect/.test(title)
  ) {
    return 'inspect';
  }
  if (key.includes('tool.edit') || /edit|write|patch|save|modify/.test(title)) {
    return 'edit';
  }
  if (key.includes('tool.command') || /command|terminal|shell|test|build/.test(title)) {
    return 'command';
  }
  if (key.includes('tool.preview') || /preview|browser/.test(title)) {
    return 'preview';
  }
  return 'tool';
}

export function isNotableStep(step: RunStep): boolean {
  const kind = narrativeKindForStep(step);
  return (
    kind === 'changes' ||
    kind === 'command' ||
    kind === 'summary' ||
    kind === 'model' ||
    kind === 'fallback' ||
    kind === 'plan' ||
    kind === 'approval' ||
    kind === 'proposal'
  );
}
