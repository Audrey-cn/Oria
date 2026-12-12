import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (event: { sender: { id: number } }, request: unknown) => unknown>(),
  isSessionAuthorized: vi.fn(() => true),
  boundRoot: vi.fn<() => string | null>(() => null),
  sessionCwd: vi.fn<() => Promise<string | null>>(async () => null),
  git: vi.fn(),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: never) => harness.handlers.set(channel, handler),
    removeHandler: (channel: string) => harness.handlers.delete(channel),
  },
}));
vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: { isSessionAuthorized: harness.isSessionAuthorized },
}));
vi.mock('@electron/modules/workspace-fs/root-registry', () => ({
  resolveSessionWorkspaceRoot: harness.boundRoot,
}));
vi.mock('@electron/modules/oria-engine/session-cwd-resolver', () => ({
  resolveOriaCoreSessionCwd: harness.sessionCwd,
}));
vi.mock('@electron/services/database', () => ({
  databaseService: {
    createTerminalSession: vi.fn(async () => undefined),
    listTerminalSessions: vi.fn(async () => []),
    deleteTerminalSession: vi.fn(async () => undefined),
  },
}));
vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  const { promisify } = await import('node:util');
  const realExecFile = promisify(actual.execFile);
  const execFile = Object.assign(actual.execFile.bind(null), {
    [promisify.custom]: async (command: string, args: string[], options: object) => {
      if (args[2] === 'commit' || args[2] === 'stash') {
        return { stdout: harness.git(args) ?? '', stderr: '' };
      }
      return realExecFile(command, args, options);
    },
  });
  return { ...actual, execFile };
});

import { registerGitPanelIpc } from '@electron/modules/git-panel/ipc';
import { gitPanelService } from '@electron/modules/git-panel/service';
import { registerTerminalIpc } from '@electron/modules/terminal/ipc';
import { TerminalService, terminalService } from '@electron/modules/terminal/service';
import { registerOriaCoreWorktreeIpc } from '@electron/modules/worktree/oria-core-ipc';
import { createTerminalApi } from '@electron/preload-api/terminal';
import { createGitPanelApi } from '@electron/preload-api/git-panel';
import { createWorktreeApi } from '@electron/preload-api/worktree';

const owner = { id: 41, isDestroyed: () => false, send: vi.fn() };
const request = { sessionId: 'task-1' };

function invoke(channel: string, input: unknown) {
  const handler = harness.handlers.get(channel);
  if (!handler) throw new Error(`Missing handler: ${channel}`);
  return Promise.resolve(handler({ sender: owner }, input));
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  harness.handlers.clear();
  harness.isSessionAuthorized.mockReturnValue(true);
  harness.boundRoot.mockReturnValue(null);
  harness.sessionCwd.mockResolvedValue(null);
  harness.git.mockReset();
});

async function openTerminal(maxEvents = 512) {
  let emit = (_data: string) => {};
  const disposable = { dispose: vi.fn() };
  const service = new TerminalService({
    maxEvents,
    backend: {
      spawn: () => ({
        pid: 1,
        write: vi.fn(),
        resize: vi.fn(),
        kill: vi.fn(),
        onExit: () => disposable,
        onData: (listener) => {
          emit = listener;
          return disposable;
        },
      }),
    },
  });
  const { sessionId } = await service.createSession(
    { taskSessionId: request.sessionId, workspaceRoot: '/workspace', cwd: '/workspace' },
    owner
  );
  return { emit, service, sessionId };
}

