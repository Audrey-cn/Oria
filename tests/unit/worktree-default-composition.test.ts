import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const worktreeMocks = vi.hoisted(() => ({ userDataPath: '' }));

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => worktreeMocks.userDataPath) },
}));

const root = resolve(import.meta.dirname, '../..');
const read = (relativePath: string) => readFileSync(resolve(root, relativePath), 'utf8');

describe('primary worktree default composition', () => {
  beforeEach(async () => {
    worktreeMocks.userDataPath = await mkdtemp(join(tmpdir(), 'newcc-worktree-settings-'));
    const { resetDefaultManagedWorktreeServiceForTests } =
      await import('../../electron/modules/worktree/default');
    resetDefaultManagedWorktreeServiceForTests();
  });

  afterEach(async () => {
    await rm(worktreeMocks.userDataPath, { recursive: true, force: true });
  });

  it('resolves one managed root for service, coordinator, and workspace authority', async () => {
    const { getDefaultManagedWorktreeRoot } =
      await import('../../electron/modules/worktree/default');

    expect(getDefaultManagedWorktreeRoot()).toBe(
      join(worktreeMocks.userDataPath, 'managed-worktrees')
    );

    for (const relativePath of [
      'electron/modules/worktree/task-default.ts',
      'electron/modules/workspace-authority/default.ts',
    ]) {
      const source = read(relativePath);
      expect(source, relativePath).toContain('getDefaultManagedWorktreeRoot');
      expect(source, relativePath).not.toContain("from 'electron'");
      expect(source, relativePath).not.toContain("from 'node:path'");
    }
  });

  it('uses the persisted absolute worktree root and pins it for the current service lifetime', async () => {
    const configuredRoot = join(worktreeMocks.userDataPath, 'custom-worktrees');
    const storePath = join(worktreeMocks.userDataPath, 'store.json');
    await writeFile(
      storePath,
      JSON.stringify({ settings: { worktreeRoot: ` ${configuredRoot} ` } })
    );
    const { getDefaultManagedWorktreeRoot, getDefaultManagedWorktreeService } =
      await import('../../electron/modules/worktree/default');

    expect(getDefaultManagedWorktreeRoot()).toBe(configuredRoot);
    const service = getDefaultManagedWorktreeService();
    const repoRoot = join(worktreeMocks.userDataPath, 'repo');
    await mkdir(repoRoot);
    execFileSync('git', ['init', '--quiet', repoRoot]);
    execFileSync('git', [
      '-C',
      repoRoot,
      '-c',
      'user.name=Worktree Test',
      '-c',
      'user.email=test@example.com',
      'commit',
      '--allow-empty',
      '--quiet',
      '-m',
      'initial',
    ]);
    const binding = await service.create({
      repoRoot,
      baseRef: 'HEAD',
      branchName: 'configured-root',
    });
    expect(binding.worktreeRoot.startsWith(`${await realpath(configuredRoot)}${sep}`)).toBe(true);
    await writeFile(storePath, JSON.stringify({ settings: { worktreeRoot: '/different-root' } }));

    expect(getDefaultManagedWorktreeRoot()).toBe(configuredRoot);
    expect(getDefaultManagedWorktreeService()).toBe(service);
  });

  it.each(['', '   ', './relative-root', 'bad\0root', 42, null])(
    'keeps the managed default for an unusable persisted root %j',
    async (worktreeRoot) => {
      await writeFile(
        join(worktreeMocks.userDataPath, 'store.json'),
        JSON.stringify({ settings: { worktreeRoot } })
      );
      const { getDefaultManagedWorktreeRoot } =
        await import('../../electron/modules/worktree/default');

      expect(getDefaultManagedWorktreeRoot()).toBe(
        join(worktreeMocks.userDataPath, 'managed-worktrees')
      );
    }
  );

  it.each(['{malformed', '{"settings":null}', '[]', '{"sessions":[]}'])(
    'uses the managed default when desktop settings are unusable: %s',
    async (stored) => {
      await writeFile(join(worktreeMocks.userDataPath, 'store.json'), stored);
      const { getDefaultManagedWorktreeRoot } =
        await import('../../electron/modules/worktree/default');

      expect(getDefaultManagedWorktreeRoot()).toBe(
        join(worktreeMocks.userDataPath, 'managed-worktrees')
      );
    }
  );
});
