import {
  Check,
  CircleAlert,
  CircleCheck,
  CircleX,
  Clock,
  Info,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { AppSettings } from '../../../types';
import type {
  ChatSession,
  ConversationProfileHandoffWorkflow,
  ConversationSemanticArchiveBatchController,
  ConversationSemanticArchiveController,
} from '../../../entities/session';
import type { Notification, NotificationType } from '../../../entities/notification';
import { formatRelativeTime } from '../../../shared/utils/formatRelativeTime';
import { cn } from '../../../shared/utils';
import { Button, SettingsActionGroup, SettingsCard, SettingsRow } from '../../../shared/ui';

export function getNotificationIcon(type: NotificationType): LucideIcon {
  switch (type) {
    case 'success':
      return CircleCheck;
    case 'warning':
      return CircleAlert;
    case 'error':
      return CircleX;
    default:
      return Info;
  }
}

export function getNotificationColor(type: NotificationType) {
  switch (type) {
    case 'success':
      return 'text-status-success';
    case 'warning':
      return 'text-status-warning';
    case 'error':
      return 'text-status-error';
    default:
      return 'text-text-300';
  }
}

export function getNotificationBackground(type: NotificationType) {
  switch (type) {
    case 'success':
      return 'bg-status-success/10';
    case 'warning':
      return 'bg-status-warning/10';
    case 'error':
      return 'bg-status-error/10';
    default:
      return 'bg-panel-surface';
  }
}

export function NotificationItem({
  notification,
  language,
  onMarkAsRead,
  onDelete,
  t,
}: {
  notification: Notification;
  language: AppSettings['language'];
  onMarkAsRead: (id: string) => void;
  onDelete: (id: string) => void;
  t: {
    markAsRead: string;
    deleteNotification: string;
  };
}) {
  const Icon = getNotificationIcon(notification.type);

  return (
    <SettingsRow
      size="compact"
      className={cn(notification.read && 'opacity-70')}
      icon={
        <span
          className={cn(
            'flex h-8 w-8 items-center justify-center rounded-full',
            getNotificationBackground(notification.type),
            getNotificationColor(notification.type)
          )}
        >
          <Icon className="h-4 w-4" />
        </span>
      }
      title={notification.title}
      description={
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span>{notification.message}</span>
          <span className="inline-flex items-center gap-1 text-text-400">
            <Clock className="h-3 w-3" />
            {formatRelativeTime(notification.timestamp, language === 'zh' ? 'zh-CN' : 'en')}
          </span>
        </span>
      }
    >
      <SettingsActionGroup>
        {!notification.read && (
          <Button
            variant="icon"
            size="sm"
            onClick={() => onMarkAsRead(notification.id)}
            title={t.markAsRead}
            aria-label={t.markAsRead}
          >
            <Check className="h-4 w-4" />
          </Button>
        )}
        <Button
          variant="icon"
          size="sm"
          onClick={() => onDelete(notification.id)}
          title={t.deleteNotification}
          aria-label={t.deleteNotification}
        >
          <Trash2 className="h-4 w-4" />
        </Button>
      </SettingsActionGroup>
    </SettingsRow>
  );
}

export interface MaintenanceSettingsSectionProps {
  settings: AppSettings;
  t: Record<string, string>;
  onUpdate: (updates: Partial<AppSettings>) => void;
  onOpenDataDirectory?: () => void | Promise<void>;
  showArchivedSessions?: boolean;
  archivedSessions?: ChatSession[];
  profileHandoffWorkflows?: readonly ConversationProfileHandoffWorkflow[];
  semanticArchiveController?: ConversationSemanticArchiveController;
  semanticArchiveBatchController?: ConversationSemanticArchiveBatchController;
  onRestoreArchivedSession?: (sessionId: string) => void | Promise<void>;
  onRestoreProfileHandoffWorkflow?: (workflowId: string) => void | Promise<void>;
  onDeleteArchivedSession?: (sessionId: string) => void | Promise<void>;
}

interface InfoCardItem {
  icon: typeof Sparkles;
  title: string;
  description: string;
}

export function InfoCard({ icon: Icon, title, description }: InfoCardItem) {
  return (
    <SettingsCard variant="secondary" className="p-3">
      <div className="flex items-start gap-3">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-control text-text-400">
          <Icon size={16} />
        </span>
        <span className="min-w-0">
          <span className="block text-sm font-medium text-text-100">{title}</span>
          <span className="mt-1 block text-xs leading-5 text-text-400">{description}</span>
        </span>
      </div>
    </SettingsCard>
  );
}

export function StatusPill({
  children,
  tone = 'neutral',
}: {
  children: string;
  tone?: 'neutral' | 'success' | 'warning';
}) {
  return (
    <span
      className={cn(
        'rounded-full border px-2 py-0.5 text-[10px] font-medium',
        tone === 'success' && 'border-status-success/30 bg-status-success/10 text-status-success',
        tone === 'warning' && 'border-status-warning/30 bg-status-warning/10 text-status-warning',
        tone === 'neutral' && 'border-border-subtle bg-control text-text-500'
      )}
    >
      {children}
    </span>
  );
}

export function ShortcutRow({
  label,
  keys,
  description,
}: {
  label: string;
  keys: string;
  description: string;
}) {
  const keyParts = keys.split(' ');

  return (
    <SettingsRow title={label} description={description}>
      <div className="flex shrink-0 flex-wrap justify-end gap-1">
        {keyParts.map((key) => (
          <kbd
            key={key}
            className="rounded-md border border-border bg-control px-2 py-1 font-mono text-xs text-text-300"
          >
            {key}
          </kbd>
        ))}
      </div>
    </SettingsRow>
  );
}
