import { describe, expect, it } from 'vitest';
import {
  activateWorkspaceTab,
  closeWorkspaceTab,
  createWorkspacePanelState,
  ensureWorkspaceSingletonTab,
  openWorkspaceTab,
  openWorkspaceTabFromRequest,
  updateWorkspaceTab,
  type WorkspacePanelState,
} from '../../src/widgets/codex-shell/model/workspace-tab-controller';

describe('workspace tab controller', () => {
  it('opens singleton tabs without duplicating them', () => {
    let state = createWorkspacePanelState();
    state = ensureWorkspaceSingletonTab(state, {
      kind: 'files',
      title: 'Files',
      source: 'manual',
    });
    state = ensureWorkspaceSingletonTab(state, {
      kind: 'files',
      title: 'Files',
      source: 'manual',
    });

    expect(state.isOpen).toBe(true);
    expect(state.activeTabId).toBe('files');
    expect(state.tabs).toHaveLength(1);
  });

  it('allows browser and terminal multi-instance tabs', () => {
    let state = createWorkspacePanelState();
    state = openWorkspaceTab(state, {
      kind: 'browser',
      title: 'Localhost',
      props: { url: 'http://localhost:4188' },
      source: 'manual',
    });
    state = openWorkspaceTab(state, {
      kind: 'browser',
      title: 'Docs',
      props: { url: 'https://example.com' },
      source: 'manual',
    });
    state = openWorkspaceTab(state, {
      kind: 'terminal',
      title: 'Terminal',
      props: { sessionId: 'term-1' },
      source: 'manual',
    });

    expect(state.tabs.map((tab) => tab.kind)).toEqual(['browser', 'browser', 'terminal']);
    expect(state.activeTabId).toBe(state.tabs[2].id);
  });

  it('reuses a file details tab for the same absolute path', () => {
    let state: WorkspacePanelState = createWorkspacePanelState();
    state = openWorkspaceTabFromRequest(state, {
      kind: 'file',
      mode: 'ensure',
      source: 'artifact',
      title: 'report.txt',
      props: { path: '/tmp/report.txt' },
    });
    state = openWorkspaceTabFromRequest(state, {
      kind: 'file',
      mode: 'ensure',
      source: 'artifact',
      title: 'report.txt',
      props: { path: '/tmp/report.txt' },
    });

    expect(state.tabs).toHaveLength(1);
    expect(state.activeTabId).toBe('file:/tmp/report.txt');
  });

  it('closes the active tab and falls back to a neighbor', () => {
    let state = createWorkspacePanelState();
    state = ensureWorkspaceSingletonTab(state, { kind: 'files', title: 'Files', source: 'manual' });
    state = ensureWorkspaceSingletonTab(state, {
      kind: 'review',
      title: 'Review',
      source: 'manual',
    });
    state = ensureWorkspaceSingletonTab(state, {
      kind: 'terminal',
      title: 'Terminal',
      source: 'manual',
    });

    const activeId = state.activeTabId!;
    state = closeWorkspaceTab(state, activeId);

    expect(state.tabs.map((tab) => tab.kind)).toEqual(['files', 'review']);
    expect(state.activeTabId).toBe('review');
    expect(state.isOpen).toBe(true);
  });

  it('returns home state after closing the final tab', () => {
    let state = createWorkspacePanelState();
    state = ensureWorkspaceSingletonTab(state, { kind: 'files', title: 'Files', source: 'manual' });
    state = closeWorkspaceTab(state, 'files');

    expect(state.tabs).toEqual([]);
    expect(state.activeTabId).toBeNull();
    expect(state.isOpen).toBe(true);
  });

  it('updates tab state without replacing other tab data', () => {
    let state = createWorkspacePanelState();
    state = ensureWorkspaceSingletonTab(state, {
      kind: 'review',
      title: 'Review',
      state: { scope: 'last-turn', selectedPath: 'a.ts' },
      source: 'manual',
    });

    state = updateWorkspaceTab(state, 'review', {
      state: { scope: 'branch', selectedPath: 'b.ts' },
      title: 'Branch review',
    });

    expect(state.tabs[0]).toMatchObject({
      id: 'review',
      kind: 'review',
      title: 'Branch review',
      state: { scope: 'branch', selectedPath: 'b.ts' },
    });
  });

  it('opens from codex-style requests and focuses matching browser URL', () => {
    let state: WorkspacePanelState = createWorkspacePanelState();
    state = openWorkspaceTabFromRequest(state, {
      kind: 'browser',
      mode: 'open',
      source: 'artifact',
      props: { url: 'http://localhost:4188' },
    });
    const firstId = state.activeTabId;

    state = openWorkspaceTabFromRequest(state, {
      kind: 'browser',
      mode: 'ensure',
      source: 'manual',
      props: { url: 'http://localhost:4188' },
    });

    expect(state.tabs).toHaveLength(1);
    expect(state.activeTabId).toBe(firstId);
  });

  it('keeps ensured browser tabs separate when their URLs differ', () => {
    let state: WorkspacePanelState = createWorkspacePanelState();
    state = openWorkspaceTabFromRequest(state, {
      kind: 'browser',
      mode: 'ensure',
      source: 'artifact',
      title: 'Local app',
      props: { url: 'http://localhost:4188' },
    });
    state = openWorkspaceTabFromRequest(state, {
      kind: 'browser',
      mode: 'ensure',
      source: 'artifact',
      title: 'Docs',
      props: { url: 'https://example.com/docs' },
    });

    expect(state.tabs.map((tab) => tab.id)).toEqual([
      'browser:http://localhost:4188',
      'browser:https://example.com/docs',
    ]);
    expect(state.activeTabId).toBe('browser:https://example.com/docs');
  });

  it('keeps ensured terminal tabs separate when their sessions differ', () => {
    let state: WorkspacePanelState = createWorkspacePanelState();
    state = openWorkspaceTabFromRequest(state, {
      kind: 'terminal',
      mode: 'ensure',
      source: 'manual',
      props: { sessionId: 'term-alpha' },
    });
    state = openWorkspaceTabFromRequest(state, {
      kind: 'terminal',
      mode: 'ensure',
      source: 'manual',
      props: { sessionId: 'term-beta' },
    });

    expect(state.tabs.map((tab) => tab.id)).toEqual(['terminal:term-alpha', 'terminal:term-beta']);
    expect(state.activeTabId).toBe('terminal:term-beta');
  });

  it('activates an existing tab by id', () => {
    let state = createWorkspacePanelState();
    state = ensureWorkspaceSingletonTab(state, { kind: 'files', title: 'Files', source: 'manual' });
    state = ensureWorkspaceSingletonTab(state, {
      kind: 'review',
      title: 'Review',
      source: 'manual',
    });

    state = activateWorkspaceTab(state, 'files');

    expect(state.activeTabId).toBe('files');
  });
});
