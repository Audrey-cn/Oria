export type NotificationType =
  | 'info'
  | 'success'
  | 'warning'
  | 'error'
  | 'task-complete'
  | 'approval-request';

export interface Notification {
  id: string;
  type: NotificationType;
  title: string;
  message: string;
  timestamp: Date;
  read: boolean;
  sessionId?: string;
  actionUrl?: string;
  actionLabel?: string;
}

export interface NotificationOptions {
  type?: NotificationType;
  title: string;
  message: string;
  sessionId?: string;
  actionUrl?: string;
  actionLabel?: string;
  showSystemNotification?: boolean;
}
