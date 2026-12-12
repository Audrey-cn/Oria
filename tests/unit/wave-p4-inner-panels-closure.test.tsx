import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentRunEvent } from '../../src/entities/run';
import type { UseTerminalSessionsReturn } from '../../src/modules/chat-shell/hooks/useTerminalSessions';
import { FilePreview } from '../../src/modules/oria-shell/components/FilePreview';
import { OriaCoreTerminalWorkspace } from '../../src/modules/oria-shell/components/OriaCoreTerminalWorkspace';
import { ChangesShipBar } from '../../src/widgets/detail-panel/ui/tabs/ChangesShipBar';
import { ChangesTab } from '../../src/widgets/detail-panel/ui/tabs/ChangesTab';
import { DiffReaderPanel } from '../../src/widgets/detail-panel/ui/tabs/DiffReaderPanel';
import { changesTabCopy } from '../../src/widgets/detail-panel/ui/tabs/changes-types';

vi.mock('../../src/widgets/terminal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/widgets/terminal')>()),
  TerminalView: () => null,
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function renderTerminals() {
  const interactive: NonNullable<UseTerminalSessionsReturn['activeSession']> = {
    id: 'interactive-1',
    name: '',
    cwd: '/repo/workspace',
    lines: [],
    status: 'idle',
    renderRevision: 0,
    resetRevision: 0,
    start: vi.fn(),
    stop: vi.fn(),
    write: vi.fn(),
    clear: vi.fn(),
  };
  const terminalSessions: UseTerminalSessionsReturn = {
    sessions: [interactive],
    activeSessionId: interactive.id,
    activeSession: interactive,
    createSession: vi.fn(),
    setActiveSessionId: vi.fn(),
    renameSession: vi.fn(),
    startSession: vi.fn(),
    killSession: vi.fn(),
  };
  const onSendToAI = vi.fn();
  const workspace = (activeTerminalId: string) => (
    <OriaCoreTerminalWorkspace
      sessionId="wave-p4-terminal"
      cwd="/repo/workspace"
      language="en"
      state={{
        activeView: 'terminal',
        previewTabs: [],
        activePreviewId: null,
        agentTerminals: [{ processId: 'agent-1', chunks: [] }],
        activeTerminalId,
      }}
      terminalSessions={terminalSessions}
      onSelectTerminal={vi.fn()}
      onCloseTerminal={vi.fn()}
      onSendToAI={onSendToAI}
    />
  );
  const { rerender } = render(workspace(interactive.id));
  return { switchToAgent: () => rerender(workspace('agent-1')) };
}

