import { beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
  authorized: true,
  root: null as string | null,
  release: vi.fn(),
  acquire: vi.fn(async () => ({
    workspace: {
      sessionId: 'task-1',
      workspaceKind: 'project',
      workspaceRoot: '/canonical/workspace',
    },
    release: harness.release,
  })),
  applyHunkPatch: vi.fn(async () => ({ ok: true })),
  getDiff: vi.fn(async () => ({ ok: true, diff: 'patch' })),
  stage: vi.fn(async () => ({ ok: true })),
  unstage: vi.fn(async () => ({ ok: true })),
  revert: vi.fn(async () => ({ ok: true })),
}));
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => Promise<unknown>) =>
      harness.handlers.set(channel, handler),
  },
}));
vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: { isSessionAuthorized: () => harness.authorized },
}));
vi.mock('@electron/modules/workspace-authority/default', () => ({
  getDefaultSessionWorkspaceAuthority: () => ({ acquireStartupLease: harness.acquire }),
}));
vi.mock('@electron/modules/workspace-fs/root-registry', () => ({
  resolveSessionWorkspaceRoot: () => harness.root,
}));
vi.mock('@electron/modules/oria-engine/session-cwd-resolver', () => ({
  resolveOriaCoreSessionCwd: async () => null,
}));
vi.mock('@electron/modules/git-panel/service', () => ({
  gitPanelService: {
    applyHunkPatch: harness.applyHunkPatch,
    getDiff: harness.getDiff,
    stage: harness.stage,
    unstage: harness.unstage,
    revert: harness.revert,
  },
}));
import { registerGitPanelIpc } from '@electron/modules/git-panel/ipc';
import { createGitPanelApi } from '@electron/preload-api/git-panel';

const event = { sender: { id: 41, isDestroyed: () => false } };
const request = {
  sessionId: 'task-1',
  patch: '--- a/app.txt\n+++ b/app.txt\n@@ -1 +1 @@\n-before\n+after\n',
  action: 'stage' as const,
};
const apply = (payload: unknown = request, senderEvent: unknown = event) =>
  harness.handlers.get('git-panel:apply-hunk-patch')!(senderEvent, payload);

beforeEach(() => {
  vi.clearAllMocks();
  harness.handlers.clear();
  harness.authorized = true;
  harness.root = null;
  registerGitPanelIpc();
});

describe('hunk IPC boundary', () => {
  it('uses the authoritative workspace and releases its lease', async () => {
    expect(await apply()).toEqual({ ok: true });
    expect(harness.applyHunkPatch).toHaveBeenCalledWith(
      '/canonical/workspace',
      request.patch,
      'stage'
    );
    expect(harness.release).toHaveBeenCalledOnce();
  });
  it('uses an authorized bound Hermes root', async () => {
    harness.root = '/bound/workspace';
    await apply({ ...request, action: 'revert' });
    expect(harness.applyHunkPatch).toHaveBeenCalledWith(
      '/bound/workspace',
      request.patch,
      'revert'
    );
    expect(harness.acquire).not.toHaveBeenCalled();
  });
  it('rejects a foreign session before resolving a workspace', async () => {
    harness.authorized = false;
    expect(await apply()).toMatchObject({ ok: false, code: 'git_panel_access_denied' });
    expect(harness.applyHunkPatch).not.toHaveBeenCalled();
    expect(harness.acquire).not.toHaveBeenCalled();
  });
  it('rejects destroyed renderers', async () => {
    expect(await apply(request, { sender: { id: 41, isDestroyed: () => true } })).toMatchObject({
      ok: false,
      code: 'git_panel_access_denied',
    });
    expect(harness.applyHunkPatch).not.toHaveBeenCalled();
  });
  it.each([
    { ...request, rootPath: '/forged' },
    { ...request, patch: '' },
    { ...request, patch: 42 },
    { ...request, patch: 'x'.repeat(1_048_577) },
    { ...request, action: 'delete' },
    { ...request, sessionId: '' },
  ])('rejects malformed payloads before workspace lookup', async (payload) => {
    expect(await apply(payload)).toMatchObject({ ok: false, code: 'git_panel_invalid_request' });
    expect(harness.applyHunkPatch).not.toHaveBeenCalled();
    expect(harness.acquire).not.toHaveBeenCalled();
  });
  it('releases its lease after an operation throws', async () => {
    harness.applyHunkPatch.mockRejectedValueOnce(new Error('write failed'));
    expect(await apply()).toMatchObject({ ok: false, code: 'git_panel_operation_failed' });
    expect(harness.release).toHaveBeenCalledOnce();
  });
  it('supports exact patch reads with an optional file scope', async () => {
    expect(
      await harness.handlers.get('git-panel:get-diff')!(event, {
        sessionId: 'task-1',
        patch: true,
        filePath: 'app.txt',
        staged: false,
      })
    ).toEqual({ ok: true, diff: 'patch' });
    expect(harness.getDiff).toHaveBeenCalledWith('/canonical/workspace', false, 'app.txt', true);
  });
  it('preload preserves the hunk payload and rejects authorization failures', async () => {
    const invoke = vi
      .fn()
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false, code: 'git_panel_access_denied', error: 'Denied' });
    const api = createGitPanelApi({ invoke } as never);
    expect(await api.applyHunkPatch(request)).toEqual({ ok: true });
    expect(invoke).toHaveBeenCalledWith('git-panel:apply-hunk-patch', request);
    await expect(api.applyHunkPatch(request)).rejects.toThrow('Denied');
  });
});

describe('literal filename identity across file action IPC', () => {
  it.each(['stage', 'unstage', 'revert'] as const)(
    'preserves edge spaces for %s',
    async (action) => {
      const filePath = ' spaced.ts ';
      const payload =
        action === 'revert'
          ? { sessionId: 'task-1', filePath }
          : { sessionId: 'task-1', filePaths: [filePath] };
      expect(await harness.handlers.get(`git-panel:${action}`)!(event, payload)).toEqual({
        ok: true,
      });
      expect(harness[action]).toHaveBeenCalledWith(
        '/canonical/workspace',
        action === 'revert' ? filePath : [filePath]
      );
    }
  );
});
