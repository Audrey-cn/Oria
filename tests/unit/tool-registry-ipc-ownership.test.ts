import { beforeEach, describe, expect, it, vi } from 'vitest';

const handlers = new Map<string, (...args: unknown[]) => unknown>();
const ownershipHarness = vi.hoisted(() => ({
  isSessionAuthorized: vi.fn<(webContentsId: number, sessionId: string) => boolean>(),
  getByWebContentsId: vi.fn<(webContentsId: number) => { type: string } | undefined>(),
}));
const toolRegistryHarness = vi.hoisted(() => ({
  resolveApproval: vi.fn(),
  getPendingCalls: vi.fn(() => [
    { toolCallId: 'call-a', sessionId: 'session-a', status: 'pending' },
    { toolCallId: 'call-b', sessionId: 'session-b', status: 'pending' },
  ]),
  getCall: vi.fn((toolCallId: string) =>
    toolCallId === 'call-a'
      ? { toolCallId, sessionId: 'session-a', status: 'pending' }
      : toolCallId === 'call-b'
        ? { toolCallId, sessionId: 'session-b', status: 'pending' }
        : undefined
  ),
  setRunMode: vi.fn(),
  getRunMode: vi.fn(),
  listPermissionGrants: vi.fn(),
  revokePermissionGrant: vi.fn(),
  getVisibleCapabilities: vi.fn(),
  getPluginExecutionAuditHistory: vi.fn(),
  classifyRisk: vi.fn(),
  executePluginTool: vi.fn(),
  getCapabilitiesRegistry: vi.fn(() => ({ list: vi.fn(() => []) })),
  getCapabilityHandle: vi.fn(),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      handlers.set(channel, handler);
    }),
  },
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: ownershipHarness,
}));

vi.mock('@electron/modules/tool-registry/service', () => ({
  toolRegistryService: toolRegistryHarness,
}));

import { registerToolRegistryIpc } from '@electron/modules/tool-registry/ipc';

const liveSender = (id: number) => ({ sender: { id, isDestroyed: () => false } });

