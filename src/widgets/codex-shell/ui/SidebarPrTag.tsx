import { GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from 'lucide-react';

type SessionPullRequest = Awaited<
  ReturnType<NonNullable<ElectronAPI['gitPanel']>['shipInfo']>
>['pr'];

interface SidebarPrTagProps {
  pr: SessionPullRequest;
  language: 'en' | 'zh';
}

const STATE_ICON = {
  open: GitPullRequest,
  draft: GitPullRequestDraft,
  merged: GitMerge,
  closed: GitPullRequestClosed,
} as const;

const STATE_TONE: Record<string, string> = {
  open: 'text-success',
  draft: 'text-text-400',
  merged: 'text-accent',
  closed: 'text-text-500',
};

/** GitHub PR status chip for a sidebar session row (official PrTag analog). */
export function SidebarPrTag({ pr, language }: SidebarPrTagProps) {
  if (!pr?.url) return null;
  const key = (
    pr.state === 'merged' || pr.state === 'closed'
      ? pr.state
      : pr.state === 'draft'
        ? 'draft'
        : 'open'
  ) as keyof typeof STATE_ICON;
  const Icon = STATE_ICON[key] ?? GitPullRequest;
  const label =
    language === 'zh' ? `打开 Pull Request #${pr.number}` : `Open pull request #${pr.number}`;

  return (
    <a
      data-sidebar-pr-tag
      data-pr-state={pr.state}
      href={pr.url}
      target="_blank"
      rel="noreferrer"
      aria-label={label}
      onClick={(event) => event.stopPropagation()}
      className={`inline-flex shrink-0 items-center gap-0.5 text-[10px] leading-4 tabular-nums ${STATE_TONE[key] ?? 'text-text-400'}`}
    >
      <Icon size={10} aria-hidden="true" className="shrink-0" />
      <span>#{pr.number}</span>
    </a>
  );
}
