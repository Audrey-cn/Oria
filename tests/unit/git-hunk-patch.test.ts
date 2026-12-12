import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, symlink, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { gitPanelService } from '../../electron/modules/git-panel/service';

const exec = promisify(execFile);
let root: string;
const original = Array.from({ length: 30 }, (_, i) => `line ${i + 1}\n`).join('');
const modified = original
  .replace('line 2\n', 'first edit\n')
  .replace('line 25\n', 'sibling edit\n');
const git = async (...args: string[]) => (await exec('git', ['-C', root, ...args])).stdout;
const patchFor = (filePath = 'app.txt') =>
  `diff --git a/${filePath} b/${filePath}\nindex 1234567..7654321 100644\n--- a/${filePath}\n+++ b/${filePath}\n@@ -2 +2 @@\n-line 2\n+first edit\n`;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'newcc-hunk-'));
  await git('init');
  await writeFile(path.join(root, 'app.txt'), original);
  await git('add', '--', 'app.txt');
  await git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.test',
    'commit',
    '-m',
    'initial'
  );
  await writeFile(path.join(root, 'app.txt'), modified);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('real Git hunk patch application', () => {
  it('stages only the selected hunk, preserves worktree and invalidates summary cache', async () => {
    expect((await gitPanelService.getSummary(root)).stagedFileCount).toBe(0);
    expect(await gitPanelService.applyHunkPatch(root, patchFor(), 'stage')).toEqual({ ok: true });
    expect(await git('show', ':app.txt')).toBe(original.replace('line 2\n', 'first edit\n'));
    expect(await readFile(path.join(root, 'app.txt'), 'utf8')).toBe(modified);
    const remaining = await git('diff', '--', 'app.txt');
    expect(remaining).toContain('+sibling edit');
    expect(remaining).not.toContain('+first edit');
    expect((await gitPanelService.getSummary(root)).stagedFileCount).toBe(1);
  });

  it('reverts only the selected hunk and leaves the index untouched', async () => {
    expect(await gitPanelService.applyHunkPatch(root, patchFor(), 'revert')).toEqual({ ok: true });
    expect(await readFile(path.join(root, 'app.txt'), 'utf8')).toBe(
      original.replace('line 25\n', 'sibling edit\n')
    );
    expect(await git('diff', '--cached')).toBe('');
  });

  it('reports stale patches without changing sibling work', async () => {
    const before = await git('diff');
    expect(
      await gitPanelService.applyHunkPatch(root, patchFor().replace('-line 2', '-stale'), 'stage')
    ).toMatchObject({ ok: false });
    expect(await git('diff')).toBe(before);
    expect(await git('diff', '--cached')).toBe('');
  });

  it('stages regular filenames containing spaces and shell metacharacters literally', async () => {
    const filePath = 'literal $(touch nope) `echo nope`.txt';
    await writeFile(path.join(root, filePath), original);
    await git('add', '--', filePath);
    await git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.test',
      'commit',
      '-m',
      'literal'
    );
    await writeFile(path.join(root, filePath), modified);
    expect(await gitPanelService.applyHunkPatch(root, patchFor(filePath), 'stage')).toEqual({
      ok: true,
    });
    expect(await git('show', `:${filePath}`)).toBe(original.replace('line 2\n', 'first edit\n'));
    await expect(readFile(path.join(root, 'nope'))).rejects.toThrow();
  });

  it.each([
    ['multiple files', () => patchFor() + patchFor('other.txt')],
    ['multiple hunks', () => patchFor() + '@@ -25 +25 @@\n-line 25\n+sibling edit\n'],
    ['parent traversal', () => patchFor('../outside.txt')],
    ['absolute path', () => patchFor('/tmp/outside.txt')],
    ['Git metadata', () => patchFor('.git/config')],
    [
      'mismatched diff header',
      () =>
        patchFor().replace(
          'diff --git a/app.txt b/app.txt',
          'diff --git a/../outside.txt b/../outside.txt'
        ),
    ],
    ['mismatched paths', () => patchFor().replace('+++ b/app.txt', '+++ b/other.txt')],
    ['binary patch', () => 'diff --git a/app.txt b/app.txt\nGIT binary patch\nliteral 0\n'],
    ['mode change', () => patchFor().replace('index ', 'old mode 100644\nnew mode 100755\nindex ')],
    ['malformed counts', () => patchFor().replace('@@ -2 +2 @@', '@@ -2,2 +2 @@')],
    ['null bytes', () => patchFor() + '\0'],
  ])('rejects %s patches without writes', async (_name, makePatch) => {
    expect(await gitPanelService.applyHunkPatch(root, makePatch(), 'revert')).toMatchObject({
      ok: false,
    });
    expect(await readFile(path.join(root, 'app.txt'), 'utf8')).toBe(modified);
    expect(await git('diff', '--cached')).toBe('');
  });

  it('rejects a repository-relative path outside a nested session workspace', async () => {
    const nested = path.join(root, 'workspace');
    await mkdir(nested);
    expect(await gitPanelService.applyHunkPatch(nested, patchFor(), 'revert')).toMatchObject({
      ok: false,
    });
    expect(await readFile(path.join(root, 'app.txt'), 'utf8')).toBe(modified);
  });

  it('rejects symlinks instead of following them outside the workspace', async () => {
    await symlink(os.tmpdir(), path.join(root, 'escape'));
    expect(
      await gitPanelService.applyHunkPatch(root, patchFor('escape/outside.txt'), 'revert')
    ).toMatchObject({ ok: false });
  });

  it('rejects invalid runtime action and empty or oversized patch values', async () => {
    for (const patch of ['', ' '.repeat(1_048_577)]) {
      expect(await gitPanelService.applyHunkPatch(root, patch, 'stage')).toMatchObject({
        ok: false,
      });
    }
    expect(
      await gitPanelService.applyHunkPatch(root, patchFor(), 'invalid' as 'stage')
    ).toMatchObject({ ok: false });
  });
});

