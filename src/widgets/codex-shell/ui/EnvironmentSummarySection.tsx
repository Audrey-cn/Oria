import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileDiff,
  GitBranch,
  GitCommitHorizontal,
  GitCompare,
  GitPullRequest,
  Laptop,
  LoaderCircle,
  Plus,
  RefreshCw,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type Ref } from 'react';
import type { AppSettings } from '../../../types';
import { Popover } from '../../../shared/ui/Popover';
import { CommitPushDialog } from './CommitPushDialog';
import {
  CreatePullRequestDialog,
  type CreatePrInput,
  type CreatePrOutcome,
} from './CreatePullRequestDialog';
import {
  SummaryPanelItem,
  SummaryPanelItemButton,
  SummaryPanelItemLabel,
  SummaryPanelItemLeading,
  SummaryPanelItemMeta,
  SummaryPanelSection,
  SummaryPanelSectionHeader,
} from './SummaryPanelPrimitives';
import {
  readEnvironmentSummaryCollapsed,
  writeEnvironmentSummaryCollapsed,
} from '../model/summary-panel-state';

export type EnvironmentPrCheckStatus =
  'success' | 'failure' | 'pending' | 'skipped' | 'neutral' | 'unknown';

export interface EnvironmentPrChecks {
  name: string;
  workflow?: string;
  status: EnvironmentPrCheckStatus;
  detailsUrl?: string;
}

export interface EnvironmentPrComment {
  id: string;
  author: string;
  body: string;
  url?: string;
}

export interface EnvironmentPullRequestInfo {
  url: string;
  state: string;
  number: number;
  checks: EnvironmentPrChecks[] | null;
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN' | null;
  commentCount: number;
  comments: EnvironmentPrComment[];
}

export interface EnvironmentSummarySnapshot {
  state: 'loading' | 'ready' | 'error';
  isRepository: boolean;
  branch: string;
  defaultBranch: string;
  originUrl: string | null;
  compareUrl: string | null;
  fileCount: number;
  stagedFileCount: number;
  additions: number;
  deletions: number;
  ghReady?: boolean;
  pullRequest?: EnvironmentPullRequestInfo | null;
  error?: string;
}

export function countPrChecks(checks: EnvironmentPrChecks[] | null): {
  failing: number;
  passing: number;
  pending: number;
} {
  if (!checks) return { failing: 0, passing: 0, pending: 0 };
  let failing = 0;
  let passing = 0;
  let pending = 0;
  for (const check of checks) {
    if (check.status === 'failure') failing += 1;
    else if (check.status === 'pending' || check.status === 'unknown') pending += 1;
    else passing += 1;
  }
  return { failing, passing, pending };
}

interface EnvironmentBranch {
  name: string;
  current: boolean;
}

interface EnvironmentActionResult {
  ok: boolean;
  error?: string;
  message?: string;
}

type EnvironmentAction = () =>
  EnvironmentActionResult | Promise<EnvironmentActionResult | void> | void;
type EnvironmentValueAction = (
  value: string
) => EnvironmentActionResult | Promise<EnvironmentActionResult | void> | void;

interface EnvironmentSummarySectionViewProps {
  language: AppSettings['language'];
  snapshot: EnvironmentSummarySnapshot;
  branches: EnvironmentBranch[];
  collapsed: boolean;
  onToggleCollapsed: () => void;
  onOpenChanges?: () => void;
  onOpenTerminal?: () => void;
  onRefresh: EnvironmentAction;
  onSwitchBranch: EnvironmentValueAction;
  onCommit: EnvironmentValueAction;
  onPush: EnvironmentAction;
  onOpenCompare: EnvironmentAction;
  onPullRequestDetail?: (pullRequest: EnvironmentPullRequestInfo) => void;
  onCreatePullRequest: (input: CreatePrInput) => Promise<CreatePrOutcome> | void;
}

