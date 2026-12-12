import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown;

const harness = vi.hoisted(() => ({
  handlers: new Map<string, IpcHandler>(),
  getByWebContentsId: vi.fn((id: number) => {
    if (id === 1) return { id: 'main', webContentsId: 1, type: 'main' };
    if (id === 2) return { id: 'thread-a', webContentsId: 2, type: 'thread', sessionId: 'a' };
    if (id === 3) return { id: 'quick', webContentsId: 3, type: 'quick' };
    return undefined;
  }),
  runtime: {
    createTab: vi.fn(() => ({ id: 't1' })),
    closeTab: vi.fn(),
    getAllTabs: vi.fn(() => []),
    getActiveTab: vi.fn(() => ({ id: 't1' })),
    activateTab: vi.fn(),
    navigate: vi.fn(async () => undefined),
    click: vi.fn(async () => undefined),
    fill: vi.fn(async () => undefined),
    evaluate: vi.fn(async () => 'ok'),
    initialize: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    getState: vi.fn(() => ({ tabs: [] })),
    isReady: vi.fn(() => true),
    setViewport: vi.fn(async () => ({ ok: true })),
    setVisibility: vi.fn(() => ({ ok: true })),
    subscribeAgentActivity: vi.fn(() => () => {}),
    checkReadiness: vi.fn(),
    getPlaywrightAutoDownload: vi.fn(() => false),
    setPlaywrightAutoDownload: vi.fn((enabled: boolean) => enabled),
    getCapabilities: vi.fn(),
  },
  view: {
    subscribeClosed: vi.fn(() => () => {}),
    getUrl: vi.fn(() => 'https://example.test/'),
  },
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: IpcHandler) => harness.handlers.set(channel, handler)),
  },
  BrowserWindow: { getAllWindows: vi.fn(() => []) },
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: { getByWebContentsId: harness.getByWebContentsId },
}));

vi.mock('@electron/modules/browser/service', () => ({
  browserRuntimeService: harness.runtime,
}));

vi.mock('@electron/modules/browser-view/service', () => ({
  browserViewService: harness.view,
}));

vi.mock('@electron/modules/attachments', () => ({
  storeLocalAttachmentBytes: vi.fn(async () => ({ id: 'att-1' })),
}));

const mainEvent = { sender: { id: 1, isDestroyed: () => false } };

const nonMainEvents: Array<[unknown, string]> = [
  [{ sender: { id: 2, isDestroyed: () => false } }, 'thread window'],
  [{ sender: { id: 3, isDestroyed: () => false } }, 'quick window'],
  [{}, 'missing sender'],
  [{ sender: { id: 1, isDestroyed: () => true } }, 'destroyed main sender'],
  [{ sender: { id: 99, isDestroyed: () => false } }, 'unregistered sender'],
];

// Every channel that drives or mutates the shared automation browser, or reads
// its tab list, with the runtime method it must reach and a valid argument list
// so only the authorization gate can reject.
const guardedChannels: Array<[string, keyof typeof harness.runtime, unknown[]]> = [
  ['browser:create-tab', 'createTab', ['https://example.test/', 'Docs']],
  ['browser:close-tab', 'closeTab', ['t1']],
  ['browser:list-tabs', 'getAllTabs', []],
  ['browser:activate-tab', 'activateTab', ['t1']],
  ['browser:navigate', 'navigate', ['https://example.test/', 'load']],
  ['browser:click', 'click', ['#go', 1000]],
  ['browser:fill', 'fill', ['#q', 'hello', 1000]],
  ['browser:evaluate', 'evaluate', ['document.title']],
  ['browser:initialize', 'initialize', []],
  ['browser:get-playwright-auto-download', 'getPlaywrightAutoDownload', []],
  ['browser:set-playwright-auto-download', 'setPlaywrightAutoDownload', [true]],
  ['browser:close', 'close', []],
  ['browser:get-state', 'getState', []],
  ['browser:set-viewport', 'setViewport', [{ id: 'desktop', width: 1280, height: 800 }]],
  ['browser:set-visibility', 'setVisibility', [true]],
];

// Capability metadata stays reachable from every window: it names no tab, URL
// or other shared-session content.
const openChannels: Array<[string, unknown[]]> = [
  ['browser:check-readiness', []],
  ['browser:list-capabilities', []],
  ['browser:is-available', []],
];

describe('browser IPC boundary', () => {
  beforeAll(async () => {
    const { registerBrowserIpcHandlers } = await import('@electron/ipc/browser.ipc');
    registerBrowserIpcHandlers();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('registers the shared-runtime channels it guards', () => {
    for (const [channel] of guardedChannels) {
      expect(harness.handlers.has(channel)).toBe(true);
    }
  });

  describe.each(guardedChannels)('%s', (channel, method, args) => {
    // Sync and async handlers both have to surface as a rejection.
    const invoke = (event: unknown) =>
      Promise.resolve().then(() => harness.handlers.get(channel)?.(event, ...args));

    it.each(nonMainEvents)('rejects a %s without touching the runtime', async (event) => {
      await expect(invoke(event)).rejects.toThrow('Main window access required.');
      expect(harness.runtime[method]).not.toHaveBeenCalled();
    });

    it('allows the main window through to the runtime', async () => {
      await invoke(mainEvent);
      expect(harness.runtime[method]).toHaveBeenCalled();
    });
  });

  it('rejects non-boolean download policy writes', () => {
    const set = harness.handlers.get('browser:set-playwright-auto-download')!;
    expect(() => set(mainEvent, 'true')).toThrow(/expected a boolean/i);
    expect(harness.runtime.setPlaywrightAutoDownload).not.toHaveBeenCalled();
    expect(set(mainEvent, false)).toBe(false);
    expect(harness.runtime.setPlaywrightAutoDownload).toHaveBeenLastCalledWith(false);
  });

  describe.each(openChannels)('%s', (channel, args) => {
    it('stays reachable from a thread window', async () => {
      await Promise.resolve().then(() =>
        harness.handlers.get(channel)?.({ sender: { id: 2, isDestroyed: () => false } }, ...args)
      );
    });
  });
});
