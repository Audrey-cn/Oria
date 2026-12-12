import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PersistenceManager,
  canonicalizeWorkspaceRoot,
  resolveInsideWorkspace,
  setChangesArchiveDir,
} from '../../electron/modules/change-tracker/persistence';
import {
  createCheckpoint,
  restoreCheckpoint,
} from '../../electron/modules/change-tracker/checkpoint-manager';
import {
  readSnapshotFileContent,
  saveSnapshotFiles,
} from '../../electron/modules/change-tracker/snapshot-manager';

const execFileAsync = promisify(execFile);

describe('change-tracker persistence', () => {
  let projectDir: string;
  let archiveDir: string;

  beforeEach(async () => {
    projectDir = await mkdtemp(join(tmpdir(), 'newcc-project-'));
    archiveDir = await mkdtemp(join(tmpdir(), 'newcc-archive-'));
    setChangesArchiveDir(archiveDir);
  });

  afterEach(async () => {
    setChangesArchiveDir(null);
    await rm(projectDir, { recursive: true, force: true });
    await rm(archiveDir, { recursive: true, force: true });
  });

  async function reviewStateFile(rootPath = projectDir): Promise<string> {
    const canonicalRoot = canonicalizeWorkspaceRoot(rootPath);
    const bucket = createHash('sha256').update(canonicalRoot).digest('hex');
    return join(archiveDir, 'change-tracker', 'workspaces', bucket, 'review', 'changes.json');
  }

  it('writes review state exclusively to the userData workspace bucket', async () => {
    const persistence = new PersistenceManager(projectDir);
    await persistence.updateChange('src/a.ts', 'accepted');

    const archived = JSON.parse(await readFile(await reviewStateFile(), 'utf-8'));
    expect(archived.changes['src/a.ts'].status).toBe('accepted');
    await expect(readFile(join(projectDir, '.newcc', 'changes.json'), 'utf8')).rejects.toThrow();
  });

  it('returns null when no review decision is persisted yet (R12-D04)', async () => {
    // Viewing a live git diff requires no persisted review state; load()
    // reports "nothing saved yet" as null and callers must treat that as an
    // empty review state, not a failure. Genuine failures (corrupt state,
    // foreign workspace) still throw — covered below.
    const persistence = new PersistenceManager(projectDir);
    await expect(persistence.load()).resolves.toBeNull();
  });

  it('keeps review and checkpoint metadata out of a clean Git workspace', async () => {
    await execFileAsync('git', ['init'], { cwd: projectDir });
    await execFileAsync('git', ['config', 'user.email', 'newcc-test@example.invalid'], {
      cwd: projectDir,
    });
    await execFileAsync('git', ['config', 'user.name', 'NewCC Test'], { cwd: projectDir });
    await writeFile(join(projectDir, 'tracked.txt'), 'baseline\n', 'utf8');
    await execFileAsync('git', ['add', 'tracked.txt'], { cwd: projectDir });
    await execFileAsync('git', ['commit', '-m', 'baseline'], { cwd: projectDir });

    await new PersistenceManager(projectDir).updateChange('tracked.txt', 'accepted');
    await createCheckpoint(projectDir, 'clean boundary', 1000);
    await saveSnapshotFiles(projectDir, new Map([['tracked.txt', 'baseline-hash']]));

    const { stdout } = await execFileAsync('git', ['status', '--porcelain'], { cwd: projectDir });
    expect(stdout).toBe('');

    const canonicalRoot = canonicalizeWorkspaceRoot(projectDir);
    const bucket = createHash('sha256').update(canonicalRoot).digest('hex');
    expect(
      JSON.parse(
        await readFile(
          join(archiveDir, 'change-tracker', 'workspaces', bucket, 'review', 'changes.json'),
          'utf8'
        )
      ).changes['tracked.txt'].status
    ).toBe('accepted');
  });

  it('reads legacy repo-local state without modifying or deleting it', async () => {
    const legacyFile = join(projectDir, '.newcc', 'changes.json');
    const legacyState = {
      version: '1.0',
      rootPath: projectDir,
      changes: {
        'src/a.ts': { status: 'reverted', timestamp: '2024-01-01T00:00:00.000Z' },
      },
      updatedAt: '2024-01-01T00:00:00.000Z',
    };
    await mkdir(dirname(legacyFile), { recursive: true });
    await writeFile(legacyFile, JSON.stringify(legacyState, null, 2), 'utf8');

    const persistence = new PersistenceManager(projectDir);
    expect((await persistence.load())?.changes['src/a.ts'].status).toBe('reverted');
    await persistence.updateChange('src/b.ts', 'accepted');

    expect(JSON.parse(await readFile(legacyFile, 'utf8'))).toEqual(legacyState);
    const migrated = JSON.parse(await readFile(await reviewStateFile(), 'utf8'));
    expect(migrated.changes['src/a.ts'].status).toBe('reverted');
    expect(migrated.changes['src/b.ts'].status).toBe('accepted');
  });

  it('does not serve an archive belonging to a different root', async () => {
    const persistence = new PersistenceManager(projectDir);
    await persistence.updateChange('src/a.ts', 'accepted');
    await rm(join(projectDir, '.newcc'), { recursive: true, force: true });

    const otherDir = await mkdtemp(join(tmpdir(), 'newcc-other-'));
    try {
      const other = await new PersistenceManager(otherDir).load();
      expect(other).toBeNull();
    } finally {
      await rm(otherDir, { recursive: true, force: true });
    }
  });

  it('stores, resolves and deletes review comments', async () => {
    const persistence = new PersistenceManager(projectDir);
    const comment = await persistence.addComment({
      filePath: 'src/a.ts',
      text: 'Rename this variable',
      hunkIndex: 1,
      line: 12,
      author: 'user',
    });
    expect(comment.id).toBeTruthy();

    let comments = await persistence.listComments('src/a.ts');
    expect(comments).toHaveLength(1);
    expect(comments[0]).toMatchObject({ text: 'Rename this variable', hunkIndex: 1, line: 12 });

    expect(await persistence.setCommentResolved(comment.id, true)).toBe(true);
    comments = await persistence.listComments('src/a.ts');
    expect(comments[0].resolved).toBe(true);

    expect(await persistence.deleteComment(comment.id)).toBe(true);
    expect(await persistence.listComments('src/a.ts')).toHaveLength(0);
  });

  it('survives sessions: comments load from archive after .newcc removal', async () => {
    const persistence = new PersistenceManager(projectDir);
    await persistence.addComment({ filePath: 'src/b.ts', text: 'check edge case', author: 'ai' });
    await rm(join(projectDir, '.newcc'), { recursive: true, force: true });

    const comments = await new PersistenceManager(projectDir).listComments();
    expect(comments).toHaveLength(1);
    expect(comments[0].author).toBe('ai');
  });

  it('uses one metadata bucket for real and symlinked workspace paths', async () => {
    const linkParent = await mkdtemp(join(tmpdir(), 'newcc-link-parent-'));
    const linkedRoot = join(linkParent, 'workspace-link');
    try {
      await symlink(projectDir, linkedRoot, 'dir');
      await new PersistenceManager(projectDir).updateChange('src/a.ts', 'accepted');
      await new PersistenceManager(linkedRoot).updateChange('src/b.ts', 'reverted');

      const buckets = await readdir(join(archiveDir, 'change-tracker', 'workspaces'));
      expect(buckets).toHaveLength(1);
      const state = JSON.parse(await readFile(await reviewStateFile(linkedRoot), 'utf8'));
      expect(Object.keys(state.changes).sort()).toEqual(['src/a.ts', 'src/b.ts']);
    } finally {
      await rm(linkParent, { recursive: true, force: true });
    }
  });

  it('rejects parent traversal without rejecting valid dot-prefixed names', () => {
    expect(resolveInsideWorkspace(projectDir, '../outside.txt')).toBeNull();
    expect(resolveInsideWorkspace(projectDir, '..config')).toBe(join(projectDir, '..config'));
  });

  it('fails closed when the configured metadata root is inside the workspace', async () => {
    setChangesArchiveDir(projectDir);
    await expect(
      new PersistenceManager(projectDir).updateChange('src/a.ts', 'accepted')
    ).rejects.toThrow(/metadata directory/i);
    await expect(access(join(projectDir, 'change-tracker'))).rejects.toThrow();
  });

  it('rejects a userData storage symlink that redirects writes into the workspace', async () => {
    await symlink(projectDir, join(archiveDir, 'change-tracker'), 'dir');

    await expect(
      new PersistenceManager(projectDir).updateChange('src/a.ts', 'accepted')
    ).rejects.toThrow(/metadata.*boundary/i);
    await expect(createCheckpoint(projectDir, 'unsafe storage', 1000)).rejects.toThrow(
      /metadata.*boundary/i
    );
    await expect(saveSnapshotFiles(projectDir, new Map([['tracked.txt', 'hash']]))).rejects.toThrow(
      /metadata.*boundary/i
    );
    await expect(access(join(projectDir, 'workspaces'))).rejects.toThrow();
  });

  it('serializes concurrent review updates without losing either change', async () => {
    await Promise.all([
      new PersistenceManager(projectDir).updateChange('src/a.ts', 'accepted'),
      new PersistenceManager(projectDir).updateChange('src/b.ts', 'reverted'),
    ]);

    const state = await new PersistenceManager(projectDir).load();
    expect(Object.keys(state?.changes ?? {}).sort()).toEqual(['src/a.ts', 'src/b.ts']);
  });

  it('keeps legacy state on disk but suppresses it after an explicit clear', async () => {
    const legacyFile = join(projectDir, '.newcc', 'changes.json');
    const legacyState = {
      version: '1.0',
      rootPath: projectDir,
      changes: {
        'src/a.ts': { status: 'accepted', timestamp: '2024-01-01T00:00:00.000Z' },
      },
      updatedAt: '2024-01-01T00:00:00.000Z',
    };
    await mkdir(dirname(legacyFile), { recursive: true });
    await writeFile(legacyFile, JSON.stringify(legacyState, null, 2), 'utf8');

    const persistence = new PersistenceManager(projectDir);
    expect((await persistence.load())?.changes['src/a.ts']).toBeDefined();
    await persistence.clear();

    expect((await persistence.load())?.changes).toEqual({});
    expect(JSON.parse(await readFile(legacyFile, 'utf8'))).toEqual(legacyState);
  });

  it('does not silently revive legacy state when current userData state is corrupt', async () => {
    const legacyFile = join(projectDir, '.newcc', 'changes.json');
    await mkdir(dirname(legacyFile), { recursive: true });
    await writeFile(
      legacyFile,
      JSON.stringify({
        version: '1.0',
        rootPath: projectDir,
        changes: { 'stale.ts': { status: 'accepted', timestamp: '2024-01-01' } },
        updatedAt: '2024-01-01',
      }),
      'utf8'
    );
    const currentFile = await reviewStateFile();
    await mkdir(dirname(currentFile), { recursive: true });
    await writeFile(currentFile, '{truncated', 'utf8');

    await expect(new PersistenceManager(projectDir).load()).rejects.toThrow(/corrupt/i);
  });

  it('rejects restore through a workspace symlink that points outside the root', async () => {
    const outsideDir = await mkdtemp(join(tmpdir(), 'newcc-outside-'));
    const id = 'cp-legacy-symlink';
    const relativePath = 'linked/escaped.txt';
    const checkpointRoot = join(projectDir, '.newcc-snapshots', 'checkpoints', id);
    try {
      await symlink(outsideDir, join(projectDir, 'linked'), 'dir');
      await mkdir(checkpointRoot, { recursive: true });
      await writeFile(
        join(checkpointRoot, 'manifest.json'),
        JSON.stringify({ id, name: 'unsafe', createdAt: 1, fileCount: 1, files: [relativePath] })
      );
      await writeFile(
        join(checkpointRoot, Buffer.from(relativePath).toString('base64url')),
        'escaped'
      );

      const result = await restoreCheckpoint(projectDir, id);
      expect(result.failed).toEqual([relativePath]);
      await expect(access(join(outsideDir, 'escaped.txt'))).rejects.toThrow();
    } finally {
      await rm(outsideDir, { recursive: true, force: true });
    }
  });

  it('does not follow a legacy checkpoint payload symlink outside its metadata directory', async () => {
    const outsideDir = await mkdtemp(join(tmpdir(), 'newcc-payload-outside-'));
    const id = 'cp-legacy-payload-link';
    const relativePath = 'src/a.ts';
    const checkpointRoot = join(projectDir, '.newcc-snapshots', 'checkpoints', id);
    const payload = join(checkpointRoot, Buffer.from(relativePath).toString('base64url'));
    try {
      await mkdir(checkpointRoot, { recursive: true });
      await mkdir(join(projectDir, 'src'), { recursive: true });
      await writeFile(join(projectDir, relativePath), 'workspace content', 'utf8');
      await writeFile(join(outsideDir, 'secret.txt'), 'outside secret', 'utf8');
      await writeFile(
        join(checkpointRoot, 'manifest.json'),
        JSON.stringify({ id, name: 'unsafe', createdAt: 1, fileCount: 1, files: [relativePath] })
      );
      await symlink(join(outsideDir, 'secret.txt'), payload, 'file');

      const result = await restoreCheckpoint(projectDir, id);
      expect(result.failed).toEqual([relativePath]);
      expect(await readFile(join(projectDir, relativePath), 'utf8')).toBe('workspace content');
    } finally {
      await rm(outsideDir, { recursive: true, force: true });
    }
  });

  it('does not read a legacy snapshot payload symlink outside its metadata directory', async () => {
    const outsideDir = await mkdtemp(join(tmpdir(), 'newcc-snapshot-outside-'));
    const relativePath = 'src/a.ts';
    const snapshotRoot = join(projectDir, '.newcc-snapshots', 'snap-1000');
    try {
      await mkdir(snapshotRoot, { recursive: true });
      await writeFile(join(outsideDir, 'secret.txt'), 'outside secret', 'utf8');
      await writeFile(
        join(snapshotRoot, 'index.json'),
        JSON.stringify([{ relativePath, hash: 'legacy-hash' }]),
        'utf8'
      );
      await symlink(
        join(outsideDir, 'secret.txt'),
        join(snapshotRoot, Buffer.from(relativePath).toString('base64url')),
        'file'
      );

      expect(await readSnapshotFileContent(projectDir, relativePath)).toBeUndefined();
    } finally {
      await rm(outsideDir, { recursive: true, force: true });
    }
  });

  it('does not expose an incomplete snapshot without a committed index', async () => {
    const relativePath = 'src/a.ts';
    const snapshotRoot = join(projectDir, '.newcc-snapshots', 'snap-1000');
    await mkdir(snapshotRoot, { recursive: true });
    await writeFile(
      join(snapshotRoot, Buffer.from(relativePath).toString('base64url')),
      'partial content',
      'utf8'
    );

    expect(await readSnapshotFileContent(projectDir, relativePath)).toBeUndefined();
  });

  it('creates distinct committed snapshots when captures share the same millisecond', async () => {
    await writeFile(join(projectDir, 'tracked.txt'), 'content', 'utf8');
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
    try {
      const first = await saveSnapshotFiles(projectDir, new Map([['tracked.txt', 'hash-one']]));
      const second = await saveSnapshotFiles(projectDir, new Map([['tracked.txt', 'hash-two']]));
      expect(first).not.toBe(second);
    } finally {
      now.mockRestore();
    }
  });
});