describe('Wave R2 terminal', () => {
  it('reads the retained suffix in order and rejects other renderers', async () => {
    const { emit, service, sessionId } = await openTerminal(2);
    emit('discarded');
    emit('recent ');
    emit('output');
    expect(service.readBuffer(sessionId, undefined, owner)).toEqual({
      ok: true,
      output: 'recent output',
    });
    expect(service.readBuffer(sessionId, 8, owner)).toEqual({ ok: true, output: 't output' });
    expect(service.readBuffer(sessionId, 0, owner)).toEqual({ ok: true, output: '' });
    expect(service.readBuffer(sessionId, undefined, { ...owner, id: 99 })).toMatchObject({
      ok: false,
      output: '',
    });
  });

  it('emits unique loopback dev-server URLs to the attached renderer', async () => {
    const { emit, sessionId } = await openTerminal();
    emit('http://localhost:3000 http://127.0.0.1:5173');
    emit('http://localhost:3000 http://[::1]:8080 http://example.test:3000');
    expect(
      owner.send.mock.calls.filter(([channel]) => channel === 'terminal:dev-server-detected')
    ).toEqual(
      ['http://localhost:3000', 'http://127.0.0.1:5173', 'http://[::1]:8080'].map((url) => [
        'terminal:dev-server-detected',
        { sessionId, url },
      ])
    );
  });

  it('uses only authorized runtime cwd fallback for a projectless Oria Core terminal', async () => {
    const create = vi.spyOn(terminalService, 'createSession').mockResolvedValue({
      sessionId: 'pty',
      cwd: '/runtime/cwd',
      shell: 'sh',
      status: 'running',
    });
    registerTerminalIpc({ runtimeAuthority: 'oriaCore' });
    harness.sessionCwd.mockResolvedValue('/runtime/cwd');
    await expect(invoke('terminal:create', request)).resolves.toMatchObject({ sessionId: 'pty' });
    expect(create).toHaveBeenLastCalledWith(
      { taskSessionId: 'task-1', workspaceRoot: '/runtime/cwd', cwd: '/runtime/cwd' },
      owner
    );

    harness.boundRoot.mockReturnValue('/bound');
    await invoke('terminal:create', request);
    expect(create).toHaveBeenLastCalledWith(
      expect.objectContaining({ workspaceRoot: '/bound', cwd: '/bound' }),
      owner
    );
    harness.isSessionAuthorized.mockReturnValue(false);
    await expect(invoke('terminal:create', request)).rejects.toThrow(/authorized/i);
    expect(harness.sessionCwd).toHaveBeenCalledOnce();
  });

  it('forwards buffer requests through preload and removes the event listener', async () => {
    const { emit, service, sessionId } = await openTerminal();
    const read = vi
      .spyOn(terminalService, 'readBuffer')
      .mockImplementation(service.readBuffer.bind(service));
    registerTerminalIpc();
    const on = vi.fn();
    const removeListener = vi.fn();
    const terminal = createTerminalApi({ invoke, on, removeListener } as never);
    emit('terminal output');
    await expect(terminal.readBuffer(sessionId, 6)).resolves.toEqual({
      ok: true,
      output: 'output',
    });
    expect(read).toHaveBeenCalledWith(sessionId, 6, owner);
    await expect(terminal.readBuffer(sessionId, -1)).resolves.toMatchObject({
      ok: false,
      output: '',
    });
    expect(read).toHaveBeenCalledOnce();

    const listener = vi.fn();
    const unsubscribe = terminal.onDevServerDetected(listener);
    const [channel, handler] = on.mock.calls[0];
    expect(channel).toBe('terminal:dev-server-detected');
    handler({}, { sessionId, url: 'http://localhost:3000' });
    expect(listener).toHaveBeenCalledWith({ sessionId, url: 'http://localhost:3000' });
    unsubscribe();
    expect(removeListener).toHaveBeenCalledWith(channel, handler);
  });
});

