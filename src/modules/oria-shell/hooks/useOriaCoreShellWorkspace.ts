import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import type { ChatSession } from '../../../entities/session';
import { resolveTimelineSelection } from '../../../features/run-activity';
import { useSideChat, type useShellLayoutController, type WorkspaceTarget } from '../../chat-shell';
import { BROWSER_TAKEOVER_EVENT, type BrowserTakeoverIntent } from '../../harness-ui';
import type { OriaCoreSidePanelAddKind } from '../components/NewTabPage';
import type { buildOriaCoreActivitySnapshot } from '../model/oriaCoreActivityAdapter';
import type { useOriaCoreChat } from './useOriaCoreChat';
import { useOriaCoreDesktopSurface } from './useOriaCoreDesktopSurface';
import type { useOriaCoreProjects } from './useOriaCoreProjects';
import { useOriaCoreRightPanelWidth } from './useOriaCoreRightPanel';
import { useOriaCoreWorkspacePanel } from './useOriaCoreWorkspacePanel';
import { usePreviewCloseChrome } from './usePreviewCloseChrome';

type Chat = ReturnType<typeof useOriaCoreChat>;
type Projects = ReturnType<typeof useOriaCoreProjects>;
type Layout = ReturnType<typeof useShellLayoutController>;
type Desktop = ReturnType<typeof useOriaCoreDesktopSurface>;
type WorkspacePanelOptions = Parameters<typeof useOriaCoreWorkspacePanel>[0];

const RIGHT_PANEL_SESSION_STORAGE_KEY = 'new-cc:right-panel-open-by-session:v1';

// Keep session visibility separate from the globally persisted sidebar and panel width.
export function useOriaCoreSessionRightPanel(sessionKey: string | null) {
  const [openBySession, setOpenBySession] = useState<Record<string, boolean>>(() => {
    try {
      const stored: unknown = JSON.parse(
        localStorage.getItem(RIGHT_PANEL_SESSION_STORAGE_KEY) ?? '{}'
      );
      if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {};
      return Object.fromEntries(
        Object.entries(stored).filter((entry) => typeof entry[1] === 'boolean')
      );
    } catch {
      return {};
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(RIGHT_PANEL_SESSION_STORAGE_KEY, JSON.stringify(openBySession));
    } catch {
      // A storage failure must not prevent in-memory panel navigation.
    }
  }, [openBySession]);
  const isRightPanelOpen = sessionKey !== null && openBySession[sessionKey] === true;
  const setIsRightPanelOpen: Dispatch<SetStateAction<boolean>> = useCallback(
    (next) => {
      if (sessionKey === null) return;
      setOpenBySession((current) => {
        const previous = current[sessionKey] === true;
        const open = typeof next === 'function' ? next(previous) : next;
        return { ...current, [sessionKey]: open };
      });
    },
    [sessionKey]
  );
  const [fullWidth, setFullWidth] = useState<{ sessionKey: string | null; open: boolean }>({
    sessionKey: null,
    open: false,
  });
  const isRightPanelFullWidth =
    isRightPanelOpen && fullWidth.sessionKey === sessionKey && fullWidth.open;
  const closeRightPanel = useCallback(() => {
    setFullWidth({ sessionKey: null, open: false });
    setIsRightPanelOpen(false);
  }, [setIsRightPanelOpen]);
  const toggleRightPanelFullWidth = useCallback(() => {
    if (sessionKey === null) return;
    setFullWidth((current) => ({
      sessionKey,
      open: current.sessionKey !== sessionKey || !current.open,
    }));
  }, [sessionKey]);
  const handleToggleWorkspace = useCallback(() => {
    setFullWidth({ sessionKey: null, open: false });
    setIsRightPanelOpen((open) => !open);
  }, [setIsRightPanelOpen]);
  const openRightPanelForSession = useCallback((key: string) => {
    setOpenBySession((current) => ({ ...current, [key]: true }));
  }, []);
  return {
    isRightPanelOpen,
    setIsRightPanelOpen,
    isRightPanelFullWidth,
    closeRightPanel,
    toggleRightPanelFullWidth,
    handleToggleWorkspace,
    openRightPanelForSession,
  };
}

interface ShellWorkspaceOptions extends Omit<
  WorkspacePanelOptions,
  'desktop' | 'projection' | 'sessionOwnershipPending'
> {
  allowBrowserAssistance: boolean;
  sessions: ChatSession[];
  chat: Chat;
  layout: Layout;
  openRightPanelForSession: (key: string) => void;
}

