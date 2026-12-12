import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';
import type { ChatSession } from '../../../entities/session';
import type { AppSettings } from '../../../shared/types/app-settings';
import type {
  SummaryBrowserTab,
  SummaryCreatedTask,
  SummarySideChatTab,
} from '../../../widgets/codex-shell';
import { readSideChatCloseSkipConfirm } from '../../../widgets/side-chat';
import { useArtifactsForSession } from '../../../stores/useArtifactRegistry';
import { useTerminalSessions } from '../../chat-shell';
import { useOriaCoreWorkspaceAddMenu } from '../components/OriaCoreWorkspaceTabStrip';
import { useOriaCoreFileTabCloseGuard } from './useOriaCoreFileTabCloseGuard';
import { oriaCoreInvalidationBus } from '../model/oriaCoreInvalidationBus';
import type { OriaCoreSidePanelAddKind } from '../components/NewTabPage';
import {
  ensureOriaCoreWorkspaceSingletonTab,
  openOriaCoreNewTab,
  oriaCoreDefaultTabTitle,
  oriaCoreWorkspaceTopologyUpdate,
  reorderOriaCoreWorkspaceTabs,
  togglePinOriaCoreWorkspaceTab,
  type OriaCoreWorkspaceTab,
} from '../model/oria-core-workspace-topology';
import type { useOriaCoreChat } from './useOriaCoreChat';
import type { useOriaCoreDesktopSurface } from './useOriaCoreDesktopSurface';
import type { oriaCoreProjectTerminalWorkspace, useOriaCoreProjects } from './useOriaCoreProjects';
import {
  completedOriaCoreProcessIds,
  focusOriaCoreWorkspaceProcess,
} from '../model/oriaCoreWorkbenchNavigation';
import {
  TERMINAL_COMMAND_EVENT,
  discardPendingTerminalCommand,
  isTerminalCommandForSession,
  type TerminalCommandDetail,
} from '../../../shared/events/workbenchEvents';

interface OriaCoreWorkspacePanelOptions {
  desktop: ReturnType<typeof useOriaCoreDesktopSurface>;
  projectsController: ReturnType<typeof useOriaCoreProjects>;
  projectTerminalWorkspace: ReturnType<typeof oriaCoreProjectTerminalWorkspace> | null;
  activeSession: ChatSession | undefined;
  sessionOwnershipPending?: boolean;
  projection: ReturnType<typeof useOriaCoreChat>['projection'];
  sidebarAutomations: (SummaryCreatedTask & { threadId: string })[];
  closeRightPanel: () => void;
  setPendingSideChatCloseTabId: Dispatch<SetStateAction<string | null>>;
  settings: Pick<AppSettings, 'language'>;
  setIsRightPanelOpen: Dispatch<SetStateAction<boolean>>;
  isRightPanelOpen?: boolean;
}

function isWorkspaceShortcutEditor(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest('input, textarea')) return true;
  const editable = target
    .closest('[contenteditable]')
    ?.getAttribute('contenteditable')
    ?.toLowerCase();
  return editable === '' || editable === 'true' || editable === 'plaintext-only';
}

