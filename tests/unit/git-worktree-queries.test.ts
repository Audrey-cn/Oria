import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockExecFile } = vi.hoisted(() => ({
  mockExecFile: vi.fn(),
}));

type ExecFileCallback = (error: Error | null, result?: { stdout: string; stderr: string }) => void;

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  const patched = { ...actual, execFile: mockExecFile };
  return { ...patched, default: patched };
});

vi.mock('util', async (importOriginal) => {
  const actual = await importOriginal<typeof import('util')>();
  return {
    ...actual,
    promisify: (fn: (...args: unknown[]) => unknown) => {
      return (...args: unknown[]) =>
        new Promise((resolve, reject) => {
          fn(...args, (err: Error | null, result: unknown) => {
            if (err) reject(err);
            else resolve(result);
          });
        });
    },
  };
});

import {
  defaultBranch,
  gitPanelService,
  parseWorktrees,
} from '@electron/modules/git-panel/service';

type GitResult = { ok: true; stdout: string } | { ok: false };

function mockGit(handler: (args: string[]) => GitResult): void {
  mockExecFile.mockImplementation(
    (_cmd: string, args: string[], _opts: unknown, cb: ExecFileCallback) => {
      const result = handler(args);
      if (result.ok) {
        cb(null, { stdout: result.stdout, stderr: '' });
      } else {
        cb(new Error('git command failed'));
      }
    }
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

const TWO_WORKTREES = [
  'worktree /repo',
  'HEAD abc123',
  'branch refs/heads/main',
  '',
  'worktree /repo-wt/feature',
  'HEAD def456',
  'branch refs/heads/feature/x',
  '',
].join('\n');

describe('parseWorktrees', () => {
  it('returns no records for empty input', () => {
    expect(parseWorktrees('')).toEqual([]);
  });

  it('keeps the main worktree first and strips the refs/heads prefix', () => {
    const trees = parseWorktrees(TWO_WORKTREES);

    expect(trees).toEqual([
      { path: '/repo', branch: 'main', detached: false, bare: false, locked: false },
      {
        path: '/repo-wt/feature',
        branch: 'feature/x',
        detached: false,
        bare: false,
        locked: false,
      },
    ]);
  });

  it('parses detached, bare and locked flags across multiple records', () => {
    const out = [
      'worktree /repo',
      'bare',
      '',
      'worktree /repo-detached',
      'HEAD abc123',
      'detached',
      '',
      'worktree /repo-locked',
      'branch refs/heads/topic',
      'locked checkout was left behind',
      '',
    ].join('\n');

    const trees = parseWorktrees(out);

    expect(trees).toHaveLength(3);
    expect(trees[0].bare).toBe(true);
    expect(trees[1].detached).toBe(true);
    expect(trees[2].locked).toBe(true);
    expect(trees[2].branch).toBe('topic');
  });

  it('ignores lines before the first worktree record', () => {
    const trees = parseWorktrees('stray header line\nworktree /repo\nbranch refs/heads/main\n');

    expect(trees).toEqual([
      { path: '/repo', branch: 'main', detached: false, bare: false, locked: false },
    ]);
  });
});

describe('gitPanelService.listWorktrees', () => {
  it('returns an empty list when git fails', async () => {
    mockGit(() => ({ ok: false }));

    expect(await gitPanelService.listWorktrees('/repo')).toEqual([]);
  });

  it('maps porcelain records to the official response shape, dropping bare', async () => {
    const porcelain = [
      'worktree /repo',
      'bare',
      '',
      'worktree /repo-wt/feature',
      'HEAD def456',
      'detached',
      'locked',
      '',
    ].join('\n');

    mockGit((args) => {
      expect(args).toEqual(['-C', '/repo', 'worktree', 'list', '--porcelain']);
      return { ok: true, stdout: porcelain };
    });

    const trees = await gitPanelService.listWorktrees('/repo');

    expect(trees).toEqual([
      { path: '/repo', branch: null, isMain: true, detached: false, locked: false },
      { path: '/repo-wt/feature', branch: null, isMain: false, detached: true, locked: true },
    ]);
    for (const tree of trees) {
      expect(Object.keys(tree).sort()).toEqual(['branch', 'detached', 'isMain', 'locked', 'path']);
    }
  });

  it('uses the official listing timeout, buffer and window options', async () => {
    let captured: Record<string, unknown> = {};
    mockExecFile.mockImplementation(
      (_cmd: string, _args: string[], opts: Record<string, unknown>, cb: ExecFileCallback) => {
        captured = opts;
        cb(null, { stdout: '', stderr: '' });
      }
    );

    await gitPanelService.listWorktrees('/repo');

    expect(captured).toMatchObject({
      timeout: 30_000,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
    });
  });
});

describe('defaultBranch', () => {
  it('prefers the origin/HEAD symbolic ref and strips the origin prefix', async () => {
    mockGit((args) => {
      if (args.includes('symbolic-ref')) return { ok: true, stdout: 'origin/release\n' };
      return { ok: false };
    });

    expect(await defaultBranch('/repo')).toBe('release');
  });

  it('falls back to init.defaultBranch when origin/HEAD is missing', async () => {
    mockGit((args) => {
      if (args.includes('symbolic-ref')) return { ok: false };
      if (args.includes('config')) return { ok: true, stdout: 'develop\n' };
      return { ok: false };
    });

    expect(await defaultBranch('/repo')).toBe('develop');
  });

  it('falls back to the first existing trunk branch via show-ref', async () => {
    mockGit((args) => {
      if (args.includes('symbolic-ref') || args.includes('config')) return { ok: false };
      if (args.includes('refs/heads/main')) return { ok: false };
      if (args.includes('refs/heads/master')) {
        return { ok: true, stdout: 'abc123 refs/heads/master\n' };
      }
      return { ok: false };
    });

    expect(await defaultBranch('/repo')).toBe('master');
  });

  it('prefers main over master when both trunk branches exist', async () => {
    mockGit((args) => {
      if (args.includes('symbolic-ref') || args.includes('config')) return { ok: false };
      if (args.includes('refs/heads/main')) {
        return { ok: true, stdout: 'abc123 refs/heads/main\n' };
      }
      return { ok: false };
    });

    expect(await defaultBranch('/repo')).toBe('main');
  });

  it('returns an empty string when every probe is exhausted', async () => {
    mockGit(() => ({ ok: false }));

    expect(await defaultBranch('/repo')).toBe('');
  });
});

describe('gitPanelService.listBaseBranches', () => {
  const REFS = [
    'main\t2026-08-19 10:00:00 +0800',
    'feature/x\t2026-08-18 09:30:00 +0800',
    'origin/main\t2026-08-19 09:00:00 +0800',
    'origin/HEAD\t2026-08-19 09:00:00 +0800',
    'upstream/dev\t2026-08-15 12:00:00 +0800',
    '',
  ].join('\n');

  it('parses tab-separated refs, flags origin/ remotes and the remote default', async () => {
    mockGit((args) => {
      if (args.includes('for-each-ref')) {
        expect(args).toEqual([
          '-C',
          '/repo',
          'for-each-ref',
          '--format=%(refname:short)\t%(committerdate:iso)',
          '--sort=-committerdate',
          'refs/heads',
          'refs/remotes',
        ]);
        return { ok: true, stdout: REFS };
      }
      if (args.includes('symbolic-ref')) return { ok: true, stdout: 'origin/main\n' };
      return { ok: false };
    });

    expect(await gitPanelService.listBaseBranches('/repo')).toEqual([
      { name: 'main', isRemote: false, isDefault: false },
      { name: 'feature/x', isRemote: false, isDefault: false },
      { name: 'origin/main', isRemote: true, isDefault: true },
      { name: 'origin/HEAD', isRemote: true, isDefault: false },
      { name: 'upstream/dev', isRemote: false, isDefault: false },
    ]);
  });

  it('flags the local default branch when no remote default exists', async () => {
    const localRefs = ['trunk\t2026-08-19 10:00:00 +0800', 'topic\t2026-08-17 08:00:00 +0800'].join(
      '\n'
    );

    mockGit((args) => {
      if (args.includes('for-each-ref')) return { ok: true, stdout: localRefs };
      if (args.includes('symbolic-ref')) return { ok: false };
      if (args.includes('config')) return { ok: true, stdout: 'trunk\n' };
      return { ok: false };
    });

    expect(await gitPanelService.listBaseBranches('/repo')).toEqual([
      { name: 'trunk', isRemote: false, isDefault: true },
      { name: 'topic', isRemote: false, isDefault: false },
    ]);
  });

  it('returns an empty list when git fails', async () => {
    mockGit(() => ({ ok: false }));

    expect(await gitPanelService.listBaseBranches('/repo')).toEqual([]);
  });
});
