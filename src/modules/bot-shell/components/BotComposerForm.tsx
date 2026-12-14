import {
  memo,
  useEffect,
  useState,
  type FormEvent,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  AudioLines,
  Folder,
  Mic,
  Paperclip,
  Pause,
  Play,
  Plus,
  Square,
  X,
} from 'lucide-react';
import { useAppStore } from '../../../stores/useAppStore';
import { canonicalWorkspaceRoot } from '../../../shared/utils/canonicalWorkspaceRoot';
import {
  CompactSlashCommandMenu,
  ComposerRewriteFeedback,
  handleComposerRewritePreviewKey,
  useCompactSlashCompletion,
  useComposerGitBranch,
  useComposerRewrite,
  useComposerRewriteDiscovery,
} from '../../../widgets/composer';
import { OriaThinkingMascot } from '@/shared/ui/OriaThinkingMascot';
import { ImageLightbox, isImageFilenameOrMime } from '@/shared/ui/ComposerImagePreview';
import { botStrings } from '../model/strings';
import { isLiveCustodyStatus } from '../model/botCustodyMode';
import type { BotComposerDispatchMode } from '../model/botPromptRouter';
import type { BotShellController } from '../hooks/useBotShell';
import type { BotTasksController } from '../hooks/useBotTasks';
import type { BotApprovalRequest, BotPendingPrompt } from '../model/botInteractiveCards';
import type { BotAttachment } from '../model/botAttachments';
import type { BotLanguage } from '../model/types';
import {
  BotConversationTaskStrip,
  selectCrossGroupApprovalTasks,
} from './BotConversationTaskStrip';
import { BotQueueDock } from './BotQueueDock';
import { botStageComposerPlaceholder } from './BotStageCanvas';
import {
  BOT_QUEUE_LIMIT,
  clearBotQueue,
  removeQueuedBotMessage,
  takeQueuedBotMessage,
  type BotQueuedMessage,
} from '../model/botQueueState';
import { queueDispatching, readBotQueues, writeBotQueues } from '../hooks/botComposerStores';
import type { BotTaskRecord } from '../../../../electron/modules/bot-task-ledger/types';

export interface BotComposerVoiceState {
  listening: boolean;
  finishing: boolean;
  preview: string;
  error: string;
  cancel: () => void;
  toggle: (options?: { handsFree?: boolean }) => Promise<void> | void;
}

export interface BotComposerFormProps {
  language: BotLanguage;
  controller: BotShellController;
  taskLedger: BotTasksController;
  botDisplayName: string;
  stageComposerRef: RefObject<HTMLFormElement | null>;
  onOpenTasks: () => void;
  jumpToLatest: () => void;
  filePickerRef: RefObject<HTMLInputElement | null>;
  composerInputRef: RefObject<HTMLTextAreaElement | null>;
  pickerGenerationRef: MutableRefObject<number | null>;
  transferGenerationRef: MutableRefObject<number>;
  composerTypingTimerRef: MutableRefObject<ReturnType<typeof setTimeout> | null>;
  composingRef: MutableRefObject<boolean>;
  revealReplyOnCloseRef: MutableRefObject<boolean>;
  cliBacked: boolean;
  cliAttachmentHint: string;
  showJumpToBottom: boolean;
  stageCanvasOpen: boolean;
  stripTasks: BotTaskRecord[];
  taskNotice: { kind: 'ok' | 'error'; text: string; openTasks?: boolean } | null;
  setTaskNotice: (
    value: { kind: 'ok' | 'error'; text: string; openTasks?: boolean } | null
  ) => void;
  voice: BotComposerVoiceState;
  composerNotice: string;
  setComposerNotice: (value: string) => void;
  attachmentError: string;
  setAttachmentError: (value: string) => void;
  attachments: BotAttachment[];
  setAttachments: (value: BotAttachment[] | ((prev: BotAttachment[]) => BotAttachment[])) => void;
  addAttachments: (data: DataTransfer) => void;
  dockApproval: BotApprovalRequest | null;
  onApproveAll?: () => Promise<void>;
  approvalQueueBusy: boolean;
  bulkApprovalError?: string;
  currentApprovals: BotApprovalRequest[];
  approvalIndex: number;
  submittingApprovals: Record<string, boolean>;
  setSelectedApprovalKey: (key: string | null) => void;
  renderApprovalCard: (approval: BotApprovalRequest) => ReactNode;
  pendingPrompt: BotPendingPrompt | null;
  scrolledAway: boolean;
  stageRunning: boolean;
  canvasTitle: string;
  latestAssistantPlainExcerpt?: string | false | null;
  latestAssistantKey: string;
  closeStageCanvas: () => void;
  setDismissedReply: (key: string) => void;
  queueKey: string;
  queuedItems: readonly BotQueuedMessage[];
  dispatchMode: BotComposerDispatchMode;
  setDispatchMode: (mode: BotComposerDispatchMode) => void;
  draft: string;
  setDraft: (update: string | ((value: string) => string)) => void;
  composerMultiline: boolean;
  draftDisabled: boolean;
  composerDisabled: boolean;
  clearComposerTypingTimer: () => void;
  composerState: 'idle' | 'focused' | 'typing';
  setComposerState: (state: BotComposerFormProps['composerState']) => void;
  responding: boolean;
  submittingTask: boolean;
  collecting: number;
  onSubmit: (event?: FormEvent, options?: { steer?: boolean }) => Promise<void> | void;
  activeCustodyTask?: BotTaskRecord | null;
  onSteerCustodyTask?: (text: string) => Promise<void>;
  onPauseCustodyTask?: () => Promise<void>;
  onResumeCustodyTask?: () => Promise<void>;
  onCancelCustodyTask?: () => Promise<void>;
}

