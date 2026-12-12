import {
  activateWorkspaceTab,
  closeWorkspaceTab,
  ensureWorkspaceSingletonTab,
  openWorkspaceTab,
  updateWorkspaceTab,
  type WorkspacePanelState,
  type WorkspaceTabDraft,
  type WorkspaceTabKind,
  type WorkspaceTabSource,
} from '../../../widgets/codex-shell';

/**
 * Oria Core right-panel tab strip model, Codex-aligned. Codex opens the side
 * panel with **zero** preset tabs (`ieo({ allowEmpty: !0 })` → the empty
 * state, `+` hidden at `tabs.length === 0`); tabs are created by the
 * launcher / quick actions / shortcuts, and the strip state is persisted per
 * session with tab order, selection, and metadata that rehydrate
 * on reopen (Codex `Q1s` manual-restore semantics).
 *
 * Deferred Codex kinds (not in the first wave): 'review' | 'browser'.
 */
export type OriaCoreWorkspaceTabKind =
  | 'new-tab'
  | 'files'
  | 'changes'
  | 'terminal'
  | 'preview'
  | 'plan'
  | 'side-chat'
  | 'context'
  | 'timeline'
  | 'ssh';

export const ORIA_CORE_WORKSPACE_TAB_KINDS: readonly OriaCoreWorkspaceTabKind[] = [
  'new-tab',
  'files',
  'changes',
  'terminal',
  'preview',
  'plan',
  'side-chat',
  'context',
  'timeline',
  'ssh',
];

const ORIA_CORE_SINGLETON_TAB_KINDS = new Set<OriaCoreWorkspaceTabKind>([
  'new-tab',
  'files',
  'changes',
  'plan',
  'side-chat',
  'context',
  'timeline',
  'ssh',
]);

export function isOriaCoreSingletonTabKind(kind: OriaCoreWorkspaceTabKind): boolean {
  return ORIA_CORE_SINGLETON_TAB_KINDS.has(kind);
}

/**
 * Oria Core tab instance. Deliberately NOT an `extends` of `WorkspaceTabInstance`:
 * the codex engine kinds (a closed mirror union) do not include chat/changes/
 * preview/plan/subagents, so the hermes kinds are kept hermetic and cast to
 * the codex shape at the reuse boundary.
 */
