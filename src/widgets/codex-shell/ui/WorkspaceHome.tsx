import type { CSSProperties } from 'react';
import {
  FileText,
  FileCode2,
  Files,
  FolderOpen,
  GitBranch,
  Globe2,
  Image,
  ListChecks,
  MessageCirclePlus,
  Terminal,
} from 'lucide-react';
import type { AppSettings } from '../../../types';
import type { DetailPanelView, TerminalStatus } from '../../../entities/run';
import type { ProjectItem } from '../../../entities/session';

interface WorkspaceHomeProps {
  language: AppSettings['language'];
  placement: 'right' | 'bottom';
  selectedProject?: ProjectItem;
  recentFilePaths?: string[];
  suggestedPreviewUrl?: string;
  suggestedPreviewUrls?: string[];
  workspaceCues?: WorkspaceHomeCue[];
  changedFileCount: number;
  terminalCwd?: string;
  terminalStatus: TerminalStatus;
  terminalSessionCount: number;
  onOpenView: (view: DetailPanelView) => void;
  onCreatePreview: () => void;
  onCreatePreviewUrl?: (url: string) => void;
  onCreateTerminal: () => void;
  onOpenTerminal?: () => void;
  onOpenCue?: (cue: WorkspaceHomeCue) => void;
  onCreateProject: () => void;
  onOpenSideChat: () => void;
}

export type WorkspaceHomeCueKind =
  'file' | 'url' | 'preview' | 'artifact' | 'terminal' | 'changes' | 'text';
export type WorkspaceHomeCueSource =
  'outcome' | 'artifact' | 'target' | 'diff' | 'terminal' | 'fallback';

export interface WorkspaceHomeCue {
  id: string;
  kind: WorkspaceHomeCueKind;
  title: string;
  description: string;
  value: string;
  source: WorkspaceHomeCueSource;
  summary?: string;
}

const copy = {
  zh: {
    filesTitle: '\u9879\u76ee\u6587\u4ef6',
    filesDesc: '\u6d4f\u89c8\u9879\u76ee\u6587\u4ef6',
    chooseWorkspaceTitle: '\u9879\u76ee\u6587\u4ef6',
    chooseWorkspaceDesc: '\u9009\u62e9\u672c\u5730\u9879\u76ee',
    browserTitle: '\u7f51\u9875',
    browserDesc: '\u6253\u5f00\u7f51\u7ad9',
    sideChatTitle: '\u4fa7\u8fb9\u804a\u5929',
    sideChatDesc: '\u53d1\u8d77\u4fa7\u8fb9\u5bf9\u8bdd',
    reviewTitle: '\u53d8\u66f4',
    reviewDesc: '\u68c0\u67e5\u6587\u4ef6\u53d8\u66f4',
    terminalTitle: '\u7ec8\u7aef',
    terminalDesc: '\u542f\u52a8 shell',
    terminalOpenDesc: '\u6253\u5f00\u5df2\u6709\u4f1a\u8bdd',
    currentWorkspace: '\u5f53\u524d\u9879\u76ee',
    activeTerminal: '\u7ec8\u7aef\u4f1a\u8bdd',
    noActions: '\u5f53\u524d\u5bf9\u8bdd\u6682\u65e0\u53ef\u6253\u5f00\u7684\u9762\u677f',
    suggestedUrl: '\u68c0\u6d4b\u5230\u7f51\u5740',
    suggestions: '\u5efa\u8bae',
    openSuggestion: '\u6253\u5f00',
    terminalLive: '\u7ec8\u7aef\u8fd0\u884c\u4e2d',
    terminalCount: '\u4e2a\u4f1a\u8bdd',
    changedFiles: '\u6587\u4ef6\u53d8\u66f4',
    typeWebsite: '\u7f51\u7ad9',
    typeDocument: '\u6587\u6863',
    typeImage: '\u56fe\u50cf',
    typePresentation: '\u6f14\u793a\u6587\u7a3f',
    typeFile: '\u6587\u4ef6',
    typeChanges: '\u53d8\u66f4',
    typeTerminal: '\u7ec8\u7aef',
  },
  en: {
    filesTitle: 'Project files',
    filesDesc: 'Browse project files',
    chooseWorkspaceTitle: 'Project files',
    chooseWorkspaceDesc: 'Choose local project',
    browserTitle: 'Web',
    browserDesc: 'Open website',
    sideChatTitle: 'Side chat',
    sideChatDesc: 'Start a side thread',
    reviewTitle: 'Changes',
    reviewDesc: 'Inspect file changes',
    terminalTitle: 'Terminal',
    terminalDesc: 'Start interactive shell',
    terminalOpenDesc: 'Open existing session',
    currentWorkspace: 'Current project',
    activeTerminal: 'Terminal session',
    noActions: 'No panels are available for this thread',
    suggestedUrl: 'Detected URL',
    suggestions: 'Suggested',
    openSuggestion: 'Open',
    terminalLive: 'Terminal running',
    terminalCount: 'sessions',
    changedFiles: 'File changes',
    typeWebsite: 'Website',
    typeDocument: 'Document',
    typeImage: 'Image',
    typePresentation: 'Presentation',
    typeFile: 'File',
    typeChanges: 'Changes',
    typeTerminal: 'Terminal',
  },
} satisfies Record<string, Record<string, string>>;

