import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { readActiveTerminal } from '../../../widgets/terminal';
import {
  OriaCoreDesktopSurfaceController,
  isOriaCoreHttpPreviewTarget,
} from '../model/desktop-surface-controller';
import {
  emptyOriaCoreDesktopWorkspaceState,
  readWorkspacePreview,
  reduceOriaCoreDesktopWorkspaceState,
  type OriaCoreDesktopWorkspaceAction,
  type OriaCoreDesktopWorkspaceSessionState,
  type OriaCoreDesktopWorkspaceState,
  type OriaCoreResolvedPreviewTarget,
} from '../model/desktop-workspace-state';
import {
  activateOriaCoreWorkspaceTab,
  closeOriaCoreWorkspaceTab,
  createOriaCoreWorkspacePanelState,
  createOriaCoreWorkspaceTabId,
  ensureOriaCoreEmptyPreviewTab,
  ensureOriaCoreFilePreviewTab,
  ensureOriaCoreWorkspaceSingletonTab,
  oriaCoreWorkspaceTopology,
  oriaCoreWorkspaceLauncherKind,
  hydrateOriaCoreWorkspaceTopology,
  migrateOriaCoreActiveViewToTopology,
  navigateOriaCorePreviewTab,
  openOriaCoreWorkspaceTabQuiet,
  readOriaCoreWorkspaceTopologies,
  removeOriaCoreWorkspaceTopology,
  updateOriaCoreWorkspaceTab,
  writeOriaCoreWorkspaceTopology,
  type OriaCoreWorkspacePanelState,
  type OriaCoreWorkspaceTab,
  type OriaCoreWorkspaceTabDraft,
  type OriaCoreWorkspaceTabKind,
} from '../model/oria-core-workspace-topology';
import type { OriaCoreHostEventView } from '../model/types';
import { getArtifactRecord } from '../../../stores/useArtifactRegistry';
import { parseWorkspaceFileLink } from '../../chat-shell';
import { selectedProposalOption, type Proposal } from '../../../shared/lib/proposal';
import type { ProposalStageControls } from '../../../shared/ui/ProposalCard';
import {
  proposalDocumentTarget,
  restoreProposalDocument,
  workbenchProposalDocument,
  type OriaCoreProposalReview,
} from '../model/oriaCoreProposalPreview';

type WorkspaceView = OriaCoreDesktopWorkspaceSessionState['activeView'];

function previewTargetProps(target: OriaCoreResolvedPreviewTarget): Record<string, unknown> {
  if (target.kind === 'url') return { url: target.url };
  if (target.kind === 'artifact') return { artifactId: target.artifactId };
  return target.skillName
    ? { path: target.path, skillName: target.skillName }
    : { path: target.path };
}

async function resolveSessionPreviewTarget(sessionId: string, target: string) {
  const resolved = await window.electronAPI.oriaCore.resolvePreviewTarget({
    sessionId,
    target: isOriaCoreHttpPreviewTarget(target) ? target : parseWorkspaceFileLink(target).path,
  });
  return resolved?.kind === 'file' ? { ...resolved, source: target } : resolved;
}

function skillPreviewTarget(skill: {
  name: string;
  path: string;
  content: string;
}): OriaCoreResolvedPreviewTarget {
  return {
    kind: 'file',
    source: skill.path,
    path: skill.path,
    label: `${skill.name}/SKILL.md`,
    previewKind: 'text',
    language: 'markdown',
    content: skill.content,
    virtual: true,
    skillName: skill.name,
    byteSize: new TextEncoder().encode(skill.content).byteLength,
    truncated: false,
  };
}

function restoredSkillNameFor(tab: OriaCoreWorkspaceTab | undefined): string | undefined {
  if (!tab?.id.startsWith('file:')) return;
  const props = tab.props;
  if (
    props &&
    typeof props === 'object' &&
    'skillName' in props &&
    typeof props.skillName === 'string'
  ) {
    return props.skillName;
  }
  // Older skill tabs kept the path and the reader's "<name>/SKILL.md" title.
  if (tab.id.replaceAll('\\', '/').endsWith('/' + tab.title)) {
    return /^([^/\\]+)\/SKILL\.md$/.exec(tab.title)?.[1];
  }
}

function mirrorPreviewTab(
  state: OriaCoreWorkspacePanelState,
  action: Extract<OriaCoreDesktopWorkspaceAction, { type: 'preview.open' }>
): OriaCoreWorkspacePanelState {
  const props = previewTargetProps(action.target);
  // 浏览器 tab 内导航（地址栏/快捷链路，origin=tab-nav）：在激活的 preview tab
  // 保持原有 id，只更新 URL/title，保留同一原生 scope 和 payload。
  if (action.origin === 'tab-nav' && action.target.kind === 'url') {
    const activeTab = state.tabs.find((tab) => tab.id === (action.tabId ?? state.activeTabId));
    if (activeTab?.kind === 'preview' && oriaCoreWorkspaceLauncherKind(activeTab) === 'browser') {
      return navigateOriaCorePreviewTab(
        state,
        activeTab.id,
        action.target.url,
        action.label?.trim() || action.target.label
      );
    }
  }
  const draft: OriaCoreWorkspaceTabDraft = {
    kind: 'preview',
    id: action.tabId ?? createOriaCoreWorkspaceTabId('preview', props),
    title: action.label?.trim() || action.target.label,
    props,
    source: 'manual',
  };
  return action.focus
    ? ensureOriaCoreWorkspaceSingletonTab(state, draft)
    : openOriaCoreWorkspaceTabQuiet(state, draft);
}

export interface UseOriaCoreDesktopSurfaceInput {
  activeSessionId: string | null;
  assistanceVisible?: boolean;
  activeProfile?: string | null;
  sessionOwnershipPending?: boolean;
  ownedSessionIds: readonly string[];
  workspaceKindBySessionId: Readonly<Record<string, 'project' | 'projectless'>>;
  activeCwd: string | null;
  onMessageReaction(event: OriaCoreHostEventView): void;
  onRevealSidebar(): void;
  onRevealChat(): void;
  onRevealWorkspace(view: WorkspaceView): void;
}