export const copy = {
  zh: {
    title: '环境信息',
    changes: '变更',
    local: '本地',
    notRepository: '当前工作区不是 Git 仓库',
    unavailable: '无法读取环境信息',
    retry: '重新读取环境信息',
    openTerminal: '打开终端',
    commitOrPush: '提交或推送',
    compare: '比较分支',
    createPullRequest: '创建拉取请求',
    copyBranch: '复制分支名称',
    copied: '已复制分支名称',
    refreshEnvironment: '刷新环境',
    checksTitle: '检查',
    checkFailed: '失败',
    checkSucceeded: '成功',
    checkRunning: '运行中',
    checkSkipped: '已跳过',
    checkNeutral: '中性',
    checkUnknown: '未知',
    checksFailing: '检查未通过',
    checksSuccessful: '检查已通过',
    pendingChecks: '待定检查',
    failingChecksCount: (count: number) => `${count} 项检查未通过`,
    pendingChecksCount: (count: number) => `${count} 项待检查`,
    noChecks: '无 CI 检查',
    checkingPullRequest: '正在检查拉取请求',
    pullRequestUnavailable: '无法获取拉取请求状态',
    checksEmpty: '未报告检查项',
    mergeConflicts: '合并冲突',
    fix: '修复',
    commentsTitle: '评论',
    commentsEmpty: '暂无评论',
    commentCount: (count: number) => `${count} 条评论`,
    openInBrowser: '在浏览器中打开',
  },
  en: {
    title: 'Environment',
    changes: 'Changes',
    local: 'Local',
    notRepository: 'The current workspace is not a Git repository',
    unavailable: 'Environment information is unavailable',
    retry: 'Reload environment information',
    openTerminal: 'Open terminal',
    commitOrPush: 'Commit or push',
    compare: 'Compare branch',
    createPullRequest: 'Create pull request',
    copyBranch: 'Copy branch name',
    copied: 'Branch name copied',
    refreshEnvironment: 'Refresh environment',
    checksTitle: 'Checks',
    checkFailed: 'Failed',
    checkSucceeded: 'Succeeded',
    checkRunning: 'Running',
    checkSkipped: 'Skipped',
    checkNeutral: 'Neutral',
    checkUnknown: 'Unknown',
    checksFailing: 'Checks failing',
    checksSuccessful: 'Checks passing',
    pendingChecks: 'Pending checks',
    failingChecksCount: (count: number) => `${count} checks failing`,
    pendingChecksCount: (count: number) => `${count} checks pending`,
    noChecks: 'No CI checks',
    checkingPullRequest: 'Checking pull request',
    pullRequestUnavailable: 'Unable to fetch pull request status',
    checksEmpty: 'No checks reported',
    mergeConflicts: 'Merge conflicts',
    fix: 'Fix',
    commentsTitle: 'Comments',
    commentsEmpty: 'No comments yet',
    commentCount: (count: number) => `${count} comments`,
    openInBrowser: 'Open in browser',
  },
} as const;

type EnvironmentCopy = (typeof copy)[keyof typeof copy];

function ChecksPill({ checks, t }: { checks: EnvironmentPrChecks[] | null; t: EnvironmentCopy }) {
  if (checks == null) return null;
  const { failing, pending } = countPrChecks(checks);
  let label: string;
  let tone: 'danger' | 'success' | 'neutral';
  if (checks.length === 0) {
    label = t.noChecks;
    tone = 'neutral';
  } else if (failing > 0) {
    label = t.checksFailing;
    tone = 'danger';
  } else if (pending > 0) {
    label = t.pendingChecks;
    tone = 'neutral';
  } else {
    label = t.checksSuccessful;
    tone = 'success';
  }
  const toneClass =
    tone === 'danger' ? 'text-danger' : tone === 'success' ? 'text-success' : 'text-text-500';
  return (
    <span
      className={`rounded-full border border-border-subtle bg-control px-1.5 text-[11px] leading-4 ${toneClass}`}
    >
      {label}
    </span>
  );
}

