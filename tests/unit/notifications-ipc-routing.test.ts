import { beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  notifications: [] as Array<{ options: any; click?: () => void }>,
  send: vi.fn(),
  restore: vi.fn(),
  show: vi.fn(),
  focus: vi.fn(),
}));

vi.mock('electron', () => {
  class MockNotification {
    record: { options: any; click?: () => void };
    constructor(options: any) {
      this.record = { options };
      harness.notifications.push(this.record);
    }
    static isSupported() {
      return true;
    }
    once(event: string, callback: () => void) {
      if (event === 'click') this.record.click = callback;
    }
    show() {}
  }
  const targetWebContents = {
    id: 22,
    isDestroyed: () => false,
    send: harness.send,
  };
  return {
    ipcMain: {
      handle: (channel: string, handler: (...args: any[]) => any) =>
        harness.handlers.set(channel, handler),
    },
    Notification: MockNotification,
    webContents: { fromId: (id: number) => (id === 22 ? targetWebContents : undefined) },
    BrowserWindow: {
      fromWebContents: (contents: unknown) =>
        contents === targetWebContents
          ? {
              isDestroyed: () => false,
              isMinimized: () => true,
              restore: harness.restore,
              show: harness.show,
              focus: harness.focus,
            }
          : null,
    },
  };
});

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: (id: number) =>
      id === 11
        ? { id: 'main', webContentsId: 11, type: 'main' }
        : id === 22
          ? { id: 'thread-1', webContentsId: 22, type: 'thread', sessionId: 'session-1' }
          : undefined,
    getBySessionId: (sessionId: string) =>
      sessionId === 'session-1'
        ? { id: 'thread-1', webContentsId: 22, type: 'thread', sessionId }
        : undefined,
    isSessionAuthorized: (id: number, sessionId: string) =>
      id === 11 || (id === 22 && sessionId === 'session-1'),
  },
}));

import { registerNotificationHandlers } from '@electron/ipc/notifications.ipc';

function event(senderId: number) {
  return { sender: { id: senderId, isDestroyed: () => false } };
}

describe('system notification routing', () => {
  beforeEach(() => {
    harness.handlers.clear();
    harness.notifications.length = 0;
    vi.clearAllMocks();
    registerNotificationHandlers();
  });

  it('routes a click only to the registered owner of the requested session', async () => {
    const result = await harness.handlers.get('notifications:show')!(event(11), {
      title: 'Approval required',
      body: 'Review shell.run',
      type: 'approval-request',
      sessionId: 'session-1',
    });
    expect(result).toEqual({ success: true, supported: true });

    harness.notifications[0].click?.();
    expect(harness.send).toHaveBeenCalledWith('notifications:navigate', {
      kind: 'open-session',
      sessionId: 'session-1',
    });
    expect(harness.focus).toHaveBeenCalledOnce();
  });

  it('rejects an unauthorized session and strict-schema extras before showing', async () => {
    const unauthorized = await harness.handlers.get('notifications:show')!(event(22), {
      title: 'Wrong session',
      body: 'No',
      sessionId: 'session-2',
    });
    expect(unauthorized).toMatchObject({ success: false, error: 'Unauthorized session access.' });

    const external = await harness.handlers.get('notifications:show')!(event(11), {
      title: 'External',
      body: 'No',
      sessionId: 'session-1',
      actionUrl: 'https://example.com',
    });
    expect(external).toMatchObject({ success: false, error: 'Invalid notification options.' });
    expect(harness.notifications).toHaveLength(0);
  });
});