describe('exact workspace patch reads', () => {
  it('reads index/worktree patches rather than combining already staged hunks', async () => {
    await gitPanelService.applyHunkPatch(root, patchFor(), 'stage');
    const unstaged = await gitPanelService.getDiff(root, false, 'app.txt', true);
    expect(unstaged.ok).toBe(true);
    expect(unstaged.diff).toContain('+sibling edit');
    expect(unstaged.diff).not.toContain('+first edit');
    const staged = await gitPanelService.getDiff(root, true, 'app.txt', true);
    expect(staged.diff).toContain('+first edit');
    expect(staged.diff).not.toContain('+sibling edit');
    expect((await gitPanelService.getDiff(root)).diff).toContain('1 file changed');
  });

  it.each(['../app.txt', '/tmp/app.txt', '.git/config', ':(top)app.txt'])(
    'rejects unsafe read path %s',
    async (filePath) => {
      expect(await gitPanelService.getDiff(root, false, filePath, true)).toMatchObject({
        ok: false,
      });
    }
  );
});

describe('hunk edge cases', () => {
  it('stages and reverts an added text file from a complete Git patch', async () => {
    const patch =
      'diff --git a/new.txt b/new.txt\nnew file mode 100644\nindex 0000000..e69de29\n--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1 @@\n+new content\n';
    await writeFile(path.join(root, 'new.txt'), 'new content\n');
    expect(await gitPanelService.applyHunkPatch(root, patch, 'stage')).toEqual({ ok: true });
    expect(await git('show', ':new.txt')).toBe('new content\n');
    expect(await gitPanelService.applyHunkPatch(root, patch, 'revert')).toEqual({ ok: true });
    await expect(readFile(path.join(root, 'new.txt'))).rejects.toThrow();
    expect(await git('show', ':new.txt')).toBe('new content\n');
  });

  it('accepts Git quoted Unicode filenames and missing final newlines', async () => {
    const filePath = '中文.txt';
    await writeFile(path.join(root, filePath), 'old');
    await git('add', '--', filePath);
    await git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.test',
      'commit',
      '-m',
      'unicode'
    );
    await writeFile(path.join(root, filePath), 'new');
    const patch = await git('diff', '--', filePath);
    expect(patch).toContain('\\ No newline at end of file');
    expect(await gitPanelService.applyHunkPatch(root, patch, 'stage')).toEqual({ ok: true });
    expect(await git('show', `:${filePath}`)).toBe('new');
  });

  it('reads a literal glob filename without including matching siblings', async () => {
    await writeFile(path.join(root, '*.txt'), 'literal\n');
    await git('--literal-pathspecs', 'add', '--', '*.txt');
    await git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.test',
      'commit',
      '-m',
      'literal glob'
    );
    await writeFile(path.join(root, '*.txt'), 'literal modified\n');
    const result = await gitPanelService.getDiff(root, false, '*.txt', true);
    expect(result.diff).toContain('+literal modified');
    expect(result.diff).not.toContain('+first edit');
  });

  it('scopes an unfiltered patch read to a nested session workspace', async () => {
    const nested = path.join(root, 'workspace');
    await mkdir(nested);
    await writeFile(path.join(nested, 'inside.txt'), 'inside\n');
    await git('add', '--', 'workspace/inside.txt');
    await git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.test',
      'commit',
      '-m',
      'nested'
    );
    await writeFile(path.join(nested, 'inside.txt'), 'inside modified\n');
    const result = await gitPanelService.getDiff(nested, false, undefined, true);
    expect(result.diff).toContain('+inside modified');
    expect(result.diff).not.toContain('+first edit');
  });
});
