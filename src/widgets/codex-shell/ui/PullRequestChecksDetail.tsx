// 镜像自 Codex v26.818.41509 · 逻辑重写 / 文案逐字转录
import {
  ChevronLeft,
  CircleCheck,
  CircleDot,
  CircleHelp,
  CircleSlash,
  CircleX,
  Clock,
  ExternalLink,
  GitMerge,
  MessageSquare,
} from 'lucide-react';
import type { AppSettings } from '../../../types';
import {
  copy,
  type EnvironmentPullRequestInfo,
  type EnvironmentPrCheckStatus,
} from './EnvironmentSummarySection';
import {
  SummaryPanelItem,
  SummaryPanelItemButton,
  SummaryPanelItemLeading,
  SummaryPanelItemMeta,
} from './SummaryPanelPrimitives';

const statusLabel: Record<
  EnvironmentPrCheckStatus,
  | 'checkFailed'
  | 'checkSucceeded'
  | 'checkRunning'
  | 'checkSkipped'
  | 'checkNeutral'
  | 'checkUnknown'
> = {
  failure: 'checkFailed',
  success: 'checkSucceeded',
  pending: 'checkRunning',
  skipped: 'checkSkipped',
  neutral: 'checkNeutral',
  unknown: 'checkUnknown',
};

const statusIcon: Record<
  EnvironmentPrCheckStatus,
  { Component: typeof CircleCheck; className: string }
> = {
  failure: { Component: CircleX, className: 'text-danger' },
  success: { Component: CircleCheck, className: 'text-success' },
  pending: { Component: Clock, className: 'text-text-400' },
  skipped: { Component: CircleSlash, className: 'text-text-400' },
  neutral: { Component: CircleDot, className: 'text-text-400' },
  unknown: { Component: CircleHelp, className: 'text-text-400' },
};

export function PullRequestChecksDetail({
  language,
  pullRequest,
  onBack,
  onOpenExternal,
}: {
  language: AppSettings['language'];
  pullRequest: EnvironmentPullRequestInfo;
  onBack: () => void;
  onOpenExternal?: (url: string) => void;
}) {
  const t = copy[language === 'zh' ? 'zh' : 'en'];
  const backAriaLabel = language === 'zh' ? '返回摘要' : 'Back to summary';
  const openExternal = (url?: string) => {
    if (!url) return;
    if (onOpenExternal) onOpenExternal(url);
    else void window.electronAPI?.openExternalUrl?.(url);
  };

  return (
    <section data-pr-checks-detail className="min-h-full text-[13px] leading-5 text-text-300">
      <header className="flex min-h-12 items-center gap-2 border-b border-border-subtle px-3.5 py-2">
        <button
          type="button"
          onClick={onBack}
          data-pr-checks-back
          aria-label={backAriaLabel}
          title={backAriaLabel}
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-text-500 hover:bg-control-hover hover:text-text-100"
        >
          <ChevronLeft size={14} />
        </button>
        <span className="min-w-0 flex-1 truncate font-medium text-text-100">
          PR #{pullRequest.number}
        </span>
        <button
          type="button"
          onClick={() => openExternal(pullRequest.url)}
          aria-label={t.openInBrowser}
          title={t.openInBrowser}
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-text-500 hover:bg-control-hover hover:text-text-100"
        >
          <ExternalLink size={14} />
        </button>
      </header>

      <div className="space-y-4 px-3.5 py-3">
        <section>
          <h3 className="mb-1 text-xs font-medium text-text-500">{t.checksTitle}</h3>
          {pullRequest.checks === null ? (
            <p className="text-xs text-text-500">{t.pullRequestUnavailable}</p>
          ) : pullRequest.checks.length === 0 ? (
            <p className="text-xs text-text-500">{t.checksEmpty}</p>
          ) : (
            <div role="list">
              {pullRequest.checks.map((check) => {
                const { Component: Icon, className: iconClass } = statusIcon[check.status];
                const failed = check.status === 'failure';
                return (
                  <SummaryPanelItem key={`${check.name}:${check.workflow ?? ''}`} role="listitem">
                    <SummaryPanelItemLeading className={iconClass}>
                      <Icon size={16} />
                    </SummaryPanelItemLeading>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-text-100">{check.name}</span>
                      {check.workflow ? (
                        <span className="block truncate text-[11px] text-text-500">
                          {check.workflow}
                        </span>
                      ) : null}
                    </span>
                    <SummaryPanelItemMeta
                      className={`text-[11px] ${
                        failed
                          ? 'text-danger'
                          : check.status === 'success'
                            ? 'text-success'
                            : 'text-text-500'
                      }`}
                    >
                      {failed ? (
                        <button
                          type="button"
                          onClick={() => openExternal(check.detailsUrl ?? pullRequest.url)}
                          className="mr-2 rounded-md border border-border-subtle bg-control px-1.5 py-0.5 text-[11px] font-medium text-text-300 hover:bg-control-hover hover:text-text-100"
                        >
                          {t.fix}
                        </button>
                      ) : null}
                      {t[statusLabel[check.status]]}
                    </SummaryPanelItemMeta>
                  </SummaryPanelItem>
                );
              })}
              {pullRequest.mergeable === 'CONFLICTING' ? (
                <SummaryPanelItem role="listitem" data-pr-merge-conflict>
                  <SummaryPanelItemLeading>
                    <GitMerge size={16} />
                  </SummaryPanelItemLeading>
                  <span className="min-w-0 flex-1 truncate text-text-100">{t.mergeConflicts}</span>
                  <SummaryPanelItemMeta className="text-[11px]">
                    <button
                      type="button"
                      onClick={() => openExternal(pullRequest.url)}
                      className="mr-2 rounded-md border border-border-subtle bg-control px-1.5 py-0.5 text-[11px] font-medium text-text-300 hover:bg-control-hover hover:text-text-100"
                    >
                      {t.fix}
                    </button>
                  </SummaryPanelItemMeta>
                </SummaryPanelItem>
              ) : null}
            </div>
          )}
        </section>

        <section>
          <h3 className="mb-1 text-xs font-medium text-text-500">{t.commentsTitle}</h3>
          {pullRequest.comments.length === 0 ? (
            <p className="text-xs text-text-500">{t.commentsEmpty}</p>
          ) : (
            <div role="list">
              {pullRequest.comments.map((comment) => (
                <SummaryPanelItem key={comment.id} role="listitem" className="items-start">
                  <SummaryPanelItemLeading>
                    <MessageSquare size={16} />
                  </SummaryPanelItemLeading>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-medium text-text-100">
                      {comment.author}
                    </span>
                    <span className="block whitespace-pre-wrap break-words text-text-300">
                      {comment.body}
                    </span>
                  </span>
                </SummaryPanelItem>
              ))}
            </div>
          )}
        </section>

        <SummaryPanelItemButton onClick={() => openExternal(pullRequest.url)}>
          <SummaryPanelItemLeading>
            <ExternalLink size={16} />
          </SummaryPanelItemLeading>
          <span className="min-w-0 flex-1 truncate text-text-100">{t.openInBrowser}</span>
        </SummaryPanelItemButton>
      </div>
    </section>
  );
}
