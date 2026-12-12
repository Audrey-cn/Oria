/**
 * F23 — filesystem gitRoot bridge (official Hermes Desktop parity).
 *
 * Port of `git-root.ts` (`oria-core:fs:gitRoot`): walk up from the requested
 * path to the nearest ancestor containing a `.git` entry. All fs interaction
 * runs against fakes — `findGitRoot` takes an injected seam (the official
 * `fsImpl` parameter) and the handler tests mock `fs/promises.stat` and
 * `fs.existsSync`, so no real git repo is ever created. Real temp
 * directories are used ONLY to bind the sender's active workspace root —
 * the same posture as filesystem-trash-rename.test.ts.
 */
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  actualStat: undefined as undefined | typeof import('node:fs/promises').stat,
  actualExistsSync: undefined as undefined | typeof import('node:fs').existsSync,
}));

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newcc-f23-git-root') },
  dialog: {
    showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })),
    showSaveDialog: vi.fn(async () => ({ canceled: true })),
  },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      harness.handlers.set(channel, handler);
    }),
  },
  shell: { trashItem: vi.fn(async () => undefined) },
}));

vi.mock('fs/promises', async () => {
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  harness.actualStat = actual.stat;
  const patched = { ...actual, stat: vi.fn(actual.stat) };
  return { ...patched, default: patched };
});

vi.mock('fs', async () => {
  const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
  harness.actualExistsSync = actual.existsSync;
  const patched = { ...actual, existsSync: vi.fn(actual.existsSync) };
  return { ...patched, default: patched };
});

import { existsSync } from 'fs';
import { stat as fsStat } from 'fs/promises';

const tempDirs: string[] = [];

function ipcEvent(id = 12) {
  return { sender: { id, isDestroyed: () => false, once: vi.fn() } };
}

async function bindWorkspace(sender: ReturnType<typeof ipcEvent>['sender']): Promise<{
  root: string;
  realRoot: string;
}> {
  const root = await mkdtemp(path.join(tmpdir(), 'newcc-f23-git-root-'));
  tempDirs.push(root);
  const { bindActiveWorkspaceRoot } = await import('@electron/modules/workspace-fs/root-registry');
  await bindActiveWorkspaceRoot(sender as never, root);
  // Binding itself stats the root through the mocked fs/promises — keep
  // later assertions focused on the handler's own calls.
  vi.mocked(fsStat).mockClear();
  return { root, realRoot: await realpath(root) };
}

async function register() {
  const { registerFilesystemIpcHandlers } = await import('@electron/ipc/filesystem.ipc');
  registerFilesystemIpcHandlers();
}

function gitRootHandler() {
  return harness.handlers.get('filesystem:gitRoot');
}

/** Make exactly these directories appear to contain a `.git` entry. */
function setGitDirs(...dirs: string[]) {
  const gitPaths = new Set(dirs.map((dir) => path.join(dir, '.git')));
  vi.mocked(existsSync).mockImplementation((target) => gitPaths.has(String(target)));
}

function asDirectory(): never {
  return { isDirectory: () => true } as never;
}

function asFile(): never {
  return { isDirectory: () => false } as never;
}

beforeEach(() => {
  harness.handlers.clear();
  vi.mocked(fsStat).mockReset();
  vi.mocked(fsStat).mockImplementation(harness.actualStat as never);
  vi.mocked(existsSync).mockReset();
  vi.mocked(existsSync).mockImplementation(harness.actualExistsSync as never);
});

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('findGitRoot (official walk semantics, injected seam)', () => {
  it('finds the nearest ancestor containing .git', async () => {
    const { findGitRoot } = await import('@electron/ipc/filesystem.ipc');
    const seen: string[] = [];
    const seam = {
      existsSync: vi.fn((target: string) => {
        seen.push(target);
        return target === path.join('/repo', '.git');
      }),
    };

    expect(findGitRoot(path.join('/repo', 'packages', 'app', 'src'), seam)).toBe('/repo');
    expect(seen[0]).toBe(path.join('/repo', 'packages', 'app', 'src', '.git'));
    expect(seam.existsSync).toHaveBeenCalledTimes(4);
  });

  it('returns the start directory itself when it contains .git', async () => {
    const { findGitRoot } = await import('@electron/ipc/filesystem.ipc');
    const seam = { existsSync: vi.fn((target: string) => target === path.join('/repo', '.git')) };

    expect(findGitRoot('/repo', seam)).toBe('/repo');
    expect(seam.existsSync).toHaveBeenCalledTimes(1);
  });

  it('prefers the deepest .git when several ancestors are repos', async () => {
    const { findGitRoot } = await import('@electron/ipc/filesystem.ipc');
    const gitDirs = new Set([path.join('/repo', '.git'), path.join('/repo', 'packages', '.git')]);
    const seam = { existsSync: vi.fn((target: string) => gitDirs.has(target)) };

    expect(findGitRoot(path.join('/repo', 'packages', 'app'), seam)).toBe(
      path.join('/repo', 'packages')
    );
  });

  it('returns null when no .git appears within the official 50-hop cap', async () => {
    const { findGitRoot } = await import('@electron/ipc/filesystem.ipc');
    const seam = { existsSync: vi.fn(() => false) };
    const deep = `/${Array.from({ length: 60 }, (_unused, index) => `d${index}`).join('/')}`;

    expect(findGitRoot(deep, seam)).toBeNull();
    expect(seam.existsSync).toHaveBeenCalledTimes(50);
  });

  it('returns null when the filesystem root is reached first', async () => {
    const { findGitRoot } = await import('@electron/ipc/filesystem.ipc');
    const seam = { existsSync: vi.fn(() => false) };

    expect(findGitRoot('/alpha/beta', seam)).toBeNull();
    expect(seam.existsSync.mock.calls.map((call) => call[0])).toEqual([
      path.join('/alpha/beta', '.git'),
      path.join('/alpha', '.git'),
      path.join('/', '.git'),
    ]);
  });

  it('returns null when existsSync throws (official catch → null)', async () => {
    const { findGitRoot } = await import('@electron/ipc/filesystem.ipc');
    const seam = {
      existsSync: vi.fn(() => {
        throw new Error('EPERM: operation not permitted');
      }),
    };

    expect(findGitRoot('/repo/src', seam)).toBeNull();
    expect(seam.existsSync).toHaveBeenCalledTimes(1);
  });
});