const BotImageAttachmentThumb = memo(function BotImageAttachmentThumb({
  item,
  removeLabel,
  onRemove,
}: {
  item: BotAttachment;
  removeLabel: string;
  onRemove: () => void;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);

  useEffect(() => {
    const file = item.file;
    if (!file) return;
    const url = URL.createObjectURL(file);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [item.file]);

  if (!src) return null;
  const name = item.name;

  return (
    <li className="bot-attachment-thumb" title={item.path || name}>
      <button
        type="button"
        className="bot-attachment-thumb-open"
        aria-label={name}
        onClick={() => setPreviewOpen(true)}
      >
        <img src={src} alt={name} />
      </button>
      <button
        type="button"
        className="bot-attachment-thumb-remove"
        aria-label={`${removeLabel} ${name}`}
        onClick={onRemove}
      >
        <X aria-hidden="true" size={11} strokeWidth={2} />
      </button>
      {previewOpen && (
        <ImageLightbox src={src} filename={name} onClose={() => setPreviewOpen(false)} />
      )}
    </li>
  );
});

export function BotComposerForm({
  language,
  controller: c,
  taskLedger,
  botDisplayName,
  stageComposerRef,
  onOpenTasks,
  jumpToLatest,
  filePickerRef,
  composerInputRef,
  pickerGenerationRef,
  transferGenerationRef,
  composerTypingTimerRef,
  composingRef,
  revealReplyOnCloseRef,
  cliBacked,
  cliAttachmentHint,
  showJumpToBottom,
  stageCanvasOpen,
  stripTasks,
  taskNotice,
  setTaskNotice,
  voice,
  composerNotice,
  setComposerNotice,
  attachmentError,
  setAttachmentError,
  attachments,
  setAttachments,
  addAttachments,
  dockApproval,
  onApproveAll,
  approvalQueueBusy,
  bulkApprovalError,
  currentApprovals,
  approvalIndex,
  submittingApprovals,
  setSelectedApprovalKey,
  renderApprovalCard,
  pendingPrompt,
  scrolledAway,
  stageRunning,
  canvasTitle,
  latestAssistantPlainExcerpt,
  latestAssistantKey,
  closeStageCanvas,
  setDismissedReply,
  queueKey,
  queuedItems,
  dispatchMode: _dispatchMode,
  setDispatchMode,
  draft,
  setDraft,
  composerMultiline,
  draftDisabled,
  composerDisabled,
  clearComposerTypingTimer,
  composerState,
  setComposerState,
  responding,
  submittingTask,
  collecting,
  onSubmit,
  activeCustodyTask = null,
  onSteerCustodyTask,
  onPauseCustodyTask,
  onResumeCustodyTask,
  onCancelCustodyTask,
}: BotComposerFormProps) {
  const t = botStrings(language);
  const slashCompletion = useCompactSlashCompletion(
    draft,
    !composerDisabled && composerState !== 'idle',
    language,
    setDraft
  );
  const rewriteEnabled = useAppStore((state) => state.settings.composerTabRewriteEnabled === true);
  const rewriteSessionId = cliBacked ? null : c.activeSessionId;
  const awaitingSession = !!rewriteSessionId && c.activeSessionEpoch == null;
  const gitBranch = useComposerGitBranch(awaitingSession ? null : rewriteSessionId, c.workspace);
  const model = c.modelState?.selection;
  const modelConfigured = c.modelState?.catalog?.providers.some(
    (provider) =>
      provider.configured &&
      provider.slug === model?.provider &&
      provider.models.some((option) => option.model === model.model)
  );
  const rewriteDiscovery = useComposerRewriteDiscovery(
    awaitingSession ? '' : draft,
    modelConfigured,
    {
      profile: c.selectedProfile ?? null,
      sessionId: rewriteSessionId,
    }
  );
  const workspacePath = c.workspace ? canonicalWorkspaceRoot(c.workspace) : undefined;
  const rewrite = useComposerRewrite({
    enabled: rewriteEnabled && !composerDisabled && !awaitingSession,
    input: draft,
    sessionId: rewriteSessionId ?? 'oria-core-draft',
    profile: c.selectedProfile,
    modelProvider: model?.provider,
    modelName: model?.model,
    language,
    workspaceName: workspacePath?.split('/').filter(Boolean).at(-1),
    workspaceKey: workspacePath,
    gitBranch,
    recentTurns: c.thread.messages
      .filter(
        ({ role, pending, kind, text }) =>
          role !== 'system' && !pending && (!kind || kind === 'chat') && text.trim()
      )
      .slice(-2)
      .map(({ role, text }) => ({ role, summary: text })),
    botRole: botDisplayName,
    attachments: attachments.filter(({ kind }) => kind === 'file').map(({ name }) => name),
    onApply: (text) => {
      setDraft(text);
      requestAnimationFrame(() => {
        composerInputRef.current?.focus();
        composerInputRef.current?.setSelectionRange(text.length, text.length);
      });
    },
  });
  const hasContent = Boolean(draft.trim() || attachments.length);
  const canSubmit = hasContent && !submittingTask && !composerDisabled && collecting === 0;
  const custodyLive = isLiveCustodyStatus(activeCustodyTask?.status);
  const custodyPaused = activeCustodyTask?.status === 'paused';
  const [custodyActionBusy, setCustodyActionBusy] = useState(false);
  const submitCustodySteer = async () => {
    const trimmed = draft.trim();
    if (!trimmed || !onSteerCustodyTask || custodyActionBusy) return;
    setCustodyActionBusy(true);
    const prevDraft = draft;
    setDraft('');
    try {
      await onSteerCustodyTask(trimmed);
    } catch {
      setDraft((current) => current || prevDraft);
    } finally {
      setCustodyActionBusy(false);
    }
  };
  const showHandsFree = !hasContent && composerState === 'idle' && collecting === 0 && !custodyLive;
  const queueLabel = language === 'zh' ? '加入队列' : 'Queue';
  const steerLabel = language === 'zh' ? '调整方向' : 'Steer';
  const handsFreeStart = language === 'zh' ? '开始免手持语音输入' : 'Start hands-free voice';
  const handsFreeStop = language === 'zh' ? '结束免手持语音输入' : 'Finish hands-free voice';
  const handsFreeLabel = voice.finishing
    ? t.voiceFinishing
    : voice.listening
      ? handsFreeStop
      : handsFreeStart;
  return (
    <form
      onSubmit={(event) => {
        if (custodyLive) {
          event.preventDefault();
          void submitCustodySteer();
          return;
        }
        void onSubmit(event);
      }}
      ref={stageComposerRef}
      className="bot-composer-area"
      title={cliBacked ? cliAttachmentHint : undefined}
    >
      {showJumpToBottom && !pendingPrompt && !stageCanvasOpen && (
        <button
          type="button"
          className="bot-jump-bottom"
          aria-label={language === 'zh' ? '回到底部' : 'Jump to bottom'}
          aria-description={
            responding ? (language === 'zh' ? '伙伴正在回复' : 'The Bot is replying') : undefined
          }
          onClick={jumpToLatest}
        >
          <ArrowDown size={16} aria-hidden="true" />
        </button>
      )}
      <BotConversationTaskStrip
        language={language}
        tasks={stripTasks}
        controller={taskLedger}
        onOpenInbox={onOpenTasks}
        crossGroupTasks={
          c.selectedBot?.kind === 'direct'
            ? selectCrossGroupApprovalTasks(
                taskLedger.tasks,
                [c.selectedBot?.profile, c.selectedBot?.id],
                c.allCards
              )
            : undefined
        }
        cards={c.allCards}
        botName={botDisplayName}
        conversationKey={c.activeSessionId ?? c.selectedBot?.id ?? ''}
      />
      {taskNotice && (
        <p
          role={taskNotice.kind === 'error' ? 'alert' : 'status'}
          className={taskNotice.kind === 'error' ? 'bot-error' : 'bot-task-notice'}
          data-bot-task-notice
          style={taskNotice.openTasks ? { cursor: 'pointer' } : undefined}
          onClick={taskNotice.openTasks ? onOpenTasks : undefined}
        >
          {taskNotice.text}
        </p>
      )}
      {(voice.listening || voice.finishing) && (
        <div className="bot-voice-preview" role="status" aria-live="polite">
          <span>{voice.finishing ? t.voiceFinishing : t.voiceListening}</span>
          {voice.preview && <span className="bot-voice-preview-text">{voice.preview}</span>}
        </div>
      )}
      {voice.error && (
        <p role="alert" className="bot-error bot-voice-error">
          {voice.error}
        </p>
      )}
      {composerNotice && (
        <p role="status" className="bot-composer-notice">
          {composerNotice}
        </p>
      )}
      {attachmentError && (
        <p role="alert" className="bot-error">
          {attachmentError}
        </p>
      )}
      {attachments.length > 0 && (
        <ul className="bot-attachments" aria-label={t.attachments}>
          {attachments.map((item) => {
            const name = `${item.name}${item.kind === 'directory' ? '/' : ''}`;
            const remove = () =>
              setAttachments((value) => value.filter((entry) => entry.id !== item.id));
            if (item.kind === 'file' && item.file && isImageFilenameOrMime(item.name, item.type)) {
              return (
                <BotImageAttachmentThumb
                  key={item.id}
                  item={item}
                  removeLabel={t.removeAttachment}
                  onRemove={remove}
                />
              );
            }
            const Icon = item.kind === 'directory' ? Folder : Paperclip;
            return (
              <li key={item.id} className="bot-attachment-chip" title={item.path || name}>
                <Icon size={13} aria-hidden="true" />
                <span>{name}</span>
                <button type="button" aria-label={`${t.removeAttachment} ${name}`} onClick={remove}>
                  <X aria-hidden="true" size={14} strokeWidth={1.5} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <input
        ref={filePickerRef}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = '';
          const openedFor = pickerGenerationRef.current;
          pickerGenerationRef.current = null;
          if (!files.length) return;
          if (openedFor === transferGenerationRef.current)
            addAttachments({ files, items: [] } as unknown as DataTransfer);
        }}
      />
      {pendingPrompt && (scrolledAway || stageCanvasOpen) && (
        <button
          type="button"
          className="bot-clarify-jump"
          data-bot-clarify-jump
          onClick={() => {
            if (stageCanvasOpen) {
              closeStageCanvas();
              requestAnimationFrame(jumpToLatest);
            } else jumpToLatest();
          }}
        >
          <span aria-hidden="true">✦</span>
          <span>{language === 'zh' ? '等待补充信息 · 定位' : 'Needs your input · Jump'}</span>
        </button>
      )}
      {dockApproval && (
        <div
          className="bot-approval-dock"
          data-bot-approval-dock
          onKeyDown={(event) => {
            const key = `${dockApproval.sessionId}:${dockApproval.id}`;
            if (
              submittingApprovals[key] ||
              event.defaultPrevented ||
              event.repeat ||
              event.nativeEvent.isComposing ||
              event.currentTarget.querySelector('[data-approval-confirm="true"]')
            )
              return;
            if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
              const approveBtn = event.currentTarget.querySelector<HTMLButtonElement>(
                'button[data-approval-decision="once"], button[data-approval-action="approve"], .approval-btn-approve'
              );
              if (approveBtn) {
                event.preventDefault();
                approveBtn.click();
              }
            } else if (event.key === 'Escape') {
              const denyBtn = event.currentTarget.querySelector<HTMLButtonElement>(
                'button[data-approval-decision="deny"], button[data-approval-action="deny"], .approval-btn-deny'
              );
              if (denyBtn) {
                event.preventDefault();
                denyBtn.click();
              }
            }
          }}
        >
          <div className="bot-approval-dock-bar">
            {currentApprovals.length > 1 && (
              <div
                className="bot-approval-stepper"
                role="group"
                aria-label={language === 'zh' ? '待处理审批' : 'Pending approvals'}
              >
                <button
                  type="button"
                  aria-label={language === 'zh' ? '上一条审批' : 'Previous approval'}
                  disabled={approvalQueueBusy}
                  onClick={() => {
                    const previous =
                      currentApprovals[
                        (approvalIndex - 1 + currentApprovals.length) % currentApprovals.length
                      ];
                    setSelectedApprovalKey(`${previous.sessionId}:${previous.id}`);
                  }}
                >
                  <ArrowLeft aria-hidden="true" size={14} strokeWidth={1.5} />
                </button>
                <span aria-live="polite">
                  {approvalIndex + 1} / {currentApprovals.length}
                </span>
                <button
                  type="button"
                  aria-label={language === 'zh' ? '下一条审批' : 'Next approval'}
                  disabled={approvalQueueBusy}
                  onClick={() => {
                    const next = currentApprovals[(approvalIndex + 1) % currentApprovals.length];
                    setSelectedApprovalKey(`${next.sessionId}:${next.id}`);
                  }}
                >
                  <ArrowRight aria-hidden="true" size={14} strokeWidth={1.5} />
                </button>
              </div>
            )}
            <span className="bot-approval-shortcut-hint" data-bot-approval-shortcuts>
              {language === 'zh' ? '⌘↵ 批准 · Esc 拒绝' : '⌘↵ Approve · Esc Deny'}
            </span>
            {currentApprovals.length > 1 && (
              <button
                type="button"
                disabled={approvalQueueBusy || !onApproveAll}
                onClick={() => void onApproveAll?.()}
                className="rounded-full border border-border-subtle px-2.5 py-0.5 text-xs text-text-200 hover:bg-control-hover disabled:opacity-50"
              >
                {language === 'zh'
                  ? `全部批准 (${currentApprovals.length})`
                  : `Approve all (${currentApprovals.length})`}
              </button>
            )}
          </div>
          {bulkApprovalError && (
            <p role="alert" className="bot-interactive-error">
              {bulkApprovalError}
            </p>
          )}
          {renderApprovalCard(dockApproval)}
        </div>
      )}
      {stageCanvasOpen && !pendingPrompt && (stageRunning || latestAssistantPlainExcerpt) && (
        <div className="bot-stage-reply-pill" data-bot-stage-reply-pill>
          {stageRunning && <OriaThinkingMascot state="writing" size={14} />}
          <span className="bot-stage-reply-text" role="status">
            {stageRunning
              ? language === 'zh'
                ? `正在更新《${canvasTitle}》…`
                : `Updating “${canvasTitle}”…`
              : latestAssistantPlainExcerpt}
          </span>
          <button
            type="button"
            onClick={() => {
              revealReplyOnCloseRef.current = !stageRunning;
              closeStageCanvas();
            }}
          >
            {stageRunning
              ? language === 'zh'
                ? '回到对话'
                : 'Return to conversation'
              : language === 'zh'
                ? '查看完整回复'
                : 'View full reply'}
          </button>
          {!stageRunning && (
            <button
              type="button"
              aria-label={language === 'zh' ? '忽略回复提示' : 'Dismiss reply'}
              onClick={() => setDismissedReply(latestAssistantKey)}
            >
              <X size={13} aria-hidden="true" />
            </button>
          )}
        </div>
      )}
      <BotQueueDock
        language={language}
        items={queuedItems}
        onEdit={(id) => {
          const { state, message } = takeQueuedBotMessage(readBotQueues(), queueKey, id);
          if (!message) return;
          writeBotQueues(state);
          setDraft(message.text);
          setAttachments([...(message.attachments ?? [])]);
          setDispatchMode(message.mode ?? 'chat');
          composerInputRef.current?.focus();
        }}
        onRemove={(id) => writeBotQueues(removeQueuedBotMessage(readBotQueues(), queueKey, id))}
        onClear={() => writeBotQueues(clearBotQueue(readBotQueues(), queueKey))}
      />
      <ComposerRewriteFeedback
        rewrite={rewrite}
        discovery={rewriteDiscovery}
        language={language}
        enabled={rewriteEnabled}
        showPending
      />
      {custodyPaused && (
        <div className="bot-custody-paused-bar" role="status" data-custody-paused-bar>
          <span>
            {language === 'zh'
              ? '托管已暂停，当前可正常对话，随时可恢复'
              : 'Custody paused. Chat normally or resume anytime.'}
          </span>
          <div className="bot-custody-paused-bar-actions">
            {onCancelCustodyTask && (
              <button
                type="button"
                disabled={custodyActionBusy}
                onClick={async () => {
                  setCustodyActionBusy(true);
                  try {
                    await onCancelCustodyTask();
                  } finally {
                    setCustodyActionBusy(false);
                  }
                }}
              >
                {language === 'zh' ? '结束托管' : 'End custody'}
              </button>
            )}
            {onResumeCustodyTask && (
              <button
                type="button"
                className="bot-custody-resume-btn"
                disabled={custodyActionBusy}
                onClick={async () => {
                  setCustodyActionBusy(true);
                  try {
                    await onResumeCustodyTask();
                  } finally {
                    setCustodyActionBusy(false);
                  }
                }}
              >
                <Play size={11} aria-hidden="true" />
                {language === 'zh' ? '继续托管' : 'Resume'}
              </button>
            )}
          </div>
        </div>
      )}
      <div
        className="bot-composer"
        data-multiline={draft.includes('\n') || composerMultiline}
        data-custody-live={custodyLive || undefined}
        style={{ position: 'relative' }}
      >
        <CompactSlashCommandMenu {...slashCompletion} language={language} />
        <button
          type="button"
          aria-label={t.attachFiles}
          title={t.attachFiles}
          className="bot-composer-action bot-composer-attach"
          disabled={draftDisabled || custodyLive}
          onClick={() => {
            if (cliBacked) setAttachmentError(cliAttachmentHint);
            else {
              pickerGenerationRef.current = transferGenerationRef.current;
              filePickerRef.current?.click();
            }
          }}
        >
          <Plus size={18} aria-hidden="true" />
        </button>
        <textarea
          ref={composerInputRef}
          {...slashCompletion.inputProps}
          aria-label={t.message}
          placeholder={
            custodyLive
              ? language === 'zh'
                ? '托管中：输入补充要求将实时纠偏，不会中断任务…'
                : 'In custody: type guidance to steer without interrupting…'
              : stageCanvasOpen
                ? botStageComposerPlaceholder(canvasTitle, language)
                : `${t.message} ${botDisplayName}…`
          }
          rows={1}
          value={draft}
          onFocus={() => {
            clearComposerTypingTimer();
            setComposerState('focused');
          }}
          onBlur={() => {
            clearComposerTypingTimer();
            setComposerState('idle');
          }}
          onChange={(event) => {
            slashCompletion.reset();
            voice.cancel();
            setDraft(event.target.value);
            clearComposerTypingTimer();
            setComposerState(event.target.value ? 'typing' : 'focused');
            if (event.target.value)
              composerTypingTimerRef.current = setTimeout(() => {
                composerTypingTimerRef.current = null;
                setComposerState('focused');
              }, 900);
            if (taskNotice) setTaskNotice(null);
            setComposerNotice('');
          }}
          disabled={draftDisabled}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={() => {
            composingRef.current = false;
          }}
          onKeyDown={(event) => {
            if (
              event.nativeEvent.isComposing ||
              composingRef.current ||
              event.nativeEvent.keyCode === 229
            )
              return;
            if (slashCompletion.handleKeyDown(event)) return;
            if (handleComposerRewritePreviewKey(event, rewrite)) return;
            if (
              rewriteEnabled &&
              draft.trim() &&
              event.key === 'Tab' &&
              !event.shiftKey &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.altKey
            ) {
              event.preventDefault();
              rewriteDiscovery.dismiss();
              rewrite.request();
              return;
            }
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              if (custodyLive) {
                void submitCustodySteer();
              } else {
                void onSubmit(undefined, { steer: event.metaKey || event.ctrlKey });
              }
            }
          }}
        />
        <button
          type="button"
          data-bot-voice-toggle
          data-listening={voice.listening}
          aria-label={
            voice.finishing
              ? t.voiceFinishing
              : voice.listening
                ? t.dictationStop
                : t.dictationStart
          }
          title={
            voice.finishing
              ? t.voiceFinishing
              : voice.listening
                ? t.dictationStop
                : t.dictationStart
          }
          aria-pressed={voice.listening}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            void voice.toggle();
          }}
          className="bot-composer-action bot-composer-mic"
        >
          <Mic size={16} aria-hidden="true" />
        </button>
        {custodyLive ? (
          <div className="bot-custody-composer-controls" data-custody-composer-controls>
            {draft.trim() && onSteerCustodyTask && (
              <button
                type="submit"
                disabled={custodyActionBusy}
                onMouseDown={(event) => event.preventDefault()}
                className="bot-custody-composer-control bot-custody-composer-control--steer"
              >
                {language === 'zh' ? '纠偏' : 'Steer'}
              </button>
            )}
            {onPauseCustodyTask && (
              <button
                type="button"
                disabled={custodyActionBusy}
                onMouseDown={(event) => event.preventDefault()}
                onClick={async () => {
                  setCustodyActionBusy(true);
                  try {
                    await onPauseCustodyTask();
                  } finally {
                    setCustodyActionBusy(false);
                  }
                }}
                className="bot-custody-composer-control"
              >
                <Pause size={12} aria-hidden="true" />
                {language === 'zh' ? '暂停' : 'Pause'}
              </button>
            )}
            {onCancelCustodyTask && (
              <button
                type="button"
                disabled={custodyActionBusy}
                onMouseDown={(event) => event.preventDefault()}
                onClick={async () => {
                  setCustodyActionBusy(true);
                  try {
                    await onCancelCustodyTask();
                  } finally {
                    setCustodyActionBusy(false);
                  }
                }}
                className="bot-custody-composer-control"
              >
                <Square size={11} aria-hidden="true" />
                {language === 'zh' ? '终止' : 'Stop'}
              </button>
            )}
          </div>
        ) : (
          <>
            {responding && hasContent && (
              <div className="flex shrink-0 items-center gap-0.5">
                <button
                  type="submit"
                  disabled={
                    !canSubmit ||
                    voice.listening ||
                    voice.finishing ||
                    queuedItems.length >= BOT_QUEUE_LIMIT - Number(queueDispatching.has(queueKey))
                  }
                  aria-keyshortcuts="Enter"
                  title={`${queueLabel} (Enter)`}
                  onMouseDown={(event) => event.preventDefault()}
                  className="h-8 rounded-full px-2 text-xs text-text-200 hover:bg-control-hover disabled:opacity-50"
                >
                  {queueLabel}
                </button>
                <button
                  type="button"
                  disabled={!canSubmit || voice.listening || voice.finishing}
                  aria-keyshortcuts="Meta+Enter Control+Enter"
                  title={`${steerLabel} (⌘/Ctrl+Enter)`}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => void onSubmit(undefined, { steer: true })}
                  className="h-8 rounded-full px-2 text-xs text-text-200 hover:bg-control-hover disabled:opacity-50"
                >
                  {steerLabel}
                </button>
              </div>
            )}
            {responding ? (
              <button
                type="button"
                aria-label={t.stop}
                title={t.stop}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  void c.stopTurn();
                }}
                disabled={!c.activeSessionId}
                className="bot-send bot-send--stop"
              >
                <Square size={13} fill="currentColor" aria-hidden="true" />
              </button>
            ) : showHandsFree ? (
              <button
                type="button"
                aria-label={handsFreeLabel}
                title={handsFreeLabel}
                aria-pressed={voice.listening}
                disabled={draftDisabled || submittingTask || voice.finishing}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => void voice.toggle({ handsFree: true })}
                className="bot-send bot-send--voice"
              >
                <AudioLines size={17} aria-hidden="true" />
              </button>
            ) : (
              <button
                type="submit"
                aria-label={t.send}
                title={t.send}
                disabled={!canSubmit}
                onMouseDown={(event) => event.preventDefault()}
                className="bot-send"
              >
                <ArrowUp size={17} aria-hidden="true" />
              </button>
            )}
          </>
        )}
      </div>
    </form>
  );
}
