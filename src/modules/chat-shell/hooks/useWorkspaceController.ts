import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DetailPanelView } from '../../../entities/run';
import {
  DEFAULT_BOTTOM_WORKSPACE_STATE,
  normalizeWorkspaceState,
  uniqueWorkspaceViews,
  type WorkspaceContextFocus,
  type WorkspaceSessionState,
  type WorkspaceSlotState,
} from '../components/ChatShell.utils';
import {
  activateWorkspaceTab,
  closeWorkspaceTab,
  createWorkspacePanelState,
  ensureWorkspaceSingletonTab,
  openWorkspaceTab,
  openWorkspaceTabFromRequest,
  updateWorkspaceTab,
  type WorkspacePanelState,
  type WorkspaceOpenRequest,
  type WorkspaceTabInstance,
  type WorkspaceTabKind,
} from '../../../widgets/codex-shell';

interface UseWorkspaceControllerOptions {
  currentSessionId: string;
  preferredRightWorkspaceView: () => DetailPanelView | null;
}

interface WorkspaceToggleOptions {
  preferredView: DetailPanelView | null;
  sideChatPlacement: 'right' | 'bottom' | null;
}

function tabKindForView(view: DetailPanelView): WorkspaceTabKind {
  if (view === 'changes') return 'review';
  if (view === 'preview') return 'browser';
  return view;
}

function viewForTabKind(kind?: WorkspaceTabKind): DetailPanelView {
  if (kind === 'review') return 'changes';
  if (kind === 'browser') return 'preview';
  if (kind === 'artifact') return 'preview';
  if (kind === 'terminal') return 'terminal';
  return 'files';
}

function tabTitleForView(view: DetailPanelView) {
  if (view === 'changes') return 'Review';
  if (view === 'preview') return 'Web';
  if (view === 'terminal') return 'Terminal';
  return 'Files';
}

export function createDefaultRightPanelState() {
  return createWorkspacePanelState({
    isOpen: false,
    activeTabId: 'files',
    homeState: { isOpen: false },
    tabs: [
      {
        id: 'files',
        kind: 'files',
        title: 'Files',
        source: 'restored',
        closable: false,
        createdAt: 0,
        updatedAt: 0,
      },
    ],
  });
}

function openViewInPanel(
  panelState: WorkspacePanelState,
  view: DetailPanelView,
  options: {
    selectedChangeFile?: string;
    url?: string;
    source?: 'manual' | 'live-signal' | 'artifact';
  } = {}
) {
  const kind = tabKindForView(view);
  const source = options.source ?? 'manual';
  if (kind === 'browser' && options.url) {
    return openWorkspaceTabFromRequest(panelState, {
      kind,
      mode: 'ensure',
      title: options.url,
      props: { url: options.url },
      source,
    });
  }
  if (kind === 'browser') {
    return ensureWorkspaceSingletonTab(panelState, {
      id: 'browser',
      kind,
      title: tabTitleForView(view),
      props: {},
      source,
    });
  }
  if (kind === 'review') {
    return ensureWorkspaceSingletonTab(panelState, {
      kind,
      title: tabTitleForView(view),
      state: {
        scope: 'last-turn',
        selectedPath: options.selectedChangeFile ?? '',
      },
      source,
      live: source === 'live-signal',
    });
  }
  return ensureWorkspaceSingletonTab(panelState, {
    kind,
    title: tabTitleForView(view),
    source,
  });
}

function selectedChangeFileFromPanel(panelState: WorkspacePanelState, fallback = '') {
  const review = panelState.tabs.find((tab) => tab.kind === 'review');
  const state = review?.state;
  if (state && typeof state === 'object' && 'selectedPath' in state) {
    return String(state.selectedPath ?? '');
  }
  return fallback;
}

function slotStateFromPanel(
  panelState: WorkspacePanelState,
  previous?: Pick<WorkspaceSlotState, 'selectedChangeFile'>
): WorkspaceSlotState {
  const activeTab = panelState.tabs.find((tab) => tab.id === panelState.activeTabId);
  const view = viewForTabKind(activeTab?.kind);
  const openViews = uniqueWorkspaceViews(panelState.tabs.map((tab) => viewForTabKind(tab.kind)));
  return {
    isOpen: panelState.isOpen,
    view,
    selectedChangeFile: selectedChangeFileFromPanel(panelState, previous?.selectedChangeFile ?? ''),
    openViews,
    panelState,
  };
}

