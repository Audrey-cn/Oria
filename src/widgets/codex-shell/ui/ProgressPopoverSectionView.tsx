import { useState, type CSSProperties, type ReactNode } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  Clock,
  FileText,
  Gauge,
  Globe2,
  ListTree,
  Loader2,
  Monitor,
  Plus,
  Search,
  Terminal,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import type { AppSettings } from '../../../types';
import type { RunContextItem } from '../../../entities/run';
import { displayText } from '../../../shared/utils';
import { CodexSessionIcon } from '@/shared/ui/CodexSessionIcon';
import {
  progressPopoverCopy,
  ARTIFACT_CREATE_KINDS,
  type ArtifactCreateKind,
  type ProgressPopoverActivityAction,
  type ProgressPopoverRow,
  type ProgressPopoverSection,
} from './ProgressSteps';
import type { ProgressSubagentSummary } from '../model/summary-panel-state';
import {
  SummaryPanelItem,
  SummaryPanelItemLabel,
  SummaryPanelItemLeading,
  SummaryPanelItemMeta,
  SummaryPanelItemTrigger,
  SummaryPanelSection,
} from './SummaryPanelPrimitives';

interface ProgressPopoverSectionViewProps {
  actionLabelFor: (action: ProgressPopoverActivityAction) => string;
  handlerForAction: (row: ProgressPopoverRow) => (() => void) | undefined;
  language: AppSettings['language'];
  section: ProgressPopoverSection;
  showDivider: boolean;
  collapsible: boolean;
  isOpen: boolean;
  onToggle: () => void;
  cancellingTaskId?: string;
  onCancelSubagent?: (taskId: string) => void;
  onSelectSubagent?: (taskId: string, rowId?: string) => void;
  onOpenContextItem?: (item: RunContextItem) => void;
  onActivateBrowserTab?: (tabId: string) => void;
  onOpenSideChat?: (tabId: string) => void;
  onOpenAutomation?: (automationId: string) => void;
  onViewAllSources?: () => void;
  onAddSources?: () => void;
  onCreateArtifact?: (kind: ArtifactCreateKind) => void;
  createArtifactDisabled?: boolean;
}