interface WorkspaceAction {
  id: string;
  title: string;
  description: string;
  icon: typeof Files;
  onSelect: () => void;
  badge?: string;
  status?: {
    label: string;
    value?: string;
    tone?: 'success' | 'muted';
  };
}

interface WorkspaceSignal {
  id: string;
  title: string;
  description: string;
  icon: typeof Files;
  onSelect: () => void;
  url?: string;
  tone?: 'success' | 'muted';
  cueKind?: WorkspaceHomeCueKind;
  source?: WorkspaceHomeCueSource;
  typeLabel?: string;
}

type AccentStyle = CSSProperties & { '--tile-accent': string };

const launcherAccentById: Record<string, string> = {
  workspace: '210 10% 62%',
  files: '210 10% 62%',
  'side-chat': '205 54% 62%',
  preview: '160 42% 55%',
  changes: '278 34% 58%',
  terminal: '36 58% 56%',
};

function WorkspaceLauncherTile({
  action,
  placement,
}: {
  action: WorkspaceAction;
  placement: 'right' | 'bottom';
}) {
  const Icon = action.icon;
  const isBottomPlacement = placement === 'bottom';
  const style = {
    '--tile-accent': launcherAccentById[action.id] ?? launcherAccentById.files,
  } as AccentStyle;

  return (
    <button
      type="button"
      style={style}
      className={`group relative flex w-full flex-col items-center justify-center gap-2 overflow-hidden rounded-xl border border-border-subtle bg-panel/35 text-center transition-[background-color,border-color,box-shadow] duration-150 hover:border-border hover:bg-control-hover hover:shadow-sm focus-visible:outline focus-visible:outline-1 focus-visible:outline-accent/20 ${
        isBottomPlacement ? 'min-h-[108px] min-w-[160px] px-3 py-3' : 'min-h-[116px] px-3.5 py-4'
      }`}
      onClick={action.onSelect}
      data-workspace-home-card={action.id}
      data-thread-side-panel-new-tab-action={action.id}
    >
      <span className="relative flex min-w-0 flex-col items-center gap-2">
        <span
          className={`flex shrink-0 items-center justify-center rounded-lg border border-[hsl(var(--tile-accent)/0.18)] bg-[hsl(var(--tile-accent)/0.08)] text-[hsl(var(--tile-accent))] transition-colors group-hover:bg-[hsl(var(--tile-accent)/0.13)] ${
            isBottomPlacement ? 'h-9 w-9' : 'h-10 w-10'
          }`}
        >
          <Icon size={isBottomPlacement ? 16 : 18} strokeWidth={1.65} />
        </span>
        <span className="flex min-w-0 flex-col items-center gap-1">
          <span
            data-thread-side-panel-new-tab-action-label
            className="max-w-full truncate text-[13px] font-semibold leading-4 text-text-100"
          >
            {action.title}
          </span>
          <span
            data-thread-side-panel-new-tab-action-label
            className="max-w-full truncate text-[11.5px] leading-4 text-text-500"
          >
            {action.description}
          </span>
        </span>
      </span>
      {action.badge ? (
        <span
          className="absolute right-2 top-2 flex h-5 min-w-5 shrink-0 items-center justify-center rounded-md border border-[hsl(var(--tile-accent)/0.18)] bg-[hsl(var(--tile-accent)/0.08)] px-1.5 text-[10px] font-medium leading-none text-[hsl(var(--tile-accent))]"
          data-workspace-home-card-badge
        >
          {action.badge}
        </span>
      ) : null}
      {action.status ? (
        <span
          className="mt-0.5 flex max-w-full shrink-0 items-center gap-1 rounded-md bg-control px-1.5 py-1 text-[10.5px] leading-3 text-text-500"
          data-workspace-home-card-status
        >
          {action.status.tone === 'success' ? (
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-success" />
          ) : null}
          <span className="shrink-0 text-text-400">{action.status.label}</span>
          {action.status.value ? (
            <span className="min-w-0 truncate font-medium text-text-200">
              {action.status.value}
            </span>
          ) : null}
        </span>
      ) : null}
    </button>
  );
}

