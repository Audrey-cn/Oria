import { lstat, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  isSessionAuthorized: vi.fn(() => true),
}));

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => null },
  app: { getPath: vi.fn(() => '/tmp/newcc-filesystem-session-test') },
  dialog: {
    showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] })),
    showSaveDialog: vi.fn(async () => ({ canceled: true })),
  },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      harness.handlers.set(channel, handler);
    }),
  },
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: { isSessionAuthorized: harness.isSessionAuthorized },
}));

const tempDirs: string[] = [];

function event(id = 41) {
  return { sender: { id, isDestroyed: () => false, once: vi.fn() } };
}

beforeEach(() => {
  harness.handlers.clear();
  harness.isSessionAuthorized.mockReset();
  harness.isSessionAuthorized.mockReturnValue(true);
});

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('filesystem session workspace activation', () => {
  it('removes the canonical public root when deletion arrives through a stored alias', async () => {
    const workspaceRoot = await mkdtemp(path.join(tmpdir(), 'newcc-filesystem-alias-root-'));
    tempDirs.push(workspaceRoot);
    const sender = event(43);
    const runtimeService = {
      getOwnedProjectSessionCwd: vi.fn(() => workspaceRoot),
      deleteSession: vi.fn(async () => 'public-live'),
      releaseOwner: vi.fn(),
      subscribeIpcEvents: vi.fn(() => ({ flush: vi.fn(), dispose: vi.fn() })),
      onStatus: vi.fn(() => () => undefined),
      onProfilesChanged: vi.fn(() => () => undefined),
    };
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    const { resolveSessionWorkspaceRoot } =
      await import('@electron/modules/workspace-fs/root-registry');
    registerOriaCoreRuntimeIpc(runtimeService as never);

    await harness.handlers.get('oria-engine:activate-workspace')?.(sender, 'public-live');
    expect(resolveSessionWorkspaceRoot(sender.sender as never, 'public-live')).not.toBeNull();

    await harness.handlers.get('oria-engine:delete-session')?.(sender, 'stored-durable');
    expect(resolveSessionWorkspaceRoot(sender.sender as never, 'public-live')).toBeNull();
  });

  it('returns the canonical target after validating a symlinked in-workspace path', async () => {
    const workspaceRoot = await mkdtemp(path.join(tmpdir(), 'newcc-filesystem-canonical-root-'));
    tempDirs.push(workspaceRoot);
    const canonicalFile = path.join(workspaceRoot, 'canonical.txt');
    const aliasFile = path.join(workspaceRoot, 'alias.txt');
    await writeFile(canonicalFile, 'canonical');
    await symlink(canonicalFile, aliasFile);
    const { bindActiveWorkspaceRoot, validateActiveWorkspacePath } =
      await import('@electron/modules/workspace-fs/root-registry');
    const sender = event(44).sender;

    await bindActiveWorkspaceRoot(sender as never, workspaceRoot);

    expect(validateActiveWorkspacePath(sender as never, aliasFile)).toBe(
      await realpath(canonicalFile)
    );
  });

  it('session-scoped validation rejects external leaf and parent symlinks but preserves missing paths', async () => {
    const workspaceRoot = await mkdtemp(path.join(tmpdir(), 'newcc-session-root-'));
    const outsideRoot = await mkdtemp(path.join(tmpdir(), 'newcc-session-outside-'));
    tempDirs.push(workspaceRoot, outsideRoot);
    const outsideFile = path.join(outsideRoot, 'outside.txt');
    await writeFile(outsideFile, 'outside');
    await symlink(outsideFile, path.join(workspaceRoot, 'leaf-link'));
    await symlink(outsideRoot, path.join(workspaceRoot, 'parent-link'));
    await writeFile(path.join(workspaceRoot, 'ordinary.txt'), 'ordinary');
    const { bindSessionWorkspaceRoot, validateSessionWorkspacePath } =
      await import('@electron/modules/workspace-fs/root-registry');
    const owner = event(481).sender;
    await bindSessionWorkspaceRoot(owner as never, 'session-safe', workspaceRoot);

    expect(
      await validateSessionWorkspacePath(owner as never, 'session-safe', 'leaf-link')
    ).toBeNull();
    expect(
      await validateSessionWorkspacePath(owner as never, 'session-safe', 'parent-link/outside.txt')
    ).toBeNull();
    expect(await validateSessionWorkspacePath(owner as never, 'session-safe', 'ordinary.txt')).toBe(
      await realpath(path.join(workspaceRoot, 'ordinary.txt'))
    );
    expect(await validateSessionWorkspacePath(owner as never, 'session-safe', 'deleted.txt')).toBe(
      path.join(await realpath(workspaceRoot), 'deleted.txt')
    );
  });

  it('deletes an in-workspace symlink leaf without deleting its target', async () => {
    const workspaceRoot = await mkdtemp(path.join(tmpdir(), 'newcc-filesystem-delete-alias-'));
    tempDirs.push(workspaceRoot);
    const targetFile = path.join(workspaceRoot, 'target.txt');
    const aliasFile = path.join(workspaceRoot, 'alias.txt');
    await writeFile(targetFile, 'keep-target');
    await symlink(targetFile, aliasFile);
    const { registerFilesystemIpcHandlers } = await import('@electron/ipc/filesystem.ipc');
    const { bindActiveWorkspaceRoot } =
      await import('@electron/modules/workspace-fs/root-registry');
    registerFilesystemIpcHandlers();
    const sender = event(45);
    await bindActiveWorkspaceRoot(sender.sender as never, workspaceRoot);

    await expect(
      harness.handlers.get('filesystem:deleteFile')?.(sender, aliasFile)
    ).resolves.toEqual({ success: true });
    await expect(lstat(aliasFile)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(targetFile, 'utf8')).resolves.toBe('keep-target');
  });

  it('rejects deleting a symlink leaf whose target is outside the workspace', async () => {
    const workspaceRoot = await mkdtemp(path.join(tmpdir(), 'newcc-filesystem-delete-root-'));
    const outsideRoot = await mkdtemp(path.join(tmpdir(), 'newcc-filesystem-delete-outside-'));
    tempDirs.push(workspaceRoot, outsideRoot);
    const outsideFile = path.join(outsideRoot, 'outside.txt');
    const aliasFile = path.join(workspaceRoot, 'outside-alias.txt');
    await writeFile(outsideFile, 'outside');
    await symlink(outsideFile, aliasFile);
    const { registerFilesystemIpcHandlers } = await import('@electron/ipc/filesystem.ipc');
    const { bindActiveWorkspaceRoot } =
      await import('@electron/modules/workspace-fs/root-registry');
    registerFilesystemIpcHandlers();
    const sender = event(46);
    await bindActiveWorkspaceRoot(sender.sender as never, workspaceRoot);

    await expect(
      harness.handlers.get('filesystem:deleteFile')?.(sender, aliasFile)
    ).resolves.toEqual({ success: false, error: 'File path is outside the workspace.' });
    await expect(readFile(outsideFile, 'utf8')).resolves.toBe('outside');
    await expect(lstat(aliasFile)).resolves.toMatchObject({});
  });

  it('rejects deleting through a parent-directory symlink outside the workspace', async () => {
    const workspaceRoot = await mkdtemp(path.join(tmpdir(), 'newcc-filesystem-delete-parent-'));
    const outsideRoot = await mkdtemp(
      path.join(tmpdir(), 'newcc-filesystem-delete-parent-outside-')
    );
    tempDirs.push(workspaceRoot, outsideRoot);
    const outsideFile = path.join(outsideRoot, 'outside.txt');
    const escapeDirectory = path.join(workspaceRoot, 'escape');
    await writeFile(outsideFile, 'outside');
    await symlink(outsideRoot, escapeDirectory);
    const { registerFilesystemIpcHandlers } = await import('@electron/ipc/filesystem.ipc');
    const { bindActiveWorkspaceRoot } =
      await import('@electron/modules/workspace-fs/root-registry');
    registerFilesystemIpcHandlers();
    const sender = event(48);
    await bindActiveWorkspaceRoot(sender.sender as never, workspaceRoot);

    await expect(
      harness.handlers.get('filesystem:deleteFile')?.(
        sender,
        path.join(escapeDirectory, 'outside.txt')
      )
    ).resolves.toEqual({ success: false, error: 'File path is outside the workspace.' });
    await expect(readFile(outsideFile, 'utf8')).resolves.toBe('outside');
    await expect(lstat(escapeDirectory)).resolves.toMatchObject({});
  });

  it('deletes an ordinary file inside the workspace', async () => {
    const workspaceRoot = await mkdtemp(path.join(tmpdir(), 'newcc-filesystem-delete-file-'));
    tempDirs.push(workspaceRoot);
    const filePath = path.join(workspaceRoot, 'ordinary.txt');
    await writeFile(filePath, 'delete-me');
    const { registerFilesystemIpcHandlers } = await import('@electron/ipc/filesystem.ipc');
    const { bindActiveWorkspaceRoot } =
      await import('@electron/modules/workspace-fs/root-registry');
    registerFilesystemIpcHandlers();
    const sender = event(47);
    await bindActiveWorkspaceRoot(sender.sender as never, workspaceRoot);

    await expect(
      harness.handlers.get('filesystem:deleteFile')?.(sender, filePath)
    ).resolves.toEqual({ success: true });
    await expect(lstat(filePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('uses a Hermes-owned cwd binding for unchanged path-only reads without legacy authority', async () => {
    const workspaceRoot = await mkdtemp(path.join(tmpdir(), 'newcc-filesystem-oria-core-root-'));
    tempDirs.push(workspaceRoot);
    const filePath = path.join(workspaceRoot, 'owned.txt');
    await writeFile(filePath, 'hermes-owned');
    const workspaceAuthority = { resolve: vi.fn() };
    const runtimeService = {
      getOwnedProjectSessionCwd: vi.fn(() => workspaceRoot),
      releaseOwner: vi.fn(),
      subscribeIpcEvents: vi.fn(() => ({ flush: vi.fn(), dispose: vi.fn() })),
      onStatus: vi.fn(() => () => undefined),
      onProfilesChanged: vi.fn(() => () => undefined),
    };
    const { registerFilesystemIpcHandlers } = await import('@electron/ipc/filesystem.ipc');
    const { registerOriaCoreRuntimeIpc } = await import('@electron/modules/oria-engine/ipc');
    registerFilesystemIpcHandlers({ workspaceAuthority });
    registerOriaCoreRuntimeIpc(runtimeService as never);
    const sender = event();

    await expect(
      harness.handlers.get('oria-engine:activate-workspace')?.(sender, 'session-1')
    ).resolves.toEqual({ ok: true, cwd: workspaceRoot });
    await expect(harness.handlers.get('filesystem:readFile')?.(sender, filePath)).resolves.toEqual({
      success: true,
      content: 'hermes-owned',
    });
    await expect(
      harness.handlers.get('filesystem:readDirectory')?.(sender, workspaceRoot)
    ).resolves.toEqual([{ name: 'owned.txt', path: await realpath(filePath), isDirectory: false }]);
    await expect(
      harness.handlers.get('filesystem:readFile')?.(sender, path.join(workspaceRoot, '..', 'x'))
    ).resolves.toEqual({ success: false, error: 'File path is outside the workspace.' });
    expect(workspaceAuthority.resolve).not.toHaveBeenCalled();
  });

  it('accepts only a session id, resolves the root in main, and binds reads to that root', async () => {
    const workspaceRoot = await mkdtemp(path.join(tmpdir(), 'newcc-filesystem-authority-'));
    tempDirs.push(workspaceRoot);
    const filePath = path.join(workspaceRoot, 'owned.txt');
    await writeFile(filePath, 'owned');
    const workspaceAuthority = {
      resolve: vi.fn(async () => ({
        sessionId: 'session-1',
        projectId: 'project-1',
        workspaceKind: 'project' as const,
        workspaceRoot,
      })),
    };
    const { registerFilesystemIpcHandlers } = await import('@electron/ipc/filesystem.ipc');
    registerFilesystemIpcHandlers({ workspaceAuthority });
    const sender = event();

    await expect(
      harness.handlers.get('filesystem:activate-session-workspace')?.(sender, 'session-1')
    ).resolves.toEqual({ ok: true, workspaceKind: 'project' });
    expect(workspaceAuthority.resolve).toHaveBeenCalledWith('session-1');
    await expect(harness.handlers.get('filesystem:readFile')?.(sender, filePath)).resolves.toEqual({
      success: true,
      content: 'owned',
    });
  });

  it('clears a previous root before a failed switch and rejects cross-window activation', async () => {
    const workspaceRoot = await mkdtemp(path.join(tmpdir(), 'newcc-filesystem-old-root-'));
    tempDirs.push(workspaceRoot);
    const filePath = path.join(workspaceRoot, 'old.txt');
    await writeFile(filePath, 'old');
    const workspaceAuthority = {
      resolve: vi
        .fn()
        .mockResolvedValueOnce({
          sessionId: 'session-1',
          workspaceKind: 'project' as const,
          workspaceRoot,
        })
        .mockRejectedValueOnce(new Error('Managed worktree is missing.')),
    };
    const { registerFilesystemIpcHandlers } = await import('@electron/ipc/filesystem.ipc');
    registerFilesystemIpcHandlers({ workspaceAuthority });
    const sender = event();

    await harness.handlers.get('filesystem:activate-session-workspace')?.(sender, 'session-1');
    await expect(
      harness.handlers.get('filesystem:activate-session-workspace')?.(sender, 'session-2')
    ).resolves.toEqual({ ok: false, error: 'Managed worktree is missing.' });
    await expect(harness.handlers.get('filesystem:readFile')?.(sender, filePath)).resolves.toEqual({
      success: false,
      error: 'File path is outside the workspace.',
    });

    harness.isSessionAuthorized.mockReturnValue(false);
    await expect(
      harness.handlers.get('filesystem:activate-session-workspace')?.(event(99), 'session-1')
    ).resolves.toEqual({ ok: false, error: 'Unauthorized session access.' });
  });

  it('clears the renderer capability for a projectless session', async () => {
    const workspaceAuthority = {
      resolve: vi.fn(async () => ({
        sessionId: 'session-1',
        workspaceKind: 'projectless' as const,
      })),
    };
    const { registerFilesystemIpcHandlers } = await import('@electron/ipc/filesystem.ipc');
    registerFilesystemIpcHandlers({ workspaceAuthority });

    await expect(
      harness.handlers.get('filesystem:activate-session-workspace')?.(event(), 'session-1')
    ).resolves.toEqual({ ok: true, workspaceKind: 'projectless' });
  });
});

describe('filesystem explicit session operations', () => {
  it('keeps reads and saves scoped to the requested project after the active workspace changes', async () => {
    const rootA = await mkdtemp(path.join(tmpdir(), 'newcc-edit-a-'));
    const rootB = await mkdtemp(path.join(tmpdir(), 'newcc-edit-b-'));
    tempDirs.push(rootA, rootB);
    await writeFile(path.join(rootA, 'owned.txt'), 'A');
    await writeFile(path.join(rootB, 'owned.txt'), 'B');
    const { registerFilesystemIpcHandlers } = await import('@electron/ipc/filesystem.ipc');
    const { bindSessionWorkspaceRoot } =
      await import('@electron/modules/workspace-fs/root-registry');
    registerFilesystemIpcHandlers();
    const sender = event(482);
    await bindSessionWorkspaceRoot(sender.sender as never, 'a', rootA);
    await bindSessionWorkspaceRoot(sender.sender as never, 'b', rootB);
    await expect(
      harness.handlers.get('filesystem:writeFile')?.(
        sender,
        path.join(rootA, 'owned.txt'),
        'edited A',
        'a'
      )
    ).resolves.toEqual({ success: true });
    expect(await readFile(path.join(rootA, 'owned.txt'), 'utf8')).toBe('edited A');
    expect(await readFile(path.join(rootB, 'owned.txt'), 'utf8')).toBe('B');
    await expect(
      harness.handlers.get('filesystem:readDirectory')?.(sender, rootA, 'a')
    ).resolves.toEqual([
      {
        name: 'owned.txt',
        path: path.join(await realpath(rootA), 'owned.txt'),
        isDirectory: false,
      },
    ]);
    await expect(
      harness.handlers.get('filesystem:writeFile')?.(
        sender,
        path.join(rootB, 'owned.txt'),
        'wrong',
        'a'
      )
    ).resolves.toMatchObject({ success: false });
    await expect(
      harness.handlers.get('filesystem:readDirectory')?.(sender, rootB, 'a')
    ).rejects.toThrow('outside the workspace');
    harness.isSessionAuthorized.mockReturnValue(false);
    await expect(
      harness.handlers.get('filesystem:writeFile')?.(
        sender,
        path.join(rootA, 'owned.txt'),
        'wrong',
        'a'
      )
    ).resolves.toMatchObject({ success: false });
    await expect(
      harness.handlers.get('filesystem:readDirectory')?.(sender, rootA, 'a')
    ).rejects.toThrow('outside the workspace');
  });

  it('creates session-scoped files exclusively and preserves a file that appeared before the IPC write', async () => {
    const rootA = await mkdtemp(path.join(tmpdir(), 'newcc-create-a-'));
    const rootB = await mkdtemp(path.join(tmpdir(), 'newcc-create-b-'));
    tempDirs.push(rootA, rootB);
    const { registerFilesystemIpcHandlers } = await import('@electron/ipc/filesystem.ipc');
    const { bindSessionWorkspaceRoot } =
      await import('@electron/modules/workspace-fs/root-registry');
    registerFilesystemIpcHandlers();
    const sender = event(488);
    await bindSessionWorkspaceRoot(sender.sender as never, 'a', rootA);
    await bindSessionWorkspaceRoot(sender.sender as never, 'b', rootB);
    const created = path.join(rootA, 'created.ts');
    await expect(
      harness.handlers.get('filesystem:writeFile')?.(sender, created, 'new text', 'a', {
        createOnly: true,
      })
    ).resolves.toEqual({ success: true });
    expect(await readFile(created, 'utf8')).toBe('new text');
    // Simulate an external writer winning after the tree's latest sibling read.
    const raced = path.join(rootA, 'raced.ts');
    await writeFile(raced, 'external content');
    await expect(
      harness.handlers.get('filesystem:writeFile')?.(sender, raced, '', 'a', { createOnly: true })
    ).resolves.toMatchObject({ success: false });
    expect(await readFile(raced, 'utf8')).toBe('external content');
    await expect(lstat(path.join(rootB, 'created.ts'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('keeps exclusive creation inside the authorized session root and rejects invalid options', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'newcc-create-root-'));
    const outside = await mkdtemp(path.join(tmpdir(), 'newcc-create-outside-'));
    tempDirs.push(root, outside);
    const { registerFilesystemIpcHandlers } = await import('@electron/ipc/filesystem.ipc');
    const { bindSessionWorkspaceRoot } =
      await import('@electron/modules/workspace-fs/root-registry');
    registerFilesystemIpcHandlers();
    const sender = event(489);
    await bindSessionWorkspaceRoot(sender.sender as never, 'project', root);
    await symlink(outside, path.join(root, 'escape'));
    for (const target of [path.join(outside, 'new.txt'), path.join(root, 'escape', 'new.txt')]) {
      await expect(
        harness.handlers.get('filesystem:writeFile')?.(sender, target, '', 'project', {
          createOnly: true,
        })
      ).resolves.toMatchObject({ success: false });
    }
    const target = path.join(root, 'new.txt');
    await expect(
      harness.handlers.get('filesystem:writeFile')?.(sender, target, '', 'project', {
        createOnly: 'true',
      })
    ).resolves.toMatchObject({ ok: false });
    harness.isSessionAuthorized.mockReturnValue(false);
    await expect(
      harness.handlers.get('filesystem:writeFile')?.(sender, target, '', 'project', {
        createOnly: true,
      })
    ).resolves.toMatchObject({ success: false });
    await expect(lstat(target)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(lstat(path.join(outside, 'new.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('includes project dotfiles and distinguishes empty directories from denied or unreadable ones', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'newcc-tree-hidden-'));
    tempDirs.push(root);
    await writeFile(path.join(root, '.env'), 'secret');
    await writeFile(path.join(root, '.gitignore'), 'build');
    const { registerFilesystemIpcHandlers } = await import('@electron/ipc/filesystem.ipc');
    const { bindSessionWorkspaceRoot } =
      await import('@electron/modules/workspace-fs/root-registry');
    registerFilesystemIpcHandlers();
    const sender = event(485);
    await bindSessionWorkspaceRoot(sender.sender as never, 'project', root);
    const nodes = (await harness.handlers.get('filesystem:readDirectory')?.(
      sender,
      root,
      'project'
    )) as Array<{ name: string }>;
    expect(nodes.map((node) => node.name)).toEqual(['.env', '.gitignore']);
    await expect(
      harness.handlers.get('filesystem:readDirectory')?.(
        sender,
        path.join(root, 'missing'),
        'project'
      )
    ).rejects.toThrow();
    await expect(
      harness.handlers.get('filesystem:readDirectory')?.(sender, root, 'unbound')
    ).rejects.toThrow('outside the workspace');
    await expect(harness.handlers.get('filesystem:readDirectory')?.(sender, root)).resolves.toEqual(
      []
    );
  });

  it('refuses lossy or binary replacement after a stale text preview but permits valid UTF-8 U+FFFD', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'newcc-editor-encoding-'));
    tempDirs.push(root);
    const legacy = path.join(root, 'legacy.txt');
    const binary = path.join(root, 'binary.txt');
    const valid = path.join(root, 'valid.txt');
    await writeFile(legacy, Buffer.from([0x63, 0x61, 0x66, 0xe9]));
    await writeFile(binary, Buffer.from([0x61, 0x00, 0x62]));
    await writeFile(valid, 'caf\uFFFD');
    const { registerFilesystemIpcHandlers } = await import('@electron/ipc/filesystem.ipc');
    const { bindSessionWorkspaceRoot } =
      await import('@electron/modules/workspace-fs/root-registry');
    registerFilesystemIpcHandlers();
    const sender = event(486);
    await bindSessionWorkspaceRoot(sender.sender as never, 'project', root);
    await expect(
      harness.handlers.get('filesystem:writeFile')?.(sender, legacy, 'caf\uFFFD!', 'project')
    ).resolves.toMatchObject({ success: false });
    await expect(
      harness.handlers.get('filesystem:writeFile')?.(sender, binary, 'ab!', 'project')
    ).resolves.toMatchObject({ success: false });
    expect(await readFile(legacy)).toEqual(Buffer.from([0x63, 0x61, 0x66, 0xe9]));
    expect(await readFile(binary)).toEqual(Buffer.from([0x61, 0x00, 0x62]));
    await expect(
      harness.handlers.get('filesystem:writeFile')?.(sender, valid, 'caf\uFFFD!', 'project')
    ).resolves.toEqual({ success: true });
    expect(await readFile(valid, 'utf8')).toBe('caf\uFFFD!');
  });

  it('refuses a file that grew beyond the complete-preview budget before saving', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'newcc-editor-stale-large-'));
    tempDirs.push(root);
    const filePath = path.join(root, 'grew.txt');
    await writeFile(filePath, Buffer.alloc(1_048_577, 97));
    const { registerFilesystemIpcHandlers } = await import('@electron/ipc/filesystem.ipc');
    const { bindSessionWorkspaceRoot } =
      await import('@electron/modules/workspace-fs/root-registry');
    registerFilesystemIpcHandlers();
    const sender = event(487);
    await bindSessionWorkspaceRoot(sender.sender as never, 'project', root);
    await expect(
      harness.handlers.get('filesystem:writeFile')?.(sender, filePath, 'small', 'project')
    ).resolves.toMatchObject({ success: false });
    expect((await readFile(filePath)).length).toBe(1_048_577);
  });

  it('saves shorter UTF-8 text through in-root aliases and refuses deleted files', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'newcc-edit-utf8-'));
    tempDirs.push(root);
    const filePath = path.join(root, 'file.txt');
    await writeFile(filePath, 'long original content');
    await symlink(filePath, path.join(root, 'alias.txt'));
    const { registerFilesystemIpcHandlers } = await import('@electron/ipc/filesystem.ipc');
    const { bindSessionWorkspaceRoot } =
      await import('@electron/modules/workspace-fs/root-registry');
    registerFilesystemIpcHandlers();
    const sender = event(484);
    await bindSessionWorkspaceRoot(sender.sender as never, 'project', root);
    await expect(
      harness.handlers.get('filesystem:writeFile')?.(
        sender,
        path.join(root, 'alias.txt'),
        '你好',
        'project'
      )
    ).resolves.toEqual({ success: true });
    expect(await readFile(filePath, 'utf8')).toBe('你好');
    await rm(filePath);
    await expect(
      harness.handlers.get('filesystem:writeFile')?.(sender, filePath, 'deleted', 'project')
    ).resolves.toMatchObject({ success: false });
    await expect(lstat(filePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects scratch sessions and escaping symlinks without modifying their targets', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'newcc-edit-root-'));
    const outside = await mkdtemp(path.join(tmpdir(), 'newcc-edit-outside-'));
    tempDirs.push(root, outside);
    await writeFile(path.join(outside, 'private.txt'), 'unchanged');
    await symlink(path.join(outside, 'private.txt'), path.join(root, 'leaf.txt'));
    await symlink(outside, path.join(root, 'parent'));
    const { registerFilesystemIpcHandlers } = await import('@electron/ipc/filesystem.ipc');
    const { bindSessionWorkspaceRoot } =
      await import('@electron/modules/workspace-fs/root-registry');
    registerFilesystemIpcHandlers();
    const sender = event(483);
    await bindSessionWorkspaceRoot(sender.sender as never, 'project', root);
    for (const file of ['leaf.txt', 'parent/private.txt']) {
      await expect(
        harness.handlers.get('filesystem:writeFile')?.(
          sender,
          path.join(root, file),
          'bad',
          'project'
        )
      ).resolves.toMatchObject({ success: false });
    }
    await expect(
      harness.handlers.get('filesystem:readDirectory')?.(
        sender,
        path.join(root, 'parent'),
        'project'
      )
    ).rejects.toThrow('outside the workspace');
    await expect(
      harness.handlers.get('filesystem:writeFile')?.(
        sender,
        path.join(outside, 'private.txt'),
        'bad',
        'scratch'
      )
    ).resolves.toMatchObject({ success: false });
    expect(await readFile(path.join(outside, 'private.txt'), 'utf8')).toBe('unchanged');
    // Legacy callers still use the active workspace.
    await writeFile(path.join(root, 'legacy.txt'), 'old long content');
    await expect(
      harness.handlers.get('filesystem:writeFile')?.(sender, path.join(root, 'legacy.txt'), 'new')
    ).resolves.toEqual({ success: true });
    expect(await readFile(path.join(root, 'legacy.txt'), 'utf8')).toBe('new');
  });
});

describe('filesystem activation preload contract', () => {
  it('forwards explicit session scopes for editor saves and directory reads', async () => {
    const { createFilesystemApi } = await import('@electron/preload-api/filesystem');
    const invoke = vi.fn().mockResolvedValue({ success: true });
    const api = createFilesystemApi({ invoke } as never);
    await api.writeFile('/project/file.txt', 'saved', 'project-session');
    await api.readDirectory('/project', 'project-session');
    expect(invoke).toHaveBeenCalledWith(
      'filesystem:writeFile',
      '/project/file.txt',
      'saved',
      'project-session',
      undefined
    );
    expect(invoke).toHaveBeenCalledWith('filesystem:readDirectory', '/project', 'project-session');
  });

  it('forwards exclusive create options with an explicit session scope', async () => {
    const { createFilesystemApi } = await import('@electron/preload-api/filesystem');
    const invoke = vi.fn().mockResolvedValue({ success: true });
    const api = createFilesystemApi({ invoke } as never);
    await api.writeFile('/project/new.txt', '', 'project-session', { createOnly: true });
    expect(invoke).toHaveBeenCalledWith(
      'filesystem:writeFile',
      '/project/new.txt',
      '',
      'project-session',
      { createOnly: true }
    );
  });

  it('exposes only the session id and registers the channel contract', async () => {
    const { createFilesystemApi } = await import('@electron/preload-api/filesystem');
    const invoke = vi.fn().mockResolvedValue({ ok: true, workspaceKind: 'project' });
    const api = createFilesystemApi({ invoke } as never);

    await expect(api.activateSessionWorkspace('session-1')).resolves.toEqual({
      ok: true,
      workspaceKind: 'project',
    });
    expect(invoke).toHaveBeenCalledWith('filesystem:activate-session-workspace', 'session-1');

    const { INVOKE_CHANNELS } = await import('@electron/shared/ipc-channels');
    expect(INVOKE_CHANNELS['filesystem:activate-session-workspace']).toEqual({
      type: 'invoke',
      preloadParamCount: 1,
    });
  });
});
