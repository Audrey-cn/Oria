import { describe, expect, it } from 'vitest';
import {
  ORIA_CORE_RIGHT_PANEL_WIDTH_STORAGE_KEY,
  ORIA_CORE_WORKSPACE_TOPOLOGY_STORAGE_KEY,
  activateOriaCoreWorkspaceTab,
  closeOriaCoreWorkspaceTab,
  clearOriaCoreRightPanelWidthRatio,
  createOriaCoreWorkspacePanelState,
  createOriaCoreWorkspaceTabId,
  ensureOriaCoreWorkspaceSingletonTab,
  oriaCoreWorkspaceTabKindFromId,
  oriaCoreWorkspaceTopology,
  hydrateOriaCoreWorkspaceTopology,
  migrateOriaCoreActiveViewToTopology,
  navigateOriaCorePreviewTab,
  normalizeOriaCoreWorkspace,
  openOriaCoreWorkspaceTab,
  readOriaCoreRightPanelOpen,
  readOriaCoreRightPanelWidth,
  readOriaCoreRightPanelWidthRatio,
  readOriaCoreWorkspaceTopologies,
  removeOriaCoreWorkspaceTopology,
  resolveOriaCoreRightPanelWidth,
  writeOriaCoreRightPanelOpen,
  writeOriaCoreRightPanelWidthRatio,
  writeOriaCoreWorkspaceTopology,
  type OriaCoreWorkspacePanelState,
  type OriaCoreWorkspaceStorage,
} from '../../src/modules/oria-shell/model/oria-core-workspace-topology';

function tabIds(state: OriaCoreWorkspacePanelState) {
  return state.tabs.map((tab) => tab.id);
}

function openFiles(state: OriaCoreWorkspacePanelState) {
  return openOriaCoreWorkspaceTab(state, { kind: 'files' });
}

function openTerminal(state: OriaCoreWorkspacePanelState, sessionId: string) {
  return openOriaCoreWorkspaceTab(state, { kind: 'terminal', props: { sessionId } });
}

class MemoryStorage implements OriaCoreWorkspaceStorage {
  private store = new Map<string, string>();
  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.store.set(key, value);
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
}