describe('Wave R2 Git and worktrees', () => {
  it('reverses a single staged hunk in the index, invalidating cached status', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'oria-r2-hunk-'));
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' });
    try {
      git('init', '--quiet');
      const file = path.join(root, 'example.txt');
      await writeFile(file, 'after\n');
      git('add', 'example.txt');
      expect((await gitPanelService.getStatus(root)).stagedFiles).toHaveLength(1);
      const patch = '--- a/example.txt\n+++ b/example.txt\n@@ -1 +1 @@\n-before\n+after\n';
      registerGitPanelIpc();
      harness.boundRoot.mockReturnValue(root);
      const api = createGitPanelApi({ invoke } as never);
      await expect(api.applyHunkPatch({ ...request, patch, action: 'unstage' })).resolves.toEqual({
        ok: true,
      });
      expect(git('show', ':example.txt')).toBe('before\n');
      expect(git('diff')).toContain('+after');
      expect((await gitPanelService.getStatus(root)).changedFiles).toHaveLength(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('passes --amend only when requested', async () => {
    registerGitPanelIpc();
    harness.boundRoot.mockReturnValue('/repo');
    const api = createGitPanelApi({ invoke } as never);
    await expect(
      api.commit({ ...request, message: 'Updated', amend: true })
    ).resolves.toMatchObject({ ok: true });
    await api.commit({ ...request, message: 'Ordinary' });
    expect(harness.git.mock.calls).toEqual([
      [['-C', '/repo', 'commit', '--amend', '-m', 'Updated']],
      [['-C', '/repo', 'commit', '-m', 'Ordinary']],
    ]);
  });

  it('lists stashes and drops only a validated stash ref', async () => {
    registerGitPanelIpc();
    harness.boundRoot.mockReturnValue('/repo');
    harness.git.mockReturnValueOnce('stash@{0}\tOn main: keep\ta tab\nstash@{1}\tWIP on main\n');
    const api = createGitPanelApi({ invoke } as never);
    await expect(api.stashList(request)).resolves.toEqual({
      ok: true,
      entries: [
        { ref: 'stash@{0}', message: 'On main: keep\ta tab', index: 0 },
        { ref: 'stash@{1}', message: 'WIP on main', index: 1 },
      ],
    });
    await expect(api.stashDrop({ ...request, ref: '--all' })).resolves.toMatchObject({ ok: false });
    await expect(api.stashDrop({ ...request, ref: 'stash@{1}' })).resolves.toMatchObject({
      ok: true,
    });
    await expect(api.stashDrop(request)).resolves.toMatchObject({ ok: true });
    expect(harness.git.mock.calls).toEqual([
      [['-C', '/repo', 'stash', 'list', '--format=%gd%x09%gs']],
      [['-C', '/repo', 'stash', 'drop', 'stash@{1}']],
      [['-C', '/repo', 'stash', 'drop']],
    ]);
    harness.isSessionAuthorized.mockReturnValue(false);
    await expect(api.stashList(request)).resolves.toMatchObject({ ok: false, entries: [] });
    expect(harness.git).toHaveBeenCalledTimes(3);
  });

  it('prunes the authorized session repository and counts removed records', async () => {
    const dispose = registerOriaCoreWorktreeIpc({
      createTask: vi.fn(),
      deleteTask: vi.fn(),
      retryCleanup: vi.fn(),
      reconcile: vi.fn(),
    });
    const root = await mkdtemp(path.join(tmpdir(), 'oria-r2-prune-'));
    try {
      execFileSync('git', ['-C', root, 'init', '--quiet']);
      const stale = path.join(root, '.git', 'worktrees', 'stale');
      await mkdir(stale, { recursive: true });
      harness.boundRoot.mockReturnValue(root);
      const api = createWorktreeApi({ invoke } as never).oriaCore;

      await expect(
        invoke('oria-core-worktree:prune', { ...request, repoRoot: '/forged' })
      ).resolves.toMatchObject({ ok: false, pruned: 0 });
      harness.isSessionAuthorized.mockReturnValueOnce(false);
      await expect(api.prune(request)).resolves.toMatchObject({ ok: false, pruned: 0 });
      expect((await stat(stale)).isDirectory()).toBe(true);

      await expect(api.prune(request)).resolves.toEqual({ ok: true, pruned: 1 });
      await expect(stat(stale)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(api.prune(request)).resolves.toEqual({ ok: true, pruned: 0 });
      dispose();
      expect(harness.handlers.has('oria-core-worktree:prune')).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