export interface OriaCoreWorkspaceTab {
  id: string;
  kind: OriaCoreWorkspaceTabKind;
  title: string;
  props?: unknown;
  state?: unknown;
  source: WorkspaceTabSource;
  closable: boolean;
  pinned?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface OriaCoreWorkspacePanelState {
  isOpen: boolean;
  activeTabId: string | null;
  tabs: OriaCoreWorkspaceTab[];
  homeState: { isOpen: boolean };
}

type StoredOriaCoreWorkspaceTab = Pick<
  OriaCoreWorkspaceTab,
  'id' | 'kind' | 'title' | 'pinned' | 'props' | 'state' | 'closable'
>;

export interface OriaCoreWorkspaceRightPanelTopology {
  tabIds: string[];
  activeTabId: string | null;
  tabs?: StoredOriaCoreWorkspaceTab[];
}

export interface OriaCoreWorkspaceTopology {
  right: OriaCoreWorkspaceRightPanelTopology;
}

export interface OriaCoreWorkspaceTabDraft {
  kind: OriaCoreWorkspaceTabKind;
  id?: string;
  title?: string;
  props?: Record<string, unknown>;
  state?: Record<string, unknown>;
  source?: WorkspaceTabSource;
  closable?: boolean;
  pinned?: boolean;
}

export const ORIA_CORE_WORKSPACE_TOPOLOGY_STORAGE_KEY = 'new-cc:workspace-topology:v1';
export const ORIA_CORE_RIGHT_PANEL_WIDTH_STORAGE_KEY = 'new-cc:right-panel-width-ratio:v2';
export const ORIA_CORE_RIGHT_PANEL_OPEN_STORAGE_KEY = 'new-cc:right-panel-open:v1';
export const ORIA_CORE_RIGHT_PANEL_DEFAULT_WIDTH = 640;
export const ORIA_CORE_RIGHT_PANEL_MIN_WIDTH = 360;
export const ORIA_CORE_RIGHT_PANEL_MAX_WIDTH = 920;
export const ORIA_CORE_CHAT_MIN_WIDTH = 420;
export const ORIA_CORE_CLOSE_THRESHOLD = 240;
/** Codex caps the panel at `min(640, viewport-500)`; Oria mirrors at 640. */
export const ORIA_CORE_RIGHT_PANEL_VIEWPORT_CHAT_RESERVE = 500;
const TOPOLOGY_RECORD_CAP = 40;

export interface OriaCoreWorkspaceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function oriaCoreDefaultTabTitle(
  kind: OriaCoreWorkspaceTabKind,
  language: 'en' | 'zh' = 'en'
): string {
  switch (kind) {
    case 'new-tab':
      return language === 'zh' ? '新标签页' : 'New Tab';
    case 'files':
      return 'Files';
    case 'changes':
      return 'Review'; // R1：thread.sidePanel.diffTab defaultMessage
    case 'terminal':
      return 'Terminal';
    case 'preview':
      return 'New tab'; // R1：thread.sidePanel.emptyBrowserTab defaultMessage
    case 'plan':
      return 'Plan';
    case 'side-chat':
      return 'Side Chat';
    case 'context':
      return 'Context';
    case 'timeline':
      return 'Timeline';
    case 'ssh':
      return language === 'zh' ? 'SSH 远程' : 'SSH';
  }
}

/** Separate file-preview launcher while preserving the persisted preview/browser schema. */
export const ORIA_CORE_FILE_PREVIEW_TAB_ID = 'preview:file';

export function oriaCoreWorkspaceLauncherKind(
  tab: OriaCoreWorkspaceTab | null | undefined
): 'files' | 'preview' | 'changes' | 'terminal' | 'browser' | undefined {
  if (!tab) return undefined;
  if (tab.kind === 'preview') {
    return tab.id === ORIA_CORE_FILE_PREVIEW_TAB_ID ||
      tab.id.startsWith('file:') ||
      tab.id.startsWith('artifact:')
      ? 'preview'
      : 'browser';
  }
  if (tab.kind === 'files' || tab.kind === 'changes' || tab.kind === 'terminal') return tab.kind;
  return undefined;
}

export function ensureOriaCoreFilePreviewTab(
  state: OriaCoreWorkspacePanelState
): OriaCoreWorkspacePanelState {
  return ensureOriaCoreWorkspaceSingletonTab(state, {
    id: ORIA_CORE_FILE_PREVIEW_TAB_ID,
    kind: 'preview',
    title: 'Preview',
    source: 'manual',
  });
}

export function createOriaCoreWorkspaceTabId(
  kind: OriaCoreWorkspaceTabKind,
  props?: Record<string, unknown>
): string {
  if (ORIA_CORE_SINGLETON_TAB_KINDS.has(kind)) return kind;
  if (kind === 'terminal') {
    const sessionId = props && 'sessionId' in props ? String(props.sessionId) : '';
    if (sessionId) return `terminal:${sessionId}`;
  }
  if (kind === 'preview') {
    if (props && typeof props.url === 'string' && props.url) return `url:${props.url}`;
    if (props && typeof props.artifactId === 'string' && props.artifactId) {
      return `artifact:${props.artifactId}`;
    }
    if (props && typeof props.path === 'string' && props.path) return `file:${props.path}`;
  }
  return `${kind}:${Date.now()}:${Math.random().toString(16).slice(2)}`;
}

export function oriaCoreWorkspaceTabKindFromId(id: string): OriaCoreWorkspaceTabKind | null {
  if (ORIA_CORE_SINGLETON_TAB_KINDS.has(id as OriaCoreWorkspaceTabKind)) {
    return id as OriaCoreWorkspaceTabKind;
  }
  // The legacy-chat-first defaults use the bare kind name as the singleton
  // id for terminal and preview; the prefixed forms below are the
  // multi-instance ids (agent terminals, preview tabs).
  if (id === 'terminal') return 'terminal';
  if (id === 'preview') return 'preview';
  if (id === ORIA_CORE_FILE_PREVIEW_TAB_ID) return 'preview';
  if (id.startsWith('preview:')) return 'preview';
  if (id.startsWith('terminal:')) return 'terminal';
  if (id.startsWith('url:') || id.startsWith('file:') || id.startsWith('artifact:')) {
    return 'preview';
  }
  return null;
}

/**
 * Codex-exact default: opening the panel with no tabs shows the empty state
 * (`ieo({ allowEmpty: !0 })`), so a fresh state is a 0-tab open panel with a
 * null activeTabId rather than any preset tab.
 */
export function createOriaCoreWorkspacePanelState(
  overrides: Partial<OriaCoreWorkspacePanelState> = {}
): OriaCoreWorkspacePanelState {
  const tabs = overrides.tabs ?? [];
  const activeTabId = overrides.activeTabId ?? tabs[0]?.id ?? null;
  return {
    isOpen: overrides.isOpen ?? true,
    activeTabId,
    tabs,
    homeState: overrides.homeState ?? { isOpen: true },
  };
}

/**
 * Deduplication + unknown-kind filter. No chat-first invariants: an empty
 * tab list is a valid state (Codex empty panel), so an unknown activeTabId
 * falls back to null, never to a synthesized tab.
 */
export function normalizeOriaCoreWorkspace(
  state: OriaCoreWorkspacePanelState
): OriaCoreWorkspacePanelState {
  const seenIds = new Set<string>();
  const pinned: OriaCoreWorkspaceTab[] = [];
  const unpinned: OriaCoreWorkspaceTab[] = [];
  for (const tab of state.tabs) {
    if (!ORIA_CORE_WORKSPACE_TAB_KINDS.includes(tab.kind)) continue;
    if (seenIds.has(tab.id)) continue;
    seenIds.add(tab.id);
    (tab.pinned ? pinned : unpinned).push(tab);
  }
  const tabs = [...pinned, ...unpinned];
  const activeTabId = tabs.some((tab) => tab.id === state.activeTabId)
    ? state.activeTabId
    : (tabs[0]?.id ?? null);
  return { ...state, tabs, activeTabId };
}

function toControllerDraft(draft: OriaCoreWorkspaceTabDraft): WorkspaceTabDraft {
  return {
    kind: draft.kind as WorkspaceTabKind,
    id: draft.id ?? createOriaCoreWorkspaceTabId(draft.kind, draft.props),
    title: draft.title ?? oriaCoreDefaultTabTitle(draft.kind),
    props: draft.props,
    state: draft.state,
    source: draft.source ?? 'manual',
    closable: draft.closable ?? true,
    pinned: draft.pinned,
  };
}

function withoutActiveNewTab(
  state: OriaCoreWorkspacePanelState,
  nextKind: OriaCoreWorkspaceTabKind
): OriaCoreWorkspacePanelState {
  if (state.activeTabId !== 'new-tab' || nextKind === 'new-tab') return state;
  return { ...state, tabs: state.tabs.filter((tab) => tab.id !== 'new-tab') };
}

/** Multi-instance open (terminal/preview); singleton behavior via `ensureOriaCoreWorkspaceSingletonTab`. */
export function openOriaCoreWorkspaceTab(
  state: OriaCoreWorkspacePanelState,
  draft: OriaCoreWorkspaceTabDraft
): OriaCoreWorkspacePanelState {
  const next = openWorkspaceTab(
    withoutActiveNewTab(state, draft.kind) as unknown as WorkspacePanelState,
    toControllerDraft(draft)
  ) as unknown as OriaCoreWorkspacePanelState;
  return normalizeOriaCoreWorkspace(next);
}

/**
 * Creates or refreshes a tab without changing the active tab — the Codex
 * `focus: false` preview-reload semantics (a watch-driven refresh must not
 * yank the panel away from the view the user is looking at).
 */
export function openOriaCoreWorkspaceTabQuiet(
  state: OriaCoreWorkspacePanelState,
  draft: OriaCoreWorkspaceTabDraft
): OriaCoreWorkspacePanelState {
  const id = draft.id ?? createOriaCoreWorkspaceTabId(draft.kind, draft.props);
  const title = draft.title ?? oriaCoreDefaultTabTitle(draft.kind);
  const existing = state.tabs.find((tab) => tab.id === id);
  if (existing) {
    return normalizeOriaCoreWorkspace({
      ...state,
      tabs: state.tabs.map((tab) =>
        tab.id === id
          ? {
              ...tab,
              title: draft.title ?? tab.title,
              props: draft.props ?? tab.props,
              state: draft.state ?? tab.state,
              updatedAt: Date.now(),
            }
          : tab
      ),
    });
  }
  const tab: OriaCoreWorkspaceTab = {
    id,
    kind: draft.kind,
    title,
    props: draft.props,
    state: draft.state,
    source: draft.source ?? 'manual',
    closable: draft.closable ?? true,
    pinned: draft.pinned,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  return normalizeOriaCoreWorkspace({ ...state, tabs: [...state.tabs, tab] });
}

export function ensureOriaCoreWorkspaceSingletonTab(
  state: OriaCoreWorkspacePanelState,
  draft: OriaCoreWorkspaceTabDraft
): OriaCoreWorkspacePanelState {
  const controllerDraft = toControllerDraft(draft);
  const existing = state.tabs.find(
    (tab) => tab.id === controllerDraft.id || (draft.kind === 'ssh' && tab.kind === 'ssh')
  );
  const next = ensureWorkspaceSingletonTab(
    withoutActiveNewTab(state, draft.kind) as unknown as WorkspacePanelState,
    existing
      ? { ...controllerDraft, id: existing.id, title: draft.title ?? existing.title }
      : controllerDraft
  ) as unknown as OriaCoreWorkspacePanelState;
  return normalizeOriaCoreWorkspace(next);
}

export function openOriaCoreNewTab(
  state: OriaCoreWorkspacePanelState
): OriaCoreWorkspacePanelState {
  return ensureOriaCoreWorkspaceSingletonTab(state, { kind: 'new-tab' });
}

export function activateOriaCoreWorkspaceTab(
  state: OriaCoreWorkspacePanelState,
  tabId: string
): OriaCoreWorkspacePanelState {
  return normalizeOriaCoreWorkspace(
    activateWorkspaceTab(
      state as unknown as WorkspacePanelState,
      tabId
    ) as unknown as OriaCoreWorkspacePanelState
  );
}

/** Closing the last tab leaves an open 0-tab panel (Codex empty state). */
export function closeOriaCoreWorkspaceTab(
  state: OriaCoreWorkspacePanelState,
  tabId: string
): OriaCoreWorkspacePanelState {
  const tab = state.tabs.find((candidate) => candidate.id === tabId);
  if (!tab) return state;
  return normalizeOriaCoreWorkspace(
    closeWorkspaceTab(
      state as unknown as WorkspacePanelState,
      tabId
    ) as unknown as OriaCoreWorkspacePanelState
  );
}

export function reorderOriaCoreWorkspaceTabs(
  state: OriaCoreWorkspacePanelState,
  fromTabId: string,
  toTabId: string
): OriaCoreWorkspacePanelState {
  const from = state.tabs.findIndex((tab) => tab.id === fromTabId);
  const to = state.tabs.findIndex((tab) => tab.id === toTabId);
  if (from < 0 || to < 0 || from === to) return state;
  if (Boolean(state.tabs[from].pinned) !== Boolean(state.tabs[to].pinned)) return state;
  const tabs = [...state.tabs];
  const [moved] = tabs.splice(from, 1);
  tabs.splice(to, 0, moved);
  return normalizeOriaCoreWorkspace({ ...state, tabs });
}

export function togglePinOriaCoreWorkspaceTab(
  state: OriaCoreWorkspacePanelState,
  tabId: string
): OriaCoreWorkspacePanelState {
  const tab = state.tabs.find((candidate) => candidate.id === tabId);
  if (!tab) return state;
  const remaining = state.tabs.filter((candidate) => candidate.id !== tabId);
  return {
    ...state,
    tabs: [
      ...remaining.filter((candidate) => candidate.pinned),
      { ...tab, pinned: !tab.pinned, updatedAt: Date.now() },
      ...remaining.filter((candidate) => !candidate.pinned),
    ],
  };
}

type TopologyUpdate = (state: OriaCoreWorkspacePanelState) => OriaCoreWorkspacePanelState;
const updateTopology = Symbol('updateWorkspaceTopology');

// Forward a topology update through the desktop controller's existing updateTabState path.
export function oriaCoreWorkspaceTopologyUpdate(update: TopologyUpdate): Record<string, unknown> {
  return { [updateTopology]: update };
}

export function updateOriaCoreWorkspaceTab(
  state: OriaCoreWorkspacePanelState,
  tabId: string,
  patch: Partial<Omit<OriaCoreWorkspaceTab, 'id' | 'kind' | 'createdAt'>>
): OriaCoreWorkspacePanelState {
  const update = (patch.state as { [updateTopology]?: TopologyUpdate } | undefined)?.[
    updateTopology
  ];
  if (update) return update(state);
  return normalizeOriaCoreWorkspace(
    updateWorkspaceTab(
      state as unknown as WorkspacePanelState,
      tabId,
      patch
    ) as unknown as OriaCoreWorkspacePanelState
  );
}

/**
 * 浏览器 tab 内导航（地址栏 / 快捷链路 / 空态提交）：把激活（或空态）preview
 * tab 原地更新 URL/title 并保持原有 id，以保留原生 scope、历史和缩放。2026-08-27
 * 用户实测勘误 #2：旧路径 openPreview 会新建 `url:` tab，与空态 tab 并存成双 tab。
 */
export function navigateOriaCorePreviewTab(
  state: OriaCoreWorkspacePanelState,
  tabId: string,
  url: string,
  title?: string
): OriaCoreWorkspacePanelState {
  const tab = state.tabs.find((candidate) => candidate.id === tabId);
  if (!tab || tab.kind !== 'preview') return state;
  const tabs = state.tabs.map((candidate) =>
    candidate.id === tabId
      ? {
          ...candidate,
          title: title ?? `${url}`,
          props: { url },
          updatedAt: Date.now(),
        }
      : candidate
  );
  return normalizeOriaCoreWorkspace({
    ...state,
    tabs,
    activeTabId: state.activeTabId,
  });
}

/**
 * Empty browser (preview) tab with no payload — the Codex「+ 菜单 → 浏览器」action
 * (thread.sidePanel.openBrowserTab) 的 NC 映射。NC preview tab 由 payload 驱动；
 * 这里只建立 tab 形态（内容 = EmptyPreview 占位，直到后续 preview.open 填目标），
 * 首个空态用 'preview'；已有内容时建立新的 preview:* 身份，均可往返存储。
 */
export function ensureOriaCoreEmptyPreviewTab(
  state: OriaCoreWorkspacePanelState
): OriaCoreWorkspacePanelState {
  const empty = state.tabs.find(
    (tab) =>
      tab.kind === 'preview' &&
      tab.id !== ORIA_CORE_FILE_PREVIEW_TAB_ID &&
      (tab.id === 'preview' || tab.id.startsWith('preview:')) &&
      !(tab.props as { url?: unknown } | undefined)?.url
  );
  if (empty) {
    return activateOriaCoreWorkspaceTab(withoutActiveNewTab(state, 'preview'), empty.id);
  }
  return openOriaCoreWorkspaceTab(state, {
    kind: 'preview',
    id: state.tabs.some((tab) => tab.id === 'preview')
      ? createOriaCoreWorkspaceTabId('preview')
      : 'preview',
    pinned: false,
  });
}

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

function copySerializableTabData(
  value: unknown,
  ancestors = new Set<object>()
): JsonValue | undefined {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (!value || typeof value !== 'object' || ancestors.has(value)) return undefined;
  try {
    const isArray = Array.isArray(value);
    const prototype = Object.getPrototypeOf(value);
    if (!isArray && prototype !== Object.prototype && prototype !== null) return undefined;
    ancestors.add(value);
    // Read data properties only. Avoid invoking accessors and custom serializers.
    const copyProperty = (key: string) =>
      copySerializableTabData(Object.getOwnPropertyDescriptor(value, key)?.value, ancestors);
    if (isArray) {
      return Array.from(
        { length: value.length },
        (_, index) => copyProperty(String(index)) ?? null
      );
    }
    const entries: [string, JsonValue][] = [];
    for (const key of Object.keys(value)) {
      const child = copyProperty(key);
      if (child !== undefined) entries.push([key, child]);
    }
    return Object.fromEntries(entries);
  } catch {
    return undefined;
  } finally {
    ancestors.delete(value);
  }
}

export function oriaCoreWorkspaceTopology(
  state: OriaCoreWorkspacePanelState
): OriaCoreWorkspaceTopology {
  return {
    right: {
      tabIds: state.tabs.map((tab) => tab.id),
      activeTabId: state.activeTabId,
      tabs: state.tabs.map(({ id, kind, title, pinned, closable, props, state: tabState }) => ({
        id,
        kind,
        title,
        pinned: Boolean(pinned),
        closable,
        props: copySerializableTabData(props),
        state: copySerializableTabData(tabState),
      })),
    },
  };
}

export function hydrateOriaCoreWorkspaceTopology(
  topology: OriaCoreWorkspaceTopology
): OriaCoreWorkspacePanelState {
  const metadata = new Map<string, StoredOriaCoreWorkspaceTab>();
  if (Array.isArray(topology.right.tabs)) {
    for (const tab of topology.right.tabs) {
      if (tab && typeof tab.id === 'string') metadata.set(tab.id, tab);
    }
  }
  const tabs: OriaCoreWorkspaceTab[] = [];
  for (const id of topology.right.tabIds) {
    const stored = metadata.get(id);
    const kind =
      stored && ORIA_CORE_WORKSPACE_TAB_KINDS.includes(stored.kind)
        ? stored.kind
        : oriaCoreWorkspaceTabKindFromId(id);
    if (!kind) continue;
    const defaultTitle =
      id === ORIA_CORE_FILE_PREVIEW_TAB_ID ? 'Preview' : oriaCoreDefaultTabTitle(kind);
    tabs.push({
      id,
      kind,
      title: typeof stored?.title === 'string' ? stored.title : defaultTitle,
      props: copySerializableTabData(stored?.props),
      state: copySerializableTabData(stored?.state),
      source: 'restored',
      closable: stored?.closable !== false,
      pinned: stored?.pinned === true,
      createdAt: 0,
      updatedAt: 0,
    });
  }
  return normalizeOriaCoreWorkspace(
    createOriaCoreWorkspacePanelState({
      isOpen: true,
      activeTabId: topology.right.activeTabId,
      tabs,
      homeState: { isOpen: tabs.length === 0 },
    })
  );
}

export type OriaCoreLegacyWorkspaceView = 'files' | 'changes' | 'terminal' | 'preview';

/** Migrates the pre-tab-engine activeView into the 0-tab-default topology (single view tab). */
export function migrateOriaCoreActiveViewToTopology(
  activeView: OriaCoreLegacyWorkspaceView
): OriaCoreWorkspaceTopology {
  return {
    right: {
      tabIds: [activeView],
      activeTabId: activeView,
    },
  };
}

function defaultStorage(): OriaCoreWorkspaceStorage | undefined {
  if (typeof window === 'undefined') return undefined;
  return window.localStorage;
}

function isStoredTopology(value: unknown): value is OriaCoreWorkspaceTopology {
  if (!value || typeof value !== 'object') return false;
  const right = (value as { right?: unknown }).right;
  if (!right || typeof right !== 'object') return false;
  const { tabIds, activeTabId } = right as { tabIds?: unknown; activeTabId?: unknown };
  if (!Array.isArray(tabIds) || !tabIds.every((id) => typeof id === 'string')) return false;
  if (activeTabId !== null && typeof activeTabId !== 'string') return false;
  return true;
}

export function readOriaCoreWorkspaceTopologies(
  storage: OriaCoreWorkspaceStorage | undefined = defaultStorage()
): Record<string, OriaCoreWorkspaceTopology> {
  if (!storage) return {};
  try {
    const raw = storage.getItem(ORIA_CORE_WORKSPACE_TOPOLOGY_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, OriaCoreWorkspaceTopology] =>
        isStoredTopology(entry[1])
      )
    );
  } catch {
    return {};
  }
}

