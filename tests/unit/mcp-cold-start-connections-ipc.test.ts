import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 冷启动契约（有已存凭据、MCP host 尚未 initialize、runtimeRegistry 为空）：
 * 首屏 mcp:get-connections 必须返回 ok 空快照而不是 {ok:false}，
 * 连接就绪后仅主窗口收到 revision 更大的快照，期间渲染端不会看到错误。
 */

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  activeListeners: new Set<() => void>(),
  disposers: [] as ReturnType<typeof vi.fn>[],
  connections: [] as unknown[],
  windows: [] as Array<{
    isDestroyed: () => boolean;
    webContents: { id: number; isDestroyed?: () => boolean; send: ReturnType<typeof vi.fn> };
  }>,
  windowTypes: new Map<number, 'main' | 'thread'>(),
  onConnectionsChanged: vi.fn(),
  getConnections: vi.fn(() => [] as unknown[]),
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
    getConnections: harness.getConnections,
    getTools: vi.fn(() => []),
    discoverTools: vi.fn(),
    getConnection: vi.fn(),
    addServer: vi.fn(),
    updateServer: vi.fn(),
    removeServer: vi.fn(),
    restartServer: vi.fn(),
    toggleServerDisabled: vi.fn(),
    toggleToolAutoApprove: vi.fn(),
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

/** 模拟「已存凭据」的 stdio 服务器（env 里带密钥，序列化后不得外泄）。 */
function credentialBackedConnection() {
  return {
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
  };
}

describe('MCP 冷启动连接快照契约（主进程侧）', () => {
  beforeEach(() => {
    harness.handlers.clear();
    harness.activeListeners.clear();
    harness.disposers = [];
    harness.connections = [];
    harness.windowTypes = new Map([[1, 'main']]);
    harness.windows = [
      {
        isDestroyed: () => false,
        webContents: { id: 1, isDestroyed: () => false, send: vi.fn() },
      },
    ];
    vi.clearAllMocks();
    harness.getConnections.mockImplementation(() => harness.connections);
    harness.onConnectionsChanged.mockImplementation((listener: () => void) => {
      harness.activeListeners.add(listener);
      const dispose = vi.fn(() => harness.activeListeners.delete(listener));
      harness.disposers.push(dispose);
      return dispose;
    });
    // 每个用例重置模块注册表，让 ipc.ts 的 connectionSnapshotRevision 从 0 重新计数。
    vi.resetModules();
  });

  async function registerAndGetConnectionsHandler() {
    const { registerMcpHostIpc } = await import('@electron/modules/mcp/ipc');
    registerMcpHostIpc();
    return harness.handlers.get('mcp:get-connections') as (event: unknown) => Promise<unknown>;
  }

  it('MCP host 未初始化时 get-connections 返回 ok 空快照而不是 {ok:false}', async () => {
    const getConnections = await registerAndGetConnectionsHandler();

    const result = await getConnections({ sender: { id: 1, isDestroyed: () => false } });

    expect(result).toEqual({ revision: 0, connections: [] });
    expect(result).not.toHaveProperty('ok');
    expect(result).not.toHaveProperty('error');
  });

  it('连接就绪后仅主窗口收到 revision 更大的快照，get-connections 与广播一致', async () => {
    const getConnections = await registerAndGetConnectionsHandler();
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

    // 首屏：runtimeRegistry 为空 → ok 空快照（先为空）。
    const coldStart = (await getConnections({
      sender: { id: 1, isDestroyed: () => false },
    })) as { revision: number; connections: unknown[] };
    expect(coldStart).toEqual({ revision: 0, connections: [] });

    // host 初始化完成、连接就绪 → connections-changed 广播（随后刷新）。
    harness.connections = [credentialBackedConnection()];
    expect(harness.activeListeners.size).toBe(1);
    [...harness.activeListeners][0]?.();

    expect(mainSend).toHaveBeenCalledTimes(1);
    expect(mainSend).toHaveBeenCalledWith(
      'mcp:connections-changed',
      expect.objectContaining({
        revision: expect.any(Number),
        connections: expect.arrayContaining([
          expect.objectContaining({
            status: 'connected',
            server: expect.objectContaining({
              name: 'cua-driver',
              config: { type: 'stdio', command: 'cua-driver' },
            }),
          }),
        ]),
      })
    );
    const broadcast = mainSend.mock.calls[0]?.[1] as {
      revision: number;
      connections: unknown[];
    };
    expect(broadcast.revision).toBeGreaterThan(coldStart.revision);
    expect(JSON.stringify(mainSend.mock.calls)).not.toContain('secret-token');
    expect(threadSend).not.toHaveBeenCalled();

    // 广播后的 get-connections 与广播快照 revision 一致，且包含该连接。
    const refreshed = await getConnections({ sender: { id: 1, isDestroyed: () => false } });
    expect(refreshed).toEqual(
      expect.objectContaining({
        revision: broadcast.revision,
        connections: expect.arrayContaining([expect.objectContaining({ status: 'connected' })]),
      })
    );
  });
});
