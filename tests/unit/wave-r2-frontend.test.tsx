import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ChangesTab } from '../../src/widgets/detail-panel/ui/tabs/ChangesTab';
import { ChangesShipBar } from '../../src/widgets/detail-panel/ui/tabs/ChangesShipBar';
import { TerminalTab } from '../../src/widgets/detail-panel/ui/tabs/TerminalTab';
import { OriaCoreTerminalWorkspace } from '../../src/modules/oria-shell/components/OriaCoreTerminalWorkspace';
import type { AgentRunEvent } from '../../src/entities/run';

const xterm = vi.hoisted(() => ({
  findNext: vi.fn(),
  findPrevious: vi.fn(),
  focus: vi.fn(),
  clear: vi.fn(),
  getSelection: vi.fn(() => ''),
  keyHandler: undefined as ((event: KeyboardEvent) => boolean) | undefined,
}));

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    options = {};
    parser = { registerOscHandler: vi.fn() };
    loadAddon() {}
    open() {}
    write(_data: string, done: () => void) {
      done();
    }
    reset() {}
    dispose() {}
    registerLinkProvider() {}
    clear = xterm.clear;
    getSelection = xterm.getSelection;
    focus = xterm.focus;
    onData = () => ({ dispose() {} });
    attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean) {
      xterm.keyHandler = handler;
    }
  },
}));
vi.mock('@xterm/addon-search', () => ({
  SearchAddon: class {
    findNext = xterm.findNext;
    findPrevious = xterm.findPrevious;
    clearDecorations() {}
  },
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  xterm.getSelection.mockReturnValue('');
});

it('opens terminal search from the toolbar, navigates matches and closes with Escape', async () => {
  render(
    <TerminalTab
      language="en"
      terminalLines={[]}
      terminalStatus="running"
      terminalSessions={[
        {
          id: 'terminal',
          electronSessionId: 'pty',
          lines: [],
          status: 'running',
          renderRevision: 0,
          resetRevision: 0,
        },
      ]}
      onClearTerminal={vi.fn()}
      onRestartTerminal={vi.fn()}
      onTerminalCommand={vi.fn()}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  const input = await screen.findByRole('textbox', { name: 'Find in terminal' });
  fireEvent.change(input, { target: { value: 'needle' } });
  expect(xterm.findNext).toHaveBeenCalledWith('needle', expect.anything());
  fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
  expect(xterm.findPrevious).toHaveBeenCalledWith('needle', expect.anything());
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(screen.queryByRole('textbox', { name: 'Find in terminal' })).toBeNull();
  const shortcut = new KeyboardEvent('keydown', {
    code: 'KeyF',
    key: 'f',
    metaKey: true,
    cancelable: true,
  });
  act(() => expect(xterm.keyHandler?.(shortcut)).toBe(false));
  expect(shortcut.defaultPrevented).toBe(true);
  expect(screen.getByRole('textbox', { name: 'Find in terminal' })).toBe(document.activeElement);
});

it('renames and closes an interactive terminal through the session controller', () => {
  const renameSession = vi.fn(async () => true);
  const killSession = vi.fn(async () => {});
  const terminal = {
    id: 'terminal',
    name: 'Shell',
    cwd: '/repo',
    status: 'running' as const,
    lines: [],
    renderRevision: 0,
    resetRevision: 0,
    start: vi.fn(),
    stop: vi.fn(),
    write: vi.fn(),
    clear: vi.fn(),
  };
  const state = { agentTerminals: [], activeTerminalId: terminal.id } as Parameters<
    typeof OriaCoreTerminalWorkspace
  >[0]['state'];
  render(
    <OriaCoreTerminalWorkspace
      sessionId="s"
      cwd="/repo"
      language="en"
      state={state}
      onSelectTerminal={vi.fn()}
      onCloseTerminal={vi.fn()}
      terminalSessions={{
        sessions: [terminal],
        activeSession: terminal,
        activeSessionId: terminal.id,
        renameSession,
        killSession,
        setActiveSessionId: vi.fn(),
        createSession: vi.fn(),
        startSession: vi.fn(),
      }}
    />
  );
  const pill = screen.getByRole('button', { name: 'Shell' });
  expect(within(pill).getByTitle('Running')).toBeTruthy();
  fireEvent.doubleClick(pill);
  const title = screen.getByRole('textbox', { name: 'Terminal name' });
  fireEvent.change(title, { target: { value: ' Build ' } });
  fireEvent.keyDown(title, { key: 'Enter' });
  expect(renameSession).toHaveBeenCalledExactlyOnceWith('terminal', 'Build');
  fireEvent.click(screen.getByRole('button', { name: 'Close terminal' }));
  expect(killSession).toHaveBeenCalledExactlyOnceWith('terminal');
});

it('prefers xterm selection, falls back to retained output, and restarts the PTY', async () => {
  const sendToChat = vi.fn();
  const readBuffer = vi.fn(async () => ({ ok: true, output: 'retained output' }));
  const stop = vi.fn(async () => {});
  const startSession = vi.fn(async () => {});
  const terminal = {
    id: 'terminal',
    electronSessionId: 'pty',
    name: 'Shell',
    cwd: '/workspace/repo',
    status: 'running' as const,
    lines: [],
    renderRevision: 0,
    resetRevision: 0,
    start: vi.fn(),
    stop,
    write: vi.fn(),
    clear: vi.fn(),
  };
  const state = { agentTerminals: [], activeTerminalId: terminal.id } as Parameters<
    typeof OriaCoreTerminalWorkspace
  >[0]['state'];
  vi.stubGlobal('electronAPI', { terminal: { readBuffer } });
  xterm.getSelection.mockReturnValue('selected output');
  const view = render(
    <OriaCoreTerminalWorkspace
      sessionId="s"
      cwd="/workspace"
      language="en"
      state={state}
      onSelectTerminal={vi.fn()}
      onCloseTerminal={vi.fn()}
      onSendToAI={sendToChat}
      terminalSessions={{
        sessions: [terminal],
        activeSession: terminal,
        activeSessionId: terminal.id,
        renameSession: vi.fn(),
        killSession: vi.fn(),
        setActiveSessionId: vi.fn(),
        createSession: vi.fn(),
        startSession,
      }}
    />
  );
  await waitFor(() =>
    expect(
      view.container.querySelector('[data-terminal-view="pty"]:not([data-terminal-loading])')
    ).toBeTruthy()
  );
  expect(screen.getByTitle('/workspace/repo').textContent).toBe('Shell');
  const send = screen.getByRole('button', { name: 'Send to AI' });
  fireEvent.click(send);
  expect(sendToChat).toHaveBeenLastCalledWith(expect.stringContaining('selected output'));
  expect(readBuffer).not.toHaveBeenCalled();
  xterm.getSelection.mockReturnValue('');
  fireEvent.click(send);
  await waitFor(() =>
    expect(sendToChat).toHaveBeenLastCalledWith(expect.stringContaining('retained output'))
  );
  expect(readBuffer).toHaveBeenCalledWith('pty', 12_000);
  fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
  expect(terminal.clear).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
  await waitFor(() => expect(startSession).toHaveBeenCalledWith('terminal'));
  expect(stop.mock.invocationCallOrder[0]).toBeLessThan(startSession.mock.invocationCallOrder[0]);
});

const patch =
  'diff --git a/app.ts b/app.ts\nindex 1234567..abcdef0 100644\n--- a/app.ts\n+++ b/app.ts\n@@ -1 +1 @@\n-old\n+new\n';
const summary = {
  isRepository: true,
  branch: 'main',
  fileCount: 1,
  stagedFileCount: 1,
  hasUpstream: false,
  additions: 1,
  deletions: 1,
};
const stagedFiles = [{ filePath: 'app.ts', status: 'modified' }];

it('shows a compact file switcher and unstages a staged hunk', async () => {
  const applyHunkPatch = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal('electronAPI', {
    gitPanel: {
      getStatus: vi.fn(async () => ({ branch: 'main', stagedFiles, changedFiles: [] })),
      getSummary: vi.fn(async () => summary),
      getDiff: vi.fn(async () => ({ ok: true, diff: patch })),
      applyHunkPatch,
    },
  });
  const event = {
    id: 'oria-core-changes:s:1',
    sessionId: 's',
    kind: 'diff',
    title: 'Changes',
    status: 'complete',
    timestamp: new Date(0),
    diffSummary: { hasChanges: true, fileCount: 1, files: [{ path: 'app.ts', kind: 'modified' }] },
  } as AgentRunEvent;
  // Flush the asynchronous status and staged diff before inspecting the controls.
  const view = await act(async () =>
    render(
      <ChangesTab
        workspaceChanges
        taskSessionId="s"
        language="en"
        selectedChangeFile="app.ts"
        runEvents={[event]}
        onSelectChangeFile={vi.fn()}
        onRefreshChanges={vi.fn(async () => {})}
      />
    )
  );
  expect(view.container.querySelector('[data-changes-review-body]')?.className).toContain(
    '@[640px]:grid-cols-[220px_minmax(0,1fr)]'
  );
  expect(screen.getByRole('combobox', { name: 'Changed file' })).toBeTruthy();
  expect(
    within(
      view.container.querySelector('[data-changes-review-summary]') as HTMLElement
    ).queryByRole('button', { name: 'Commit & Push' })
  ).toBeNull();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Unstage hunk' }));
  });
  await waitFor(() =>
    expect(applyHunkPatch).toHaveBeenCalledWith({
      sessionId: 's',
      patch: expect.stringContaining('-old\n+new'),
      action: 'unstage',
    })
  );
});

