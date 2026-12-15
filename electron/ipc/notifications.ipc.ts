import { app, BrowserWindow, Notification, ipcMain, webContents } from 'electron';
import { z } from 'zod';
import { deliverCompanionNotification } from '../modules/companion-window/window';
import { windowRegistryService } from '../modules/window-registry';

const MAX_LIVE_NOTIFICATIONS = 50;
const LIVE_NOTIFICATION_TTL_MS = 10 * 60 * 1000;

export function formatBadgeCount(count: number): number {
  if (!Number.isFinite(count) || count <= 0) return 0;
  return Math.min(99, Math.floor(count));
}

export class NotificationRetentionManager {
  private readonly entries: Array<{ id: number; createdAt: number; close?: () => void }> = [];
  private unreadCount = 0;
  private nextId = 1;

  constructor(
    private readonly options: {
      maxLive?: number;
      ttlMs?: number;
      now?: () => number;
      onBadgeChange?: (badge: number) => void;
    } = {}
  ) {}

  private now(): number {
    return this.options.now ? this.options.now() : Date.now();
  }

  private prune(): void {
    const ttl = this.options.ttlMs ?? LIVE_NOTIFICATION_TTL_MS;
    const cutoff = this.now() - ttl;
    while (this.entries.length > 0 && this.entries[0].createdAt <= cutoff) {
      const expired = this.entries.shift();
      try {
        expired?.close?.();
      } catch {
        // ignore
      }
    }
  }

  track(close?: () => void, incrementUnread = false): number {
    this.prune();
    const maxLive = this.options.maxLive ?? MAX_LIVE_NOTIFICATIONS;
    while (this.entries.length >= maxLive) {
      const evicted = this.entries.shift();
      try {
        evicted?.close?.();
      } catch {
        // ignore
      }
    }
    const id = this.nextId++;
    this.entries.push({ id, createdAt: this.now(), close });
    if (incrementUnread) {
      this.unreadCount += 1;
      this.options.onBadgeChange?.(formatBadgeCount(this.unreadCount));
    }
    return id;
  }

  clearUnread(): void {
    if (this.unreadCount === 0) return;
    this.unreadCount = 0;
    this.options.onBadgeChange?.(0);
  }

  clearAll(): void {
    while (this.entries.length > 0) {
      const entry = this.entries.shift();
      try {
        entry?.close?.();
      } catch {
        // ignore
      }
    }
    this.clearUnread();
  }

  size(): number {
    this.prune();
    return this.entries.length;
  }

  badge(): number {
    return formatBadgeCount(this.unreadCount);
  }
}

const liveNotifications = new NotificationRetentionManager({
  onBadgeChange(badge) {
    try {
      if (typeof app?.setBadgeCount === 'function') {
        app.setBadgeCount(badge);
      }
    } catch {
      // ignore on platforms without badge support
    }
  },
});

const notificationOptionsSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    body: z.string().trim().max(2_000),
    type: z
      .enum(['info', 'success', 'warning', 'error', 'task-complete', 'approval-request'])
      .optional(),
    silent: z.boolean().optional(),
    sessionId: z.string().trim().min(1).max(256).optional(),
  })
  .strict();

export interface NotificationOptions {
  title: string;
  body: string;
  type?: 'info' | 'success' | 'warning' | 'error' | 'task-complete' | 'approval-request';
  silent?: boolean;
  sessionId?: string;
}

interface NotificationResult {
  success: boolean;
  supported: boolean;
  error?: string;
}

type NotificationIpcEvent = {
  sender: { id: number; isDestroyed?: () => boolean };
};

function routeNotificationClick(
  targetWebContentsId: number | undefined,
  sessionId?: string,
  focusApproval = false
): void {
  if (targetWebContentsId === undefined) return;
  const target = webContents.fromId(targetWebContentsId);
  if (!target || target.isDestroyed()) return;
  const registered = windowRegistryService.getByWebContentsId(targetWebContentsId);
  if (
    !registered ||
    (registered.type !== 'main' && sessionId && registered.sessionId !== sessionId)
  )
    return;
  const window = BrowserWindow.fromWebContents(target);
  if (!window || window.isDestroyed()) return;

  if (sessionId) {
    try {
      target.send('notifications:navigate', {
        kind: 'open-session',
        sessionId,
        ...(focusApproval ? { focusApproval: true } : {}),
      });
    } catch {
      return;
    }
  }
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  liveNotifications.clearUnread();
}

