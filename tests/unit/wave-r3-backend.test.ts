import { EventEmitter } from 'node:events';
import { beforeEach, expect, it, vi } from 'vitest';

type Handler = (event: { sender: { id: number } }, ...args: unknown[]) => Promise<unknown>;

const harness = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  preferences: vi.fn(),
  publish: vi.fn(),
  send: vi.fn(),
  authorized: vi.fn(() => true),
  onStatusChange: vi.fn(),
  list: vi.fn(),
}));

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  class PreviewContents extends EventEmitter {
    id = 100;
    session = { on: vi.fn() };
    isDestroyed = () => false;
    isLoading = () => false;
    getURL = () => 'about:blank';
    loadURL = async () => undefined;
    setZoomMode = vi.fn();
    setZoomFactor = vi.fn();
    close = vi.fn();
    private devToolsOpened = false;
    isDevToolsOpened = () => this.devToolsOpened;
    openDevTools(options: { mode: string }) {
      if (options.mode === 'detach') this.devToolsOpened = true;
    }
    closeDevTools() {
      this.devToolsOpened = false;
    }
  }

  return {
    default: {
      WebContentsView: class {
        webContents = new PreviewContents();
        setVisible = vi.fn();
        setBounds = vi.fn();
        constructor(options: unknown) {
          harness.preferences(options);
        }
      },
    },
    app: { once: vi.fn(), getPath: () => '/tmp/oria-wave-r3-test' },
    BrowserWindow: {
      getAllWindows: () => [
        {
          isDestroyed: () => false,
          webContents: { id: 1, isDestroyed: () => false, send: harness.send },
        },
      ],
    },
    ipcMain: {
      handle: (channel: string, handler: Handler) => harness.handlers.set(channel, handler),
      removeHandler: (channel: string) => harness.handlers.delete(channel),
    },
  };
});

vi.mock('@electron/modules/browser-view/security', () => ({
  attachBrowserViewNavigationGuards: vi.fn(),
}));
vi.mock('@electron/modules/ssh/service', () => ({
  sshService: { onStatusChange: harness.onStatusChange, list: harness.list },
}));
vi.mock('@electron/modules/terminal/service', () => ({ terminalService: {} }));
vi.mock('@electron/modules/window-registry', () => ({
  isMainWindowSender: () => true,
  windowRegistryService: {
    sendToSession: harness.publish,
    isSessionAuthorized: harness.authorized,
  },
}));

const event = { sender: { id: 1 } };

beforeEach(() => {
  vi.clearAllMocks();
  harness.handlers.clear();
  harness.authorized.mockReturnValue(true);
});

it('creates isolated previews and toggles detached DevTools for their owner', async () => {
  const { browserViewService, _setWarmPoolMax } =
    await import('@electron/modules/browser-view/service');
  const { registerBrowserViewIpc } = await import('@electron/modules/browser-view/ipc');
  const owner = Object.assign(new EventEmitter(), {
    id: 1,
    isDestroyed: () => false,
    send: vi.fn(),
  });
  const parent = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
  });

  _setWarmPoolMax(0);
  try {
    await browserViewService.open(owner as never, parent as never, 'preview', 'about:blank');
    expect(harness.preferences).toHaveBeenCalledWith({
      webPreferences: expect.objectContaining({ partition: 'persist:browser-preview' }),
    });
    registerBrowserViewIpc();
    const toggle = harness.handlers.get('browser-view:toggle-devtools')!;
    await expect(toggle({ sender: owner }, { scopeId: 'preview' })).resolves.toEqual({
      ok: true,
      opened: true,
    });
    await expect(toggle({ sender: owner }, { scopeId: 'preview' })).resolves.toEqual({
      ok: true,
      opened: false,
    });
    await expect(toggle({ sender: { id: 2 } }, { scopeId: 'preview' })).resolves.toEqual({
      ok: false,
      opened: false,
    });
  } finally {
    browserViewService.close(owner as never, 'preview');
    _setWarmPoolMax(-1);
  }
});

it('sends per-connection SSH status payloads for background status changes', async () => {
  const { registerSshIpc } = await import('@electron/modules/ssh/ipc');
  harness.list.mockResolvedValue({
    connections: [{ id: 'host-1', status: 'error', errorMessage: 'Offline', host: 'private-host' }],
  });
  registerSshIpc();

  harness.onStatusChange.mock.calls[0][0]();
  await vi.waitFor(() =>
    expect(harness.send).toHaveBeenCalledWith('ssh:status-changed', {
      id: 'host-1',
      status: 'error',
      errorMessage: 'Offline',
    })
  );
});

it('publishes the saved todo list to session recipients and unsubscribes the preload listener', async () => {
  const { registerAgentCompatBridgeIpc } =
    await import('@electron/modules/oria-engine/agentCompatBridge');
  const { createAgentApi } = await import('@electron/preload-api/agent');
  const unregister = registerAgentCompatBridgeIpc({ request: async () => undefined });
  const renderer = new EventEmitter();
  const listener = vi.fn();
  try {
    const items = [{ id: 'todo-1', content: 'Review result', status: 'completed' }];
    const replace = harness.handlers.get('agent:replace-thread-todos')!;
    const todos = await replace(event, 'thread-1', items);
    const payload = { sessionId: 'thread-1', todos };
    expect(harness.publish).toHaveBeenCalledWith('thread-1', 'agent:thread-todos-changed', payload);

    const api = createAgentApi(renderer as never);
    const unsubscribe = api.onThreadTodosChanged(listener);
    renderer.emit('agent:thread-todos-changed', {}, payload);
    unsubscribe();
    renderer.emit('agent:thread-todos-changed', {}, payload);
    expect(listener.mock.calls).toEqual([[payload]]);

    await expect(replace(event, 'thread-1', [null])).rejects.toThrow(/todo/i);
    expect(harness.publish).toHaveBeenCalledTimes(1);
  } finally {
    unregister();
  }
});
