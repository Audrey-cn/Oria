import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown;

const harness = vi.hoisted(() => ({
  handlers: new Map<string, IpcHandler>(),
  flagState: { enabled: true },
  getByWebContentsId: vi.fn((id: number) => {
    if (id === 1) return { id: 'main', webContentsId: 1, type: 'main' };
    if (id === 2) return { id: 'thread-a', webContentsId: 2, type: 'thread', sessionId: 'a' };
    if (id === 3) return { id: 'quick', webContentsId: 3, type: 'quick' };
    return undefined;
  }),
  createSshSession: vi.fn(async () => ({
    sessionId: 'ssh-terminal-1',
    status: 'running',
    cwd: '/home/oria',
    shell: 'ssh',
  })),
  service: {
    onStatusChange: vi.fn(),
    closeAll: vi.fn(),
    // notifyWindows() chains `.then` on list(), so it must resolve.
    discoverLocalHosts: vi.fn(async () => []),
    list: vi.fn(async () => []),
    buildTerminalArgs: vi.fn(() => ['-tt', '--', 'build']),
    add: vi.fn(async () => ({ ok: true })),
    update: vi.fn(async () => ({ ok: true })),
    remove: vi.fn(async () => undefined),
    connect: vi.fn(async () => ({ ok: true })),
    listWorkspace: vi.fn(async () => []),
    listRemoteDirectory: vi.fn(async () => []),
    readRemoteFileSnippet: vi.fn(async () => ({ content: '', truncated: false })),
    getRemoteGitDiffSummary: vi.fn(async () => ({ files: [] })),
    getHealthStatus: vi.fn(async () => ({
      status: 'disconnected',
      rttMs: null,
      health: 'offline',
    })),
    readWorkspaceText: vi.fn(async () => ({ ok: true, text: '' })),
    createWorkspaceText: vi.fn(async () => ({ ok: true })),
    updateWorkspaceText: vi.fn(async () => ({ ok: true })),
    runWorkspaceCommand: vi.fn(async () => ({ ok: true, stdout: '' })),
    test: vi.fn(async () => ({ ok: true })),
    disconnect: vi.fn(async () => ({ ok: true })),
  },
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: IpcHandler) => harness.handlers.set(channel, handler)),
  },
  app: { once: vi.fn(), getPath: vi.fn(() => '/tmp/oria-ipc-boundary-userdata') },
  BrowserWindow: { getAllWindows: vi.fn(() => []) },
}));

vi.mock('@electron/modules/window-registry/service', () => ({
  windowRegistryService: { getByWebContentsId: harness.getByWebContentsId },
}));

vi.mock('@electron/modules/ssh/host-keys', () => ({
  configureOriaKnownHosts: vi.fn(() => '/tmp/oria-ipc-boundary-userdata/ssh/known_hosts'),
  trustHostKey: vi.fn(async () => ({ written: 1 })),
  HostKeyTrustError: class HostKeyTrustError extends Error {
    constructor(
      readonly reason: string,
      message: string
    ) {
      super(message);
    }
  },
}));

vi.mock('@electron/modules/ssh/service', () => ({
  sshService: harness.service,
}));

vi.mock('@electron/modules/terminal/service', () => ({
  terminalService: { createSshSession: harness.createSshSession },
}));

vi.mock('@electron/shared/featureFlags', () => ({
  isEnabled: vi.fn(() => harness.flagState.enabled),
}));

const mainEvent = { sender: { id: 1, isDestroyed: () => false } };

const nonMainEvents: Array<[unknown, string]> = [
  [{ sender: { id: 2, isDestroyed: () => false } }, 'thread window'],
  [{ sender: { id: 3, isDestroyed: () => false } }, 'quick window'],
  [{}, 'missing sender'],
  [{ sender: { id: 1, isDestroyed: () => true } }, 'destroyed main sender'],
  [{ sender: { id: 1, mainFrame: {} }, senderFrame: {} }, 'main window subframe'],
  [{ sender: { id: 99, isDestroyed: () => false } }, 'unregistered sender'],
];

