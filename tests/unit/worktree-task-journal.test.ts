import { lstat, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FileWorktreeTaskCoordinatorJournalStore } from '../../electron/modules/worktree/task-journal';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('persisted worktree task coordinator journal', () => {
  it('round-trips all removal stages atomically with owner-only POSIX mode where supported', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'newcc-worktree-task-journal-'));
    tempDirs.push(root);
    const store = new FileWorktreeTaskCoordinatorJournalStore(root);
    const journal = {
      version: 1 as const,
      creations: [],
      removals: [
        {
          sessionId: 'session-1',
          bindingId: '91ee3467-a941-4709-87cb-a38e54d0aa0e',
          worktreeRoot: '/managed/worktrees/task-1',
          stage: 'fenced' as const,
          createdAt: '2026-07-29T00:00:00.000Z',
          updatedAt: '2026-07-29T00:00:00.000Z',
        },
        {
          sessionId: 'session-2',
          bindingId: 'eeb353c6-4e4d-41cf-937e-f57f4077973a',
          worktreeRoot: '/managed/worktrees/task-2',
          stage: 'remove-authorized' as const,
          createdAt: '2026-07-29T00:00:00.000Z',
          updatedAt: '2026-07-29T00:01:00.000Z',
        },
        {
          sessionId: 'session-3',
          bindingId: 'd41565f0-df25-42e0-bbc5-497d71d5c36f',
          worktreeRoot: '/managed/worktrees/task-3',
          stage: 'worktree-removed' as const,
          createdAt: '2026-07-29T00:00:00.000Z',
          updatedAt: '2026-07-29T00:02:00.000Z',
        },
      ],
    };

    await store.save(journal);

    await expect(store.load()).resolves.toEqual(journal);
    const journalStat = await stat(store.filePath);
    expect(journalStat.isFile()).toBe(true);
    if (process.platform !== 'win32') {
      expect(journalStat.mode & 0o777).toBe(0o600);
    }
    expect((await lstat(root)).isSymbolicLink()).toBe(false);
  });

  it('round-trips the same Hermes durable owner through creation and removal receipts', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'newcc-worktree-task-owner-'));
    tempDirs.push(root);
    const store = new FileWorktreeTaskCoordinatorJournalStore(root);
    const owner = { profile: 'work', storedSessionId: 'stored-1' };
    const journal = {
      version: 1 as const,
      creations: [
        {
          id: 'df97a15b-e40a-4387-81c7-c219bce058af',
          bindingId: '91ee3467-a941-4709-87cb-a38e54d0aa0e',
          projectId: 'p_project',
          worktreeRoot: '/managed/worktrees/task-1',
          owner,
          createdAt: '2026-08-13T00:00:00.000Z',
        },
      ],
      removals: [
        {
          sessionId: 'public-1',
          bindingId: '91ee3467-a941-4709-87cb-a38e54d0aa0e',
          worktreeRoot: '/managed/worktrees/task-1',
          owner,
          stage: 'worktree-removed' as const,
          createdAt: '2026-08-13T00:01:00.000Z',
          updatedAt: '2026-08-13T00:02:00.000Z',
        },
      ],
    };

    await store.save(journal);

    await expect(store.load()).resolves.toEqual(journal);
  });

  it.each([
    { profile: '', storedSessionId: 'stored-1' },
    { profile: 'work', storedSessionId: '' },
  ])('rejects an invalid durable owner in persisted receipts %#', async (owner) => {
    const root = await mkdtemp(path.join(tmpdir(), 'newcc-worktree-task-invalid-owner-'));
    tempDirs.push(root);
    const store = new FileWorktreeTaskCoordinatorJournalStore(root);
    await writeFile(
      store.filePath,
      JSON.stringify({
        version: 1,
        creations: [
          {
            id: 'df97a15b-e40a-4387-81c7-c219bce058af',
            bindingId: '91ee3467-a941-4709-87cb-a38e54d0aa0e',
            projectId: 'p_project',
            worktreeRoot: '/managed/worktrees/task-1',
            owner,
            createdAt: '2026-08-13T00:00:00.000Z',
          },
        ],
        removals: [],
      }),
      { mode: 0o600 }
    );

    await expect(store.load()).rejects.toThrow('Invalid worktree task journal.');
  });

  it('fails closed on corrupt JSON without overwriting the original bytes', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'newcc-worktree-task-corrupt-'));
    tempDirs.push(root);
    const store = new FileWorktreeTaskCoordinatorJournalStore(root);
    await writeFile(store.filePath, '{not-json', { mode: 0o600 });

    await expect(store.load()).rejects.toThrow('Invalid worktree task journal.');
    expect(await readFile(store.filePath, 'utf8')).toBe('{not-json');
  });

  it('rejects a symlinked journal instead of following it', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'newcc-worktree-task-symlink-'));
    const outside = await mkdtemp(path.join(tmpdir(), 'newcc-worktree-task-outside-'));
    tempDirs.push(root, outside);
    const target = path.join(outside, 'target.json');
    await writeFile(target, '{"version":1,"creations":[],"removals":[]}');
    const store = new FileWorktreeTaskCoordinatorJournalStore(root);
    await symlink(target, store.filePath);

    await expect(store.load()).rejects.toThrow('must not be a symbolic link');
  });
});