it('drafts a commit message, amends, and drops an explicit stash', async () => {
  const commit = vi.fn(async () => ({ ok: true }));
  const stashDrop = vi.fn(async () => ({ ok: true }));
  const stashPop = vi.fn(async () => ({ ok: true }));
  const chatCompletion = vi.fn(async () => ({ content: 'fix: update app' }));
  vi.stubGlobal('electronAPI', {
    gitPanel: {
      getSummary: vi.fn(async () => summary),
      getStatus: vi.fn(async () => ({ stagedFiles, changedFiles: [] })),
      stashList: vi.fn(async () => ({
        ok: true,
        entries: [
          { ref: 'stash@{0}', message: 'Saved work' },
          { ref: 'stash@{1}', message: 'Older work' },
        ],
      })),
      stashDrop,
      stashPop,
      commit,
    },
    oriaCore: {
      listModelOptions: vi.fn(async () => ({
        sessionCurrent: { provider: 'test-provider', model: 'test-model' },
      })),
    },
    providerRegistry: { chatCompletion },
  });
  render(
    <ChangesShipBar
      sessionId="s"
      language="en"
      revision={0}
      pending={false}
      onPendingChange={vi.fn()}
      onRefresh={vi.fn(async () => {})}
    />
  );
  fireEvent.click(await screen.findByRole('button', { name: 'AI Commit Message' }));
  const input = screen.getByRole('textbox', { name: 'Inline commit message' });
  await waitFor(() => expect((input as HTMLTextAreaElement).value).toBe('fix: update app'));
  expect(chatCompletion).toHaveBeenCalledWith(
    'test-provider',
    {},
    expect.objectContaining({
      messages: expect.arrayContaining([
        expect.objectContaining({ role: 'user', content: expect.stringContaining('app.ts') }),
      ]),
    })
  );
  fireEvent.click(screen.getByRole('button', { name: 'Amend' }));
  fireEvent.click(screen.getByRole('button', { name: 'Commit', exact: true }));
  await waitFor(() =>
    expect(commit).toHaveBeenCalledWith({
      sessionId: 's',
      message: 'fix: update app',
      amend: true,
    })
  );
  fireEvent.click(screen.getByRole('button', { name: 'Stash' }));
  expect(await screen.findByText('Saved work')).toBeTruthy();
  expect(
    (screen.getByRole('button', { name: 'Pop stash@{1}' }) as HTMLButtonElement).disabled
  ).toBe(true);
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Pop stash@{0}' })));
  expect(stashPop).toHaveBeenCalledExactlyOnceWith({ sessionId: 's' });
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Stash' }).getAttribute('aria-expanded')).toBe(
      'false'
    )
  );
  fireEvent.click(screen.getByRole('button', { name: 'Stash' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Drop stash@{1}' }));
  await waitFor(() => expect(stashDrop).toHaveBeenCalledWith({ sessionId: 's', ref: 'stash@{1}' }));
});
