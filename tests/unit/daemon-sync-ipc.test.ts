import Database from 'better-sqlite3';
import type { IpcRenderer } from 'electron';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GatewayStartupDecision } from '../../electron/modules/daemon-sync/daemon-probe';
import { DaemonEventLog } from '../../electron/modules/daemon-sync/event-log';
import { registerDaemonSyncIpc } from '../../electron/modules/daemon-sync/ipc';
import { createDaemonSyncApi } from '../../electron/preload-api/daemon-sync';

const electron = vi.hoisted(() => ({
  getPath: vi.fn(),
  once: vi.fn(),
  handle: vi.fn(),
  getByWebContentsId: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { getPath: electron.getPath, once: electron.once },
  ipcMain: { handle: electron.handle },
}));
vi.mock('../../electron/modules/window-registry', () => ({
  windowRegistryService: { getByWebContentsId: electron.getByWebContentsId },
}));

describe('daemon-sync IPC', () => {
  const mainFrame = {};
  let userData: string;
  let mode: GatewayStartupDecision['mode'];
  let senderFrame: object;
  let api: ReturnType<typeof createDaemonSyncApi>;

  async function invoke(channel: string, ...args: unknown[]): Promise<unknown> {
    const handler = electron.handle.mock.calls.find(([name]) => name === channel)?.[1];
    if (!handler) throw new Error(`No handler registered for ${channel}`);
    return handler(
      { sender: { id: 1, mainFrame, isDestroyed: () => false }, senderFrame },
      ...args
    );
  }

  function appendOfflineMessages(): void {
    const db = new Database(join(userData, 'daemon-sync.sqlite'));
    try {
      const writer = new DaemonEventLog(db);
      for (const originChannel of ['feishu', 'telegram'] as const) {
        writer.appendEvent({
          kind: 'message.appended',
          sessionId: `${originChannel}-session`,
          originChannel,
          externalThreadId: `${originChannel}-thread`,
          payload: { text: `Offline ${originChannel} message` },
        });
      }
    } finally {
      db.close();
    }
  }

  beforeEach(() => {
    vi.resetAllMocks();
    userData = mkdtempSync(join(tmpdir(), 'oria-daemon-sync-ipc-'));
    mode = 'embedded-fallback';
    senderFrame = mainFrame;
    electron.getPath.mockReturnValue(userData);
    electron.getByWebContentsId.mockReturnValue({ type: 'main' });
    registerDaemonSyncIpc({ getMode: () => mode });
    api = createDaemonSyncApi({ invoke } as IpcRenderer);
  });

  afterEach(() => {
    for (const [, listener] of electron.once.mock.calls) listener();
    rmSync(userData, { recursive: true, force: true });
  });

  it.each([
    { sinceSeq: -1 },
    { sinceSeq: 0.5 },
    { sinceSeq: Number.MAX_SAFE_INTEGER + 1 },
    { sinceSeq: '0' },
    { sinceSeq: Number.NaN },
    { sinceSeq: 0, limit: -1 },
    { sinceSeq: 0, limit: Infinity },
    { sinceSeq: 0, limit: null },
    { sinceSeq: 0, extra: true },
    {},
    null,
  ])('rejects invalid catch-up input %j', async (input) => {
    await expect(invoke('daemon-sync:catch-up', input)).rejects.toThrow();
    expect(electron.getPath).not.toHaveBeenCalled();
  });

  it.each([
    { sessionId: '' },
    { sessionId: '  ' },
    { sessionId: 42 },
    { sessionId: 'feishu-session', extra: true },
    {},
    null,
  ])('rejects invalid mark-read input %j', async (input) => {
    await expect(invoke('daemon-sync:mark-read', input)).rejects.toThrow();
    expect(electron.getPath).not.toHaveBeenCalled();
  });

  it('rejects missing and surplus IPC arguments', async () => {
    await expect(invoke('daemon-sync:catch-up')).rejects.toThrow();
    await expect(invoke('daemon-sync:catch-up', { sinceSeq: 0 }, true)).rejects.toThrow();
    await expect(
      invoke('daemon-sync:mark-read', { sessionId: 'feishu-session' }, true)
    ).rejects.toThrow();
    await expect(invoke('daemon-sync:status', undefined)).rejects.toThrow();
  });

  it('replays offline Feishu and Telegram messages in order across pages', async () => {
    appendOfflineMessages();

    const first = await api.catchUp({ sinceSeq: 0, limit: 1 });
    expect(first).toEqual({
      events: [
        {
          seq: 1,
          ts: expect.any(Number),
          kind: 'message.appended',
          sessionId: 'feishu-session',
          originChannel: 'feishu',
          externalThreadId: 'feishu-thread',
          payload: { text: 'Offline feishu message' },
        },
      ],
      latestSeq: 2,
      truncated: false,
      unreadBySession: { 'feishu-session': 1, 'telegram-session': 1 },
    });
    const second = await api.catchUp({ sinceSeq: first.events[0].seq });
    expect(second.events).toEqual([
      {
        seq: 2,
        ts: expect.any(Number),
        kind: 'message.appended',
        sessionId: 'telegram-session',
        originChannel: 'telegram',
        externalThreadId: 'telegram-thread',
        payload: { text: 'Offline telegram message' },
      },
    ]);
  });

  it('clears only the selected session and preserves the replay cursor', async () => {
    appendOfflineMessages();

    expect((await api.status()).unreadTotal).toBe(2);
    await expect(api.markRead({ sessionId: 'feishu-session' })).resolves.toEqual({ ok: true });
    await expect(api.markRead({ sessionId: 'feishu-session' })).resolves.toEqual({ ok: true });
    expect((await api.status()).unreadTotal).toBe(1);
    expect((await api.catchUp({ sinceSeq: 2 })).unreadBySession).toEqual({
      'feishu-session': 0,
      'telegram-session': 1,
    });
    await api.markRead({ sessionId: 'telegram-session' });
    await expect(api.status()).resolves.toMatchObject({
      latestSeq: 2,
      mode: 'embedded-fallback',
      unreadTotal: 0,
    });
  });

  it.each(['attach', 'drain-and-restart', 'embedded-fallback'] as const)(
    'reports sequence, unread total, and the current %s mode',
    async (startupMode) => {
      await expect(api.status()).resolves.toMatchObject({
        latestSeq: 0,
        mode: 'embedded-fallback',
        unreadTotal: 0,
      });

      mode = startupMode;
      appendOfflineMessages();
      await expect(api.status()).resolves.toMatchObject({ latestSeq: 2, mode, unreadTotal: 2 });
    }
  );

  it('reports embedded fallback when no startup mode is supplied', async () => {
    electron.handle.mockClear();
    registerDaemonSyncIpc();
    await expect(api.status()).resolves.toMatchObject({
      latestSeq: 0,
      mode: 'embedded-fallback',
      unreadTotal: 0,
    });
  });

  it('rejects calls from non-main windows and child frames', async () => {
    electron.getByWebContentsId.mockReturnValue({ type: 'thread' });
    await expect(api.catchUp({ sinceSeq: 0 })).rejects.toThrow('Main window access required');
    await expect(api.markRead({ sessionId: 'feishu-session' })).rejects.toThrow(
      'Main window access required'
    );
    electron.getByWebContentsId.mockReturnValue({ type: 'main' });
    senderFrame = {};
    await expect(api.status()).rejects.toThrow('Main window access required');
  });
});