export function ProgressPopoverSectionView({
  actionLabelFor,
  handlerForAction,
  language,
  section,
  showDivider: _showDivider,
  collapsible,
  isOpen,
  onToggle,
  cancellingTaskId,
  onCancelSubagent,
  onSelectSubagent,
  onOpenContextItem,
  onActivateBrowserTab,
  onOpenSideChat,
  onOpenAutomation,
  onViewAllSources,
  onAddSources,
  onCreateArtifact,
  createArtifactDisabled = false,
}: ProgressPopoverSectionViewProps) {
  const [showAllRows, setShowAllRows] = useState(false);
  const copy = progressPopoverCopy[language === 'zh' ? 'zh' : 'en'];
  const showMore = copy.showMore as (count: number) => string;
  const displayedRows = showAllRows
    ? [...section.rows, ...(section.hiddenRows ?? [])]
    : section.rows;
  const totalCount = section.rows.length + (section.hiddenCount ?? 0);
  const agentCounts = section.agentCounts ?? {
    working: section.rows.filter((row) => row.tone === 'running' || row.tone === 'waiting').length,
    done: section.rows.filter((row) => row.tone === 'complete').length,
    failed: section.rows.filter((row) => row.tone === 'error').length,
    stopped: section.rows.filter((row) => row.tone === 'muted').length,
  };

  return (
    <SummaryPanelSection>
      {collapsible ? (
        <div className="flex h-7 min-h-7 w-full items-center gap-1.5 pb-0.5 pe-2.5 text-base text-text-500">
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={isOpen}
            data-status-inspector-action="section-toggle"
            data-status-inspector-section-toggle={section.id}
            className="group flex min-w-0 flex-1 items-center gap-1.5 rounded-xl text-left transition-colors hover:text-text-200 focus-visible:outline-2 focus-visible:outline-offset-1"
          >
            <ChevronRight
              size={12}
              className={`text-text-500 transition-transform ${isOpen ? 'rotate-90' : ''}`}
            />
            <span className="min-w-0 flex-1 truncate">{section.title}</span>
            {section.id === 'agents' ? (
              <span className="flex items-center gap-1.5">
                <span aria-hidden="true" className="flex -space-x-1">
                  {section.rows.slice(0, 4).map((row) => (
                    <span
                      key={row.id}
                      className="flex h-5 w-5 items-center justify-center rounded-full border border-surface bg-control text-[11px] font-semibold text-text-100"
                      style={row.avatarSeed ? avatarStyle(row.avatarSeed) : undefined}
                    >
                      {avatarInitial(row.title)}
                    </span>
                  ))}
                </span>
                <span className="whitespace-nowrap text-[11px] font-normal text-text-500">
                  {(
                    copy.agentCounts as (
                      working: number,
                      done: number,
                      failed: number,
                      stopped: number
                    ) => string
                  )(agentCounts.working, agentCounts.done, agentCounts.failed, agentCounts.stopped)}
                </span>
              </span>
            ) : (
              <span className="rounded-full border border-border-subtle bg-control px-1.5 text-[11px] leading-4 text-text-500">
                {section.summary ?? totalCount}
              </span>
            )}
          </button>
          {section.createArtifactMenu && onCreateArtifact ? (
            <ArtifactCreateMenu
              language={language}
              disabled={createArtifactDisabled}
              onCreateArtifact={onCreateArtifact}
            />
          ) : null}
        </div>
      ) : section.id === 'context' ? (
        <div className="flex h-7 min-h-7 items-center gap-1.5 pb-0.5 pe-2.5 text-base text-text-500">
          <span className="min-w-0 flex-1 truncate">{section.title}</span>
          {onAddSources ? (
            <button
              type="button"
              onClick={onAddSources}
              aria-label={language === 'zh' ? '添加来源' : 'Add sources'}
              title={language === 'zh' ? '添加来源' : 'Add sources'}
              data-status-inspector-action="add-sources"
              className="flex size-7 items-center justify-center rounded-md text-text-400 hover:bg-control-hover hover:text-text-100"
            >
              <Plus size={16} />
            </button>
          ) : null}
        </div>
      ) : (
        <div className="flex h-7 min-h-7 items-center gap-1.5 pb-0.5 pe-2.5 text-base text-text-500">
          <span className="min-w-0 flex-1 truncate">{section.title}</span>
          <span className="rounded-full border border-border-subtle bg-control px-1.5 text-[11px] leading-4 text-text-500">
            {section.summary ?? totalCount}
          </span>
        </div>
      )}
      {isOpen ? (
        <>
          <div role="list" className="space-y-0.5">
            {displayedRows.map((row) => {
              const handler =
                row.browserTabId && onActivateBrowserTab
                  ? () => onActivateBrowserTab(row.browserTabId as string)
                  : row.sideChatTabId && onOpenSideChat
                    ? () => onOpenSideChat(row.sideChatTabId as string)
                    : row.automationId && onOpenAutomation
                      ? () => onOpenAutomation(row.automationId as string)
                      : row.contextItem && onOpenContextItem
                        ? () => onOpenContextItem(row.contextItem as RunContextItem)
                        : row.subagentId && onSelectSubagent
                          ? () => onSelectSubagent(row.subagentId as string, row.id)
                          : handlerForAction(row);
              return (
                <ProgressPopoverRowView
                  key={row.id}
                  row={row}
                  actionLabel={row.action ? actionLabelFor(row.action) : undefined}
                  onActivate={handler}
                  interactionAction={
                    row.browserTabId && onActivateBrowserTab
                      ? 'browser-tab'
                      : row.sideChatTabId && onOpenSideChat
                        ? 'side-chat'
                        : row.automationId && onOpenAutomation
                          ? 'open-automation'
                          : row.contextItem && onOpenContextItem
                            ? 'open-context-item'
                            : row.subagentId && onSelectSubagent
                              ? 'open-subagent'
                              : row.action
                  }
                  cancelLabel={
                    row.cancelTaskId
                      ? (copy.stopAgent as (name: string) => string)(row.title)
                      : undefined
                  }
                  cancelling={row.cancelTaskId === cancellingTaskId}
                  onCancel={
                    row.cancelTaskId && onCancelSubagent
                      ? () => onCancelSubagent(row.cancelTaskId as string)
                      : undefined
                  }
                />
              );
            })}
          </div>
          {section.hiddenCount && section.hiddenCount > 0 ? (
            <button
              type="button"
              onClick={() => setShowAllRows((value) => !value)}
              aria-expanded={showAllRows}
              data-status-inspector-action={showAllRows ? 'show-less' : 'show-more'}
              className="mx-1 mt-0.5 rounded-md px-2 py-1 text-left text-xs leading-4 text-text-500 transition-colors hover:bg-control-hover/70 hover:text-text-200 focus-visible:outline-2 focus-visible:outline-offset-1"
            >
              {showAllRows ? copy.showLess : showMore(section.hiddenCount)}
            </button>
          ) : null}
          {section.id === 'context' && onViewAllSources ? (
            <button
              type="button"
              onClick={onViewAllSources}
              data-status-inspector-action="view-all-sources"
              className="group relative flex min-h-7 w-full items-center gap-1 rounded-sm py-1 text-left before:absolute before:inset-y-0 before:-inset-x-2 before:-z-10 before:rounded-sm before:content-[''] hover:before:bg-control-hover focus-visible:outline-2 focus-visible:outline-offset-[-2px]"
            >
              <span className="mr-2 flex h-[18px] w-[18px] shrink-0 items-center justify-center text-text-300">
                <ListTree size={16} />
              </span>
              <span className="min-w-0 flex-1 truncate text-base text-text-100">
                {language === 'zh' ? '查看全部' : 'View all'}
              </span>
            </button>
          ) : null}
        </>
      ) : null}
    </SummaryPanelSection>
  );
}