async function routeNotification(
  options: NotificationOptions,
  targetWebContentsId?: number,
  onClick?: () => void
): Promise<boolean> {
  const deliveredToCompanion = await deliverCompanionNotification(options, {
    requireClickable: onClick !== undefined,
  });
  if (!deliveredToCompanion && !Notification.isSupported()) return false;

  const isApproval = options.type === 'approval-request';
  const notification = deliveredToCompanion
    ? undefined
    : new Notification({
        title: options.title,
        body: options.body,
        silent: options.silent ?? options.type === 'info',
        ...(process.platform === 'darwin' && isApproval
          ? { actions: [{ type: 'button', text: '前往审批' }] }
          : {}),
      });
  const target =
    targetWebContentsId === undefined ? undefined : webContents.fromId(targetWebContentsId);
  const targetWindow =
    target && !target.isDestroyed() ? BrowserWindow.fromWebContents(target) : null;
  const shouldBadge =
    (options.type === 'task-complete' || isApproval) &&
    (!targetWindow ||
      targetWindow.isDestroyed() ||
      (typeof targetWindow.isFocused === 'function' && !targetWindow.isFocused()));
  liveNotifications.track(notification && (() => notification.close()), shouldBadge);
  if (targetWindow && !targetWindow.isDestroyed() && typeof targetWindow.once === 'function') {
    targetWindow.once('focus', () => liveNotifications.clearUnread());
  }
  notification?.once('click', () =>
    onClick ? onClick() : routeNotificationClick(targetWebContentsId, options.sessionId, false)
  );
  notification?.once('action', () =>
    onClick ? onClick() : routeNotificationClick(targetWebContentsId, options.sessionId, true)
  );
  notification?.show();
  return true;
}

export function registerNotificationHandlers(): void {
  ipcMain.handle(
    'notifications:show',
    async (event: NotificationIpcEvent, input: unknown): Promise<NotificationResult> => {
      try {
        const parsed = notificationOptionsSchema.safeParse(input);
        if (!parsed.success) {
          return {
            success: false,
            supported: Notification.isSupported(),
            error: 'Invalid notification options.',
          };
        }
        const options = parsed.data;
        const sender =
          event.sender.isDestroyed?.() === true
            ? undefined
            : windowRegistryService.getByWebContentsId(event.sender.id);
        if (!sender) {
          return {
            success: false,
            supported: Notification.isSupported(),
            error: 'Unauthorized notification access.',
          };
        }
        if (
          sender.type !== 'main' &&
          (!options.sessionId ||
            !windowRegistryService.isSessionAuthorized(event.sender.id, options.sessionId))
        ) {
          return {
            success: false,
            supported: Notification.isSupported(),
            error: 'Unauthorized session access.',
          };
        }
        if (options.sessionId && !windowRegistryService.getBySessionId(options.sessionId)) {
          return {
            success: false,
            supported: Notification.isSupported(),
            error: 'Notification session is unavailable.',
          };
        }
        const targetWebContentsId = options.sessionId
          ? windowRegistryService.getBySessionId(options.sessionId)?.webContentsId
          : sender.webContentsId;
        if (!(await routeNotification(options, targetWebContentsId))) {
          return {
            success: false,
            supported: false,
            error: 'System notifications are not supported.',
          };
        }

        return { success: true, supported: true };
      } catch (error) {
        console.error('Failed to show notification:', error);
        return {
          success: false,
          supported: Notification.isSupported(),
          error: error instanceof Error ? error.message : 'Unknown error',
        };
      }
    }
  );

  ipcMain.handle('notifications:is-supported', async (event: NotificationIpcEvent) => {
    const sender =
      event.sender.isDestroyed?.() === true
        ? undefined
        : windowRegistryService.getByWebContentsId(event.sender.id);
    if (!sender) return false;
    return Notification.isSupported();
  });
}

/** Main-process producer. Without a session, notification clicks intentionally do nothing. */
export async function showNotification(options: NotificationOptions): Promise<boolean> {
  const parsed = notificationOptionsSchema.safeParse(options);
  if (!parsed.success) return false;
  const targetWebContentsId = parsed.data.sessionId
    ? windowRegistryService.getBySessionId(parsed.data.sessionId)?.webContentsId
    : undefined;
  return routeNotification(parsed.data, targetWebContentsId);
}

/** Main-process producer whose click is handled in-process (e.g. open the task inbox). */
export async function showNotificationWithClick(
  options: NotificationOptions,
  onClick: () => void
): Promise<boolean> {
  const parsed = notificationOptionsSchema.safeParse(options);
  if (!parsed.success) return false;
  return routeNotification(parsed.data, undefined, onClick);
}
