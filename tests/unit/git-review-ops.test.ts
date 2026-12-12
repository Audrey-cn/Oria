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
  ghEnvironment,
  inboxSectionsForView,
  normalizePrQueryInput,
  parsePrChecksPayload,
  parsePrInboxPayload,
  parsePrInboxResponse,
  parsePrListResponse,
  prPayload,
  prInboxDocument,
  prQueryFor,
  prInboxSearchQuery,
  reviewCreatePr,
  reviewPrInbox,
  reviewPrList,
  reviewRevert,
  reviewRevParse,
  reviewShipInfo,
  type CommandRunner,
} from '@electron/modules/git-panel/git-review-ops';
import { gitPanelService } from '@electron/modules/git-panel/service';

type FakeResult = { ok: boolean; stdout: string };

function fakeRunner(handler: (command: string, args: string[]) => FakeResult): CommandRunner {
  return async (command, args) => handler(command, args);
}

function ok(stdout = ''): FakeResult {
  return { ok: true, stdout };
}

function fail(): FakeResult {
  return { ok: false, stdout: '' };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('ghEnvironment', () => {
  it('augments PATH with the common GUI-launched gh locations', () => {
    const env = ghEnvironment({ PATH: '/usr/bin', HOME: '/Users/example' }, '/Users/example');

    expect(env.PATH).toBe(
      [
        '/opt/homebrew/bin',
        '/usr/local/bin',
        '/usr/bin',
        '/Users/example/.local/bin',
        '/usr/bin',
      ].join(':')
    );
  });
});

describe('prQueryFor', () => {
  it('emits branch aliases and number aliases with JSON-encoded values', () => {
    const query = prQueryFor('acme', 'tool', ['main', 'feat/x'], [42]);

    expect(query).toContain('repository(owner: "acme", name: "tool")');
    expect(query).toContain('b0: pullRequests(headRefName: "main"');
    expect(query).toContain('b1: pullRequests(headRefName: "feat/x"');
    expect(query).toContain('n0: pullRequest(number: 42)');
    expect(query).toContain('isCrossRepository');
  });
});

describe('prPayload', () => {
  it('maps GraphQL PR fields to the official response shape', () => {
    expect(
      prPayload({
        headRefName: 'feat/x',
        isDraft: true,
        number: 7,
        state: 'OPEN',
        title: 'Add x',
        url: 'https://example.test/pull/7',
      })
    ).toEqual({
      branch: 'feat/x',
      draft: true,
      number: 7,
      state: 'open',
      title: 'Add x',
      url: 'https://example.test/pull/7',
    });
  });

  it('is defensive about missing fields', () => {
    expect(prPayload(undefined)).toEqual({
      branch: '',
      draft: false,
      number: 0,
      state: '',
      title: '',
      url: '',
    });
  });
});

describe('normalizePrQueryInput', () => {
  it('deduplicates branches and numbers and drops empties', () => {
    expect(normalizePrQueryInput(['main', '', 'main', 'feat'], ['1', '1', '2'])).toEqual({
      branches: ['main', 'feat'],
      numbers: [1, 2],
    });
  });

  it('caps both lists at the official 300-entry budget', () => {
    const branches = Array.from({ length: 400 }, (_, index) => `branch-${index}`);
    const numbers = Array.from({ length: 400 }, (_, index) => index + 1);

    const normalized = normalizePrQueryInput(branches, numbers);

    expect(normalized.branches).toHaveLength(300);
    expect(normalized.numbers).toHaveLength(300);
  });
});

describe('parsePrListResponse', () => {
  it('collects branch results and number results, filtering cross-repo PRs', () => {
    const stdout = JSON.stringify({
      data: {
        repository: {
          b0: {
            nodes: [
              {
                number: 5,
                state: 'OPEN',
                isDraft: false,
                isCrossRepository: false,
                title: 'Mine',
                url: 'https://example.test/pull/5',
                headRefName: 'feat',
              },
              {
                number: 6,
                state: 'OPEN',
                isDraft: true,
                isCrossRepository: true,
                title: 'Fork',
                url: 'https://example.test/pull/6',
                headRefName: 'feat',
              },
            ],
          },
          n0: {
            number: 9,
            state: 'MERGED',
            isDraft: false,
            isCrossRepository: false,
            title: 'Old',
            url: 'https://example.test/pull/9',
            headRefName: 'old',
          },
        },
      },
    });

    expect(parsePrListResponse(stdout)).toEqual([
      {
        branch: 'feat',
        draft: false,
        number: 5,
        state: 'open',
        title: 'Mine',
        url: 'https://example.test/pull/5',
      },
      {
        branch: 'old',
        draft: false,
        number: 9,
        state: 'merged',
        title: 'Old',
        url: 'https://example.test/pull/9',
      },
    ]);
  });

  it('returns an empty list on malformed output', () => {
    expect(parsePrListResponse('not json')).toEqual([]);
    expect(parsePrListResponse('{"data":{}}')).toEqual([]);
  });
});

describe('reviewRevParse', () => {
  it('resolves a ref and trims the sha', async () => {
    const runner = fakeRunner((command, args) => {
      expect(command).toBe('git');
      expect(args).toEqual(['-C', '/repo', 'rev-parse', 'v1.0']);
      return ok('abc123\n');
    });

    expect(await reviewRevParse('/repo', 'v1.0', runner)).toBe('abc123');
  });

  it('defaults to HEAD and returns null when git fails', async () => {
    const calls: string[][] = [];
    const runner = fakeRunner((_command, args) => {
      calls.push(args);
      return fail();
    });

    expect(await reviewRevParse('/repo', undefined, runner)).toBeNull();
    expect(calls[0]).toEqual(['-C', '/repo', 'rev-parse', 'HEAD']);
  });
});

describe('reviewRevert', () => {
  it('restores a tracked file and verifies its clean status', async () => {
    let reads = 0;
    const runner = fakeRunner((_command, args) => {
      if (args.includes('status')) return ok(reads++ === 0 ? ' M src/app.ts\0' : '');
      return ok();
    });
    await expect(reviewRevert('/repo', 'src/app.ts', runner)).resolves.toEqual({ ok: true });
  });

  it('fails when restoring tracked changes fails even though clean could succeed', async () => {
    const runner = fakeRunner((_command, args) => {
      if (args.includes('status')) return ok(' M src/app.ts\0');
      return args.includes('restore') ? fail() : ok();
    });
    await expect(reviewRevert('/repo', 'src/app.ts', runner)).resolves.toMatchObject({ ok: false });
  });

  it('removes an untracked file and verifies its clean status', async () => {
    let reads = 0;
    const runner = fakeRunner((_command, args) => {
      if (args.includes('status')) return ok(reads++ === 0 ? '?? new.txt\0' : '');
      return args.includes('clean') ? ok() : fail();
    });
    await expect(reviewRevert('/repo', 'new.txt', runner)).resolves.toEqual({ ok: true });
  });

  it('fails closed when neither git command can run', async () => {
    const result = await reviewRevert(
      '/repo',
      null,
      fakeRunner(() => fail())
    );

    expect(result).toEqual({
      ok: false,
      error: 'Revert failed: git could not restore the file.',
    });
  });
});

describe('reviewShipInfo', () => {
  it('reports gh as not ready when auth fails (missing/unauthenticated)', async () => {
    const runner = fakeRunner((command, args) => {
      expect(command).toBe('gh');
      expect(args[0]).toBe('auth');
      return fail();
    });

    await expect(reviewShipInfo('/repo', runner)).resolves.toEqual({
      ghReady: false,
      pr: null,
    });
  });

  it('treats a missing PR for the branch as ready with no pr', async () => {
    const runner = fakeRunner((_command, args) => (args[0] === 'auth' ? ok() : fail()));

    await expect(reviewShipInfo('/repo', runner)).resolves.toEqual({
      ghReady: true,
      pr: null,
    });
  });

  it('returns the existing PR shape', async () => {
    const runner = fakeRunner((_command, args) =>
      args[0] === 'auth'
        ? ok('authenticated')
        : ok(JSON.stringify({ url: 'https://example.test/pull/3', state: 'OPEN', number: 3 }))
    );

    await expect(reviewShipInfo('/repo', runner)).resolves.toEqual({
      ghReady: true,
      pr: {
        url: 'https://example.test/pull/3',
        state: 'OPEN',
        number: 3,
        checks: [],
        mergeable: null,
        commentCount: 0,
        comments: [],
      },
    });
  });

  it('ignores malformed pr view output', async () => {
    const runner = fakeRunner((_command, args) => (args[0] === 'auth' ? ok() : ok('not json')));

    await expect(reviewShipInfo('/repo', runner)).resolves.toEqual({
      ghReady: true,
      pr: null,
    });
  });
});

describe('parsePrChecksPayload', () => {
  it('collapses the statusCheckRollup check-run/status-context union into six states', () => {
    const payload = parsePrChecksPayload(
      JSON.stringify({
        url: 'https://github.com/o/r/pull/5',
        state: 'OPEN',
        number: 5,
        mergeable: 'CONFLICTING',
        statusCheckRollup: [
          {
            name: 'build',
            status: 'COMPLETED',
            conclusion: 'SUCCESS',
            workflowName: 'CI',
            detailsUrl: 'https://github.com/o/r/actions/runs/1',
          },
          { name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE' },
          { context: 'deploy', status: 'IN_PROGRESS' },
          { name: 'docs', status: 'COMPLETED', conclusion: 'SKIPPED', workflowName: 'Docs' },
          { context: 'tests', status: 'NEUTRAL' },
          { name: 'mystery', status: 'COMPLETED', conclusion: 'ACTION_REQUIRED' },
          { name: '', status: 'COMPLETED', conclusion: 'SUCCESS' },
        ],
        comments: [
          {
            id: 'c1',
            body: 'lgtm',
            author: { login: 'octocat' },
            url: 'https://github.com/o/r/pull/5#discussion1',
          },
          { databaseId: 'c2', body: 'nit', author: {} },
        ],
      })
    );

    expect(payload).toEqual({
      url: 'https://github.com/o/r/pull/5',
      state: 'OPEN',
      number: 5,
      checks: [
        {
          name: 'build',
          workflow: 'CI',
          status: 'success',
          detailsUrl: 'https://github.com/o/r/actions/runs/1',
        },
        { name: 'lint', status: 'failure' },
        { name: 'deploy', status: 'pending' },
        { name: 'docs', workflow: 'Docs', status: 'skipped' },
        { name: 'tests', status: 'neutral' },
        { name: 'mystery', status: 'failure' },
      ],
      mergeable: 'CONFLICTING',
      commentCount: 2,
      comments: [
        {
          id: 'c1',
          author: 'octocat',
          body: 'lgtm',
          url: 'https://github.com/o/r/pull/5#discussion1',
        },
        { id: 'c2', author: '', body: 'nit' },
      ],
    });
  });

  it('maps queued/requested and completed-unknown states to pending/unknown', () => {
    const payload = parsePrChecksPayload(
      JSON.stringify({
        statusCheckRollup: [
          { context: 'a', status: 'QUEUED' },
          { context: 'b', status: 'REQUESTED' },
          { context: 'c', status: 'COMPLETED', conclusion: 'STALE' },
          { context: 'd', status: 'SUCCESS' },
          { context: 'e', status: 'ERROR' },
        ],
      })
    );
    expect(payload.checks?.map((row) => [row.name, row.status])).toEqual([
      ['a', 'pending'],
      ['b', 'pending'],
      ['c', 'unknown'],
      ['d', 'success'],
      ['e', 'failure'],
    ]);
  });

  it('treats an empty or missing rollup as zero checks (no CI checks state)', () => {
    expect(parsePrChecksPayload(JSON.stringify({ url: 'u', state: 'OPEN', number: 1 }))).toEqual({
      url: 'u',
      state: 'OPEN',
      number: 1,
      checks: [],
      mergeable: null,
      commentCount: 0,
      comments: [],
    });
    expect(parsePrChecksPayload(JSON.stringify({ statusCheckRollup: [] }))).toMatchObject({
      checks: [],
    });
  });

  it('fails closed to an unavailable-shaped pr on malformed json', () => {
    expect(parsePrChecksPayload('not json')).toEqual({
      url: '',
      state: '',
      number: 0,
      checks: null,
      mergeable: null,
      commentCount: 0,
      comments: [],
    });
  });
});

describe('reviewPrList', () => {
  it('fails closed with no gh calls when there is nothing to ask about', async () => {
    const calls: string[][] = [];
    const runner = fakeRunner((_command, args) => {
      calls.push(args);
      return ok();
    });

    await expect(reviewPrList('/repo', [], [], runner)).resolves.toEqual({
      ghReady: false,
      prs: [],
    });
    expect(calls).toEqual([]);
  });

  it('fails closed when gh cannot resolve the repo owner', async () => {
    const runner = fakeRunner(() => fail());

    await expect(reviewPrList('/repo', ['main'], [1], runner)).resolves.toEqual({
      ghReady: false,
      prs: [],
    });
  });

  it('queries by branch and number and accumulates results across chunks', async () => {
    const branches = Array.from({ length: 51 }, (_, index) => `branch-${index}`);
    const graphqlCalls: string[] = [];
    let graphqlCount = 0;
    const runner = fakeRunner((command, args) => {
      if (command === 'gh' && args[0] === 'repo') {
        return ok('acme/tool\n');
      }
      if (command === 'gh' && args[0] === 'api') {
        graphqlCalls.push(args.join(' '));
        graphqlCount += 1;
        if (graphqlCount > 1) {
          return ok(JSON.stringify({ data: { repository: {} } }));
        }
        return ok(
          JSON.stringify({
            data: {
              repository: {
                b0: {
                  nodes: [
                    {
                      number: 1,
                      state: 'OPEN',
                      isDraft: false,
                      isCrossRepository: false,
                      title: 'One',
                      url: 'https://example.test/pull/1',
                      headRefName: 'branch-0',
                    },
                  ],
                },
              },
            },
          })
        );
      }
      return fail();
    });

    const result = await reviewPrList('/repo', branches, [7], runner);

    expect(result.ghReady).toBe(true);
    expect(result.prs).toHaveLength(1);
    expect(graphqlCalls).toHaveLength(3);
    expect(graphqlCalls[0]).toContain('b0:');
    expect(graphqlCalls[0]).toContain('b49:');
    expect(graphqlCalls[1]).toContain('b0:');
    expect(graphqlCalls[2]).toContain('n0:');
  });
});

describe('reviewCreatePr', () => {
  it('pushes with upstream on first push and returns the PR url', async () => {
    const commands: string[][] = [];
    const runner = fakeRunner((command, args) => {
      commands.push([command, ...args]);
      if (command === 'gh') {
        return ok('https://github.com/acme/tool/pull/9\n');
      }
      if (args.includes('@{u}')) {
        return fail();
      }
      if (args.includes('rev-parse')) {
        return ok('feat/x\n');
      }
      if (args.includes('push')) {
        return ok();
      }
      return fail();
    });

    await expect(reviewCreatePr('/repo', {}, runner)).resolves.toEqual({
      ok: true,
      url: 'https://github.com/acme/tool/pull/9',
    });
    expect(commands).toContainEqual(['git', '-C', '/repo', 'push', '-u', 'origin', 'feat/x']);
    expect(commands).toContainEqual(['gh', 'pr', 'create', '--fill']);
  });

  it('builds gh args from title/body/draft options', async () => {
    const commands: string[][] = [];
    const runner = fakeRunner((command, args) => {
      commands.push([command, ...args]);
      if (command === 'gh') {
        return ok('https://github.com/acme/tool/pull/9\n');
      }
      if (args.includes('@{u}')) {
        return fail();
      }
      if (args.includes('rev-parse')) {
        return ok('feat/x\n');
      }
      if (args.includes('push')) {
        return ok();
      }
      return fail();
    });

    await expect(
      reviewCreatePr('/repo', { title: 'Add X', body: 'Closes #1', draft: true }, runner)
    ).resolves.toEqual({ ok: true, url: 'https://github.com/acme/tool/pull/9' });
    expect(commands).toContainEqual([
      'gh',
      'pr',
      'create',
      '--title',
      'Add X',
      '--body',
      'Closes #1',
      '--draft',
    ]);
  });

  it('keeps --fill to generate the body when only a title is given', async () => {
    const commands: string[][] = [];
    const runner = fakeRunner((command, args) => {
      commands.push([command, ...args]);
      if (command === 'gh') {
        return ok('https://github.com/acme/tool/pull/9\n');
      }
      if (args.includes('@{u}')) {
        return fail();
      }
      if (args.includes('rev-parse')) {
        return ok('feat/x\n');
      }
      if (args.includes('push')) {
        return ok();
      }
      return fail();
    });

    await expect(reviewCreatePr('/repo', { title: 'Add X' }, runner)).resolves.toEqual({
      ok: true,
      url: 'https://github.com/acme/tool/pull/9',
    });
    expect(commands).toContainEqual(['gh', 'pr', 'create', '--title', 'Add X', '--fill']);
  });

  it('omits --fill when an explicit body is provided', async () => {
    const commands: string[][] = [];
    const runner = fakeRunner((command, args) => {
      commands.push([command, ...args]);
      if (command === 'gh') {
        return ok('https://github.com/acme/tool/pull/9\n');
      }
      if (args.includes('@{u}')) {
        return fail();
      }
      if (args.includes('rev-parse')) {
        return ok('feat/x\n');
      }
      if (args.includes('push')) {
        return ok();
      }
      return fail();
    });

    await expect(
      reviewCreatePr('/repo', { body: 'Context only', draft: true }, runner)
    ).resolves.toEqual({ ok: true, url: 'https://github.com/acme/tool/pull/9' });
    expect(commands).toContainEqual(['gh', 'pr', 'create', '--body', 'Context only', '--draft']);
  });

  it('fails closed with the official message when gh create fails', async () => {
    const runner = fakeRunner((command, _args) => {
      if (command === 'gh') {
        return fail();
      }
      return ok();
    });

    await expect(reviewCreatePr('/repo', {}, runner)).resolves.toEqual({
      ok: false,
      error: 'gh pr create failed (is gh installed and authenticated?)',
    });
  });
});

describe('gitPanelService fail-closed', () => {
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

  it('revParse returns null when git fails', async () => {
    mockCommand(() => ({ ok: false, stdout: '' }));

    await expect(gitPanelService.revParse('/repo')).resolves.toBeNull();
  });

  it('shipInfo reports ghReady false when gh is missing', async () => {
    mockCommand(() => ({ ok: false, stdout: '' }));

    await expect(gitPanelService.shipInfo('/repo')).resolves.toEqual({
      ghReady: false,
      pr: null,
    });
  });

  it('prList reports ghReady false without a GitHub remote', async () => {
    mockCommand(() => ({ ok: false, stdout: '' }));

    await expect(gitPanelService.prList('/repo', ['main'])).resolves.toEqual({
      ghReady: false,
      prs: [],
    });
  });

  it('createPr fails closed when gh create fails', async () => {
    mockCommand((cmd, _args) =>
      cmd === 'gh' ? { ok: false, stdout: '' } : { ok: true, stdout: '' }
    );

    await expect(gitPanelService.createPr('/repo')).resolves.toEqual({
      ok: false,
      error: 'gh pr create failed (is gh installed and authenticated?)',
    });
  });

  it('revert fails closed when both git restore commands fail', async () => {
    mockCommand(() => ({ ok: false, stdout: '' }));

    await expect(gitPanelService.revert('/repo')).resolves.toEqual({
      ok: false,
      error: 'Revert failed: git could not restore the file.',
    });
  });
});

describe('inboxSectionsForView', () => {
  it('maps each view to the Codex section order', () => {
    expect(inboxSectionsForView('reviewing')).toEqual([
      'userReviewRequested',
      'teamReviewRequested',
    ]);
    expect(inboxSectionsForView('authored')).toEqual(['authored']);
    expect(inboxSectionsForView('all')).toEqual([
      'userReviewRequested',
      'teamReviewRequested',
      'reviewed',
      'authored',
    ]);
  });
});

describe('prInboxSearchQuery', () => {
  it('emits the section qualifier base', () => {
    expect(prInboxSearchQuery('userReviewRequested', { view: 'all' })).toBe(
      'is:pr review-requested:@me'
    );
    expect(prInboxSearchQuery('teamReviewRequested', { view: 'all' })).toBe(
      'is:pr team-review-requested:@me'
    );
    expect(prInboxSearchQuery('reviewed', { view: 'all' })).toBe('is:pr reviewed-by:@me');
    expect(prInboxSearchQuery('authored', { view: 'all' })).toBe('is:pr author:@me');
    expect(prInboxSearchQuery('results', { view: 'all' })).toBe('is:pr');
  });

  it('maps lifecycle filters to GitHub state qualifiers', () => {
    expect(prInboxSearchQuery('userReviewRequested', { view: 'all', state: 'OPEN' })).toBe(
      'is:pr review-requested:@me state:open'
    );
    expect(prInboxSearchQuery('userReviewRequested', { view: 'all', state: 'MERGED' })).toBe(
      'is:pr review-requested:@me is:merged'
    );
    expect(prInboxSearchQuery('userReviewRequested', { view: 'all', state: 'CLOSED' })).toBe(
      'is:pr review-requested:@me state:closed'
    );
    expect(prInboxSearchQuery('userReviewRequested', { view: 'all', state: 'ALL' })).toBe(
      'is:pr review-requested:@me'
    );
  });

  it('appends repository scope and trimmed free text', () => {
    expect(
      prInboxSearchQuery('reviewed', { view: 'all', repo: 'owner/name', query: '  label:bug  ' })
    ).toBe('is:pr reviewed-by:@me repo:owner/name label:bug');
  });
});

const PR_INBOX_NODE = {
  number: 42,
  title: 'Fix the thing',
  url: 'https://github.com/o/r/pull/42',
  state: 'OPEN',
  isDraft: true,
  isCrossRepository: false,
  headRefName: 'fix/thing',
  updatedAt: '2026-08-01T00:00:00Z',
  additions: 10,
  deletions: 2,
  mergeable: 'MERGEABLE',
  reviewDecision: 'APPROVED',
  author: { login: 'octocat', avatarUrl: 'https://avatars.example/a.png' },
  repository: { owner: { login: 'o' }, name: 'r' },
};

function graphqlFixture(args: string[]): FakeResult {
  if (!args.includes('graphql')) return fail();
  return ok(JSON.stringify({ data: { search: { nodes: [PR_INBOX_NODE] } } }));
}

describe('parsePrInboxResponse', () => {
  it('parses nested author/repository fields and diffstats', () => {
    const rows = parsePrInboxResponse(
      JSON.stringify({ data: { search: { nodes: [PR_INBOX_NODE] } } })
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      number: 42,
      title: 'Fix the thing',
      url: 'https://github.com/o/r/pull/42',
      state: 'OPEN',
      isDraft: true,
      isCrossRepository: false,
      headRefName: 'fix/thing',
      updatedAt: '2026-08-01T00:00:00Z',
      additions: 10,
      deletions: 2,
      mergeable: 'MERGEABLE',
      reviewDecision: 'APPROVED',
      author: { login: 'octocat', avatarUrl: 'https://avatars.example/a.png' },
      repository: { owner: 'o', name: 'r' },
    });
  });

  it('keeps merged/closed states and defaults unknown states to open', () => {
    const rows = parsePrInboxResponse(
      JSON.stringify({
        data: {
          search: {
            nodes: [
              { ...PR_INBOX_NODE, number: 1, state: 'MERGED' },
              { ...PR_INBOX_NODE, number: 2, state: 'CLOSED' },
              { ...PR_INBOX_NODE, number: 3, state: 'SOMETHING_ELSE' },
            ],
          },
        },
      })
    );
    expect(rows.map((row) => row.state)).toEqual(['MERGED', 'CLOSED', 'OPEN']);
  });

  it('returns an empty list on malformed output', () => {
    expect(parsePrInboxResponse('not json')).toEqual([]);
    expect(parsePrInboxResponse(JSON.stringify({ data: { search: null } }))).toEqual([]);
  });
});

describe('parsePrInboxPayload', () => {
  it('parses rows together with pageInfo', () => {
    const payload = parsePrInboxPayload(
      JSON.stringify({
        data: {
          search: {
            nodes: [PR_INBOX_NODE],
            pageInfo: { hasNextPage: true, endCursor: 'CURSOR_1' },
          },
        },
      })
    );
    expect(payload.rows).toHaveLength(1);
    expect(payload.pageInfo).toEqual({ hasNextPage: true, endCursor: 'CURSOR_1' });
  });

  it('defaults pageInfo on malformed or missing search data', () => {
    expect(parsePrInboxPayload('not json').pageInfo).toEqual({
      hasNextPage: false,
      endCursor: null,
    });
    expect(
      parsePrInboxPayload(JSON.stringify({ data: { search: { nodes: [] } } })).pageInfo
    ).toEqual({ hasNextPage: false, endCursor: null });
  });
});

describe('prInboxDocument', () => {
  it('declares the after cursor variable for pagination', () => {
    const document = prInboxDocument();
    expect(document).toContain('query($q: String!, $after: String)');
    expect(document).toContain('after: $after');
  });
});

describe('reviewPrInbox', () => {
  it('reports missing when gh --version fails and makes no further calls', async () => {
    const calls: string[][] = [];
    const runner = fakeRunner((_cmd, args) => {
      calls.push(args);
      return fail();
    });
    await expect(reviewPrInbox({ view: 'all' }, runner)).resolves.toEqual({
      status: 'missing',
      login: null,
      sections: {},
    });
    expect(calls).toEqual([['--version']]);
  });

  it('reports unavailable when gh api user fails', async () => {
    const runner = fakeRunner((_cmd, args) =>
      args[0] === '--version' ? ok('gh version 2.0.0') : fail()
    );
    await expect(reviewPrInbox({ view: 'all' }, runner)).resolves.toEqual({
      status: 'unavailable',
      login: null,
      sections: {},
    });
  });

  it('loads every section of the view and reports ready', async () => {
    const graphqlQueries: string[] = [];
    const runner = fakeRunner((_cmd, args) => {
      if (args[0] === '--version') return ok('gh version 2.0.0');
      if (args[1] === 'user') return ok('octocat');
      if (args.includes('graphql')) {
        const q = args.find((arg) => arg.startsWith('q='));
        if (q) graphqlQueries.push(q);
        return graphqlFixture(args);
      }
      return fail();
    });

    const result = await reviewPrInbox({ view: 'all' }, runner);
    expect(result.status).toBe('ready');
    expect(result.login).toBe('octocat');
    expect(Object.keys(result.sections)).toEqual([
      'userReviewRequested',
      'teamReviewRequested',
      'reviewed',
      'authored',
    ]);
    expect(graphqlQueries).toEqual([
      'q=is:pr review-requested:@me',
      'q=is:pr team-review-requested:@me',
      'q=is:pr reviewed-by:@me',
      'q=is:pr author:@me',
    ]);
  });

  it('appends the results section when a query is present', async () => {
    const graphqlQueries: string[] = [];
    const runner = fakeRunner((_cmd, args) => {
      if (args[0] === '--version') return ok('gh version 2.0.0');
      if (args[1] === 'user') return ok('octocat');
      if (args.includes('graphql')) {
        const q = args.find((arg) => arg.startsWith('q='));
        if (q) graphqlQueries.push(q);
        return graphqlFixture(args);
      }
      return fail();
    });

    const result = await reviewPrInbox({ view: 'all', query: 'label:bug' }, runner);
    expect(result.status).toBe('ready');
    expect(Object.keys(result.sections)).toContain('results');
    expect(graphqlQueries.at(-1)).toBe('q=is:pr label:bug');
  });

  it('reports partial with unavailableSections when one section fails', async () => {
    const runner = fakeRunner((_cmd, args) => {
      if (args[0] === '--version') return ok('gh version 2.0.0');
      if (args[1] === 'user') return ok('octocat');
      if (args.includes('q=is:pr reviewed-by:@me')) return fail();
      if (args.includes('graphql')) return graphqlFixture(args);
      return fail();
    });

    const result = await reviewPrInbox({ view: 'all' }, runner);
    expect(result.status).toBe('partial');
    expect(result.login).toBe('octocat');
    expect(result.unavailableSections).toEqual(['reviewed']);
    expect(Object.keys(result.sections)).toEqual([
      'userReviewRequested',
      'teamReviewRequested',
      'authored',
    ]);
  });

  it('reports error when every section query fails', async () => {
    const runner = fakeRunner((_cmd, args) => {
      if (args[0] === '--version') return ok('gh version 2.0.0');
      if (args[1] === 'user') return ok('octocat');
      return fail();
    });

    const result = await reviewPrInbox({ view: 'reviewing' }, runner);
    expect(result.status).toBe('error');
    expect(result.unavailableSections).toEqual(['userReviewRequested', 'teamReviewRequested']);
    expect(result.sections).toEqual({});
  });

  it('passes the after cursor per section and reports pageInfo', async () => {
    const afterArgs: string[] = [];
    const runner = fakeRunner((_cmd, args) => {
      if (args[0] === '--version') return ok('gh version 2.0.0');
      if (args[1] === 'user') return ok('octocat');
      if (args.includes('graphql')) {
        const after = args.find((arg) => arg.startsWith('after='));
        if (after) afterArgs.push(after);
        return ok(
          JSON.stringify({
            data: {
              search: {
                nodes: [PR_INBOX_NODE],
                pageInfo: { hasNextPage: true, endCursor: 'NEXT_CURSOR' },
              },
            },
          })
        );
      }
      return fail();
    });

    const result = await reviewPrInbox(
      { view: 'reviewing', after: { userReviewRequested: 'CURSOR_A' } },
      runner
    );
    // Only the section with a cursor gets the arg.
    expect(afterArgs).toEqual(['after=CURSOR_A']);
    expect(result.pageInfo).toEqual({
      userReviewRequested: { hasNextPage: true, endCursor: 'NEXT_CURSOR' },
      teamReviewRequested: { hasNextPage: true, endCursor: 'NEXT_CURSOR' },
    });
  });
});