// All SSH channels, each with the service method it must reach and a valid
// argument list so only the authorization/flag gates can reject.
const channels: Array<[string, keyof typeof harness.service, unknown[]]> = [
  ['ssh:list', 'list', []],
  ['ssh:discover-local-hosts', 'discoverLocalHosts', []],
  ['ssh:open-terminal', 'buildTerminalArgs', [{ source: 'ssh-config', host: 'build' }]],
  ['ssh:add', 'add', [{ host: 'example.invalid' }]],
  ['ssh:update', 'update', [{ id: 'c1' }]],
  ['ssh:remove', 'remove', ['c1']],
  ['ssh:connect', 'connect', ['c1']],
  ['ssh:list-workspace', 'listWorkspace', ['c1']],
  ['ssh:list-remote-dir', 'listRemoteDirectory', ['c1', '.']],
  ['ssh:read-remote-snippet', 'readRemoteFileSnippet', ['c1', 'notes.md', 128]],
  ['ssh:get-remote-git-diff', 'getRemoteGitDiffSummary', ['c1']],
  ['ssh:get-health-status', 'getHealthStatus', ['c1']],
  ['ssh:read-workspace-text', 'readWorkspaceText', ['c1', 'notes.md']],
  ['ssh:create-workspace-text', 'createWorkspaceText', ['c1', 'notes.md', 'hello']],
  ['ssh:update-workspace-text', 'updateWorkspaceText', ['c1', 'notes.md', 'old', 'new']],
  ['ssh:run-workspace-command', 'runWorkspaceCommand', ['c1', 'ls -la']],
  ['ssh:test', 'test', [{ host: 'example.invalid' }]],
  ['ssh:disconnect', 'disconnect', ['c1']],
];
const trustChannel = 'ssh:trust-host-key';

describe('SSH IPC boundary', () => {
  beforeAll(async () => {
    const { registerSshIpc } = await import('@electron/modules/ssh/ipc');
    registerSshIpc();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    harness.flagState.enabled = true;
  });

  it('registers all SSH channels', () => {
    for (const [channel] of channels) {
      expect(harness.handlers.has(channel)).toBe(true);
    }
  });

  it('gates and validates the host-key trust channel', async () => {
    const handler = harness.handlers.get(trustChannel)!;
    const request = { host: 'box.example', port: 22, fingerprints: ['SHA256:' + 'a'.repeat(43)] };
    for (const [event] of nonMainEvents) {
      await expect(handler(event, request)).rejects.toThrow('Main window access required.');
    }
    harness.flagState.enabled = false;
    await expect(handler(mainEvent, request)).rejects.toThrow(/disabled/);
    harness.flagState.enabled = true;
    await expect(handler(mainEvent, { ...request, extra: 1 })).resolves.toEqual({
      ok: false,
      reason: 'invalid',
    });
    await expect(handler(mainEvent, request)).resolves.toEqual({ ok: true });
  });

  it('rejects an invalid snippet limit before reading the workspace', async () => {
    const handler = harness.handlers.get('ssh:read-remote-snippet')!;
    await expect(handler(mainEvent, 'c1', 'notes.md', Infinity)).rejects.toThrow(/preview size/i);
    expect(harness.service.readRemoteFileSnippet).not.toHaveBeenCalled();
  });

  it('passes only validated targets to the SSH terminal service', async () => {
    const open = harness.handlers.get('ssh:open-terminal')!;
    const target = { source: 'ssh-config', host: 'build' };
    await expect(open(mainEvent, { ...target, args: ['-oProxyCommand=bad'] })).rejects.toThrow();
    expect(harness.createSshSession).not.toHaveBeenCalled();

    await expect(open(mainEvent, target)).resolves.toEqual({
      sessionId: 'ssh-terminal-1',
      exited: false,
    });
    expect(harness.createSshSession).toHaveBeenCalledExactlyOnceWith(
      ['-tt', '--', 'build'],
      mainEvent.sender
    );
  });

  describe.each(channels)('%s', (channel, method, args) => {
    const invoke = (event: unknown) => harness.handlers.get(channel)?.(event, ...args);

    // Flag is ENABLED here: the window gate must reject on its own.
    it.each(nonMainEvents)('rejects a %s without touching the service', async (event) => {
      await expect(invoke(event)).rejects.toThrow('Main window access required.');
      expect(harness.service[method]).not.toHaveBeenCalled();
    });

    it('allows the main window through to the service when the flag is enabled', async () => {
      await invoke(mainEvent);
      expect(harness.service[method]).toHaveBeenCalledWith(...args);
    });

    // Main window, but flag OFF: the capability gate must still reject.
    it('still requires the enableSSH flag for the main window', async () => {
      harness.flagState.enabled = false;
      await expect(invoke(mainEvent)).rejects.toThrow('SSH is disabled by feature flag enableSSH.');
      expect(harness.service[method]).not.toHaveBeenCalled();
    });
  });
});
