import { beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  onConnectionsChanged: vi.fn(),
  activeListeners: new Set<() => void>(),
  disposers: [] as ReturnType<typeof vi.fn>[],
  windows: [] as Array<{
    isDestroyed: () => boolean;
    webContents: { id: number; isDestroyed?: () => boolean; send: ReturnType<typeof vi.fn> };
  }>,
  windowTypes: new Map<number, 'main' | 'thread'>(),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      harness.handlers.set(channel, handler);
    }),
  },
  BrowserWindow: {
    getAllWindows: vi.fn(() => harness.windows),
  },
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: vi.fn((id: number) => {
      const type = harness.windowTypes.get(id);
      return type ? { type } : undefined;
    }),
  },
}));

vi.mock('@electron/modules/mcp/service', () => ({
  mcpHostService: {
    onConnectionsChanged: harness.onConnectionsChanged,
    addServer: vi.fn(() => 'server-id'),
    updateServer: vi.fn(),
    removeServer: vi.fn(),
    restartServer: vi.fn(),
    toggleServerDisabled: vi.fn(),
    toggleToolAutoApprove: vi.fn(),
    getConnections: vi.fn(() => [
      {
        status: 'connected',
        client: { secret: 'live-client' },
        transport: { secret: 'live-transport' },
        server: {
          name: 'cua-driver',
          status: 'connected',
          config: {
            type: 'stdio',
            command: 'cua-driver',
            env: { API_TOKEN: 'secret-token' },
          },
          tools: [{ name: 'get_window_state' }],
        },
      },
    ]),
    getTools: vi.fn(() => []),
    discoverTools: vi.fn(),
    getConnection: vi.fn(),
  },
}));

vi.mock('@electron/modules/mcp/oauth-manager', () => ({
  mcpOAuthManager: {
    startOAuthFlow: vi.fn(),
    cancelOAuth: vi.fn(),
    clearServerAuth: vi.fn(),
    createCredentialRef: vi.fn(),
    snapshotEncrypted: vi.fn(),
    restoreEncrypted: vi.fn(),
  },
}));

describe('MCP live status IPC bridge', () => {
  beforeEach(() => {
    harness.handlers.clear();
    harness.activeListeners.clear();
    harness.disposers = [];
    harness.windowTypes = new Map([[1, 'main']]);
    harness.windows = [
      {
        isDestroyed: () => false,
        webContents: { id: 1, isDestroyed: () => false, send: vi.fn() },
      },
    ];
    vi.clearAllMocks();
    harness.onConnectionsChanged.mockImplementation((listener: () => void) => {
      harness.activeListeners.add(listener);
      const dispose = vi.fn(() => harness.activeListeners.delete(listener));
      harness.disposers.push(dispose);
      return dispose;
    });
  });

  it('broadcasts a renderer-safe revisioned snapshot and returns the same revision', async () => {
    const { registerMcpHostIpc } = await import('@electron/modules/mcp/ipc');
    registerMcpHostIpc();

    expect(harness.onConnectionsChanged).toHaveBeenCalledTimes(1);
    const notify = harness.onConnectionsChanged.mock.calls[0]?.[0] as (() => void) | undefined;
    notify?.();

    const send = harness.windows[0]?.webContents.send;
    expect(send).toHaveBeenCalledWith(
      'mcp:connections-changed',
      expect.objectContaining({
        revision: expect.any(Number),
        connections: expect.arrayContaining([
          expect.objectContaining({
            status: 'connected',
            client: null,
            transport: null,
            server: expect.objectContaining({
              name: 'cua-driver',
              config: { type: 'stdio', command: 'cua-driver' },
            }),
          }),
        ]),
      })
    );
    const sentSnapshot = send?.mock.calls[0]?.[1] as { revision: number } | undefined;
    const getConnections = harness.handlers.get('mcp:get-connections');
    await expect(
      getConnections?.({ sender: { id: 1, isDestroyed: () => false } })
    ).resolves.toEqual(
      expect.objectContaining({ revision: sentSnapshot?.revision, connections: expect.any(Array) })
    );
    await expect(
      getConnections?.({ sender: { id: 2, isDestroyed: () => false } })
    ).resolves.toEqual({ ok: false, error: 'Main window access required.' });
    expect(JSON.stringify(send?.mock.calls)).not.toContain('secret-token');
  });

  it('does not broadcast connection config to registered thread windows', async () => {
    const { registerMcpHostIpc } = await import('@electron/modules/mcp/ipc');
    const mainSend = vi.fn();
    const threadSend = vi.fn();
    harness.windowTypes = new Map([
      [1, 'main'],
      [2, 'thread'],
    ]);
    harness.windows = [
      {
        isDestroyed: () => false,
        webContents: { id: 1, isDestroyed: () => false, send: mainSend },
      },
      {
        isDestroyed: () => false,
        webContents: { id: 2, isDestroyed: () => false, send: threadSend },
      },
    ];

    registerMcpHostIpc();
    const notify = harness.onConnectionsChanged.mock.calls[0]?.[0] as (() => void) | undefined;
    notify?.();

    expect(mainSend).toHaveBeenCalledWith(
      'mcp:connections-changed',
      expect.objectContaining({ connections: expect.any(Array) })
    );
    expect(threadSend).not.toHaveBeenCalled();
  });

  it('keeps one broadcaster and isolates a failing window from healthy windows', async () => {
    const { registerMcpHostIpc } = await import('@electron/modules/mcp/ipc');
    const failedSend = vi.fn(() => {
      throw new Error('renderer closing');
    });
    const healthySend = vi.fn();
    harness.windows = [
      {
        isDestroyed: () => false,
        webContents: { id: 1, isDestroyed: () => false, send: failedSend },
      },
      {
        isDestroyed: () => false,
        webContents: { id: 3, isDestroyed: () => false, send: healthySend },
      },
    ];
    harness.windowTypes.set(3, 'main');

    registerMcpHostIpc();
    registerMcpHostIpc();

    expect(harness.disposers[0]).toHaveBeenCalledOnce();
    expect(harness.activeListeners.size).toBe(1);
    expect(() => [...harness.activeListeners][0]?.()).not.toThrow();
    expect(failedSend).toHaveBeenCalledOnce();
    expect(healthySend).toHaveBeenCalledWith(
      'mcp:connections-changed',
      expect.objectContaining({ revision: expect.any(Number), connections: expect.any(Array) })
    );
  });
});
