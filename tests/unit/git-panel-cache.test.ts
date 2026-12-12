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

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const patched = { ...actual, execFile: mockExecFile };
  return { ...patched, default: patched };
});

vi.mock('util', async (importOriginal) => {
  const actual = await importOriginal<typeof import('util')>();
  const patched = {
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
  return {
    ...patched,
    default: patched,
  };
});

vi.mock('node:util', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:util')>();
  const patched = {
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
  return { ...patched, default: patched };
});

import { gitPanelService } from '@electron/modules/git-panel/service';

function mockCommand(
  handler: (command: string, args: string[]) => { ok: boolean; stdout: string }
): void {
  mockExecFile.mockImplementation(
    (cmd: string, args: string[], _opts: unknown, cb: ExecFileCallback) => {
      const result = handler(cmd, args);
      if (result.ok) {
        cb(null, { stdout: result.stdout, stderr: '' });
      } else {
        cb(new Error('command failed'));
      }
    }
  );
}

function ok(stdout = ''): { ok: boolean; stdout: string } {
  return { ok: true, stdout };
}

function fail(): { ok: boolean; stdout: string } {
  return { ok: false, stdout: '' };
}

function gitCallCount(): number {
  return mockExecFile.mock.calls.filter((call) => call[0] === 'git').length;
}

function ghCallCount(): number {
  return mockExecFile.mock.calls.filter((call) => call[0] === 'gh').length;
}

function mockHealthyRepo(): void {
  mockCommand((cmd, args) => {
    if (cmd !== 'git') return fail();
    if (args.includes('--is-inside-work-tree')) return ok('true\n');
    if (args.includes('--show-current')) return ok('main\n');
    if (args.includes('refs/remotes/origin/HEAD')) return ok('refs/remotes/origin/main\n');
    if (args.includes('--porcelain=v1')) return ok(' M src/a.ts\n');
    if (args.includes('--numstat')) return ok('1\t1\tsrc/a.ts\n');
    if (args.includes('get-url')) return ok('https://github.com/acme/tool.git\n');
    if (args.includes('--list')) return ok('* main\n  feat/x\n');
    if (args.includes('rev-parse') && args.includes('HEAD')) return ok('abc123\n');
    if (args.includes('@{u}')) return ok('refs/remotes/origin/main\n');
    if (args[0] === 'push') return ok();
    return ok();
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('gitPanelService read cache', () => {
  it('serves shipInfo from cache within the TTL without re-running gh', async () => {
    mockCommand((cmd, args) =>
      cmd === 'gh'
        ? args[0] === 'auth'
          ? ok('authenticated')
          : ok(
              JSON.stringify({
                url: 'https://github.com/acme/tool/pull/7',
                state: 'OPEN',
                number: 7,
              })
            )
        : fail()
    );

    const first = await gitPanelService.shipInfo('/repo-ship-cached');
    expect(first).toEqual({
      ghReady: true,
      pr: {
        url: 'https://github.com/acme/tool/pull/7',
        state: 'OPEN',
        number: 7,
        checks: [],
        mergeable: null,
        commentCount: 0,
        comments: [],
      },
    });
    expect(ghCallCount()).toBe(2); // auth status + pr view

    const second = await gitPanelService.shipInfo('/repo-ship-cached');
    expect(second).toEqual(first);
    expect(ghCallCount()).toBe(2); // cached — no new gh calls
  });

  it('serves getSummary from cache within the TTL without re-running git', async () => {
    mockHealthyRepo();

    const first = await gitPanelService.getSummary('/repo-summary-cached');
    expect(first).toMatchObject({ isRepository: true, branch: 'main', additions: 1, deletions: 1 });
    const callsAfterFirst = gitCallCount();
    expect(callsAfterFirst).toBeGreaterThan(0);

    const second = await gitPanelService.getSummary('/repo-summary-cached');
    expect(second).toEqual(first);
    expect(gitCallCount()).toBe(callsAfterFirst);
  });

  it('invalidates the summary cache after a successful commit', async () => {
    mockHealthyRepo();

    await gitPanelService.getSummary('/repo-commit-invalidates');
    const callsAfterSummary = gitCallCount();

    await expect(gitPanelService.commit('/repo-commit-invalidates', 'msg')).resolves.toMatchObject({
      ok: true,
    });
    const callsAfterCommit = gitCallCount();

    await gitPanelService.getSummary('/repo-commit-invalidates');
    expect(gitCallCount()).toBeGreaterThan(callsAfterSummary);
    expect(gitCallCount()).toBeGreaterThan(callsAfterCommit);
  });

  it('invalidates the shipInfo cache after a successful createPr', async () => {
    mockCommand((cmd, args) => {
      if (cmd === 'gh') {
        if (args[0] === 'auth') return ok('authenticated');
        if (args[0] === 'pr' && args[1] === 'view') {
          return ok(
            JSON.stringify({ url: 'https://github.com/acme/tool/pull/7', state: 'OPEN', number: 7 })
          );
        }
        return ok('https://github.com/acme/tool/pull/9\n');
      }
      if (args.includes('@{u}')) return fail();
      if (args.includes('rev-parse')) return ok('feat/x\n');
      return ok();
    });

    await gitPanelService.shipInfo('/repo-pr-invalidates');
    expect(ghCallCount()).toBe(2);

    await expect(gitPanelService.createPr('/repo-pr-invalidates')).resolves.toMatchObject({
      ok: true,
    });

    await gitPanelService.shipInfo('/repo-pr-invalidates');
    expect(ghCallCount()).toBe(5); // cached → invalidated → auth + view again + createPr's create
  });

  it('keeps the cache intact when a write op fails', async () => {
    mockHealthyRepo();

    await gitPanelService.getSummary('/repo-failed-commit');
    const callsAfterSummary = gitCallCount();

    mockCommand(() => fail());
    await expect(gitPanelService.commit('/repo-failed-commit', 'msg')).resolves.toMatchObject({
      ok: false,
    });

    // The failed write must not have dropped the warmed summary: the value is
    // still served from cache (the mock now fails every git call) and the only
    // extra git call is the failed commit's own.
    const summary = await gitPanelService.getSummary('/repo-failed-commit');
    expect(summary.isRepository).toBe(true);
    expect(gitCallCount()).toBe(callsAfterSummary + 1);
  });
});
