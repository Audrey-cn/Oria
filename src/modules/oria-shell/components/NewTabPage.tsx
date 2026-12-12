import {
  AlertCircle,
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  Eye,
  FileCode2,
  Files,
  FileText,
  Folder,
  GitBranch,
  GitPullRequest,
  Globe,
  Image,
  ListChecks,
  Loader2,
  MessageCircleQuestion,
  MoreVertical,
  Puzzle,
  Search,
  Server,
  Terminal,
  TerminalSquare,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';

export type OriaCoreSidePanelAddKind =
  'files' | 'preview' | 'changes' | 'terminal' | 'browser' | 'side-chat' | 'plan' | 'ssh';

export interface OriaCoreSidePanelAddItem {
  kind: OriaCoreSidePanelAddKind;
  title: string;
  icon: LucideIcon;
  shortcut?: string;
}

export const sidePanelAddCopy = {
  zh: {
    changes: '变更',
    terminal: '终端',
    preview: '预览',
    browser: '浏览器',
    files: '文件',
    sideChat: '侧边聊天',
    plan: '计划',
    ssh: 'SSH 远程',
  },
  en: {
    changes: 'Changes',
    terminal: 'Terminal',
    preview: 'Preview',
    browser: 'Browser',
    files: 'Files',
    sideChat: 'Side chat',
    plan: 'Plan',
    ssh: 'SSH Remote',
  },
} as const;

/** First-class Workbench actions, shared by the add menu and home page.
 * Existing legacy tabs remain renderable without taking space in this launcher. */
export function sidePanelAddItems(language: 'zh' | 'en'): OriaCoreSidePanelAddItem[] {
  const copy = sidePanelAddCopy[language];
  return [
    { kind: 'files', title: copy.files, icon: Folder, shortcut: '⌘P' },
    { kind: 'changes', title: copy.changes, icon: ListChecks, shortcut: '⌃⇧G' },
    { kind: 'terminal', title: copy.terminal, icon: TerminalSquare, shortcut: '⌃`' },
    { kind: 'browser', title: copy.browser, icon: Globe, shortcut: '⌘T' },
    { kind: 'preview', title: copy.preview, icon: Eye },
    { kind: 'plan', title: copy.plan, icon: ClipboardList },
    { kind: 'ssh', title: copy.ssh, icon: Server },
  ];
}

/** The home page mirrors Antigravity's clean 5-action vertical list (+ Plugins). */
export function newTabLauncherItems(language: 'zh' | 'en'): OriaCoreSidePanelAddItem[] {
  const zh = language === 'zh';
  const items = sidePanelAddItems(language);
  const labels = {
    changes: zh ? '变更审查' : 'Review',
    files: zh ? '打开文件' : 'Open File',
  };
  const first = (['changes', 'files', 'terminal', 'browser'] as const).map((kind) => {
    const item = items.find((entry) => entry.kind === kind)!;
    return { ...item, title: kind === 'changes' || kind === 'files' ? labels[kind] : item.title };
  });
  return [
    ...first,
    {
      kind: 'side-chat',
      title: zh ? '侧边提问' : 'Side Question',
      icon: MessageCircleQuestion,
      shortcut: '⌥⌘S',
    },
  ];
}

export const sidePanelNewTabCopy = {
  zh: {
    suggestedHeading: '推荐',
    empty: '此聊天没有可用标签页',
    suggestions: '建议',
    detectedUrl: '检测到网址',
    terminalLive: '终端运行中',
    terminalCount: '个会话',
    changedFiles: '文件变更',
    activeTerminal: '终端会话',
    openSuggestion: '打开',
    typeWebsite: '网站',
    typeDocument: '文档',
    typeImage: '图像',
    typePresentation: '演示文稿',
    typeFile: '文件',
    typeChanges: '变更',
    typeTerminal: '终端',
  },
  en: {
    suggestedHeading: 'Suggested',
    empty: 'No tabs are available for this chat',
    suggestions: 'Suggested',
    detectedUrl: 'Detected URL',
    terminalLive: 'Terminal running',
    terminalCount: 'sessions',
    changedFiles: 'File changes',
    activeTerminal: 'Terminal session',
    openSuggestion: 'Open',
    typeWebsite: 'Website',
    typeDocument: 'Document',
    typeImage: 'Image',
    typePresentation: 'Presentation',
    typeFile: 'File',
    typeChanges: 'Changes',
    typeTerminal: 'Terminal',
  },
} as const;

/** Legacy WorkspaceHome cue kind（file/url/preview/artifact/terminal/changes/text）。 */
export type OriaCoreNewTabSuggestKind =
  | 'changes'
  | 'terminal'
  | 'url'
  | 'preview'
  | 'artifact'
  | 'file'
  | 'document'
  | 'image'
  | 'presentation'
  | 'text';

/** 空态建议项（Legacy WorkspaceHomeCue / WorkspaceSignal 的 Hermes 投影）。 */
export interface OriaCoreNewTabSuggestion {
  id: string;
  title: string;
  description?: string;
  url?: string;
  cueKind?: OriaCoreNewTabSuggestKind;
  artifactKind?: 'code' | 'html' | 'svg';
  tone?: 'success' | 'muted';
  source?: string;
}

/** zh/en 任一语言的空态文案对象（含补强文案）。 */
export type OriaCoreNewTabCopy = (typeof sidePanelNewTabCopy)[keyof typeof sidePanelNewTabCopy];

/** Legacy WorkspaceLauncherTile 的 badge/status（变更数、终端 session 数、Running）。 */
export interface OriaCoreNewTabLauncherMeta {
  /** 瓦片右上角徽标（如变更数 / 终端 session 数）。 */
  badge?: string;
  /** 瓦片底部运行态（如「终端运行中」）。 */
  status?: { label: string; tone?: 'success' | 'muted'; value?: string };
}

type LinkedStatus = 'running' | 'completed' | 'failed';

export interface NewTabArtifact {
  id: string;
  title: string;
  subtitle?: string;
  kind?: string;
}

export interface NewTabPullRequest {
  number: number;
  title: string;
  state?: string;
  mergeable?: string | null;
  url?: string;
}

export interface NewTabSubagent {
  id: string;
  title: string;
  status: LinkedStatus;
}

export interface NewTabSideQuestion {
  id: string;
  title: string;
}

export interface NewTabBackgroundTask {
  id: string;
  title: string;
  status: LinkedStatus;
  kind?: 'terminal' | 'process';
}

export interface NewTabPageProps {
  language: 'zh' | 'en';
  items: readonly OriaCoreSidePanelAddItem[];
  suggested: readonly OriaCoreNewTabSuggestion[];
  emptyMessage: string;
  onSelect(item: OriaCoreSidePanelAddItem): void;
  onOpenSuggested(id: string): void;
  /** Internal browser navigation for URL-based suggestions. When provided and the
   *  suggestion has a url, clicks route here instead of onOpenSuggested. */
  onNavigateUrl?(url: string): void;
  /** 动作行 launcher 徽标/状态（按 kind 索引；缺省无徽标/状态）。 */
  launcherMeta?: Partial<Record<OriaCoreSidePanelAddKind, OriaCoreNewTabLauncherMeta>>;
  /** 「检测到的网址」块（Legacy suggestedPreviewUrl/suggestedPreviewUrls）。 */
  detectedUrls?: readonly OriaCoreNewTabSuggestion[];
  /** 「建议」块（Legacy workspaceCues + 兜底信号，带类型标签）。 */
  signals?: readonly OriaCoreNewTabSuggestion[];
  /** 非 URL 建议点击兜底（OriaCoreDesktopWorkspace 按 cueKind 打开 changes/terminal/artifact）。 */
  onOpenSignal?(signal: OriaCoreNewTabSuggestion): void;
  /** Top omnibox search input for URL/tool navigation. */
  onSearchSubmit?(query: string): void;
  autoFocus?: boolean;
  artifacts?: NewTabArtifact[];
  onOpenArtifact?(id: string): void;
  pullRequests?: NewTabPullRequest[];
  onOpenPullRequest?(pr: Pick<NewTabPullRequest, 'number' | 'title' | 'url'>): void;
  subagents?: NewTabSubagent[];
  onOpenSubagent?(id: string): void;
  sideQuestions?: NewTabSideQuestion[];
  onOpenSideQuestion?(id: string): void;
  backgroundTasks?: NewTabBackgroundTask[];
  onOpenBackgroundTask?(id: string, kind?: NewTabBackgroundTask['kind']): void;
  onOpenPlugins?(): void;
}

function iconForSuggestion(signal: OriaCoreNewTabSuggestion): LucideIcon {
  switch (signal.cueKind) {
    case 'changes':
      return GitBranch;
    case 'terminal':
      return Terminal;
    case 'url':
    case 'preview':
      return Globe;
    case 'artifact':
      return signal.artifactKind === 'svg' ? Image : FileCode2;
    case 'image':
      return Image;
    case 'document':
    case 'presentation':
    case 'file':
      return FileText;
    default:
      return Files;
  }
}

function typeLabelFor(signal: OriaCoreNewTabSuggestion, t: OriaCoreNewTabCopy): string | undefined {
  switch (signal.cueKind) {
    case 'changes':
      return t.typeChanges;
    case 'terminal':
      return t.typeTerminal;
    case 'url':
    case 'preview':
      return t.typeWebsite;
    case 'artifact':
      if (signal.artifactKind === 'svg') return t.typeImage;
      if (signal.artifactKind === 'html') return t.typeDocument;
      return t.typeFile;
    case 'image':
      return t.typeImage;
    case 'document':
      return t.typeDocument;
    case 'presentation':
      return t.typePresentation;
    case 'file':
      return t.typeFile;
    default:
      return t.typeFile;
  }
}

function SuggestionRow({
  signal,
  t,
  onClick,
  dataKey,
  dataValue,
}: {
  signal: OriaCoreNewTabSuggestion;
  t: OriaCoreNewTabCopy;
  onClick(): void;
  dataKey: string;
  dataValue: string;
}) {
  const Icon = iconForSuggestion(signal);
  const typeLabel = typeLabelFor(signal, t);
  return (
    <button
      type="button"
      onClick={onClick}
      {...{ [dataKey]: dataValue }}
      className="no-drag flex min-h-8 w-full items-center gap-2 rounded-lg px-2.5 py-1 text-left transition-colors hover:bg-control/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1"
    >
      <span className="flex h-4 w-4 shrink-0 items-center justify-center text-text-400">
        <Icon size={13} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5">
          {typeLabel ? (
            <span className="shrink-0 text-[10.5px] font-medium leading-4 text-text-500">
              {typeLabel}
            </span>
          ) : null}
          <span className="block min-w-0 truncate text-[13px] font-normal text-text-200">
            {signal.title}
          </span>
        </span>
        {signal.description ? (
          <span className="block truncate text-[11px] leading-4 text-text-500">
            {signal.description}
          </span>
        ) : null}
      </span>
      {signal.url ? (
        <span className="shrink-0 text-[10.5px] font-medium text-text-500">{t.openSuggestion}</span>
      ) : null}
    </button>
  );
}

const actionClass =
  'no-drag flex h-8 w-full items-center gap-2.5 rounded-lg bg-transparent px-2.5 text-left text-[13px] text-text-200 transition-colors hover:bg-control/60 hover:text-text-100 focus-visible:outline focus-visible:outline-accent';
const sectionHeadingClass =
  'flex items-center gap-2 px-2.5 pb-1 text-[12px] font-medium text-text-400';

const launcherCopy = {
  en: {
    search: 'Search or enter a URL',
    artifacts: 'Artifacts',
    pullRequests: 'Pull requests',
    subagents: 'Subagents',
    sideQuestions: 'Side questions',
    backgroundTasks: 'Background tasks',
    plugins: 'Plugins',
    expand: 'See all',
    collapse: 'Show less',
    running: 'Running',
    completed: 'Completed',
    failed: 'Failed',
  },
  zh: {
    search: '搜索文件、工具或输入网址…',
    artifacts: '交付物',
    pullRequests: '拉取请求',
    subagents: '子智能体',
    sideQuestions: '侧边提问',
    backgroundTasks: '后台任务',
    plugins: '扩展与插件',
    expand: '查看全部',
    collapse: '收起',
    running: '运行中',
    completed: '已完成',
    failed: '失败',
  },
} as const;

const subagentStatusStyle = {
  running: { icon: Loader2, iconClassName: 'animate-spin text-accent' },
  completed: { icon: CheckCircle2, iconClassName: 'text-text-400' },
  failed: { icon: AlertCircle, iconClassName: 'text-danger' },
} as const;

const taskStatusColor = {
  running: 'bg-accent',
  completed: 'bg-text-400',
  failed: 'bg-danger',
} as const;

function artifactIcon(kind?: string): LucideIcon {
  if (kind === 'image' || kind === 'svg') return Image;
  if (kind === 'html' || kind === 'url' || kind === 'preview' || kind === 'web') return Globe;
  if (
    !kind ||
    /^(?:file|remote-file|markdown|mdx?|text|document|pdf|docx?|presentation)$/.test(kind)
  )
    return FileText;
  return FileCode2;
}

function pullRequestIconColor(pr: NewTabPullRequest): string {
  const state = pr.state?.toUpperCase();
  if (
    state === 'CLOSED' ||
    state === 'CONFLICTING' ||
    pr.mergeable?.toUpperCase() === 'CONFLICTING'
  )
    return 'text-rose-500';
  return state === 'MERGED' ? 'text-purple-500' : 'text-emerald-500';
}

interface LinkedRow {
  id: string | number;
  title: string;
  prefix?: string;
  subtitle?: string;
  icon: LucideIcon;
  iconClassName?: string;
  status?: LinkedStatus;
  showStatusDot?: boolean;
  open?: () => void;
}

function LinkedSection({
  heading,
  copy,
  rows,
}: {
  heading: string;
  copy: (typeof launcherCopy)[keyof typeof launcherCopy];
  rows: LinkedRow[];
}) {
  const headingId = useId();
  const listId = useId();
  const [expanded, setExpanded] = useState(false);
  if (rows.length === 0) return null;

  return (
    <section aria-labelledby={headingId}>
      <h3 className={sectionHeadingClass}>
        <span id={headingId}>{heading}</span>
        <span className="text-[11px] tabular-nums text-text-500">{rows.length}</span>
      </h3>
      <ul id={listId}>
        {(expanded ? rows : rows.slice(0, 4)).map((row) => {
          const Icon = row.icon;
          const context = row.status ? copy[row.status] : row.subtitle;
          const label = row.prefix ? `${row.prefix} ${row.title}` : row.title;
          const contents = (
            <>
              <Icon
                size={14}
                aria-hidden="true"
                className={`shrink-0 ${row.iconClassName ?? 'text-text-400'}`}
              />
              {row.prefix ? (
                <span className="shrink-0 tabular-nums text-text-400">{row.prefix}</span>
              ) : null}
              <span className="min-w-0 flex-1 truncate">{row.title}</span>
              {row.subtitle ? (
                <span className="max-w-[40%] truncate text-[11px] text-text-500">
                  {` ${row.subtitle}`}
                </span>
              ) : null}
              {row.showStatusDot && row.status ? (
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${taskStatusColor[row.status]}`}
                />
              ) : null}
              {row.status && !row.open ? <span className="sr-only">{`, ${context}`}</span> : null}
            </>
          );
          const rowClass =
            'flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] text-text-200';
          return (
            <li key={row.id}>
              {row.open ? (
                <button
                  type="button"
                  aria-label={context ? `${label}, ${context}` : row.prefix ? label : undefined}
                  title={context && row.status ? `${label}, ${context}` : label}
                  className={`no-drag ${rowClass} hover:bg-control/60 focus-visible:outline focus-visible:outline-accent`}
                  onClick={row.open}
                >
                  {contents}
                </button>
              ) : (
                <div className={rowClass} title={label}>
                  {contents}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {rows.length > 4 ? (
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={listId}
          className="no-drag px-2.5 pt-0.5 text-[12px] text-text-500 hover:text-text-200"
          onClick={() => setExpanded((previous) => !previous)}
        >
          {expanded ? copy.collapse : copy.expand}
        </button>
      ) : null}
    </section>
  );
}

export function NewTabPage({
  language,
  items,
  suggested,
  emptyMessage,
  onSelect,
  onOpenSuggested,
  onNavigateUrl,
  launcherMeta = {},
  detectedUrls = [],
  signals = [],
  onOpenSignal,
  onSearchSubmit,
  autoFocus = true,
  artifacts = [],
  onOpenArtifact,
  pullRequests = [],
  onOpenPullRequest,
  subagents = [],
  onOpenSubagent,
  sideQuestions = [],
  onOpenSideQuestion,
  backgroundTasks = [],
  onOpenBackgroundTask,
  onOpenPlugins,
}: NewTabPageProps) {
  const t = sidePanelNewTabCopy[language];
  const copy = launcherCopy[language];
  const omnibox = useRef<HTMLInputElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  useEffect(() => {
    if (!autoFocus) return;
    const focus = () => omnibox.current?.focus({ preventScroll: true });
    focus();
    window.addEventListener('oria-core:focus-new-tab-omnibox', focus);
    return () => window.removeEventListener('oria-core:focus-new-tab-omnibox', focus);
  }, [autoFocus]);
  useEffect(() => {
    if (!moreMenuOpen) return undefined;
    const closeOnOutside = (event: MouseEvent) => {
      if (!moreMenuRef.current?.contains(event.target as Node)) setMoreMenuOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMoreMenuOpen(false);
    };
    document.addEventListener('mousedown', closeOnOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('mousedown', closeOnOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [moreMenuOpen]);

  const normalizedFilter = searchQuery.trim().toLowerCase();
  const matchesFilter = (text: string) =>
    !normalizedFilter || text.toLowerCase().includes(normalizedFilter);
  const filteredItems = items.filter(
    (item) => matchesFilter(item.title) || matchesFilter(item.kind)
  );
  const showPluginsRow =
    Boolean(onOpenPlugins) && (matchesFilter(copy.plugins) || matchesFilter('plugins'));

  const sections: Array<{ heading: string; rows: LinkedRow[] }> = [
    {
      heading: copy.artifacts,
      rows: artifacts
        .filter(
          (artifact) => matchesFilter(artifact.title) || matchesFilter(artifact.subtitle ?? '')
        )
        .map((artifact) => ({
          ...artifact,
          icon: artifactIcon(artifact.kind),
          open: onOpenArtifact && (() => onOpenArtifact(artifact.id)),
        })),
    },
    {
      heading: copy.pullRequests,
      rows: pullRequests
        .filter((pr) => matchesFilter(pr.title) || matchesFilter(`#${pr.number}`))
        .map((pr) => ({
          id: pr.url || pr.number,
          title: pr.title,
          prefix: `#${pr.number}`,
          icon: GitPullRequest,
          iconClassName: pullRequestIconColor(pr),
          open: onOpenPullRequest && (() => onOpenPullRequest(pr)),
        })),
    },
    {
      heading: copy.subagents,
      rows: subagents
        .filter((agent) => matchesFilter(agent.title))
        .map((agent) => ({
          ...agent,
          ...subagentStatusStyle[agent.status],
          open: onOpenSubagent && (() => onOpenSubagent(agent.id)),
        })),
    },
    {
      heading: copy.sideQuestions,
      rows: sideQuestions
        .filter((question) => matchesFilter(question.title))
        .map((question) => ({
          ...question,
          icon: MessageCircleQuestion,
          open: onOpenSideQuestion && (() => onOpenSideQuestion(question.id)),
        })),
    },
    {
      heading: copy.backgroundTasks,
      rows: backgroundTasks
        .filter((task) => matchesFilter(task.title))
        .map((task) => ({
          ...task,
          icon: Terminal,
          showStatusDot: true,
          open: onOpenBackgroundTask && (() => onOpenBackgroundTask(task.id, task.kind)),
        })),
    },
  ].filter((section) => section.rows.length > 0);
  const suggestions = [
    {
      heading: t.detectedUrl,
      key: 'detected-urls',
      rowKey: 'detected-url',
      rows: detectedUrls.filter(
        (entry) => matchesFilter(entry.title) || matchesFilter(entry.url ?? '')
      ),
    },
    { heading: t.suggestions, key: 'signals', rowKey: 'signal', rows: signals },
    { heading: t.suggestedHeading, key: 'suggested', rowKey: 'suggested', rows: suggested },
  ].filter((group) => group.rows.length > 0);

  return (
    <div
      data-oria-core-new-tab-page
      className="mx-auto flex w-full max-w-[520px] flex-col gap-4 bg-transparent px-5 py-4"
    >
      <div className="flex items-center gap-1.5">
        <div className="relative flex-1">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-400"
          />
          <input
            ref={omnibox}
            type="text"
            aria-label={copy.search}
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            onKeyDown={(event) => {
              const query = searchQuery.trim();
              if (
                event.key !== 'Enter' ||
                event.nativeEvent.isComposing ||
                !query ||
                !onSearchSubmit
              )
                return;
              event.preventDefault();
              onSearchSubmit(query);
              setSearchQuery('');
            }}
            placeholder={copy.search}
            className="no-drag h-9 w-full rounded-full border border-[var(--oria-border-hairline)] bg-control/30 pl-9 pr-4 text-[13px] text-text-100 outline-none placeholder:text-text-500 focus:border-accent/60 focus:bg-control/50 focus-visible:ring-1 focus-visible:ring-accent/30"
          />
        </div>
        <div ref={moreMenuRef} className="relative shrink-0">
          <button
            type="button"
            aria-label={language === 'zh' ? '更多选项' : 'More options'}
            aria-expanded={moreMenuOpen}
            onClick={() => setMoreMenuOpen((open) => !open)}
            className="no-drag flex h-8 w-8 items-center justify-center rounded-lg text-text-400 transition-colors hover:bg-control/60 hover:text-text-100"
          >
            <MoreVertical size={15} aria-hidden="true" />
          </button>
          {moreMenuOpen ? (
            <div
              role="menu"
              className="no-drag absolute right-0 top-9 z-30 min-w-[168px] rounded-xl border border-[var(--oria-border-hairline)] bg-panel-elevated p-1 shadow-lg"
            >
              {items.slice(0, 4).map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.kind}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      onSelect(item);
                    }}
                    className="flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-left text-[12.5px] text-text-200 hover:bg-control/60 hover:text-text-100"
                  >
                    <Icon size={13.5} className="shrink-0 text-text-400" aria-hidden="true" />
                    <span className="truncate">{item.title}</span>
                  </button>
                );
              })}
              {onOpenPlugins ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onOpenPlugins();
                  }}
                  className="flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-left text-[12.5px] text-text-200 hover:bg-control/60 hover:text-text-100"
                >
                  <Puzzle size={13.5} className="shrink-0 text-text-400" aria-hidden="true" />
                  <span className="truncate">{copy.plugins}</span>
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
      {filteredItems.length || showPluginsRow ? (
        <ul className="flex flex-col">
          {filteredItems.map((item) => {
            const Icon = item.icon;
            const meta = launcherMeta[item.kind];
            return (
              <li key={item.kind} className="min-w-0">
                <button
                  type="button"
                  data-oria-core-new-tab-action={item.kind}
                  onClick={() => onSelect(item)}
                  className={actionClass}
                >
                  <Icon
                    size={14}
                    strokeWidth={1.65}
                    aria-hidden="true"
                    className="shrink-0 text-text-400"
                  />
                  <span className="min-w-0 flex-1 truncate">{item.title}</span>
                  {meta?.status ? (
                    <span
                      data-oria-core-new-tab-status={item.kind}
                      title={meta.status.value ?? meta.status.label}
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${meta.status.tone === 'success' ? 'bg-success' : 'bg-text-500'}`}
                    >
                      <span className="sr-only">{meta.status.label}</span>
                    </span>
                  ) : null}
                  {meta?.badge ? (
                    <span
                      data-oria-core-new-tab-badge={item.kind}
                      className="shrink-0 text-[11px] tabular-nums text-text-500"
                    >
                      {meta.badge}
                    </span>
                  ) : null}
                </button>
              </li>
            );
          })}
          {showPluginsRow ? (
            <li className="min-w-0">
              <button type="button" className={actionClass} onClick={onOpenPlugins}>
                <Puzzle
                  size={14}
                  strokeWidth={1.65}
                  aria-hidden="true"
                  className="shrink-0 text-text-400"
                />
                <span className="min-w-0 flex-1 truncate">{copy.plugins}</span>
                <ChevronRight size={14} aria-hidden="true" className="shrink-0 text-text-500" />
              </button>
            </li>
          ) : null}
        </ul>
      ) : null}
      {sections.length > 0 ? (
        <div className="flex flex-col gap-4 pt-0.5">
          {sections.map((section) => (
            <LinkedSection key={section.heading} {...section} copy={copy} />
          ))}
        </div>
      ) : null}
      {suggestions.map(({ heading, key, rowKey, rows }) => (
        <div key={key} {...{ [`data-oria-core-new-tab-${key}`]: '' }}>
          <h3 className={sectionHeadingClass}>{heading}</h3>
          {rows.map((entry) => (
            <SuggestionRow
              key={entry.id}
              signal={entry}
              t={t}
              dataKey={`data-oria-core-new-tab-${rowKey}`}
              dataValue={key === 'detected-urls' ? (entry.url ?? entry.id) : entry.id}
              onClick={() => {
                if (entry.url && onNavigateUrl) onNavigateUrl(entry.url);
                else if (key === 'signals' && onOpenSignal) onOpenSignal(entry);
                else onOpenSuggested(entry.id);
              }}
            />
          ))}
        </div>
      ))}
      {items.length === 0 && !onOpenPlugins && sections.length === 0 && suggestions.length === 0 ? (
        <p className="px-2.5 text-sm text-text-400">{emptyMessage}</p>
      ) : null}
    </div>
  );
}