export function useOriaCoreShellWorkspace({
  allowBrowserAssistance,
  sessions,
  chat,
  layout,
  openRightPanelForSession,
  ...panelOptions
}: ShellWorkspaceOptions) {
  const { projection } = chat;
  const { activeSession, projectsController, closeRightPanel } = panelOptions;
  const sessionOwnershipPending = Boolean(
    activeSession && chat.ownedSessionId !== activeSession.id
  );
  const ownedSessionIds = useMemo(() => sessions.map((session) => session.id), [sessions]);
  const workspaceKindBySessionId = useMemo(
    () =>
      Object.fromEntries(
        sessions.map((session) => [session.id, session.workspaceKind ?? 'projectless'])
      ),
    [sessions]
  );
  const revealSessionWorkspace = useCallback(() => {
    const sessionId = projection.activeSessionId;
    if (!sessionId) return;
    if (projectsController.projectTerminalTarget) projectsController.clearProjectTerminalTarget();
    openRightPanelForSession(sessionId);
  }, [openRightPanelForSession, projectsController, projection.activeSessionId]);
  const desktop = useOriaCoreDesktopSurface({
    assistanceVisible:
      allowBrowserAssistance &&
      panelOptions.isRightPanelOpen === true &&
      !panelOptions.projectTerminalWorkspace &&
      activeSession?.id === projection.activeSessionId,
    activeSessionId: projection.activeSessionId,
    activeProfile: activeSession ? (activeSession.oriaCoreProfile ?? null) : undefined,
    sessionOwnershipPending,
    ownedSessionIds,
    workspaceKindBySessionId,
    activeCwd: activeSession?.workspaceRoot ?? null,
    onMessageReaction: chat.applyReaction,
    onRevealSidebar: () => layout.setIsSidebarOpen(true),
    onRevealChat: () => closeRightPanel(),
    onRevealWorkspace: revealSessionWorkspace,
  });

  const workspacePanel = useOriaCoreWorkspacePanel({
    ...panelOptions,
    desktop,
    projection,
    sessionOwnershipPending,
  });
  return { desktop, workspacePanel, revealSessionWorkspace };
}

export function useOriaCoreWorkspaceTabNavigation(
  activeSession: ChatSession | undefined,
  projectsController: Projects,
  openRightPanelForSession: (key: string) => void,
  revealSessionWorkspace: () => void,
  desktop: Desktop,
  workspacePanel: ReturnType<typeof useOriaCoreWorkspacePanel>
) {
  const {
    activateWorkspaceTab: activateCurrentWorkspaceTab,
    openSidePanelTab: openCurrentSidePanelTab,
    summaryBrowserTabs,
    workspaceActiveTabId,
  } = workspacePanel;
  // These actions leave the project terminal and open a tab in the chat's topology.
  // Record the destination before the controller clears its current terminal target.
  const activateWorkspaceTab = useCallback(
    (tabId: string) => {
      if (projectsController.projectTerminalTarget && tabId !== 'terminal' && activeSession) {
        openRightPanelForSession(activeSession.id);
      }
      activateCurrentWorkspaceTab(tabId);
    },
    [activeSession, activateCurrentWorkspaceTab, openRightPanelForSession, projectsController]
  );
  const openSidePanelTab = useCallback(
    (kind: OriaCoreSidePanelAddKind) => {
      if (projectsController.projectTerminalTarget && activeSession) {
        openRightPanelForSession(activeSession.id);
      }
      openCurrentSidePanelTab(kind);
    },
    [activeSession, openCurrentSidePanelTab, openRightPanelForSession, projectsController]
  );
  const { openActivityBrowser } = desktop;
  useEffect(() => {
    const onBrowserTakeover = (event: Event) => {
      const detail = (event as CustomEvent<BrowserTakeoverIntent>).detail;
      if (!detail?.browserSessionId) return;
      const url =
        typeof detail.url === 'string' && URL.canParse(detail.url) ? new URL(detail.url) : null;
      const targetUrl =
        url && (url.protocol === 'https:' || url.protocol === 'http:') ? url.href : null;
      const existingTab = summaryBrowserTabs.find((tab) =>
        targetUrl ? tab.url === targetUrl : tab.url && tab.id === workspaceActiveTabId
      );
      if (existingTab) {
        revealSessionWorkspace();
        activateCurrentWorkspaceTab(existingTab.id);
      } else if (!targetUrl || !openActivityBrowser(targetUrl)) {
        openSidePanelTab('browser');
      }
    };
    window.addEventListener(BROWSER_TAKEOVER_EVENT, onBrowserTakeover);
    return () => window.removeEventListener(BROWSER_TAKEOVER_EVENT, onBrowserTakeover);
  }, [
    activateCurrentWorkspaceTab,
    openActivityBrowser,
    openSidePanelTab,
    revealSessionWorkspace,
    summaryBrowserTabs,
    workspaceActiveTabId,
  ]);

  return { activateWorkspaceTab, openSidePanelTab };
}

