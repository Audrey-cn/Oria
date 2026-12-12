import { beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (_event: unknown, url: unknown) => Promise<string>>(),
  beforeRequest: null as
    | null
    | ((
        details: { url: string; resourceType: string },
        callback: (result: { cancel: boolean }) => void
      ) => void),
  windows: 0,
}));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const spawn = vi.fn(() => ({
    stdout: { on: vi.fn() },
    on: (event: string, callback: () => void) => {
      if (event === 'close') queueMicrotask(callback);
    },
  }));
  return { ...actual, spawn, default: { ...actual, spawn } };
});
vi.mock('electron', () => ({
  app: { isReady: () => true },
  ipcMain: {
    handle: (channel: string, handler: (_event: unknown, url: unknown) => Promise<string>) =>
      harness.handlers.set(channel, handler),
  },
  session: {
    fromPartition: () => ({
      on: vi.fn(),
      webRequest: {
        onBeforeRequest: (callback: NonNullable<typeof harness.beforeRequest>) => {
          harness.beforeRequest = callback;
        },
      },
    }),
  },
  BrowserWindow: class {
    constructor() {
      harness.windows++;
    }
    webContents = {
      setAudioMuted: vi.fn(),
      setUserAgent: vi.fn(),
      on: vi.fn(),
      getTitle: () => '',
      isDestroyed: () => false,
    };
    isDestroyed = () => false;
    destroy = vi.fn();
    loadURL = () => Promise.reject(new Error('No real navigation in unit tests'));
  },
}));

import {
  registerLinkTitleIpc,
  setLinkTitleResolverForTesting,
} from '../../electron/modules/link-title/ipc';

beforeEach(() => {
  harness.handlers.clear();
  harness.beforeRequest = null;
  harness.windows = 0;
  setLinkTitleResolverForTesting(null);
  registerLinkTitleIpc();
});

describe('link-title main-process request boundary', () => {
  it('rejects blocked IPC input before reaching the resolver', async () => {
    const fetchLinkTitle = vi.fn(async () => 'Unexpected');
    setLinkTitleResolverForTesting({ fetchLinkTitle });

    await expect(harness.handlers.get('link-title:fetch')!({}, 'http://127.0.0.1/')).resolves.toBe(
      ''
    );
    expect(fetchLinkTitle).not.toHaveBeenCalled();
    expect(harness.windows).toBe(0);
  });

  it('passes a normalized public URL through IPC', async () => {
    const fetchLinkTitle = vi.fn(async () => 'Title');
    setLinkTitleResolverForTesting({ fetchLinkTitle });

    await expect(
      harness.handlers.get('link-title:fetch')!({}, ' HTTPS://EXAMPLE.COM/a ')
    ).resolves.toBe('Title');
    expect(fetchLinkTitle).toHaveBeenCalledWith('https://example.com/a');
  });

  it.each([
    ['http://169.254.169.254/latest/meta-data/', 'xhr', true],
    ['http://localhost/admin', 'mainFrame', true],
    ['http://[fc00::1]/', 'subFrame', true],
    ['file:///private/local.txt', 'mainFrame', true],
    ['https://user:pass@example.com/', 'xhr', true],
    ['https://example.com/style.css', 'stylesheet', true],
    ['https://example.com/article', 'mainFrame', false],
    ['https://example.com/data', 'xhr', false],
  ])('checks renderer request %s (%s)', async (url, resourceType, cancel) => {
    await harness.handlers.get('link-title:fetch')!({}, 'https://example.com/');
    expect(harness.windows).toBe(1);
    expect(harness.beforeRequest).not.toBeNull();
    const callback = vi.fn();

    harness.beforeRequest!({ url, resourceType }, callback);

    expect(callback).toHaveBeenCalledWith({ cancel });
  });
});
