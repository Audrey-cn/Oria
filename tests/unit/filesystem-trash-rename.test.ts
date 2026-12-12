/**
 * F12 — filesystem trash/rename bridge (official Hermes Desktop parity).
 *
 * Success paths run against injected fakes: `fs.access` / `fs.rename` are
 * vi.fn ports (stubbed per test) and `shell.trashItem` is a vi.fn, so no
 * real file is ever renamed or moved to the OS trash. Real temp directories
 * are used ONLY to bind the sender's active workspace root — the same
 * posture as filesystem-session-workspace.test.ts.
 */
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  trashItem: vi.fn(async (_target: string) => undefined),
  actualAccess: undefined as undefined | typeof import('node:fs/promises').access,
  actualRename: undefined as undefined | typeof import('node:fs/promises').rename,
}));

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newcc-f12-trash-rename') },
  dialog: {
    showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })),
    showSaveDialog: vi.fn(async () => ({ canceled: true })),
  },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      harness.handlers.set(channel, handler);
    }),
  },
  shell: { trashItem: harness.trashItem },
}));

vi.mock('fs/promises', async () => {
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  harness.actualAccess = actual.access;
  harness.actualRename = actual.rename;
  return {
    ...actual,
    access: vi.fn(actual.access),
    rename: vi.fn(actual.rename),
  };
});

import { access as fsAccess, rename as fsRename } from 'fs/promises';

const tempDirs: string[] = [];

function enoent(): NodeJS.ErrnoException {
  return Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' });
}

function ipcEvent(id = 12) {
  return { sender: { id, isDestroyed: () => false, once: vi.fn() } };
}

async function bindWorkspace(sender: ReturnType<typeof ipcEvent>['sender']): Promise<{
  root: string;
  realRoot: string;
}> {
  const root = await mkdtemp(path.join(tmpdir(), 'newcc-f12-trash-rename-'));
  tempDirs.push(root);
  const { bindActiveWorkspaceRoot } = await import('@electron/modules/workspace-fs/root-registry');
  await bindActiveWorkspaceRoot(sender as never, root);
  return { root, realRoot: await realpath(root) };
}

async function register() {
  const { registerFilesystemIpcHandlers } = await import('@electron/ipc/filesystem.ipc');
  registerFilesystemIpcHandlers();
}

function renameHandler() {
  return harness.handlers.get('filesystem:renamePath');
}

function trashHandler() {
  return harness.handlers.get('filesystem:trashPath');
}

beforeEach(() => {
  harness.handlers.clear();
  harness.trashItem.mockReset();
  harness.trashItem.mockResolvedValue(undefined);
  vi.mocked(fsAccess).mockReset();
  vi.mocked(fsAccess).mockImplementation(harness.actualAccess as never);
  vi.mocked(fsRename).mockReset();
  vi.mocked(fsRename).mockImplementation(harness.actualRename as never);
});

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('isValidRenameTargetName (official rule matrix)', () => {
  it('accepts ordinary names, including dotfiles that are not dot entries', async () => {
    const { isValidRenameTargetName } = await import('@electron/ipc/filesystem.ipc');
    expect(isValidRenameTargetName('report.md')).toBe(true);
    expect(isValidRenameTargetName('name with spaces.txt')).toBe(true);
    expect(isValidRenameTargetName('.hidden')).toBe(true);
    expect(isValidRenameTargetName('..suffix')).toBe(true);
  });

  it('rejects empty names, dot entries, and any path separator', async () => {
    const { isValidRenameTargetName } = await import('@electron/ipc/filesystem.ipc');
    expect(isValidRenameTargetName('')).toBe(false);
    expect(isValidRenameTargetName('.')).toBe(false);
    expect(isValidRenameTargetName('..')).toBe(false);
    expect(isValidRenameTargetName('sub/report.md')).toBe(false);
    expect(isValidRenameTargetName('a\\b.txt')).toBe(false);
    expect(isValidRenameTargetName('../escape')).toBe(false);
  });
});