const EMPTY_SESSION: OriaCoreDesktopWorkspaceSessionState = {
  activeView: 'files',
  previewTabs: [],
  activePreviewId: null,
  agentTerminals: [],
  activeTerminalId: null,
};

const VIEW_FROM_TAB_KIND: Partial<Record<OriaCoreWorkspaceTabKind, WorkspaceView>> = {
  files: 'files',
  changes: 'changes',
  terminal: 'terminal',
  preview: 'preview',
};

function scopeId(sessionId: string, tabId: string): string {
  // B1 宿主化（契约 2026-08-28 §2）：scope 按 tab 隔离 —— 每 tab 独立
  // WebContentsView；切 tab detach（bounds null）不销毁，重挂载 open 复用既有
  // record（页面状态保留）。
  return `oria-core-preview:${sessionId}:${tabId}`;
}

export function hideOriaCorePreviewViews(
  sessionId: string,
  tabIds: readonly string[],
  api:
    | {
        setBounds(input: {
          scopeId: string;
          bounds: { x: number; y: number; width: number; height: number } | null;
        }): Promise<{ ok: boolean; error?: string }>;
      }
    | null
    | undefined = window.electronAPI.browserView
) {
  if (!api) return Promise.resolve(undefined);
  const ids = ['preview', ...tabIds];
  return Promise.all(
    ids.map((tabId) =>
      api.setBounds({ scopeId: scopeId(sessionId, tabId), bounds: null }).catch(() => undefined)
    )
  ).then(() => undefined);
}

function errorMessage(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause);
}

export function oriaCoreDesktopSurfaceErrorSessionId(message: string, fallback: string | null) {
  return /^(?:Oria Core|Hermes) desktop surface \((.+)\):/.exec(message)?.[1] ?? fallback;
}

interface BrowserPreviewReadApi {
  read(input: { scopeId: string; start?: number; count?: number }): Promise<{
    ok: boolean;
    value?: Awaited<ReturnType<Parameters<typeof readWorkspacePreview>[3]>>;
    error?: string;
  }>;
}

function normalizePreviewUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).href;
  } catch {
    return null;
  }
}

export async function readMatchingBrowserPreview(
  api: BrowserPreviewReadApi,
  previewScopeId: string,
  expectedUrl: string,
  options: { start?: number; count?: number },
  isCurrent?: () => boolean
) {
  try {
    const expectedIdentity = normalizePreviewUrl(expectedUrl);
    if (!expectedIdentity || (isCurrent && !isCurrent())) return null;
    // A model request must never opt into the user's manual Copy page action.
    const input = { scopeId: previewScopeId, start: options.start, count: options.count };
    let result = await api.read(input);
    // The workspace dispatch precedes native mount and the first loadURL commit.
    // Only an absent value can be transient. The controller owns the read deadline.
    let delay = 50;
    while (isCurrent && result.ok === true && !result.error && result.value === undefined) {
      if (!isCurrent()) return null;
      await new Promise<void>((resolve) => setTimeout(resolve, delay));
      if (!isCurrent()) return null;
      result = await api.read(input);
      delay = Math.min(250, delay * 2);
    }
    if ((isCurrent && !isCurrent()) || result.ok !== true || result.error || !result.value) {
      return null;
    }
    const currentIdentity = normalizePreviewUrl(result.value.current_url);
    if (
      !currentIdentity ||
      (normalizePreviewUrl(result.value.requested_url) !== expectedIdentity &&
        currentIdentity !== expectedIdentity) ||
      normalizePreviewUrl(result.value.url) !== currentIdentity
    ) {
      return null;
    }
    // Compare the complete navigation identities first. Do not relay credentials,
    // OAuth returns, signed queries or fragments to the assistant.
    const publicUrl = (raw: string) => {
      const url = new URL(raw);
      url.username = url.password = url.search = url.hash = '';
      return url.href;
    };
    return {
      ...result.value,
      requested_url: publicUrl(result.value.requested_url),
      current_url: publicUrl(currentIdentity),
      url: publicUrl(currentIdentity),
    };
  } catch {
    return null;
  }
}

export function reduceOriaCoreSurfaceErrors(
  state: Readonly<Record<string, string>>,
  action:
    | { type: 'report'; sessionId: string; message: string }
    | { type: 'preview.intent' | 'preview.open' | 'session.release'; sessionId: string }
): Readonly<Record<string, string>> {
  if (action.type === 'report') {
    return { ...state, [action.sessionId]: action.message };
  }
  if (!(action.sessionId in state)) return state;
  const next = { ...state };
  delete next[action.sessionId];
  return next;
}

interface VisibleFocusCallbacks {
  onRevealSidebar(): void;
  onRevealChat(): void;
  onRevealWorkspace(view: WorkspaceView): void;
}

interface OriaCoreWorkspaceBindingQueuePorts {
  activateWorkspace(sessionId: string): Promise<{ ok: true; cwd: string }>;
  activeSessionId(): string | null;
  activeCwd(): string | null;
  setBoundSessionId(sessionId: string | null): void;
  setBindingError(sessionId: string, message: string | null): void;
}

