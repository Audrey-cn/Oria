/** @vitest-environment jsdom */
import { act } from 'react';
import { cleanup, fireEvent, renderHook, screen } from '@testing-library/react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useOriaCoreWorkspacePanel } from '../../src/modules/oria-shell/hooks/useOriaCoreWorkspacePanel';
import { oriaCoreInvalidationBus } from '../../src/modules/oria-shell/model/oriaCoreInvalidationBus';
import { createDesktopSurfaceMock } from './helpers/oria-core-desktop-surface-mock';
import type { OriaCoreWorkspaceTab } from '../../src/modules/oria-shell/model/oria-core-workspace-topology';
import {
  discardOriaCoreFileDraft,
  oriaCoreFileEditorKey,
  useOriaCoreFileEditor,
} from '../../src/modules/oria-shell/hooks/useOriaCoreFileEditor';

vi.mock('../../src/modules/chat-shell', () => ({
  useTerminalSessions: () => ({ sessions: [], setActiveSessionId: vi.fn() }),
  parseWorkspaceFileLink: (path: string) => ({ path }),
}));
vi.mock('../../src/stores/useArtifactRegistry', () => ({ useArtifactsForSession: () => [] }));
vi.mock('../../src/modules/oria-shell/components/OriaCoreWorkspaceTabStrip', () => ({
  useOriaCoreWorkspaceAddMenu: () => ({}),
}));

const terminalTab: OriaCoreWorkspaceTab = {
  id: 'terminal',
  kind: 'terminal',
  title: 'Terminal',
  source: 'manual',
  closable: true,
  createdAt: 0,
  updatedAt: 0,
};

