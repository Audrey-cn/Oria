import { useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Info, TriangleAlert, X, type LucideIcon } from 'lucide-react';
import type { Notification, NotificationType } from '../model/types';
import { notificationService } from '../service';

const TOAST_DURATION_MS = 5200;
const MAX_VISIBLE_TOASTS = 3;

function iconForType(type: NotificationType): LucideIcon {
  if (type === 'success') return CheckCircle2;
  if (type === 'warning') return TriangleAlert;
  if (type === 'error') return AlertCircle;
  return Info;
}

function toneForType(type: NotificationType) {
  if (type === 'success') return 'border-success/25 bg-success/10 text-success';
  if (type === 'warning') return 'border-warning/25 bg-warning/10 text-warning';
  if (type === 'error') return 'border-danger/25 bg-danger/10 text-danger';
  return 'border-accent/20 bg-accent/10 text-accent';
}

function NotificationToast({
  notification,
  onClose,
}: {
  notification: Notification;
  onClose: (id: string) => void;
}) {
  const Icon = iconForType(notification.type);

  const handleActivate = () => {
    notificationService.markAsRead(notification.id);
    if (notification.actionUrl) {
      if (notification.actionUrl.startsWith('#')) {
        window.location.hash = notification.actionUrl;
      } else {
        void window.electronAPI?.openExternalUrl?.(notification.actionUrl);
      }
    }
    onClose(notification.id);
  };

  return (
    <div
      data-notification-toast
      data-notification-toast-type={notification.type}
      className="pointer-events-auto w-[360px] max-w-[calc(100vw-24px)] overflow-hidden rounded-lg surface-floating text-text-100 shadow-popover animate-in slide-in-from-right-2 fade-in duration-200"
      role="status"
      aria-live={notification.type === 'error' ? 'assertive' : 'polite'}
    >
      <div className="flex items-start gap-3 p-3">
        <span
          className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border ${toneForType(notification.type)}`}
        >
          <Icon size={15} />
        </span>
        <button
          type="button"
          className="min-w-0 flex-1 text-left"
          onClick={handleActivate}
          title={notification.actionLabel}
        >
          <div className="truncate text-sm font-medium text-text-100">{notification.title}</div>
          <div className="mt-1 line-clamp-2 text-xs leading-5 text-text-300">
            {notification.message}
          </div>
          {notification.actionLabel && (
            <div className="mt-2 text-[11px] font-medium text-accent">
              {notification.actionLabel}
            </div>
          )}
        </button>
        <button
          type="button"
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-text-500 transition-colors hover:bg-control-hover hover:text-text-100"
          aria-label="Close notification"
          title="Close notification"
          onClick={() => onClose(notification.id)}
        >
          <X size={13} />
        </button>
      </div>
    </div>
  );
}

export function NotificationToastViewport() {
  const [toasts, setToasts] = useState<Notification[]>([]);
  const knownIdsRef = useRef<Set<string>>(new Set());
  const timersRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    const timers = timersRef.current;
    knownIdsRef.current = new Set(
      notificationService.getAll().map((notification) => notification.id)
    );

    const closeToast = (id: string) => {
      const timer = timers.get(id);
      if (timer) {
        window.clearTimeout(timer);
        timers.delete(id);
      }
      setToasts((current) => current.filter((notification) => notification.id !== id));
    };

    const unsubscribe = notificationService.subscribe(() => {
      const allNotifications = notificationService.getAll();
      const newNotifications = allNotifications
        .filter((notification) => !knownIdsRef.current.has(notification.id))
        .sort((left, right) => left.timestamp.getTime() - right.timestamp.getTime());

      allNotifications.forEach((notification) => knownIdsRef.current.add(notification.id));

      if (!notificationService.getInAppNotificationsEnabled() || newNotifications.length === 0) {
        return;
      }

      newNotifications.forEach((notification) => {
        const timer = window.setTimeout(() => closeToast(notification.id), TOAST_DURATION_MS);
        timers.set(notification.id, timer);
      });

      setToasts((current) => [...current, ...newNotifications].slice(-MAX_VISIBLE_TOASTS));
    });

    return () => {
      unsubscribe();
      timers.forEach((timer) => window.clearTimeout(timer));
      timers.clear();
    };
  }, []);

  if (toasts.length === 0) return null;

  return (
    <div
      data-notification-toast-viewport
      className="pointer-events-none fixed bottom-5 right-5 z-toast flex flex-col-reverse gap-2"
    >
      {toasts.map((notification) => (
        <NotificationToast
          key={notification.id}
          notification={notification}
          onClose={(id) => {
            const timer = timersRef.current.get(id);
            if (timer) {
              window.clearTimeout(timer);
              timersRef.current.delete(id);
            }
            setToasts((current) => current.filter((item) => item.id !== id));
          }}
        />
      ))}
    </div>
  );
}