interface ProgressPopoverRowViewProps {
  actionLabel?: string;
  cancelLabel?: string;
  cancelling?: boolean;
  onCancel?: () => void;
  onActivate?: () => void;
  interactionAction?: string;
  row: ProgressPopoverRow;
}

function ProgressPopoverRowView({
  actionLabel,
  cancelLabel,
  cancelling = false,
  onCancel,
  onActivate,
  interactionAction,
  row,
}: ProgressPopoverRowViewProps) {
  const [detailOpen, setDetailOpen] = useState(false);
  const interactive = Boolean(onActivate || row.detail) && !row.disabled;
  const activate = () => {
    if (row.detail) setDetailOpen((open) => !open);
    onActivate?.();
  };
  const titleClass =
    row.tone === 'complete'
      ? 'block truncate text-text-400'
      : 'block truncate font-medium text-text-200';
  const rowContent = (
    <SummaryPanelItemLabel
      truncate={false}
      className={row.tone === 'complete' ? 'text-text-400' : 'text-text-200'}
    >
      <span className={titleClass}>{displayText(row.title)}</span>
      {row.subtitle ? (
        <span className="block truncate text-xs leading-4 text-text-500">
          {displayText(row.subtitle)}
        </span>
      ) : null}
      {detailOpen && row.detail ? (
        <span className="mt-1 block whitespace-pre-wrap break-words text-xs leading-4 text-text-400">
          {displayText(row.detail)}
        </span>
      ) : null}
    </SummaryPanelItemLabel>
  );

  return (
    <SummaryPanelItem
      role="listitem"
      data-status-inspector-row-id={row.id}
      className={`${
        interactive
          ? "before:absolute before:inset-y-0 before:-inset-x-2 before:-z-10 before:rounded-sm before:content-[''] hover:before:bg-control-hover"
          : ''
      } ${row.disabled ? 'cursor-default opacity-55' : ''}`}
    >
      {row.subagentId ? (
        <SummaryPanelItemLeading>
          <CodexSessionIcon seed={row.subagentId} className="pointer-events-none" aria-hidden />
        </SummaryPanelItemLeading>
      ) : row.avatarSeed ? (
        <SummaryPanelItemLeading className="rounded-full text-[10px] font-semibold text-text-100">
          <span
            aria-hidden="true"
            className="flex size-4 items-center justify-center rounded-full"
            style={avatarStyle(row.avatarSeed)}
          >
            {avatarInitial(row.title)}
          </span>
        </SummaryPanelItemLeading>
      ) : (
        <SummaryPanelItemLeading className={iconToneClass(row)}>
          {renderRowIcon(row)}
        </SummaryPanelItemLeading>
      )}
      {interactive ? (
        <SummaryPanelItemTrigger
          onClick={activate}
          aria-label={actionLabel ?? (row.detail ? row.title : undefined)}
          aria-expanded={row.detail ? detailOpen : undefined}
          data-status-inspector-action={interactionAction}
          data-status-inspector-focus-row={row.id}
        >
          {rowContent}
        </SummaryPanelItemTrigger>
      ) : (
        rowContent
      )}
      <SummaryPanelItemMeta className="gap-1 text-[11px]">
        {row.meta ? <span className="whitespace-nowrap">{row.meta}</span> : null}
        {onCancel ? (
          <button
            type="button"
            onClick={onCancel}
            disabled={cancelling}
            aria-label={cancelLabel}
            title={cancelLabel}
            data-status-inspector-action="cancel-subagent"
            className="flex h-6 w-6 items-center justify-center rounded-md text-text-500 opacity-0 transition group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-control-hover hover:text-text-200 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-1 disabled:opacity-50"
          >
            {cancelling ? <Loader2 size={12} className="animate-spin" /> : <X size={12} />}
          </button>
        ) : interactive ? (
          <ChevronRight
            size={12}
            className={`text-text-500 transition-transform ${detailOpen ? 'rotate-90' : ''}`}
          />
        ) : null}
      </SummaryPanelItemMeta>
    </SummaryPanelItem>
  );
}

