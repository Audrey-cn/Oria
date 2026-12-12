import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  createSession: vi.fn(() => ({
    sessionId: 'terminal-1',
    cwd: '/tmp/newcc-terminal',
    shell: '/bin/zsh',
    status: 'running',
  })),
  attachTaskSessions: vi.fn(() => [
    {
      sessionId: 'terminal-1',
      taskSessionId: 'task-1',
      name: 'Task terminal',
      cwd: '/persisted/worktree',
      shell: '/bin/zsh',
      status: 'running',
      events: [],
      latestSequence: 0,
      truncated: false,
    },
  ]),
  write: vi.fn(() => ({ ok: true })),
  resize: vi.fn(() => ({ ok: true })),
  kill: vi.fn(() => ({ ok: true })),
  renameSession: vi.fn(async () => ({ ok: true })),
  resolveProject: vi.fn(async () => ({
    profile: 'work',
    isAuto: false,
    projectId: 'project-1',
    root: '/canonical/project',
  })),
  createOriaCoreSession: vi.fn(),
  getByWebContentsId: vi.fn(() => ({ type: 'main' })),
  isSessionAuthorized: vi.fn(() => true),
  releaseWorkspaceLease: vi.fn(),
  acquireWorkspaceLease: vi.fn(async () => ({
    workspace: {
      sessionId: 'task-1',
      workspaceKind: 'project',
      workspaceRoot: '/persisted/worktree',
    },
    release: harness.releaseWorkspaceLease,
  })),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      harness.handlers.set(channel, handler);
    }),
    removeHandler: vi.fn((channel: string) => harness.handlers.delete(channel)),
  },
}));

vi.mock('@electron/modules/terminal/service', () => ({
  terminalService: {
    createSession: harness.createSession,
    attachTaskSessions: harness.attachTaskSessions,
    write: harness.write,
    resize: harness.resize,
    kill: harness.kill,
    renameSession: harness.renameSession,
  },
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: harness.getByWebContentsId,
    isSessionAuthorized: harness.isSessionAuthorized,
  },
}));

vi.mock('@electron/modules/workspace-authority/default', () => ({
  getDefaultSessionWorkspaceAuthority: () => ({
    acquireStartupLease: harness.acquireWorkspaceLease,
  }),
}));

import { registerTerminalIpc } from '@electron/modules/terminal/ipc';
import { registerOriaCoreProjectNativeActions } from '@electron/modules/oria-engine/project-native-actions';

const owner = { id: 41, send: vi.fn(), isDestroyed: () => false };
const event = { sender: owner };

