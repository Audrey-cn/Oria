/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OriaCoreWorkspaceTabStrip } from '../../src/modules/oria-shell/components/OriaCoreWorkspaceTabStrip';
import { useOriaCoreWorkspacePanel } from '../../src/modules/oria-shell/hooks/useOriaCoreWorkspacePanel';
import {
  createOriaCoreWorkspacePanelState,
  ensureOriaCoreWorkspaceSingletonTab,
  hydrateOriaCoreWorkspaceTopology,
  isOriaCoreSingletonTabKind,
  openOriaCoreWorkspaceTab,
  oriaCoreWorkspaceTopology,
  readOriaCoreWorkspaceTopologies,
  reorderOriaCoreWorkspaceTabs,
  togglePinOriaCoreWorkspaceTab,
  updateOriaCoreWorkspaceTab,
  writeOriaCoreWorkspaceTopology,
  ORIA_CORE_WORKSPACE_TOPOLOGY_STORAGE_KEY,
  type OriaCoreWorkspacePanelState,
} from '../../src/modules/oria-shell/model/oria-core-workspace-topology';
import { createDesktopSurfaceMock } from './helpers/oria-core-desktop-surface-mock';

vi.mock('../../src/modules/chat-shell', () => ({ useTerminalSessions: () => ({ sessions: [] }) }));
vi.mock('../../src/stores/useArtifactRegistry', () => ({ useArtifactsForSession: () => [] }));

function tabState() {
  let state = createOriaCoreWorkspacePanelState();
  state = openOriaCoreWorkspaceTab(state, { kind: 'files', pinned: true });
  state = openOriaCoreWorkspaceTab(state, { kind: 'changes', pinned: true });
  state = openOriaCoreWorkspaceTab(state, { kind: 'terminal', id: 'terminal' });
  return ensureOriaCoreWorkspaceSingletonTab(state, { kind: 'ssh' });
}

const tabIds = (state: OriaCoreWorkspacePanelState) => state.tabs.map((tab) => tab.id);