export function useOriaCoreWorkspaceChrome(
  activeSession: ChatSession | undefined,
  settings: WorkspacePanelOptions['settings'],
  projectsController: Projects,
  projectTerminalWorkspace: WorkspacePanelOptions['projectTerminalWorkspace'],
  desktop: Desktop,
  layout: Layout,
  isBotsMode: boolean,
  { workspaceActiveTabId, closeWorkspaceTab }: ReturnType<typeof useOriaCoreWorkspacePanel>
): ReturnType<typeof useOriaCoreRightPanelWidth> & {
  sideChat: ReturnType<typeof useSideChat>;
  activeWorkspaceView: 'preview' | 'files' | 'changes' | 'terminal' | null;
} {
  const sideChat = useSideChat({
    parentSessionId: activeSession?.id ?? '',
    parentTitle: activeSession?.title ?? '',
    parentMessages: activeSession?.messages ?? [],
    language: settings.language,
    profile: activeSession?.oriaCoreProfile ?? null,
    selectedProject: projectsController.projects.find(
      (project) => project.id === projectsController.selectedProjectId
    ),
  });
  // 激活工作区 tab 的 kind/view（topology 单源派生；双轨扫描 F2：不再读阴影
  // activeView —— 阴影在 plan/side-chat 激活时滞留，曾使 ⌘W 误判 preview 前台）。
  const activeWorkspaceTabKind =
    desktop.tabs.find((tab) => tab.id === desktop.activeTabId)?.kind ?? null;
  const {
    oriaCoreRightWidth,
    oriaCoreRightMaxWidth,
    updateOriaCoreRightWidth,
    resetOriaCoreRightWidth,
  } = useOriaCoreRightPanelWidth(
    projectTerminalWorkspace ? 'terminal' : (activeWorkspaceTabKind ?? undefined),
    layout.rightResizeMaxWidth
  );
  const activeWorkspaceView =
    activeWorkspaceTabKind === 'preview' ||
    activeWorkspaceTabKind === 'files' ||
    activeWorkspaceTabKind === 'changes' ||
    activeWorkspaceTabKind === 'terminal'
      ? activeWorkspaceTabKind
      : null;
  // F9 preview chrome: main claims ⌘W / Ctrl+W and asks us what to close —
  // an open right-rail preview closes first; otherwise preserve the ⌘W
  // expectation and close the window (official "renderer decides
  // tab-vs-window").
  const previewChromeOpen =
    layout.rightSurface.isExpanded &&
    activeWorkspaceTabKind === 'preview' &&
    desktop.state.previewTabs.length > 0;
  usePreviewCloseChrome({
    previewOpen: !isBotsMode && previewChromeOpen,
    onClosePreview: () => {
      if (workspaceActiveTabId) closeWorkspaceTab(workspaceActiveTabId);
    },
  });

  return {
    sideChat,
    activeWorkspaceView,
    oriaCoreRightWidth,
    oriaCoreRightMaxWidth,
    updateOriaCoreRightWidth,
    resetOriaCoreRightWidth,
  };
}

export function openOriaCoreWorkspaceTarget(
  target: WorkspaceTarget,
  desktop: Desktop,
  revealSessionWorkspace: () => void,
  events: ReturnType<typeof buildOriaCoreActivitySnapshot>['events']
) {
  if (target.view === 'changes') {
    revealSessionWorkspace();
    desktop.selectView('changes');
    return;
  }
  if (target.view === 'terminal') {
    revealSessionWorkspace();
    desktop.selectView('terminal');
    return;
  }
  if (target.view === 'context') {
    // 对齐 Legend：进度面板 onOpenContextItem → 打开 context explorer 单例 tab，
    // 用 eventId（=RunContextItem.id）预选对应上下文项。
    revealSessionWorkspace();
    desktop.ensureExplorerTab(
      'context',
      target.eventId ? { selectedItemId: target.eventId, focusRequest: Date.now() } : undefined
    );
    return;
  }
  if (target.view === 'timeline') {
    // 对齐 Legend：进度面板 onOpenTimeline → 打开 timeline explorer 单例 tab，
    // eventId 换成 timelineEventKey 以命中 TimelineTab 的 selectedEventKey。
    revealSessionWorkspace();
    const selectedEventKey = target.eventId
      ? resolveTimelineSelection(events, {
          eventId: target.eventId,
          stepIds: [target.eventId],
        })
      : undefined;
    desktop.ensureExplorerTab(
      'timeline',
      selectedEventKey ? { selectedEventKey, focusRequest: Date.now() } : undefined
    );
    return;
  }
  if (target.view === 'artifact' && target.artifact?.type === 'artifact') {
    revealSessionWorkspace();
    desktop.openArtifactPreview(target.artifact.artifactId);
    return;
  }
  const path =
    target.view === 'file' && target.artifact?.type === 'file' ? target.artifact.path : undefined;
  const url =
    target.view === 'preview'
      ? (target.previewUrl ??
        (target.artifact?.type === 'preview' ? target.artifact.url : undefined))
      : undefined;
  const previewTarget = url ?? path;
  if (!previewTarget) return;
  // The main-process resolver also authorizes session scratch files without a project.
  revealSessionWorkspace();
  void desktop.openPreview(previewTarget);
}