export class OriaCoreWorkspaceBindingQueue {
  private generation = 0;
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly ports: OriaCoreWorkspaceBindingQueuePorts) {}

  unbind(): void {
    this.generation += 1;
    this.ports.setBoundSessionId(null);
  }

  schedule(sessionId: string, _cwd: string | null): Promise<void> {
    const generation = ++this.generation;
    this.ports.setBoundSessionId(null);
    this.ports.setBindingError(sessionId, null);
    if (!_cwd) return Promise.resolve();
    const task = this.chain.then(async () => {
      if (generation !== this.generation || this.ports.activeSessionId() !== sessionId) {
        return;
      }
      try {
        const result = await this.ports.activateWorkspace(sessionId);
        if (generation !== this.generation || this.ports.activeSessionId() !== sessionId) {
          return;
        }
        const activeCwd = this.ports.activeCwd();
        if (activeCwd && result.cwd !== activeCwd) {
          this.ports.setBindingError(
            sessionId,
            `Oria Core returned workspace ${result.cwd}; expected ${activeCwd ?? 'no active workspace'}.`
          );
          return;
        }
        this.ports.setBindingError(sessionId, null);
        this.ports.setBoundSessionId(sessionId);
      } catch (cause) {
        if (generation === this.generation && this.ports.activeSessionId() === sessionId) {
          this.ports.setBindingError(sessionId, errorMessage(cause));
        }
      }
    });
    this.chain = task.catch(() => undefined);
    return this.chain;
  }
}

export function applyOriaCoreDesktopSurfaceAction(
  state: OriaCoreDesktopWorkspaceState,
  action: OriaCoreDesktopWorkspaceAction,
  callbacks: VisibleFocusCallbacks
) {
  const next = reduceOriaCoreDesktopWorkspaceState(state, action);
  if (!('focus' in action) || !action.focus) return next;

  if (action.type === 'preview.open') {
    callbacks.onRevealWorkspace('preview');
  } else if (action.type === 'pane.reveal') {
    if (action.pane === 'chat') callbacks.onRevealChat();
    else if (action.pane === 'sessions') callbacks.onRevealSidebar();
    else callbacks.onRevealWorkspace(action.pane === 'review' ? 'changes' : action.pane);
  }
  return next;
}

