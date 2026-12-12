import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { gitPanelService } from '@electron/modules/git-panel/service';
import { emptyOriaCoreLiveTurn } from '../../src/modules/oria-shell/model/oriaCoreLiveTurn';
import {
  emptyOriaCoreChatProjection,
  projectOriaCoreEvent,
} from '../../src/modules/oria-shell/model/projectOriaCoreEvent';
import { projectOriaCoreTaskStatus } from '../../src/modules/oria-shell/model/projectOriaCoreProductShell';
import type {
  OriaCoreHostEventView,
  OriaCoreSessionView,
} from '../../src/modules/oria-shell/model/types';
import { SessionOverviewPopover } from '../../src/modules/oria-shell/components/SessionOverviewPopover';
import { useOriaCoreUnreadSessions } from '../../src/modules/oria-shell/hooks/useOriaCoreShellSessions';
import { ChangesShipBar } from '../../src/widgets/detail-panel/ui/tabs/ChangesShipBar';

const { execFile } = vi.hoisted(() => ({ execFile: vi.fn() }));
vi.mock('child_process', async (importOriginal) => {
  const { promisify } = await import('node:util');
  Object.defineProperty(execFile, promisify.custom, {
    value: (command: string, args: string[], options: unknown) =>
      new Promise((resolve, reject) => {
        execFile(command, args, options, (error: Error | null, stdout: string, stderr: string) => {
          if (error) reject(error);
          else resolve({ stdout, stderr });
        });
      }),
  });
  return { ...(await importOriginal<typeof import('child_process')>()), execFile };
});

const gitSummary = {
  isRepository: true,
  branch: 'feature/workbench',
  defaultBranch: 'main',
  originUrl: 'https://github.com/example/oria.git',
  compareUrl: null,
  fileCount: 1,
  stagedFileCount: 0,
  additions: 1,
  deletions: 0,
  ahead: 1,
  behind: 0,
  hasUpstream: true,
};

function session(sessionId: string): OriaCoreSessionView {
  return {
    sessionId,
    storedSessionId: sessionId,
    parentSessionId: null,
    workspaceKind: 'project',
    projectId: 'project',
    title: sessionId,
    cwd: '/repo',
    profile: null,
    updatedAt: null,
    pinned: false,
    semanticArchive: null,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  execFile.mockReset();
  localStorage.removeItem('oria:unread-sessions:v1');
});