describe('Wave P4-B inner panels', () => {
  it('clears the empty diagnostic banner when switching terminals', () => {
    const { switchToAgent } = renderTerminals();
    fireEvent.click(screen.getByRole('button', { name: 'Send to AI' }));
    expect(screen.getByRole('status')).toHaveTextContent('No terminal output');
    switchToAgent();
    expect(screen.queryByText('No terminal output to diagnose yet.')).not.toBeInTheDocument();
  });

  it('labels an unnamed interactive terminal by directory without assuming a shell', () => {
    renderTerminals();
    expect(screen.getByText('Terminal · workspace')).toBeInTheDocument();
  });

  it('copies path and content through Electron and shows each confirmation for 1.5 seconds', async () => {
    vi.useFakeTimers();
    const writeClipboard = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('electronAPI', { writeClipboard });
    const path = '/repo/file.txt';
    render(
      <FilePreview
        language="en"
        target={{
          kind: 'file',
          source: path,
          label: 'file.txt',
          path,
          previewKind: 'text',
          language: 'text',
          content: 'file contents',
          byteSize: 13,
          truncated: false,
        }}
      />
    );
    const pathButton = screen.getByRole('button', { name: 'Copy path' });
    const contentButton = screen.getByRole('button', { name: 'Copy content' });
    await act(async () => {
      fireEvent.click(pathButton);
    });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    await act(async () => {
      fireEvent.click(contentButton);
    });
    expect(writeClipboard.mock.calls).toEqual([[path], ['file contents']]);
    expect(pathButton.querySelector('.lucide-check')).toBeInTheDocument();
    expect(contentButton.querySelector('.lucide-check')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(pathButton.querySelector('.lucide-link-2')).toBeInTheDocument();
    expect(contentButton.querySelector('.lucide-check')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(contentButton.querySelector('.lucide-copy')).toBeInTheDocument();
  });

  it('switches from the latest turn to all current workspace changes', () => {
    const sessionId = 'wave-p4-scope';
    const diffEvent = (id: string, paths: string[]): AgentRunEvent => ({
      id,
      sessionId,
      kind: 'diff',
      title: 'Changed files',
      timestamp: new Date(0),
      status: 'complete',
      diffSummary: {
        hasChanges: true,
        fileCount: paths.length,
        additions: 0,
        deletions: 0,
        files: paths.map((path) => ({ path, kind: 'modified' })),
      },
    });
    render(
      <ChangesTab
        workspaceChanges
        taskSessionId={sessionId}
        language="en"
        selectedChangeFile="latest.ts"
        runEvents={[
          diffEvent('turn-diff', ['latest.ts', 'already-committed.ts']),
          diffEvent(`oria-core-changes:${sessionId}:1`, ['earlier.ts', 'latest.ts']),
        ]}
        onSelectChangeFile={vi.fn()}
      />
    );
    expect(screen.getByText('1 changes')).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /earlier\.ts/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'All', exact: true }));
    expect(screen.getByRole('option', { name: /earlier\.ts/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /already-committed\.ts/ })).not.toBeInTheDocument();
  });

  it('closes diff search on Escape and clears the query', () => {
    const noop = () => {};
    render(
      <DiffReaderPanel
        selectedChangeFile="file.ts"
        selectedChangeIsPending
        diffPreview={null}
        isDiffLoading={false}
        hunkStatuses={{}}
        changeKindLabels={{
          modified: 'Modified',
          added: 'Added',
          deleted: 'Deleted',
          renamed: 'Renamed',
          untracked: 'Untracked',
        }}
        changeStatusLabels={{ pending: 'Pending', accepted: 'Accepted', reverted: 'Reverted' }}
        reviewPosition={1}
        changedFilesLength={1}
        selectedChangeIndex={0}
        language="en"
        diffAnnotations={[]}
        t={changesTabCopy.en}
        onPerformHunkAction={noop}
        onHandleChangeAction={noop}
        onHandleCopyPath={noop}
        onHandleStageToggle={noop}
        onAddComment={noop}
        onResolveAnnotation={noop}
        onSelectRelativeChange={noop}
      />
    );
    const toggle = screen.getByRole('button', { name: 'Search diff...' });
    fireEvent.click(toggle);
    const search = screen.getByPlaceholderText('Search diff...');
    fireEvent.change(search, { target: { value: 'example' } });
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(search).not.toBeInTheDocument();
    expect(toggle).toHaveFocus();
    fireEvent.click(toggle);
    expect(screen.getByPlaceholderText('Search diff...')).toHaveValue('');
  });

  it.each(['Stash changes', 'Pop stash@{0}', 'Drop stash@{0}'])(
    'closes the Stash popover after %s succeeds',
    async (action) => {
      vi.stubGlobal('electronAPI', {
        gitPanel: {
          getSummary: async () => ({
            isRepository: true,
            branch: 'main',
            defaultBranch: 'main',
            originUrl: null,
            compareUrl: null,
            fileCount: 1,
            stagedFileCount: 0,
            additions: 1,
            deletions: 0,
            ahead: 0,
            behind: 0,
            hasUpstream: false,
          }),
          stashList: async () => ({
            ok: true,
            entries: [{ ref: 'stash@{0}', message: 'Work in progress' }],
          }),
          stashPush: async () => ({ ok: true }),
          stashPop: async () => ({ ok: true }),
          stashDrop: async () => ({ ok: true }),
        },
      });
      render(
        <ChangesShipBar
          sessionId="wave-p4-stash"
          language="en"
          revision={0}
          pending={false}
          onPendingChange={() => {}}
          onRefresh={async () => {}}
        />
      );
      const toggle = await screen.findByRole('button', { name: 'Stash', exact: true });
      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      fireEvent.click(await screen.findByRole('button', { name: action, exact: true }));
      await waitFor(() => expect(toggle).toHaveAttribute('aria-expanded', 'false'));
    }
  );
});
