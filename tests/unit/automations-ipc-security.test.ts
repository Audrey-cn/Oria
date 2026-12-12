import { beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  entries: new Map<number, { type: 'main' | 'thread'; sessionId?: string }>(),
  add: vi.fn(),
  list: vi.fn(async () => ({ automations: [] })),
  run: vi.fn(),
  listUnattendedGrants: vi.fn(),
  previewUnattended: vi.fn(),
  getUnattendedPreviewSessionId: vi.fn(),
  grantUnattended: vi.fn(),
  revokeUnattended: vi.fn(),
  resolveWorkspace: vi.fn(),
}));

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      harness.handlers.set(channel, handler);
    }),
  },
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: (id: number) => harness.entries.get(id),
    isSessionAuthorized: (id: number, sessionId: string) => {
      const entry = harness.entries.get(id);
      return entry?.type === 'main' || entry?.sessionId === sessionId;
    },
  },
}));

vi.mock('@electron/modules/automations/service', () => ({
  automationService: {
    list: harness.list,
    add: harness.add,
    update: vi.fn(),
    remove: vi.fn(),
    setEnabled: vi.fn(),
    run: harness.run,
    listUnattendedGrants: harness.listUnattendedGrants,
    previewUnattended: harness.previewUnattended,
    getUnattendedPreviewSessionId: harness.getUnattendedPreviewSessionId,
    grantUnattended: harness.grantUnattended,
    revokeUnattended: harness.revokeUnattended,
  },
  checkAutomationHealth: vi.fn(),
}));

vi.mock('@electron/modules/automations/memory', () => ({
  readAutomationMemory: vi.fn(),
  writeAutomationMemory: vi.fn(),
}));

import { registerAutomationsIpc } from '@electron/modules/automations/ipc';

const event = (id: number, destroyed = false) => ({
  sender: { id, isDestroyed: () => destroyed },
});

describe('automations IPC security', () => {
  beforeEach(() => {
    harness.handlers.clear();
    harness.entries.clear();
    harness.entries.set(1, { type: 'main' });
    harness.entries.set(2, { type: 'thread', sessionId: 'session-2' });
    vi.clearAllMocks();
    harness.list.mockResolvedValue({ automations: [] });
    harness.resolveWorkspace.mockResolvedValue({
      sessionId: 'session-1',
      workspaceKind: 'project',
      projectId: 'project-1',
      workspaceRoot: '/workspace',
    });
    harness.getUnattendedPreviewSessionId.mockReturnValue('session-1');
    registerAutomationsIpc({
      workspaceAuthority: { resolve: harness.resolveWorkspace },
    } as never);
  });

  it('rejects reads and mutations from non-main renderers', async () => {
    await expect(harness.handlers.get('automations:list')!(event(2))).resolves.toEqual({
      ok: false,
      code: 'automation_access_denied',
      error: 'Main window access required.',
    });
    await expect(
      harness.handlers.get('automations:add')!(event(2), {
        name: 'unsafe',
        command: 'node -e process.exit()',
      })
    ).resolves.toEqual(expect.objectContaining({ code: 'automation_access_denied' }));
    expect(harness.list).not.toHaveBeenCalled();
    expect(harness.add).not.toHaveBeenCalled();
  });

  it('validates automation create requests with a strict schema', async () => {
    const result = await harness.handlers.get('automations:add')!(event(1), {
      name: 'test',
      command: 'echo ok',
      unexpected: true,
    });

    expect(result).toEqual({
      ok: false,
      code: 'automation_invalid_request',
      error: 'Invalid automation request.',
    });
    expect(harness.add).not.toHaveBeenCalled();
  });

  it('requires an authorized durable session for manual execution', async () => {
    const result = await harness.handlers.get('automations:run')!(event(1), 'automation-1');

    expect(result).toEqual({
      ok: false,
      code: 'automation_invalid_request',
      error: 'Invalid automation request.',
    });
    expect(harness.run).not.toHaveBeenCalled();
  });

  it('resolves the manual workspace in main before entering the approved execution path', async () => {
    harness.run.mockResolvedValueOnce({ id: 'automation-1', status: 'success' });

    const result = await harness.handlers.get('automations:run')!(event(1), {
      id: 'automation-1',
      sessionId: 'session-1',
    });

    expect(result).toEqual({ id: 'automation-1', status: 'success' });
    expect(harness.resolveWorkspace).toHaveBeenCalledWith('session-1');
    expect(harness.run).toHaveBeenCalledWith('automation-1', 'manual', {
      sessionId: 'session-1',
      workspaceRoot: '/workspace',
    });
  });

  it('previews exact scope in main and confirms with only the opaque preview id', async () => {
    harness.previewUnattended.mockResolvedValueOnce({ previewId: 'preview-1' });
    harness.grantUnattended.mockResolvedValueOnce({ id: 'grant-1' });
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();

    const preview = await harness.handlers.get('automations:preview-unattended')!(event(1), {
      automationId: 'automation-1',
      sessionId: 'session-1',
      capability: 'shell',
      expiresAt,
    });
    const result = await harness.handlers.get('automations:grant-unattended')!(event(1), {
      previewId: 'preview-1',
      expiresAt,
    });

    expect(preview).toEqual({ previewId: 'preview-1' });
    expect(result).toEqual({ id: 'grant-1' });
    expect(harness.previewUnattended).toHaveBeenCalledWith({
      automationId: 'automation-1',
      sessionId: 'session-1',
      capability: 'shell',
      expiresAt,
    });
    expect(harness.grantUnattended).toHaveBeenCalledWith({ previewId: 'preview-1', expiresAt });
    expect(harness.resolveWorkspace).not.toHaveBeenCalled();
  });

  it('rejects indefinite or renderer-scoped unattended grants before service mutation', async () => {
    const withoutExpiry = await harness.handlers.get('automations:preview-unattended')!(event(1), {
      automationId: 'automation-1',
      sessionId: 'session-1',
      capability: 'shell',
    });
    const forgedRoot = await harness.handlers.get('automations:grant-unattended')!(event(1), {
      previewId: 'preview-1',
      expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      workspaceRoot: '/forged',
    });

    expect(withoutExpiry).toEqual(expect.objectContaining({ code: 'automation_invalid_request' }));
    expect(forgedRoot).toEqual(expect.objectContaining({ code: 'automation_invalid_request' }));
    expect(harness.previewUnattended).not.toHaveBeenCalled();
    expect(harness.grantUnattended).not.toHaveBeenCalled();
  });

  it('lists audit grants and revokes them only within the resolved canonical scope', async () => {
    harness.listUnattendedGrants.mockResolvedValueOnce([{ id: 'grant-1' }]);
    harness.revokeUnattended.mockResolvedValueOnce({ id: 'grant-1', revokedAt: 'now' });

    const listed = await harness.handlers.get('automations:list-unattended-grants')!(event(1), {
      sessionId: 'session-1',
      automationId: 'automation-1',
    });
    const revoked = await harness.handlers.get('automations:revoke-unattended')!(event(1), {
      sessionId: 'session-1',
      grantId: 'grant-1',
    });

    expect(listed).toEqual([{ id: 'grant-1' }]);
    expect(harness.listUnattendedGrants).toHaveBeenCalledWith({
      projectId: 'project-1',
      workspaceRoot: '/workspace',
      automationId: 'automation-1',
    });
    expect(revoked).toEqual({ id: 'grant-1', revokedAt: 'now' });
    expect(harness.revokeUnattended).toHaveBeenCalledWith('grant-1', {
      projectId: 'project-1',
      workspaceRoot: '/workspace',
    });
  });
});
