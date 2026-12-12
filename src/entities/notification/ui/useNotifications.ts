import { useState, useEffect } from 'react';
import type { Notification } from '..';
import { notificationService } from '..';

export function useNotifications() {
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);

  useEffect(() => {
    const update = () => {
      setNotifications(notificationService.getAll());
      setUnreadCount(notificationService.getUnreadCount());
    };

    update();
    return notificationService.subscribe(update);
  }, []);

  return {
    notifications,
    unreadCount,
    markAsRead: notificationService.markAsRead.bind(notificationService),
    markAllAsRead: notificationService.markAllAsRead.bind(notificationService),
    delete: notificationService.delete.bind(notificationService),
    clearAll: notificationService.clearAll.bind(notificationService),
  };
}