describe('terminal IPC security boundary', () => {
  beforeEach(() => {
    harness.handlers.clear();
    vi.clearAllMocks();
    harness.getByWebContentsId.mockReturnValue({ type: 'main' });
    registerTerminalIpc();
  });

  it('resolves terminal cwd from the authorized persisted session instead of renderer input', async () => {
    const create = harness.handlers.get('terminal:create');

    expect(create).toBeDefined();
    await expect(
      create?.(event, { sessionId: 'task-1', name: 'Task terminal', cols: 100, rows: 32 })
    ).resolves.toMatchObject({ sessionId: 'terminal-1' });
    expect(harness.isSessionAuthorized).toHaveBeenCalledWith(owner.id, 'task-1');
    expect(harness.acquireWorkspaceLease).toHaveBeenCalledWith('task-1');
    expect(harness.createSession).toHaveBeenCalledWith(
      {
        taskSessionId: 'task-1',
        workspaceRoot: '/persisted/worktree',
        cwd: '/persisted/worktree',
        name: 'Task terminal',
        cols: 100,
        rows: 32,
      },
      owner
    );
    expect(harness.releaseWorkspaceLease).toHaveBeenCalledOnce();
  });

  it('rejects a renderer that is not authorized for the requested task session', async () => {
    const create = harness.handlers.get('terminal:create');
    harness.isSessionAuthorized.mockReturnValueOnce(false);

    await expect(create?.(event, { sessionId: 'another-task' })).rejects.toThrow(/authorized/i);

    expect(harness.acquireWorkspaceLease).not.toHaveBeenCalled();
    expect(harness.createSession).not.toHaveBeenCalled();
  });

  it('rejects renderer-controlled cwd input at the IPC schema boundary', async () => {
    const create = harness.handlers.get('terminal:create');

    await expect(
      create?.(event, { sessionId: 'task-1', cwd: '/tmp/forged-workspace' })
    ).rejects.toThrow();

    expect(harness.acquireWorkspaceLease).not.toHaveBeenCalled();
    expect(harness.createSession).not.toHaveBeenCalled();
  });

  it('authorizes an explorer subdirectory against the session root before creating a terminal', async () => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), 'newcc-terminal-ipc-')));
    try {
      await mkdir(path.join(root, 'src'));
      harness.acquireWorkspaceLease.mockResolvedValueOnce({
        workspace: { sessionId: 'task-1', workspaceKind: 'project', workspaceRoot: root },
        release: harness.releaseWorkspaceLease,
      });
      await harness.handlers.get('terminal:create')?.(event, {
        sessionId: 'task-1',
        directory: 'src',
      });
      expect(harness.createSession).toHaveBeenLastCalledWith(
        expect.objectContaining({ workspaceRoot: root, cwd: path.join(root, 'src') }),
        owner
      );
      harness.createSession.mockClear();
      harness.acquireWorkspaceLease.mockResolvedValueOnce({
        workspace: { sessionId: 'task-1', workspaceKind: 'project', workspaceRoot: root },
        release: harness.releaseWorkspaceLease,
      });
      await expect(
        harness.handlers.get('terminal:create')?.(event, { sessionId: 'task-1', directory: '..' })
      ).rejects.toThrow(/outside/);
      expect(harness.createSession).not.toHaveBeenCalled();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('fails closed when the persisted session has no workspace root', async () => {
    const create = harness.handlers.get('terminal:create');
    harness.acquireWorkspaceLease.mockResolvedValueOnce({
      workspace: {
        sessionId: 'projectless-task',
        workspaceKind: 'projectless',
      },
      release: harness.releaseWorkspaceLease,
    });

    await expect(create?.(event, { sessionId: 'projectless-task' })).rejects.toThrow(
      /workspace root/i
    );

    expect(harness.createSession).not.toHaveBeenCalled();
    expect(harness.releaseWorkspaceLease).toHaveBeenCalledOnce();
  });

  it('releases the startup lease when PTY registration throws', async () => {
    const create = harness.handlers.get('terminal:create');
    harness.createSession.mockImplementationOnce(() => {
      throw new Error('PTY unavailable');
    });

    await expect(create?.(event, { sessionId: 'task-1' })).rejects.toThrow('PTY unavailable');

    expect(harness.releaseWorkspaceLease).toHaveBeenCalledOnce();
  });

  it('registers reconnect and returns task-scoped snapshots from the service', async () => {
    const reconnect = harness.handlers.get('terminal:reconnect');

    expect(reconnect).toBeDefined();
    await expect(reconnect?.(event, { taskSessionId: 'task-1' })).resolves.toEqual({
      sessions: [
        {
          sessionId: 'terminal-1',
          taskSessionId: 'task-1',
          name: 'Task terminal',
          cwd: '/persisted/worktree',
          shell: '/bin/zsh',
          status: 'running',
          events: [],
          latestSequence: 0,
          truncated: false,
        },
      ],
    });
    expect(harness.attachTaskSessions).toHaveBeenCalledWith('task-1', '/persisted/worktree', owner);
    expect(harness.releaseWorkspaceLease).toHaveBeenCalledOnce();
  });

  it('rejects unauthorized reconnect before acquiring a workspace lease or attaching', async () => {
    const reconnect = harness.handlers.get('terminal:reconnect');
    harness.isSessionAuthorized.mockReturnValueOnce(false);

    await expect(reconnect?.(event, { taskSessionId: 'task-1' })).rejects.toThrow(/authorized/i);

    expect(harness.acquireWorkspaceLease).not.toHaveBeenCalled();
    expect(harness.attachTaskSessions).not.toHaveBeenCalled();
  });

  it.each(['cwd', 'workspaceRoot', 'terminalId', 'ownerId'])(
    'rejects renderer-controlled reconnect field %s at the strict schema boundary',
    async (field) => {
      const reconnect = harness.handlers.get('terminal:reconnect');

      await expect(
        reconnect?.(event, { taskSessionId: 'task-1', [field]: '/tmp/forged' })
      ).rejects.toThrow();

      expect(harness.isSessionAuthorized).not.toHaveBeenCalled();
      expect(harness.acquireWorkspaceLease).not.toHaveBeenCalled();
      expect(harness.attachTaskSessions).not.toHaveBeenCalled();
    }
  );

  it('releases the startup lease when reconnect attachment throws', async () => {
    const reconnect = harness.handlers.get('terminal:reconnect');
    harness.attachTaskSessions.mockImplementationOnce(() => {
      throw new Error('attach failed');
    });

    await expect(reconnect?.(event, { taskSessionId: 'task-1' })).rejects.toThrow('attach failed');

    expect(harness.releaseWorkspaceLease).toHaveBeenCalledOnce();
  });

  it('fails reconnect closed when the authorized task has no workspace root', async () => {
    const reconnect = harness.handlers.get('terminal:reconnect');
    harness.acquireWorkspaceLease.mockResolvedValueOnce({
      workspace: {
        sessionId: 'projectless-task',
        workspaceKind: 'projectless',
      },
      release: harness.releaseWorkspaceLease,
    });

    await expect(reconnect?.(event, { taskSessionId: 'projectless-task' })).rejects.toThrow(
      /workspace root/i
    );

    expect(harness.attachTaskSessions).not.toHaveBeenCalled();
    expect(harness.releaseWorkspaceLease).toHaveBeenCalledOnce();
  });

  it('fails reconnect closed when workspace authority acquisition rejects', async () => {
    const reconnect = harness.handlers.get('terminal:reconnect');
    harness.acquireWorkspaceLease.mockRejectedValueOnce(new Error('authority unavailable'));

    await expect(reconnect?.(event, { taskSessionId: 'task-1' })).rejects.toThrow(
      'authority unavailable'
    );

    expect(harness.attachTaskSessions).not.toHaveBeenCalled();
    expect(harness.releaseWorkspaceLease).not.toHaveBeenCalled();
  });

  it('rejects malformed terminal writes before they reach the service', async () => {
    const write = harness.handlers.get('terminal:write');

    expect(write).toBeDefined();
    await expect(write?.(event, { sessionId: '', data: 42 })).rejects.toThrow();
    expect(harness.write).not.toHaveBeenCalled();
  });

  it('registers resize and forwards validated dimensions with the renderer owner', async () => {
    const resize = harness.handlers.get('terminal:resize');

    expect(resize).toBeDefined();
    await expect(
      resize?.(event, { sessionId: 'terminal-1', cols: 120, rows: 44 })
    ).resolves.toEqual({ ok: true });
    expect(harness.resize).toHaveBeenCalledWith('terminal-1', 120, 44, owner);
  });

  it('forwards write and kill ownership to the service', async () => {
    const write = harness.handlers.get('terminal:write');
    const kill = harness.handlers.get('terminal:kill');

    await expect(write?.(event, { sessionId: 'terminal-1', data: '\u0003' })).resolves.toEqual({
      ok: true,
    });
    await expect(kill?.(event, 'terminal-1')).resolves.toEqual({ ok: true });

    expect(harness.write).toHaveBeenCalledWith('terminal-1', '\u0003', owner);
    expect(harness.kill).toHaveBeenCalledWith('terminal-1', owner);
  });

  it('forwards rename ownership to the service', async () => {
    const rename = harness.handlers.get('terminal:rename');

    await expect(rename?.(event, { sessionId: 'terminal-1', name: 'Owned' })).resolves.toEqual({
      ok: true,
    });

    expect(harness.renameSession).toHaveBeenCalledWith('terminal-1', 'Owned', owner);
  });

  it('does not expose unscoped persisted terminal cwd records over IPC', () => {
    expect(harness.handlers.has('terminal:list-persisted')).toBe(false);
  });

  it('creates project terminals from the re-resolved canonical root and synthetic scope', async () => {
    registerOriaCoreProjectNativeActions({
      service: {
        resolveProject: harness.resolveProject,
        createSession: harness.createOriaCoreSession,
      } as never,
      terminal: {
        createSession: harness.createSession,
        attachTaskSessions: harness.attachTaskSessions,
      } as never,
    });
    const create = harness.handlers.get('oria-engine:create-project-terminal');
    const project = {
      id: 'project-1',
      path: '/renderer/forged/path',
      profile: 'work',
      isAuto: false,
    };

    await expect(
      create?.(event, { project, name: 'Project terminal', cols: 100, rows: 32 })
    ).resolves.toMatchObject({ sessionId: 'terminal-1' });
    expect(harness.resolveProject).toHaveBeenCalledWith(owner.id, project);
    expect(harness.createSession).toHaveBeenCalledWith(
      {
        taskSessionId: 'oria-core-project:work:project-1',
        workspaceRoot: '/canonical/project',
        cwd: '/canonical/project',
        name: 'Project terminal',
        cols: 100,
        rows: 32,
      },
      owner
    );
    expect(harness.createOriaCoreSession).not.toHaveBeenCalled();
  });

  it('reconnects only terminal sessions in the resolved project scope', async () => {
    harness.resolveProject.mockResolvedValueOnce({
      profile: null,
      isAuto: true,
      projectId: 'project-1',
      root: '/canonical/project',
    });
    registerOriaCoreProjectNativeActions({
      service: { resolveProject: harness.resolveProject },
      terminal: {
        createSession: harness.createSession,
        attachTaskSessions: harness.attachTaskSessions,
      },
    } as never);
    const project = { id: 'project-1', path: '/forged', profile: null, isAuto: true };

    await expect(
      harness.handlers.get('oria-engine:reconnect-project-terminal')?.(event, { project })
    ).resolves.toEqual({
      sessions: expect.any(Array),
    });
    expect(harness.resolveProject).toHaveBeenCalledWith(owner.id, project);
    expect(harness.attachTaskSessions).toHaveBeenCalledWith(
      'oria-core-project:launch:project-1',
      '/canonical/project',
      owner
    );
  });

  it.each(['oria-engine:create-project-terminal', 'oria-engine:reconnect-project-terminal'])(
    'rejects %s outside a live main window',
    async (channel) => {
      registerOriaCoreProjectNativeActions({
        service: { resolveProject: harness.resolveProject },
        terminal: {
          createSession: harness.createSession,
          attachTaskSessions: harness.attachTaskSessions,
        },
      } as never);
      harness.getByWebContentsId.mockReturnValue({ type: 'thread', sessionId: 's1' });
      const project = { id: 'project-1', path: '/repo', profile: null, isAuto: false };

      await expect(harness.handlers.get(channel)?.(event, { project })).rejects.toThrow(
        /main window/i
      );
      expect(harness.resolveProject).not.toHaveBeenCalled();
      expect(harness.createSession).not.toHaveBeenCalled();
      expect(harness.attachTaskSessions).not.toHaveBeenCalled();
    }
  );

  it('keeps ordinary terminal creation protected by Hermes session authorization', async () => {
    registerOriaCoreProjectNativeActions({
      service: { resolveProject: harness.resolveProject },
      terminal: {
        createSession: harness.createSession,
        attachTaskSessions: harness.attachTaskSessions,
      },
    } as never);
    harness.isSessionAuthorized.mockReturnValueOnce(false);

    await expect(
      harness.handlers.get('terminal:create')?.(event, { sessionId: 'unbound-session' })
    ).rejects.toThrow(/authorized/i);
    expect(harness.resolveProject).not.toHaveBeenCalled();
    expect(harness.createSession).not.toHaveBeenCalled();
  });
});