function iconForCue(cue: WorkspaceHomeCue): typeof Files {
  if (cue.kind === 'file') return FileText;
  if (cue.kind === 'artifact') return FileCode2;
  if (cue.kind === 'changes') return GitBranch;
  if (cue.kind === 'terminal') return Terminal;
  if (cue.kind === 'preview' || cue.kind === 'url') return Globe2;
  return ListChecks;
}

function cueTypeLabel(cue: WorkspaceHomeCue, t: (typeof copy)['en']): string {
  if (cue.kind === 'changes') return t.typeChanges;
  if (cue.kind === 'terminal') return t.typeTerminal;
  if (cue.kind === 'artifact') return t.typeFile;
  if (cue.kind === 'preview' || cue.kind === 'url') return t.typeWebsite;
  const lower = `${cue.title} ${cue.value}`.toLowerCase();
  if (/\.(png|jpe?g|gif|webp|svg|avif)$/.test(lower)) return t.typeImage;
  if (/\.(pptx?|key)$/.test(lower)) return t.typePresentation;
  if (/\.(md|markdown|txt|docx?|pdf|rtf)$/.test(lower)) return t.typeDocument;
  return t.typeFile;
}

function iconForCueType(label: string, t: (typeof copy)['en']): typeof Files {
  if (label === t.typeImage) return Image;
  if (label === t.typeDocument || label === t.typePresentation) return FileText;
  if (label === t.typeChanges) return GitBranch;
  if (label === t.typeTerminal) return Terminal;
  if (label === t.typeWebsite) return Globe2;
  return Files;
}

function toneForCue(cue: WorkspaceHomeCue): WorkspaceSignal['tone'] {
  if (
    cue.source === 'outcome' ||
    cue.source === 'artifact' ||
    cue.source === 'target' ||
    cue.source === 'diff'
  ) {
    return 'success';
  }
  return cue.source === 'terminal' ? 'muted' : undefined;
}

