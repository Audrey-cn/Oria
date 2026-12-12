import { BotSurfaceVisibleContext } from '../../bot-shell';
import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleHelp,
  CircleX,
  Clock,
  File,
  Files,
  GitCompare,
  GitPullRequest,
  Globe,
  LayoutGrid,
  MoreVertical,
  Puzzle,
  Terminal,
} from 'lucide-react';
import { useEscapeDismissLayer } from '../../../shared/hooks/useEscapeDismissLayer';
import { Popover } from '../../../shared/ui/Popover';
import type { OriaCoreSubagentActivityDoc } from '../model/types';
import type { SessionOverviewArtifact } from '../model/sessionOverviewArtifacts';

const AUTO_DOCK_STORAGE_KEY = 'new-cc:session-overview-auto-dock:v1';
const DOCKED_OVERRIDES_STORAGE_KEY = 'new-cc:session-overview-docked-overrides:v1';
export const SESSION_OVERVIEW_DOCKED_INSET = 316;
const DOCK_MIN_MAIN_WIDTH = 920;
const INITIAL_ARTIFACT_LIMIT = 6;

function readDockedOverrides(): Record<string, 'open' | 'closed'> {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(DOCKED_OVERRIDES_STORAGE_KEY) ?? '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value).filter(([, state]) => state === 'open' || state === 'closed')
    );
  } catch {
    return {};
  }
}

export interface SessionOverviewProcessItem {
  id: string;
  name: string;
  status: string;
}

interface SessionOverviewPopoverProps {
  sessionId: string;
  workspaceRoot?: string;
  language: 'en' | 'zh';
  subagents: readonly OriaCoreSubagentActivityDoc[];
  processes: readonly SessionOverviewProcessItem[];
  artifacts: readonly SessionOverviewArtifact[];
  changedFileCount?: number;
  browserTabCount?: number;
  isRightPanelOpen?: boolean;
  /** Optional override (primarily for tests); when omitted, derived from main-surface width. */
  canDock?: boolean;
  onDockedChange?: (docked: boolean) => void;
  onOpenTool: (kind: 'changes' | 'files' | 'terminal' | 'browser') => void;
  onOpenPlugins?: () => void;
  onOpenProcess: (id: string) => void;
  onOpenSubagent: (id: string) => void;
  onContinueSubagent?: (id: string) => void;
  onOpenArtifact: (artifact: SessionOverviewArtifact) => void;
}

const itemClass =
  'flex w-full min-w-0 items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] text-text-200 transition-colors hover:bg-control-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent';
type OverviewPullRequest = {
  number: number;
  title: string;
  url: string;
  checkState?: 'success' | 'failure' | 'pending';
};

function githubRepository(remote: string | null): string | undefined {
  const match =
    /^(?:git@github\.com:|(?:https?|ssh):\/\/(?:[^@/]+@)?github\.com\/)([\w.-]+\/[\w.-]+)\/?$/i.exec(
      remote?.trim() ?? ''
    );
  return match?.[1].replace(/\.git$/i, '');
}

const sectionClass = 'border-t border-border-subtle px-2 py-2';
const sectionToggleClass =
  'group mb-1 flex w-full items-center gap-1.5 rounded-md px-2 py-0.5 text-left text-[11px] font-medium text-text-300 transition-colors hover:bg-control-hover hover:text-text-200 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent';