function EnvironmentRow({
  icon,
  label,
  meta,
  disabled,
  onClick,
  children,
  buttonRef,
  ariaControls,
  ariaExpanded,
  ariaHasPopup,
  'data-status-inspector-focus-row': statusInspectorFocusRow,
}: {
  icon: React.ReactNode;
  label: React.ReactNode;
  meta?: React.ReactNode;
  disabled?: boolean;
  onClick?: () => void;
  children?: React.ReactNode;
  buttonRef?: Ref<HTMLButtonElement>;
  ariaControls?: string;
  ariaExpanded?: boolean;
  ariaHasPopup?: 'menu' | 'dialog';
  'data-status-inspector-focus-row'?: string;
}) {
  const content = (
    <>
      <SummaryPanelItemLeading>{icon}</SummaryPanelItemLeading>
      <SummaryPanelItemLabel className="text-text-100">{label}</SummaryPanelItemLabel>
      {meta ? <SummaryPanelItemMeta>{meta}</SummaryPanelItemMeta> : null}
      {children}
    </>
  );
  if (!onClick) {
    return <SummaryPanelItem data-environment-summary-row>{content}</SummaryPanelItem>;
  }
  return (
    <SummaryPanelItemButton
      ref={buttonRef}
      data-environment-summary-row
      data-status-inspector-focus-row={statusInspectorFocusRow}
      disabled={disabled}
      onClick={onClick}
      aria-controls={ariaControls}
      aria-expanded={ariaExpanded}
      aria-haspopup={ariaHasPopup}
    >
      {content}
    </SummaryPanelItemButton>
  );
}

async function settleAction(
  action: EnvironmentAction | EnvironmentValueAction,
  value?: string
): Promise<EnvironmentActionResult | undefined> {
  const result = value === undefined ? (action as EnvironmentAction)() : action(value);
  return (await Promise.resolve(result)) ?? undefined;
}

