import { useEffect, useState, type ReactNode } from 'react';
import { ArrowRight, FileText, FolderOpen, Network, Sparkle } from 'lucide-react';
import { useAppStore } from '../../../stores/useAppStore';
import { getCachedMemoryVaultList } from '../../../shared/lib/memoryVaultCache';
import { canonicalWorkspaceRoot } from '../../../shared/utils/canonicalWorkspaceRoot';
import { useChatStore } from '../../../stores/useChatStore';
import {
  buildLiveStarterCards,
  classifyStarterWorkspace,
  type LiveStarterCard,
  type StarterGitSignal,
  type StarterSessionSignal,
  type StarterWorkspaceKind,
} from '../model/buildLiveStarterCards';
type Language = 'zh' | 'en';
export interface WelcomePromptWorkspace {
  projectId?: string;
  workspacePath?: string;
  workspaceName?: string;
  title?: string;
  insight?: string;
}

const GREETINGS = {
  zh: { list: ['早安', '下午好', '晚上好'], separator: '，' },
  en: { list: ['Good morning', 'Good afternoon', 'Good evening'], separator: ', ' },
} as const;
const ICONS = { folder: FolderOpen, network: Network, file: FileText } as const;

interface WelcomeSignals {
  sessions: StarterSessionSignal[];
  git: StarterGitSignal | null;
  workspaceKind?: StarterWorkspaceKind;
}

// Workspace type is memoized per canonical path so repeated welcome renders never re-probe IPC.
const workspaceKindCache = new Map<string, StarterWorkspaceKind>();
async function probeWorkspaceKind(path: string) {
  const key = canonicalWorkspaceRoot(path);
  const cached = workspaceKindCache.get(key);
  if (cached) return cached;
  try {
    const entries = await window.electronAPI?.codeParser?.listDirectory?.(path);
    if (!Array.isArray(entries)) return undefined;
    const kind = classifyStarterWorkspace(entries);
    workspaceKindCache.set(key, kind);
    return kind;
  } catch {
    return undefined;
  }
}

interface UsageWelcomeDashboardProps {
  language?: Language;
  heroVisual?: ReactNode;
  recentProjectName?: string;
  recentProjectWorkspace?: WelcomePromptWorkspace;
  onSelectPrompt?: (prompt: string, workspace?: WelcomePromptWorkspace) => void;
  onOpenWorkspace?: () => void;
  onSwitchToBots?: () => void;
  modelConfigured?: boolean;
  onOpenModelSettings?: () => void;
}

export function UsageWelcomeGreeting({
  language,
  heroVisual,
  showDate,
}: {
  language: Language;
  heroVisual?: ReactNode;
  showDate?: boolean;
}) {
  const name = useAppStore((state) => state.settings.userName)?.trim();
  // Profiles created with the default settings store "User" even without a nickname.
  const userName = name === 'User' ? '' : name;
  const greetingSet = GREETINGS[language];
  const now = new Date();
  const hour = now.getHours();
  const greeting = greetingSet.list[hour < 12 ? 0 : hour < 18 ? 1 : 2];
  const heading = (
    <h1 data-usage-greeting className="text-center text-[18px] leading-6 font-medium text-text-100">
      {userName ? `${greeting}${greetingSet.separator}${userName}` : greeting}
    </h1>
  );
  return (
    <div className="flex flex-col">
      <div className="mb-2 grid self-center">
        {heroVisual ?? (
          <span
            aria-hidden="true"
            data-usage-hero-fallback
            className="relative grid size-9 shrink-0 place-items-center rounded-full border border-border-subtle bg-[var(--oria-surface-card)] text-[var(--oria-brand-accent)] shadow-[var(--oria-card-top-sheen)]"
          >
            <span className="absolute h-3.5 w-7 -rotate-[32deg] rounded-[100%] border border-current opacity-35" />
            <Sparkle size={16} strokeWidth={1.5} />
          </span>
        )}
      </div>
      {showDate ? (
        <div className="min-w-0">
          {heading}
          <time data-usage-date dateTime={now.toISOString()}>
            {now.toLocaleDateString(language === 'zh' ? 'zh-CN' : 'en', {
              month: 'long',
              day: 'numeric',
              weekday: 'long',
            })}
          </time>
        </div>
      ) : (
        heading
      )}
    </div>
  );
}

