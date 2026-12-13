import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Bell, FileText, MessageCircleQuestion, PackageCheck } from 'lucide-react';
import type { WelcomePromptWorkspace } from '../../../features/usage-tracking';
import {
  BotGlassModal,
  BotTaskQueuePanel,
  type useBotShellMode,
  type useBotTasks,
} from '../../bot-shell';
import {
  buildInboxFollowUpPrompt,
  formatInboxRelativeTime,
  type WelcomeInboxItem,
} from '../model/welcomeInbox';
import { ApprovalCard } from './ApprovalCard';
import './workbench-inbox-modal.css';

type FilterTab = 'all' | 'confirm' | 'delivery';

interface WorkbenchInboxModalProps {
  language: 'zh' | 'en';
  now: number;
  items: readonly WelcomeInboxItem[];
  initialSelectedId?: string | null;
  hasDraft: boolean;
  ledger: ReturnType<typeof useBotTasks>;
  onRespond: React.ComponentProps<typeof ApprovalCard>['onRespond'];
  onOpenSession: (sessionId: string) => void;
  onOpenBot: ReturnType<typeof useBotShellMode>['openBotTarget'];
  onFillDraft: (text: string, target?: WelcomePromptWorkspace) => void;
  onClose: () => void;
}

const copy = {
  zh: {
    inbox: '收件箱',
    all: '全部',
    confirmTab: '待确认',
    deliveryTab: '待签收',
    ackAll: '全部签收',
    backToList: '返回列表',
    confirmEyebrow: '待你确认',
    clarifyEyebrow: '待澄清',
    deliveryEyebrow: '待你签收',
    openThread: '前往原对话',
    openCompanion: '在伙伴中查看',
    acknowledge: '确认签收',
    sendToChat: '发送到对话继续处理',
    deliveryNote: '发送到对话仅预填摘要至下方输入框，不会擅自发送，并自动签收本条交付。',
    keepDraft: '保留草稿',
    discardAndOpen: '放弃草稿并打开',
    discardHint: '打开原对话会清除当前未发送的草稿和附件。',
    listAria: '待处理条目',
    filterAria: '筛选收件箱',
  },
  en: {
    inbox: 'Inbox',
    all: 'All',
    confirmTab: 'Confirm',
    deliveryTab: 'Deliveries',
    ackAll: 'Acknowledge all',
    backToList: 'Back to list',
    confirmEyebrow: 'Needs confirmation',
    clarifyEyebrow: 'Needs input',
    deliveryEyebrow: 'Ready to review',
    openThread: 'Open conversation',
    openCompanion: 'View in Companions',
    acknowledge: 'Acknowledge',
    sendToChat: 'Continue in chat',
    deliveryNote:
      'Continuing in chat prefills a summary in the composer without auto-sending, and marks this delivery acknowledged.',
    keepDraft: 'Keep draft',
    discardAndOpen: 'Discard draft and open',
    discardHint: 'Opening the conversation will clear this unsent draft and its attachments.',
    listAria: 'Pending inbox items',
    filterAria: 'Filter inbox',
  },
} as const;

function itemIcon(item: WelcomeInboxItem) {
  if (item.kind === 'prompt') return MessageCircleQuestion;
  if (item.kind === 'task-delivery') return PackageCheck;
  return Bell;
}

function itemKindLabel(item: WelcomeInboxItem, t: (typeof copy)['zh'] | (typeof copy)['en']) {
  if (item.kind === 'prompt') return t.clarifyEyebrow;
  if (item.kind === 'task-delivery') return t.deliveryEyebrow;
  return t.confirmEyebrow;
}

