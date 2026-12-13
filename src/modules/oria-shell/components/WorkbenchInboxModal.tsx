import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Bell, FileText, MessageCircleQuestion, PackageCheck } from 'lucide-react';
import type { WelcomePromptWorkspace } from '../../../features/usage-tracking';
import { BotGlassModal, type useBotShellMode, type useBotTasks } from '../../bot-shell';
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
    openGoalStage: '前往群目标处理',
    openProposal: '前往伙伴查看详情',
    approveStep: '批准一次',
    rejectStep: '拒绝',
    submitting: '正在提交…',
    kindLabel: '操作类型',
    scopeLabel: '作用范围',
    grantLabel: '授权范围',
    grantOnce: '仅执行当前一步',
    currentSession: '当前会话',
    stepProgress: (total: number) => `共 ${total} 步待确认（当前第 1 步）`,
    highRiskNote: '此操作涉及较高风险，请核对目标路径与内容后再批准。',
    stageOwnedNote: '该任务属于群组目标阶段，请前往伙伴面板的目标板按序处理。',
    proposalNote: '该任务包含待审阅的执行提案，请前往伙伴对话查看完整上下文。',
    staleError: '该审批已过期或已在其他窗口处理。',
    failedError: '提交未完成，请重试。',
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
    openGoalStage: 'Open group goal stage',
    openProposal: 'Review in Companions',
    approveStep: 'Approve once',
    rejectStep: 'Reject',
    submitting: 'Submitting…',
    kindLabel: 'Action',
    scopeLabel: 'Scope',
    grantLabel: 'Grant',
    grantOnce: 'This step only',
    currentSession: 'Current conversation',
    stepProgress: (total: number) => `Step 1 of ${total} pending`,
    highRiskNote: 'Higher-risk operation — double-check the target scope before approving.',
    stageOwnedNote: 'This task belongs to a group goal stage. Review it in Companions.',
    proposalNote: 'This task includes a pending proposal. Review the full context in Companions.',
    staleError: 'This request already expired or was handled elsewhere.',
    failedError: 'Could not submit your decision. Please try again.',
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

function approvalActionKindLabel(kind: string | undefined, language: 'zh' | 'en'): string {
  const zh = language === 'zh';
  switch (kind) {
    case 'write':
      return zh ? '写入文件' : 'File write';
    case 'command':
      return zh ? '命令执行' : 'Command';
    case 'file-delete':
      return zh ? '文件删除' : 'File delete';
    case 'network':
      return zh ? '网络访问' : 'Network';
    default:
      return kind?.trim() || (zh ? '执行操作' : 'Action');
  }
}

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
  const [busyApprovalKey, setBusyApprovalKey] = useState<string | null>(null);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const spentApprovalKeyRef = useRef<string | null>(null);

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
    setApprovalError(null);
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

  const taskApprovalMeta = (() => {
    if (selected.kind !== 'task-approval') return null;
    const task = selected.task;
    const stageOwned = Boolean(task.groupId && task.metadata?.goalId && task.metadata?.stageId);
    const pendingApprovals = stageOwned
      ? []
      : task.approvals.filter((approval) => !approval.decision);
    const activeApproval = pendingApprovals[0] ?? null;
    const approvalKey = activeApproval ? `${task.id}:${activeApproval.id}` : null;
    return { task, stageOwned, pendingApprovals, activeApproval, approvalKey };
  })();

  const handleResolveTaskApproval = async (decision: 'approved' | 'rejected') => {
    if (!taskApprovalMeta?.activeApproval || !taskApprovalMeta.approvalKey) return;
    const key = taskApprovalMeta.approvalKey;
    if (spentApprovalKeyRef.current === key || busyApprovalKey) return;
    spentApprovalKeyRef.current = key;
    setBusyApprovalKey(key);
    setApprovalError(null);
    try {
      const outcome =
        decision === 'approved'
          ? await ledger.resolveApproval(
              taskApprovalMeta.task.id,
              taskApprovalMeta.activeApproval.id,
              'approved'
            )
          : await ledger.resolveApproval(
              taskApprovalMeta.task.id,
              taskApprovalMeta.activeApproval.id,
              'rejected',
              { onReject: 'pause' }
            );
      if (outcome === 'stale') {
        setApprovalError(t.staleError);
        void ledger.refresh();
      } else if (outcome === 'failed' || outcome === 'unavailable') {
        spentApprovalKeyRef.current = null;
        setApprovalError(t.failedError);
      }
    } catch {
      spentApprovalKeyRef.current = null;
      setApprovalError(t.failedError);
    } finally {
      setBusyApprovalKey(null);
    }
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

            {selected.kind === 'task-approval' && taskApprovalMeta && (
              <>
                {selected.summary && <p className="wb-inbox-detail-summary">{selected.summary}</p>}
                {taskApprovalMeta.activeApproval ? (
                  <>
                    <dl className="wb-inbox-kv-card">
                      <div className="wb-inbox-kv-row">
                        <dt>{t.kindLabel}</dt>
                        <dd>
                          {approvalActionKindLabel(taskApprovalMeta.activeApproval.kind, language)}
                        </dd>
                      </div>
                      <div className="wb-inbox-kv-row">
                        <dt>{t.scopeLabel}</dt>
                        <dd className="wb-inbox-mono">
                          {taskApprovalMeta.task.cwd?.trim() || t.currentSession}
                        </dd>
                      </div>
                      <div className="wb-inbox-kv-row">
                        <dt>{t.grantLabel}</dt>
                        <dd>
                          {taskApprovalMeta.pendingApprovals.length > 1
                            ? t.stepProgress(taskApprovalMeta.pendingApprovals.length)
                            : t.grantOnce}
                        </dd>
                      </div>
                    </dl>
                    {taskApprovalMeta.activeApproval.operation?.trim() && (
                      <pre className="wb-inbox-code">
                        <code>{taskApprovalMeta.activeApproval.operation.trim()}</code>
                      </pre>
                    )}
                    {taskApprovalMeta.activeApproval.risk === 'high' && (
                      <p className="wb-inbox-detail-note">{t.highRiskNote}</p>
                    )}
                  </>
                ) : (
                  <p className="wb-inbox-detail-note">
                    {taskApprovalMeta.stageOwned ? t.stageOwnedNote : t.proposalNote}
                  </p>
                )}
                {approvalError && (
                  <p className="wb-inbox-error" role="alert">
                    {approvalError}
                  </p>
                )}
              </>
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
              {selected.kind === 'task-approval' &&
                taskApprovalMeta &&
                (taskApprovalMeta.activeApproval ? (
                  <>
                    <button
                      type="button"
                      className="wb-inbox-btn wb-inbox-btn--secondary"
                      disabled={Boolean(busyApprovalKey)}
                      onClick={() => void handleResolveTaskApproval('rejected')}
                    >
                      {t.rejectStep}
                    </button>
                    <button
                      type="button"
                      className="wb-inbox-btn wb-inbox-btn--primary"
                      disabled={Boolean(busyApprovalKey)}
                      onClick={() => void handleResolveTaskApproval('approved')}
                    >
                      {busyApprovalKey ? t.submitting : t.approveStep}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="wb-inbox-btn wb-inbox-btn--primary"
                    onClick={() => {
                      onClose();
                      onOpenBot({
                        botId: taskApprovalMeta.task.botId,
                        groupId: taskApprovalMeta.task.groupId,
                        drawerTab: 'tasks',
                      });
                    }}
                  >
                    {taskApprovalMeta.stageOwned ? t.openGoalStage : t.openProposal}
                  </button>
                ))}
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
