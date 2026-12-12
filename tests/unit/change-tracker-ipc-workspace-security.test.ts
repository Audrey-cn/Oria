import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  isSessionAuthorized: vi.fn(() => true),
  releaseWorkspaceLease: vi.fn(),
  acquireWorkspaceLease: vi.fn(async () => ({
    workspace: {
      sessionId: 'task-owned',
      workspaceKind: 'project' as const,
      workspaceRoot: '/authoritative/worktree',
    },
    release: harness.releaseWorkspaceLease,
  })),
  getFileDiff: vi.fn(async () => ({ ok: true, content: 'diff' })),
  revertFile: vi.fn(async () => ({ ok: true, action: 'revert' })),
  getChangesState: vi.fn(async () => null),
  restoreCheckpoint: vi.fn(async () => ({ restored: true })),
}));

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/tmp/newcc-change-tracker-test') },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      harness.handlers.set(channel, handler);
    }),
  },
}));

vi.mock('@electron/modules/change-tracker/service', () => ({
  changeTrackerService: {
    getFileDiff: harness.getFileDiff,
    revertFile: harness.revertFile,
    getChangesState: harness.getChangesState,
  },
}));

vi.mock('@electron/modules/change-tracker/persistence', () => ({
  setChangeTrackerMetadataDir: vi.fn(),
}));

vi.mock('@electron/modules/change-tracker/checkpoint-manager', () => ({
  createCheckpoint: vi.fn(),
  listCheckpoints: vi.fn(),
  restoreCheckpoint: harness.restoreCheckpoint,
  deleteCheckpoint: vi.fn(),
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: {
    isSessionAuthorized: harness.isSessionAuthorized,
  },
}));

vi.mock('@electron/modules/workspace-authority/default', () => ({
  getDefaultSessionWorkspaceAuthority: () => ({
    acquireStartupLease: harness.acquireWorkspaceLease,
  }),
}));

import { registerChangeTrackerIpc } from '@electron/modules/change-tracker/ipc';
import {
  bindSessionWorkspaceRoot,
  releaseWorkspaceRoots,
} from '@electron/modules/workspace-fs/root-registry';
import { registerOriaCoreSessionCwdResolver } from '@electron/modules/oria-engine/session-cwd-resolver';

const sender = { id: 41, isDestroyed: () => false };
const event = { sender };

const fixtureDirectories: string[] = [];

function tempRealDir(prefix: string): string {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  fixtureDirectories.push(directory);
  return directory;
}