describe('K1 sidebar continuity', () => {
  it('projects completed, failed and waiting background sessions', () => {
    const projection = emptyOriaCoreChatProjection({ state: 'ready' });
    expect(
      projectOriaCoreTaskStatus({
        ...projection,
        activeSessionId: 'active',
        sessions: ['active', 'completed', 'failed', 'waiting'].map(session),
        pendingPromptBuffer: {
          waiting: { kind: 'clarify', sessionId: 'waiting', requestId: 'prompt', payload: {} },
        },
        liveTurnsBySession: new Map([
          ['completed', { ...emptyOriaCoreLiveTurn(), activeTurnStatus: 'complete' }],
          ['failed', { ...emptyOriaCoreLiveTurn(), activeTurnStatus: 'error' }],
          ['waiting', { ...emptyOriaCoreLiveTurn(), activeTurnStatus: 'running' }],
        ]),
      })
    ).toEqual({ active: 'idle', completed: 'completed', failed: 'failed', waiting: 'needs-input' });
  });

  it('timestamps background turn start and completion without changing the active thread', () => {
    const projection = {
      ...emptyOriaCoreChatProjection({ state: 'ready' }),
      activeSessionId: 'active',
      sessions: ['active', 'background'].map(session),
    };
    const started = projectOriaCoreEvent(projection, {
      ownerId: 1,
      type: 'turn.start',
      session_id: 'background',
      receivedAt: 1000,
      payload: {},
    });
    expect(started.sessions[1].updatedAt).toBe('1970-01-01T00:00:01.000Z');
    const completed = projectOriaCoreEvent(started, {
      ownerId: 1,
      type: 'message.complete',
      session_id: 'background',
      receivedAt: 2000,
      payload: { text: 'Done' },
    });
    expect(completed.sessions[1].updatedAt).toBe('1970-01-01T00:00:02.000Z');
    expect(completed.sessions[0]).toBe(projection.sessions[0]);
    expect(completed.messages).toBe(projection.messages);
  });

  it('restores unread IDs on remount and clears them when the session is activated', () => {
    const listeners = new Set<(event: OriaCoreHostEventView) => void>();
    const subscribe = (listener: (event: OriaCoreHostEventView) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    };
    const event = (type: string, sessionId: string): OriaCoreHostEventView => ({
      ownerId: 1,
      session_id: sessionId,
      type,
      receivedAt: 1000,
      payload: {},
    });
    const first = renderHook(() => useOriaCoreUnreadSessions('active', subscribe));
    act(() => {
      for (const listener of listeners) {
        listener(event('message.complete', 'completed'));
        listener(event('turn.completed', 'finished'));
        listener(event('error', 'failed'));
        listener(event('message.complete', 'active'));
      }
    });
    expect(first.result.current.isUnreadBySessionId).toEqual({
      completed: true,
      finished: true,
      failed: true,
    });
    first.unmount();

    const restored = renderHook(({ active }) => useOriaCoreUnreadSessions(active, subscribe), {
      initialProps: { active: 'active' },
    });
    expect(restored.result.current.isUnreadBySessionId.completed).toBe(true);
    restored.rerender({ active: 'completed' });
    expect(restored.result.current.isUnreadBySessionId).toEqual({ finished: true, failed: true });
    expect(JSON.parse(localStorage.getItem('oria:unread-sessions:v1')!)).toEqual([
      'finished',
      'failed',
    ]);
  });

  it('keeps background subagent events with the background turn snapshot', () => {
    const projection = {
      ...emptyOriaCoreChatProjection({ state: 'ready' }),
      activeSessionId: 'active',
    };
    const event = (type: string, payload: object): OriaCoreHostEventView => ({
      ownerId: 1,
      session_id: 'background',
      type,
      receivedAt: 1000,
      payload,
    });
    const started = projectOriaCoreEvent(
      projection,
      event('subagent.start', {
        subagent_id: 'worker',
        text: 'Review changes',
      })
    );
    const finished = projectOriaCoreEvent(
      started,
      event('subagent.complete', {
        subagent_id: 'worker',
        status: 'done',
        summary: 'Reviewed',
      })
    );
    expect(finished.subagentActivity).toBe(projection.subagentActivity);
    expect(finished.liveTurnsBySession?.get('background')?.subagentActivity?.open).toMatchObject([
      { id: 'worker', status: 'done', result: 'Reviewed' },
    ]);
  });
});

describe('K1 Git service', () => {
  it('sets origin as upstream on the first push of the current branch', async () => {
    execFile.mockImplementation((_file, args: string[], _options, callback) => {
      if (args[2] === 'push') callback(null, '', '');
      else if (args.includes('--show-current')) callback(null, 'feature/workbench\n', '');
      else callback(new Error('no upstream configured'));
    });
    await expect(gitPanelService.push('/repo')).resolves.toMatchObject({ ok: true });
    expect(execFile).toHaveBeenCalledWith(
      'git',
      ['-C', '/repo', 'push', '-u', 'origin', 'feature/workbench'],
      expect.any(Object),
      expect.any(Function)
    );
  });

  it('reports divergence against the tracked branch', async () => {
    execFile.mockImplementation((_file, args: string[], _options, callback) => {
      if (args.includes('--is-inside-work-tree')) callback(null, 'true', '');
      else if (args.includes('HEAD...@{u}')) callback(null, '3\t2\n', '');
      else callback(null, '', '');
    });
    await expect(gitPanelService.getSummary('/tracked')).resolves.toMatchObject({
      ahead: 3,
      behind: 2,
      hasUpstream: true,
    });
  });

  it.each([
    ['pull', ['pull', '--ff-only']],
    ['fetch', ['fetch']],
    ['stashPush', ['stash', 'push', '--include-untracked']],
    ['stashPop', ['stash', 'pop', '--index']],
  ] as const)('runs the repository-scoped %s action', async (method, args) => {
    execFile.mockImplementation((_file, _args, _options, callback) => callback(null, '', ''));
    await expect(gitPanelService[method]('/repo')).resolves.toMatchObject({ ok: true });
    expect(execFile).toHaveBeenCalledWith(
      'git',
      ['-C', '/repo', ...args],
      expect.any(Object),
      expect.any(Function)
    );
  });

  it('reports unmerged files as conflicts and excludes them from staged files', async () => {
    execFile.mockImplementation((_file, args: string[], _options, callback) => {
      const stdout = args[2] === 'status' ? 'UU both.ts\0AA add.ts\0DD delete.ts\0' : 'main\n';
      callback(null, stdout, '');
    });
    await expect(gitPanelService.getStatus('/repo')).resolves.toMatchObject({
      stagedFiles: [],
      changedFiles: ['both.ts', 'add.ts', 'delete.ts'].map((filePath) => ({
        filePath,
        status: 'conflict',
      })),
    });
  });
});

