import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Loader2, MessageSquare, Plus, Send, X } from 'lucide-react';
import type { AppSettings } from '../../../types';
import type { MessageSource, ProjectItem } from '../../../entities/session';
import { formatTime, shouldSubmitMultilineInput } from '../../../shared/utils';
import { useEdgeResize } from '../../../shared/hooks/useEdgeResize';
import { dispatchComposerDiagnostic } from '../../../shared/events/workbenchEvents';
import { ConfirmDialog } from '../../../shared/ui/ConfirmDialog';
import {
  readSideChatCloseSkipConfirm,
  sideChatCloseConfirmT,
  writeSideChatCloseSkipConfirm,
} from '../model/sideChatCloseConfirm';

type SideChatApprovalChoice = Parameters<
  Window['electronAPI']['oriaCore']['respondApproval']
>[0]['choice'];

interface SideChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: Date;
  source?: MessageSource;
  pendingRequest?: {
    kind: 'clarify' | 'approval' | 'sudo' | 'secret';
    choices?: SideChatApprovalChoice[];
  };
}

interface SideChatPanelProps {
  language: AppSettings['language'];
  parentTitle: string;
  selectedProject?: ProjectItem;
  placement?: 'right' | 'bottom';
  embedded?: boolean;
  messages: SideChatMessage[];
  input: string;
  isResponding: boolean;
  streamingText: string;
  error?: string;
  onInputChange: (value: string) => void;
  onSend: () => void;
  onSendToMainChat?: (answer: string) => void;
  onClear: () => void;
  onClose: () => void;
  width?: number;
  minWidth?: number;
  maxWidth?: number;
  height?: number;
  minHeight?: number;
  maxHeight?: number;
  closeThreshold?: number;
  onWidthChange?: (width: number) => void;
  onHeightChange?: (height: number) => void;
}

const copy = {
  zh: {
    title: '侧边提问',
    emptyTitle: '\u5f00\u542f\u4e00\u6b21\u65c1\u8def\u63d0\u95ee',
    emptyDesc: '\u8be2\u95ee\u80cc\u666f\u3001\u6b65\u9aa4\u6216\u8f7b\u91cf\u60f3\u6cd5',
    inputPlaceholder: '\u95ee\u4e00\u4e2a\u65c1\u8def\u95ee\u9898...',
    send: '\u53d1\u9001\u4fa7\u8fb9\u804a\u5929',
    respond: '回复请求',
    needsResponse: '需要回复才能继续',
    responsePlaceholder: '输入回复...',
    privatePlaceholder: '输入私密回复...',
    approvalPlaceholder: '选择审批选项',
    approvalLabels: { once: '仅此次', session: '本次会话', always: '始终允许', deny: '拒绝' },
    alwaysExplanation: '保存此操作的允许规则，本次会话结束后仍生效。',
    confirmAlways: '确认始终允许',
    cancel: '取消',
    close: '\u5173\u95ed\u4fa7\u8fb9\u804a\u5929',
    newQuestion: '新建提问',
    sendToMainChat: '插入主对话',
    resizePanel:
      '\u62d6\u52a8\u8c03\u6574\u9762\u677f\u5927\u5c0f\uff0c\u53cc\u51fb\u6062\u590d\u9ed8\u8ba4\u5c3a\u5bf8',
    responding: '\u6b63\u5728\u56de\u7b54',
    context: '\u53c2\u8003\u4e3b\u5bf9\u8bdd',
    noProject: '\u65e0\u9879\u76ee\u5bf9\u8bdd',
    sendHint: 'Enter \u53d1\u9001\uff0cShift+Enter \u6362\u884c',
  },
  en: {
    title: 'Side Question',
    emptyTitle: 'Ask without interrupting',
    emptyDesc: 'Ask about context, a step, or a lightweight idea',
    inputPlaceholder: 'Ask a side question...',
    send: 'Send side chat',
    respond: 'Respond to request',
    needsResponse: 'A response is needed to continue',
    responsePlaceholder: 'Enter your response...',
    privatePlaceholder: 'Enter a private response...',
    approvalPlaceholder: 'Choose an approval response',
    approvalLabels: {
      once: 'Allow once',
      session: 'Allow for this session',
      always: 'Always allow',
      deny: 'Deny',
    },
    alwaysExplanation: 'Save an allow rule for this operation, including future sessions.',
    confirmAlways: 'Confirm always allow',
    cancel: 'Cancel',
    close: 'Close side chat',
    newQuestion: 'New Question',
    sendToMainChat: 'Send to Main Chat',
    resizePanel: 'Drag to resize panel, double-click to reset',
    responding: 'Responding',
    context: 'Referencing main thread',
    noProject: 'Projectless chat',
    sendHint: 'Enter to send, Shift+Enter for newline',
  },
};

