import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const ipcHarness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  isSessionAuthorized: vi.fn(() => true),
  acquireStartupLease: vi.fn(),
  createSession: vi.fn(async () => ({ sessionId: 'pty-1' })),
  attachTaskSessions: vi.fn(async () => []),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: any[]) => any) =>
      ipcHarness.handlers.set(channel, handler)
    ),
  },
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: { isSessionAuthorized: ipcHarness.isSessionAuthorized },
}));

vi.mock('@electron/modules/workspace-authority/default', () => ({
  getDefaultSessionWorkspaceAuthority: () => ({
    acquireStartupLease: ipcHarness.acquireStartupLease,
  }),
}));

vi.mock('@electron/modules/terminal/service', () => ({
  terminalService: {
    createSession: ipcHarness.createSession,
    attachTaskSessions: ipcHarness.attachTaskSessions,
    write: vi.fn(),
    resize: vi.fn(),
    kill: vi.fn(),
    renameSession: vi.fn(),
  },
}));
import {
  planTerminalWorkspaceSwitch,
  type TerminalWorkspaceSessionState,
} from '../../src/modules/chat-shell/hooks/useTerminalSessions';
import * as terminalHooks from '../../src/modules/chat-shell/hooks/useTerminalSessions';

const tempDirs: string[] = [];