export function EnvironmentSummarySectionView({
  language,
  snapshot,
  branches,
  collapsed,
  onToggleCollapsed,
  onOpenChanges,
  onOpenTerminal,
  onRefresh,
  onSwitchBranch,
  onCommit,
  onPush,
  onOpenCompare,
  onPullRequestDetail,
  onCreatePullRequest,
}: EnvironmentSummarySectionViewProps) {
  const t = copy[language === 'zh' ? 'zh' : 'en'];
  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const [gitActionsOpen, setGitActionsOpen] = useState(false);
  const [createPrOpen, setCreatePrOpen] = useState(false);
  const [localMenuOpen, setLocalMenuOpen] = useState(false);
  const [pendingAction, setPendingAction] = useState<string>();
  const [actionStatus, setActionStatus] = useState<string>();
  const branchTriggerRef = useRef<HTMLButtonElement>(null);
  const gitActionsTriggerRef = useRef<HTMLButtonElement>(null);
  const localTriggerRef = useRef<HTMLButtonElement>(null);

  const runAction = async (
    id: string,
    action: EnvironmentAction | EnvironmentValueAction,
    value?: string
  ) => {
    if (pendingAction) return;
    setPendingAction(id);
    setActionStatus(undefined);
    try {
      const result = await settleAction(action, value);
      if (result?.ok === false) setActionStatus(result.error || t.unavailable);
      else if (result?.message) setActionStatus(result.message);
    } catch (error) {
      setActionStatus(error instanceof Error ? error.message : t.unavailable);
    } finally {
      setPendingAction(undefined);
    }
  };

  const copyBranch = async () => {
    if (!snapshot.branch) return;
    await navigator.clipboard?.writeText(snapshot.branch);
    setActionStatus(t.copied);
  };

  return (
    <SummaryPanelSection data-environment-summary>
      <SummaryPanelSectionHeader
        title={
          <button
            type="button"
            onClick={onToggleCollapsed}
            aria-expanded={!collapsed}
            data-status-inspector-action="section-toggle"
            data-status-inspector-section-toggle="env"
            className="group flex min-w-0 items-center gap-1.5 text-left transition-colors hover:text-text-200 focus-visible:outline-2 focus-visible:outline-offset-1"
          >
            <ChevronRight
              size={12}
              className={`text-text-500 transition-transform ${collapsed ? '' : 'rotate-90'}`}
            />
            <span className="min-w-0 flex-1 truncate">{t.title}</span>
          </button>
        }
        actions={
          <>
            {snapshot.state === 'loading' ? (
              <LoaderCircle size={14} className="animate-spin text-text-500" />
            ) : null}
            {collapsed && snapshot.isRepository ? (
              <span className="flex items-center gap-1.5 font-medium tabular-nums">
                <span className="text-success">+{snapshot.additions.toLocaleString()}</span>
                <span className="text-danger">-{snapshot.deletions.toLocaleString()}</span>
              </span>
            ) : null}
            <button
              type="button"
              onClick={() => onOpenTerminal?.()}
              disabled={!onOpenTerminal}
              aria-label={t.openTerminal}
              title={t.openTerminal}
              className="flex size-7 items-center justify-center rounded-md text-text-400 hover:bg-control-hover hover:text-text-100 disabled:opacity-40"
            >
              <Plus size={16} />
            </button>
          </>
        }
      />

      {collapsed ? null : (
        <>
          {snapshot.state === 'error' ? (
            <EnvironmentRow
              icon={<RefreshCw size={16} />}
              label={snapshot.error || t.unavailable}
              onClick={() => void runAction('refresh', onRefresh)}
            />
          ) : (
            <>
              {snapshot.isRepository ? (
                <EnvironmentRow
                  icon={<FileDiff size={16} />}
                  label={t.changes}
                  onClick={onOpenChanges}
                  meta={
                    <span className="flex items-center gap-1.5 font-medium tabular-nums">
                      <span className="text-success">+{snapshot.additions.toLocaleString()}</span>
                      <span className="text-danger">-{snapshot.deletions.toLocaleString()}</span>
                    </span>
                  }
                />
              ) : null}
              <EnvironmentRow
                icon={<Laptop size={16} />}
                label={t.local}
                buttonRef={localTriggerRef}
                ariaControls="environment-local-menu"
                ariaExpanded={localMenuOpen}
                ariaHasPopup="menu"
                onClick={
                  onOpenTerminal
                    ? () => {
                        setBranchMenuOpen(false);
                        setGitActionsOpen(false);
                        setLocalMenuOpen((open) => !open);
                      }
                    : undefined
                }
                meta={onOpenTerminal ? <ChevronDown size={14} /> : undefined}
              />
              <Popover
                isOpen={localMenuOpen}
                anchorRef={localTriggerRef}
                onClose={() => setLocalMenuOpen(false)}
                className="w-[244px] overflow-hidden p-1"
                align="left"
                showCloseButton={false}
                modal={false}
                sideOffset={4}
                viewportPadding={12}
                ignoreOutsideSelector="[data-codex-summary-popover], [data-progress-dock]"
              >
                <div id="environment-local-menu" data-environment-local-menu role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setLocalMenuOpen(false);
                      onOpenTerminal?.();
                    }}
                    className="w-full rounded-md px-2 py-1.5 text-left text-xs text-text-200 hover:bg-control-hover"
                  >
                    {t.openTerminal}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setLocalMenuOpen(false);
                      void runAction('refresh', onRefresh);
                    }}
                    className="w-full rounded-md px-2 py-1.5 text-left text-xs text-text-300 hover:bg-control-hover"
                  >
                    {t.refreshEnvironment}
                  </button>
                </div>
              </Popover>

              {snapshot.isRepository ? (
                <>
                  <EnvironmentRow
                    icon={<GitBranch size={16} />}
                    label={snapshot.branch || snapshot.defaultBranch || 'HEAD'}
                    buttonRef={branchTriggerRef}
                    ariaControls="environment-branch-menu"
                    ariaExpanded={branchMenuOpen}
                    ariaHasPopup="menu"
                    onClick={() => {
                      setLocalMenuOpen(false);
                      setGitActionsOpen(false);
                      setBranchMenuOpen((open) => !open);
                    }}
                    meta={<ChevronDown size={14} />}
                  />
                  <Popover
                    isOpen={branchMenuOpen}
                    anchorRef={branchTriggerRef}
                    onClose={() => setBranchMenuOpen(false)}
                    className="w-[244px] overflow-hidden p-1"
                    align="left"
                    showCloseButton={false}
                    modal={false}
                    sideOffset={4}
                    viewportPadding={12}
                    ignoreOutsideSelector="[data-codex-summary-popover], [data-progress-dock]"
                  >
                    <div id="environment-branch-menu" data-environment-branch-menu role="menu">
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => void copyBranch()}
                        className="w-full rounded-md px-2 py-1.5 text-left text-xs text-text-300 hover:bg-control-hover"
                      >
                        {t.copyBranch}
                      </button>
                      {branches.map((branch) => (
                        <button
                          key={branch.name}
                          type="button"
                          role="menuitemradio"
                          aria-checked={branch.current}
                          disabled={branch.current || Boolean(pendingAction)}
                          onClick={() => {
                            void runAction('branch', onSwitchBranch, branch.name);
                            setBranchMenuOpen(false);
                          }}
                          className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs text-text-200 hover:bg-control-hover disabled:opacity-50"
                        >
                          <span className="truncate">{branch.name}</span>
                          {branch.current ? '✓' : null}
                        </button>
                      ))}
                    </div>
                  </Popover>

                  <EnvironmentRow
                    icon={<GitCommitHorizontal size={16} />}
                    label={t.commitOrPush}
                    buttonRef={gitActionsTriggerRef}
                    ariaControls="environment-git-actions"
                    ariaExpanded={gitActionsOpen}
                    ariaHasPopup="dialog"
                    onClick={() => {
                      setLocalMenuOpen(false);
                      setBranchMenuOpen(false);
                      setGitActionsOpen((open) => !open);
                    }}
                  />
                  <CommitPushDialog
                    isOpen={gitActionsOpen}
                    onClose={() => setGitActionsOpen(false)}
                    language={language}
                    snapshot={snapshot}
                    pending={Boolean(pendingAction)}
                    onCommit={(message) => void runAction('commit', onCommit, message)}
                    onPush={() => void runAction('push', onPush)}
                  />
                  <CreatePullRequestDialog
                    isOpen={createPrOpen}
                    onClose={() => setCreatePrOpen(false)}
                    language={language}
                    snapshot={snapshot}
                    onCreate={onCreatePullRequest}
                    onOpenUrl={(url) => window.electronAPI?.openExternalUrl?.(url)}
                  />

                  {snapshot.compareUrl ? (
                    <EnvironmentRow
                      icon={<GitCompare size={16} />}
                      label={t.compare}
                      onClick={() => void runAction('compare', onOpenCompare)}
                      meta={<ExternalLink size={14} />}
                    />
                  ) : null}

                  {snapshot.pullRequest ? (
                    <EnvironmentRow
                      icon={<GitPullRequest size={16} />}
                      label={`PR #${snapshot.pullRequest.number}`}
                      data-status-inspector-focus-row={`pr:${snapshot.pullRequest.number}`}
                      onClick={() => {
                        const pr = snapshot.pullRequest;
                        if (!pr) return;
                        if (onPullRequestDetail) onPullRequestDetail(pr);
                        else void window.electronAPI?.openExternalUrl?.(pr.url);
                      }}
                      meta={
                        <span className="flex items-center gap-1.5">
                          <ChecksPill checks={snapshot.pullRequest.checks} t={t} />
                          {snapshot.pullRequest.commentCount > 0 ? (
                            <span className="text-text-400">
                              {t.commentCount(snapshot.pullRequest.commentCount)}
                            </span>
                          ) : null}
                        </span>
                      }
                    />
                  ) : snapshot.branch ? (
                    <EnvironmentRow
                      icon={<GitPullRequest size={16} />}
                      label={t.createPullRequest}
                      disabled={Boolean(pendingAction)}
                      ariaHasPopup="dialog"
                      onClick={() => {
                        setLocalMenuOpen(false);
                        setBranchMenuOpen(false);
                        setGitActionsOpen(false);
                        setCreatePrOpen(true);
                      }}
                    />
                  ) : null}
                </>
              ) : snapshot.state === 'ready' ? (
                <div className="px-8 py-1 text-xs text-text-500">{t.notRepository}</div>
              ) : null}
            </>
          )}
          {actionStatus ? (
            <div role="status" className="px-8 py-1 text-[11px] leading-4 text-text-400">
              {actionStatus}
            </div>
          ) : null}
        </>
      )}
    </SummaryPanelSection>
  );
}