export function SideChatPanel({
  language,
  parentTitle,
  selectedProject,
  placement = 'right',
  embedded = false,
  messages,
  input,
  isResponding,
  streamingText,
  error,
  onInputChange,
  onSend,
  onSendToMainChat,
  onClear,
  onClose,
  width = 460,
  minWidth = 320,
  maxWidth = 920,
  height = 300,
  minHeight = 180,
  maxHeight = 620,
  closeThreshold,
  onWidthChange,
  onHeightChange,
}: SideChatPanelProps) {
  const t = copy[language === 'zh' ? 'zh' : 'en'];
  const confirmT = sideChatCloseConfirmT(language);
  const textareaRef = useRef<HTMLTextAreaElement | HTMLInputElement | HTMLSelectElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sendButtonRef = useRef<HTMLButtonElement>(null);
  const pendingRequest = [...messages]
    .reverse()
    .find((message) => message.pendingRequest)?.pendingRequest;
  const sensitive = pendingRequest?.kind === 'sudo' || pendingRequest?.kind === 'secret';
  const canSend = (sensitive ? input.length : input.trim().length) > 0 && !isResponding;
  const approvalChoices: SideChatApprovalChoice[] = pendingRequest?.choices?.length
    ? pendingRequest.choices
    : ['once', 'session', 'always', 'deny'];
  const inputPlaceholder = sensitive
    ? t.privatePlaceholder
    : pendingRequest
      ? t.responsePlaceholder
      : t.inputPlaceholder;
  const isBottomPlacement = placement === 'bottom';
  const hasSideChatContent = messages.length > 0 || Boolean(streamingText || input);
  const projectLabel = selectedProject?.name || t.noProject;
  // 关闭确认门（契约 §2.3 / §4.1，2026-08-27 补批）：仅浮层形态在此启用；
  // 嵌入右栏形态走 shell 层 tab 门（OriaCoreChatShell.closeWorkspaceTab），不双弹。
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);
  const [confirmingAlways, setConfirmingAlways] = useState(false);
  const alwaysPending = pendingRequest?.kind === 'approval' && input === 'always';
  const requestClose = () => {
    if (!embedded && !readSideChatCloseSkipConfirm()) setCloseConfirmOpen(true);
    else onClose();
  };
  useEffect(() => {
    if (!alwaysPending && confirmingAlways) setConfirmingAlways(false);
  }, [alwaysPending, confirmingAlways]);
  const closeAlwaysConfirmation = () => {
    setConfirmingAlways(false);
    queueMicrotask(() => sendButtonRef.current?.focus());
  };
  // Every submit gesture (form submit, Enter/Ctrl+Enter, the send button) funnels through
  // submitSideChat, and the send affordance is disabled while the confirmation is open, so
  // only confirmAlwaysGrant can reach onSend() then — the same shape ApprovalCard uses.
  const submitSideChat = () => {
    if (!canSend || confirmingAlways) return;
    // A permanent grant needs one more explicit confirmation; one-shot answers stay one click.
    if (alwaysPending) {
      setConfirmingAlways(true);
      return;
    }
    onSend();
  };
  const confirmAlwaysGrant = () => {
    if (!canSend || !alwaysPending) return;
    setConfirmingAlways(false);
    onSend();
  };
  const { panelRef, resizeHandleRef, isResizing, handleResizeStart, handleResizeReset } =
    useEdgeResize({
      edge: isBottomPlacement ? 'top' : 'left',
      currentSize: isBottomPlacement ? height : width,
      defaultSize: isBottomPlacement ? 300 : 460,
      minSize: isBottomPlacement ? minHeight : minWidth,
      maxSize: isBottomPlacement ? maxHeight : maxWidth,
      closeThreshold,
      onSizeChange: isBottomPlacement ? onHeightChange : onWidthChange,
      onRequestClose: requestClose,
    });

  const sendToMainChat = (answer: string) => {
    if (onSendToMainChat) {
      onSendToMainChat(answer);
      return;
    }
    // The embedded caller shares the active session with the main composer.
    const sessionId = panelRef.current?.closest<HTMLElement>('[data-oria-core-active-session-id]')
      ?.dataset.oriaCoreActiveSessionId;
    if (sessionId) dispatchComposerDiagnostic({ sessionId, summary: answer });
  };

  useEffect(() => {
    textareaRef.current?.focus();
  }, []);

  useEffect(() => {
    scrollRef.current?.scrollTo?.({ top: scrollRef.current.scrollHeight });
  }, [messages, streamingText]);

  const editorProps = {
    value: input,
    onChange: (
      event: React.ChangeEvent<HTMLTextAreaElement | HTMLInputElement | HTMLSelectElement>
    ) => onInputChange(event.target.value),
    onKeyDown: (
      event: React.KeyboardEvent<HTMLTextAreaElement | HTMLInputElement | HTMLSelectElement>
    ) => {
      if (!shouldSubmitMultilineInput(event)) return;
      event.preventDefault();
      submitSideChat();
    },
    placeholder: inputPlaceholder,
    'aria-label': inputPlaceholder,
    'data-side-chat-input': true,
    className: isBottomPlacement
      ? 'max-h-20 min-h-[40px] flex-1 resize-none bg-transparent px-1 py-1.5 text-sm leading-5 text-[var(--oria-text-primary)] outline-none placeholder:text-[var(--oria-text-muted)]'
      : 'max-h-24 min-h-[64px] w-full resize-none bg-transparent px-3 py-2.5 text-sm leading-5 text-[var(--oria-text-primary)] outline-none placeholder:text-[var(--oria-text-muted)]',
  };
  const editor =
    pendingRequest?.kind === 'approval' ? (
      <select
        {...editorProps}
        aria-label={t.approvalPlaceholder}
        ref={(node) => {
          textareaRef.current = node;
        }}
      >
        <option value="">{t.approvalPlaceholder}</option>
        {approvalChoices.map((choice) => (
          <option key={choice} value={choice}>
            {t.approvalLabels[choice]}
          </option>
        ))}
      </select>
    ) : sensitive ? (
      <input
        {...editorProps}
        type="password"
        autoComplete="off"
        ref={(node) => {
          textareaRef.current = node;
        }}
      />
    ) : (
      <textarea
        {...editorProps}
        ref={(node) => {
          textareaRef.current = node;
        }}
      />
    );

  return (
    <>
      <aside
        ref={panelRef}
        className={
          embedded
            ? 'flex h-full min-h-0 w-full flex-col overflow-hidden bg-transparent'
            : isBottomPlacement
              ? `relative flex w-full shrink-0 flex-col overflow-hidden border-t border-border-subtle surface-panel shadow-workspace ${isResizing ? 'select-none' : ''}`
              : `relative flex h-full shrink-0 flex-col border-l border-border-subtle surface-panel shadow-workspace ${isResizing ? 'select-none' : ''}`
        }
        style={
          embedded
            ? undefined
            : isBottomPlacement
              ? {
                  height,
                  minHeight: height,
                  maxHeight: height,
                  flex: `0 0 ${height}px`,
                }
              : {
                  width,
                  minWidth: width,
                  maxWidth: width,
                  flex: `0 0 ${width}px`,
                }
        }
        data-side-chat-panel
        data-side-chat-placement={placement}
        data-side-chat-shell
      >
        {!embedded && isBottomPlacement ? (
          <div
            ref={resizeHandleRef}
            data-side-chat-resize-handle="bottom"
            className="group absolute -top-2 left-0 z-resize-handle flex h-4 w-full touch-none cursor-row-resize items-center justify-center"
            title={t.resizePanel}
            onPointerDown={handleResizeStart}
            onDoubleClick={handleResizeReset}
          >
            <span
              className={`h-[3px] w-full rounded-full transition-colors ${
                isResizing
                  ? 'bg-accent/45 opacity-100'
                  : 'bg-border-subtle opacity-60 group-hover:bg-accent/30 group-hover:opacity-100'
              }`}
            />
          </div>
        ) : !embedded ? (
          <div
            ref={resizeHandleRef}
            data-side-chat-resize-handle="right"
            className="group absolute -left-2 top-0 z-resize-handle flex h-full w-4 touch-none cursor-col-resize items-center justify-center"
            title={t.resizePanel}
            onPointerDown={handleResizeStart}
            onDoubleClick={handleResizeReset}
          >
            <span
              className={`h-full w-[3px] rounded-full transition-colors ${
                isResizing
                  ? 'bg-accent/45 opacity-100'
                  : 'bg-border-subtle opacity-60 group-hover:bg-accent/30 group-hover:opacity-100'
              }`}
            />
          </div>
        ) : null}
        {!embedded && isResizing && (
          <div
            aria-hidden
            className={`absolute inset-0 z-resize-shield bg-transparent ${isBottomPlacement ? 'cursor-row-resize' : 'cursor-col-resize'}`}
            data-side-chat-resize-shield
          />
        )}

        {embedded ? (
          <div
            className="relative z-sticky flex h-[38px] shrink-0 items-center gap-2 border-b border-[var(--oria-border-hairline)] px-2.5"
            data-side-chat-header
          >
            <h2 className="sr-only">{t.title}</h2>
            <div
              className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-text-500"
              data-side-chat-context-bar
            >
              <span className="shrink-0 text-text-400">{t.context}</span>
              <span className="min-w-0 truncate text-text-300">{parentTitle}</span>
              <span className="shrink-0 text-text-500">/</span>
              <span className="min-w-0 truncate">{projectLabel}</span>
            </div>
            <button
              type="button"
              onClick={() => {
                onClear();
                queueMicrotask(() => textareaRef.current?.focus());
              }}
              disabled={!hasSideChatContent}
              aria-label={t.newQuestion}
              title={t.newQuestion}
              className="no-drag flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-text-400 transition-colors hover:bg-control-hover hover:text-text-100 disabled:opacity-40"
              data-side-chat-clear
            >
              <Plus size={13} aria-hidden />
            </button>
          </div>
        ) : (
          <>
            <div
              className={`relative z-sticky flex shrink-0 items-center gap-2 border-b border-border-subtle pl-2.5 ${
                isBottomPlacement ? 'h-10 pr-2.5' : 'draggable h-toolbar pr-[90px]'
              }`}
              data-side-chat-header
            >
              <div
                className="flex min-w-0 flex-1 items-center gap-1.5 text-text-100"
                data-side-chat-tab
              >
                <MessageSquare size={14} className="shrink-0 text-text-400" aria-hidden />
                <h2 className="truncate text-xs font-medium">{t.title}</h2>
              </div>
              <button
                type="button"
                onClick={() => {
                  onClear();
                  queueMicrotask(() => textareaRef.current?.focus());
                }}
                disabled={!hasSideChatContent}
                className="no-drag flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-xs text-text-400 hover:bg-control-hover hover:text-text-100 disabled:opacity-40"
                data-side-chat-clear
              >
                <Plus size={13} aria-hidden />
                {t.newQuestion}
              </button>
              <button
                type="button"
                onClick={requestClose}
                className="no-drag flex h-7 w-7 items-center justify-center rounded-md text-text-500 hover:bg-control-hover hover:text-text-100"
                title={t.close}
                aria-label={t.close}
                data-side-chat-tab-close
              >
                <X size={13} aria-hidden />
              </button>
            </div>

            <div
              className={`flex shrink-0 items-center gap-1.5 border-b border-border-subtle px-2.5 py-1.5 text-[11px] text-text-500 ${
                isBottomPlacement ? 'justify-center' : ''
              }`}
              data-side-chat-context-bar
            >
              <span className="shrink-0 text-text-400">{t.context}</span>
              <span className="min-w-0 truncate text-text-300">{parentTitle}</span>
              <span className="shrink-0 text-text-500">/</span>
              <span className="min-w-0 truncate">{projectLabel}</span>
            </div>
          </>
        )}

        <div
          ref={scrollRef}
          className={`min-h-0 flex-1 overflow-y-auto px-3 ${embedded ? 'py-3' : 'py-2.5'} ${isBottomPlacement ? 'mx-auto w-full max-w-4xl' : ''}`}
        >
          {messages.length === 0 && !streamingText ? (
            <div
              className={`mx-auto flex max-w-[360px] flex-col items-center justify-center gap-2 px-4 text-center text-text-500 ${
                embedded ? 'h-full min-h-[160px]' : isBottomPlacement ? 'mt-3' : 'mt-6'
              }`}
              data-side-chat-empty
            >
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-control/60 text-text-400">
                <MessageSquare size={16} />
              </span>
              <span className="min-w-0">
                <span className="block text-[13px] font-medium text-text-200">{t.emptyTitle}</span>
                <span className="mt-0.5 block text-[12px] leading-5 text-text-500">
                  {t.emptyDesc}
                </span>
              </span>
            </div>
          ) : (
            <div className="space-y-2.5">
              {messages.map((message) => (
                <div
                  data-side-chat-message-id={message.id}
                  key={message.id}
                  className={`flex ${message.role === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  <div
                    className={`max-w-[86%] rounded-lg px-3 py-2 text-sm leading-6 ${
                      message.role === 'user'
                        ? 'bg-accent/90 text-accent-fg'
                        : 'border border-[var(--oria-border-hairline)] bg-control/30 text-text-100'
                    }`}
                  >
                    <div className="whitespace-pre-wrap break-words">{message.content}</div>
                    <div
                      className={`mt-1 flex flex-wrap items-center gap-x-3 text-[10px] ${message.role === 'user' ? 'text-accent-fg' : 'text-text-500'}`}
                    >
                      {formatTime(message.timestamp, language === 'zh' ? 'zh-CN' : 'en-US')}
                      {message.role === 'assistant' &&
                        !message.pendingRequest &&
                        message.content.trim() && (
                          <button
                            type="button"
                            onClick={() => sendToMainChat(message.content)}
                            className="inline-flex items-center gap-1 rounded px-1.5 leading-5 text-text-400 hover:bg-control-hover hover:text-text-100"
                          >
                            <ArrowUpRight size={12} aria-hidden />
                            {t.sendToMainChat}
                          </button>
                        )}
                    </div>
                  </div>
                </div>
              ))}
              {streamingText ? (
                <div className="flex justify-start">
                  <div className="max-w-[86%] rounded-lg border border-[var(--oria-border-hairline)] bg-control/30 px-3 py-2 text-sm leading-6 text-text-100">
                    <div className="whitespace-pre-wrap break-words">
                      {streamingText}
                      {isResponding ? (
                        <span className="ml-0.5 inline-block h-4 w-0.5 animate-pulse bg-accent align-text-bottom" />
                      ) : null}
                    </div>
                  </div>
                </div>
              ) : null}
            </div>
          )}
        </div>

        {error ? (
          <div className="mx-2.5 mb-2 rounded-md border border-danger/25 bg-danger/10 px-3 py-2 text-xs text-danger">
            {error}
          </div>
        ) : null}

        {pendingRequest ? (
          <div
            role="status"
            className="mx-2.5 mb-2 rounded-md border border-[var(--oria-border-hairline)] bg-[var(--oria-surface-floating)] px-3 py-2 text-xs text-[var(--oria-text-primary)]"
          >
            {t.needsResponse}
          </div>
        ) : null}

        {alwaysPending ? (
          <div
            role={confirmingAlways ? 'group' : undefined}
            aria-label={confirmingAlways ? t.confirmAlways : undefined}
            data-side-chat-always-confirmation
            className="mx-2.5 mb-2 rounded-md border border-[var(--oria-border-hairline)] bg-[var(--oria-surface-floating)] px-3 py-2 text-xs text-[var(--oria-text-primary)]"
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || event.defaultPrevented) return;
              event.preventDefault();
              event.stopPropagation();
              closeAlwaysConfirmation();
            }}
          >
            <p data-side-chat-always-explanation>{t.alwaysExplanation}</p>
            {confirmingAlways ? (
              <div className="mt-2 flex items-center gap-2">
                <button
                  type="button"
                  autoFocus
                  data-side-chat-always-confirm
                  className="rounded-md bg-accent px-2 py-1 text-xs text-accent-fg hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                  onClick={confirmAlwaysGrant}
                >
                  {t.confirmAlways}
                </button>
                <button
                  type="button"
                  className="px-1 py-1 text-xs text-[var(--oria-text-muted)] underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                  onClick={closeAlwaysConfirmation}
                >
                  {t.cancel}
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        <form
          className={`shrink-0 ${embedded ? 'p-2' : 'border-t border-border-subtle p-2.5'} ${isBottomPlacement ? 'mx-auto w-full max-w-4xl' : ''}`}
          onSubmit={(event) => {
            event.preventDefault();
            submitSideChat();
          }}
        >
          {isBottomPlacement ? (
            <div className="flex items-end gap-2 rounded-lg border border-border-subtle bg-app px-2 py-2 shadow-control focus-within:border-accent/45 focus-within:ring-2 focus-within:ring-accent/10">
              {editor}
              <div className="flex shrink-0 items-center gap-2 pb-0.5">
                <div className="hidden items-center gap-1.5 text-[11px] text-text-500 sm:flex">
                  {isResponding ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <span className="h-1.5 w-1.5 rounded-full bg-accent" />
                  )}
                  <span>
                    {isResponding ? t.responding : pendingRequest ? t.needsResponse : t.context}
                  </span>
                </div>
                <button
                  type="submit"
                  ref={sendButtonRef}
                  disabled={!canSend || confirmingAlways}
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-accent text-accent-fg transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-40"
                  aria-label={pendingRequest ? t.respond : t.send}
                  title={t.sendHint}
                  data-side-chat-send
                >
                  {isResponding ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <Send size={14} />
                  )}
                </button>
              </div>
            </div>
          ) : (
            <div
              className={`border bg-app shadow-control focus-within:border-accent/50 focus-within:ring-2 focus-within:ring-accent/10 ${
                embedded
                  ? 'rounded-2xl border-[var(--oria-border-hairline)] bg-control/25'
                  : 'rounded-lg border-border-subtle'
              }`}
            >
              {editor}
              <div className="flex items-center justify-between gap-2 border-t border-[var(--oria-border-hairline)] px-2.5 py-1.5">
                <div className="flex items-center gap-1.5 text-[11px] text-text-500">
                  {isResponding ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <span className="h-1.5 w-1.5 rounded-full bg-accent" />
                  )}
                  <span>
                    {isResponding ? t.responding : pendingRequest ? t.needsResponse : t.context}
                  </span>
                </div>
                <button
                  type="submit"
                  ref={sendButtonRef}
                  disabled={!canSend || confirmingAlways}
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-accent text-accent-fg transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-40"
                  aria-label={pendingRequest ? t.respond : t.send}
                  title={t.sendHint}
                  data-side-chat-send
                >
                  {isResponding ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <Send size={14} />
                  )}
                </button>
              </div>
            </div>
          )}
        </form>
      </aside>
      {closeConfirmOpen ? (
        <ConfirmDialog
          title={confirmT.title}
          message={confirmT.description}
          confirmLabel={confirmT.confirm}
          cancelLabel={confirmT.cancel}
          dontAskAgainLabel={confirmT.dontAskAgain}
          onConfirm={(dontAskAgain) => {
            if (dontAskAgain) writeSideChatCloseSkipConfirm(true);
            setCloseConfirmOpen(false);
            onClose();
          }}
          onCancel={() => setCloseConfirmOpen(false)}
        />
      ) : null}
    </>
  );
}