describe('Hermes workspace panel empty topology', () => {
  let host: HTMLDivElement;
  let root: Root;
  let panel: ReturnType<typeof useOriaCoreWorkspacePanel>;
  let fileEditor: ReturnType<typeof useOriaCoreFileEditor>;
  const fileKey = oriaCoreFileEditorKey('session', '/workspace', '/workspace/a.ts');
  let desktop: ReturnType<typeof createDesktopSurfaceMock>;
  let open: boolean;
  let options: Parameters<typeof useOriaCoreWorkspacePanel>[0];
  const closeRightPanel = vi.fn(() => {
    open = false;
  });
  const setIsRightPanelOpen = vi.fn((value: boolean | ((current: boolean) => boolean)) => {
    open = typeof value === 'function' ? value(open) : value;
  });

  function Harness() {
    fileEditor = useOriaCoreFileEditor(fileKey, 'original');
    panel = useOriaCoreWorkspacePanel({ ...options, desktop });
    return panel.fileCloseConfirmation;
  }
  function render() {
    act(() => root.render(<Harness />));
  }

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    open = true;
    closeRightPanel.mockClear();
    setIsRightPanelOpen.mockClear();
    desktop = createDesktopSurfaceMock();
    options = {
      desktop,
      projectsController: { projectTerminalTarget: null, clearProjectTerminalTarget: vi.fn() },
      projectTerminalWorkspace: null,
      activeSession: { id: 'session', workspaceRoot: '/workspace' },
      projection: { activeSessionId: 'session', messages: [], processLifecycle: undefined },
      sidebarAutomations: [],
      closeRightPanel,
      setIsRightPanelOpen,
      setPendingSideChatCloseTabId: vi.fn(),
      settings: { language: 'en' },
    } as unknown as Parameters<typeof useOriaCoreWorkspacePanel>[0];
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => discardOriaCoreFileDraft(fileKey));
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it('starts empty and collapsed without seeding a terminal', () => {
    render();
    expect(panel.workspaceTabs).toEqual([]);
    expect(open).toBe(false);
    expect(desktop.selectView).not.toHaveBeenCalled();
  });

  it('allows explicitly expanding the right panel when 0 tabs are open', () => {
    render();
    expect(open).toBe(false);
    options.isRightPanelOpen = true;
    open = true;
    render();
    expect(open).toBe(true);
    expect(closeRightPanel).toHaveBeenCalledTimes(1);
  });

  it('expands when the first asynchronously opened URL or artifact tab arrives', () => {
    render();
    desktop = createDesktopSurfaceMock({
      tabs: [{ ...terminalTab, id: 'preview', kind: 'preview' }],
    });
    render();
    expect(open).toBe(true);
  });

  it('opens an explicitly requested first tool tab', () => {
    render();
    act(() => panel.openSidePanelTab('terminal'));
    expect(open).toBe(true);
    expect(desktop.selectView).toHaveBeenCalledWith('terminal');
  });

  it('keeps an existing tab set collapsed when switching to its session', () => {
    render();
    options.activeSession = { id: 'other-session' } as typeof options.activeSession;
    desktop = createDesktopSurfaceMock({ tabs: [terminalTab] });
    render();
    expect(open).toBe(false);
  });

  it('collapses after the last tab is actually removed', () => {
    desktop = createDesktopSurfaceMock({ tabs: [terminalTab] });
    render();
    act(() => panel.closeWorkspaceTab('terminal'));
    expect(desktop.closeTab).toHaveBeenCalledWith('terminal');
    desktop = createDesktopSurfaceMock({ tabs: [] });
    render();
    expect(open).toBe(false);
    expect(panel.workspaceTabs).toEqual([]);
  });

  it('does not collapse based on a stale close request if the topology retains its tab', () => {
    desktop = createDesktopSurfaceMock({ tabs: [{ ...terminalTab, closable: false }] });
    render();
    act(() => panel.closeWorkspaceTab('terminal'));
    expect(open).toBe(true);
  });

  it('preserves explicitly invoked standalone project terminal mode', () => {
    options.projectTerminalWorkspace = {
      cwd: '/project',
      terminalScope: { kind: 'project', projectId: 'project' },
    } as unknown as NonNullable<typeof options.projectTerminalWorkspace>;
    render();
    expect(panel.workspaceTabs.map((tab) => tab.kind)).toEqual(['terminal']);
    expect(open).toBe(true);
    expect(closeRightPanel).not.toHaveBeenCalled();
  });

  it.each(['single', 'others', 'right'] as const)(
    'guards dirty files in the actual %s close controller',
    (method) => {
      const fileTab: OriaCoreWorkspaceTab = {
        ...terminalTab,
        id: 'file:a',
        kind: 'preview',
        title: 'a.ts',
      };
      const protectedTab = { ...fileTab, id: 'file:protected', closable: false };
      const sideChat = { ...terminalTab, id: 'side-chat', kind: 'side-chat' as const };
      desktop = createDesktopSurfaceMock({
        tabs: [terminalTab, fileTab, protectedTab, sideChat],
        state: {
          ...desktop.state,
          previewTabs: [
            {
              id: fileTab.id,
              target: {
                kind: 'file',
                source: '/workspace/a.ts',
                path: '/workspace/a.ts',
                label: 'a.ts',
                previewKind: 'text',
                language: 'typescript',
                content: 'original',
                byteSize: 8,
                truncated: false,
              },
            },
          ],
        },
      });
      render();
      act(() => fileEditor.setContent('unsaved'));
      expect(panel.dirtyFileTabIds.has(fileTab.id)).toBe(true);
      const close = () =>
        act(() => {
          if (method === 'single') panel.closeWorkspaceTab(fileTab.id);
          if (method === 'others') panel.closeOtherWorkspaceTabs(terminalTab.id);
          if (method === 'right') panel.closeWorkspaceTabsToRight(terminalTab.id);
        });
      close();
      expect(screen.getByRole('alertdialog')).toBeTruthy();
      expect(desktop.closeTab).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(fileEditor.content).toBe('unsaved');
      expect(desktop.closeTab).not.toHaveBeenCalled();
      close();
      fireEvent.click(screen.getByRole('button', { name: 'Discard & Close' }));
      expect(desktop.closeTab).toHaveBeenCalledExactlyOnceWith(fileTab.id);
      expect(fileEditor.content).toBe('original');
      expect(panel.dirtyFileTabIds.size).toBe(0);
    }
  );
});

function deferredWorkspace<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function workspaceChanges(count: number) {
  return {
    rootPath: '/workspace',
    changedFiles: Array.from({ length: count }, (_, index) => ({
      path: `file-${index}.ts`,
      kind: 'modified',
    })),
  };
}