const initialSnapshot: EnvironmentSummarySnapshot = {
  state: 'loading',
  isRepository: false,
  branch: '',
  defaultBranch: '',
  originUrl: null,
  compareUrl: null,
  fileCount: 0,
  stagedFileCount: 0,
  additions: 0,
  deletions: 0,
  ghReady: false,
  pullRequest: null,
};

// Stale-while-revalidate cache keyed by session: switching conversations or
// reopening the panel keeps the last ready snapshot and refreshes in the
// background, so the skeleton only ever appears when a session has never
// loaded. Only real 'ready' data is warmed — errors re-surface fresh.
const MAX_WARMED_SESSIONS = 20;
const warmedSnapshotBySession = new Map<string, EnvironmentSummarySnapshot>();
const warmedBranchesBySession = new Map<string, EnvironmentBranch[]>();

function rememberWarmSession(
  sessionId: string,
  snapshot: EnvironmentSummarySnapshot,
  branches: EnvironmentBranch[]
): void {
  if (snapshot.state !== 'ready') return;
  warmedSnapshotBySession.set(sessionId, snapshot);
  warmedBranchesBySession.set(sessionId, branches);
  if (warmedSnapshotBySession.size > MAX_WARMED_SESSIONS) {
    const oldest = warmedSnapshotBySession.keys().next().value;
    if (oldest !== undefined) {
      warmedSnapshotBySession.delete(oldest);
      warmedBranchesBySession.delete(oldest);
    }
  }
}