describe('filesystem:gitRoot handler', () => {
  it('walks from the path itself for directory input', async () => {
    await register();
    const event = ipcEvent();
    const { root, realRoot } = await bindWorkspace(event.sender);
    vi.mocked(fsStat).mockResolvedValueOnce(asDirectory());
    setGitDirs(realRoot);

    await expect(gitRootHandler()?.(event, path.join(root, 'packages', 'app'))).resolves.toBe(
      path.join(realRoot)
    );
    expect(fsStat).toHaveBeenCalledWith(path.join(realRoot, 'packages', 'app'));
  });

  it('walks from the dirname for file input', async () => {
    await register();
    const event = ipcEvent();
    const { root, realRoot } = await bindWorkspace(event.sender);
    vi.mocked(fsStat).mockResolvedValueOnce(asFile());
    setGitDirs(realRoot);

    await expect(gitRootHandler()?.(event, path.join(root, 'src', 'ui', 'app.ts'))).resolves.toBe(
      realRoot
    );
    expect(fsStat).toHaveBeenCalledWith(path.join(realRoot, 'src', 'ui', 'app.ts'));
  });

  it('walks from the resolved path itself when stat fails (official fallback)', async () => {
    await register();
    const event = ipcEvent();
    const { root, realRoot } = await bindWorkspace(event.sender);
    vi.mocked(fsStat).mockRejectedValueOnce(
      Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' })
    );
    // Only the resolved path itself is a repo — walking from its dirname
    // instead would miss it and return null.
    setGitDirs(path.join(realRoot, 'ghost'));

    await expect(gitRootHandler()?.(event, path.join(root, 'ghost'))).resolves.toBe(
      path.join(realRoot, 'ghost')
    );
  });

  it('resolves null for empty or whitespace input without touching fs', async () => {
    await register();
    const event = ipcEvent();
    await bindWorkspace(event.sender);

    for (const input of ['', '   ', '\t']) {
      await expect(gitRootHandler()?.(event, input)).resolves.toBeNull();
    }
    expect(fsStat).not.toHaveBeenCalled();
    expect(existsSync).not.toHaveBeenCalled();
  });

  it('resolves null for non-string input (fail-closed, official catch shape)', async () => {
    await register();
    const event = ipcEvent();
    await bindWorkspace(event.sender);

    for (const input of [42, null, undefined, { path: '/repo' }]) {
      await expect(gitRootHandler()?.(event, input)).resolves.toBeNull();
    }
    expect(fsStat).not.toHaveBeenCalled();
  });

  it('resolves null for paths outside the active workspace', async () => {
    await register();
    const event = ipcEvent();
    await bindWorkspace(event.sender);
    const outside = path.join(tmpdir(), 'elsewhere-f23', 'repo');

    await expect(gitRootHandler()?.(event, outside)).resolves.toBeNull();
    expect(fsStat).not.toHaveBeenCalled();
    expect(existsSync).not.toHaveBeenCalled();
  });

  it('resolves null when the sender has no bound workspace at all', async () => {
    await register();
    const event = ipcEvent(99);

    await expect(gitRootHandler()?.(event, '/tmp/whatever/repo')).resolves.toBeNull();
    expect(fsStat).not.toHaveBeenCalled();
  });
});

describe('filesystem:gitRoot preload surface', () => {
  it('exposes gitRoot with the exact channel, args, and raw string | null passthrough', async () => {
    const { createFilesystemApi } = await import('@electron/preload-api/filesystem');
    const invoke = vi.fn().mockResolvedValueOnce('/ws/repo').mockResolvedValueOnce(null);
    const api = createFilesystemApi({ invoke } as never);

    await expect(api.gitRoot('/ws/repo/src')).resolves.toBe('/ws/repo');
    await expect(api.gitRoot('/nowhere')).resolves.toBeNull();
    expect(invoke.mock.calls).toEqual([
      ['filesystem:gitRoot', '/ws/repo/src'],
      ['filesystem:gitRoot', '/nowhere'],
    ]);
  });

  it('registers the channel with the official preload parameter count', async () => {
    const { INVOKE_CHANNELS } = await import('@electron/shared/ipc-channels');
    expect(INVOKE_CHANNELS['filesystem:gitRoot']).toEqual({
      type: 'invoke',
      preloadParamCount: 1,
    });
  });
});
