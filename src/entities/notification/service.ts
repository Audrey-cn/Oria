import type { Notification, NotificationOptions, NotificationType } from './model/types';
import { generateId } from '../../shared/utils';

const STORAGE_KEY = 'new-cc-notifications';
const MAX_NOTIFICATIONS = 100;

class NotificationService {
  private notifications: Notification[] = [];
  private listeners: Set<() => void> = new Set();
  private inAppNotificationsEnabled = true;
  private systemNotificationsEnabled = true;

  constructor() {
    this.load();
  }

  private load() {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        this.notifications = parsed.map((n: Notification) => ({
          ...n,
          timestamp: new Date(n.timestamp),
        }));
      }
    } catch (error) {
      console.error('Failed to load notifications:', error);
      this.notifications = [];
    }
  }

  private save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.notifications));
    } catch (error) {
      console.error('Failed to save notifications:', error);
    }
  }

  private notify() {
    this.listeners.forEach((listener) => listener());
  }

  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getAll(): Notification[] {
    return [...this.notifications].sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());
  }

  getUnreadCount(): number {
    return this.notifications.filter((n) => !n.read).length;
  }

  setInAppNotificationsEnabled(enabled: boolean) {
    this.inAppNotificationsEnabled = enabled;
  }

  getInAppNotificationsEnabled(): boolean {
    return this.inAppNotificationsEnabled;
  }

  setSystemNotificationsEnabled(enabled: boolean) {
    this.systemNotificationsEnabled = enabled;
  }

  getSystemNotificationsEnabled(): boolean {
    return this.systemNotificationsEnabled;
  }

  add(options: NotificationOptions): Notification {
    const notification: Notification = {
      id: generateId(),
      type: options.type || 'info',
      title: options.title,
      message: options.message,
      timestamp: new Date(),
      read: false,
      sessionId: options.sessionId,
      actionUrl: options.actionUrl,
      actionLabel: options.actionLabel,
    };

    if (this.inAppNotificationsEnabled) {
      this.notifications.unshift(notification);

      if (this.notifications.length > MAX_NOTIFICATIONS) {
        this.notifications = this.notifications.slice(0, MAX_NOTIFICATIONS);
      }

      this.save();
      this.notify();
    }

    if (options.showSystemNotification !== false && this.shouldShowSystemNotification()) {
      this.showSystemNotification(notification);
    }

    return notification;
  }

  private shouldShowSystemNotification(): boolean {
    return this.systemNotificationsEnabled && Boolean(window.electronAPI?.notifications?.show);
  }

  private showSystemNotification(notification: Notification) {
    if (window.electronAPI?.notifications?.show) {
      void window.electronAPI.notifications
        .show({
          title: notification.title,
          body: notification.message,
          type: notification.type,
        })
        .catch((error) => {
          console.error('Failed to show system notification:', error);
        });
    }
  }

  markAsRead(id: string) {
    const notification = this.notifications.find((n) => n.id === id);
    if (notification) {
      notification.read = true;
      this.save();
      this.notify();
    }
  }

  markAllAsRead() {
    this.notifications.forEach((n) => {
      n.read = true;
    });
    this.save();
    this.notify();
  }

  delete(id: string) {
    this.notifications = this.notifications.filter((n) => n.id !== id);
    this.save();
    this.notify();
  }

  clearAll() {
    this.notifications = [];
    this.save();
    this.notify();
  }
}

export const notificationService = new NotificationService();

export function createNotification(
  title: string,
  message: string,
  type: NotificationType = 'info',
  options?: Partial<Omit<NotificationOptions, 'title' | 'message' | 'type'>>
) {
  return notificationService.add({
    title,
    message,
    type,
    ...options,
  });
}

export function notifySuccess(message: string, title = 'Success') {
  return createNotification(title, message, 'success');
}

export function notifyError(message: string, title = 'Error') {
  return createNotification(title, message, 'error');
}

export function notifyWarning(message: string, title = 'Warning') {
  return createNotification(title, message, 'warning');
}

export function notifyInfo(message: string, title = 'Info') {
  return createNotification(title, message, 'info');
}

export function notifyTaskComplete(sessionId: string, title: string) {
  return createNotification('Task Complete', title, 'task-complete', { sessionId });
}

export function notifyApprovalRequest(sessionId: string, toolName: string) {
  return createNotification(
    'Approval Required',
    `Tool "${toolName}" needs your approval`,
    'approval-request',
    {
      sessionId,
      showSystemNotification: true,
    }
  );
}