describe('hermes workspace topology', () => {
  it('navigateOriaCorePreviewTab 原地改写激活 preview tab（2026-08-27 勘误 #2：不再双 tab）', () => {
    let state = createOriaCoreWorkspacePanelState({ isOpen: true });
    // 空态 tab（+ 菜单 → 浏览器）
    state = {
      ...state,
      tabs: [
        ...state.tabs,
        {
          id: 'preview',
          kind: 'preview' as const,
          title: 'New tab',
          props: undefined,
          state: undefined,
          source: 'manual' as const,
          closable: true,
          pinned: false,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      activeTabId: 'preview',
    };

    const navigated = navigateOriaCorePreviewTab(
      state,
      'preview',
      'https://example.com',
      'Example'
    );
    expect(tabIds(navigated)).toEqual(['preview']);
    expect(navigated.activeTabId).toBe('preview');
    expect(navigated.tabs[0]?.props).toEqual({ url: 'https://example.com' });
    expect(navigated.tabs[0]?.title).toBe('Example');
    // oriaCoreWorkspaceTabKindFromId 往返（持久化兼容）
    const redirected = navigateOriaCorePreviewTab(
      navigated,
      'preview',
      'https://example.com/final',
      'Final'
    );
    expect(tabIds(redirected)).toEqual(['preview']);
    expect(redirected.activeTabId).toBe('preview');
    expect(redirected.tabs[0]?.props).toEqual({ url: 'https://example.com/final' });
    expect(redirected.tabs[0]?.createdAt).toBe(1);
    expect(oriaCoreWorkspaceTabKindFromId(redirected.tabs[0]!.id)).toBe('preview');
  });

  it('navigateOriaCorePreviewTab 对非 preview/不存在 tab 是 no-op', () => {
    const files = openFiles(createOriaCoreWorkspacePanelState({ isOpen: true }));
    expect(navigateOriaCorePreviewTab(files, 'files', 'https://example.com')).toBe(files);
    expect(navigateOriaCorePreviewTab(files, 'missing', 'https://example.com')).toBe(files);
  });
  it('boots as an open 0-tab panel with a null active tab (Codex empty state)', () => {
    const state = createOriaCoreWorkspacePanelState();
    expect(tabIds(state)).toEqual([]);
    expect(state.activeTabId).toBeNull();
    expect(state.isOpen).toBe(true);
    expect(state.homeState).toEqual({ isOpen: true });
  });

  it('opens a panel tab onto the empty state', () => {
    const state = openFiles(createOriaCoreWorkspacePanelState());
    expect(tabIds(state)).toEqual(['files']);
    expect(state.activeTabId).toBe('files');
  });

  it('keeps singleton kinds single and activates the existing one', () => {
    let state = createOriaCoreWorkspacePanelState();
    state = ensureOriaCoreWorkspaceSingletonTab(state, { kind: 'files' });
    state = ensureOriaCoreWorkspaceSingletonTab(state, { kind: 'files' });
    expect(tabIds(state)).toEqual(['files']);
    expect(state.activeTabId).toBe('files');
  });

  it('keeps multi-instance kinds open as separate tabs', () => {
    let state = createOriaCoreWorkspacePanelState();
    state = openTerminal(state, 'pty-1');
    state = openTerminal(state, 'pty-2');
    expect(tabIds(state)).toEqual(['terminal:pty-1', 'terminal:pty-2']);
    expect(state.activeTabId).toBe('terminal:pty-2');
  });

  it('activates an existing tab by id', () => {
    let state = openFiles(createOriaCoreWorkspacePanelState());
    state = openOriaCoreWorkspaceTab(state, { kind: 'changes' });
    state = activateOriaCoreWorkspaceTab(state, 'files');
    expect(state.activeTabId).toBe('files');
  });

  it('activates the right neighbour when an active tab is closed', () => {
    let state = openFiles(createOriaCoreWorkspacePanelState());
    state = openTerminal(state, 'pty-1');
    state = activateOriaCoreWorkspaceTab(state, 'files');
    state = closeOriaCoreWorkspaceTab(state, 'files');
    expect(tabIds(state)).toEqual(['terminal:pty-1']);
    expect(state.activeTabId).toBe('terminal:pty-1');
  });

  it('closing the last tab leaves an open 0-tab empty state (Codex semantics)', () => {
    let state = openFiles(createOriaCoreWorkspacePanelState());
    state = closeOriaCoreWorkspaceTab(state, 'files');
    expect(tabIds(state)).toEqual([]);
    expect(state.activeTabId).toBeNull();
    expect(state.isOpen).toBe(true);
  });

  it('drops unknown kinds without reordering the survivor list', () => {
    const state = normalizeOriaCoreWorkspace({
      isOpen: true,
      activeTabId: 'changes',
      tabs: [
        { id: 'files', kind: 'files', title: 'Files', source: 'manual', closable: true },
        { id: 'whats-this', kind: 'browser', title: 'Web', source: 'manual', closable: true },
        { id: 'changes', kind: 'changes', title: 'Changes', source: 'manual', closable: true },
      ],
      homeState: { isOpen: false },
    });
    expect(tabIds(state)).toEqual(['files', 'changes']);
    expect(state.activeTabId).toBe('changes');
  });

  it('throws away unknown dupes and repairs an unknown active tab to the first tab', () => {
    const state = normalizeOriaCoreWorkspace({
      isOpen: true,
      activeTabId: 'browser:https://example.com',
      tabs: [
        { id: 'whats-this', kind: 'browser', title: 'Web', source: 'manual', closable: true },
        { id: 'files', kind: 'files', title: 'Files', source: 'manual', closable: true },
        { id: 'files', kind: 'files', title: 'Files again', source: 'manual', closable: true },
      ],
      homeState: { isOpen: false },
    });
    expect(tabIds(state)).toEqual(['files']);
    expect(state.activeTabId).toBe('files');
  });

  it('round-trips through the persisted projection, deriving kinds from ids', () => {
    let state = createOriaCoreWorkspacePanelState();
    state = openFiles(state);
    state = openTerminal(state, 'pty-1');
    state = openOriaCoreWorkspaceTab(state, {
      kind: 'preview',
      props: { url: 'https://example.com' },
    });
    const projection = oriaCoreWorkspaceTopology(state);
    const restored = hydrateOriaCoreWorkspaceTopology(projection);
    expect(tabIds(restored)).toEqual(tabIds(state));
    expect(restored.activeTabId).toBe(state.activeTabId);
    expect(restored.tabs.map((tab) => tab.kind)).toEqual(['files', 'terminal', 'preview']);
    expect(restored.tabs.every((tab) => tab.source === 'restored')).toBe(true);
  });

  it('prunes unknown ids while hydrating and repairs a pruned active tab', () => {
    const restored = hydrateOriaCoreWorkspaceTopology({
      right: {
        tabIds: ['files', 'terminal:pty-1', 'review:1', 'nonsense'],
        activeTabId: 'review:1',
      },
    });
    expect(tabIds(restored)).toEqual(['files', 'terminal:pty-1']);
    expect(restored.activeTabId).toBe('files');
  });

  it('migrates each legacy active view into a single-view topology', () => {
    const migrated = migrateOriaCoreActiveViewToTopology('changes');
    expect(migrated.right).toEqual({
      tabIds: ['changes'],
      activeTabId: 'changes',
    });
    expect(migrateOriaCoreActiveViewToTopology('preview').right.activeTabId).toBe('preview');
    expect(migrateOriaCoreActiveViewToTopology('terminal').right.activeTabId).toBe('terminal');
  });

  it('rehydrates the migrated default with the single view tab', () => {
    const restored = hydrateOriaCoreWorkspaceTopology(
      migrateOriaCoreActiveViewToTopology('terminal')
    );
    expect(restored.tabs.map((tab) => tab.kind)).toEqual(['terminal']);
    expect(restored.activeTabId).toBe('terminal');
  });

  it('derives a deterministic id for singletons and a prefixed id for instances', () => {
    expect(createOriaCoreWorkspaceTabId('files')).toBe('files');
    expect(createOriaCoreWorkspaceTabId('terminal', { sessionId: 'pty-9' })).toBe('terminal:pty-9');
    expect(createOriaCoreWorkspaceTabId('preview', { url: 'https://a.com' })).toBe(
      'url:https://a.com'
    );
    expect(createOriaCoreWorkspaceTabId('preview', { artifactId: 'art-1' })).toBe('artifact:art-1');
    expect(createOriaCoreWorkspaceTabId('preview', { path: '/tmp/x.ts' })).toBe('file:/tmp/x.ts');
  });

  it('derives the tab kind back from an id', () => {
    expect(oriaCoreWorkspaceTabKindFromId('chat')).toBeNull();
    expect(oriaCoreWorkspaceTabKindFromId('subagents')).toBeNull();
    expect(oriaCoreWorkspaceTabKindFromId('terminal:pty-1')).toBe('terminal');
    expect(oriaCoreWorkspaceTabKindFromId('file:/a/b.ts')).toBe('preview');
    expect(oriaCoreWorkspaceTabKindFromId('artifact:art-1')).toBe('preview');
    expect(oriaCoreWorkspaceTabKindFromId('browser:https://a')).toBeNull();
  });

  it('persists and restores the topology per session', () => {
    const storage = new MemoryStorage();
    const topology = oriaCoreWorkspaceTopology(openFiles(createOriaCoreWorkspacePanelState()));
    writeOriaCoreWorkspaceTopology('session-1', topology, storage);
    expect(readOriaCoreWorkspaceTopologies(storage)['session-1']).toEqual(topology);
  });

  it('ignores corrupt persisted topology', () => {
    const storage = new MemoryStorage();
    storage.setItem(ORIA_CORE_WORKSPACE_TOPOLOGY_STORAGE_KEY, '{not json');
    expect(readOriaCoreWorkspaceTopologies(storage)).toEqual({});
    storage.setItem(ORIA_CORE_WORKSPACE_TOPOLOGY_STORAGE_KEY, JSON.stringify({ a: { right: 1 } }));
    expect(readOriaCoreWorkspaceTopologies(storage)).toEqual({});
  });

  it('caps the persisted topology record and removes a session on demand', () => {
    const storage = new MemoryStorage();
    for (let index = 0; index < 41; index += 1) {
      writeOriaCoreWorkspaceTopology(
        `session-${index}`,
        { right: { tabIds: ['chat'], activeTabId: 'chat' } },
        storage
      );
    }
    const stored = readOriaCoreWorkspaceTopologies(storage);
    expect(Object.keys(stored)).toHaveLength(40);
    expect(stored['session-40']).toBeDefined();
    expect(stored['session-0']).toBeUndefined();
    removeOriaCoreWorkspaceTopology('session-40', storage);
    expect(readOriaCoreWorkspaceTopologies(storage)['session-40']).toBeUndefined();
  });

  it('resolves content-aware panel defaults with ratio, absolute, and chat-width guardrails', () => {
    expect(resolveOriaCoreRightPanelWidth(null, 1440, 'files')).toBe(576);
    expect(resolveOriaCoreRightPanelWidth(undefined, 1440, 'terminal')).toBe(576);
    expect(resolveOriaCoreRightPanelWidth(null, 1440, 'preview')).toBe(691);
    expect(resolveOriaCoreRightPanelWidth(null, 1440, 'changes')).toBe(691);
    expect(resolveOriaCoreRightPanelWidth(0.5, 1440, 'files')).toBe(720);
    expect(resolveOriaCoreRightPanelWidth(0.1, 1440, 'preview')).toBe(360);
    expect(resolveOriaCoreRightPanelWidth(0.2, 2560, 'files')).toBe(512);
    expect(resolveOriaCoreRightPanelWidth(0.9, 1440, 'files')).toBe(920);
    expect(resolveOriaCoreRightPanelWidth(0.9, 1200, 'files')).toBe(780);
    expect(resolveOriaCoreRightPanelWidth(null, 900, 'files')).toBe(360);
    expect(resolveOriaCoreRightPanelWidth(null, 800, 'preview')).toBe(380);
    expect(resolveOriaCoreRightPanelWidth(null, 640, 'files')).toBe(220);
  });

  it('persists and clears custom panel width ratios so the current content default can resume', () => {
    const storage = new MemoryStorage();
    writeOriaCoreRightPanelWidthRatio(1440, 504, storage);
    expect(readOriaCoreRightPanelWidthRatio(storage)).toBe(0.35);
    clearOriaCoreRightPanelWidthRatio(storage);
    expect(storage.getItem(ORIA_CORE_RIGHT_PANEL_WIDTH_STORAGE_KEY)).toBeNull();
    expect(readOriaCoreRightPanelWidthRatio(storage)).toBeNull();
    expect(
      resolveOriaCoreRightPanelWidth(readOriaCoreRightPanelWidthRatio(storage), 1440, 'files')
    ).toBe(576);
    expect(
      resolveOriaCoreRightPanelWidth(readOriaCoreRightPanelWidthRatio(storage), 1440, 'preview')
    ).toBe(691);
  });

  it('reads the legacy pixel width without using it as a custom ratio', () => {
    const storage = new MemoryStorage();
    storage.setItem('new-cc:right-panel-width:v1', '520');
    expect(readOriaCoreRightPanelWidth(storage)).toBe(520);
    expect(readOriaCoreRightPanelWidthRatio(storage)).toBeNull();
    storage.setItem('new-cc:right-panel-width:v1', 'not-a-number');
    expect(readOriaCoreRightPanelWidth(storage)).toBeNull();
  });

  it('persists and restores the panel open flag, defaulting to closed', () => {
    const storage = new MemoryStorage();
    expect(readOriaCoreRightPanelOpen(storage)).toBe(false);
    writeOriaCoreRightPanelOpen(true, storage);
    expect(readOriaCoreRightPanelOpen(storage)).toBe(true);
    writeOriaCoreRightPanelOpen(false, storage);
    expect(readOriaCoreRightPanelOpen(storage)).toBe(false);
    storage.setItem('new-cc:right-panel-open:v1', 'garbage');
    expect(readOriaCoreRightPanelOpen(storage)).toBe(false);
  });
});
