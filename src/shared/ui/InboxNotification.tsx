import { useBrowserViewOcclusion } from '../lib/browserViewOcclusion';
import { useState, useRef, useEffect, useId } from 'react';
import { i18n } from '@/shared/i18n';
import { Bell, CheckCircle2, AlertCircle, ShieldAlert, RefreshCw, X } from 'lucide-react';
import type { InboxItem, InboxStatus } from '../hooks/useInbox';
import { useEscapeDismissLayer } from '../hooks/useEscapeDismissLayer';

interface InboxNotificationProps {
  items: InboxItem[];
  unreadCount: number;
  onDismiss: (id: string) => void;
  onAction: (id: string) => void;
  onClearAll: () => void;
  onMarkAsRead: (id: string) => void;
  onAdvanceStatus?: (id: string) => void;
  language?: 'en' | 'zh';
}

const statusChipClass: Record<InboxStatus, string> = {
  todo: 'border-border-subtle text-text-400',
  'in-progress': 'border-accent/40 text-accent',
  'needs-review': 'border-warning/50 text-warning',
  done: 'border-success/40 text-success',
};

const typeIconMap: Record<InboxItem['type'], typeof CheckCircle2> = {
  'automation-complete': CheckCircle2,
  'automation-error': AlertCircle,
  'approval-needed': ShieldAlert,
  'update-available': RefreshCw,
};

const typeColorMap: Record<InboxItem['type'], string> = {
  'automation-complete': 'text-success',
  'automation-error': 'text-danger',
  'approval-needed': 'text-warning',
  'update-available': 'text-accent',
};

const typeBorderMap: Record<InboxItem['type'], string> = {
  'automation-complete': 'border-l-success/50',
  'automation-error': 'border-l-danger/60',
  'approval-needed': 'border-l-warning/60',
  'update-available': 'border-l-accent/50',
};

type InboxCategory = 'action' | 'alert' | 'update' | 'activity';

// Category + priority are derived from the item type so classification works
// without a backend schema change. Lower priority number sorts first.
const TYPE_META: Record<InboxItem['type'], { category: InboxCategory; priority: number }> = {
  'approval-needed': { category: 'action', priority: 0 },
  'automation-error': { category: 'alert', priority: 1 },
  'update-available': { category: 'update', priority: 2 },
  'automation-complete': { category: 'activity', priority: 3 },
};

const CATEGORY_ORDER: InboxCategory[] = ['action', 'alert', 'update', 'activity'];

const labels = {
  en: {
    inbox: 'Notifications',
    inboxEmpty: 'No notifications',
    clearAll: 'Clear all',
    automationComplete: 'Automation completed',
    automationError: 'Automation error',
    approvalNeeded: 'Approval needed',
    updateAvailable: 'Update available',
    categories: {
      action: 'Action required',
      alert: 'Alerts',
      update: 'Updates',
      activity: 'Activity',
    } as Record<InboxCategory, string>,
    actions: {
      'approval-needed': 'Review',
      'automation-error': 'View',
      'update-available': 'Update',
      'automation-complete': 'Open',
    } as Record<InboxItem['type'], string>,
    statuses: {
      todo: 'To do',
      'in-progress': 'In progress',
      'needs-review': 'Needs review',
      done: 'Done',
    } as Record<InboxStatus, string>,
    advance: {
      todo: 'Start',
      'in-progress': 'Send to review',
      'needs-review': 'Mark done',
      done: '',
    } as Record<InboxStatus, string>,
  },
  zh: {
    inbox: '通知',
    inboxEmpty: '无通知',
    clearAll: '清除全部',
    automationComplete: '自动化完成',
    automationError: '自动化错误',
    approvalNeeded: '需要审批',
    updateAvailable: '有可用更新',
    categories: {
      action: '待处理',
      alert: '警告',
      update: '更新',
      activity: '动态',
    } as Record<InboxCategory, string>,
    actions: {
      'approval-needed': '去处理',
      'automation-error': '查看',
      'update-available': '更新',
      'automation-complete': '打开',
    } as Record<InboxItem['type'], string>,
    statuses: {
      todo: '待办',
      'in-progress': '进行中',
      'needs-review': '待审查',
      done: '已完成',
    } as Record<InboxStatus, string>,
    advance: {
      todo: '开始',
      'in-progress': '送审查',
      'needs-review': '标记完成',
      done: '',
    } as Record<InboxStatus, string>,
  },
};

function formatTime(timestamp: number, _language: 'en' | 'zh'): string {
  const now = Date.now();
  const diff = now - timestamp;
  const minutes = Math.floor(diff / 60_000);
  const hours = Math.floor(diff / 3_600_000);
  const days = Math.floor(diff / 86_400_000);

  if (minutes < 1) return i18n.t('shared.inbox.justNow');
  if (minutes < 60) return i18n.t('shared.inbox.minutesAgo', { n: String(minutes) });
  if (hours < 24) return i18n.t('shared.inbox.hoursAgo', { n: String(hours) });
  if (days < 7) return i18n.t('shared.inbox.daysAgo', { n: String(days) });
  return new Date(timestamp).toLocaleDateString();
}

