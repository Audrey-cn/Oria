import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Notification } from '../../src/entities/notification/model/types';

// Mock globals before importing the module (constructor uses localStorage)
const mockStorage: Record<string, string> = {};
vi.stubGlobal('localStorage', {
  getItem: vi.fn((key: string) => mockStorage[key] ?? null),
  setItem: vi.fn((key: string, value: string) => {
    mockStorage[key] = value;
  }),
  removeItem: vi.fn((key: string) => {
    delete mockStorage[key];
  }),
  clear: vi.fn(() => {
    Object.keys(mockStorage).forEach((k) => delete mockStorage[k]);
  }),
});
vi.stubGlobal('window', {});

// Now import after mocks are set up
import { notificationService, createNotification } from '../../src/entities/notification/service';

function collect(service: typeof notificationService): Notification[] {
  return service.getAll();
}

beforeEach(() => {
  localStorage.clear();
  notificationService.clearAll();
  notificationService.setInAppNotificationsEnabled(true);
  notificationService.setSystemNotificationsEnabled(true);
});

afterEach(() => {
  delete (window as Record<string, unknown>).electronAPI;
});

// ── add() / getAll() ───────────────────────────────────────────────────────────

describe('add() / getAll()', () => {
  it('adds a notification and returns it with defaults', () => {
    const n = notificationService.add({ title: 'Test', message: 'Hello' });
    expect(n.id).toBeTruthy();
    expect(n.title).toBe('Test');
    expect(n.message).toBe('Hello');
    expect(n.type).toBe('info');
    expect(n.read).toBe(false);
    expect(n.timestamp).toBeInstanceOf(Date);
  });

  it('stores the notification so getAll() returns it', () => {
    notificationService.add({ title: 'A', message: 'msg' });
    const all = collect(notificationService);
    expect(all).toHaveLength(1);
    expect(all[0].title).toBe('A');
  });

  it('stores multiple notifications in reverse chronological order', async () => {
    notificationService.add({ title: 'First', message: 'm1' });
    await new Promise((r) => setTimeout(r, 5));
    notificationService.add({ title: 'Second', message: 'm2' });
    await new Promise((r) => setTimeout(r, 5));
    notificationService.add({ title: 'Third', message: 'm3' });

    const all = collect(notificationService);
    expect(all).toHaveLength(3);
    expect(all[0].title).toBe('Third');
    expect(all[1].title).toBe('Second');
    expect(all[2].title).toBe('First');
  });

  it('respects the type option', () => {
    const n = notificationService.add({ title: 'Warn', message: 'Watch', type: 'warning' });
    expect(n.type).toBe('warning');
  });

  it('does not store when in-app notifications disabled', () => {
    notificationService.setInAppNotificationsEnabled(false);
    notificationService.add({ title: 'Lost', message: 'gone' });
    expect(collect(notificationService)).toHaveLength(0);
  });
});

// ── getUnreadCount() ───────────────────────────────────────────────────────────

describe('getUnreadCount()', () => {
  it('returns 0 initially', () => {
    expect(notificationService.getUnreadCount()).toBe(0);
  });

  it('returns correct count after adding notifications', () => {
    notificationService.add({ title: 'A', message: 'a' });
    notificationService.add({ title: 'B', message: 'b' });
    expect(notificationService.getUnreadCount()).toBe(2);
  });

  it('decreases after marking as read', () => {
    const n = notificationService.add({ title: 'M1', message: 'm1' });
    notificationService.add({ title: 'M2', message: 'm2' });
    notificationService.markAsRead(n.id);
    expect(notificationService.getUnreadCount()).toBe(1);
  });
});

// ── markAsRead() / markAllAsRead() ─────────────────────────────────────────────

describe('markAsRead() / markAllAsRead()', () => {
  it('marks a single notification as read', () => {
    const n = notificationService.add({ title: 'A', message: 'a' });
    expect(n.read).toBe(false);
    notificationService.markAsRead(n.id);
    const all = collect(notificationService);
    expect(all.find((x) => x.id === n.id)?.read).toBe(true);
  });

  it('does nothing for unknown id', () => {
    notificationService.markAsRead('nonexistent');
    expect(notificationService.getUnreadCount()).toBe(0);
  });

  it('markAllAsRead marks all as read', () => {
    notificationService.add({ title: 'A', message: 'a' });
    notificationService.add({ title: 'B', message: 'b' });
    notificationService.markAllAsRead();
    expect(notificationService.getUnreadCount()).toBe(0);
    expect(collect(notificationService).every((x) => x.read)).toBe(true);
  });
});

// ── delete() / clearAll() ──────────────────────────────────────────────────────

describe('delete() / clearAll()', () => {
  it('deletes a notification by id', () => {
    const n1 = notificationService.add({ title: 'A', message: 'a' });
    notificationService.add({ title: 'B', message: 'b' });
    notificationService.delete(n1.id);
    const all = collect(notificationService);
    expect(all).toHaveLength(1);
    expect(all[0].title).toBe('B');
  });

  it('does nothing when deleting unknown id', () => {
    notificationService.add({ title: 'X', message: 'x' });
    notificationService.delete('no-such-id');
    expect(collect(notificationService)).toHaveLength(1);
  });

  it('clearAll removes all notifications', () => {
    notificationService.add({ title: 'A', message: 'a' });
    notificationService.add({ title: 'B', message: 'b' });
    notificationService.clearAll();
    expect(collect(notificationService)).toHaveLength(0);
    expect(notificationService.getUnreadCount()).toBe(0);
  });
});

