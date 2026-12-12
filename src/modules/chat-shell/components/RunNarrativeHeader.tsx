import { AlertCircle, CheckCircle2, ChevronRight } from 'lucide-react';
import type { AppSettings } from '../../../types';
import type { RunThreadView } from '../../../features/run-activity';
import { tLang } from '@/shared/i18n';
import { OriaThinkingMascot } from '@/shared/ui/OriaThinkingMascot';
import { runActivityCopy, translateRunActivityText } from './runActivityPresentation';

interface RunNarrativeHeaderProps {
  threadView?: RunThreadView;
  language: AppSettings['language'];
  /** Whether the agent turn is actively streaming/responding right now. */
  isRunning: boolean;
  onOpenProgress?: () => void;
}

type NarrativeTone = 'running' | 'complete' | 'error';

function toneForStatus(status: RunThreadView['status'], isRunning: boolean): NarrativeTone {
  if (isRunning) return 'running';
  if (status === 'error') return 'error';
  if (status === 'complete') return 'complete';
  return 'running';
}

const TONE_ICON_CLASS: Record<NarrativeTone, string> = {
  running: 'text-text-400',
  complete: 'text-success',
  error: 'text-danger',
};

/**
 * High-signal narrative line shown at the top of the live agent turn.
 *
 * Surfaces the run thread view's localized title/summary ("正在修改文件…" /
 * "已检查上下文") so the user can read what the agent is doing without opening
 * the progress inspector. The detailed step list still lives in the run blocks
 * below and in the "!" progress popover.
 */
export function RunNarrativeHeader({
  threadView,
  language,
  isRunning,
  onOpenProgress,
}: RunNarrativeHeaderProps) {
  if (!threadView || !threadView.hasActivity) return null;

  const copy = runActivityCopy[language === 'zh' ? 'zh' : 'en'];
  const tone = toneForStatus(threadView.status, isRunning);
  const lang = language === 'zh' ? 'zh' : 'en';
  // While the turn is still live, never claim "任务已完成" even if every recorded
  // step already flipped to complete (model may still be thinking / streaming).
  let titleKey = threadView.titleKey;
  let titleFallback = threadView.title;
  if (isRunning && (titleKey === 'narrative.complete' || threadView.status === 'complete')) {
    titleKey = 'narrative.idle';
    titleFallback = copy.running;
  }
  const title = translateRunActivityText(titleKey, titleFallback, language) || copy.activity;
  const stepsN = String(threadView.completedCount || threadView.totalCount || 0);
  let summary =
    threadView.summary || threadView.summaryKey
      ? translateRunActivityText(threadView.summaryKey, threadView.summary, language, {
          n: stepsN,
        })
      : undefined;
  // Localize leftover English "N steps completed." summaries (and template leftovers).
  if (
    summary &&
    (/\bsteps? completed\.?$/i.test(summary.trim()) ||
      summary.includes('{n}') ||
      threadView.summaryKey === 'narrative.stepsCompleted')
  ) {
    summary = tLang(lang, 'chat.runpresentation.stepsCompleted', { n: stepsN });
  } else if (isRunning && threadView.completedCount > 0 && !summary) {
    summary = tLang(lang, 'chat.runpresentation.stepsCompleted', {
      n: String(threadView.completedCount),
    });
  }
  const showCounter =
    threadView.totalCount > 0 && (threadView.completedCount > 0 || threadView.totalCount > 1);

  const Icon = tone === 'error' ? AlertCircle : CheckCircle2;
  const interactive = Boolean(onOpenProgress);

  const body = (
    <>
      <span
        className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center ${TONE_ICON_CLASS[tone]}`}
      >
        {tone === 'running' ? <OriaThinkingMascot state="tool" size={15} /> : <Icon size={14} />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="truncate text-[13px] font-medium text-text-100">{title}</span>
          {showCounter ? (
            <span className="shrink-0 rounded-full bg-control px-1.5 py-px text-[10px] tabular-nums text-text-500">
              {threadView.completedCount}/{threadView.totalCount}
            </span>
          ) : null}
        </span>
        {summary ? (
          <span className="mt-0.5 block truncate text-[11px] leading-4 text-text-500">
            {summary}
          </span>
        ) : null}
      </span>
      {interactive ? (
        <ChevronRight
          size={14}
          className="mt-0.5 shrink-0 text-text-500 opacity-0 transition-opacity group-hover:opacity-70 group-focus-visible:opacity-70"
        />
      ) : null}
    </>
  );

  const className = 'flex w-full items-start gap-2 rounded-lg bg-control/40 px-3 py-2 text-left';

  if (!interactive) {
    return (
      <div data-run-narrative-header className={className}>
        {body}
      </div>
    );
  }

  return (
    <button
      type="button"
      data-run-narrative-header
      onClick={onOpenProgress}
      aria-label={copy.progress}
      title={copy.progress}
      className={`group ${className} transition-colors hover:bg-control-hover/60`}
    >
      {body}
    </button>
  );
}