export function useOriaCoreDesktopSurface({
  activeSessionId,
  activeProfile,
  assistanceVisible = false,
  sessionOwnershipPending = false,
  ownedSessionIds,
  workspaceKindBySessionId,
  activeCwd,
  onMessageReaction,
  onRevealSidebar,
  onRevealChat,
  onRevealWorkspace,
}: UseOriaCoreDesktopSurfaceInput) {
  const [workspaceState, setWorkspaceState] = useState<OriaCoreDesktopWorkspaceState>(() =>
    emptyOriaCoreDesktopWorkspaceState()
  );
  const [topologies, setTopologies] = useState<Record<string, OriaCoreWorkspacePanelState>>(() =>
    Object.fromEntries(
      Object.entries(readOriaCoreWorkspaceTopologies()).map(([sessionId, topology]) => [
        sessionId,
        hydrateOriaCoreWorkspaceTopology(topology),
      ])
    )
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [bindingErrors, setBindingErrors] = useState<Record<string, string>>({});
  const [boundSessionId, setBoundSessionId] = useState<string | null>(null);
  const activeWorkspaceKind = activeSessionId
    ? workspaceKindBySessionId[activeSessionId]
    : undefined;
  const workspaceStateRef = useRef(workspaceState);
  const topologiesRef = useRef(topologies);
  const activeSessionIdRef = useRef(activeSessionId);
  const assistanceProfileRef = useRef<string | null | undefined>(undefined);
  const activeCwdRef = useRef(activeCwd);
  const workspaceKindBySessionIdRef = useRef(workspaceKindBySessionId);
  const callbacksRef = useRef({
    onMessageReaction,
    onRevealSidebar,
    onRevealChat,
    onRevealWorkspace,
  });
  const controllerRef = useRef<OriaCoreDesktopSurfaceController | null>(null);
  const bindingQueueRef = useRef<OriaCoreWorkspaceBindingQueue | null>(null);
  const previousOwnedSessionIdsRef = useRef(new Set<string>());
  const previousActiveSessionIdRef = useRef<string | null>(null);
  const fileReloadRef = useRef<symbol | null>(null);
  const pendingTabNavigationIdsRef = useRef(new Map<string, string>());

  activeSessionIdRef.current = activeSessionId;
  assistanceProfileRef.current =
    assistanceVisible &&
    activeSessionId &&
    !sessionOwnershipPending &&
    ownedSessionIds.includes(activeSessionId)
      ? activeProfile
      : undefined;
  activeCwdRef.current = activeCwd;
  workspaceKindBySessionIdRef.current = workspaceKindBySessionId;
  callbacksRef.current = {
    onMessageReaction,
    onRevealSidebar,
    onRevealChat,
    onRevealWorkspace,
  };

  const applyTopology = useCallback(
    (
      sessionId: string,
      mutate: (state: OriaCoreWorkspacePanelState) => OriaCoreWorkspacePanelState
    ): OriaCoreWorkspacePanelState => {
      // Codex default: a session with no stored topology and no legacy view
      // opens as a 0-tab panel (`ieo({ allowEmpty: !0 })`); only sessions that
      // had a pre-tab-engine activeView migrate to that single tab.
      const stored = topologiesRef.current[sessionId];
      const legacyView = workspaceStateRef.current[sessionId]?.activeView;
      const current =
        stored ??
        (legacyView
          ? hydrateOriaCoreWorkspaceTopology(migrateOriaCoreActiveViewToTopology(legacyView))
          : createOriaCoreWorkspacePanelState({ isOpen: true }));
      const next = mutate(current);
      if (next === current) return next;
      const all = { ...topologiesRef.current, [sessionId]: next };
      topologiesRef.current = all;
      controllerRef.current?.revalidatePreviewAction();
      setTopologies(all);
      writeOriaCoreWorkspaceTopology(sessionId, oriaCoreWorkspaceTopology(next));
      return next;
    },
    []
  );

  const ensureViewTopology = (
    state: OriaCoreWorkspacePanelState,
    view: WorkspaceView,
    activate: boolean
  ): OriaCoreWorkspacePanelState => {
    // Preview tabs are payload-backed; with no payload open there is nothing to focus.
    if (view === 'preview') return state;
    const draft: OriaCoreWorkspaceTabDraft = { kind: view, id: view };
    return activate
      ? ensureOriaCoreWorkspaceSingletonTab(state, draft)
      : openOriaCoreWorkspaceTabQuiet(state, draft);
  };

  const dispatch = useCallback(
    (action: OriaCoreDesktopWorkspaceAction) => {
      const priorState = workspaceStateRef.current;
      if (
        action.type === 'preview.open' &&
        action.origin === 'tab-nav' &&
        action.target.kind === 'url' &&
        !action.tabId
      ) {
        const topology = topologiesRef.current[action.sessionId];
        const pendingId = pendingTabNavigationIdsRef.current.get(action.sessionId);
        pendingTabNavigationIdsRef.current.delete(action.sessionId);
        const activeTab = topology?.tabs.find(
          (tab) => tab.id === (pendingId ?? topology.activeTabId)
        );
        if (pendingId && !activeTab) return;
        if (activeTab && oriaCoreWorkspaceLauncherKind(activeTab) === 'browser') {
          action = {
            ...action,
            tabId: activeTab.id,
            focus: action.focus && topology?.activeTabId === activeTab.id,
          };
        }
      }
      if (action.type === 'preview.close' && !action.tabId) {
        const topology = topologiesRef.current[action.sessionId];
        const activeTab = topology?.tabs.find((tab) => tab.id === topology.activeTabId);
        if (activeTab?.kind === 'preview') action = { ...action, tabId: activeTab.id };
      }
      if (action.type === 'preview.open') {
        // Establish the tab against the prior workspace, before the payload's
        // activeView can seed a second, empty preview during legacy migration.
        // Both stores must use the same identity from the first browser event.
        if (action.target.kind === 'url' && !action.tabId) {
          action = {
            ...action,
            tabId: createOriaCoreWorkspaceTabId('preview', previewTargetProps(action.target)),
          };
        }
        const previewAction = action;
        applyTopology(action.sessionId, (state) => mirrorPreviewTab(state, previewAction));
      }
      const next = applyOriaCoreDesktopSurfaceAction(priorState, action, {
        onRevealSidebar: () => callbacksRef.current.onRevealSidebar(),
        onRevealChat: () => callbacksRef.current.onRevealChat(),
        onRevealWorkspace: (view) => callbacksRef.current.onRevealWorkspace(view),
      });
      workspaceStateRef.current = next;
      controllerRef.current?.revalidatePreviewAction();
      setWorkspaceState(next);
      if (action.type === 'preview.open') {
        setErrors((current) =>
          reduceOriaCoreSurfaceErrors(current, {
            type: 'preview.open',
            sessionId: action.sessionId,
          })
        );
      }

      // Tab-engine mirrors: the topology owns the strip/active tab; the legacy
      // reducer state keeps its payload (preview targets, agent terminals) and
      // a shadow activeView for the one-cycle parallel period.
      switch (action.type) {
        case 'session.release': {
          pendingTabNavigationIdsRef.current.delete(action.sessionId);
          // B1 宿主化：会话释放时销毁其全部 per-tab 视图（否则留存至进程退出）。
          const releasedTabIds = new Set([
            'preview',
            ...(priorState[action.sessionId]?.previewTabs.map((tab) => tab.id) ?? []),
            ...(topologiesRef.current[action.sessionId]?.tabs
              .filter((tab) => tab.kind === 'preview')
              .map((tab) => tab.id) ?? []),
          ]);
          for (const tabId of releasedTabIds) {
            void window.electronAPI.browserView
              ?.close({ scopeId: scopeId(action.sessionId, tabId) })
              .catch(() => undefined);
          }
          if (action.sessionId in topologiesRef.current) {
            const all = { ...topologiesRef.current };
            delete all[action.sessionId];
            topologiesRef.current = all;
            setTopologies(all);
            removeOriaCoreWorkspaceTopology(action.sessionId);
          }
          break;
        }
        case 'view.select':
          applyTopology(action.sessionId, (state) => ensureViewTopology(state, action.view, true));
          break;
        case 'pane.reveal': {
          // Capture in a const so the chat/sessions filter narrows inside the closure.
          const pane: Exclude<WorkspaceView, 'preview'> | 'chat' | 'sessions' =
            action.pane === 'review' ? 'changes' : action.pane;
          if (pane === 'chat' || pane === 'sessions') break;
          applyTopology(action.sessionId, (state) => ensureViewTopology(state, pane, action.focus));
          break;
        }
        case 'preview.close': {
          // 定点关闭（strip 关 url tab，2026-08-27 勘误 #1）：reducer 与 topology
          // 使用同一稳定 id 双侧同删；空态 tab 也必须精确关闭。
          // B1 宿主化：unmount 只 detach，record 的定点销毁责任在 close 动作本身。
          const closeScope = (tabId: string) => {
            void window.electronAPI.browserView
              ?.close({ scopeId: scopeId(action.sessionId, tabId) })
              .catch(() => undefined);
          };
          if (action.tabId) {
            const topology = applyTopology(action.sessionId, (state) =>
              closeOriaCoreWorkspaceTab(state, action.tabId!)
            );
            closeScope(action.tabId);
            const selected = topology.tabs.find((tab) => tab.id === topology.activeTabId);
            if (selected?.kind === 'preview') {
              const synchronized = reduceOriaCoreDesktopWorkspaceState(workspaceStateRef.current, {
                type: 'preview.select',
                sessionId: action.sessionId,
                tabId: selected.id,
              });
              workspaceStateRef.current = synchronized;
              setWorkspaceState(synchronized);
            }
            break;
          }
          // The topology closes the same tab the rail is actually showing
          // (active first, otherwise the last one), matching the reducer.
          const current = priorState[action.sessionId];
          const topology = topologiesRef.current[action.sessionId];
          const shownTopology = topology?.tabs.find(
            (tab) => tab.id === topology.activeTabId && tab.kind === 'preview'
          );
          const shown =
            shownTopology ??
            current?.previewTabs.find((tab) => tab.id === current.activePreviewId) ??
            current?.previewTabs.at(-1);
          if (shown) {
            applyTopology(action.sessionId, (state) => closeOriaCoreWorkspaceTab(state, shown.id));
            closeScope(shown.id);
          }
          break;
        }
        default:
          break;
      }
    },
    [applyTopology]
  );

  const selectView = useCallback(
    (view: WorkspaceView) => {
      const sessionId = activeSessionIdRef.current;
      if (!sessionId) return;
      applyTopology(sessionId, (state) => ensureViewTopology(state, view, true));
    },
    [applyTopology]
  );

  const activateTab = useCallback(
    (tabId: string) => {
      const sessionId = activeSessionIdRef.current;
      if (!sessionId) return;
      applyTopology(sessionId, (state) => activateOriaCoreWorkspaceTab(state, tabId));
      const tab = topologiesRef.current[sessionId]?.tabs.find(
        (candidate) => candidate.id === tabId
      );
      if (tab?.kind === 'preview') dispatch({ type: 'preview.select', sessionId, tabId });
    },
    [applyTopology, dispatch]
  );

  // 侧边聊天 tab 化：side-chat = 右栏单开 tab（同 subagents/digest 模式）。
  const ensureSideChatTab = useCallback(() => {
    const sessionId = activeSessionIdRef.current;
    if (!sessionId) return;
    applyTopology(sessionId, (state) =>
      ensureOriaCoreWorkspaceSingletonTab(state, { kind: 'side-chat', id: 'side-chat' })
    );
  }, [applyTopology]);

  // Codex context / timeline explorer 单例 tab（对齐 Legend）：空态菜单/进度面板
  // 打开时 ensure + activate；`state` 可携带 selectedItemId / selectedEventKey /
  // focusRequest，供进度面板跳转到具体项。
  const ensureExplorerTab = useCallback(
    (kind: 'context' | 'timeline', state?: Record<string, unknown>) => {
      const sessionId = activeSessionIdRef.current;
      if (!sessionId) return;
      applyTopology(sessionId, (current) =>
        ensureOriaCoreWorkspaceSingletonTab(current, {
          kind,
          id: kind,
          ...(state ? { state } : {}),
        })
      );
    },
    [applyTopology]
  );

  // 定点更新 explorer tab 的选择态（ContextTab / TimelineTab onSelectionChange），
  // 与 renameTab 同位：仅改 topology 内 state，不改变 tab 语义。
  const updateTabState = useCallback(
    (tabId: string, state: Record<string, unknown>) => {
      const sessionId = activeSessionIdRef.current;
      if (!sessionId) return;
      applyTopology(sessionId, (current) => updateOriaCoreWorkspaceTab(current, tabId, { state }));
    },
    [applyTopology]
  );

  // Codex「+ 菜单 → 浏览器」：空 preview tab（无 payload；ensureOriaCoreEmptyPreviewTab）。
  const ensurePreviewTab = useCallback(() => {
    const sessionId = activeSessionIdRef.current;
    if (!sessionId) return;
    const next = applyTopology(sessionId, ensureOriaCoreEmptyPreviewTab);
    dispatch({ type: 'preview.select', sessionId, tabId: next.activeTabId });
  }, [applyTopology, dispatch]);

  const ensureFilePreviewTab = useCallback(() => {
    const sessionId = activeSessionIdRef.current;
    if (sessionId) applyTopology(sessionId, ensureOriaCoreFilePreviewTab);
  }, [applyTopology]);

  const closeTab = useCallback(
    (tabId: string) => {
      const sessionId = activeSessionIdRef.current;
      if (!sessionId) return;
      const closing = topologiesRef.current[sessionId]?.tabs.find((tab) => tab.id === tabId);
      applyTopology(sessionId, (state) => closeOriaCoreWorkspaceTab(state, tabId));
      // 双侧同删（2026-08-27 勘误 #1）：url tab 在 reducer previewTabs 里的
      // payload 同步移除，否则重开新浏览器时 selectedPreview 仍解析到旧网址。
      if (closing?.kind === 'preview') {
        dispatch({ type: 'preview.close', sessionId, tabId });
      }
    },
    [applyTopology, dispatch]
  );

  // Codex 双击重命名（codex.tabs.renameTitleAriaLabel）：仅改 topology 内 title
  // （契约 V10）；kind/props 不动——重命名不改变视图语义。
  const renameTab = useCallback(
    (tabId: string, title: string) => {
      const sessionId = activeSessionIdRef.current;
      if (!sessionId) return;
      applyTopology(sessionId, (state) => updateOriaCoreWorkspaceTab(state, tabId, { title }));
    },
    [applyTopology]
  );

  const report = useCallback((message: string) => {
    const sessionId = oriaCoreDesktopSurfaceErrorSessionId(message, activeSessionIdRef.current);
    if (!sessionId) return;
    setErrors((current) =>
      reduceOriaCoreSurfaceErrors(current, { type: 'report', sessionId, message })
    );
  }, []);

  const createController = useCallback(
    () =>
      new OriaCoreDesktopSurfaceController({
        activeSessionId: () => activeSessionIdRef.current,
        readTerminal: (sessionId, options) =>
          workspaceKindBySessionIdRef.current[sessionId] === 'project'
            ? readActiveTerminal(sessionId, options)
            : null,
        readPreview: (sessionId, options, isCurrent) =>
          readWorkspacePreview(
            workspaceStateRef.current,
            sessionId,
            options,
            async (scopedSessionId, tabId, expectedUrl, scopedOptions) => {
              const api = window.electronAPI.browserView;
              const tab = workspaceStateRef.current[scopedSessionId]?.previewTabs.find(
                (candidate) => candidate.id === tabId
              );
              if (!api || !tab) return null;
              return readMatchingBrowserPreview(
                api,
                scopeId(scopedSessionId, tabId),
                expectedUrl,
                scopedOptions,
                () => {
                  const session = workspaceStateRef.current[scopedSessionId];
                  // Reopening the same URL can reuse the scope, but never the tab payload.
                  return (
                    isCurrent() &&
                    activeSessionIdRef.current === scopedSessionId &&
                    topologiesRef.current[scopedSessionId]?.activeTabId === tabId &&
                    session?.activePreviewId === tabId &&
                    session.previewTabs.includes(tab)
                  );
                }
              );
            }
          ),
        bindPreviewAction: (sessionId, requestId, operation) => {
          const api = window.electronAPI.browserView;
          const profile = assistanceProfileRef.current;
          const tabId = topologiesRef.current[sessionId]?.activeTabId;
          const tab = workspaceStateRef.current[sessionId]?.previewTabs.find((t) => t.id === tabId);
          if (
            profile === undefined ||
            !tabId ||
            tab?.target.kind !== 'url' ||
            !isOriaCoreHttpPreviewTarget(tab.target.url) ||
            typeof api?.assist !== 'function' ||
            typeof api.cancelAssist !== 'function'
          )
            return null;
          const expectedUrl = tab.target.url;
          const target = { sessionId, requestId, scopeId: scopeId(sessionId, tabId) };
          const isCurrent = () => {
            const session = workspaceStateRef.current[sessionId];
            const topology = topologiesRef.current[sessionId];
            return (
              document.visibilityState === 'visible' &&
              assistanceProfileRef.current === profile &&
              activeSessionIdRef.current === sessionId &&
              topology?.activeTabId === tabId &&
              topology.tabs.some((t) => t.id === tabId && t.kind === 'preview') &&
              session?.activePreviewId === tabId &&
              session.previewTabs.includes(tab)
            );
          };
          return {
            isCurrent,
            async run(signal) {
              const cancel = async () => {
                try {
                  await api.cancelAssist(target);
                } catch {
                  // Cancellation is terminal even if the original view has already gone.
                }
              };
              // The controller keeps this signal for the lifetime of the native draft.
              signal.addEventListener('abort', cancel, { once: true });
              const result = await api.assist({ ...target, expectedUrl, operation });
              return result.ok === true && !result.error && typeof result.value === 'string'
                ? result.value
                : null;
            },
          };
        },
        readWindowBelow: () => window.electronAPI.oriaCore.readWindowBelow(),
        // Preview authority belongs to main, including managed session scratch files.
        resolvePreviewTarget: resolveSessionPreviewTarget,
        applyReaction: (event) => callbacksRef.current.onMessageReaction(event),
        respond: (input) => window.electronAPI.oriaCore.respondDesktopRead(input),
        dispatch,
        report,
      }),
    [dispatch, report]
  );

  const ensureController = useCallback(() => {
    if (!controllerRef.current) controllerRef.current = createController();
    return controllerRef.current;
  }, [createController]);

  const ensureBindingQueue = useCallback(() => {
    if (!bindingQueueRef.current) {
      bindingQueueRef.current = new OriaCoreWorkspaceBindingQueue({
        activateWorkspace: (sessionId) => window.electronAPI.oriaCore.activateWorkspace(sessionId),
        activeSessionId: () => activeSessionIdRef.current,
        activeCwd: () => activeCwdRef.current,
        setBoundSessionId,
        setBindingError: (sessionId, message) => {
          setBindingErrors((current) => {
            if (message === null) {
              if (!current[sessionId]) return current;
              const next = { ...current };
              delete next[sessionId];
              return next;
            }
            return { ...current, [sessionId]: `Oria Core workspace ${sessionId}: ${message}` };
          });
        },
      });
    }
    return bindingQueueRef.current;
  }, []);

  useLayoutEffect(() => {
    controllerRef.current?.revalidatePreviewAction();
  }, [activeSessionId, activeProfile, assistanceVisible, ownedSessionIds, sessionOwnershipPending]);

  useLayoutEffect(() => {
    const controller = ensureController();
    const checkVisibility = () => controller.revalidatePreviewAction();
    document.addEventListener('visibilitychange', checkVisibility);
    const unsubscribe = window.electronAPI.oriaCore.onEvent((event) => {
      void controller.handle(event as OriaCoreHostEventView);
    });
    return () => {
      document.removeEventListener('visibilitychange', checkVisibility);
      unsubscribe();
      fileReloadRef.current = null;
      controller.dispose();
      if (controllerRef.current === controller) controllerRef.current = null;
    };
  }, [ensureController]);

  useEffect(() => {
    const previous = previousActiveSessionIdRef.current;
    previousActiveSessionIdRef.current = activeSessionId;
    if (previous && previous !== activeSessionId) {
      void hideOriaCorePreviewViews(
        previous,
        workspaceStateRef.current[previous]?.previewTabs.map((tab) => tab.id) ?? []
      ).catch(() => undefined);
    }
    const bindingQueue = ensureBindingQueue();
    if (
      sessionOwnershipPending ||
      !activeSessionId ||
      activeWorkspaceKind !== 'project' ||
      !activeCwd
    ) {
      bindingQueue.unbind();
      return;
    }

    void hideOriaCorePreviewViews(
      activeSessionId,
      workspaceStateRef.current[activeSessionId]?.previewTabs.map((tab) => tab.id) ?? []
    ).catch(() => undefined);
    void bindingQueue.schedule(activeSessionId, activeCwd);
  }, [
    activeCwd,
    activeSessionId,
    activeWorkspaceKind,
    ensureBindingQueue,
    sessionOwnershipPending,
  ]);

  useEffect(() => {
    const nextOwned = new Set(ownedSessionIds);
    const previousOwned = previousOwnedSessionIdsRef.current;
    const controller = ensureController();
    for (const sessionId of previousOwned) {
      if (nextOwned.has(sessionId)) continue;
      controller.releaseSession(sessionId);
      dispatch({ type: 'session.release', sessionId });
      setErrors((current) =>
        reduceOriaCoreSurfaceErrors(current, { type: 'session.release', sessionId })
      );
      setBindingErrors((current) => {
        if (!(sessionId in current)) return current;
        const next = { ...current };
        delete next[sessionId];
        return next;
      });
    }
    previousOwnedSessionIdsRef.current = nextOwned;
  }, [dispatch, ensureController, ownedSessionIds]);

  const activeTopology = useMemo(() => {
    if (!activeSessionId) return undefined;
    const stored = topologies[activeSessionId];
    if (stored) return stored;
    const legacyView = workspaceState[activeSessionId]?.activeView;
    return legacyView
      ? hydrateOriaCoreWorkspaceTopology(migrateOriaCoreActiveViewToTopology(legacyView))
      : createOriaCoreWorkspacePanelState({ isOpen: true });
  }, [activeSessionId, topologies, workspaceState]);

  const selectedTab = activeTopology?.tabs.find((tab) => tab.id === activeTopology.activeTabId);
  const restoredFileId =
    selectedTab?.kind === 'preview' &&
    selectedTab.id.startsWith('file:') &&
    activeSessionId &&
    !sessionOwnershipPending &&
    ownedSessionIds.includes(activeSessionId) &&
    !workspaceState[activeSessionId]?.previewTabs.some((tab) => tab.id === selectedTab.id)
      ? selectedTab.id
      : null;
  const restoredSkillName = restoredSkillNameFor(selectedTab);
  const [restoreFailure, setRestoreFailure] = useState<{ sessionId: string; tabId: string } | null>(
    null
  );
  const [restoreAttempt, setRestoreAttempt] = useState(0);
  useEffect(() => {
    if (!activeSessionId || !restoredFileId) return;
    const sessionId = activeSessionId;
    const tabId = restoredFileId;
    const path = tabId.slice('file:'.length);
    let active = true;
    const stillSelected = () =>
      active &&
      activeSessionIdRef.current === sessionId &&
      topologiesRef.current[sessionId]?.activeTabId === tabId &&
      !workspaceStateRef.current[sessionId]?.previewTabs.some((tab) => tab.id === tabId);
    setRestoreFailure(null);
    // Stored tabs contain metadata. Re-read the document under its session’s authority.
    void (async () => {
      let resolved: OriaCoreResolvedPreviewTarget | null;
      if (restoredSkillName) {
        if (activeProfile === undefined) throw new Error('Skill profile unavailable');
        const skill = await window.electronAPI.oriaCore.getHubSkillDetail({
          profile: activeProfile,
          name: restoredSkillName,
        });
        resolved =
          skill.path === path && skill.name === restoredSkillName
            ? skillPreviewTarget(skill)
            : null;
      } else {
        resolved = path.startsWith('proposal:')
          ? await restoreProposalDocument(sessionId, path)
          : await resolveSessionPreviewTarget(sessionId, path);
      }
      if (!stillSelected()) return;
      if (resolved?.kind !== 'file') throw new Error('Document unavailable');
      const tab = topologiesRef.current[sessionId]?.tabs.find((entry) => entry.id === tabId);
      dispatch({
        type: 'preview.open',
        sessionId,
        tabId,
        target: resolved,
        label: tab?.title,
        focus: false,
      });
    })().catch(() => {
      if (stillSelected()) setRestoreFailure({ sessionId, tabId });
    });
    return () => {
      active = false;
    };
  }, [activeSessionId, activeProfile, restoredFileId, restoredSkillName, restoreAttempt, dispatch]);

  const restoredFileUnavailable = Boolean(
    restoreFailure &&
    restoreFailure.sessionId === activeSessionId &&
    restoreFailure.tabId === restoredFileId
  );
  const activeState = useMemo(() => {
    const base = (activeSessionId ? workspaceState[activeSessionId] : undefined) ?? EMPTY_SESSION;
    if (!activeSessionId) return base;
    // 0-tab state: no kind to mirror — leave the legacy shadow untouched.
    const kind =
      activeTopology && activeTopology.tabs.length > 0
        ? (activeTopology.tabs.find((tab) => tab.id === activeTopology.activeTabId)?.kind ??
          'files')
        : null;
    const view = kind ? (VIEW_FROM_TAB_KIND[kind] ?? base.activeView) : base.activeView;

    if (restoredFileUnavailable) return { ...base, activeView: view, restoredFileUnavailable };
    return view === base.activeView ? base : { ...base, activeView: view };
  }, [activeSessionId, activeTopology, workspaceState, restoredFileUnavailable]);
  const hidePreview = useCallback(() => {
    controllerRef.current?.cancelPreviewAction();
    const sessionId = activeSessionIdRef.current;
    if (!sessionId) return Promise.resolve(undefined);
    return hideOriaCorePreviewViews(
      sessionId,
      workspaceStateRef.current[sessionId]?.previewTabs.map((tab) => tab.id) ?? []
    ).catch(() => undefined);
  }, []);

  return {
    state: activeState,
    agentTerminals: activeState.agentTerminals,
    previewScopeId: (() => {
      if (!activeSessionId) return null;
      const activePreviewTab = activeState.previewTabs.find(
        (tab) => tab.id === activeState.activePreviewId
      );
      return activePreviewTab && activePreviewTab.target.kind === 'url'
        ? scopeId(activeSessionId, activePreviewTab.id)
        : null;
    })(),
    previewUrl:
      activeState.previewTabs.find((tab) => tab.id === activeState.activePreviewId)?.target.kind ===
      'url'
        ? (
            activeState.previewTabs.find((tab) => tab.id === activeState.activePreviewId)
              ?.target as {
              url: string;
            }
          ).url
        : null,
    bindingError: activeSessionId ? (bindingErrors[activeSessionId] ?? null) : null,
    surfaceError: activeSessionId ? (errors[activeSessionId] ?? null) : null,
    workspaceReady: Boolean(activeSessionId && boundSessionId === activeSessionId),
    workspaceAvailable: Boolean(activeSessionId),
    projectAvailable: Boolean(activeSessionId && activeWorkspaceKind === 'project' && activeCwd),
    hidePreview,
    closePreview: () => {
      // F9 preview chrome: ⌘W close routing. The BrowserView overlay owned
      // by a URL preview hides itself via the preview component lifecycle
      // (bounds-gate invalidation on unmount / view leaving 'preview').
      const sessionId = activeSessionIdRef.current;
      if (!sessionId) return;
      dispatch({ type: 'preview.close', sessionId });
    },
    openActivityBrowser: (url: string) => {
      const sessionId = activeSessionIdRef.current;
      if (!sessionId) return;
      const tabId = 'activity-browser';
      dispatch({
        type: 'preview.open',
        sessionId,
        tabId,
        focus: true,
        target: { kind: 'url', source: 'browser', url, label: url },
      });
      return scopeId(sessionId, tabId);
    },
    openPreview: (target: string, options?: { origin?: 'tab-nav' }) => {
      const sessionId = activeSessionIdRef.current;
      if (!sessionId) return Promise.resolve();
      const topology = topologiesRef.current[sessionId];
      const activeTab = topology?.tabs.find((tab) => tab.id === topology.activeTabId);
      if (
        options?.origin === 'tab-nav' &&
        activeTab &&
        oriaCoreWorkspaceLauncherKind(activeTab) === 'browser'
      ) {
        pendingTabNavigationIdsRef.current.set(sessionId, activeTab.id);
      } else {
        pendingTabNavigationIdsRef.current.delete(sessionId);
      }
      setErrors((current) =>
        reduceOriaCoreSurfaceErrors(current, { type: 'preview.intent', sessionId })
      );
      return ensureController().openPreview(sessionId, target, {
        focus: true,
        ...(options?.origin ? { origin: options.origin } : {}),
      });
    },
    openArtifactPreview: (artifactId: string) => {
      const sessionId = activeSessionIdRef.current;
      const record = getArtifactRecord(artifactId);
      if (!sessionId || !record) return;
      dispatch({
        type: 'preview.open',
        sessionId,
        target: { kind: 'artifact', source: 'chat', label: record.title, artifactId },
        focus: true,
      });
    },
    openProposalPreview: (
      proposal: Proposal,
      selectedOptionId?: string,
      controls?: ProposalStageControls
    ) => {
      const sessionId = activeSessionIdRef.current;
      if (!sessionId) return false;
      const open = (optionId?: string) => {
        if (activeSessionIdRef.current !== sessionId) return false;
        pendingTabNavigationIdsRef.current.delete(sessionId);
        setErrors((current) =>
          reduceOriaCoreSurfaceErrors(current, { type: 'preview.intent', sessionId })
        );
        const { path, inline } = workbenchProposalDocument(proposal, optionId);
        const proposalReview: OriaCoreProposalReview = {
          controls,
          status: proposal.status,
          optionId: selectedProposalOption(proposal, optionId)?.id,
          options: proposal.options,
          selectOption: (id) => {
            const opened = open(id);
            if (opened !== false) controls?.selectOption(id);
          },
        };
        if (path && inline === undefined) {
          return ensureController().openPreview(sessionId, path, { focus: true, proposalReview });
        }
        ensureController().openResolvedPreview(
          sessionId,
          proposalDocumentTarget(proposal, optionId),
          proposalReview
        );
        return true;
      };
      return open(selectedOptionId);
    },
    openSkillPreview: (skill: { name: string; path: string; content: string }) => {
      const sessionId = activeSessionIdRef.current;
      if (!sessionId) return;
      pendingTabNavigationIdsRef.current.delete(sessionId);
      setErrors((current) =>
        reduceOriaCoreSurfaceErrors(current, { type: 'preview.intent', sessionId })
      );
      ensureController().openResolvedPreview(sessionId, skillPreviewTarget(skill));
    },
    reloadPreview: async (target: string) => {
      if (restoredFileId === `file:${target}`) {
        setRestoreAttempt((value) => value + 1);
        return;
      }
      const sessionId = activeSessionId;
      if (!sessionId || sessionOwnershipPending || activeSessionIdRef.current !== sessionId) return;
      const tabId = topologiesRef.current[sessionId]?.activeTabId;
      const tab = workspaceStateRef.current[sessionId]?.previewTabs.find(
        (candidate) => candidate.id === tabId
      );
      if (
        tab?.target.kind !== 'file' ||
        tab.target.virtual ||
        (tab.target.path !== target && tab.target.source !== target)
      )
        return;
      // Watch refreshes must never cancel a foreground open or recreate a closed tab.
      const request = Symbol();
      fileReloadRef.current = request;
      const resolved = await resolveSessionPreviewTarget(sessionId, target).catch(() => null);
      const topology = topologiesRef.current[sessionId];
      if (
        resolved?.kind !== 'file' ||
        fileReloadRef.current !== request ||
        activeSessionIdRef.current !== sessionId ||
        topology?.activeTabId !== tab.id ||
        !workspaceStateRef.current[sessionId]?.previewTabs.includes(tab)
      )
        return;
      dispatch({
        type: 'preview.open',
        sessionId,
        tabId: tab.id,
        target: resolved,
        focus: false,
        proposalReview: tab.proposalReview,
        label: topology.tabs.find((candidate) => candidate.id === tab.id)?.title,
      });
    },
    selectView,
    activateTab,
    ensureSideChatTab,
    ensureExplorerTab,
    updateTabState,
    ensurePreviewTab,
    ensureFilePreviewTab,
    closeTab,
    renameTab,
    tabs: activeTopology?.tabs ?? [],
    activeTabId: activeTopology?.activeTabId ?? null,
    selectTerminal: (terminalId: string) => {
      const sessionId = activeSessionIdRef.current;
      if (sessionId) dispatch({ type: 'terminal.select', sessionId, terminalId });
    },
    closeTerminal: (terminalId: string) => {
      const sessionId = activeSessionIdRef.current;
      if (sessionId) dispatch({ type: 'terminal.close', sessionId, processId: terminalId });
    },
  };
}
