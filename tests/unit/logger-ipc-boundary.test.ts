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
  service: {
    getEntries: vi.fn(() => [{ level: 'info', message: 'hello', timestamp: 't', module: 'app' }]),
    getEntriesAfter: vi.fn(() => [
      { level: 'info', message: 'later', timestamp: 't2', module: 'app' },
    ]),
    clear: vi.fn(),
    clearEntries: vi.fn(),
    getConfig: vi.fn(() => ({ level: 'info' })),
    configure: vi.fn(() => ({ level: 'debug' })),
    log: vi.fn(),
  },
  readFileSync: vi.fn(() => '[2026-12-01] [INFO] [app] hello\n'),
  openPath: vi.fn(async () => ''),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: IpcHandler) => harness.handlers.set(channel, handler)),
  },
  app: { getPath: vi.fn(() => '/tmp/oria-logs') },
  shell: { openPath: harness.openPath },
}));

vi.mock('fs', () => ({ readFileSync: harness.readFileSync, existsSync: () => false }));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: { getByWebContentsId: harness.getByWebContentsId },
}));

vi.mock('@electron/modules/logger/service', () => ({
  loggerService: harness.service,
}));

const mainEvent = { sender: { id: 1, isDestroyed: () => false } };

const nonMainEvents: Array<[unknown, string]> = [
  [{ sender: { id: 2, isDestroyed: () => false } }, 'thread window'],
  [{ sender: { id: 3, isDestroyed: () => false } }, 'quick window'],
  [{}, 'missing sender'],
  [{ sender: { id: 1, isDestroyed: () => true } }, 'destroyed main sender'],
  [{ sender: { id: 99, isDestroyed: () => false } }, 'unregistered sender'],
];

// Every log channel except the renderer log sink, each with the service method
// it must reach and a valid argument list so only the gate can reject.
const guardedChannels: Array<[string, keyof typeof harness.service, unknown[]]> = [
  ['logger:get-entries', 'getEntries', ['info', 10, 'app']],
  ['logger:clear', 'clear', []],
  ['logger:get-config', 'getConfig', []],
  ['logger:set-config', 'configure', [{ level: 'debug' }]],
  ['logger:get-recent-logs', 'getEntries', [20, 'app']],
  ['logger:get-entries-after', 'getEntriesAfter', ['2026-12-01T00:00:00Z', 10]],
  ['logger:clear-entries', 'clearEntries', []],
];

describe('logger IPC boundary', () => {
  beforeAll(async () => {
    const { registerLoggerIpc } = await import('@electron/modules/logger/ipc');
    registerLoggerIpc();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('registers the log channels it guards', () => {
    for (const [channel] of guardedChannels) {
      expect(harness.handlers.has(channel)).toBe(true);
    }
  });

  describe.each(guardedChannels)('%s', (channel, method, args) => {
    const invoke = (event: unknown) =>
      Promise.resolve().then(() => harness.handlers.get(channel)?.(event, ...args));

    it.each(nonMainEvents)('rejects a %s without touching the service', async (event) => {
      await expect(invoke(event)).rejects.toThrow('Main window access required.');
      expect(harness.service[method]).not.toHaveBeenCalled();
    });

    it('allows the main window through to the service', async () => {
      await invoke(mainEvent);
      expect(harness.service[method]).toHaveBeenCalled();
    });
  });

  describe.each([
    ['logger:get-log-dir', []],
    ['logger:get-log-file-path', []],
    ['logger:open-log-file', []],
    ['logger:read-log-file', []],
  ] as Array<[string, unknown[]]>)('%s', (channel, args) => {
    const invoke = (event: unknown) =>
      Promise.resolve().then(() => harness.handlers.get(channel)?.(event, ...args));

    it.each(nonMainEvents)('rejects a %s', async (event) => {
      await expect(invoke(event)).rejects.toThrow('Main window access required.');
    });

    it('allows the main window through', async () => {
      await expect(invoke(mainEvent)).resolves.not.toThrow();
    });
  });

  it('reads only the main-process log file for the main window', async () => {
    await Promise.resolve().then(() => harness.handlers.get('logger:read-log-file')?.(mainEvent));
    // The date is derived in the handler from `new Date()`, never from an
    // argument, so a caller cannot walk out of the logs directory.
    expect(harness.readFileSync).toHaveBeenCalledWith(
      expect.stringContaining('/tmp/oria-logs/oria-'),
      'utf-8'
    );
  });

  // The shared renderer log sink is the one channel every window needs: it is
  // append-only and returns no log content.
  it('keeps logger:write-renderer-log open to a thread window', async () => {
    await Promise.resolve().then(() =>
      harness.handlers.get('logger:write-renderer-log')?.(
        { sender: { id: 2, isDestroyed: () => false } },
        'info',
        'app',
        'hello'
      )
    );
    expect(harness.service.log).toHaveBeenCalledWith('info', 'hello', 'app', undefined);
  });
});
