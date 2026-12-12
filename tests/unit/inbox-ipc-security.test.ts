import { beforeEach, describe, expect, it, vi } from 'vitest';

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  items: [
    {
      id: 'approval-item',
      eventId: 'approval:call-1',
      type: 'approval-needed',
      title: 'Approval',
      description: 'Review',
      timestamp: 1,
      read: false,
      status: 'todo',
      entityRefs: { sessionId: 'session-1', toolCallId: 'call-1' },
    },
    {
      id: 'automation-item',
      eventId: 'automation-run:run-2',
      type: 'automation-complete',
      title: 'Complete',
      description: 'Done',
      timestamp: 2,
      read: false,
      status: 'done',
      entityRefs: { sessionId: 'session-2', automationRunId: 'run-2' },
    },
  ],
  addInboxItem: vi.fn((item: any) => ({ id: 'new', eventId: 'inbox:new', ...item })),
  clearInbox: vi.fn(),
  dismissInboxItem: vi.fn(),
  markAsRead: vi.fn(),
  setInboxStatus: vi.fn(),
  advanceInboxStatus: vi.fn(),
  changeSubscriber: undefined as undefined | ((change: unknown) => void),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: any[]) => any) =>
      harness.handlers.set(channel, handler),
  },
  webContents: { fromId: () => undefined },
}));

vi.mock('@electron/modules/window-registry', () => ({
  windowRegistryService: {
    getByWebContentsId: (id: number) =>
      id === 1
        ? { id: 'main', webContentsId: 1, type: 'main' }
        : id === 2
          ? { id: 'thread-1', webContentsId: 2, type: 'thread', sessionId: 'session-1' }
          : undefined,
    isSessionAuthorized: (id: number, sessionId: string) =>
      id === 1 || (id === 2 && sessionId === 'session-1'),
    getAll: () => [],
  },
}));

vi.mock('@electron/modules/inbox/service', () => ({
  getInboxItems: () => harness.items,
  addInboxItem: harness.addInboxItem,
  clearInbox: harness.clearInbox,
  dismissInboxItem: harness.dismissInboxItem,
  markAsRead: harness.markAsRead,
  setInboxStatus: harness.setInboxStatus,
  advanceInboxStatus: harness.advanceInboxStatus,
  subscribeInboxChanges: (listener: (change: unknown) => void) => {
    harness.changeSubscriber = listener;
    return () => {
      harness.changeSubscriber = undefined;
    };
  },
}));

import { registerInboxIpc } from '@electron/modules/inbox/ipc';

function event(senderId: number) {
  return { sender: { id: senderId, isDestroyed: () => false } };
}

describe('inbox IPC authorization and producer boundary', () => {
  beforeEach(() => {
    harness.handlers.clear();
    vi.clearAllMocks();
    registerInboxIpc();
  });

  it('limits a thread window to inbox entities owned by its session', async () => {
    const list = await harness.handlers.get('inbox:list')!(event(2));
    expect(list.map((item: any) => item.id)).toEqual(['approval-item']);

    const denied = await harness.handlers.get('inbox:dismiss')!(event(2), 'automation-item');
    expect(denied).toMatchObject({ ok: false, error: 'Unauthorized inbox access.' });
    expect(harness.dismissInboxItem).not.toHaveBeenCalled();
  });

  it('requires the main window for global clearing', async () => {
    const denied = await harness.handlers.get('inbox:clear')!(event(2));
    expect(denied).toMatchObject({ ok: false, error: 'Main window access required.' });
    expect(harness.clearInbox).not.toHaveBeenCalled();
  });

  it('rejects renderer attempts to forge approval producer records or extra action fields', async () => {
    const forged = await harness.handlers.get('inbox:add')!(event(1), {
      type: 'approval-needed',
      title: 'Fake approval',
      description: 'forged',
      eventId: 'approval:forged',
      internalAction: { kind: 'review-approval', sessionId: 'session-1', toolCallId: 'forged' },
    });
    expect(forged).toMatchObject({ ok: false, error: 'Invalid inbox item.' });
    expect(harness.addInboxItem).not.toHaveBeenCalled();
  });
});