// ── Max limit ──────────────────────────────────────────────────────────────────

describe('max notifications limit (100)', () => {
  it('keeps at most 100 notifications', () => {
    for (let i = 0; i < 105; i++) {
      notificationService.add({ title: `N${i}`, message: `msg${i}` });
    }
    expect(collect(notificationService)).toHaveLength(100);
  });
});

// ── Subscribe / notify ─────────────────────────────────────────────────────────

describe('subscribe / listener pattern', () => {
  it('calls subscribers when a notification is added', () => {
    const listener = vi.fn();
    const unsubscribe = notificationService.subscribe(listener);
    notificationService.add({ title: 'Hi', message: 'there' });
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it('calls subscribers when marking as read', () => {
    const n = notificationService.add({ title: 'T', message: 'm' });
    const listener = vi.fn();
    const unsubscribe = notificationService.subscribe(listener);
    notificationService.markAsRead(n.id);
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it('stops calling after unsubscribe', () => {
    const listener = vi.fn();
    const unsubscribe = notificationService.subscribe(listener);
    unsubscribe();
    notificationService.add({ title: 'After', message: 'unsub' });
    expect(listener).not.toHaveBeenCalled();
  });

  it('supports multiple subscribers', () => {
    const l1 = vi.fn();
    const l2 = vi.fn();
    const u1 = notificationService.subscribe(l1);
    notificationService.subscribe(l2);
    notificationService.add({ title: 'Multi', message: 'test' });
    expect(l1).toHaveBeenCalledTimes(1);
    expect(l2).toHaveBeenCalledTimes(1);
    u1();
  });
});

// ── localStorage persistence ───────────────────────────────────────────────────

describe('localStorage persistence', () => {
  it('saves to localStorage after add', () => {
    notificationService.add({ title: 'Persist', message: 'check' });
    const stored = localStorage.getItem('new-cc-notifications');
    expect(stored).toBeTruthy();
    const parsed = JSON.parse(stored!);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].title).toBe('Persist');
  });

  it('updates localStorage after markAsRead', () => {
    const n = notificationService.add({ title: 'Read', message: 'me' });
    notificationService.markAsRead(n.id);
    const stored = JSON.parse(localStorage.getItem('new-cc-notifications')!);
    expect(stored[0].read).toBe(true);
  });

  it('updates localStorage after delete', () => {
    const n = notificationService.add({ title: 'Del', message: 'me' });
    notificationService.delete(n.id);
    const stored = JSON.parse(localStorage.getItem('new-cc-notifications')!);
    expect(stored).toHaveLength(0);
  });

  it('clears localStorage after clearAll', () => {
    notificationService.add({ title: 'X', message: 'x' });
    notificationService.clearAll();
    const stored = localStorage.getItem('new-cc-notifications');
    expect(stored).toBe('[]');
  });
});

// ── System notification integration ────────────────────────────────────────────

describe('system notification integration', () => {
  it('calls electronAPI.notifications.show when available', () => {
    const showMock = vi.fn().mockResolvedValue(undefined);
    (window as Record<string, unknown>).electronAPI = {
      notifications: { show: showMock },
    };
    notificationService.add({ title: 'Sys', message: 'Notify' });
    expect(showMock).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Sys', body: 'Notify' })
    );
  });

  it('does not call show when system notifications disabled', () => {
    const showMock = vi.fn().mockResolvedValue(undefined);
    (window as Record<string, unknown>).electronAPI = {
      notifications: { show: showMock },
    };
    notificationService.setSystemNotificationsEnabled(false);
    notificationService.add({ title: 'Sys', message: 'Notify' });
    expect(showMock).not.toHaveBeenCalled();
  });

  it('does not error when electronAPI unavailable', () => {
    notificationService.add({ title: 'NoAPI', message: 'test' });
    expect(collect(notificationService)).toHaveLength(1);
  });

  it('passes type to system notification', () => {
    const showMock = vi.fn().mockResolvedValue(undefined);
    (window as Record<string, unknown>).electronAPI = {
      notifications: { show: showMock },
    };
    notificationService.add({ title: 'Warn', message: 'uh oh', type: 'warning' });
    expect(showMock).toHaveBeenCalledWith(expect.objectContaining({ type: 'warning' }));
  });
});

// ── Convenience creators ───────────────────────────────────────────────────────

describe('createNotification()', () => {
  it('creates with defaults', () => {
    const n = createNotification('Test', 'Message');
    expect(n.title).toBe('Test');
    expect(n.message).toBe('Message');
    expect(n.type).toBe('info');
  });

  it('creates with custom type and options', () => {
    const n = createNotification('Custom', 'Msg', 'success', { sessionId: 'sess-1' });
    expect(n.type).toBe('success');
    expect(n.sessionId).toBe('sess-1');
  });
});

// ── Toggle methods ─────────────────────────────────────────────────────────────

describe('toggle methods', () => {
  it('in-app notifications toggle', () => {
    notificationService.setInAppNotificationsEnabled(false);
    expect(notificationService.getInAppNotificationsEnabled()).toBe(false);
    notificationService.setInAppNotificationsEnabled(true);
    expect(notificationService.getInAppNotificationsEnabled()).toBe(true);
  });

  it('system notifications toggle', () => {
    notificationService.setSystemNotificationsEnabled(false);
    expect(notificationService.getSystemNotificationsEnabled()).toBe(false);
    notificationService.setSystemNotificationsEnabled(true);
    expect(notificationService.getSystemNotificationsEnabled()).toBe(true);
  });
});