export function UsageWelcomeDashboard({
  language = 'en',
  heroVisual,
  recentProjectName,
  recentProjectWorkspace,
  onSelectPrompt,
  onOpenWorkspace,
  onSwitchToBots,
  modelConfigured,
  onOpenModelSettings,
}: UsageWelcomeDashboardProps) {
  const currentSessionId = useChatStore((state) => state.currentSessionId);
  const currentWorkspace = useChatStore(
    (state) =>
      state.sessions.find((session) => session.id === state.currentSessionId)?.workspaceRoot
  );
  const [signals, setSignals] = useState<WelcomeSignals>({ sessions: [], git: null });
  const [memoryCount, setMemoryCount] = useState(0);
  const recentProjectPath = recentProjectWorkspace?.workspacePath;
  useEffect(() => {
    let active = true;
    setSignals({ sessions: [], git: null });
    const api = window.electronAPI;
    const load = async () => {
      const currentName = currentWorkspace
        ?.replace(/[\\/]+$/, '')
        .split(/[\\/]/)
        .pop();
      const matchesPath = (candidate?: string | null) =>
        Boolean(
          candidate &&
          recentProjectPath &&
          canonicalWorkspaceRoot(candidate) === canonicalWorkspaceRoot(recentProjectPath)
        );
      const sameWorkspace = recentProjectPath
        ? matchesPath(currentWorkspace)
        : currentName === recentProjectName;
      let sessionId = sameWorkspace ? currentSessionId : '';
      let sessions: StarterSessionSignal[] = [];
      try {
        sessions = ((await api?.oriaCore?.listSessions?.({ archived: 'exclude' })) ??
          []) as StarterSessionSignal[];
        let matches = sessions
          .filter((session) => {
            const name = session.cwd
              ?.replace(/[\\/]+$/, '')
              .split(/[\\/]/)
              .pop();
            return (
              (recentProjectPath
                ? matchesPath(session.cwd)
                : recentProjectName &&
                  name === recentProjectName &&
                  (!currentWorkspace || session.cwd === currentWorkspace)) &&
              session.sessionId !== currentSessionId
            );
          })
          .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
        if (!currentWorkspace && new Set(matches.map((session) => session.cwd)).size > 1)
          matches = [];
        const recent = matches.find((session) => session.title?.trim());
        if (!sessionId) sessionId = recent?.sessionId ?? '';
      } catch {
        /* Context is optional. */
      }
      let git: StarterGitSignal | null = null;
      if (recentProjectName && sessionId && api?.gitPanel?.getStatus) {
        try {
          const status = await api.gitPanel.getStatus({ sessionId });
          git = {
            branch: status.branch || undefined,
            changedFileCount: new Set(
              [...status.changedFiles, ...status.stagedFiles].map((file) => file.filePath)
            ).size,
          };
        } catch {
          /* The selected workspace may not be a repository. */
        }
      }
      const workspaceKind = recentProjectPath
        ? await probeWorkspaceKind(recentProjectPath)
        : undefined;
      if (active) setSignals({ sessions, git, workspaceKind });
    };
    void load();
    return () => {
      active = false;
    };
  }, [currentSessionId, currentWorkspace, recentProjectName, recentProjectPath]);
  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const listing = await getCachedMemoryVaultList();
        if (active) setMemoryCount(Array.isArray(listing?.notes) ? listing.notes.length : 0);
      } catch {
        /* Memory is optional. */
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, []);
  const cards = buildLiveStarterCards({
    language,
    projectName: recentProjectName,
    workspacePath: recentProjectPath,
    workspaceName: recentProjectWorkspace?.workspaceName,
    currentWorkspace,
    currentSessionId,
    sessions: signals.sessions,
    git: signals.git,
    workspaceKind: signals.workspaceKind,
    memoryCount,
  });
  const selectStarter = (prompt: string) => {
    if (!onSelectPrompt) return;
    if (recentProjectWorkspace) onSelectPrompt(prompt, recentProjectWorkspace);
    else onSelectPrompt(prompt);
  };
  const actionFor = (card: LiveStarterCard) => {
    if (card.id === 'continue') {
      if (card.openWorkspace && onOpenWorkspace) return onOpenWorkspace;
      return onSelectPrompt ? () => selectStarter(card.prompt) : onOpenWorkspace;
    }
    if (card.id === 'progress')
      return onSelectPrompt
        ? () => selectStarter(card.prompt)
        : (onSwitchToBots ?? onOpenWorkspace);
    return onSelectPrompt ? () => selectStarter(card.prompt) : (onOpenWorkspace ?? onSwitchToBots);
  };
  const openModelSettings =
    onOpenModelSettings ??
    (() => {
      window.dispatchEvent(new CustomEvent('oria:open-settings', { detail: { view: 'models' } }));
    });
  return (
    <div
      data-usage-welcome
      className="flex w-full max-w-[var(--thread-content-max-width)] flex-col"
    >
      <UsageWelcomeGreeting language={language} heroVisual={heroVisual} />
      {modelConfigured === false && (
        <div className="group relative mt-3 flex flex-wrap items-center justify-between gap-2 rounded-[var(--oria-radius-md)] border border-border-subtle bg-[var(--oria-surface-card)] px-4 py-3 text-sm text-text-200 shadow-[var(--oria-card-top-sheen)] transition-colors duration-[var(--oria-dur-fast)] hover:border-[var(--oria-card-border-hover)] hover:bg-[var(--oria-surface-card-hover)] has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[var(--oria-focus-border)] motion-reduce:transition-none">
          <p>
            {language === 'zh' ? '连接一个模型即可开始对话' : 'Connect a model to start chatting'}
          </p>
          <button
            type="button"
            className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-text-400 transition-colors group-hover:text-text-100 focus-visible:outline-none after:absolute after:inset-0 after:rounded-[inherit] after:content-['']"
            onClick={openModelSettings}
          >
            {language === 'zh' ? '连接模型' : 'Connect model'}
            <ArrowRight size={13} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      )}
      <div
        data-usage-welcome-starters
        className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))] gap-3"
      >
        {cards.map((card) => {
          const Icon = ICONS[card.icon];
          const run = modelConfigured === false ? undefined : actionFor(card);
          return (
            <button
              key={card.id}
              type="button"
              disabled={!run}
              onClick={run}
              className="flex min-h-[88px] min-w-0 items-start gap-3 rounded-[var(--oria-radius-md)] border border-border-subtle bg-[var(--oria-surface-card)] px-4 py-3 text-left shadow-[var(--oria-card-top-sheen)] transition-colors duration-[var(--oria-dur-fast)] enabled:cursor-pointer enabled:hover:bg-[var(--oria-surface-card-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring disabled:opacity-60 motion-reduce:transition-none"
            >
              <Icon
                aria-hidden="true"
                size={16}
                strokeWidth={1.5}
                className="mt-[3px] shrink-0 text-text-400"
              />
              <span className="grid min-w-0 flex-1 gap-0.5">
                <span className="line-clamp-2 text-[length:var(--oria-text-body)] leading-[var(--oria-text-body-lh)] font-medium break-words text-text-100">
                  {card.title}
                </span>
                <span className="text-[length:var(--oria-text-caption)] leading-[var(--oria-text-caption-lh)] text-text-400">
                  {card.hint}
                </span>
                {card.meta ? (
                  <span className="mt-1 truncate text-xs text-text-400/75">{card.meta}</span>
                ) : null}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