export function WorkbenchInboxModal({
  language,
  now,
  items,
  initialSelectedId,
  hasDraft,
  ledger,
  onRespond,
  onOpenSession,
  onOpenBot,
  onFillDraft,
  onClose,
}: WorkbenchInboxModalProps) {
  const t = copy[language];
  const [filter, setFilter] = useState<FilterTab>('all');
  const [selectedId, setSelectedId] = useState<string | null>(
    () => initialSelectedId ?? items[0]?.id ?? null
  );
  const [mobilePane, setMobilePane] = useState<'list' | 'detail'>('detail');
  const [pendingSessionJumpId, setPendingSessionJumpId] = useState<string | null>(null);
  const [busyAckId, setBusyAckId] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);

  const confirmCount = useMemo(
    () => items.filter((item) => item.category === 'confirm').length,
    [items]
  );
  const deliveryItems = useMemo(
    () => items.filter((item) => item.kind === 'task-delivery'),
    [items]
  );

  // Auto-close as soon as the inbox reaches zero.
  useEffect(() => {
    if (items.length === 0) onClose();
  }, [items.length, onClose]);

  const effectiveFilter: FilterTab =
    items.length <= 1
      ? 'all'
      : filter === 'confirm' && confirmCount === 0
        ? 'all'
        : filter === 'delivery' && deliveryItems.length === 0
          ? 'all'
          : filter;

  const visibleItems = useMemo(
    () =>
      effectiveFilter === 'all' ? items : items.filter((item) => item.category === effectiveFilter),
    [effectiveFilter, items]
  );

  const selected = useMemo(
    () => visibleItems.find((item) => item.id === selectedId) ?? visibleItems[0] ?? null,
    [selectedId, visibleItems]
  );

  useEffect(() => {
    if (selected && selected.id !== selectedId) {
      setSelectedId(selected.id);
    }
    setPendingSessionJumpId(null);
  }, [selected, selectedId]);

  if (!selected) return null;

  const isSingle = items.length === 1;
  const SelectedIcon = itemIcon(selected);
  const selectedTime = formatInboxRelativeTime(selected.timestamp, now, language);

  const requestSessionJump = (sessionId: string) => {
    if (hasDraft) {
      setPendingSessionJumpId(sessionId);
      return;
    }
    onClose();
    onOpenSession(sessionId);
  };

  const handleAcknowledgeDelivery = async (taskId: string) => {
    if (busyAckId || bulkBusy) return;
    setBusyAckId(taskId);
    try {
      await ledger.acknowledgeTask(taskId);
    } finally {
      setBusyAckId(null);
    }
  };

  const handleAcknowledgeAllDeliveries = async () => {
    if (bulkBusy || deliveryItems.length === 0) return;
    setBulkBusy(true);
    try {
      for (const delivery of deliveryItems) {
        await ledger.acknowledgeTask(delivery.task.id);
      }
    } finally {
      setBulkBusy(false);
    }
  };

  const handleSendToChat = (item: WelcomeInboxItem) => {
    const prompt = buildInboxFollowUpPrompt(item, language);
    if (item.kind === 'task-delivery') {
      void ledger.acknowledgeTask(item.task.id);
    }
    onClose();
    onFillDraft(prompt, item.workspace);
  };

  return (
    <BotGlassModal
      title={t.inbox}
      onClose={onClose}
      className={isSingle ? 'wb-inbox-modal wb-inbox-modal--single' : 'wb-inbox-modal'}
    >
      {!isSingle && (
        <div className="wb-inbox-toolbar">
          <div className="wb-inbox-tabs" role="tablist" aria-label={t.filterAria}>
            {(
              [
                ['all', t.all, items.length],
                ['confirm', t.confirmTab, confirmCount],
                ['delivery', t.deliveryTab, deliveryItems.length],
              ] as const
            ).map(([tabId, label, count]) => (
              <button
                key={tabId}
                type="button"
                role="tab"
                className="wb-inbox-tab"
                aria-selected={effectiveFilter === tabId}
                disabled={tabId !== 'all' && count === 0}
                onClick={() => {
                  setFilter(tabId);
                  setMobilePane('list');
                }}
              >
                <span>{label}</span>
                <span className="wb-inbox-tab-count">{count}</span>
              </button>
            ))}
          </div>
          {deliveryItems.length >= 2 && (
            <button
              type="button"
              className="wb-inbox-bulk-ack"
              disabled={bulkBusy || Boolean(busyAckId)}
              onClick={() => void handleAcknowledgeAllDeliveries()}
            >
              {t.ackAll}
            </button>
          )}
        </div>
      )}

      <div className="wb-inbox-body" data-mobile-pane={mobilePane}>
        {!isSingle && (
          <div className="wb-inbox-rail" role="listbox" aria-label={t.listAria}>
            {visibleItems.map((item) => {
              const Icon = itemIcon(item);
              const time = formatInboxRelativeTime(item.timestamp, now, language);
              return (
                <button
                  key={item.id}
                  type="button"
                  role="option"
                  className="wb-inbox-rail-item"
                  aria-selected={item.id === selected.id}
                  onClick={() => {
                    setSelectedId(item.id);
                    setMobilePane('detail');
                  }}
                >
                  <span className="wb-inbox-rail-top">
                    <span className="wb-inbox-rail-kind">
                      <Icon size={13} strokeWidth={1.75} aria-hidden="true" />
                      <span>{itemKindLabel(item, t)}</span>
                    </span>
                    {time && <span className="wb-inbox-rail-time">{time}</span>}
                  </span>
                  <span className="wb-inbox-rail-title">{item.title}</span>
                  <span className="wb-inbox-rail-source">{item.sourceLabel}</span>
                </button>
              );
            })}
          </div>
        )}

        <section className="wb-inbox-detail" aria-live="polite">
          <div className="wb-inbox-detail-scroll">
            {!isSingle && (
              <button type="button" className="wb-inbox-back" onClick={() => setMobilePane('list')}>
                <ArrowLeft size={14} strokeWidth={1.75} aria-hidden="true" />
                <span>{t.backToList}</span>
              </button>
            )}

            <div className="wb-inbox-detail-meta">
              <SelectedIcon size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>{itemKindLabel(selected, t)}</span>
              <span className="wb-inbox-meta-sep">·</span>
              <span>{selected.sourceLabel}</span>
              {selectedTime && (
                <>
                  <span className="wb-inbox-meta-sep">·</span>
                  <span>{selectedTime}</span>
                </>
              )}
            </div>

            <h3 className="wb-inbox-detail-title">{selected.title}</h3>

            {selected.kind === 'approval' && (
              <ApprovalCard
                approval={selected.approval}
                language={language}
                onRespond={onRespond}
              />
            )}

            {selected.kind === 'task-approval' && (
              <BotTaskQueuePanel
                controller={ledger}
                language={language}
                taskId={selected.task.id}
                onJumpToTask={(task) => {
                  onClose();
                  onOpenBot({ botId: task.botId, groupId: task.groupId, drawerTab: 'tasks' });
                }}
              />
            )}

            {selected.kind === 'prompt' && (
              <p className="wb-inbox-detail-summary">{selected.summary}</p>
            )}

            {selected.kind === 'task-delivery' && (
              <>
                {selected.summary && <p className="wb-inbox-detail-summary">{selected.summary}</p>}
                {selected.task.delivery?.artifacts &&
                  selected.task.delivery.artifacts.length > 0 && (
                    <div className="wb-inbox-artifacts">
                      {selected.task.delivery.artifacts.map((artifact) => (
                        <div className="wb-inbox-artifact" key={artifact}>
                          <FileText size={14} strokeWidth={1.75} aria-hidden="true" />
                          <span>{artifact}</span>
                        </div>
                      ))}
                    </div>
                  )}
                <p className="wb-inbox-detail-note">{t.deliveryNote}</p>
              </>
            )}

            {pendingSessionJumpId && (
              <div className="wb-inbox-discard-bar" role="alert">
                <span>{t.discardHint}</span>
                <div className="wb-inbox-actions">
                  <button
                    type="button"
                    className="wb-inbox-btn wb-inbox-btn--secondary"
                    onClick={() => setPendingSessionJumpId(null)}
                  >
                    {t.keepDraft}
                  </button>
                  <button
                    type="button"
                    className="wb-inbox-btn wb-inbox-btn--primary"
                    onClick={() => {
                      const target = pendingSessionJumpId;
                      setPendingSessionJumpId(null);
                      onClose();
                      onOpenSession(target);
                    }}
                  >
                    {t.discardAndOpen}
                  </button>
                </div>
              </div>
            )}
          </div>

          <footer className="wb-inbox-footer">
            {selected.kind === 'approval' && (
              <button
                type="button"
                className="wb-inbox-nav-link"
                onClick={() => requestSessionJump(selected.session.sessionId)}
              >
                {t.openThread}
              </button>
            )}
            {(selected.kind === 'task-approval' || selected.kind === 'task-delivery') && (
              <button
                type="button"
                className="wb-inbox-nav-link"
                onClick={() => {
                  onClose();
                  onOpenBot({
                    botId: selected.task.botId,
                    groupId: selected.task.groupId,
                    drawerTab: 'tasks',
                  });
                }}
              >
                {t.openCompanion}
              </button>
            )}

            <div className="wb-inbox-actions">
              {selected.kind === 'prompt' && (
                <>
                  <button
                    type="button"
                    className="wb-inbox-btn wb-inbox-btn--secondary"
                    onClick={() => handleSendToChat(selected)}
                  >
                    {t.sendToChat}
                  </button>
                  <button
                    type="button"
                    className="wb-inbox-btn wb-inbox-btn--primary"
                    onClick={() => requestSessionJump(selected.session.sessionId)}
                  >
                    {t.openThread}
                  </button>
                </>
              )}
              {selected.kind === 'task-delivery' && (
                <>
                  <button
                    type="button"
                    className="wb-inbox-btn wb-inbox-btn--secondary"
                    disabled={bulkBusy || busyAckId === selected.task.id}
                    onClick={() => void handleAcknowledgeDelivery(selected.task.id)}
                  >
                    {t.acknowledge}
                  </button>
                  <button
                    type="button"
                    className="wb-inbox-btn wb-inbox-btn--primary"
                    disabled={bulkBusy || busyAckId === selected.task.id}
                    onClick={() => handleSendToChat(selected)}
                  >
                    {t.sendToChat}
                  </button>
                </>
              )}
            </div>
          </footer>
        </section>
      </div>
    </BotGlassModal>
  );
}
