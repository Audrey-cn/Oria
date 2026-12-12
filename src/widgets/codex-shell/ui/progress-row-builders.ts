import type { AppSettings } from '../../../types';
import type { RunStatusDigest, TaskProgressList } from '../../../features/run-activity';
import type { ProgressPopoverActivityAction } from './ProgressSteps';
import { digestDisplayText } from './shell.utils';

export interface InspectorTitleInput {
  taskProgress?: TaskProgressList;
  statusDigest: RunStatusDigest;
  language: AppSettings['language'];
  progressLabel: string;
  noProgressLabel: string;
}

export function resolveInspectorTitle({
  taskProgress,
  statusDigest,
  language,
  progressLabel,
  noProgressLabel,
}: InspectorTitleInput): string {
  if (taskProgress?.steps.length) return progressLabel;
  if (statusDigest.hasActivity) {
    return digestDisplayText(statusDigest.titleKey, statusDigest.title, language);
  }
  return noProgressLabel;
}

export function resolveActionLabel(
  action: ProgressPopoverActivityAction,
  labels: { changes: string; terminal: string; preview: string; file?: string; artifact?: string }
): string {
  if (action === 'changes') return labels.changes;
  if (action === 'terminal') return labels.terminal;
  if (action === 'file') return labels.file ?? labels.preview;
  if (action === 'artifact') return labels.artifact ?? labels.preview;
  return labels.preview;
}