function readAutoDockPreference(): boolean {
  try {
    const raw = localStorage.getItem(AUTO_DOCK_STORAGE_KEY);
    if (raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

function writeAutoDockPreference(enabled: boolean): void {
  try {
    localStorage.setItem(AUTO_DOCK_STORAGE_KEY, String(enabled));
  } catch {
    // Ignore storage failures in restricted environments.
  }
}

function isSubagentActive(status: string): boolean {
  return status === 'active' || status === 'updated' || status === 'running';
}

function formatSubagentLabel(agent: OriaCoreSubagentActivityDoc, zh: boolean): string {
  const objective = (agent.objective ?? '').trim();
  const displayName = (agent.displayName ?? '').trim();

  const isValidLabel = (text: string): boolean => {
    if (!text) return false;
    return !text.startsWith('{') && !text.startsWith('[');
  };

  if (isValidLabel(objective)) return objective;
  if (isValidLabel(displayName)) return displayName;
  return zh ? '子智能体任务' : 'Subagent task';
}

function formatSubagentStatus(status: string, zh: boolean): string | null {
  if (isSubagentActive(status)) return null;
  switch (status) {
    case 'error':
      return zh ? '失败' : 'Error';
    case 'timeout':
      return zh ? '超时' : 'Timeout';
    case 'interrupted':
      return zh ? '已中断' : 'Stopped';
    case 'done':
      return null;
    default:
      return null;
  }
}

export function SessionOverviewPopover({
  sessionId,
  workspaceRoot,
  language,
  subagents,
  processes,
  artifacts,
  changedFileCount = 0,
  browserTabCount = 0,
  isRightPanelOpen = false,
  canDock: canDockOverride,
  onDockedChange,
  onOpenTool,
  onOpenPlugins,
  onOpenProcess,
  onOpenSubagent,
  onContinueSubagent,
  onOpenArtifact,
}: SessionOverviewPopoverProps) {
  const [autoDockEnabled, setAutoDockEnabled] = useState<boolean>(readAutoDockPreference);
  const [popoverSessionId, setPopoverSessionId] = useState<string | null>(null);
  const [dockedOverrides, setDockedOverrides] = useState(readDockedOverrides);
  const [seenArtifacts, setSeenArtifacts] = useState<Record<string, number>>({});
  const [menuOpen, setMenuOpen] = useState(false);
  const [sectionOverrides, setSectionOverrides] = useState<
    Record<
      string,
      Partial<Record<'subagents' | 'processes' | 'artifacts' | 'pullRequests', boolean>>
    >
  >({});
  const [showAllArtifacts, setShowAllArtifacts] = useState<Record<string, boolean>>({});
  const [prState, setPrState] = useState<{
    sessionId: string;
    workspaceRoot?: string;
    status: 'loading' | 'ready' | 'unavailable';
    rows: OverviewPullRequest[];
  } | null>(null);
  const [measuredCanDock, setMeasuredCanDock] = useState<boolean>(false);

  const menuRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const prevRightPanelOpenRef = useRef(isRightPanelOpen);
  const popoverId = useId();

  useEffect(() => {
    if (canDockOverride !== undefined) return;
    const measure = () => {
      const mainSurface = document.querySelector<HTMLElement>('[data-shell-main-surface]');
      if (!mainSurface) {
        setMeasuredCanDock(false);
        return;
      }
      const width = mainSurface.getBoundingClientRect().width;
      setMeasuredCanDock(width >= DOCK_MIN_MAIN_WIDTH);
    };
    let observer: ResizeObserver | null = null;
    let observedSurface: HTMLElement | null = null;
    const findSurface = () => {
      const surface = document.querySelector<HTMLElement>('[data-shell-main-surface]');
      if (surface !== observedSurface) {
        observer?.disconnect();
        observedSurface = surface;
        if (surface && typeof ResizeObserver !== 'undefined') {
          observer = new ResizeObserver(measure);
          observer.observe(surface);
        }
      }
      measure();
    };
    findSurface();
    const mutations = new MutationObserver(findSurface);
    mutations.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', measure);
    return () => {
      mutations.disconnect();
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [canDockOverride, sessionId]);

  const effectiveCanDock = (canDockOverride ?? measuredCanDock) && !isRightPanelOpen;

  const running = useMemo(
    () => processes.filter((process) => process.status === 'running'),
    [processes]
  );
  const sortedProcesses = useMemo(
    () => [
      ...processes.filter((process) => process.status === 'running'),
      ...processes.filter((process) => process.status !== 'running'),
    ],
    [processes]
  );
  const hasActiveSubagent = useMemo(
    () => subagents.some((agent) => isSubagentActive(agent.status)),
    [subagents]
  );
  const hasEngineeringActivity =
    changedFileCount > 0 ||
    browserTabCount > 0 ||
    subagents.length > 0 ||
    processes.length > 0 ||
    artifacts.length > 0;

  useEffect(() => {
    try {
      sessionStorage.setItem(DOCKED_OVERRIDES_STORAGE_KEY, JSON.stringify(dockedOverrides));
    } catch {
      // Storage may be unavailable in restricted environments.
    }
  }, [dockedOverrides]);

  // Yield immediately when the right panel opens.
  useLayoutEffect(() => {
    const wasOpen = prevRightPanelOpenRef.current;
    prevRightPanelOpenRef.current = isRightPanelOpen;
    if (!wasOpen && isRightPanelOpen) {
      setMenuOpen(false);
      setPopoverSessionId(null);
    }
  }, [isRightPanelOpen]);

  // Reset popover open state when switching sessions.
  useLayoutEffect(() => {
    setMenuOpen(false);
    setPopoverSessionId(null);
  }, [sessionId]);

  const dockedOverride = sessionId ? dockedOverrides[sessionId] : undefined;
  const isDockedOpen = Boolean(
    sessionId &&
    effectiveCanDock &&
    (dockedOverride === 'open' ||
      (dockedOverride !== 'closed' && autoDockEnabled && hasEngineeringActivity))
  );
  const isPopoverOpen = Boolean(sessionId && !effectiveCanDock && popoverSessionId === sessionId);
  const isWorkbenchVisible = useContext(BotSurfaceVisibleContext);
  const isVisible = isDockedOpen || isPopoverOpen;

  useEffect(() => {
    setPrState(null);
    const api = window.electronAPI?.gitPanel;
    if (!isVisible || !isWorkbenchVisible || !sessionId || !api?.getSummary) return;
    let cancelled = false;
    void (async () => {
      try {
        const summary = await api.getSummary({ sessionId });
        if (cancelled || !summary.isRepository) return;
        setPrState({ sessionId, workspaceRoot, status: 'loading', rows: [] });
        const repo = githubRepository(summary.originUrl);
        const [branchResult, inboxResult] = await Promise.allSettled([
          summary.branch && api.prList
            ? api.prList({ sessionId, branches: [summary.branch] })
            : undefined,
          repo && api.prInbox
            ? api.prInbox({ sessionId, view: 'all', state: 'OPEN', repo })
            : undefined,
        ]);
        if (cancelled) return;
        const branch = branchResult.status === 'fulfilled' ? branchResult.value : undefined;
        const inbox = inboxResult.status === 'fulfilled' ? inboxResult.value : undefined;
        const rows = new Map<string, OverviewPullRequest>();
        const open = [...(branch?.prs ?? []), ...Object.values(inbox?.sections ?? {}).flat()];
        for (const pr of open) {
          if (!pr || pr.state.toUpperCase() !== 'OPEN' || !pr.url) continue;
          rows.set(pr.url, {
            number: pr.number,
            title: pr.title,
            url: pr.url,
            checkState: pr.checkState ?? rows.get(pr.url)?.checkState,
          });
        }
        const available =
          branch?.ghReady || inbox?.status === 'ready' || inbox?.status === 'partial';
        setPrState({
          sessionId,
          workspaceRoot,
          status: available ? 'ready' : 'unavailable',
          rows: [...rows.values()],
        });
      } catch {
        if (!cancelled) {
          setPrState((current) => (current ? { ...current, status: 'unavailable' } : null));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isVisible, isWorkbenchVisible, sessionId, workspaceRoot]);

  useLayoutEffect(() => {
    onDockedChange?.(isDockedOpen);
    return () => {
      if (isDockedOpen) onDockedChange?.(false);
    };
  }, [isDockedOpen, onDockedChange]);

  useEffect(() => {
    setMenuOpen(false);
  }, [sessionId, isVisible]);

  useEffect(() => {
    if (!menuOpen) return;
    const dismissOutside = (event: Event) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('mousedown', dismissOutside);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('mousedown', dismissOutside);
    };
  }, [menuOpen]);

  const zh = language === 'zh';
  const label = zh ? '概览' : 'Overview';
  const newestArtifact = Math.max(0, ...artifacts.map((artifact) => artifact.updatedAt));
  const hasActivity =
    !isVisible && (running.length > 0 || newestArtifact > (seenArtifacts[sessionId] ?? 0));

  const markSeen = () => {
    if (!sessionId) return;
    setSeenArtifacts((seen) => ({ ...seen, [sessionId]: newestArtifact }));
  };

  const close = () => {
    markSeen();
    setMenuOpen(false);
    setPopoverSessionId(null);
    if (effectiveCanDock && sessionId) {
      setDockedOverrides((prev) => ({ ...prev, [sessionId]: 'closed' }));
    }
  };

  useEscapeDismissLayer({
    enabled: isWorkbenchVisible && menuOpen,
    priority: 10000,
    onDismiss: () => {
      setMenuOpen(false);
      menuRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
    },
  });
  useEscapeDismissLayer({
    enabled: isWorkbenchVisible && isDockedOpen,
    priority: 40,
    onDismiss: close,
  });

  const open = () => {
    markSeen();
    if (!sessionId) return;
    if (effectiveCanDock) {
      setDockedOverrides((prev) => ({ ...prev, [sessionId]: 'open' }));
    } else {
      setPopoverSessionId(sessionId);
    }
  };

  const select = (action: () => void) => {
    markSeen();
    setMenuOpen(false);
    setPopoverSessionId(null);
    action();
  };

  const toggleAutoDock = () => {
    setAutoDockEnabled((prev) => {
      const next = !prev;
      writeAutoDockPreference(next);
      return next;
    });
    setMenuOpen(false);
  };

  const sessionSectionState = sectionOverrides[sessionId] ?? {};
  const isSubagentsExpanded = sessionSectionState.subagents ?? hasActiveSubagent;
  const isProcessesExpanded = sessionSectionState.processes ?? running.length > 0;
  const isArtifactsExpanded = sessionSectionState.artifacts ?? true;
  const isPullRequestsExpanded = sessionSectionState.pullRequests ?? true;
  const pullRequests =
    prState?.sessionId === sessionId && prState.workspaceRoot === workspaceRoot ? prState : null;

  const toggleSection = (
    key: 'subagents' | 'processes' | 'artifacts' | 'pullRequests',
    current: boolean
  ) => {
    setSectionOverrides((prev) => ({
      ...prev,
      [sessionId]: { ...prev[sessionId], [key]: !current },
    }));
  };

  const artifactsExpandedAll = Boolean(showAllArtifacts[sessionId]);
  const visibleArtifacts = artifactsExpandedAll
    ? artifacts
    : artifacts.slice(0, INITIAL_ARTIFACT_LIMIT);
  const hiddenArtifactCount = Math.max(0, artifacts.length - visibleArtifacts.length);

  const tools = [
    {
      kind: 'files' as const,
      label: zh ? '文件' : 'Files',
      Icon: Files,
      badge: undefined,
      pulse: false,
    },
    {
      kind: 'changes' as const,
      label: zh ? '变更' : 'Changes',
      Icon: GitCompare,
      badge: changedFileCount > 0 ? String(changedFileCount) : undefined,
      pulse: false,
    },
    {
      kind: 'terminal' as const,
      label: zh ? '终端' : 'Terminal',
      Icon: Terminal,
      badge: undefined,
      pulse: running.length > 0,
    },
    {
      kind: 'browser' as const,
      label: zh ? '浏览器' : 'Browser',
      Icon: Globe,
      badge: browserTabCount > 0 ? String(browserTabCount) : undefined,
      pulse: false,
    },
  ];

  if (!sessionId) return null;

  const cardBody = (
    <div
      id={popoverId}
      role="dialog"
      aria-label={label}
      data-session-overview-surface={isDockedOpen ? 'docked' : 'popover'}
      className="max-h-[calc(100vh-140px)] overflow-y-auto py-1"
    >
      <div className="px-2 py-1.5">
        <div className="relative mb-1 flex items-center justify-between px-2">
          <h2 className="text-[11px] font-medium text-text-300">{label}</h2>
          <div ref={menuRef}>
            <button
              type="button"
              aria-label={zh ? '概览选项' : 'Overview options'}
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((openMenu) => !openMenu)}
              className="flex h-7 w-7 items-center justify-center rounded text-text-400 transition-colors hover:bg-control-hover hover:text-text-100"
            >
              <MoreVertical size={12} aria-hidden="true" />
            </button>
            {menuOpen ? (
              <div
                role="menu"
                className="absolute right-1 top-6 z-20 w-44 rounded-lg border border-border-subtle bg-elevated p-1 shadow-md"
              >
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={autoDockEnabled}
                  onClick={toggleAutoDock}
                  className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] text-text-200 transition-colors hover:bg-control-hover"
                >
                  <span className="truncate">
                    {zh ? '有活动时自动显示' : 'Auto-show when active'}
                  </span>
                  {autoDockEnabled ? (
                    <Check size={12} className="shrink-0 text-accent" aria-hidden="true" />
                  ) : null}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={close}
                  className="flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-[13px] text-text-300 transition-colors hover:bg-control-hover hover:text-text-100"
                >
                  {zh ? '收起概览' : 'Hide overview'}
                </button>
              </div>
            ) : null}
          </div>
        </div>
        <div className="flex flex-col gap-0.5">
          {tools.map(({ kind, label: toolLabel, Icon, badge, pulse }) => (
            <button
              key={kind}
              type="button"
              className={itemClass}
              onClick={() => select(() => onOpenTool(kind))}
            >
              <Icon size={14} className="shrink-0 text-text-400" aria-hidden="true" />
              <span className="truncate">{toolLabel}</span>
              {pulse ? (
                <span
                  aria-hidden="true"
                  className="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-success"
                />
              ) : badge ? (
                <span className="ml-auto rounded bg-control px-1.5 py-0.5 text-[10px] tabular-nums text-text-300">
                  {badge}
                </span>
              ) : null}
            </button>
          ))}
          {onOpenPlugins ? (
            <button
              type="button"
              className={itemClass}
              onClick={() => {
                close();
                onOpenPlugins();
              }}
            >
              <Puzzle size={14} className="shrink-0 text-text-400" aria-hidden="true" />
              <span className="truncate">{zh ? '扩展' : 'Plugins'}</span>
              <ChevronRight
                size={13}
                className="ml-auto shrink-0 text-text-400"
                aria-hidden="true"
              />
            </button>
          ) : null}
        </div>
      </div>

      {subagents.length > 0 ? (
        <section className={sectionClass}>
          <h2>
            <button
              type="button"
              className={sectionToggleClass}
              aria-expanded={isSubagentsExpanded}
              onClick={() => toggleSection('subagents', isSubagentsExpanded)}
            >
              <span className="flex items-center gap-1.5">
                {zh ? '子智能体' : 'Subagents'}{' '}
                <span className="rounded bg-control px-1 tabular-nums">{subagents.length}</span>
              </span>
              {hasActiveSubagent ? (
                <span
                  aria-hidden="true"
                  className="inline-flex h-2 w-2 items-center justify-center"
                  style={{
                    animation: 'ncc-dot-wave-2x2 0.6s ease-in-out infinite',
                  }}
                >
                  <span className="inline-block h-1 w-1 rounded-full bg-success" />
                </span>
              ) : null}
              <span
                className="ml-auto text-text-400 opacity-60 transition-opacity group-hover:opacity-100"
                aria-hidden="true"
              >
                {isSubagentsExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              </span>
            </button>
          </h2>
          {isSubagentsExpanded
            ? subagents.map((agent) => {
                const statusText = formatSubagentStatus(agent.status, zh);
                return (
                  <div key={agent.id} className="flex items-center gap-1">
                    <button
                      type="button"
                      className={itemClass}
                      onClick={() => select(() => onOpenSubagent(agent.id))}
                    >
                      <Bot size={14} className="shrink-0 text-text-400" aria-hidden="true" />
                      <span className="truncate">{formatSubagentLabel(agent, zh)}</span>
                      {isSubagentActive(agent.status) ? (
                        <span
                          aria-hidden="true"
                          className="ml-auto inline-flex h-2 w-2 items-center justify-center"
                          style={{
                            animation: 'ncc-dot-wave-2x2 0.6s ease-in-out infinite',
                          }}
                        >
                          <span className="inline-block h-1 w-1 rounded-full bg-success" />
                        </span>
                      ) : statusText ? (
                        <span className="ml-auto shrink-0 text-[10px] text-text-300">
                          {statusText}
                        </span>
                      ) : null}
                    </button>
                    {onContinueSubagent && !isSubagentActive(agent.status) && (
                      <button
                        type="button"
                        className="shrink-0 rounded-md px-2 py-1 text-xs text-text-200 hover:bg-control-hover focus-visible:ring-1 focus-visible:ring-accent"
                        onClick={() => select(() => onContinueSubagent(agent.id))}
                      >
                        {zh ? '续办' : 'Continue'}
                      </button>
                    )}
                  </div>
                );
              })
            : null}
        </section>
      ) : null}

      {processes.length > 0 ? (
        <section className={sectionClass}>
          <h2>
            <button
              type="button"
              className={sectionToggleClass}
              aria-expanded={isProcessesExpanded}
              onClick={() => toggleSection('processes', isProcessesExpanded)}
            >
              <span className="flex items-center gap-1.5">
                {zh ? '后台任务' : 'Background tasks'}{' '}
                <span className="rounded bg-control px-1 tabular-nums">{processes.length}</span>
              </span>
              {running.length > 0 ? (
                <span
                  aria-hidden="true"
                  className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-success"
                />
              ) : null}
              <span
                className="ml-auto text-text-400 opacity-60 transition-opacity group-hover:opacity-100"
                aria-hidden="true"
              >
                {isProcessesExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              </span>
            </button>
          </h2>
          {isProcessesExpanded ? (
            <>
              {sortedProcesses.map((process) => (
                <button
                  key={process.id}
                  type="button"
                  className={itemClass}
                  onClick={() => select(() => onOpenProcess(process.id))}
                >
                  <span
                    aria-hidden="true"
                    className="inline-flex h-3.5 w-3.5 items-center justify-center text-[11px] font-semibold leading-none text-text-200"
                    style={{
                      animation:
                        process.status === 'running'
                          ? 'ncc-cursor-blink 1s step-start infinite'
                          : undefined,
                    }}
                  >
                    &gt;_
                  </span>
                  <span className="truncate text-text-200">{process.name}</span>
                </button>
              ))}
              <button
                type="button"
                className={`${itemClass} text-text-400 hover:text-text-100`}
                onClick={() => select(() => onOpenTool('terminal'))}
              >
                {zh ? '查看全部' : 'See all'}
              </button>
            </>
          ) : null}
        </section>
      ) : null}

      {pullRequests ? (
        <section className={sectionClass}>
          <h2>
            <button
              type="button"
              className={sectionToggleClass}
              aria-expanded={isPullRequestsExpanded}
              onClick={() => toggleSection('pullRequests', isPullRequestsExpanded)}
            >
              {zh ? '拉取请求' : 'Pull Requests'}
              <span className="ml-auto opacity-60" aria-hidden="true">
                {isPullRequestsExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              </span>
            </button>
          </h2>
          {isPullRequestsExpanded &&
            pullRequests.rows.map((pr) => {
              const check = {
                success: {
                  Icon: CircleCheck,
                  style: 'text-success',
                  label: zh ? '检查通过' : 'Checks passed',
                },
                failure: {
                  Icon: CircleX,
                  style: 'text-danger',
                  label: zh ? '检查失败' : 'Checks failed',
                },
                pending: {
                  Icon: Clock,
                  style: 'text-warning',
                  label: zh ? '正在检查' : 'Checks pending',
                },
                unknown: {
                  Icon: CircleHelp,
                  style: 'text-text-400',
                  label: zh ? '无检查状态' : 'No check status',
                },
              }[pr.checkState ?? 'unknown'];
              return (
                <button
                  key={pr.url}
                  type="button"
                  title={pr.title}
                  aria-label={`#${pr.number} ${pr.title} · ${check.label}`}
                  className={itemClass}
                  onClick={() => select(() => void window.electronAPI?.openExternalUrl?.(pr.url))}
                >
                  <GitPullRequest size={14} className="shrink-0 text-text-400" aria-hidden="true" />
                  <span className="shrink-0 tabular-nums text-text-400">#{pr.number}</span>
                  <span className="min-w-0 flex-1 truncate">{pr.title}</span>
                  <check.Icon size={14} aria-hidden="true" className={`shrink-0 ${check.style}`} />
                </button>
              );
            })}
          {isPullRequestsExpanded && pullRequests.rows.length === 0 ? (
            <p role="status" className="px-2.5 py-1 text-xs text-text-300">
              {pullRequests.status === 'loading'
                ? zh
                  ? '正在加载拉取请求…'
                  : 'Loading pull requests…'
                : pullRequests.status === 'unavailable'
                  ? zh
                    ? '无法获取拉取请求'
                    : 'Pull requests unavailable'
                  : zh
                    ? '没有待处理的拉取请求'
                    : 'No open pull requests'}
            </p>
          ) : null}
        </section>
      ) : null}

      {artifacts.length > 0 ? (
        <section className={sectionClass}>
          <h2>
            <button
              type="button"
              className={sectionToggleClass}
              aria-expanded={isArtifactsExpanded}
              onClick={() => toggleSection('artifacts', isArtifactsExpanded)}
            >
              <span className="flex items-center gap-1.5">
                {zh ? '产物' : 'Artifacts'}{' '}
                <span className="rounded bg-control px-1 tabular-nums">{artifacts.length}</span>
              </span>
              <span
                className="ml-auto text-text-400 opacity-60 transition-opacity group-hover:opacity-100"
                aria-hidden="true"
              >
                {isArtifactsExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              </span>
            </button>
          </h2>
          {isArtifactsExpanded ? (
            <>
              {visibleArtifacts.map((artifact) => (
                <button
                  key={artifact.id}
                  type="button"
                  className={itemClass}
                  onClick={() => select(() => onOpenArtifact(artifact))}
                >
                  <File size={14} className="shrink-0 text-text-400" aria-hidden="true" />
                  <span className="truncate">{artifact.title}</span>
                </button>
              ))}
              {artifacts.length > INITIAL_ARTIFACT_LIMIT ? (
                <button
                  type="button"
                  className={`${itemClass} text-text-400`}
                  onClick={() =>
                    setShowAllArtifacts((prev) => ({ ...prev, [sessionId]: !artifactsExpandedAll }))
                  }
                >
                  {artifactsExpandedAll
                    ? zh
                      ? '收起'
                      : 'Show less'
                    : zh
                      ? `展开其余 ${hiddenArtifactCount} 项`
                      : `Show ${hiddenArtifactCount} more`}
                </button>
              ) : null}
            </>
          ) : null}
        </section>
      ) : null}
      {subagents.length === 0 &&
      processes.length === 0 &&
      artifacts.length === 0 &&
      !pullRequests ? (
        <p className="border-t border-border-subtle px-4 py-4 text-xs leading-relaxed text-text-400">
          {zh
            ? '此会话的任务和产物会显示在这里。'
            : 'Tasks and artifacts for this session will appear here.'}
        </p>
      ) : null}
    </div>
  );

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        aria-label={label}
        title={isVisible ? undefined : label}
        aria-haspopup="dialog"
        aria-expanded={isVisible}
        aria-controls={isVisible ? popoverId : undefined}
        data-session-overview-trigger
        onClick={() => {
          if (isVisible) close();
          else open();
        }}
        className={`no-drag relative flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] transition-colors ${
          isVisible
            ? 'bg-control-active/70 text-text-200'
            : 'text-text-400 hover:bg-control-hover hover:text-text-100 active:bg-control-active/70'
        }`}
      >
        <LayoutGrid size={16} aria-hidden="true" />
        {hasActivity ? (
          <span
            data-testid="overview-activity-dot"
            aria-hidden="true"
            className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-accent"
          />
        ) : null}
      </button>
      {isDockedOpen
        ? createPortal(
            <aside
              data-session-overview-docked="true"
              style={isWorkbenchVisible ? undefined : { display: 'none' }}
              aria-hidden={!isWorkbenchVisible}
              inert={!isWorkbenchVisible}
              className="fixed right-4 top-[60px] z-30 w-[300px] max-w-[calc(100vw-32px)] overflow-hidden rounded-xl border border-border-subtle bg-elevated shadow-docked"
            >
              {cardBody}
            </aside>,
            document.body
          )
        : null}
      <Popover
        isOpen={isWorkbenchVisible && isPopoverOpen}
        anchorRef={anchorRef}
        onClose={close}
        align="left"
        viewportBoundary="window"
        showCloseButton={false}
        modal={false}
        className="w-[300px] max-w-[calc(100vw-16px)] overflow-hidden"
      >
        {cardBody}
      </Popover>
    </>
  );
}
