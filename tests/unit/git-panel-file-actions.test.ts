import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { gitPanelService } from '../../electron/modules/git-panel/service';

const exec = promisify(execFile);
let root: string;
const git = async (...args: string[]) =>
  (await exec('git', ['--literal-pathspecs', '-C', root, ...args])).stdout;
const write = (filePath: string, content = 'modified\n') =>
  writeFile(path.join(root, filePath), content);
const stagedNames = async () =>
  (await git('diff', '--cached', '--name-only', '-z')).split('\0').filter(Boolean).sort();

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'newcc-file-actions-'));
  await git('init');
  await mkdir(path.join(root, 'workspace'));
  await write('outside.txt', 'outside original\n');
  await write('workspace/inside.txt', 'inside original\n');
  await git('add', '--', '.');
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

describe('literal per-file Git actions', () => {
  it.each(['review*.ts', 'review[1].ts', '-A', ' spaced.ts '])(
    'stages only the literal selected filename %s',
    async (selected) => {
      await write(selected);
      await write('review-other.ts');
      await write('review1.ts');
      expect((await gitPanelService.getSummary(root)).stagedFileCount).toBe(0);
      expect(await gitPanelService.stage(root, [selected])).toMatchObject({ ok: true });
      expect(await stagedNames()).toEqual([selected]);
      expect((await gitPanelService.getSummary(root)).stagedFileCount).toBe(1);
    }
  );

  it.each(['review*.ts', 'review[1].ts', '-A', ' spaced.ts '])(
    'unstages only the literal selected filename %s',
    async (selected) => {
      await write(selected);
      await write('review-other.ts');
      await write('review1.ts');
      await git('add', '--', selected, 'review-other.ts', 'review1.ts');
      expect((await gitPanelService.getSummary(root)).stagedFileCount).toBe(3);
      expect(await gitPanelService.unstage(root, [selected])).toMatchObject({ ok: true });
      expect(await stagedNames()).toEqual(['review-other.ts', 'review1.ts']);
      expect((await gitPanelService.getSummary(root)).stagedFileCount).toBe(2);
      expect(await readFile(path.join(root, selected), 'utf8')).toBe('modified\n');
    }
  );

  it('keeps Stage All inside the nested session workspace, including removals', async () => {
    await write('outside.txt');
    await write('outside-new.txt');
    await rm(path.join(root, 'workspace', 'inside.txt'));
    await write('workspace/new.txt');
    expect(await gitPanelService.stage(path.join(root, 'workspace'))).toMatchObject({ ok: true });
    expect(await stagedNames()).toEqual(['workspace/inside.txt', 'workspace/new.txt']);
    expect(await git('diff', '--', 'outside.txt')).toContain('+modified');
  });

  it('keeps Unstage All inside the nested session workspace and preserves working files', async () => {
    await write('outside.txt');
    await write('workspace/inside.txt');
    await write('workspace/new.txt');
    await git('add', '--', '.');
    expect(await gitPanelService.unstage(path.join(root, 'workspace'))).toMatchObject({ ok: true });
    expect(await stagedNames()).toEqual(['outside.txt']);
    expect(await readFile(path.join(root, 'workspace', 'inside.txt'), 'utf8')).toBe('modified\n');
    expect(await readFile(path.join(root, 'workspace', 'new.txt'), 'utf8')).toBe('modified\n');
  });

  it('rejects selected paths outside the session workspace without changing the index', async () => {
    await write('outside.txt');
    expect(
      await gitPanelService.stage(path.join(root, 'workspace'), ['../outside.txt'])
    ).toMatchObject({ ok: false });
    expect(await stagedNames()).toEqual([]);
    await git('add', '--', 'outside.txt');
    expect(
      await gitPanelService.unstage(path.join(root, 'workspace'), ['../outside.txt'])
    ).toMatchObject({ ok: false });
    expect(await stagedNames()).toEqual(['outside.txt']);
  });
});

describe('unstage before the first commit', () => {
  beforeEach(async () => {
    await rm(path.join(root, '.git'), { recursive: true, force: true });
    await git('init');
  });

  it('removes only the selected literal name from the unborn index and keeps modified worktree content', async () => {
    await write('review*.ts', 'staged content\n');
    await write('review-other.ts');
    await git('add', '--', 'review*.ts', 'review-other.ts');
    await write('review*.ts', 'new working content\n');
    expect(await gitPanelService.unstage(root, ['review*.ts'])).toMatchObject({ ok: true });
    expect(await stagedNames()).toEqual(['review-other.ts']);
    expect(await readFile(path.join(root, 'review*.ts'), 'utf8')).toBe('new working content\n');
  });

  it('unstages all only inside a nested unborn session workspace', async () => {
    await git('add', '--', '.');
    expect(await gitPanelService.unstage(path.join(root, 'workspace'))).toMatchObject({ ok: true });
    expect(await stagedNames()).toEqual(['outside.txt']);
    expect(await readFile(path.join(root, 'workspace', 'inside.txt'), 'utf8')).toBe(
      'inside original\n'
    );
  });
});
