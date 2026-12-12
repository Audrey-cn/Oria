/**
 * Codex-style desktop notification service.
 * Wraps Electron Notification API with permission handling and history.
 */

export interface DesktopNotification {
  id: string;
  title: string;
  body: string;
  timestamp: number;
  read: boolean;
}

const NOTIFICATION_HISTORY: DesktopNotification[] = [];
const MAX_HISTORY = 50;

type NotificationBridge = NonNullable<Window['electronAPI']['notifications']>;

function getElectronNotifications(): NotificationBridge | undefined {
  return window.electronAPI?.notifications;
}

/** Send a desktop notification (requires Electron or Notification API) */
export async function sendDesktopNotification(title: string, body: string): Promise<boolean> {
  try {
    // Try Electron API first
    const api = getElectronNotifications();
    if (api?.show) {
      await api.show({ title, body });
      addToHistory(title, body);
      return true;
    }

    // Fallback to Web Notification API
    if ('Notification' in window && Notification.permission === 'granted') {
      new Notification(title, { body });
      addToHistory(title, body);
      return true;
    }

    // Request permission
    if ('Notification' in window && Notification.permission === 'default') {
      const permission = await Notification.requestPermission();
      if (permission === 'granted') {
        new Notification(title, { body });
        addToHistory(title, body);
        return true;
      }
    }

    return false;
    // Unavailable Notification API is treated as unsupported.
  } catch {
    return false;
  }
}

function addToHistory(title: string, body: string) {
  NOTIFICATION_HISTORY.unshift({
    id: `notif-${Date.now()}`,
    title,
    body,
    timestamp: Date.now(),
    read: false,
  });
  if (NOTIFICATION_HISTORY.length > MAX_HISTORY) {
    NOTIFICATION_HISTORY.length = MAX_HISTORY;
  }
}

/** Get notification history */
export function getNotificationHistory(): DesktopNotification[] {
  return NOTIFICATION_HISTORY;
}

/** Mark a notification as read */
export function markNotificationRead(id: string) {
  const notif = NOTIFICATION_HISTORY.find((n) => n.id === id);
  if (notif) notif.read = true;
}

/** Check if browser supports notifications */
export function isNotificationSupported(): boolean {
  return 'Notification' in window || !!getElectronNotifications();
}