export function ArtifactCreateMenu({
  language,
  disabled,
  onCreateArtifact,
}: {
  language: AppSettings['language'];
  disabled: boolean;
  onCreateArtifact: (kind: ArtifactCreateKind) => void;
}) {
  const [open, setOpen] = useState(false);
  const copy = progressPopoverCopy[language === 'zh' ? 'zh' : 'en'];
  return (
    <div data-artifact-create-menu className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={copy.artifacts.create}
        title={open ? undefined : copy.artifacts.create}
        disabled={disabled}
        data-status-inspector-action="artifact-create"
        className="flex size-7 items-center justify-center rounded-md text-text-400 hover:bg-control-hover hover:text-text-100 focus-visible:outline-2 focus-visible:outline-offset-1 disabled:opacity-50"
      >
        <Plus size={16} />
      </button>
      {open ? (
        <div
          role="menu"
          aria-label={copy.artifacts.create}
          className="absolute right-0 top-7 z-20 min-w-[140px] rounded-md border border-border-subtle bg-control py-1 text-base shadow-summary-panel"
        >
          {ARTIFACT_CREATE_KINDS.map((kind) => (
            <button
              key={kind}
              type="button"
              role="menuitem"
              disabled={disabled}
              onClick={() => {
                setOpen(false);
                onCreateArtifact(kind);
              }}
              data-status-inspector-action={`artifact-create-${kind}`}
              className="flex w-full items-center px-2.5 py-1 text-left text-text-200 transition-colors hover:bg-control-hover hover:text-text-100 focus-visible:outline-2 focus-visible:outline-offset-[-2px] disabled:opacity-50"
            >
              {copy.artifacts[kind]}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function SubagentDetailView({
  language,
  agent,
  cancelling = false,
  onBack,
  onCancel,
  backLabel,
}: {
  language: AppSettings['language'];
  agent: ProgressSubagentSummary;
  cancelling?: boolean;
  onBack: () => void;
  onCancel?: () => void;
  backLabel?: string;
}) {
  const isZh = language === 'zh';
  const copy = progressPopoverCopy[isZh ? 'zh' : 'en'];
  const active = agent.status === 'pending' || agent.status === 'running';
  const statusLabel = copy.agentStatus[agent.status];
  const duration = formatSubagentDuration(agent.startedAt, agent.completedAt, isZh);
  const resultTitle = agent.error ? (isZh ? '错误' : 'Error') : isZh ? '结果' : 'Result';
  const result = agent.error || agent.result || (isZh ? '暂时还没有输出。' : 'No output yet.');
  const backAriaLabel = backLabel ?? (isZh ? '返回摘要' : 'Back to summary');

  return (
    <section data-subagent-detail className="min-h-full text-[13px] leading-5 text-text-300">
      <header className="flex min-h-12 items-center gap-2 border-b border-border-subtle px-2 py-2">
        <button
          type="button"
          onClick={onBack}
          aria-label={backAriaLabel}
          title={backAriaLabel}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-text-500 transition-colors hover:bg-control-hover hover:text-text-100 focus-visible:outline-2 focus-visible:outline-offset-1"
        >
          <ChevronLeft size={14} />
        </button>
        <span
          aria-hidden="true"
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-accent-fg shadow-sm ring-1 ring-border-subtle"
          style={avatarStyle(agent.id)}
        >
          {avatarInitial(agent.displayName)}
        </span>
        <span className="min-w-0 flex-1 truncate font-medium text-text-100">
          {displayText(agent.displayName)}
        </span>
        <span className="shrink-0 text-[11px] text-text-500">{statusLabel}</span>
      </header>

      <div className="space-y-4 px-2 py-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-500">
          <span>
            {agent.role === 'reviewer'
              ? isZh
                ? '审阅代理'
                : 'Reviewer'
              : isZh
                ? '工作代理'
                : 'Worker'}
          </span>
          {duration ? <span>{duration}</span> : null}
        </div>

        {agent.objective ? (
          <section>
            <h3 className="mb-1 text-xs font-medium text-text-500">{isZh ? '任务' : 'Task'}</h3>
            <p className="whitespace-pre-wrap break-words text-text-300">
              {displayText(agent.objective)}
            </p>
          </section>
        ) : null}

        {agent.toolCalls?.length ? (
          <section data-subagent-tool-calls>
            <h3 className="mb-1 text-xs font-medium text-text-500">
              {isZh ? '工具调用' : 'Tool calls'}
            </h3>
            <ol className="space-y-2">
              {agent.toolCalls.map((tool, index) => (
                <li
                  key={`${index}:${tool.name}`}
                  className="rounded-md border border-border-subtle bg-control px-2 py-1.5"
                >
                  <span className="font-mono text-xs text-text-200">{displayText(tool.name)}</span>
                  {tool.preview ? (
                    <pre className="mt-1 whitespace-pre-wrap break-words text-xs text-text-400">
                      {displayText(tool.preview)}
                    </pre>
                  ) : null}
                </li>
              ))}
            </ol>
          </section>
        ) : null}

        <section>
          <h3
            className={`mb-1 text-xs font-medium ${agent.error ? 'text-danger' : 'text-text-500'}`}
          >
            {resultTitle}
          </h3>
          <p className="whitespace-pre-wrap break-words text-text-300">{displayText(result)}</p>
        </section>

        {active && onCancel ? (
          <button
            type="button"
            onClick={onCancel}
            disabled={cancelling}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border-subtle bg-control px-2.5 text-xs font-medium text-text-300 transition-colors hover:bg-control-hover hover:text-text-100 focus-visible:outline-2 focus-visible:outline-offset-1 disabled:opacity-50"
          >
            {cancelling ? <Loader2 size={12} className="animate-spin" /> : <X size={12} />}
            {(copy.stopAgent as (name: string) => string)(agent.displayName)}
          </button>
        ) : null}
      </div>
    </section>
  );
}

export function formatSubagentDuration(
  startedAt: string | undefined,
  completedAt: string | undefined,
  isZh: boolean
): string | undefined {
  if (!startedAt) return undefined;
  const start = Date.parse(startedAt);
  const end = completedAt ? Date.parse(completedAt) : Date.now();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return undefined;
  const seconds = Math.max(1, Math.round((end - start) / 1000));
  if (seconds < 60) return isZh ? `${seconds} 秒` : `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return isZh ? `${minutes} 分 ${rest} 秒` : `${minutes}m ${rest}s`;
}

const AVATAR_COLORS = [
  'var(--oria-accent-teal)',
  'var(--oria-accent-teal-soft)',
  'var(--oria-accent-cyan)',
  'var(--oria-accent-emerald)',
] as const;

export function avatarStyle(seed: string): CSSProperties {
  let hash = 0;
  for (const character of seed) hash = (hash * 31 + character.charCodeAt(0)) | 0;
  return { backgroundColor: AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length] };
}

export function avatarInitial(title: string): string {
  return Array.from(title.trim())[0]?.toUpperCase() ?? '·';
}

function iconToneClass(row: ProgressPopoverRow) {
  if (row.tone === 'running') return 'text-text-400';
  if (row.tone === 'waiting') return 'text-text-400';
  if (row.tone === 'error') return 'text-danger';
  return 'text-text-500';
}

// Codex 摘要弹窗图标档位 = icon-2xs（14px）：后台代理弹窗非代理行 `icon-2xs shrink-0 text-text-tertiary/70` ×2、
// 弹窗图标槽 `[&>svg]:icon-2xs`、折叠 chevron `icon-2xs`（B5 差表 5-2）。
function renderRowIcon(row: ProgressPopoverRow): ReactNode {
  if (row.icon === 'attention') return <AlertCircle size={14} />;
  if (row.icon === 'browser') return <Globe2 size={14} />;
  if (row.icon === 'check') return <CheckCircle2 size={14} />;
  if (row.icon === 'clock') return <Clock size={14} />;
  if (row.icon === 'context') return <ListTree size={14} />;
  if (row.icon === 'file') return <FileText size={14} />;
  if (row.icon === 'agents') return <Users size={14} />;
  if (row.icon === 'usage') return <Gauge size={14} />;
  if (row.icon === 'inspect') return <Search size={14} />;
  if (row.icon === 'pending') return <Circle size={14} />;
  if (row.icon === 'running') return <Loader2 size={14} className="animate-spin" />;
  if (row.icon === 'terminal') return <Terminal size={14} />;
  if (row.icon === 'tool') return <Wrench size={14} />;
  return row.action === 'preview' ? <Monitor size={14} /> : <Circle size={14} />;
}