describe('Hermes always-live workspace changes', () => {
  const readWorkspaceChanges = vi.fn();
  let options: Parameters<typeof useOriaCoreWorkspacePanel>[0];

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
    oriaCoreInvalidationBus.resetForTests();
    readWorkspaceChanges.mockReset().mockResolvedValue(workspaceChanges(0));
    vi.stubGlobal('electronAPI', { oriaCore: { readWorkspaceChanges } });
    options = {
      desktop: createDesktopSurfaceMock(),
      projectsController: { projectTerminalTarget: null, clearProjectTerminalTarget: vi.fn() },
      projectTerminalWorkspace: null,
      activeSession: { id: 'session', workspaceRoot: '/workspace' },
      projection: { activeSessionId: 'session', messages: [], processLifecycle: undefined },
      sidebarAutomations: [],
      closeRightPanel: vi.fn(),
      setIsRightPanelOpen: vi.fn(),
      setPendingSideChatCloseTabId: vi.fn(),
      settings: { language: 'en' },
      isRightPanelOpen: false,
    } as unknown as Parameters<typeof useOriaCoreWorkspacePanel>[0];
  });

  afterEach(() => {
    cleanup();
    oriaCoreInvalidationBus.resetForTests();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function invalidate() {
    await act(async () => {
      oriaCoreInvalidationBus.emit(['workspace']);
      await vi.advanceTimersByTimeAsync(200);
    });
  }

  it('updates the overview badge and mutation version while the right panel is closed', async () => {
    readWorkspaceChanges.mockResolvedValueOnce(workspaceChanges(1));
    const { result } = renderHook(() => useOriaCoreWorkspacePanel(options));
    await act(async () => undefined);
    expect(result.current.workspaceChangedFileCount).toBe(1);
    expect(result.current.workspaceMutationVersion).toBe(0);
    readWorkspaceChanges.mockResolvedValue(workspaceChanges(3));
    await act(async () => {
      oriaCoreInvalidationBus.emit(['workspace']);
      oriaCoreInvalidationBus.emit(['workspace']);
      await vi.advanceTimersByTimeAsync(199);
    });
    expect(readWorkspaceChanges).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(readWorkspaceChanges).toHaveBeenCalledTimes(2);
    expect(result.current.workspaceChangedFileCount).toBe(3);
    expect(result.current.workspaceMutationVersion).toBe(1);
    expect(options.setIsRightPanelOpen).not.toHaveBeenCalled();
    act(() => result.current.reportWorkspaceChangesCount('session', 0));
    expect(result.current.workspaceChangedFileCount).toBe(3);
  });

  it('keeps the latest workspace snapshot when reads finish out of order', async () => {
    const stale = deferredWorkspace<ReturnType<typeof workspaceChanges>>();
    const latest = deferredWorkspace<ReturnType<typeof workspaceChanges>>();
    readWorkspaceChanges.mockReturnValueOnce(stale.promise).mockReturnValueOnce(latest.promise);
    const { result } = renderHook(() => useOriaCoreWorkspacePanel(options));
    await invalidate();
    await act(async () => latest.resolve(workspaceChanges(2)));
    expect(result.current.workspaceChangedFileCount).toBe(2);
    await act(async () => stale.resolve(workspaceChanges(9)));
    expect(result.current.workspaceChangedFileCount).toBe(2);
  });

  it('ignores the old session read and late panel report after navigation', async () => {
    const previous = deferredWorkspace<ReturnType<typeof workspaceChanges>>();
    const current = deferredWorkspace<ReturnType<typeof workspaceChanges>>();
    readWorkspaceChanges.mockReturnValueOnce(previous.promise).mockReturnValueOnce(current.promise);
    const { result, rerender } = renderHook((input) => useOriaCoreWorkspacePanel(input), {
      initialProps: options,
    });
    rerender({
      ...options,
      activeSession: { id: 'next', workspaceRoot: '/next' } as typeof options.activeSession,
      projection: { ...options.projection, activeSessionId: 'next' },
    });
    expect(result.current.workspaceChangedFileCount).toBe(0);
    await act(async () => current.resolve(workspaceChanges(4)));
    await act(async () => previous.resolve(workspaceChanges(8)));
    act(() => result.current.reportWorkspaceChangesCount('session', 8));
    expect(readWorkspaceChanges).toHaveBeenLastCalledWith('next');
    expect(result.current.workspaceChangedFileCount).toBe(4);
  });

  it('disposes the workspace subscription and pending read on unmount', async () => {
    const pending = deferredWorkspace<ReturnType<typeof workspaceChanges>>();
    readWorkspaceChanges.mockReturnValueOnce(pending.promise);
    const { unmount } = renderHook(() => useOriaCoreWorkspacePanel(options));
    unmount();
    await invalidate();
    await act(async () => pending.resolve(workspaceChanges(7)));
    expect(readWorkspaceChanges).toHaveBeenCalledExactlyOnceWith('session');
  });
});