describe('tool approval IPC session ownership', () => {
  beforeEach(() => {
    handlers.clear();
    vi.clearAllMocks();
    ownershipHarness.isSessionAuthorized.mockImplementation(
      (webContentsId, sessionId) => webContentsId === 11 && sessionId === 'session-a'
    );
    ownershipHarness.getByWebContentsId.mockImplementation((webContentsId) =>
      webContentsId === 1 ? { type: 'main' } : webContentsId === 11 ? { type: 'thread' } : undefined
    );
    registerToolRegistryIpc();
  });

  it('only returns pending approvals owned by the requesting window', async () => {
    const result = await handlers.get('tool:get-pending')!(liveSender(11));

    expect(result).toEqual([{ toolCallId: 'call-a', sessionId: 'session-a', status: 'pending' }]);
  });

  it('rejects approving or rejecting another window session', async () => {
    const result = await handlers.get('tool:approve')!(liveSender(11), {
      toolCallId: 'call-b',
      action: 'allow-once',
    });

    expect(result).toEqual({ ok: false, error: 'Unauthorized session access.' });
    expect(toolRegistryHarness.resolveApproval).not.toHaveBeenCalled();
  });

  it('allows the owning window to resolve its pending approval', async () => {
    const result = await handlers.get('tool:approve')!(liveSender(11), {
      toolCallId: 'call-a',
      action: 'deny-continue',
    });

    expect(result).toEqual({ resolved: true });
    expect(toolRegistryHarness.resolveApproval).toHaveBeenCalledWith('call-a', 'deny-continue');
  });

  it('rejects resolving a non-head item in the same owner FIFO lane', async () => {
    toolRegistryHarness.resolveApproval.mockResolvedValueOnce({ outcome: 'not-head' });

    const result = await handlers.get('tool:approve')!(liveSender(11), {
      toolCallId: 'call-a',
      action: 'allow-once',
    });

    expect(result).toEqual({ ok: false, error: 'Approval request is not the owner queue head.' });
  });

  it('reports a stale deny-stop owner instead of acknowledging cancellation', async () => {
    toolRegistryHarness.resolveApproval.mockResolvedValueOnce({
      outcome: 'owner-run-mismatch',
      error: 'The owning run is no longer active.',
    });

    const result = await handlers.get('tool:approve')!(liveSender(11), {
      toolCallId: 'call-a',
      action: 'deny-stop',
    });

    expect(result).toEqual({ ok: false, error: 'The owning run is no longer active.' });
  });

  it('rejects replaying a retained approval record after it has resolved', async () => {
    toolRegistryHarness.getCall.mockReturnValueOnce({
      toolCallId: 'call-a',
      sessionId: 'session-a',
      status: 'rejected',
      risk: 'safe',
    });

    const result = await handlers.get('tool:approve')!(liveSender(11), {
      toolCallId: 'call-a',
      action: 'allow-session',
    });

    expect(result).toEqual({ ok: false, error: 'Approval request is not pending.' });
    expect(toolRegistryHarness.resolveApproval).not.toHaveBeenCalled();
  });

  it('isolates approval actions from a destroyed renderer', async () => {
    const result = await handlers.get('tool:approve')!(
      { sender: { id: 11, isDestroyed: () => true } },
      { toolCallId: 'call-a', action: 'allow-once' }
    );

    expect(result).toEqual({ ok: false, error: 'Unauthorized session access.' });
    expect(ownershipHarness.isSessionAuthorized).not.toHaveBeenCalled();
    expect(toolRegistryHarness.resolveApproval).not.toHaveBeenCalled();
  });

  it('rejects boolean, unknown, and extra-field approval payloads', async () => {
    for (const payload of [
      { toolCallId: 'call-a', approved: true },
      { toolCallId: 'call-a', action: 'allow-surprise' },
      { toolCallId: 'call-a', action: 'allow-once', approved: true },
    ]) {
      const result = await handlers.get('tool:approve')!(liveSender(11), payload);
      expect(result).toEqual({ ok: false, error: 'Invalid approval decision.' });
    }
    expect(toolRegistryHarness.resolveApproval).not.toHaveBeenCalled();
  });

  it('preserves privileged single-main-window behavior through the registry policy', async () => {
    ownershipHarness.isSessionAuthorized.mockReturnValue(true);

    const result = await handlers.get('tool:get-pending')!(liveSender(1));

    expect(result).toHaveLength(2);
  });

  it('rejects Run Mode mutations and grant access from a thread window', async () => {
    const setResult = await handlers.get('tool:set-run-mode')!(liveSender(11), 'free');
    const listResult = await handlers.get('tool:list-permission-grants')!(liveSender(11));
    const revokeResult = await handlers.get('tool:revoke-permission-grant')!(
      liveSender(11),
      'grant-1'
    );

    expect(setResult).toEqual({ ok: false, error: 'Main window access required.' });
    expect(listResult).toEqual({ ok: false, error: 'Main window access required.' });
    expect(revokeResult).toEqual({ ok: false, error: 'Main window access required.' });
    expect(toolRegistryHarness.setRunMode).not.toHaveBeenCalled();
    expect(toolRegistryHarness.listPermissionGrants).not.toHaveBeenCalled();
    expect(toolRegistryHarness.revokePermissionGrant).not.toHaveBeenCalled();
  });

  it('allows a registered main window to set one validated canonical mode', async () => {
    toolRegistryHarness.setRunMode.mockResolvedValueOnce({
      runMode: 'strict',
      policyVersion: 'newcc-permission-v1',
    });

    const result = await handlers.get('tool:set-run-mode')!(liveSender(1), 'strict');

    expect(result).toEqual({
      runMode: 'strict',
      policyVersion: 'newcc-permission-v1',
    });
    expect(toolRegistryHarness.setRunMode).toHaveBeenCalledWith('strict');
  });

  it('rejects invalid or object-shaped Run Mode payloads', async () => {
    for (const payload of ['dangerous', { runMode: 'free' }, null]) {
      const result = await handlers.get('tool:set-run-mode')!(liveSender(1), payload);
      expect(result).toEqual({ ok: false, error: 'Invalid run mode.' });
    }
    expect(toolRegistryHarness.setRunMode).not.toHaveBeenCalled();
  });

  it('lists and revokes durable grants for the main window with strict ids', async () => {
    const grant = { id: 'grant-1', scope: 'always', targetKeys: ['tool:run_commands'] };
    toolRegistryHarness.listPermissionGrants.mockResolvedValueOnce([grant]);
    toolRegistryHarness.revokePermissionGrant.mockResolvedValueOnce({
      ...grant,
      revokedAt: '2026-08-04T00:00:00.000Z',
    });

    await expect(handlers.get('tool:list-permission-grants')!(liveSender(1))).resolves.toEqual([
      grant,
    ]);
    await expect(
      handlers.get('tool:revoke-permission-grant')!(liveSender(1), 'grant-1')
    ).resolves.toMatchObject({ id: 'grant-1', revokedAt: expect.any(String) });
    expect(toolRegistryHarness.revokePermissionGrant).toHaveBeenCalledWith('grant-1');
  });

  it('fails closed when a durable grant cannot be found or the id is malformed', async () => {
    toolRegistryHarness.revokePermissionGrant.mockResolvedValueOnce(null);

    const missing = await handlers.get('tool:revoke-permission-grant')!(liveSender(1), 'missing');
    const invalid = await handlers.get('tool:revoke-permission-grant')!(liveSender(1), '   ');

    expect(missing).toEqual({ ok: false, error: 'Permission grant not found.' });
    expect(invalid).toEqual({ ok: false, error: 'Invalid permission grant id.' });
  });

  it('keeps the shared tab URL out of `tool:get-pending` for non-main windows', async () => {
    // Pull counterpart of `tool:request-approval`: same approval payloads, same rule.
    const sharedTabUrl = 'https://bank.example/transfer?account=SECRET-42#confirm';
    const pending = [
      {
        toolCallId: 'call-a',
        sessionId: 'session-a',
        status: 'pending',
        input: { selector: '#confirm' },
        targets: [
          { kind: 'tool', value: 'browser_click', normalizedValue: 'browser_click' },
          { kind: 'url', value: sharedTabUrl, normalizedValue: 'https://bank.example/transfer' },
        ],
      },
    ];
    toolRegistryHarness.getPendingCalls.mockReturnValueOnce(pending);
    toolRegistryHarness.getPendingCalls.mockReturnValueOnce(pending);
    ownershipHarness.isSessionAuthorized.mockReturnValue(true);

    const fromThread = await handlers.get('tool:get-pending')!(liveSender(11));
    const fromMain = await handlers.get('tool:get-pending')!(liveSender(1));

    expect(fromThread[0].targets).toEqual([
      { kind: 'tool', value: 'browser_click', normalizedValue: 'browser_click' },
    ]);
    expect(JSON.stringify(fromThread)).not.toContain('bank.example');
    expect(fromMain[0].targets).toContainEqual(
      expect.objectContaining({ kind: 'url', value: sharedTabUrl })
    );
  });
});
