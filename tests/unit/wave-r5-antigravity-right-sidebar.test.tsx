import '@testing-library/jest-dom/vitest';

import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  NewTabPage,
  sidePanelAddItems,
  type NewTabPageProps,
} from '../../src/modules/oria-shell/components/NewTabPage';
import {
  OriaCoreDesktopWorkspace,
  type OriaCoreDesktopWorkspaceProps,
} from '../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace';
import type { OriaCoreHostEventView } from '../../src/modules/oria-shell/model/types';
import {
  createOriaCoreWorkspacePanelState,
  ensureOriaCoreWorkspaceSingletonTab,
  updateOriaCoreWorkspaceTab,
  type OriaCoreWorkspaceTab,
} from '../../src/modules/oria-shell/model/oria-core-workspace-topology';
import type { AgentRunEvent, TurnOutcome } from '../../src/entities/run';
import { useArtifactRegistry } from '../../src/stores/useArtifactRegistry';
import { useSideChat } from '../../src/modules/chat-shell/hooks/useSideChat';
import { saveSubagentSnapshot } from '../../src/modules/oria-shell/model/oriaCoreSubagentSnapshot';

vi.mock('../../src/widgets/terminal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/widgets/terminal')>()),
  TerminalView: ({ displayData }: { displayData?: string }) => <pre>{displayData}</pre>,
}));