describe('K1 Changes ship bar', () => {
  it.each([null, 42])('offers the branch creation and PR controls (PR %s)', async (number) => {
    vi.stubGlobal('electronAPI', {
      gitPanel: {
        getSummary: async () => gitSummary,
        shipInfo: async () => ({
          ghReady: true,
          pr:
            number === null
              ? null
              : {
                  number,
                  url: 'https://github.com/example/oria/pull/42',
                  state: 'OPEN',
                  checks: [],
                  mergeable: 'MERGEABLE',
                  commentCount: 0,
                  comments: [],
                },
        }),
        listBranches: async () => ({
          ok: true,
          branches: [{ name: 'feature/workbench', current: true }],
        }),
      },
    });
    render(
      <ChangesShipBar
        sessionId="active"
        language="en"
        revision={0}
        pending={false}
        onPendingChange={vi.fn()}
        onRefresh={vi.fn(async () => {})}
      />
    );
    await screen.findByText('feature/workbench');
    fireEvent.click(screen.getByRole('button', { name: 'Switch branch' }));
    await screen.findByRole('menuitem', { name: '+ New branch…' });
    const prAction = await screen.findByRole('button', {
      name: number === null ? 'Create PR' : `View PR #${number}`,
    });
    fireEvent.click(prAction);
    await screen.findByRole('dialog');
  });

  it('creates and checks out the typed branch through Git IPC', async () => {
    let branch = gitSummary.branch;
    const createBranch = vi.fn(async ({ branchName }: { branchName: string }) => {
      branch = branchName;
      return { ok: true };
    });
    vi.stubGlobal('electronAPI', {
      gitPanel: {
        getSummary: async () => ({ ...gitSummary, branch }),
        listBranches: async () => ({ ok: true, branches: [{ name: branch, current: true }] }),
        createBranch,
      },
    });
    const onRefresh = vi.fn(async () => {});
    render(
      <ChangesShipBar
        sessionId="active"
        language="en"
        revision={0}
        pending={false}
        onPendingChange={vi.fn()}
        onRefresh={onRefresh}
      />
    );
    await screen.findByText('feature/workbench');
    fireEvent.click(screen.getByRole('button', { name: 'Switch branch' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: '+ New branch…' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'New branch name' }), {
      target: { value: ' feature/k1 ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create branch' }));
    await waitFor(() =>
      expect(
        within(screen.getByRole('button', { name: 'Switch branch' })).getByText('feature/k1')
      ).toBeTruthy()
    );
    expect(createBranch).toHaveBeenCalledWith({ sessionId: 'active', branchName: 'feature/k1' });
    expect(onRefresh).toHaveBeenCalled();
  });
});

it('shows deduplicated open PRs with their checks and opens the selected PR', async () => {
  const url = 'https://github.com/example/oria/pull/42';
  const prInbox = vi.fn(async () => ({
    status: 'ready',
    sections: { authored: [{ number: 42, state: 'OPEN', title: 'Ship Workbench', url }] },
  }));
  const openExternalUrl = vi.fn();
  vi.stubGlobal('electronAPI', {
    openExternalUrl,
    gitPanel: {
      getSummary: async () => gitSummary,
      prInbox,
      prList: async () => ({
        ghReady: true,
        prs: [{ number: 42, state: 'open', title: 'Ship Workbench', url, checkState: 'success' }],
      }),
    },
  });
  render(
    <SessionOverviewPopover
      sessionId="active"
      language="en"
      canDock={false}
      processes={[]}
      subagents={[]}
      artifacts={[]}
      onOpenTool={vi.fn()}
      onOpenProcess={vi.fn()}
      onOpenSubagent={vi.fn()}
      onOpenArtifact={vi.fn()}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Overview' }));
  const row = await screen.findByRole('button', { name: '#42 Ship Workbench · Checks passed' });
  expect(prInbox).toHaveBeenCalledWith({
    sessionId: 'active',
    view: 'all',
    state: 'OPEN',
    repo: 'example/oria',
  });
  fireEvent.click(row);
  expect(openExternalUrl).toHaveBeenCalledWith(url);
});