export function resolveWorkspaceToggleState(
  state: WorkspaceSlotState,
  { preferredView, sideChatPlacement }: WorkspaceToggleOptions
): WorkspaceSlotState {
  const normalized = {
    ...state,
    ...normalizeWorkspaceState({
      ...state,
      panelState: state.panelState ?? createWorkspacePanelState({}),
    }),
    isOpen: state.isOpen,
  };
  if (normalized.isOpen) {
    const panelState = { ...normalized.panelState, isOpen: false };
    return { ...slotStateFromPanel(panelState, normalized), isOpen: false };
  }

  const nextView =
    sideChatPlacement === 'right'
      ? normalized.view
      : normalized.panelState.tabs.length > 0
        ? normalized.view
        : preferredView;

  if (!nextView) {
    const panelState = { ...normalized.panelState, isOpen: true };
    return { ...slotStateFromPanel(panelState, normalized), isOpen: true };
  }

  const openedPanel = { ...openViewInPanel(normalized.panelState, nextView), isOpen: true };
  return slotStateFromPanel(openedPanel, normalized);
}

export function useWorkspaceController({
  currentSessionId,
  preferredRightWorkspaceView,
}: UseWorkspaceControllerOptions) {
  const [sideChatPlacement, setSideChatPlacement] = useState<'right' | 'bottom' | null>(null);
  const [rightPanelState, setRightPanelState] = useState<WorkspacePanelState>(
    createDefaultRightPanelState
  );
  const [bottomWorkspaceState, setBottomWorkspaceState] = useState<WorkspaceSlotState>(
    DEFAULT_BOTTOM_WORKSPACE_STATE
  );
  const [workspaceContextFocus, setWorkspaceContextFocus] = useState<
    WorkspaceContextFocus | undefined
  >();
  const [workspaceBySession, setWorkspaceBySession] = useState<
    Record<string, WorkspaceSessionState>
  >({});
  const workspaceBySessionRef = useRef(workspaceBySession);
  const [previewCreateRequestByPlacement, setPreviewCreateRequestByPlacement] = useState<
    Record<'right' | 'bottom', { nonce: number; url?: string }>
  >({
    right: { nonce: 0 },
    bottom: { nonce: 0 },
  });

  const rightWorkspaceState = useMemo(() => slotStateFromPanel(rightPanelState), [rightPanelState]);

  useEffect(() => {
    workspaceBySessionRef.current = workspaceBySession;
  }, [workspaceBySession]);

  useEffect(() => {
    if (!currentSessionId) return;
    const saved = normalizeWorkspaceState(workspaceBySessionRef.current[currentSessionId]);
    setRightPanelState(() => {
      if (!workspaceBySessionRef.current[currentSessionId]) {
        return createDefaultRightPanelState();
      }
      return { ...saved.panelState, isOpen: saved.panelState.isOpen };
    });
    setBottomWorkspaceState(DEFAULT_BOTTOM_WORKSPACE_STATE);
    setWorkspaceContextFocus(undefined);
    setSideChatPlacement(null);
  }, [currentSessionId]);

  const persistPanelState = useCallback(
    (panelState: WorkspacePanelState) => {
      if (!currentSessionId) return;
      setWorkspaceBySession((current) => {
        const existing = normalizeWorkspaceState(current[currentSessionId]);
        const slot = slotStateFromPanel(panelState, existing);
        const next = {
          ...current,
          [currentSessionId]: normalizeWorkspaceState({
            view: slot.view,
            selectedChangeFile: slot.selectedChangeFile,
            openViews: slot.openViews,
            panelState,
          }),
        };
        workspaceBySessionRef.current = next;
        return next;
      });
    },
    [currentSessionId]
  );

  const applyRightPanelState = useCallback(
    (updater: (state: WorkspacePanelState) => WorkspacePanelState) => {
      setRightPanelState((current) => {
        const next = updater(current);
        persistPanelState(next);
        return next;
      });
    },
    [persistPanelState]
  );

  const deleteWorkspaceSessionState = useCallback((sessionId: string) => {
    setWorkspaceBySession((current) => {
      const next = { ...current };
      delete next[sessionId];
      workspaceBySessionRef.current = next;
      return next;
    });
  }, []);

  const openRightWorkspaceView = useCallback(
    (
      view: DetailPanelView,
      options: { selectedChangeFile?: string; keepContextFocus?: boolean } = {}
    ) => {
      setSideChatPlacement((placement) => (placement === 'right' ? null : placement));
      if (!options.keepContextFocus) setWorkspaceContextFocus(undefined);
      applyRightPanelState((panelState) => openViewInPanel(panelState, view, options));
    },
    [applyRightPanelState]
  );

  const openWorkspaceRequest = useCallback(
    (request: WorkspaceOpenRequest, options: { keepContextFocus?: boolean } = {}) => {
      if (request.kind === 'progress') return;
      setSideChatPlacement((placement) => (placement === 'right' ? null : placement));
      if (!options.keepContextFocus) setWorkspaceContextFocus(undefined);
      applyRightPanelState((panelState) => openWorkspaceTabFromRequest(panelState, request));
    },
    [applyRightPanelState]
  );

  const closeRightWorkspaceView = useCallback(
    (view: DetailPanelView) => {
      applyRightPanelState((panelState) => {
        const kind = tabKindForView(view);
        const target = panelState.tabs.find((tab) => tab.kind === kind);
        return target ? closeWorkspaceTab(panelState, target.id) : panelState;
      });
    },
    [applyRightPanelState]
  );

  const openBottomWorkspaceView = useCallback(
    (view: DetailPanelView) => {
      openRightWorkspaceView(view);
    },
    [openRightWorkspaceView]
  );

  const closeBottomWorkspaceView = useCallback((view: DetailPanelView) => {
    setBottomWorkspaceState((prev) => {
      const openViews = prev.openViews.filter((item) => item !== view);
      return {
        ...prev,
        view: prev.view === view ? (openViews.at(-1) ?? prev.view) : prev.view,
        openViews,
      };
    });
  }, []);

  const openTerminalWorkspace = useCallback(
    (placement: 'right' | 'bottom') => {
      void placement;
      applyRightPanelState((panelState) =>
        ensureWorkspaceSingletonTab(panelState, {
          id: 'terminal',
          kind: 'terminal',
          title: 'Terminal',
          source: 'manual',
        })
      );
    },
    [applyRightPanelState]
  );

  const openTerminalTab = useCallback(
    (sessionId: string) => {
      applyRightPanelState((panelState) =>
        openWorkspaceTabFromRequest(panelState, {
          kind: 'terminal',
          mode: 'ensure',
          title: 'Terminal',
          props: { sessionId },
          source: 'manual',
        })
      );
    },
    [applyRightPanelState]
  );

  const createPreview = useCallback(
    (placement: 'right' | 'bottom', url?: string) => {
      void placement;
      applyRightPanelState((panelState) =>
        openWorkspaceTabFromRequest(panelState, {
          kind: 'browser',
          mode: url ? 'ensure' : 'open',
          title: url ?? 'Web',
          props: url ? { url } : {},
          source: url ? 'artifact' : 'manual',
        })
      );
      setPreviewCreateRequestByPlacement((current) => ({
        ...current,
        right: {
          nonce: current.right.nonce + 1,
          url,
        },
      }));
    },
    [applyRightPanelState]
  );

  const setRightWorkspaceView = useCallback(
    (view: DetailPanelView) => {
      setWorkspaceContextFocus(undefined);
      applyRightPanelState((panelState) => {
        const kind = tabKindForView(view);
        const existing = panelState.tabs.find((tab) => tab.kind === kind);
        return existing
          ? activateWorkspaceTab(panelState, existing.id)
          : openViewInPanel(panelState, view);
      });
    },
    [applyRightPanelState]
  );

  const activateRightWorkspaceTab = useCallback(
    (tabId: string) => {
      applyRightPanelState((panelState) => activateWorkspaceTab(panelState, tabId));
    },
    [applyRightPanelState]
  );

  const closeRightWorkspaceTab = useCallback(
    (tabId: string) => {
      applyRightPanelState((panelState) => closeWorkspaceTab(panelState, tabId));
    },
    [applyRightPanelState]
  );

  const updateRightWorkspaceTab = useCallback(
    (tabId: string, patch: Partial<Pick<WorkspaceTabInstance, 'title' | 'props' | 'state'>>) => {
      applyRightPanelState((panelState) => updateWorkspaceTab(panelState, tabId, patch));
    },
    [applyRightPanelState]
  );

  const setRightSelectedChangeFile = useCallback(
    (filePath: string) => {
      setWorkspaceContextFocus(undefined);
      applyRightPanelState((panelState) => {
        const review = panelState.tabs.find((tab) => tab.kind === 'review');
        if (!review) {
          return openViewInPanel(panelState, 'changes', { selectedChangeFile: filePath });
        }
        return updateWorkspaceTab(panelState, review.id, {
          state: {
            ...(typeof review.state === 'object' && review.state ? review.state : {}),
            selectedPath: filePath,
          },
        });
      });
    },
    [applyRightPanelState]
  );

  const setBottomWorkspaceView = useCallback((view: DetailPanelView) => {
    setBottomWorkspaceState((prev) => ({ ...prev, view }));
  }, []);

  const setBottomSelectedChangeFile = useCallback((filePath: string) => {
    setBottomWorkspaceState((prev) => ({ ...prev, selectedChangeFile: filePath }));
  }, []);

  const handleToggleWorkspace = useCallback(() => {
    const nextState = resolveWorkspaceToggleState(rightWorkspaceState, {
      preferredView: preferredRightWorkspaceView(),
      sideChatPlacement,
    });
    setRightPanelState(nextState.panelState);
    persistPanelState(nextState.panelState);
  }, [persistPanelState, preferredRightWorkspaceView, rightWorkspaceState, sideChatPlacement]);

  const handleToggleBottomWorkspace = useCallback(() => {
    handleToggleWorkspace();
  }, [handleToggleWorkspace]);

  const handleOpenSideChat = useCallback(
    (placement: 'right' | 'bottom' = 'right') => {
      const resolvedPlacement = placement === 'bottom' ? 'right' : placement;
      setSideChatPlacement(resolvedPlacement);
      setWorkspaceContextFocus(undefined);
      applyRightPanelState((panelState) =>
        ensureWorkspaceSingletonTab(panelState, {
          kind: 'side-chat',
          title: 'Side chat',
          source: 'manual',
        })
      );
    },
    [applyRightPanelState]
  );

  const handleCloseRightSurface = useCallback(() => {
    applyRightPanelState((state) => ({ ...state, isOpen: false }));
  }, [applyRightPanelState]);

  const handleCloseBottomSurface = useCallback(() => {
    setBottomWorkspaceState((state) => ({ ...state, isOpen: false }));
  }, []);

  const handleCloseRightSideChat = useCallback(() => {
    setSideChatPlacement((placement) => (placement === 'right' ? null : placement));
    applyRightPanelState((panelState) => {
      const tab = panelState.tabs.find((item) => item.kind === 'side-chat');
      return tab ? closeWorkspaceTab(panelState, tab.id) : { ...panelState, isOpen: true };
    });
  }, [applyRightPanelState]);

  const handleCloseBottomSideChat = useCallback(() => {
    setSideChatPlacement((placement) => (placement === 'bottom' ? null : placement));
    applyRightPanelState((state) => ({ ...state, isOpen: true }));
  }, [applyRightPanelState]);

  const openWorkspaceTabInstance = useCallback(
    (tab: WorkspaceTabInstance) => {
      applyRightPanelState((panelState) => openWorkspaceTab(panelState, tab));
    },
    [applyRightPanelState]
  );

  return {
    sideChatPlacement,
    rightWorkspaceState,
    rightPanelState,
    bottomWorkspaceState,
    workspaceContextFocus,
    setWorkspaceContextFocus,
    previewCreateRequestByPlacement,
    isRightPanelOpen: rightWorkspaceState.isOpen,
    isBottomWorkspaceVisible: bottomWorkspaceState.isOpen,
    openRightWorkspaceView,
    openWorkspaceRequest,
    closeRightWorkspaceView,
    openBottomWorkspaceView,
    closeBottomWorkspaceView,
    openTerminalWorkspace,
    openTerminalTab,
    createPreview,
    setRightWorkspaceView,
    activateRightWorkspaceTab,
    closeRightWorkspaceTab,
    updateRightWorkspaceTab,
    setRightSelectedChangeFile,
    setBottomWorkspaceView,
    setBottomSelectedChangeFile,
    handleToggleWorkspace,
    handleToggleBottomWorkspace,
    handleOpenSideChat,
    handleCloseRightSurface,
    handleCloseBottomSurface,
    handleCloseRightSideChat,
    handleCloseBottomSideChat,
    deleteWorkspaceSessionState,
    openWorkspaceTabInstance,
  };
}
