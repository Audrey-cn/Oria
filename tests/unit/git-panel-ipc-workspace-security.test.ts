import { beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  isSessionAuthorized: vi.fn(() => true),
  boundWorkspaceRoot: null as string | null,
  oriaCoreCwd: null as string | null,
  release: vi.fn(),
  acquire: vi.fn(async () => ({
    workspace: {
      sessionId: 'task-1',
      workspaceKind: 'project' as const,
      workspaceRoot: '/authoritative/worktree',
    },
    release: harness.release,
  })),
  getSummary: vi.fn(async () => ({
    isRepository: true,
    branch: 'main',
    defaultBranch: 'main',
    originUrl: null,
    compareUrl: null,
    fileCount: 0,
    stagedFileCount: 0,
    additions: 0,
    deletions: 0,
  })),
  getStatus: vi.fn(async () => ({ branch: 'main', changedFiles: [], stagedFiles: [] })),
  commit: vi.fn(async () => ({ ok: true })),
  push: vi.fn(async () => ({ ok: true })),
  scanRepos: vi.fn(async () => []),
  revert: vi.fn(async () => ({ ok: true })),
  revParse: vi.fn(async () => 'abc123'),
  shipInfo: vi.fn(async () => ({ ghReady: false, pr: null })),
  prList: vi.fn(async () => ({ ghReady: false, prs: [] })),
  createPr: vi.fn(async () => ({ ok: true, url: 'https://example.test/pull/1' })),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      harness.handlers.set(channel, handler);
    }),
  },
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: { isSessionAuthorized: harness.isSessionAuthorized },
}));

vi.mock('@electron/modules/workspace-authority/default', () => ({
  getDefaultSessionWorkspaceAuthority: () => ({ acquireStartupLease: harness.acquire }),
}));

vi.mock('@electron/modules/workspace-fs/root-registry', () => ({
  resolveSessionWorkspaceRoot: vi.fn(() => harness.boundWorkspaceRoot),
}));

vi.mock('@electron/modules/oria-engine/session-cwd-resolver', () => ({
  resolveOriaCoreSessionCwd: vi.fn(() => harness.oriaCoreCwd),
}));

vi.mock('@electron/modules/git-panel/service', () => ({
  gitPanelService: {
    getSummary: harness.getSummary,
    getStatus: harness.getStatus,
    commit: harness.commit,
    push: harness.push,
    blame: vi.fn(),
    listBranches: vi.fn(),
    createBranch: vi.fn(),
    switchBranch: vi.fn(),
    stage: vi.fn(),
    unstage: vi.fn(),
    getDiff: vi.fn(),
    getDefaultBranch: vi.fn(),
    scanRepos: harness.scanRepos,
    revert: harness.revert,
    revParse: harness.revParse,
    shipInfo: harness.shipInfo,
    prList: harness.prList,
    createPr: harness.createPr,
  },
}));

import { registerGitPanelIpc } from '@electron/modules/git-panel/ipc';

const event = { sender: { id: 41, isDestroyed: () => false } };