afterEach(async () => {
  ipcHarness.handlers.clear();
  vi.clearAllMocks();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function terminal(
  overrides: Partial<TerminalWorkspaceSessionState> = {}
): TerminalWorkspaceSessionState {
  return {
    id: 'terminal-a',
    name: '',
    cwd: '/repo/main',
    electronSessionId: null,
    lines: [],
    status: 'idle',
    ...overrides,
  };
}

describe('Terminal active workspace root', () => {
  it('builds create requests from the task session id without a renderer cwd', () => {
    const buildRequest = (
      terminalHooks as typeof terminalHooks & {
        buildTerminalCreateRequest?: (sessionId?: string) => { sessionId: string };
      }
    ).buildTerminalCreateRequest;

    expect(buildRequest).toBeTypeOf('function');
    expect(buildRequest?.('task-1')).toEqual({ sessionId: 'task-1' });
    expect(() => buildRequest?.()).toThrow(/task session/i);
  });

  it('does not request reconnect until the task has an available workspace root', () => {
    const buildRequest = (
      terminalHooks as typeof terminalHooks & {
        buildTerminalReconnectRequest?: (
          sessionId?: string,
          workspaceRoot?: string
        ) => { taskSessionId: string } | undefined;
      }
    ).buildTerminalReconnectRequest;

    expect(buildRequest).toBeTypeOf('function');
    expect(buildRequest?.('task-1', '/repo/main')).toEqual({ taskSessionId: 'task-1' });
    expect(buildRequest?.('task-1', undefined)).toBeUndefined();
    expect(buildRequest?.(undefined, '/repo/main')).toBeUndefined();
  });

  it('rebinds an unused terminal when the active task switches to its worktree', () => {
    const result = planTerminalWorkspaceSwitch(
      [terminal()],
      'terminal-a',
      '/managed/worktrees/task-1',
      () => 'terminal-b'
    );

    expect(result.activeSessionId).toBe('terminal-a');
    expect(result.sessions).toEqual([
      expect.objectContaining({ id: 'terminal-a', cwd: '/managed/worktrees/task-1' }),
    ]);
  });

  it('does not retarget a running terminal and activates a new session for the new root', () => {
    const running = terminal({
      electronSessionId: 'pty-a',
      status: 'running',
      lines: [
        {
          id: 'line-1',
          stream: 'stdout',
          text: 'still running',
          timestamp: new Date('2026-07-29T00:00:00.000Z'),
        },
      ],
    });
    const result = planTerminalWorkspaceSwitch(
      [running],
      'terminal-a',
      '/managed/worktrees/task-1',
      () => 'terminal-b'
    );

    expect(result.activeSessionId).toBe('terminal-b');
    expect(result.sessions).toEqual([
      running,
      expect.objectContaining({
        id: 'terminal-b',
        cwd: '/managed/worktrees/task-1',
        electronSessionId: null,
        lines: [],
      }),
    ]);
  });

  it('returns to an existing terminal for a workspace instead of creating duplicates', () => {
    const main = terminal({ electronSessionId: 'pty-a', status: 'running' });
    const worktree = terminal({ id: 'terminal-b', cwd: '/managed/worktrees/task-1' });
    let created = false;
    const result = planTerminalWorkspaceSwitch(
      [main, worktree],
      'terminal-a',
      '/managed/worktrees/task-1',
      () => {
        created = true;
        return 'terminal-c';
      }
    );

    expect(result.activeSessionId).toBe('terminal-b');
    expect(result.sessions).toEqual([main, worktree]);
    expect(created).toBe(false);
  });

  it('moves to an unscoped terminal for a projectless session', () => {
    const result = planTerminalWorkspaceSwitch(
      [terminal({ electronSessionId: 'pty-a', status: 'running' })],
      'terminal-a',
      undefined,
      () => 'terminal-projectless'
    );

    expect(result.activeSessionId).toBe('terminal-projectless');
    expect(result.sessions.at(-1)?.cwd).toBeUndefined();
  });
});

describe('Terminal main-process workspace authority', () => {
  function sender(id = 77) {
    return { id, isDestroyed: () => false };
  }

  it('uses the Hermes-bound native cwd and never acquires a legacy lease', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'newcc-terminal-oria-core-root-'));
    tempDirs.push(cwd);
    const renderer = sender();
    const { bindSessionWorkspaceRoot } =
      await import('@electron/modules/workspace-fs/root-registry');
    const { registerTerminalIpc } = await import('@electron/modules/terminal/ipc');
    await bindSessionWorkspaceRoot(renderer as never, 'task-1', cwd);
    registerTerminalIpc({ runtimeAuthority: 'oriaCore' });

    await ipcHarness.handlers.get('terminal:create')?.(
      { sender: renderer },
      { sessionId: 'task-1' }
    );

    const effectiveCwd = await realpath(cwd);

    expect(ipcHarness.createSession).toHaveBeenCalledWith(
      { taskSessionId: 'task-1', workspaceRoot: effectiveCwd, cwd: effectiveCwd },
      renderer
    );
    expect(ipcHarness.acquireStartupLease).not.toHaveBeenCalled();
  });

  it('fails closed for Oria Core without a binding and preserves legacy-dev lease resolution', async () => {
    const cwd = await mkdtemp(path.join(tmpdir(), 'newcc-terminal-legacy-root-'));
    tempDirs.push(cwd);
    const renderer = sender(78);
    const { registerTerminalIpc } = await import('@electron/modules/terminal/ipc');
    registerTerminalIpc({ runtimeAuthority: 'oriaCore' });

    await expect(
      ipcHarness.handlers.get('terminal:create')?.(
        { sender: renderer },
        { sessionId: 'task-missing' }
      )
    ).rejects.toThrow(/no authorized Oria Core workspace root/i);
    expect(ipcHarness.acquireStartupLease).not.toHaveBeenCalled();

    ipcHarness.handlers.clear();
    const release = vi.fn();
    ipcHarness.acquireStartupLease.mockResolvedValueOnce({
      workspace: { workspaceRoot: cwd },
      release,
    });
    registerTerminalIpc({ runtimeAuthority: 'legacy-dev' });
    await ipcHarness.handlers.get('terminal:create')?.(
      { sender: renderer },
      { sessionId: 'task-legacy' }
    );
    expect(ipcHarness.acquireStartupLease).toHaveBeenCalledWith('task-legacy');
    expect(release).toHaveBeenCalledOnce();
  });
});
