import { useState } from 'react';
import type { HarnessFocusEvent, HarnessStepItem, HarnessStepsEvent } from './types';

export interface HarnessProgressBarProps {
  focus: HarnessFocusEvent | null;
  steps: HarnessStepsEvent | null;
  language?: string;
  onDismiss?: () => void;
}

function stepStatusGlyph(status: HarnessStepItem['status']): string {
  switch (status) {
    case 'done':
      return '✓';
    case 'in_progress':
      return '●';
    case 'failed':
      return '✕';
    case 'skipped':
      return '—';
    default:
      return '○';
  }
}

export function HarnessProgressBar({
  focus,
  steps,
  onDismiss,
  language = 'en',
}: HarnessProgressBarProps) {
  const [expanded, setExpanded] = useState(false);

  if (!focus && !steps) return null;

  const hasSteps = Boolean(steps?.steps.length);
  const summaryText =
    steps?.steps.find((step) => step.status === 'failed')?.title ||
    focus?.focus ||
    steps?.steps.find((step) => step.status === 'in_progress')?.title ||
    (language === 'zh' ? '执行记录' : 'Execution record');

  return (
    <div
      data-testid="harness-progress-bar"
      className="mx-auto my-2 w-full rounded-[var(--oria-card-radius-inner)] border border-border-subtle bg-[var(--oria-card-surface)] px-3 py-2 text-xs text-text-200"
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          disabled={!hasSteps}
          aria-expanded={hasSteps ? expanded : undefined}
        >
          <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-current text-text-400" />
          <span className="truncate font-medium text-text-200">{summaryText}</span>
          {steps && steps.totalCount > 0 ? (
            <span className="shrink-0 rounded-full bg-control px-2 py-0.5 font-mono text-[11px] text-text-400">
              {steps.completedCount}/{steps.totalCount} · {steps.percent}%
            </span>
          ) : null}
        </button>
        {onDismiss ? (
          <button
            type="button"
            onClick={onDismiss}
            aria-label={language === 'zh' ? '收起执行进度' : 'Dismiss progress'}
            className="shrink-0 rounded px-1.5 py-0.5 text-text-400 hover:text-text-200"
          >
            ×
          </button>
        ) : null}
      </div>

      {expanded && steps ? (
        <ol className="mt-2 space-y-1 border-t border-border-subtle pt-2">
          {steps.steps.map((step, idx) => (
            <li
              key={`${idx}-${step.title}`}
              className="flex items-center gap-2 text-[12px] text-text-300"
            >
              <span className="w-3 text-center font-mono text-[11px]">
                {stepStatusGlyph(step.status)}
              </span>
              <span className={step.status === 'done' ? 'line-through opacity-70' : ''}>
                {step.title}
              </span>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}