describe('filesystem:renamePath handler', () => {
  it('rejects the official invalid-input matrix with an error envelope', async () => {
    await register();
    const event = ipcEvent();
    const { root } = await bindWorkspace(event.sender);
    const src = path.join(root, 'a.txt');

    const invalidNames = ['', '   ', '.', '..', 'sub/b.txt', 'a/b', '..\\evil.txt', 'a\\b'];
    for (const newName of invalidNames) {
      await expect(renameHandler()?.(event, src, newName)).resolves.toEqual({
        success: false,
        error: 'Invalid rename',
      });
    }
    for (const emptySrc of ['', '   ']) {
      await expect(renameHandler()?.(event, emptySrc, 'b.txt')).resolves.toEqual({
        success: false,
        error: 'Invalid rename',
      });
    }
    expect(fsRename).not.toHaveBeenCalled();
    expect(fsAccess).not.toHaveBeenCalled();
  });

  it('resolves the destination in the source parent directory only', async () => {
    await register();
    const event = ipcEvent();
    const { root, realRoot } = await bindWorkspace(event.sender);
    const src = path.join(root, 'notes', 'draft.md');
    vi.mocked(fsAccess).mockRejectedValueOnce(enoent());
    vi.mocked(fsRename).mockResolvedValueOnce(undefined);

    await expect(renameHandler()?.(event, src, 'final.md')).resolves.toEqual({
      success: true,
      path: path.join(realRoot, 'notes', 'final.md'),
    });
    expect(fsRename).toHaveBeenCalledWith(
      path.join(realRoot, 'notes', 'draft.md'),
      path.join(realRoot, 'notes', 'final.md')
    );
  });

  it('returns a no-op success when the destination equals the source', async () => {
    await register();
    const event = ipcEvent();
    const { root, realRoot } = await bindWorkspace(event.sender);

    await expect(
      renameHandler()?.(event, path.join(root, 'same.txt'), 'same.txt')
    ).resolves.toEqual({ success: true, path: path.join(realRoot, 'same.txt') });
    expect(fsAccess).not.toHaveBeenCalled();
    expect(fsRename).not.toHaveBeenCalled();
  });

  it('rejects with the official message when the destination already exists', async () => {
    await register();
    const event = ipcEvent();
    const { root } = await bindWorkspace(event.sender);
    vi.mocked(fsAccess).mockResolvedValueOnce(undefined);

    await expect(renameHandler()?.(event, path.join(root, 'a.txt'), 'taken.txt')).resolves.toEqual({
      success: false,
      error: '"taken.txt" already exists',
    });
    expect(fsRename).not.toHaveBeenCalled();
  });

  it('surfaces fs rename failures as an error envelope', async () => {
    await register();
    const event = ipcEvent();
    const { root } = await bindWorkspace(event.sender);
    vi.mocked(fsAccess).mockRejectedValueOnce(enoent());
    vi.mocked(fsRename).mockRejectedValueOnce(new Error('EXDEV: cross-device link not permitted'));

    await expect(renameHandler()?.(event, path.join(root, 'a.txt'), 'b.txt')).resolves.toEqual({
      success: false,
      error: 'EXDEV: cross-device link not permitted',
    });
  });
});

describe('filesystem:trashPath handler', () => {
  it('rejects empty targets with the official Invalid delete message', async () => {
    await register();
    const event = ipcEvent();
    await bindWorkspace(event.sender);

    for (const target of ['', '   ']) {
      await expect(trashHandler()?.(event, target)).resolves.toEqual({
        success: false,
        error: 'Invalid delete',
      });
    }
    expect(harness.trashItem).not.toHaveBeenCalled();
  });

  it('moves an in-workspace path to the OS trash via shell.trashItem', async () => {
    await register();
    const event = ipcEvent();
    const { root, realRoot } = await bindWorkspace(event.sender);

    await expect(trashHandler()?.(event, path.join(root, 'obsolete.txt'))).resolves.toEqual({
      success: true,
    });
    expect(harness.trashItem).toHaveBeenCalledWith(path.join(realRoot, 'obsolete.txt'));
  });

  it('surfaces shell failures as an error envelope', async () => {
    await register();
    const event = ipcEvent();
    const { root } = await bindWorkspace(event.sender);
    harness.trashItem.mockRejectedValueOnce(new Error('Trash unavailable'));

    await expect(trashHandler()?.(event, path.join(root, 'obsolete.txt'))).resolves.toEqual({
      success: false,
      error: 'Trash unavailable',
    });
  });
});

describe('workspace scoping (same posture as filesystem:deleteFile)', () => {
  it('rejects rename and trash paths outside the active workspace', async () => {
    await register();
    const event = ipcEvent();
    await bindWorkspace(event.sender);
    const outside = path.join(tmpdir(), 'elsewhere', 'target.txt');

    await expect(renameHandler()?.(event, outside, 'b.txt')).resolves.toEqual({
      success: false,
      error: 'File path is outside the workspace.',
    });
    await expect(trashHandler()?.(event, outside)).resolves.toEqual({
      success: false,
      error: 'File path is outside the workspace.',
    });
    expect(fsRename).not.toHaveBeenCalled();
    expect(harness.trashItem).not.toHaveBeenCalled();
  });

  it('rejects when the sender has no bound workspace at all', async () => {
    await register();
    const event = ipcEvent(99);

    await expect(renameHandler()?.(event, '/tmp/whatever/a.txt', 'b.txt')).resolves.toEqual({
      success: false,
      error: 'File path is outside the workspace.',
    });
    await expect(trashHandler()?.(event, '/tmp/whatever/a.txt')).resolves.toEqual({
      success: false,
      error: 'File path is outside the workspace.',
    });
  });
});

describe('filesystem trash/rename preload surface', () => {
  it('exposes renamePath/trashPath with exact channels, args, and return passthrough', async () => {
    const { createFilesystemApi } = await import('@electron/preload-api/filesystem');
    const renameEnvelope = { success: true, path: '/ws/renamed.txt' };
    const invoke = vi
      .fn()
      .mockResolvedValueOnce(renameEnvelope)
      .mockResolvedValueOnce({ success: true });
    const api = createFilesystemApi({ invoke } as never);

    await expect(api.renamePath('/ws/a.txt', 'renamed.txt')).resolves.toEqual(renameEnvelope);
    await expect(api.trashPath('/ws/a.txt')).resolves.toEqual({ success: true });
    expect(invoke.mock.calls).toEqual([
      ['filesystem:renamePath', '/ws/a.txt', 'renamed.txt'],
      ['filesystem:trashPath', '/ws/a.txt'],
    ]);
  });

  it('registers both channels with the official preload parameter counts', async () => {
    const { INVOKE_CHANNELS } = await import('@electron/shared/ipc-channels');
    expect(INVOKE_CHANNELS['filesystem:renamePath']).toEqual({
      type: 'invoke',
      preloadParamCount: 2,
    });
    expect(INVOKE_CHANNELS['filesystem:trashPath']).toEqual({
      type: 'invoke',
      preloadParamCount: 1,
    });
  });
});