function panelOptions(state: OriaCoreWorkspacePanelState) {
  return {
    desktop: createDesktopSurfaceMock({ tabs: state.tabs, activeTabId: state.activeTabId }),
    projectsController: { projectTerminalTarget: null },
    projectTerminalWorkspace: null,
    activeSession: { id: 'session' },
    projection: { activeSessionId: 'session', messages: [] },
    sidebarAutomations: [],
    closeRightPanel: vi.fn(),
    setIsRightPanelOpen: vi.fn(),
    setPendingSideChatCloseTabId: vi.fn(),
    settings: { language: 'en' },
    isRightPanelOpen: true,
  } as Parameters<typeof useOriaCoreWorkspacePanel>[0];
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('Wave R4 workspace tab manager', () => {
  it('reorders within each group and moves pin toggles to the group boundary', () => {
    const state = tabState();
    expect(isOriaCoreSingletonTabKind('ssh')).toBe(true);
    expect(reorderOriaCoreWorkspaceTabs(state, 'files', 'ssh')).toBe(state);
    expect(reorderOriaCoreWorkspaceTabs(state, 'missing', 'ssh')).toBe(state);
    expect(tabIds(reorderOriaCoreWorkspaceTabs(state, 'files', 'changes'))).toEqual([
      'changes',
      'files',
      'terminal',
      'ssh',
    ]);
    const reordered = reorderOriaCoreWorkspaceTabs(state, 'terminal', 'ssh');
    expect(tabIds(reordered)).toEqual(['files', 'changes', 'ssh', 'terminal']);
    const pinned = togglePinOriaCoreWorkspaceTab(reordered, 'terminal');
    expect(tabIds(pinned)).toEqual(['files', 'changes', 'terminal', 'ssh']);
    expect(pinned.tabs[2].pinned).toBe(true);
    const unpinned = togglePinOriaCoreWorkspaceTab(pinned, 'files');
    expect(tabIds(unpinned)).toEqual(['changes', 'terminal', 'files', 'ssh']);
    expect(unpinned.tabs[2].pinned).toBe(false);
    expect(unpinned.activeTabId).toBe(state.activeTabId);
  });

  it('round-trips metadata, including a URL changed in place, through localStorage', () => {
    const props: Record<string, unknown> = { url: 'https://example.com/new', flags: [true, null] };
    props.loop = props;
    props.callback = () => {};
    const state = openOriaCoreWorkspaceTab(tabState(), {
      kind: 'preview',
      id: 'url:https://example.com/old',
      title: 'Renamed browser',
      pinned: true,
      props,
      state: { zoom: 1.25, selection: { key: 'value' } },
    });
    writeOriaCoreWorkspaceTopology('session', oriaCoreWorkspaceTopology(state));
    const restored = hydrateOriaCoreWorkspaceTopology(readOriaCoreWorkspaceTopologies().session);
    expect(tabIds(restored)).toEqual(['files', 'changes', state.activeTabId, 'terminal', 'ssh']);
    expect(restored.activeTabId).toBe(state.activeTabId);
    expect(restored.tabs[2]).toMatchObject({
      kind: 'preview',
      title: 'Renamed browser',
      pinned: true,
      props: { url: 'https://example.com/new', flags: [true, null] },
      state: { zoom: 1.25, selection: { key: 'value' } },
    });
    expect(restored.tabs[2].props).toEqual({ url: 'https://example.com/new', flags: [true, null] });
  });

  it('loads a legacy tabIds-only topology, deduplicating and repairing selection', () => {
    localStorage.setItem(
      ORIA_CORE_WORKSPACE_TOPOLOGY_STORAGE_KEY,
      JSON.stringify({
        session: {
          right: { tabIds: ['ssh', 'files', 'files', 'unknown'], activeTabId: 'unknown' },
        },
      })
    );
    const restored = hydrateOriaCoreWorkspaceTopology(readOriaCoreWorkspaceTopologies().session);
    expect(tabIds(restored)).toEqual(['ssh', 'files']);
    expect(restored.activeTabId).toBe('ssh');
    expect(restored.tabs[0]).toMatchObject({ title: 'SSH', kind: 'ssh', pinned: false });
  });

  it('opens and reuses the SSH singleton from the panel launcher', () => {
    let state = createOriaCoreWorkspacePanelState();
    const options = panelOptions(state);
    options.desktop.updateTabState = (id, payload) => {
      state = updateOriaCoreWorkspaceTab(state, id, { state: payload });
    };
    const { result } = renderHook(() => useOriaCoreWorkspacePanel(options));
    act(() => result.current.openSidePanelTab('ssh'));
    state = updateOriaCoreWorkspaceTab(state, 'ssh', { title: 'Remote hosts' });
    act(() => result.current.openSidePanelTab('ssh'));
    expect(tabIds(state)).toEqual(['ssh']);
    expect(state.activeTabId).toBe('ssh');
    expect(state.tabs[0].title).toBe('Remote hosts');
  });

  it('wires drag and context-menu pinning through the panel with the existing strip props', () => {
    let state = tabState();
    const options = panelOptions(state);
    const desktop = {
      ...options.desktop,
      updateTabState: (id: string, payload: Record<string, unknown>) => {
        state = updateOriaCoreWorkspaceTab(state, id, { state: payload });
      },
    };
    function Harness() {
      const panel = useOriaCoreWorkspacePanel({
        ...options,
        desktop: { ...desktop, tabs: state.tabs, activeTabId: state.activeTabId },
      });
      return (
        <OriaCoreWorkspaceTabStrip
          language="zh"
          tabs={panel.workspaceTabs}
          activeTabId={panel.workspaceActiveTabId}
          onActivateTab={panel.activateWorkspaceTab}
          onCloseTab={panel.closeWorkspaceTab}
        />
      );
    }
    const { container, rerender } = render(<Harness />);
    const chip = (id: string) =>
      container.querySelector(`[data-oria-core-workspace-tab-item="${id}"]`)!;
    const transfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' };
    expect(screen.getByRole('tab', { name: 'SSH 远程' })).toBeTruthy();
    expect(chip('files').querySelector('[data-oria-core-workspace-tab-close]')).toBeNull();
    expect(chip('files').querySelector('svg.lucide-pin')).toBeTruthy();
    expect(chip('terminal').getAttribute('draggable')).toBe('true');
    fireEvent.dragStart(chip('terminal'), { dataTransfer: transfer });
    fireEvent.dragOver(chip('files'), { dataTransfer: transfer });
    expect(chip('files').querySelector('[data-oria-core-workspace-tab-drop-indicator]')).toBeNull();
    fireEvent.dragOver(chip('ssh'), { dataTransfer: transfer });
    expect(chip('ssh').querySelector('[data-oria-core-workspace-tab-drop-indicator]')).toBeTruthy();
    fireEvent.dragEnd(chip('terminal'));
    expect(chip('ssh').querySelector('[data-oria-core-workspace-tab-drop-indicator]')).toBeNull();
    expect(tabIds(state)).toEqual(['files', 'changes', 'terminal', 'ssh']);
    fireEvent.dragStart(chip('terminal'), { dataTransfer: transfer });
    fireEvent.dragOver(chip('ssh'), { dataTransfer: transfer });
    fireEvent.drop(chip('ssh'), { dataTransfer: transfer });
    expect(tabIds(state)).toEqual(['files', 'changes', 'ssh', 'terminal']);
    rerender(<Harness />);
    fireEvent.contextMenu(chip('terminal'));
    fireEvent.click(screen.getByRole('button', { name: '固定标签页' }));
    rerender(<Harness />);
    expect(state.tabs[2]).toMatchObject({ id: 'terminal', pinned: true });
    fireEvent.contextMenu(chip('terminal'));
    fireEvent.click(screen.getByRole('button', { name: '取消固定' }));
    expect(state.tabs[2]).toMatchObject({ id: 'terminal', pinned: false });
  });

  it('skips pinned tabs in both bulk-close operations', () => {
    const options = panelOptions(tabState());
    const { result } = renderHook(() => useOriaCoreWorkspacePanel(options));
    act(() => result.current.closeOtherWorkspaceTabs('ssh'));
    expect(options.desktop.closeTab).toHaveBeenCalledExactlyOnceWith('terminal');
    vi.mocked(options.desktop.closeTab).mockClear();
    act(() => result.current.closeWorkspaceTabsToRight('files'));
    expect(vi.mocked(options.desktop.closeTab).mock.calls).toEqual([['terminal'], ['ssh']]);
  });

  it('switches by number or wrapped bracket shortcuts only while expanded and outside editors', () => {
    const options = panelOptions(tabState());
    const { rerender } = renderHook(() => useOriaCoreWorkspacePanel(options));
    const activate = vi.mocked(options.desktop.activateTab);
    fireEvent.keyDown(window, { metaKey: true, key: '2' });
    fireEvent.keyDown(window, { ctrlKey: true, key: '9' });
    fireEvent.keyDown(window, { ctrlKey: true, key: '8' });
    fireEvent.keyDown(window, { metaKey: true, shiftKey: true, key: '{', code: 'BracketLeft' });
    fireEvent.keyDown(window, { metaKey: true, shiftKey: true, key: '}', code: 'BracketRight' });
    expect(activate.mock.calls).toEqual([['changes'], ['ssh'], ['terminal'], ['files']]);
    activate.mockClear();
    const edits = render(
      <>
        <input />
        <textarea />
        <div contentEditable />
      </>
    );
    // Browser edits are descendants of the editable host, outside React's tree.
    const text = document.createElement('span');
    text.textContent = 'Editor';
    edits.container.querySelector('[contenteditable]')!.append(text);
    for (const target of [
      edits.container.querySelector('input')!,
      edits.container.querySelector('textarea')!,
      screen.getByText('Editor'),
    ]) {
      fireEvent.keyDown(target, { metaKey: true, key: '1' });
    }
    options.isRightPanelOpen = false;
    rerender();
    fireEvent.keyDown(window, { metaKey: true, key: '1' });
    expect(activate).not.toHaveBeenCalled();
  });
});
