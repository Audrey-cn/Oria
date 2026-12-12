import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readGitStatus } from '../../electron/modules/change-tracker/git-client';
import { gitPanelService } from '../../electron/modules/git-panel/service';
import { reviewRevert } from '../../electron/modules/git-panel/git-review-ops';

const exec = promisify(execFile);
let root: string;
const git = async (...args: string[]) => (await exec('git', ['-C', root, ...args])).stdout;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'newcc-discard-'));
  await git('init');
  await writeFile(path.join(root, 'app.ts'), 'original');
  await git('add', '--', 'app.ts');
  await git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.test',
    'commit',
    '-m',
    'initial'
  );
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('recent changes for the welcome screen', () => {
  it('exposes only opt-in history touching the exact changed path', async () => {
    await writeFile(path.join(root, '文档.md'), '内容');
    await git('add', '文档.md');
    await git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.test',
      'commit',
      '-m',
      'update app.ts documentation'
    );
    await writeFile(path.join(root, 'app.ts'), 'changed');
    expect((await gitPanelService.getStatus(root)).recentCommits).toBeUndefined();
    expect((await gitPanelService.getStatus(root, true)).recentCommits).toEqual([
      { subject: 'initial', files: ['app.ts'] },
    ]);
    await writeFile(path.join(root, '文档.md'), '修订');
    await git('add', '文档.md');
    expect((await gitPanelService.getStatus(root, true)).recentCommits).toEqual([
      { subject: 'update app.ts documentation', files: ['文档.md'] },
      { subject: 'initial', files: ['app.ts'] },
    ]);
  });
});

describe('real workspace per-file discard', () => {
  it('restores staged and unstaged changes while preserving other files', async () => {
    await writeFile(path.join(root, 'app.ts'), 'staged');
    await git('add', '--', 'app.ts');
    await writeFile(path.join(root, 'app.ts'), 'unstaged');
    await writeFile(path.join(root, 'keep.txt'), 'keep');
    expect(await reviewRevert(root, 'app.ts')).toEqual({ ok: true });
    expect(await readFile(path.join(root, 'app.ts'), 'utf8')).toBe('original');
    expect(await readFile(path.join(root, 'keep.txt'), 'utf8')).toBe('keep');
    expect(await git('diff', '--cached', '--', 'app.ts')).toBe('');
  });

  it.each(['untracked', 'staged'])('removes an added %s file', async (status) => {
    await writeFile(path.join(root, 'new.txt'), 'new');
    if (status === 'staged') await git('add', '--', 'new.txt');
    expect(await reviewRevert(root, 'new.txt')).toEqual({ ok: true });
    await expect(readFile(path.join(root, 'new.txt'), 'utf8')).rejects.toThrow();
    expect(await git('status', '--porcelain', '--', 'new.txt')).toBe('');
  });

  it('discards a nested untracked file while keeping its untracked sibling', async () => {
    await mkdir(path.join(root, 'new-folder'));
    await writeFile(path.join(root, 'new-folder', 'new.txt'), 'discard');
    await writeFile(path.join(root, 'new-folder', 'keep.txt'), 'keep');
    expect([...(await readGitStatus(root))!.keys()]).toEqual([
      'new-folder/keep.txt',
      'new-folder/new.txt',
    ]);
    expect(
      (await gitPanelService.getStatus(root)).changedFiles.map((file) => file.filePath)
    ).toEqual(['new-folder/keep.txt', 'new-folder/new.txt']);
    expect((await gitPanelService.getSummary(root)).fileCount).toBe(2);
    expect(await reviewRevert(root, 'new-folder/new.txt')).toEqual({ ok: true });
    await expect(readFile(path.join(root, 'new-folder', 'new.txt'), 'utf8')).rejects.toThrow();
    expect(await readFile(path.join(root, 'new-folder', 'keep.txt'), 'utf8')).toBe('keep');
  });

  it('restores a staged rename to its original path', async () => {
    await git('mv', '--', 'app.ts', 'renamed.ts');
    expect(await reviewRevert(root, 'renamed.ts')).toEqual({ ok: true });
    expect(await readFile(path.join(root, 'app.ts'), 'utf8')).toBe('original');
    await expect(readFile(path.join(root, 'renamed.ts'), 'utf8')).rejects.toThrow();
    expect(await git('status', '--porcelain')).toBe('');
  });
});