export function InboxNotification({
  items,
  unreadCount,
  onDismiss,
  onAction,
  onClearAll,
  onAdvanceStatus,
  language = 'en',
}: InboxNotificationProps) {
  const inboxCopy = { dismiss: i18n.t('shared.inbox.dismiss') };
  const [isOpen, setIsOpen] = useState(false);
  useBrowserViewOcclusion(isOpen);
  const panelRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const t = labels[language];

  // Classify into categories ordered by priority; unread first, then newest.
  const groupedItems = CATEGORY_ORDER.map((category) => ({
    category,
    entries: items
      .filter((item) => TYPE_META[item.type].category === category)
      .sort((a, b) => Number(a.read) - Number(b.read) || b.timestamp - a.timestamp),
  })).filter((group) => group.entries.length > 0);

  useEscapeDismissLayer({
    enabled: isOpen,
    onDismiss: () => {
      setIsOpen(false);
      buttonRef.current?.focus();
    },
    priority: 100,
  });

  useEffect(() => {
    if (!isOpen) return;
    const frame = window.requestAnimationFrame(() => panelRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (
        panelRef.current &&
        !panelRef.current.contains(e.target as Node) &&
        buttonRef.current &&
        !buttonRef.current.contains(e.target as Node)
      ) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen]);

  return (
    <div className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-label={t.inbox}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-controls={panelId}
        title={t.inbox}
        onClick={() => setIsOpen((v) => !v)}
        className={`no-drag relative flex h-8 w-8 items-center justify-center rounded-[10px] transition-colors ${
          isOpen
            ? 'bg-control-active/70 text-text-200'
            : 'text-text-400 hover:bg-control-hover hover:text-text-100 active:bg-control-active/70'
        }`}
      >
        <Bell size={16} aria-hidden="true" />
        {unreadCount > 0 && (
          <span className="absolute -right-0.5 -top-0.5 flex min-w-3.5 items-center justify-center rounded-full bg-danger px-0.5 text-[9px] font-medium leading-3 text-white">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {isOpen && (
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-label={t.inbox}
          tabIndex={-1}
          className="absolute right-0 top-full z-50 mt-1 w-80 max-w-[calc(100vw-16px)] rounded-lg border border-border bg-panel shadow-lg outline-none"
        >
          <div className="flex items-center justify-between border-b border-border-subtle px-3 py-2">
            <span className="text-xs font-medium text-text-200">{t.inbox}</span>
            {items.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  onClearAll();
                }}
                className="text-[11px] text-text-500 hover:text-text-300"
              >
                {t.clearAll}
              </button>
            )}
          </div>

          <div className="max-h-80 overflow-y-auto">
            {groupedItems.length === 0 ? (
              <div className="px-3 py-6 text-center text-xs text-text-500">{t.inboxEmpty}</div>
            ) : (
              groupedItems.map((group) => (
                <div key={group.category}>
                  <div className="flex items-center justify-between gap-2 bg-control/40 px-3 py-1 text-[10px] font-medium uppercase tracking-wider text-text-500">
                    <span>{t.categories[group.category]}</span>
                    <span className="rounded-full border border-border-subtle bg-control px-1.5 py-px text-[9px] tabular-nums text-text-500">
                      {group.entries.length}
                    </span>
                  </div>
                  {group.entries.map((item) => {
                    const Icon = typeIconMap[item.type];
                    const colorClass = typeColorMap[item.type];
                    return (
                      <div
                        key={item.id}
                        className={`flex gap-2 border-b border-l-2 border-border-subtle px-3 py-2 last:border-b-0 ${typeBorderMap[item.type]} ${
                          item.read ? 'bg-panel' : 'bg-control/50'
                        }`}
                      >
                        <div className={`mt-0.5 shrink-0 ${colorClass}`}>
                          <Icon size={14} />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-start justify-between gap-1">
                            <span className="truncate text-xs font-medium text-text-200">
                              {item.title}
                            </span>
                            <button
                              type="button"
                              aria-label={inboxCopy.dismiss}
                              onClick={() => onDismiss(item.id)}
                              className="shrink-0 text-text-500 hover:text-text-300"
                            >
                              <X size={12} />
                            </button>
                          </div>
                          <p className="mt-0.5 line-clamp-2 text-[11px] leading-4 text-text-400">
                            {item.description}
                          </p>
                          <div className="mt-1.5 flex items-center gap-2">
                            <span className="text-[10px] text-text-500">
                              {formatTime(item.timestamp, language)}
                            </span>
                            <span
                              data-inbox-status={item.status}
                              className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${statusChipClass[item.status]}`}
                            >
                              {t.statuses[item.status]}
                            </span>
                            {!item.read && <span className="h-1.5 w-1.5 rounded-full bg-accent" />}
                            <div className="ml-auto flex items-center gap-1.5">
                              {onAdvanceStatus && item.status !== 'done' && (
                                <button
                                  type="button"
                                  data-inbox-advance={item.id}
                                  onClick={() => onAdvanceStatus(item.id)}
                                  className="rounded-md border border-border-subtle bg-control px-2 py-0.5 text-[10px] font-medium text-text-300 transition-colors hover:bg-control-hover hover:text-text-100"
                                >
                                  {t.advance[item.status]}
                                </button>
                              )}
                              {item.actionUrl && (
                                <button
                                  type="button"
                                  onClick={() => onAction(item.id)}
                                  className="rounded-md border border-border-subtle bg-control px-2 py-0.5 text-[10px] font-medium text-accent transition-colors hover:bg-control-hover"
                                >
                                  {t.actions[item.type]}
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
