export type WorkspaceTabKind =
  | 'files'
  | 'review'
  | 'file'
  | 'browser'
  | 'artifact'
  | 'terminal'
  | 'side-chat'
  | 'mcp-app'
  | WorkspaceExplorerView;

export type WorkspaceExplorerView = 'context' | 'timeline';

export type WorkspaceTabSource = 'manual' | 'live-signal' | 'artifact' | 'restored' | 'run-step';

export type WorkspaceTabMode = 'open' | 'focus' | 'ensure';

export interface WorkspaceTabInstance<TProps = unknown, TState = unknown> {
  id: string;
  kind: WorkspaceTabKind;
  title: string;
  props?: TProps;
  state?: TState;
  source: WorkspaceTabSource;
  closable: boolean;
  pinned?: boolean;
  live?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface WorkspacePanelState {
  isOpen: boolean;
  activeTabId: string | null;
  tabs: WorkspaceTabInstance[];
  homeState: {
    isOpen: boolean;
  };
}

export interface WorkspaceOpenRequest<TProps = unknown, TState = unknown> {
  kind: WorkspaceTabKind | 'progress';
  mode?: WorkspaceTabMode;
  title?: string;
  props?: TProps;
  state?: TState;
  source: WorkspaceTabSource;
  id?: string;
  closable?: boolean;
  pinned?: boolean;
  live?: boolean;
}

export interface WorkspaceTabDraft<TProps = unknown, TState = unknown> {
  kind: WorkspaceTabKind;
  title?: string;
  props?: TProps;
  state?: TState;
  source: WorkspaceTabSource;
  id?: string;
  closable?: boolean;
  pinned?: boolean;
  live?: boolean;
}

const SINGLETON_TAB_KINDS = new Set<WorkspaceTabKind>([
  'files',
  'review',
  'side-chat',
  'context',
  'timeline',
]);

export function createWorkspacePanelState(
  overrides: Partial<WorkspacePanelState> = {}
): WorkspacePanelState {
  return {
    isOpen: overrides.isOpen ?? false,
    activeTabId: overrides.activeTabId ?? null,
    tabs: overrides.tabs ?? [],
    homeState: overrides.homeState ?? { isOpen: true },
  };
}

function now() {
  return Date.now();
}

function defaultTitle(kind: WorkspaceTabKind) {
  if (kind === 'review') return 'Review';
  if (kind === 'file') return 'File';
  if (kind === 'browser') return 'Web';
  if (kind === 'artifact') return 'Artifact';
  if (kind === 'terminal') return 'Terminal';
  if (kind === 'side-chat') return 'Side chat';
  if (kind === 'mcp-app') return 'App';
  if (kind === 'context') return 'Context';
  if (kind === 'timeline') return 'Timeline';
  return 'Files';
}

function createTab<TProps, TState>(
  draft: WorkspaceTabDraft<TProps, TState>
): WorkspaceTabInstance<TProps, TState> {
  const createdAt = now();
  return {
    id: draft.id ?? createWorkspaceTabId(draft.kind, draft.props),
    kind: draft.kind,
    title: draft.title ?? defaultTitle(draft.kind),
    props: draft.props,
    state: draft.state,
    source: draft.source,
    closable: draft.closable ?? draft.kind !== 'files',
    pinned: draft.pinned,
    live: draft.live,
    createdAt,
    updatedAt: createdAt,
  };
}

export function createWorkspaceTabId(kind: WorkspaceTabKind, props?: unknown) {
  if (SINGLETON_TAB_KINDS.has(kind)) return kind;
  if (kind === 'browser') {
    const url = props && typeof props === 'object' && 'url' in props ? String(props.url) : '';
    if (url) return `browser:${url}`;
  }
  if (kind === 'file') {
    const path = props && typeof props === 'object' && 'path' in props ? String(props.path) : '';
    if (path) return `file:${path}`;
  }
  if (kind === 'artifact') {
    const artifactId =
      props && typeof props === 'object' && 'artifactId' in props ? String(props.artifactId) : '';
    if (artifactId) return `artifact:${artifactId}`;
  }
  if (kind === 'terminal') {
    const sessionId =
      props && typeof props === 'object' && 'sessionId' in props ? String(props.sessionId) : '';
    if (sessionId) return `terminal:${sessionId}`;
  }
  return `${kind}:${now()}:${Math.random().toString(16).slice(2)}`;
}

export function openWorkspaceTab<TProps, TState>(
  state: WorkspacePanelState,
  draft: WorkspaceTabDraft<TProps, TState>
): WorkspacePanelState {
  const tab = createTab(draft);
  return {
    ...state,
    isOpen: true,
    activeTabId: tab.id,
    homeState: { isOpen: false },
    tabs: [...state.tabs, tab],
  };
}

export function ensureWorkspaceSingletonTab<TProps, TState>(
  state: WorkspacePanelState,
  draft: WorkspaceTabDraft<TProps, TState>
): WorkspacePanelState {
  const id = draft.id ?? createWorkspaceTabId(draft.kind, draft.props);
  const existing = state.tabs.find(
    (tab) => tab.id === id || (SINGLETON_TAB_KINDS.has(draft.kind) && tab.kind === draft.kind)
  );
  if (!existing) return openWorkspaceTab(state, { ...draft, id });
  return updateWorkspaceTab(
    {
      ...state,
      isOpen: true,
      activeTabId: existing.id,
      homeState: { isOpen: false },
    },
    existing.id,
    {
      title: draft.title ?? existing.title,
      props: draft.props ?? existing.props,
      state: draft.state ?? existing.state,
      source: draft.source,
      live: draft.live ?? existing.live,
      pinned: draft.pinned ?? existing.pinned,
    }
  );
}

export function activateWorkspaceTab(
  state: WorkspacePanelState,
  tabId: string
): WorkspacePanelState {
  if (!state.tabs.some((tab) => tab.id === tabId)) return state;
  return {
    ...state,
    isOpen: true,
    activeTabId: tabId,
    homeState: { isOpen: false },
  };
}

export function closeWorkspaceTab(state: WorkspacePanelState, tabId: string): WorkspacePanelState {
  const index = state.tabs.findIndex((tab) => tab.id === tabId);
  if (index < 0) return state;
  const tabs = state.tabs.filter((tab) => tab.id !== tabId);
  if (state.activeTabId !== tabId) return { ...state, tabs };
  const nextActive = tabs[index]?.id ?? tabs[index - 1]?.id ?? null;
  return {
    ...state,
    tabs,
    activeTabId: nextActive,
    isOpen: true,
    homeState: { isOpen: nextActive === null },
  };
}

export function updateWorkspaceTab(
  state: WorkspacePanelState,
  tabId: string,
  patch: Partial<Omit<WorkspaceTabInstance, 'id' | 'kind' | 'createdAt'>>
): WorkspacePanelState {
  return {
    ...state,
    tabs: state.tabs.map((tab) =>
      tab.id === tabId
        ? {
            ...tab,
            ...patch,
            updatedAt: now(),
          }
        : tab
    ),
  };
}

export function openWorkspaceTabFromRequest<TProps, TState>(
  state: WorkspacePanelState,
  request: WorkspaceOpenRequest<TProps, TState>
): WorkspacePanelState {
  if (request.kind === 'progress') return state;
  const mode = request.mode ?? 'open';
  const id = request.id ?? createWorkspaceTabId(request.kind, request.props);
  const existing = state.tabs.find((tab) => tab.id === id);
  if (mode === 'focus') return existing ? activateWorkspaceTab(state, existing.id) : state;
  if (mode === 'ensure' || SINGLETON_TAB_KINDS.has(request.kind)) {
    return ensureWorkspaceSingletonTab(state, {
      kind: request.kind,
      id,
      title: request.title,
      props: request.props,
      state: request.state,
      source: request.source,
      closable: request.closable,
      pinned: request.pinned,
      live: request.live,
    });
  }
  return openWorkspaceTab(state, {
    kind: request.kind,
    id,
    title: request.title,
    props: request.props,
    state: request.state,
    source: request.source,
    closable: request.closable,
    pinned: request.pinned,
    live: request.live,
  });
}

export function activeWorkspaceTab(state: WorkspacePanelState) {
  return state.tabs.find((tab) => tab.id === state.activeTabId) ?? null;
}
