import type { DiffSummary } from '../../../entities/run';
import type { AppSettings } from '../../../types';

export function formatRunDiffSummary(
  diffSummary: Pick<DiffSummary, 'additions' | 'deletions' | 'fileCount' | 'hasChanges'>,
  language: AppSettings['language']
) {
  if (!diffSummary.hasChanges) {
    return language === 'zh'
      ? '\u672a\u68c0\u6d4b\u5230\u6587\u4ef6\u53d8\u66f4\u3002'
      : 'No file changes detected.';
  }

  if (language === 'zh') {
    return `${diffSummary.fileCount} \u4e2a\u6587\u4ef6\u53d8\u66f4\uff0c+${diffSummary.additions} / -${diffSummary.deletions}`;
  }

  const fileLabel = diffSummary.fileCount === 1 ? 'file' : 'files';
  return `${diffSummary.fileCount} ${fileLabel} changed, +${diffSummary.additions} / -${diffSummary.deletions}`;
}

export function compactHumanRunSummary(value?: string): string | undefined {
  if (!value) return undefined;

  const compacted = value.replace(/\s+/g, ' ').trim();
  if (!compacted) return undefined;
  if (/^\{[\s\S]*\}$/.test(compacted) || /^\[[\s\S]*\]$/.test(compacted)) return undefined;
  if (/^Tool:\s.+\sStatus:\s.+\s(Target|Result):/i.test(compacted)) return undefined;
  if (/^Tool completed\.?$/i.test(compacted)) return undefined;

  return compacted.length > 180 ? `${compacted.slice(0, 177)}...` : compacted;
}