describe('git panel IPC workspace boundary', () => {
  beforeEach(() => {
    harness.handlers.clear();
    vi.clearAllMocks();
    harness.boundWorkspaceRoot = null;
    harness.oriaCoreCwd = null;
    registerGitPanelIpc();
  });

  it('rejects legacy renderer-controlled roots', async () => {
    const result = await harness.handlers.get('git-panel:get-status')!(event, {
      sessionId: 'task-1',
      rootPath: '/forged',
    });

    expect(result).toMatchObject({ ok: false, code: 'git_panel_invalid_request' });
    expect(harness.acquire).not.toHaveBeenCalled();
    expect(harness.getStatus).not.toHaveBeenCalled();
  });

  it('uses the canonical leased workspace for reads', async () => {
    const result = await harness.handlers.get('git-panel:get-status')!(event, {
      sessionId: 'task-1',
    });

    expect(result).toEqual({ branch: 'main', changedFiles: [], stagedFiles: [] });
    expect(harness.getStatus).toHaveBeenCalledWith('/authoritative/worktree');
    expect(harness.release).toHaveBeenCalledOnce();
  });

  it('requires the same workspace lease when recent file history is requested', async () => {
    await harness.handlers.get('git-panel:get-status')!(event, {
      sessionId: 'task-1',
      includeRecent: true,
    });
    expect(harness.getStatus).toHaveBeenCalledWith('/authoritative/worktree', true);
    expect(harness.release).toHaveBeenCalledOnce();
  });

  it('leases the canonical workspace for the environment summary', async () => {
    const result = await harness.handlers.get('git-panel:get-summary')!(event, {
      sessionId: 'task-1',
    });

    expect(result).toMatchObject({ isRepository: true, branch: 'main' });
    expect(harness.getSummary).toHaveBeenCalledWith('/authoritative/worktree');
    expect(harness.release).toHaveBeenCalledOnce();
  });

  it('uses an activated Hermes workspace binding for the environment summary', async () => {
    harness.boundWorkspaceRoot = '/authoritative/oria-core-workspace';

    const result = await harness.handlers.get('git-panel:get-summary')!(event, {
      sessionId: 'oria-core-session-1',
    });

    expect(result).toMatchObject({ isRepository: true, branch: 'main' });
    expect(harness.getSummary).toHaveBeenCalledWith('/authoritative/oria-core-workspace');
    expect(harness.acquire).not.toHaveBeenCalled();
  });

  it('resolves the hermes session cwd before the legacy lease', async () => {
    harness.oriaCoreCwd = '/authoritative/hermes-cwd';

    const result = await harness.handlers.get('git-panel:get-summary')!(event, {
      sessionId: 'oria-core-session-projectless',
    });

    expect(result).toMatchObject({ isRepository: true, branch: 'main' });
    expect(harness.getSummary).toHaveBeenCalledWith('/authoritative/hermes-cwd');
    expect(harness.acquire).not.toHaveBeenCalled();
  });

  it('keeps the legacy lease for sessions the hermes runtime does not know', async () => {
    const result = await harness.handlers.get('git-panel:get-summary')!(event, {
      sessionId: 'task-1',
    });

    expect(result).toMatchObject({ isRepository: true, branch: 'main' });
    expect(harness.getSummary).toHaveBeenCalledWith('/authoritative/worktree');
    expect(harness.release).toHaveBeenCalledOnce();
  });

  it('rejects a foreign Hermes workspace binding before using it', async () => {
    harness.boundWorkspaceRoot = '/authoritative/oria-core-workspace';
    harness.isSessionAuthorized.mockReturnValueOnce(false);

    const result = await harness.handlers.get('git-panel:get-summary')!(event, {
      sessionId: 'oria-core-session-other',
    });

    expect(result).toMatchObject({ ok: false, code: 'git_panel_access_denied' });
    expect(harness.getSummary).not.toHaveBeenCalled();
    expect(harness.acquire).not.toHaveBeenCalled();
  });

  it('rejects foreign sessions before acquiring a lease', async () => {
    harness.isSessionAuthorized.mockReturnValueOnce(false);

    const result = await harness.handlers.get('git-panel:commit')!(event, {
      sessionId: 'task-other',
      message: 'unsafe',
    });

    expect(result).toMatchObject({ ok: false, code: 'git_panel_access_denied' });
    expect(harness.acquire).not.toHaveBeenCalled();
    expect(harness.commit).not.toHaveBeenCalled();
  });

  it('releases the lease after a failed mutation', async () => {
    harness.push.mockRejectedValueOnce(new Error('push failed'));

    const result = await harness.handlers.get('git-panel:push')!(event, {
      sessionId: 'task-1',
      remote: 'origin',
      branch: 'main',
    });

    expect(result).toMatchObject({ ok: false, code: 'git_panel_operation_failed' });
    expect(harness.push).toHaveBeenCalledWith('/authoritative/worktree', 'origin', 'main');
    expect(harness.release).toHaveBeenCalledOnce();
  });

  it('authorizes scan-repos by session without requiring a workspace lease', async () => {
    const result = await harness.handlers.get('git-panel:scan-repos')!(event, {
      sessionId: 'task-1',
      roots: ['/work'],
    });

    expect(result).toEqual([]);
    expect(harness.scanRepos).toHaveBeenCalledWith(['/work'], undefined);
    expect(harness.acquire).not.toHaveBeenCalled();
    expect(harness.release).not.toHaveBeenCalled();
  });

  it('rejects foreign sessions for scan-repos before scanning', async () => {
    harness.isSessionAuthorized.mockReturnValueOnce(false);

    const result = await harness.handlers.get('git-panel:scan-repos')!(event, {
      sessionId: 'task-other',
      roots: ['/work'],
    });

    expect(result).toMatchObject({ ok: false, code: 'git_panel_access_denied' });
    expect(harness.scanRepos).not.toHaveBeenCalled();
  });

  it('rejects invalid scan-repos request shapes before scanning', async () => {
    const result = await harness.handlers.get('git-panel:scan-repos')!(event, {
      sessionId: 'task-1',
      roots: 'forged',
    });

    expect(result).toMatchObject({ ok: false, code: 'git_panel_invalid_request' });
    expect(harness.scanRepos).not.toHaveBeenCalled();
  });

  it('reverts a workspace file through the canonical leased workspace', async () => {
    const result = await harness.handlers.get('git-panel:revert')!(event, {
      sessionId: 'task-1',
      filePath: 'src/app.ts',
    });

    expect(result).toEqual({ ok: true });
    expect(harness.revert).toHaveBeenCalledWith('/authoritative/worktree', 'src/app.ts');
    expect(harness.release).toHaveBeenCalledOnce();
  });

  it('rejects invalid revert request shapes before reverting', async () => {
    const result = await harness.handlers.get('git-panel:revert')!(event, {
      sessionId: 'task-1',
      filePath: 42,
    });

    expect(result).toMatchObject({ ok: false, code: 'git_panel_invalid_request' });
    expect(harness.revert).not.toHaveBeenCalled();
  });

  it('resolves refs through the canonical leased workspace', async () => {
    const result = await harness.handlers.get('git-panel:rev-parse')!(event, {
      sessionId: 'task-1',
      ref: 'origin/main',
    });

    expect(result).toBe('abc123');
    expect(harness.revParse).toHaveBeenCalledWith('/authoritative/worktree', 'origin/main');
  });

  it('rejects foreign sessions before acquiring a ship-info lease', async () => {
    harness.isSessionAuthorized.mockReturnValueOnce(false);

    const result = await harness.handlers.get('git-panel:ship-info')!(event, {
      sessionId: 'task-other',
    });

    expect(result).toMatchObject({ ok: false, code: 'git_panel_access_denied' });
    expect(harness.shipInfo).not.toHaveBeenCalled();
  });

  it('lists PRs for the canonical workspace branches and numbers', async () => {
    const result = await harness.handlers.get('git-panel:pr-list')!(event, {
      sessionId: 'task-1',
      branches: ['feat/x'],
      numbers: [7],
    });

    expect(result).toEqual({ ghReady: false, prs: [] });
    expect(harness.prList).toHaveBeenCalledWith('/authoritative/worktree', ['feat/x'], [7]);
  });

  it('rejects invalid pr-list request shapes before listing', async () => {
    const result = await harness.handlers.get('git-panel:pr-list')!(event, {
      sessionId: 'task-1',
      numbers: ['7'],
    });

    expect(result).toMatchObject({ ok: false, code: 'git_panel_invalid_request' });
    expect(harness.prList).not.toHaveBeenCalled();
  });

  it('creates a PR through the canonical leased workspace', async () => {
    const result = await harness.handlers.get('git-panel:create-pr')!(event, {
      sessionId: 'task-1',
    });

    expect(result).toEqual({ ok: true, url: 'https://example.test/pull/1' });
    expect(harness.createPr).toHaveBeenCalledWith(
      '/authoritative/worktree',
      undefined,
      undefined,
      undefined
    );
    expect(harness.release).toHaveBeenCalledOnce();
  });
});