export function EnvironmentSummarySection({
  language,
  sessionId,
  onOpenChanges,
  onOpenTerminal,
  onPullRequestDetail,
}: {
  language: AppSettings['language'];
  sessionId: string;
  onOpenChanges?: () => void;
  onOpenTerminal?: () => void;
  onPullRequestDetail?: (pullRequest: EnvironmentPullRequestInfo) => void;
}) {
  const [snapshot, setSnapshot] = useState<EnvironmentSummarySnapshot>(
    () => warmedSnapshotBySession.get(sessionId) ?? initialSnapshot
  );
  const [branches, setBranches] = useState<EnvironmentBranch[]>(
    () => warmedBranchesBySession.get(sessionId) ?? []
  );
  const snapshotRef = useRef(snapshot);
  const branchesRef = useRef(branches);
  const [environmentCollapsed, setEnvironmentCollapsed] = useState(() =>
    readEnvironmentSummaryCollapsed(sessionId)
  );
  useEffect(() => {
    setEnvironmentCollapsed(readEnvironmentSummaryCollapsed(sessionId));
  }, [sessionId]);
  const toggleEnvironmentCollapsed = () => {
    setEnvironmentCollapsed((previous) => {
      const next = !previous;
      writeEnvironmentSummaryCollapsed(sessionId, next);
      return next;
    });
  };

  const commitState = useCallback(
    (next: EnvironmentSummarySnapshot, nextBranches: EnvironmentBranch[]) => {
      snapshotRef.current = next;
      branchesRef.current = nextBranches;
      setSnapshot(next);
      setBranches(nextBranches);
      rememberWarmSession(sessionId, next, nextBranches);
    },
    [sessionId]
  );

  const refresh = useCallback(async () => {
    const api = window.electronAPI?.gitPanel;
    if (!sessionId || !api?.getSummary) {
      commitState({ ...initialSnapshot, state: 'error' }, []);
      return;
    }
    try {
      const [summary, branchResult] = await Promise.all([
        api.getSummary({ sessionId }),
        api.listBranches({ sessionId }),
      ]);
      const previous = snapshotRef.current;
      commitState(
        {
          state: 'ready',
          ...summary,
          // shipInfo refreshes on its own cadence; carry the last known PR
          // state forward so the git refresh never blanks it out.
          ghReady: previous.ghReady,
          pullRequest: previous.pullRequest,
        },
        branchResult.ok ? (branchResult.branches ?? []) : []
      );
    } catch (error) {
      commitState(
        {
          ...initialSnapshot,
          state: 'error',
          error: error instanceof Error ? error.message : undefined,
        },
        []
      );
    }
  }, [sessionId, commitState]);

  const refreshShipInfo = useCallback(async () => {
    const api = window.electronAPI?.gitPanel;
    if (!sessionId || !api?.shipInfo) return;
    const shipInfo = await api.shipInfo({ sessionId }).catch(() => null);
    const previous = snapshotRef.current;
    commitState(
      {
        ...previous,
        ghReady: shipInfo?.ghReady ?? false,
        pullRequest: shipInfo?.pr ?? null,
      },
      branchesRef.current
    );
  }, [sessionId, commitState]);

  useEffect(() => {
    const warmed = warmedSnapshotBySession.get(sessionId);
    snapshotRef.current = warmed ?? initialSnapshot;
    branchesRef.current = warmedBranchesBySession.get(sessionId) ?? [];
    setSnapshot(snapshotRef.current);
    setBranches(branchesRef.current);
    void refresh();
    void refreshShipInfo();
    const timer = window.setInterval(() => void refresh(), 2_000);
    const shipInfoTimer = window.setInterval(() => void refreshShipInfo(), 30_000);
    return () => {
      window.clearInterval(timer);
      window.clearInterval(shipInfoTimer);
    };
  }, [refresh, refreshShipInfo, sessionId]);

  if (!sessionId) return null;
  const api = typeof window === 'undefined' ? undefined : window.electronAPI?.gitPanel;

  return (
    <EnvironmentSummarySectionView
      language={language}
      snapshot={snapshot}
      branches={branches}
      collapsed={environmentCollapsed}
      onToggleCollapsed={toggleEnvironmentCollapsed}
      onOpenChanges={onOpenChanges}
      onOpenTerminal={onOpenTerminal}
      onRefresh={() => {
        void refresh();
        void refreshShipInfo();
      }}
      onSwitchBranch={async (branchName) => {
        if (!api?.switchBranch) return { ok: false, error: 'Git is unavailable.' };
        const result = await api.switchBranch({ sessionId, branchName });
        // A checkout can change which branch has a PR, so refetch shipInfo too.
        if (result.ok) await Promise.all([refresh(), refreshShipInfo()]);
        return result;
      }}
      onCommit={async (message) => {
        if (!api?.commit) return { ok: false, error: 'Git is unavailable.' };
        const result = await api.commit({ sessionId, message });
        if (result.ok) await refresh();
        return result;
      }}
      onPush={async () => {
        if (!api?.push) return { ok: false, error: 'Git is unavailable.' };
        const result = await api.push({ sessionId, branch: snapshot.branch || undefined });
        if (result.ok) await refresh();
        return result;
      }}
      onOpenCompare={() => {
        if (!snapshot.compareUrl) return;
        void window.electronAPI?.openExternalUrl?.(snapshot.compareUrl);
      }}
      onPullRequestDetail={onPullRequestDetail}
      onCreatePullRequest={async ({ title, body, draft }) => {
        if (!api?.createPr) return { ok: false, error: 'GitHub CLI is unavailable.' };
        const result = await api.createPr({ sessionId, title, body, draft });
        // A new PR changes the shipInfo answer immediately.
        if (result.ok) await Promise.all([refresh(), refreshShipInfo()]);
        return result;
      }}
    />
  );
}