afterEach(() => {
  cleanup();
  useArtifactRegistry.getState().clear();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const launcherProps = {
  language: 'en',
  items: sidePanelAddItems('en'),
  suggested: [],
  emptyMessage: 'No tabs',
  onSelect: vi.fn(),
  onOpenSuggested: vi.fn(),
} satisfies NewTabPageProps;

describe('Workbench launcher', () => {
  it('shows five live sections with counts and expands only the requested section', () => {
    const onOpenArtifact = vi.fn();
    const onOpenPullRequest = vi.fn();
    const onOpenSubagent = vi.fn();
    const onOpenSideQuestion = vi.fn();
    const onOpenBackgroundTask = vi.fn();
    const onOpenPlugins = vi.fn();
    const pr = {
      number: 12,
      title: 'Publish changes',
      url: 'https://github.com/oria/demo/pull/12',
    };

    render(
      <NewTabPage
        {...launcherProps}
        artifacts={Array.from({ length: 5 }, (_, index) => ({
          id: `artifact-${index + 1}`,
          title: `Report ${index + 1}`,
        }))}
        pullRequests={[pr]}
        subagents={[{ id: 'agent-1', title: 'Check the copy', status: 'completed' }]}
        sideQuestions={[{ id: 'question-1', title: 'Which workspace?' }]}
        backgroundTasks={[
          { id: 'process-1', title: 'Build docs', status: 'failed', kind: 'process' },
        ]}
        onOpenArtifact={onOpenArtifact}
        onOpenPullRequest={onOpenPullRequest}
        onOpenSubagent={onOpenSubagent}
        onOpenSideQuestion={onOpenSideQuestion}
        onOpenBackgroundTask={onOpenBackgroundTask}
        onOpenPlugins={onOpenPlugins}
      />
    );

    const artifacts = screen.getByRole('region', { name: 'Artifacts' });
    expect(within(artifacts).getByText('5')).toBeInTheDocument();
    for (const name of ['Pull requests', 'Subagents', 'Side questions', 'Background tasks']) {
      expect(within(screen.getByRole('region', { name })).getByText('1')).toBeInTheDocument();
    }
    expect(within(artifacts).getAllByRole('button', { name: /^Report/ })).toHaveLength(4);
    fireEvent.click(within(artifacts).getByRole('button', { name: 'See all' }));
    fireEvent.click(within(artifacts).getByRole('button', { name: 'Report 5' }));
    expect(onOpenArtifact).toHaveBeenCalledWith('artifact-5');
    fireEvent.click(within(artifacts).getByRole('button', { name: 'Show less' }));
    expect(within(artifacts).queryByRole('button', { name: 'Report 5' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Publish changes/ }));
    fireEvent.click(screen.getByRole('button', { name: /Check the copy/ }));
    fireEvent.click(screen.getByRole('button', { name: /Which workspace/ }));
    fireEvent.click(screen.getByRole('button', { name: /Build docs/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Plugins' }));
    expect(onOpenPullRequest).toHaveBeenCalledWith(pr);
    expect(onOpenSubagent).toHaveBeenCalledWith('agent-1');
    expect(onOpenSideQuestion).toHaveBeenCalledWith('question-1');
    expect(onOpenBackgroundTask).toHaveBeenCalledWith('process-1', 'process');
    expect(onOpenPlugins).toHaveBeenCalledOnce();
  });

  it.each([
    ['en', 'Search or enter a URL'],
    ['zh', '搜索文件、工具或输入网址…'],
  ] as const)('focuses and submits the %s omnibox', (language, placeholder) => {
    const onSearchSubmit = vi.fn();
    render(<NewTabPage {...launcherProps} language={language} onSearchSubmit={onSearchSubmit} />);
    const input = screen.getByPlaceholderText(placeholder);
    expect(input).toHaveFocus();
    expect(input).toHaveAttribute('placeholder', placeholder);
    input.blur();
    act(() => window.dispatchEvent(new Event('oria-core:focus-new-tab-omnibox')));
    expect(input).toHaveFocus();

    fireEvent.change(input, { target: { value: '  ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSearchSubmit).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: ' https://oria.example/docs ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSearchSubmit).toHaveBeenCalledWith('https://oria.example/docs');
    expect(input).toHaveValue('');
  });
});

const sessionId = 'wave-r5-session';
const launcherTab: OriaCoreWorkspaceTab = {
  id: 'new-tab',
  kind: 'new-tab' as OriaCoreWorkspaceTab['kind'],
  title: 'New Tab',
  source: 'manual',
  closable: true,
  createdAt: 0,
  updatedAt: 0,
};
const reviewTab: OriaCoreWorkspaceTab = {
  ...launcherTab,
  id: 'changes',
  kind: 'changes',
  title: 'Changes',
};
const timestamp = new Date(0);
const workspaceProps = {
  sessionId,
  cwd: '/workspace',
  language: 'en',
  state: {
    activeView: 'files',
    previewTabs: [],
    agentTerminals: [],
    activePreviewId: null,
    activeTerminalId: null,
  },
  tabs: [launcherTab],
  activeTabId: launcherTab.id,
  stripPlacement: 'header',
  width: 540,
  minWidth: 240,
  maxWidth: 800,
  closeThreshold: 216,
  isFullWidth: false,
  onWidthChange: vi.fn(),
  onRequestClose: vi.fn(),
  onActivateTab: vi.fn(),
  onCloseTab: vi.fn(),
  onSelectTerminal: vi.fn(),
  onCloseTerminal: vi.fn(),
  onOpenPreview: vi.fn(async () => undefined),
} satisfies OriaCoreDesktopWorkspaceProps;

describe('Workbench launcher in the right canvas', () => {
  it('wires the active new tab to live workspace items and routes their actions', async () => {
    const pr = {
      branch: 'another-branch',
      draft: false,
      number: 42,
      state: 'OPEN',
      title: 'Update the guide',
      url: 'https://github.com/oria/demo/pull/42',
    };
    const prList = vi.fn(async () => ({ ghReady: true, prs: [pr] }));
    vi.stubGlobal('electronAPI', {
      gitPanel: {
        getSummary: vi.fn(async () => ({ isRepository: true, branch: 'master' })),
        revParse: vi.fn(async () => 'revision-1'),
        prList,
      },
      oriaCore: {
        getHistoryWindow: vi.fn(async () => ({
          messages: [
            {
              role: 'user',
              content:
                '[IMPORTANT: Background process agent-process completed normally (exit code 0).\nCommand: npm run docs\nOutput:\nready]',
            },
            {
              role: 'user',
              content:
                '[IMPORTANT: Background process broken-process exited (exit code 2).\nCommand: npm run lint\nOutput:\nfailed]',
            },
          ],
          previousCursor: null,
        })),
        readWorkspaceChanges: vi.fn(async () => ({
          rootPath: '/workspace',
          changedFiles: [{ path: 'guide.md', kind: 'added' }],
        })),
      },
    });
    const outcome: TurnOutcome = {
      id: 'outcome-1',
      sessionId,
      status: 'complete',
      startedAt: timestamp,
      updatedAt: timestamp,
      outputs: [
        {
          id: 'guide-output',
          kind: 'file',
          value: '/workspace/guide.md',
          title: 'Workspace guide',
          source: 'structured',
        },
        {
          id: 'script',
          kind: 'code',
          value: './src/check.ts',
          title: 'Check script',
          source: 'structured',
        },
        {
          id: 'screenshot',
          kind: 'image',
          value: 'image.svg',
          title: 'Diagram',
          source: 'structured',
        },
        {
          id: 'raw-terminal',
          kind: 'terminal',
          value: 'raw-terminal',
          title: 'Raw terminal',
          source: 'structured',
        },
      ],
    };
    const started: AgentRunEvent = {
      id: 'start-agent-1',
      stepId: 'agent-1',
      sessionId,
      kind: 'subagent.start',
      title: 'Check the workspace',
      input: { role: 'Reviewer', objective: 'Check the workspace' },
      status: 'running',
      timestamp,
    };
    const setActiveSessionId = vi.fn();
    const onSelectTerminal = vi.fn();
    const onOpenNewTab = vi.fn();
    const onOpenPreview = vi.fn(async () => undefined);
    const onOpenArtifact = vi.fn();
    const onOpenSettings = vi.fn((event: Event) => (event as CustomEvent).detail);
    const registered = useArtifactRegistry
      .getState()
      .upsert(
        sessionId,
        { kind: 'code', language: 'markdown', title: 'Session notes' },
        '# Session notes'
      );
    window.addEventListener('oria:open-settings', onOpenSettings);

    const props: OriaCoreDesktopWorkspaceProps = {
      ...workspaceProps,
      stripPlacement: 'panel',
      state: {
        ...workspaceProps.state,
        sessionFiles: [
          { path: '/workspace/notes.pdf', title: 'Notes PDF' },
          '/workspace/src/check.ts',
        ],
        previewTarget: '/workspace/index.html',
        agentTerminals: [
          { processId: 'agent-process', chunks: ['working'] },
          { processId: 'broken-process', chunks: ['failed'] },
          { processId: 'running-process', chunks: ['running'] },
        ],
      },
      runEvents: [
        started,
        {
          ...started,
          id: 'complete-agent-1',
          kind: 'subagent.complete',
          status: 'complete',
          input: undefined,
          result: 'The workspace is ready.\nAll checks passed.',
          timestamp: new Date(2500),
        },
        {
          id: 'write',
          sessionId,
          kind: 'tool.complete',
          title: 'edit_file',
          status: 'complete',
          toolName: 'edit_file',
          input: { file_path: 'src/extra.py' },
          timestamp,
        },
        {
          id: 'process',
          sessionId,
          kind: 'tool',
          title: 'terminal',
          status: 'complete',
          toolName: 'terminal',
          input: { command: 'npm run dev' },
          result: JSON.stringify({ session_id: 'running-process', exit_code: 0 }),
          timestamp,
        },
      ],
      turnOutcomeIndex: { all: [outcome], byRunId: {}, latest: outcome },
      planSteps: [
        { id: '1', description: 'Read the workspace', completed: true },
        { id: '2', description: 'Write guide', completed: false },
      ],
      sideChatState: {
        input: '',
        isResponding: false,
        streamingText: '',
        messages: [
          { id: 'one', role: 'user', content: 'Is the guide ready?', timestamp },
          { id: 'two', role: 'assistant', content: 'Yes, it is.', timestamp },
        ],
        setInput: vi.fn(),
        send: vi.fn(),
        clear: vi.fn(),
      },
      terminalSessions: {
        sessions: [
          {
            id: 'pty-1',
            name: 'Docs shell',
            lines: [],
            status: 'running',
            renderRevision: 0,
            resetRevision: 0,
            start: vi.fn(),
            stop: vi.fn(),
            write: vi.fn(),
            clear: vi.fn(),
          },
        ],
        activeSessionId: 'pty-1',
        activeSession: undefined,
        setActiveSessionId,
        createSession: vi.fn(),
        renameSession: vi.fn(),
        startSession: vi.fn(),
        killSession: vi.fn(),
      },
      onOpenPreview,
      onSelectTerminal,
      onOpenNewTab,
      onOpenArtifact,
    };

    function Workspace() {
      const [topology, setTopology] = useState(() => ({
        ...createOriaCoreWorkspacePanelState(),
        tabs: [launcherTab],
        activeTabId: launcherTab.id,
      }));
      return (
        <OriaCoreDesktopWorkspace
          {...props}
          tabs={topology.tabs}
          activeTabId={topology.activeTabId}
          onUpdateTabState={(id, state) =>
            setTopology((current) => updateOriaCoreWorkspaceTab(current, id, { state }))
          }
        />
      );
    }

    try {
      const { container } = render(<Workspace />);
      const panel = screen.getByRole('tabpanel', { name: 'New Tab' });
      const omnibox = within(panel).getByRole('textbox');
      expect(omnibox).toHaveFocus();
      expect(panel).not.toHaveClass('p-2');
      expect(container.querySelector('[data-oria-core-desktop-workspace]')).not.toHaveClass(
        'surface-panel'
      );
      expect(await within(panel).findByRole('button', { name: /Update the guide/ })).toBeVisible();
      expect(prList).toHaveBeenCalledWith({ sessionId });
      expect(
        within(panel)
          .getByRole('button', { name: /#42 Update the guide/ })
          .querySelector('svg')
      ).toHaveClass('text-emerald-500');

      expect(screen.getByRole('button', { name: /^Review/ })).toHaveTextContent('1');
      expect(screen.getByRole('button', { name: /^Terminal/ })).toHaveTextContent('4');
      expect(screen.queryByRole('button', { name: /^Plan/ })).toBeNull();
      expect(screen.queryByRole('button', { name: /^SSH/ })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Yes, it is.' })).toBeNull();

      fireEvent.change(omnibox, { target: { value: 'localhost:4173' } });
      fireEvent.keyDown(omnibox, { key: 'Enter' });
      expect(onOpenPreview).toHaveBeenCalledWith('http://localhost:4173');
      fireEvent.change(omnibox, { target: { value: 'Open File' } });
      fireEvent.keyDown(omnibox, { key: 'Enter' });
      expect(onOpenNewTab).toHaveBeenLastCalledWith('files');

      fireEvent.click(screen.getByRole('button', { name: /Session notes/ }));
      expect(onOpenArtifact).toHaveBeenCalledWith(registered?.artifactId);
      fireEvent.click(screen.getByRole('button', { name: /Workspace guide/ }));
      expect(onOpenPreview).toHaveBeenCalledWith('/workspace/guide.md');
      const artifacts = screen.getByRole('region', { name: 'Artifacts' });
      expect(within(artifacts).getByText('7')).toBeVisible();
      fireEvent.click(within(artifacts).getByRole('button', { name: 'See all' }));
      for (const [label, target, icon] of [
        ['Check script', './src/check.ts', 'lucide-file-code-2'],
        ['Diagram', 'image.svg', 'lucide-image'],
        ['Notes PDF', '/workspace/notes.pdf', 'lucide-file-text'],
        ['index.html', '/workspace/index.html', 'lucide-globe'],
        ['extra.py', 'src/extra.py', 'lucide-file-code-2'],
      ]) {
        const row = within(artifacts).getByRole('button', { name: label });
        expect(row.querySelector('svg')).toHaveClass(icon);
        fireEvent.click(row);
        expect(onOpenPreview).toHaveBeenLastCalledWith(target);
      }
      expect(within(artifacts).queryByText('Raw terminal')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: /Update the guide/ }));
      expect(onOpenPreview).toHaveBeenCalledWith(pr.url);
      fireEvent.click(screen.getByRole('button', { name: /Is the guide ready/ }));
      expect(onOpenNewTab).toHaveBeenLastCalledWith('side-chat');
      fireEvent.click(screen.getByRole('button', { name: /Docs shell/ }));
      expect(setActiveSessionId).toHaveBeenCalledWith('pty-1');
      expect(onOpenNewTab).toHaveBeenLastCalledWith('terminal');
      fireEvent.click(await screen.findByRole('button', { name: 'npm run docs, Completed' }));
      expect(onSelectTerminal).toHaveBeenLastCalledWith('agent-process');
      const failed = screen.getByRole('button', { name: 'npm run lint, Failed' });
      expect(failed.querySelector('svg')).toHaveClass('lucide-terminal');
      fireEvent.click(failed);
      expect(onSelectTerminal).toHaveBeenLastCalledWith('broken-process');
      fireEvent.click(screen.getByRole('button', { name: 'npm run dev, Running' }));
      expect(onSelectTerminal).toHaveBeenLastCalledWith('running-process');

      fireEvent.click(screen.getByRole('button', { name: 'Plugins' }));
      expect(onOpenSettings.mock.results[0]?.value).toEqual({ view: 'skills-plugins' });
      fireEvent.click(screen.getByRole('button', { name: /Check the workspace/ }));
      expect(screen.getByRole('heading', { name: 'Check the workspace' })).toHaveFocus();
      expect(screen.getByText('Reviewer')).toBeVisible();
      expect(screen.getByText('Completed')).toBeVisible();
      expect(screen.getByText('2.5 seconds')).toBeVisible();
      const writeText = vi.fn(async () => undefined);
      vi.stubGlobal(
        'navigator',
        Object.assign(Object.create(window.navigator), { clipboard: { writeText } })
      );
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
      expect(await screen.findByRole('button', { name: 'Copied' })).toBeVisible();
      expect(writeText).toHaveBeenCalledWith('The workspace is ready.\nAll checks passed.');
    } finally {
      window.removeEventListener('oria:open-settings', onOpenSettings);
    }
  });

  it('updates a native subagent in place and filters another conversation’s events', () => {
    const listeners = new Set<(event: OriaCoreHostEventView) => void>();
    vi.stubGlobal('electronAPI', {
      oriaCore: {
        onEvent(listener: (event: OriaCoreHostEventView) => void) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    });
    render(<OriaCoreDesktopWorkspace {...workspaceProps} tabs={[]} activeTabId={null} />);
    const publish = (type: string, id: string, goal: string, session: string, status?: string) => {
      act(() => {
        for (const listener of listeners) {
          listener({
            type,
            ownerId: 1,
            receivedAt: 100,
            session_id: session,
            payload: { subagent_id: id, goal, status },
          });
        }
      });
    };
    publish('subagent.start', 'agent-1', 'Run documentation checks', sessionId);
    publish('subagent.start', 'agent-2', 'Another conversation', 'different-session');
    const section = screen.getByRole('region', { name: 'Subagents' });
    expect(
      within(section)
        .getByRole('button', { name: 'Run documentation checks, Running' })
        .querySelector('svg')
    ).toHaveClass('animate-spin', 'text-accent');
    publish('subagent.complete', 'agent-1', 'Run documentation checks', sessionId, 'failed');
    expect(within(section).getAllByRole('button')).toHaveLength(1);
    expect(
      within(section)
        .getByRole('button', { name: 'Run documentation checks, Failed' })
        .querySelector('svg')
    ).toHaveClass('text-danger');
  });

  it('restores a stale running subagent as interrupted until a new completion arrives', () => {
    saveSubagentSnapshot(sessionId, {
      open: [],
      groups: [
        {
          anchorMessageId: 'message-1',
          items: [
            {
              id: 'saved-agent',
              displayName: 'Build reviewer',
              status: 'active',
              objective: 'Review build output',
              startedAt: '2026-12-06T00:00:00Z',
            },
          ],
        },
      ],
    });
    let publish: (event: OriaCoreHostEventView) => void = () => undefined;
    vi.stubGlobal('electronAPI', {
      oriaCore: {
        onEvent: (listener: typeof publish) => {
          publish = listener;
          return () => undefined;
        },
      },
    });
    const runEvents: AgentRunEvent[] = [
      {
        id: 'saved-start',
        stepId: 'saved-agent',
        sessionId,
        kind: 'subagent.start',
        title: 'Run event title',
        status: 'running',
        timestamp: new Date('2026-12-06T00:00:01Z'),
      },
    ];
    function Workspace() {
      const [topology, setTopology] = useState(() => ({
        ...createOriaCoreWorkspacePanelState(),
        tabs: [launcherTab],
        activeTabId: launcherTab.id,
      }));
      return (
        <OriaCoreDesktopWorkspace
          {...workspaceProps}
          tabs={topology.tabs}
          activeTabId={topology.activeTabId}
          runEvents={runEvents}
          onUpdateTabState={(id, state) =>
            setTopology((current) => updateOriaCoreWorkspaceTab(current, id, { state }))
          }
        />
      );
    }
    render(<Workspace />);
    const section = screen.getByRole('region', { name: 'Subagents' });
    expect(within(section).getAllByRole('button')).toHaveLength(1);
    fireEvent.click(within(section).getByRole('button', { name: 'Review build output, Failed' }));
    expect(screen.getByText('Build reviewer')).toBeVisible();
    const output = `${'Build log line\n'.repeat(400)}Last build log line`;
    act(() =>
      publish({
        type: 'subagent.complete',
        ownerId: 1,
        receivedAt: Date.parse('2026-12-06T00:00:03Z'),
        session_id: sessionId,
        payload: {
          subagent_id: 'saved-agent',
          status: 'done',
          summary: 'Build passed',
          output_tail: output,
        },
      })
    );
    expect(screen.getByText('Completed')).toBeVisible();
    expect(screen.getByText('3 seconds')).toBeVisible();
    expect(screen.getByText('Build passed')).toBeVisible();
    expect(screen.getByText(/Last build log line/).textContent).toBe(output);
  });

  it('lists all repository PRs through paginated inbox results when unfiltered prList is empty', async () => {
    const prList = vi.fn(async () => ({ ghReady: false, prs: [] }));
    const pr = (number: number) => ({
      number,
      title: `Open change ${number}`,
      state: 'OPEN',
      url: `https://github.com/oria/demo/pull/${number}`,
    });
    const prInbox = vi
      .fn()
      .mockResolvedValueOnce({
        status: 'ready',
        sections: { results: [96, 97, 98, 99, 100].map(pr), authored: [pr(500)] },
        pageInfo: { results: { hasNextPage: true, endCursor: 'next-page' } },
      })
      .mockResolvedValueOnce({ status: 'ready', sections: { results: [pr(103)] } });
    vi.stubGlobal('electronAPI', {
      gitPanel: {
        prList,
        prInbox,
        getSummary: async () => ({
          isRepository: true,
          branch: 'master',
          originUrl: 'git@github.com:oria/demo.git',
        }),
      },
    });
    render(<OriaCoreDesktopWorkspace {...workspaceProps} />);
    const section = await screen.findByRole('region', { name: 'Pull requests' });
    expect(within(section).getByText('6')).toBeVisible();
    expect(prList).toHaveBeenCalledWith({ sessionId });
    const request = { sessionId, view: 'all', state: 'OPEN', repo: 'oria/demo', query: 'is:open' };
    expect(prInbox).toHaveBeenNthCalledWith(1, request);
    expect(prInbox).toHaveBeenNthCalledWith(2, { ...request, after: { results: 'next-page' } });
    fireEvent.click(within(section).getByRole('button', { name: 'See all' }));
    expect(within(section).getByRole('button', { name: '#96 Open change 96' })).toBeVisible();
    expect(within(section).getByRole('button', { name: '#103 Open change 103' })).toBeVisible();
    expect(within(section).queryByText('Open change 500')).toBeNull();
  });

  it('does not expose the personal inbox outside a repository', async () => {
    const prList = vi.fn();
    const prInbox = vi.fn(async () => ({
      status: 'ready',
      sections: {
        authored: [
          {
            number: 7,
            title: 'Inbox change',
            state: 'OPEN',
            url: 'https://github.com/oria/demo/pull/7',
          },
        ],
      },
    }));
    const getSummary = vi.fn(async () => ({ isRepository: false }));
    vi.stubGlobal('electronAPI', {
      gitPanel: {
        prList,
        prInbox,
        getSummary,
      },
    });
    await act(async () => {
      render(<OriaCoreDesktopWorkspace {...workspaceProps} />);
    });
    expect(getSummary).toHaveBeenCalledWith({ sessionId });
    expect(screen.queryByRole('button', { name: '#7 Inbox change' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Pull requests' })).toBeNull();
    expect(prList).not.toHaveBeenCalled();
    expect(prInbox).not.toHaveBeenCalled();
  });

  it('opens side chat and scrolls to the selected earlier question', async () => {
    const scroll = vi.fn<(this: HTMLElement, options: ScrollIntoViewOptions) => void>();
    const previous = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: scroll,
    });
    const messages = [
      { id: 'one', role: 'user' as const, content: 'First question', timestamp },
      { id: 'two', role: 'assistant' as const, content: 'First answer', timestamp },
      { id: 'three', role: 'user' as const, content: 'Latest question', timestamp },
      { id: 'four', role: 'assistant' as const, content: 'Latest answer', timestamp },
    ];
    function Workspace() {
      const [topology, setTopology] = useState(() => ({
        ...createOriaCoreWorkspacePanelState(),
        tabs: [launcherTab],
        activeTabId: launcherTab.id,
      }));
      return (
        <OriaCoreDesktopWorkspace
          {...workspaceProps}
          tabs={topology.tabs}
          activeTabId={topology.activeTabId}
          sideChatState={{
            messages,
            input: '',
            isResponding: false,
            streamingText: '',
            setInput: vi.fn(),
            send: vi.fn(),
            clear: vi.fn(),
          }}
          onOpenNewTab={(kind) => {
            if (kind === 'side-chat')
              setTopology((current) => ensureOriaCoreWorkspaceSingletonTab(current, { kind }));
          }}
        />
      );
    }
    try {
      render(<Workspace />);
      fireEvent.click(screen.getByRole('button', { name: 'First question' }));
      expect(screen.getByText('First answer')).toBeVisible();
      expect(screen.getByText('Latest answer')).toBeVisible();
      await waitFor(() => {
        expect(
          scroll.mock.contexts.some(
            (row) =>
              row.dataset.sideChatMessageId === 'one' && row.textContent?.includes('First question')
          )
        ).toBe(true);
      });
    } finally {
      if (previous) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', previous);
      else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    }
  });

  it('opens the terminal tab on the selected agent process output', () => {
    function Workspace() {
      const [topology, setTopology] = useState(() => ({
        ...createOriaCoreWorkspacePanelState(),
        tabs: [launcherTab],
        activeTabId: launcherTab.id,
      }));
      const [activeTerminalId, setActiveTerminalId] = useState('proc_first');
      return (
        <OriaCoreDesktopWorkspace
          {...workspaceProps}
          tabs={topology.tabs}
          activeTabId={topology.activeTabId}
          state={{
            ...workspaceProps.state,
            activeTerminalId,
            agentTerminals: [
              { processId: 'proc_first', chunks: ['First process output'] },
              { processId: 'proc_second', chunks: ['Second process output'] },
            ],
          }}
          onSelectTerminal={setActiveTerminalId}
          onOpenNewTab={(kind) => {
            if (kind === 'terminal') {
              setTopology((current) => ensureOriaCoreWorkspaceSingletonTab(current, { kind }));
            }
          }}
        />
      );
    }
    render(<Workspace />);
    fireEvent.click(screen.getByRole('button', { name: 'Agent process 2, Running' }));
    const terminal = screen.getByRole('tabpanel', { name: 'Terminal' });
    expect(within(terminal).getByText('Second process output')).toBeVisible();
    expect(within(terminal).queryByText('First process output')).toBeNull();
  });

  it('loads pull requests only for a visible launcher and reuses the same revision', async () => {
    const revParse = vi.fn(async () => 'revision-1');
    const prList = vi.fn(async () => ({
      ghReady: true,
      prs: [{ number: 1, title: 'First revision' }],
    }));
    vi.stubGlobal('electronAPI', {
      gitPanel: {
        getSummary: async () => ({ isRepository: true, branch: 'topic' }),
        revParse,
        prList,
      },
    });

    const { rerender } = render(
      <OriaCoreDesktopWorkspace {...workspaceProps} workspaceVisible={false} />
    );
    expect(prList).not.toHaveBeenCalled();
    rerender(<OriaCoreDesktopWorkspace {...workspaceProps} />);
    expect(await screen.findByRole('button', { name: /First revision/ })).toBeVisible();
    rerender(
      <OriaCoreDesktopWorkspace {...workspaceProps} tabs={[reviewTab]} activeTabId={reviewTab.id} />
    );
    expect(screen.queryByRole('textbox', { name: 'Search or enter a URL' })).toBeNull();
    rerender(<OriaCoreDesktopWorkspace {...workspaceProps} />);
    await waitFor(() => expect(revParse).toHaveBeenCalledTimes(2));
    expect(prList).toHaveBeenCalledOnce();

    revParse.mockResolvedValue('revision-2');
    prList.mockResolvedValue({ ghReady: true, prs: [{ number: 2, title: 'Second revision' }] });
    rerender(<OriaCoreDesktopWorkspace {...workspaceProps} workspaceVisible={false} />);
    rerender(<OriaCoreDesktopWorkspace {...workspaceProps} />);
    expect(await screen.findByRole('button', { name: /Second revision/ })).toBeVisible();
    expect(prList).toHaveBeenCalledTimes(2);
  });
});

describe('Side question history', () => {
  const key = 'oria:side-chat-history:v1';
  const options = { parentTitle: 'Conversation', language: 'en' as const, parentMessages: [] };

  it('persists Q&A by session across switches and remounts, and persists clearing it', async () => {
    const { result, rerender, unmount } = renderHook(
      (parentSessionId) => useSideChat({ ...options, parentSessionId }),
      { initialProps: sessionId }
    );
    act(() => result.current.setInput('Where is the guide?'));
    await act(() => result.current.send());
    const contents = result.current.messages.map(({ content }) => content);
    expect(contents).toHaveLength(2);
    expect(contents[0]).toBe('Where is the guide?');
    rerender('different-session');
    expect(result.current.messages).toEqual([]);
    rerender(sessionId);
    expect(result.current.messages.map(({ content }) => content)).toEqual(contents);
    unmount();

    const restored = renderHook(() => useSideChat({ ...options, parentSessionId: sessionId }));
    expect(restored.result.current.messages.map(({ content }) => content)).toEqual(contents);
    expect(restored.result.current.messages[0].timestamp).toBeInstanceOf(Date);
    act(() => restored.result.current.clear());
    expect(JSON.parse(localStorage.getItem(key)!)[sessionId]).toBeUndefined();
  });

  it('restores the latest 30 sessions and up to 24 messages, and tolerates malformed JSON', () => {
    const messages = Array.from({ length: 26 }, (_, index) => ({
      id: `message-${index}`,
      role: 'user',
      content: `Question ${index}`,
      timestamp: new Date(index),
    }));
    localStorage.setItem(
      key,
      JSON.stringify(
        Object.fromEntries(
          Array.from({ length: 31 }, (_, index) => [
            `session-${index}`,
            messages.map((message) => ({
              ...message,
              timestamp: new Date(+message.timestamp + index * 100),
            })),
          ])
        )
      )
    );
    const { result, unmount } = renderHook(() =>
      useSideChat({ ...options, parentSessionId: 'session-30' })
    );
    expect(result.current.messages).toHaveLength(24);
    expect(result.current.messages[0].id).toBe('message-2');
    expect(Object.keys(JSON.parse(localStorage.getItem(key)!))).toHaveLength(30);
    expect(JSON.parse(localStorage.getItem(key)!)['session-0']).toBeUndefined();
    unmount();
    localStorage.setItem(key, '{unreadable');
    expect(
      renderHook(() => useSideChat({ ...options, parentSessionId: sessionId })).result.current
        .messages
    ).toEqual([]);
  });
});