export function writeOriaCoreWorkspaceTopology(
  sessionId: string,
  topology: OriaCoreWorkspaceTopology,
  storage: OriaCoreWorkspaceStorage | undefined = defaultStorage()
): void {
  if (!storage || !sessionId) return;
  try {
    const current = readOriaCoreWorkspaceTopologies(storage);
    const sessionIds = Object.keys(current).filter((id) => id !== sessionId);
    const entries: Array<[string, OriaCoreWorkspaceTopology]> = [
      ...sessionIds
        .slice(Math.max(0, sessionIds.length - (TOPOLOGY_RECORD_CAP - 1)))
        .map((id) => [id, current[id]] as [string, OriaCoreWorkspaceTopology]),
      [sessionId, topology],
    ];
    storage.setItem(
      ORIA_CORE_WORKSPACE_TOPOLOGY_STORAGE_KEY,
      JSON.stringify(Object.fromEntries(entries))
    );
  } catch {
    // UI preferences are best effort; the active state remains usable in memory.
  }
}

export function removeOriaCoreWorkspaceTopology(
  sessionId: string,
  storage: OriaCoreWorkspaceStorage | undefined = defaultStorage()
): void {
  if (!storage || !sessionId) return;
  try {
    const current = readOriaCoreWorkspaceTopologies(storage);
    if (!(sessionId in current)) return;
    const next = { ...current };
    delete next[sessionId];
    storage.setItem(ORIA_CORE_WORKSPACE_TOPOLOGY_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Best effort.
  }
}

export function readOriaCoreRightPanelWidthRatio(
  storage: OriaCoreWorkspaceStorage | undefined = defaultStorage()
): number | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(ORIA_CORE_RIGHT_PANEL_WIDTH_STORAGE_KEY);
    if (raw === null) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

export function writeOriaCoreRightPanelWidthRatio(
  viewportWidth: number,
  actualWidth: number,
  storage: OriaCoreWorkspaceStorage | undefined = defaultStorage()
): void {
  if (!storage || !Number.isFinite(actualWidth) || viewportWidth <= 0) return;
  try {
    const ratio = actualWidth / viewportWidth;
    storage.setItem(ORIA_CORE_RIGHT_PANEL_WIDTH_STORAGE_KEY, String(ratio));
  } catch {
    // Best effort.
  }
}

export function clearOriaCoreRightPanelWidthRatio(
  storage: OriaCoreWorkspaceStorage | undefined = defaultStorage()
): void {
  if (!storage) return;
  try {
    storage.removeItem(ORIA_CORE_RIGHT_PANEL_WIDTH_STORAGE_KEY);
  } catch {
    // Best effort; resetting the current width remains available in memory.
  }
}

// Legacy compatibility — reads old pixel-based width for migration
export function readOriaCoreRightPanelWidth(
  storage: OriaCoreWorkspaceStorage | undefined = defaultStorage()
): number | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem('new-cc:right-panel-width:v1');
    if (raw === null) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

export function readOriaCoreRightPanelOpen(
  storage: OriaCoreWorkspaceStorage | undefined = defaultStorage()
): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(ORIA_CORE_RIGHT_PANEL_OPEN_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function writeOriaCoreRightPanelOpen(
  open: boolean,
  storage: OriaCoreWorkspaceStorage | undefined = defaultStorage()
): void {
  if (!storage) return;
  try {
    storage.setItem(ORIA_CORE_RIGHT_PANEL_OPEN_STORAGE_KEY, open ? 'true' : 'false');
  } catch {
    // Best effort.
  }
}

export function getDefaultWidthRatioForTabKind(kind: OriaCoreWorkspaceTabKind | undefined): number {
  // Brief §2: ~40% for files/terminal, ~48% for preview/changes/browser
  if (!kind) return 0.4;
  if (kind === 'files' || kind === 'terminal') return 0.4;
  if (kind === 'preview' || kind === 'changes') return 0.48;
  return 0.4;
}

export function resolveOriaCoreRightPanelWidth(
  storedRatio: number | null | undefined,
  viewportWidth: number,
  activeTabKind: OriaCoreWorkspaceTabKind | undefined
): number {
  const defaultRatio = getDefaultWidthRatioForTabKind(activeTabKind);
  const ratio = storedRatio ?? defaultRatio;
  // Custom widths may be under 30% on a wide display; the pixel minimum below
  // is the same one used by the divider and must survive persistence.
  const clampedRatio = Math.min(0.65, Math.max(0, ratio));
  const computed = Math.round(viewportWidth * clampedRatio);
  // Apply absolute min/max guardrails and ensure chat has 420px minimum
  const maxAllowed = Math.min(
    ORIA_CORE_RIGHT_PANEL_MAX_WIDTH,
    viewportWidth - ORIA_CORE_CHAT_MIN_WIDTH
  );
  return Math.min(Math.max(computed, ORIA_CORE_RIGHT_PANEL_MIN_WIDTH), maxAllowed);
}