afterEach(() => {
  for (const directory of fixtureDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('change tracker IPC workspace security boundary', () => {
  beforeEach(() => {
    harness.handlers.clear();
    vi.clearAllMocks();
    // The resolvers are real modules with module-level state; clear both
    // between tests so one test's binding/cwd never leaks into the next.
    releaseWorkspaceRoots(sender as never);
    registerOriaCoreSessionCwdResolver(() => null);
    registerChangeTrackerIpc();
  });

  it('rejects an unauthorized destructive request before acquiring a workspace lease', async () => {
    harness.isSessionAuthorized.mockReturnValueOnce(false);
    const revertFile = harness.handlers.get('change-tracker:revert-file');

    await expect(
      revertFile?.(event, { sessionId: 'task-other', filePath: 'src/index.ts' })
    ).resolves.toMatchObject({ ok: false, error: expect.stringMatching(/unauthorized/i) });

    expect(harness.acquireWorkspaceLease).not.toHaveBeenCalled();
    expect(harness.revertFile).not.toHaveBeenCalled();
  });

  it('rejects a renderer-controlled rootPath at a strict request schema boundary', async () => {
    const getFileDiff = harness.handlers.get('change-tracker:file-diff');

    await expect(
      getFileDiff?.(event, {
        sessionId: 'task-owned',
        filePath: 'src/index.ts',
        rootPath: '/forged/workspace',
      })
    ).resolves.toMatchObject({ ok: false, error: expect.stringMatching(/invalid/i) });

    expect(harness.isSessionAuthorized).not.toHaveBeenCalled();
    expect(harness.acquireWorkspaceLease).not.toHaveBeenCalled();
    expect(harness.getFileDiff).not.toHaveBeenCalled();
  });

  it('derives the service root from the persisted authorized session and releases its lease', async () => {
    const getFileDiff = harness.handlers.get('change-tracker:file-diff');

    await expect(
      getFileDiff?.(event, { sessionId: 'task-owned', filePath: 'src/index.ts' })
    ).resolves.toEqual({ ok: true, content: 'diff' });

    expect(harness.isSessionAuthorized).toHaveBeenCalledWith(sender.id, 'task-owned');
    expect(harness.acquireWorkspaceLease).toHaveBeenCalledWith('task-owned');
    expect(harness.getFileDiff).toHaveBeenCalledWith('/authoritative/worktree', 'src/index.ts');
    expect(harness.releaseWorkspaceLease).toHaveBeenCalledOnce();
  });

  it('releases the workspace lease when checkpoint restore fails', async () => {
    const restore = harness.handlers.get('checkpoint:restore');
    harness.restoreCheckpoint.mockRejectedValueOnce(new Error('restore failed'));

    await expect(
      restore?.(event, { sessionId: 'task-owned', id: 'checkpoint-1', deleteAdded: true })
    ).resolves.toMatchObject({ ok: false, error: 'restore failed' });

    expect(harness.restoreCheckpoint).toHaveBeenCalledWith(
      '/authoritative/worktree',
      'checkpoint-1',
      { deleteAdded: true }
    );
    expect(harness.releaseWorkspaceLease).toHaveBeenCalledOnce();
  });

  it('fails closed and releases the lease when the persisted task has no workspace root', async () => {
    const getFileDiff = harness.handlers.get('change-tracker:file-diff');
    harness.acquireWorkspaceLease.mockResolvedValueOnce({
      workspace: { sessionId: 'projectless', workspaceKind: 'projectless' },
      release: harness.releaseWorkspaceLease,
    });

    await expect(
      getFileDiff?.(event, { sessionId: 'projectless', filePath: 'src/index.ts' })
    ).resolves.toMatchObject({ ok: false, error: expect.stringMatching(/workspace root/i) });

    expect(harness.getFileDiff).not.toHaveBeenCalled();
    expect(harness.releaseWorkspaceLease).toHaveBeenCalledOnce();
  });

  // ─── R11-D05: hermes sessions resolve before the legacy database lease ──

  it('uses the WebContents-bound workspace root before the legacy lease', async () => {
    const root = tempRealDir('lineS-d05-bound-');
    await bindSessionWorkspaceRoot(sender as never, 'task-owned', root);
    const getFileDiff = harness.handlers.get('change-tracker:file-diff');

    await expect(
      getFileDiff?.(event, { sessionId: 'task-owned', filePath: 'src/index.ts' })
    ).resolves.toEqual({ ok: true, content: 'diff' });

    expect(harness.getFileDiff).toHaveBeenCalledWith(root, 'src/index.ts');
    // The legacy lease path (which throws "Session was not found." for
    // runtime-owned sessions) is never consulted once a root is bound.
    expect(harness.acquireWorkspaceLease).not.toHaveBeenCalled();
    expect(harness.releaseWorkspaceLease).not.toHaveBeenCalled();
  });

  it('falls back to the hermes runtime session cwd for projectless sessions', async () => {
    const cwd = tempRealDir('lineS-d05-oria-core-');
    registerOriaCoreSessionCwdResolver((_ownerId, sessionId) =>
      sessionId === 'task-hermes' ? cwd : null
    );
    const getFileDiff = harness.handlers.get('change-tracker:file-diff');

    await expect(
      getFileDiff?.(event, { sessionId: 'task-hermes', filePath: 'src/index.ts' })
    ).resolves.toEqual({ ok: true, content: 'diff' });

    expect(harness.getFileDiff).toHaveBeenCalledWith(cwd, 'src/index.ts');
    expect(harness.acquireWorkspaceLease).not.toHaveBeenCalled();
    expect(harness.releaseWorkspaceLease).not.toHaveBeenCalled();
  });

  it('still surfaces "Session was not found." for a genuine legacy miss', async () => {
    harness.acquireWorkspaceLease.mockRejectedValueOnce(new Error('Session was not found.'));
    const getFileDiff = harness.handlers.get('change-tracker:file-diff');

    await expect(
      getFileDiff?.(event, { sessionId: 'task-unknown', filePath: 'src/index.ts' })
    ).resolves.toMatchObject({ ok: false, error: 'Session was not found.' });

    expect(harness.getFileDiff).not.toHaveBeenCalled();
  });

  // ─── R12-D04: missing persisted review state is an empty success ────────

  it('returns ok:true with a null state when no review decisions are persisted', async () => {
    harness.getChangesState.mockResolvedValueOnce(null);
    const getState = harness.handlers.get('change-tracker:get-state');

    await expect(getState?.(event, { sessionId: 'task-owned' })).resolves.toEqual({
      ok: true,
      state: null,
    });

    expect(harness.getChangesState).toHaveBeenCalledWith('/authoritative/worktree');
  });

  it('keeps a genuine get-state failure surfaced as ok:false (corrupt review state)', async () => {
    harness.getChangesState.mockRejectedValueOnce(
      new Error('Current change-tracker review state is corrupt.')
    );
    const getState = harness.handlers.get('change-tracker:get-state');

    await expect(getState?.(event, { sessionId: 'task-owned' })).resolves.toMatchObject({
      ok: false,
      code: 'change_tracker_operation_failed',
      error: 'Current change-tracker review state is corrupt.',
    });
  });
});