export function WorkspaceHome({
  language,
  placement,
  selectedProject,
  suggestedPreviewUrl,
  suggestedPreviewUrls = [],
  workspaceCues = [],
  changedFileCount,
  terminalCwd,
  terminalStatus,
  terminalSessionCount,
  onOpenView,
  onCreatePreview,
  onCreatePreviewUrl,
  onCreateTerminal,
  onOpenTerminal,
  onOpenCue,
  onOpenSideChat,
}: WorkspaceHomeProps) {
  const t = copy[language === 'zh' ? 'zh' : 'en'];
  const isBottomPlacement = placement === 'bottom';
  const openTerminal = onOpenTerminal ?? onCreateTerminal;
  const isTerminalActive = terminalStatus === 'running' || terminalStatus === 'starting';
  const detectedUrls = Array.from(
    new Set(
      [suggestedPreviewUrl, ...suggestedPreviewUrls].filter((url): url is string => Boolean(url))
    )
  );
  const primaryDetectedUrl = detectedUrls[0];
  const handleCueSelect = (cue: WorkspaceHomeCue) => {
    if (onOpenCue) {
      onOpenCue(cue);
      return;
    }
    if (cue.kind === 'preview' || cue.kind === 'url') {
      if (onCreatePreviewUrl) onCreatePreviewUrl(cue.value);
      else onCreatePreview();
      return;
    }
    if (cue.kind === 'terminal') {
      openTerminal();
      return;
    }
    if (cue.kind === 'changes') {
      onOpenView('changes');
      return;
    }
    if (cue.kind === 'file') {
      onOpenView('files');
    }
  };

  const actions: WorkspaceAction[] = [
    {
      id: 'preview',
      title: t.browserTitle,
      description: t.browserDesc,
      icon: Globe2,
      onSelect:
        primaryDetectedUrl && onCreatePreviewUrl
          ? () => onCreatePreviewUrl(primaryDetectedUrl)
          : onCreatePreview,
    },
    selectedProject
      ? {
          id: 'files',
          title: t.filesTitle,
          description: selectedProject.name,
          icon: FolderOpen,
          onSelect: () => onOpenView('files'),
        }
      : {
          id: 'files',
          title: t.chooseWorkspaceTitle,
          description: t.chooseWorkspaceDesc,
          icon: FolderOpen,
          onSelect: () => onOpenView('files'),
        },
    {
      id: 'side-chat',
      title: t.sideChatTitle,
      description: t.sideChatDesc,
      icon: MessageCirclePlus,
      onSelect: onOpenSideChat,
    },
    {
      id: 'changes',
      title: t.reviewTitle,
      description: changedFileCount > 0 ? `${changedFileCount} ${t.changedFiles}` : t.reviewDesc,
      icon: GitBranch,
      onSelect: () => onOpenView('changes'),
      badge: changedFileCount > 0 ? String(changedFileCount) : undefined,
    },
    {
      id: 'terminal',
      title: t.terminalTitle,
      description: isTerminalActive
        ? t.terminalLive
        : terminalSessionCount > 0
          ? t.terminalOpenDesc
          : t.terminalDesc,
      icon: Terminal,
      onSelect: openTerminal,
      badge: terminalSessionCount > 0 ? String(terminalSessionCount) : undefined,
    },
  ];
  const fallbackSignals: WorkspaceSignal[] = [
    ...detectedUrls.slice(0, isBottomPlacement ? 3 : 2).map((url, index) => ({
      id: `url-${index}`,
      title: t.suggestedUrl,
      description: url,
      icon: Globe2,
      onSelect: () => (onCreatePreviewUrl ? onCreatePreviewUrl(url) : onCreatePreview()),
      url,
      tone: 'success' as const,
      typeLabel: t.typeWebsite,
    })),
    ...(changedFileCount > 0
      ? [
          {
            id: 'changes',
            title: t.changedFiles,
            description: String(changedFileCount),
            icon: GitBranch,
            onSelect: () => onOpenView('changes'),
            tone: 'success' as const,
            typeLabel: t.typeChanges,
          },
        ]
      : []),
    ...(terminalSessionCount > 0
      ? [
          {
            id: 'terminal',
            title: t.activeTerminal,
            description: terminalCwd || `${terminalSessionCount} ${t.terminalCount}`,
            icon: Terminal,
            onSelect: openTerminal,
            tone: isTerminalActive ? ('success' as const) : ('muted' as const),
            typeLabel: t.typeTerminal,
          },
        ]
      : []),
  ];
  const cueSignals: WorkspaceSignal[] = workspaceCues.map((cue) => ({
    id: cue.id,
    title:
      cue.kind === 'changes'
        ? t.changedFiles
        : cue.kind === 'terminal' && cue.source === 'terminal'
          ? t.activeTerminal
          : cue.title,
    description:
      cue.kind === 'terminal' && cue.source === 'terminal' && !cue.description
        ? terminalCwd || `${terminalSessionCount} ${t.terminalCount}`
        : cue.description,
    icon: iconForCue(cue),
    onSelect: () => handleCueSelect(cue),
    url: cue.kind === 'url' || cue.kind === 'preview' ? cue.value : undefined,
    tone: toneForCue(cue),
    cueKind: cue.kind,
    source: cue.source,
  }));
  const normalizedCueSignals = cueSignals.map((signal, index) => {
    const cue = workspaceCues[index];
    if (!cue) return signal;
    const typeLabel = cueTypeLabel(cue, t);
    return {
      ...signal,
      title: signal.title,
      description: signal.description,
      icon: iconForCueType(typeLabel, t),
      typeLabel,
    };
  });
  const signals = (cueSignals.length > 0 ? normalizedCueSignals : fallbackSignals).slice(
    0,
    isBottomPlacement ? 4 : 3
  );

  return (
    <div
      data-workspace-home
      className={`flex h-full min-h-0 flex-col overflow-x-hidden overflow-y-auto surface-panel ${
        isBottomPlacement ? 'p-2' : 'p-2.5'
      }`}
    >
      <div
        className={`flex w-full min-h-0 flex-1 flex-col ${isBottomPlacement ? 'mx-auto max-w-[980px] justify-start gap-2.5' : 'mx-auto max-w-[420px] justify-start gap-3'}`}
      >
        {actions.length > 0 ? (
          <div
            data-thread-side-panel-new-tab-action-grid
            className={`grid w-full ${
              isBottomPlacement
                ? 'grid-cols-[repeat(auto-fit,minmax(168px,1fr))] gap-2'
                : 'grid-cols-1 gap-2'
            }`}
          >
            {actions.map((action) => (
              <WorkspaceLauncherTile key={action.id} action={action} placement={placement} />
            ))}
          </div>
        ) : (
          <div className="rounded-lg border border-border p-3 text-sm text-text-500">
            {t.noActions}
          </div>
        )}
        {signals.length > 0 ? (
          <div className="mt-1 min-w-0" data-workspace-suggestions>
            <div className="px-0.5 pb-1.5 text-[12px] font-semibold leading-4 text-text-400">
              {t.suggestions}
            </div>
            <div
              className={`${isBottomPlacement ? 'grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-x-3 gap-y-0' : 'divide-y divide-border-subtle'}`}
            >
              {signals.map((suggestion) => {
                const Icon = suggestion.icon;
                return (
                  <button
                    key={suggestion.id}
                    type="button"
                    onClick={suggestion.onSelect}
                    className="group flex min-h-12 min-w-0 items-center gap-3 rounded-md px-0.5 py-1.5 text-left transition-colors hover:bg-control-hover"
                    data-workspace-suggestion={suggestion.id}
                    data-workspace-suggestion-url={suggestion.url}
                    data-workspace-suggestion-kind={suggestion.cueKind}
                    data-workspace-suggestion-source={suggestion.source}
                    data-workspace-suggestion-type={suggestion.typeLabel}
                  >
                    <span
                      className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border ${
                        suggestion.tone === 'success'
                          ? 'border-success/20 bg-success/10 text-success'
                          : 'border-border-subtle bg-control text-text-400'
                      }`}
                    >
                      <Icon size={16} strokeWidth={1.8} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 items-center gap-1.5">
                        {suggestion.typeLabel ? (
                          <span className="shrink-0 text-[10.5px] font-medium leading-4 text-text-500">
                            {suggestion.typeLabel}
                          </span>
                        ) : null}
                        <span className="block min-w-0 truncate text-[12px] font-medium leading-4 text-text-200">
                          {suggestion.title}
                        </span>
                      </span>
                      <span className="block truncate text-[11px] leading-4 text-text-500">
                        {suggestion.description}
                      </span>
                    </span>
                    <span className="shrink-0 text-[10.5px] font-medium text-text-500 opacity-0 transition-opacity group-hover:opacity-100">
                      {t.openSuggestion}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