export function useOriaCoreWorkspacePanel({
  desktop,
  projectsController,
  projectTerminalWorkspace,
  activeSession,
  sessionOwnershipPending = false,
  projection,
  sidebarAutomations,
  closeRightPanel,
  setPendingSideChatCloseTabId,
  settings,
  setIsRightPanelOpen,
  isRightPanelOpen,
}: OriaCoreWorkspacePanelOptions) {
  // Project-terminal panes are session-less: the strip renders a synthetic
  // terminal tab while the target is set, and the topology is only touched
  // when a real session owns the panel.
  const projectTerminalTab = useMemo<OriaCoreWorkspaceTab | null>(() => {
    if (!projectTerminalWorkspace) return null;
    return {
      id: 'terminal',
      kind: 'terminal',
      title: oriaCoreDefaultTabTitle('terminal'),
      props: undefined,
      state: undefined,
      source: 'manual',
      closable: true,
      pinned: false,
      createdAt: 0,
      updatedAt: 0,
    };
  }, [projectTerminalWorkspace]);
  // projectTerminal 收窄态：合成 terminal tab 专用；否则走全量桌面拓扑。
  // 独立 useMemo 稳定引用（desktop.tabs 自身为 memo 产物），避免下游
  // useMemo（summaryBrowserTabs 等）每次渲染收到新数组而重算。
  const workspaceTabs = useMemo<OriaCoreWorkspaceTab[]>(
    () => (projectTerminalTab ? [projectTerminalTab] : desktop.tabs),
    [projectTerminalTab, desktop.tabs]
  );
  const workspaceActiveTabId = projectTerminalTab ? 'terminal' : desktop.activeTabId;
  const workspaceSessionId = activeSession?.id ?? 'oria-core-project-terminal';

  const initializedTopologyRef = useRef(false);
  const previousTopologyRef = useRef({
    sessionId: workspaceSessionId,
    tabCount: workspaceTabs.length,
  });
  // Derive visibility from committed topology transitions rather than blocking
  // explicit user toggles when a session currently has 0 open tabs.
  useLayoutEffect(() => {
    const initialized = initializedTopologyRef.current;
    initializedTopologyRef.current = true;
    const previous = previousTopologyRef.current;
    previousTopologyRef.current = { sessionId: workspaceSessionId, tabCount: workspaceTabs.length };
    if (
      !projectTerminalWorkspace &&
      workspaceTabs.length === 0 &&
      (!initialized || previous.sessionId !== workspaceSessionId || previous.tabCount > 0)
    ) {
      closeRightPanel();
    } else if (
      !projectTerminalWorkspace &&
      previous.sessionId === workspaceSessionId &&
      previous.tabCount === 0 &&
      workspaceTabs.length > 0
    ) {
      // URL/file resolution can finish after the empty panel was collapsed.
      setIsRightPanelOpen(true);
    }
  }, [
    workspaceTabs.length,
    workspaceSessionId,
    projectTerminalWorkspace,
    closeRightPanel,
    setIsRightPanelOpen,
  ]);

  const workspaceScope = JSON.stringify([activeSession?.id, activeSession?.workspaceRoot]);
  const currentWorkspace = useRef({ sessionId: workspaceSessionId, scope: workspaceScope });
  currentWorkspace.current = { sessionId: workspaceSessionId, scope: workspaceScope };
  const workspaceReadGeneration = useRef(0);
  const [changeCount, setChangeCount] = useState<{ scope: string; count: number } | null>(null);
  const [workspaceMutationVersion, setWorkspaceMutationVersion] = useState(0);
  const workspaceChangedFileCount = changeCount?.scope === workspaceScope ? changeCount.count : 0;
  const reportWorkspaceChangesCount = useCallback((sessionId: string, count: number) => {
    // The always-mounted hook owns the live snapshot. A mounted tab can finish an
    // older read after a bus refresh, so only accept its report as an IPC fallback.
    if (
      typeof window.electronAPI?.oriaCore?.readWorkspaceChanges === 'function' ||
      currentWorkspace.current.sessionId !== sessionId
    )
      return;
    const scope = currentWorkspace.current.scope;
    setChangeCount((previous) =>
      previous?.scope === scope && previous.count === count ? previous : { scope, count }
    );
  }, []);
  useEffect(() => {
    let cancelled = false;
    const sessionId = activeSession?.id;
    const refreshChanges = async () => {
      const generation = ++workspaceReadGeneration.current;
      const readChanges = window.electronAPI?.oriaCore?.readWorkspaceChanges;
      if (!sessionId || sessionOwnershipPending || !readChanges) return;
      const publish = (count: number) => {
        if (
          cancelled ||
          generation !== workspaceReadGeneration.current ||
          currentWorkspace.current.scope !== workspaceScope
        )
          return;
        setChangeCount({ scope: workspaceScope, count });
      };
      try {
        const changes = await readChanges(sessionId);
        publish(changes?.changedFiles?.length ?? 0);
      } catch {
        publish(0);
      }
    };
    void refreshChanges();
    const unsubscribe = oriaCoreInvalidationBus.subscribe(['workspace'], () => {
      setWorkspaceMutationVersion((version) => version + 1);
      void refreshChanges();
    });
    return () => {
      cancelled = true;
      workspaceReadGeneration.current += 1;
      unsubscribe();
    };
  }, [activeSession?.id, sessionOwnershipPending, workspaceScope]);
  // 头行右槽 tab 条 add 菜单/产物（勘误 2026-08-25）——hooks 必须位于 1916
  // OriaEngineRepair 早退之前，否则暂停态渲染 hook 数不一致。
  const headerWorkspaceTabStripAddMenu = useOriaCoreWorkspaceAddMenu();
  const workspaceSessionArtifacts = useArtifactsForSession(workspaceSessionId);
  const summaryBrowserTabs = useMemo<SummaryBrowserTab[]>(
    () =>
      (workspaceTabs ?? [])
        .filter((tab) => tab.kind === 'preview')
        .map((tab) => ({
          id: tab.id,
          title: tab.title,
          url:
            tab.props &&
            typeof tab.props === 'object' &&
            typeof (tab.props as { url?: unknown }).url === 'string'
              ? (tab.props as { url: string }).url
              : undefined,
        })),
    [workspaceTabs]
  );
  // 摘要面板侧边聊天分区（Codex sideChats 同位）：workspace side-chat tab 投影。
  // 读 desktop.tabs 而非 workspaceTabs：projectTerminal 收窄态只含 terminal tab，
  // side-chat 过滤结果与全量拓扑一致。
  const summarySideChats = useMemo<SummarySideChatTab[]>(
    () =>
      (desktop.tabs ?? [])
        .filter((tab) => tab.kind === 'side-chat')
        .map((tab) => ({ id: tab.id, title: tab.title })),
    [desktop.tabs]
  );
  // 摘要面板已创建的任务分区（Codex createdTasks 同位）：仅当前会话绑定的自动化。
  const summaryCreatedTasks = useMemo<SummaryCreatedTask[]>(
    () =>
      projection.activeSessionId
        ? sidebarAutomations
            .filter((item) => item.threadId === projection.activeSessionId)
            .map((item) => ({
              id: item.id,
              name: item.name,
              schedule: item.schedule,
              status: item.status,
            }))
        : [],
    [sidebarAutomations, projection.activeSessionId]
  );
  const {
    activateTab: desktopActivateTab,
    closeTab: desktopCloseTab,
    renameTab: desktopRenameTab,
    selectView: desktopSelectView,
    ensurePreviewTab: desktopEnsurePreviewTab,
    ensureFilePreviewTab: desktopEnsureFilePreviewTab,
    ensureSideChatTab: desktopEnsureSideChatTab,
    updateTabState: desktopUpdateTabState,
  } = desktop;
  const openNewTab = useCallback(() => {
    if (!projection.activeSessionId) return;
    if (!isRightPanelOpen) setIsRightPanelOpen(true);
    if (desktop.activeTabId === 'new-tab') {
      window.dispatchEvent(new Event('oria-core:focus-new-tab-omnibox'));
      return;
    }
    desktopUpdateTabState('new-tab', oriaCoreWorkspaceTopologyUpdate(openOriaCoreNewTab));
  }, [
    desktop.activeTabId,
    desktopUpdateTabState,
    isRightPanelOpen,
    projection.activeSessionId,
    setIsRightPanelOpen,
  ]);
  const { dirtyFileTabIds, requestCloseFileTabs, fileCloseConfirmation } =
    useOriaCoreFileTabCloseGuard({
      sessionId: workspaceSessionId,
      workspaceRoot: activeSession?.workspaceRoot,
      previews: desktop.state.previewTabs,
      language: settings.language === 'zh' ? 'zh' : 'en',
      closeTab: desktopCloseTab,
    });
  const activateWorkspaceTab = useCallback(
    (tabId: string) => {
      if (projectsController.projectTerminalTarget) {
        if (tabId !== 'terminal') {
          projectsController.clearProjectTerminalTarget();
          desktopActivateTab(tabId);
        }
        return;
      }
      desktopActivateTab(tabId);
    },
    [desktopActivateTab, projectsController]
  );
  useEffect(() => {
    if (!isRightPanelOpen || workspaceTabs.length === 0) return;

    const switchTab = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        !(event.metaKey || event.ctrlKey)
      ) {
        return;
      }
      if (
        isWorkspaceShortcutEditor(event.composedPath()[0] ?? event.target) ||
        isWorkspaceShortcutEditor(document.activeElement)
      ) {
        return;
      }

      let tab: OriaCoreWorkspaceTab | undefined;
      if (!event.shiftKey && /^[1-9]$/.test(event.key)) {
        tab = workspaceTabs[event.key === '9' ? workspaceTabs.length - 1 : Number(event.key) - 1];
      } else if (event.shiftKey) {
        const previous = event.code === 'BracketLeft' || event.key === '[' || event.key === '{';
        const next = event.code === 'BracketRight' || event.key === ']' || event.key === '}';
        if (!previous && !next) return;
        const activeIndex = workspaceTabs.findIndex((entry) => entry.id === workspaceActiveTabId);
        const offset = previous ? -1 : 1;
        if (activeIndex < 0) {
          tab = previous ? workspaceTabs.at(-1) : workspaceTabs[0];
        } else {
          tab = workspaceTabs[(activeIndex + offset + workspaceTabs.length) % workspaceTabs.length];
        }
      }
      if (!tab) return;
      event.preventDefault();
      activateWorkspaceTab(tab.id);
    };

    window.addEventListener('keydown', switchTab);
    return () => window.removeEventListener('keydown', switchTab);
  }, [activateWorkspaceTab, isRightPanelOpen, workspaceActiveTabId, workspaceTabs]);

  const reorderTabs = useCallback(
    (fromId: string, toId: string) => {
      if (projectTerminalTab) return;
      desktopUpdateTabState(
        fromId,
        oriaCoreWorkspaceTopologyUpdate((state) =>
          reorderOriaCoreWorkspaceTabs(state, fromId, toId)
        )
      );
    },
    [desktopUpdateTabState, projectTerminalTab]
  );
  const togglePinTab = useCallback(
    (tabId: string) => {
      if (projectTerminalTab) return;
      desktopUpdateTabState(
        tabId,
        oriaCoreWorkspaceTopologyUpdate((state) => togglePinOriaCoreWorkspaceTab(state, tabId))
      );
    },
    [desktopUpdateTabState, projectTerminalTab]
  );
  const requestCloseWorkspaceTab = useCallback(
    (tabId: string) => {
      if (projectsController.projectTerminalTarget) {
        if (tabId === 'terminal') {
          projectsController.clearProjectTerminalTarget();
          if (!activeSession) closeRightPanel();
        }
        return;
      }
      // 侧边聊天关闭确认门（openSideChat 契约 §2.3）：Codex `closeConfirmation.*`
      // 5 键；「不再询问」勾选后跳过弹窗。其余 tab 关闭不经此门。
      const tab = desktop.tabs.find((entry) => entry.id === tabId);
      if (tab?.kind === 'side-chat' && !readSideChatCloseSkipConfirm()) {
        setPendingSideChatCloseTabId(tabId);
        return;
      }
      requestCloseFileTabs([tabId]);
    },
    [
      activeSession,
      closeRightPanel,
      desktop.tabs,
      requestCloseFileTabs,
      projectsController,
      setPendingSideChatCloseTabId,
    ]
  );
  const closeWorkspaceTab = useMemo(
    () =>
      Object.assign((tabId: string) => requestCloseWorkspaceTab(tabId), {
        tabManager: projectTerminalTab ? undefined : { reorderTabs, togglePinTab, openNewTab },
      }),
    [openNewTab, projectTerminalTab, reorderTabs, requestCloseWorkspaceTab, togglePinTab]
  );
  // G5 右键菜单批量关闭（2026-08-27 补批，codex.tabs.contextMenu.*）：
  // side-chat 跳过（批量关闭禁止绕确认门——门只走单关路径）；不可关闭 tab 跳过。
  const closeOtherWorkspaceTabs = useCallback(
    (keepTabId: string) => {
      requestCloseFileTabs(
        desktop.tabs
          .filter(
            (tab) => tab.id !== keepTabId && tab.kind !== 'side-chat' && tab.closable && !tab.pinned
          )
          .map((tab) => tab.id)
      );
    },
    [desktop.tabs, requestCloseFileTabs]
  );
  const closeWorkspaceTabsToRight = useCallback(
    (anchorTabId: string) => {
      const anchorIndex = desktop.tabs.findIndex((tab) => tab.id === anchorTabId);
      if (anchorIndex < 0) return;
      requestCloseFileTabs(
        desktop.tabs
          .slice(anchorIndex + 1)
          .filter((tab) => tab.kind !== 'side-chat' && tab.closable && !tab.pinned)
          .map((tab) => tab.id)
      );
    },
    [desktop.tabs, requestCloseFileTabs]
  );
  const renameWorkspaceTab = useCallback(
    (tabId: string, title: string) => {
      // 项目终端 tab 为派生态（title 来自活动终端），重命名不适用——不假绑定。
      if (projectsController.projectTerminalTarget && tabId === 'terminal') return;
      desktopRenameTab(tabId, title);
    },
    [desktopRenameTab, projectsController]
  );
  const terminalWorkspaceReady = Boolean(projectTerminalWorkspace || desktop.workspaceReady);
  const terminalSessions = useTerminalSessions(
    terminalWorkspaceReady
      ? (projectTerminalWorkspace?.cwd ?? activeSession?.workspaceRoot)
      : undefined,
    {
      scope: terminalWorkspaceReady
        ? (projectTerminalWorkspace?.terminalScope ??
          (activeSession ? { kind: 'session', sessionId: activeSession.id } : undefined))
        : undefined,
    }
  );
  const completedProcessIds = useMemo(
    () =>
      new Set([
        ...completedOriaCoreProcessIds(projection.messages ?? []),
        ...(projection.processLifecycle?.sessionId === projection.activeSessionId
          ? projection.processLifecycle.completedProcessIds
          : []),
      ]),
    [projection.activeSessionId, projection.messages, projection.processLifecycle]
  );
  const summaryProcesses = useMemo(
    () => [
      ...terminalSessions.sessions.map((terminal) => ({
        id: terminal.id,
        name:
          terminal.name ||
          terminal.cwd?.split(/[\\/]/).filter(Boolean).pop() ||
          (settings.language === 'zh' ? '终端' : 'Terminal'),
        cwd: terminal.cwd,
        status: terminal.status,
        lineCount: terminal.lines.length,
      })),
      ...(desktop.agentTerminals ?? []).map((terminal) => ({
        id: `agent:${terminal.processId}`,
        name: `Agent · ${terminal.processId}`,
        cwd: activeSession?.workspaceRoot,
        status: completedProcessIds.has(terminal.processId)
          ? ('exited' as const)
          : ('running' as const),
        lineCount: terminal.chunks.length,
      })),
    ],
    [
      activeSession?.workspaceRoot,
      completedProcessIds,
      desktop.agentTerminals,
      settings.language,
      terminalSessions.sessions,
    ]
  );
  const runningProcesses = summaryProcesses.filter(
    (process) =>
      Boolean(activeSession) &&
      process.status === 'running' &&
      (!projectTerminalWorkspace || process.id.startsWith('agent:'))
  );
  const openWorkspaceProcess = useCallback(
    (processId: string) => {
      focusOriaCoreWorkspaceProcess(processId, {
        interactiveTerminalIds: terminalSessions.sessions.map((terminal) => terminal.id),
        agentProcessIds: desktop.agentTerminals.map((terminal) => terminal.processId),
        selectInteractiveTerminal: terminalSessions.setActiveSessionId,
        selectTerminal: desktop.selectTerminal,
        openTerminal: () => {
          setIsRightPanelOpen(true);
          desktopSelectView('terminal');
        },
      });
    },
    [
      desktop.agentTerminals,
      desktop.selectTerminal,
      desktopSelectView,
      setIsRightPanelOpen,
      terminalSessions,
    ]
  );
  // Foreground tool opens share the topology's New Tab replacement path.
  const openSidePanelTab = useCallback(
    (kind: OriaCoreSidePanelAddKind | 'ssh') => {
      if (projectsController.projectTerminalTarget) {
        projectsController.clearProjectTerminalTarget();
      }
      setIsRightPanelOpen(true);
      if (kind === 'files') {
        desktopSelectView('files');
      } else if (kind === 'changes') {
        desktopSelectView('changes');
      } else if (kind === 'terminal') {
        desktopSelectView('terminal');
      } else if (kind === 'preview') {
        desktopEnsureFilePreviewTab();
      } else if (kind === 'browser') {
        desktopEnsurePreviewTab();
      } else if (kind === 'side-chat') {
        desktopEnsureSideChatTab();
      } else if (kind === 'plan') {
        desktopUpdateTabState(
          'plan',
          oriaCoreWorkspaceTopologyUpdate((state) =>
            ensureOriaCoreWorkspaceSingletonTab(state, { kind: 'plan' })
          )
        );
      } else if (kind === 'ssh') {
        desktopUpdateTabState(
          'ssh',
          oriaCoreWorkspaceTopologyUpdate((state) =>
            ensureOriaCoreWorkspaceSingletonTab(state, { kind: 'ssh' })
          )
        );
      }
    },
    [
      desktopEnsurePreviewTab,
      desktopEnsureFilePreviewTab,
      desktopEnsureSideChatTab,
      desktopSelectView,
      desktopUpdateTabState,
      projectsController,
      setIsRightPanelOpen,
    ]
  );
  useEffect(() => {
    const handleTerminalCommand = (event: Event) => {
      const detail = (event as CustomEvent<TerminalCommandDetail>).detail;
      const activeSessionId = projection.activeSessionId;
      if (!activeSessionId || !isTerminalCommandForSession(detail, activeSessionId)) {
        if (typeof detail?.sessionId === 'string') discardPendingTerminalCommand(detail.sessionId);
        return;
      }
      openSidePanelTab('terminal');
    };
    window.addEventListener(TERMINAL_COMMAND_EVENT, handleTerminalCommand);
    return () => window.removeEventListener(TERMINAL_COMMAND_EVENT, handleTerminalCommand);
  }, [openSidePanelTab, projection.activeSessionId]);
  return {
    workspaceTabs,
    dirtyFileTabIds,
    fileCloseConfirmation,
    workspaceActiveTabId,
    workspaceSessionId,
    workspaceChangedFileCount,
    workspaceMutationVersion,
    reportWorkspaceChangesCount,
    headerWorkspaceTabStripAddMenu,
    workspaceSessionArtifacts,
    summaryBrowserTabs,
    summarySideChats,
    summaryCreatedTasks,
    desktopCloseTab,
    desktopUpdateTabState,
    activateWorkspaceTab,
    reorderTabs,
    togglePinTab,
    closeWorkspaceTab,
    closeOtherWorkspaceTabs,
    closeWorkspaceTabsToRight,
    renameWorkspaceTab,
    terminalSessions,
    summaryProcesses,
    runningProcesses,
    openWorkspaceProcess,
    openNewTab,
    openSidePanelTab,
  };
}
