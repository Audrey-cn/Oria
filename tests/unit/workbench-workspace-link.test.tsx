import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectOriaCoreHistory } from '../../src/modules/oria-shell/model/projectOriaCoreProductShell';
import { useOriaCoreWorkspacePanel } from '../../src/modules/oria-shell/hooks/useOriaCoreWorkspacePanel';
import {
  consumePendingTerminalCommand,
  dispatchTerminalCommand,
} from '../../src/shared/events/workbenchEvents';

const harness = vi.hoisted(() => ({
  terminals: {
    sessions: [{ id: 'term-2', name: 'Build', status: 'running', lines: [] }],
    setActiveSessionId: vi.fn(),
  },
}));
vi.mock('../../src/modules/chat-shell', async () => ({
  ...(await import('../../src/modules/chat-shell/model/internalOriaCoreCallbacks')),
  useTerminalSessions: () => harness.terminals,
}));
beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});
afterEach(() => {
  cleanup();
  consumePendingTerminalCommand('s');
  consumePendingTerminalCommand('other');
});

function setup(
  messages: Array<{ role: string; content: string }> = [],
  historyProjection?: ReturnType<typeof projectOriaCoreHistory>,
  projectTerminalMode = false
) {
  const selectView = vi.fn();
  const selectTerminal = vi.fn();
  const setIsRightPanelOpen = vi.fn();
  const options = {
    desktop: {
      tabs: [],
      activeTabId: null,
      agentTerminals: [{ processId: '42', chunks: [] }],
      workspaceReady: true,
      state: { previewTabs: [] },
      selectView,
      selectTerminal,
    },
    projectsController: { projectTerminalTarget: null },
    projectTerminalWorkspace: projectTerminalMode
      ? { key: 'project:p', cwd: '/project', terminalScope: { kind: 'project' } }
      : null,
    activeSession: { id: 's', workspaceRoot: '/workspace' },
    projection: { activeSessionId: 's', messages, ...historyProjection },
    sidebarAutomations: [],
    closeRightPanel: vi.fn(),
    setPendingSideChatCloseTabId: vi.fn(),
    settings: { language: 'en' },
    setIsRightPanelOpen,
  } as unknown as Parameters<typeof useOriaCoreWorkspacePanel>[0];
  return {
    ...renderHook(() => useOriaCoreWorkspacePanel(options)),
    selectView,
    selectTerminal,
    setIsRightPanelOpen,
  };
}

describe('Workbench workspace linking', () => {
  it('opens and selects exact process output through the real workspace controller', () => {
    const view = setup();
    act(() => view.result.current.openWorkspaceProcess('term-2'));
    expect(harness.terminals.setActiveSessionId).toHaveBeenCalledWith('term-2');
    expect(view.selectTerminal).toHaveBeenLastCalledWith('term-2');
    act(() => view.result.current.openWorkspaceProcess('agent:42'));
    expect(view.selectTerminal).toHaveBeenLastCalledWith('42');
    expect(view.selectView).toHaveBeenCalledWith('terminal');
    expect(view.setIsRightPanelOpen).toHaveBeenCalledWith(true);
  });

  it('excludes completed background output while retaining its inspectable terminal', () => {
    const view = setup([
      {
        role: 'user',
        content:
          '[IMPORTANT: Background process 42 completed normally (exit code 0).\nCommand: build\nOutput: done]',
      },
    ]);
    expect(view.result.current.runningProcesses.map((process) => process.id)).toEqual(['term-2']);
    expect(
      view.result.current.summaryProcesses.find((process) => process.id === 'agent:42')?.status
    ).toBe('exited');
    act(() => view.result.current.openWorkspaceProcess('agent:42'));
    expect(view.selectTerminal).toHaveBeenCalledWith('42');
  });

  it('retains completion state after callback bubbles are removed by history normalization', () => {
    const history = projectOriaCoreHistory(
      [
        {
          rowId: 1,
          role: 'user',
          content:
            '[IMPORTANT: Background process 42 completed normally (exit code 0).\nOutput: done]',
          display_kind: 'process_complete',
        },
        { rowId: 2, role: 'assistant', content: 'The build completed.' },
      ],
      's'
    );
    expect(history.messages.map((message) => message.content)).toEqual(['The build completed.']);
    const view = setup([], history);
    expect(view.result.current.runningProcesses.map((process) => process.id)).toEqual(['term-2']);
    expect(
      view.result.current.summaryProcesses.find((process) => process.id === 'agent:42')?.status
    ).toBe('exited');
  });

  it.each([
    'exited',
    'terminated by Hermes',
    'marked lost because the process backend disappeared',
    'failed to start',
  ])('stops counting a retained agent process after it %s', (status) => {
    const view = setup([
      {
        role: 'user',
        content: `[IMPORTANT: Background process 42 ${status} (exit code 1).\nOutput: done]`,
      },
    ]);
    expect(view.result.current.runningProcesses.map((process) => process.id)).toEqual(['term-2']);
  });

  it('keeps a process running after a watch notification or assistant quotation', () => {
    const view = setup([
      {
        role: 'user',
        content: '[IMPORTANT: Background process 42 matched watch pattern "ready".\nOutput: ready]',
      },
      { role: 'assistant', content: '[IMPORTANT: Background process 42 completed normally]' },
    ]);
    expect(view.result.current.runningProcesses.map((process) => process.id)).toEqual([
      'term-2',
      'agent:42',
    ]);
  });

  it('keeps project-owned terminals out of the current session running pill', () => {
    const view = setup([], undefined, true);
    expect(view.result.current.runningProcesses.map((process) => process.id)).toEqual(['agent:42']);
  });

  it('opens the active session terminal for a shell snippet and rejects a stale session queue', () => {
    const view = setup();
    act(() => {
      dispatchTerminalCommand({ sessionId: 'other', command: 'echo wrong' });
    });
    expect(view.selectView).not.toHaveBeenCalled();
    expect(consumePendingTerminalCommand('other')).toBeNull();
    act(() => {
      dispatchTerminalCommand({ sessionId: 's', command: 'npm test' });
    });
    expect(view.selectView).toHaveBeenCalledWith('terminal');
    expect(view.setIsRightPanelOpen).toHaveBeenCalledWith(true);
    expect(consumePendingTerminalCommand('s')).toMatchObject({ command: 'npm test' });
  });
});
