import { userProposalDecision } from '../../../shared/utils/userMessageDisplayText';
import { ProposalDecisionPill } from '../../../shared/ui/ProposalDecisionPill';
import { dispatchTerminalCommand } from '../../../shared/events/workbenchEvents';
import { Check, Copy, GitFork, Pencil, X } from 'lucide-react';
import { memo, useState, useMemo, type ReactNode } from 'react';
import { copyText, formatRelativeTime, formatTime } from '../../../shared/utils';
import {
  displayText,
  shouldSubmitMultilineInput,
  userMessageDisplayText,
} from '../../../shared/utils';
import { sourceLabels } from '../../../shared/ui';
import { MarkdownRenderer, type FileArtifactTarget } from './MarkdownRenderer';
import { normalizeMarkdownOutput } from '../model/normalizeMarkdownOutput';
import { DirectiveChip } from './DirectiveChip';
import { DirectiveChipActions, useDirectivePillHost } from './DirectiveChipActions';
import { splitDirectiveText } from './remarkDirectiveChips';

import { executeFileOpen } from './fileOpenRouting';
import type { WorkspaceTarget } from './workspaceNavigation';
import { tLang } from '../../../shared/i18n';

function openFileInEditor(
  filePath: string,
  onNavigateWorkspace?: (target: WorkspaceTarget) => void,
  onOpenPreview?: (filePath: string) => void
) {
  if (onNavigateWorkspace) {
    onNavigateWorkspace({
      view: 'file',
      source: 'manual',
      artifact: { type: 'file', path: filePath },
    });
    return;
  }
  executeFileOpen(filePath, {
    // A system-editor fallback requires an explicit task session. Without one,
    // keep the action in the renderer instead of inventing an empty workspace.
    onOpenPreview,
  });
}
import { MessageRenderBoundary } from './MessageRenderBoundary';
import { PlanSteps } from './PlanSteps';
import { PromptCacheProofBadge } from './PromptCacheProofBadge';
import { CollapsibleResponse } from '../../../features/response-summary';
import type { ChatMessage } from '../types';
import type { AppSettings } from '../../../types';
import type { Locale } from '../../../shared/i18n';
import { resolveLocale } from '../../../shared/i18n';

export type EditAndRegenerate = (
  id: string,
  content: string
) => void | boolean | Promise<void | boolean>;

interface MessageBubbleProps {
  message: ChatMessage;
  hideTimestamp?: boolean;
  hideProposalDecision?: boolean;
  hidePlanSteps?: boolean;
  language: AppSettings['language'];
  expandedItemState?: Record<string, boolean>;
  isExecutingPlan?: boolean;
  onOpenPreview?: (filePath?: string) => void;
  onEditAndRegenerate?: EditAndRegenerate;
  onApplyPlan?: (id: string) => void;
  onExpandedItemChange?: (id: string, expanded: boolean) => void;
  onNavigateWorkspace?: (target: WorkspaceTarget) => void;
  onOpenSession?: (sessionId: string) => void;
  fileArtifacts?: FileArtifactTarget[];
  sessionId?: string;
  onOpenArtifact?: (artifactId: string) => void;
  /** Codex "branch to new chat"：以该消息为界分叉出新会话（仅 assistant 气泡）。 */
  onBranchToNewChat?: (messageId: string) => void;
  /** Only the final assistant body in a completed user turn owns its actions. */
  showActions?: boolean;
  footerBeforeMeta?: ReactNode;
  hoistProposals?: boolean;
}

const copy = {
  zh: {
    edit: '\u7f16\u8f91',
    copy: '\u590d\u5236',
    copied: '\u5df2\u590d\u5236',
    cancel: '\u53d6\u6d88',
    resend: '\u91cd\u65b0\u53d1\u9001',
    sourceNewccNative: 'Oria \u539f\u751f',
    sourceFallback: '\u5907\u7528\u901a\u9053',
    sourcePreview: '\u6d4f\u89c8\u5668\u9884\u89c8',
    sourceWebSearch: '\u7f51\u7edc\u641c\u7d22',
    sourceCodeSearch: '\u4ee3\u7801\u641c\u7d22',
    sourceFileRead: '\u6587\u4ef6\u8bfb\u53d6',
    sourceTerminal: '\u7ec8\u7aef',
    sourceMcpTool: 'MCP \u5de5\u5177',
  },
  en: {
    edit: 'Edit',
    copy: 'Copy',
    copied: 'Copied',
    cancel: 'Cancel',
    resend: 'Resend',
    sourceNewccNative: 'Oria Native',
    sourceFallback: 'Fallback',
    sourcePreview: 'Browser preview',
    sourceWebSearch: 'Web search',
    sourceCodeSearch: 'Code search',
    sourceFileRead: 'File read',
    sourceTerminal: 'Terminal',
    sourceMcpTool: 'MCP tool',
  },
} satisfies Record<Locale, Record<string, string>>;

function UserMessageContent({
  content,
  language,
  onOpenFile,
  onOpenSession,
}: {
  content: string;
  language: AppSettings['language'];
  onOpenFile?: (filePath: string) => void;
  onOpenSession?: (sessionId: string) => void;
}) {
  const locale = resolveLocale(language);
  const { anchor, actions, handleChipHover, hidePill, hideSoon, cancelHide } = useDirectivePillHost(
    { onOpenFile, onOpenSession },
    locale
  );
  const parts = splitDirectiveText(content);
  return (
    <div className="whitespace-pre-wrap text-lg leading-6 text-text-200 [overflow-wrap:anywhere]">
      {parts.map((part, index) =>
        typeof part === 'string' ? (
          <span key={index}>{part}</span>
        ) : (
          <DirectiveChip
            key={index}
            kind={part.kind}
            value={part.value}
            display={part.display}
            action={actions[part.kind]}
            onHoverChange={(hovered, rect) => handleChipHover(part.kind, part.value, hovered, rect)}
          />
        )
      )}
      <DirectiveChipActions
        anchor={anchor}
        locale={locale}
        onMouseEnter={cancelHide}
        onMouseLeave={hideSoon}
        onRun={(next) => {
          next.action.run(next.value);
          hidePill();
        }}
      />
    </div>
  );
}

function MessageBubbleComponent({
  hideProposalDecision = false,
  hideTimestamp = false,
  hidePlanSteps = false,
  message,
  language,
  expandedItemState = {},
  isExecutingPlan = false,
  onOpenPreview,
  onEditAndRegenerate,
  onApplyPlan,
  onExpandedItemChange,
  onNavigateWorkspace,
  onOpenSession,
  fileArtifacts = [],
  sessionId,
  onOpenArtifact,
  onBranchToNewChat,
  showActions = true,
  footerBeforeMeta,
  hoistProposals,
}: MessageBubbleProps) {
  const isUser = message.role === 'user';
  const locale = resolveLocale(language);
  const t = copy[locale];
  const branchLabel = tLang(locale, 'chat.message.branchToNewChat');
  const rawMessageContent = displayText(message.content);
  // Round 5B: Normalize markdown output for assistant messages (fix citations, preserve code blocks)
  const messageContent = useMemo(() => {
    const content = isUser
      ? userMessageDisplayText(rawMessageContent, '', language)
      : rawMessageContent;
    return isUser ? content : normalizeMarkdownOutput(content);
  }, [isUser, rawMessageContent, language]);
  const [copied, setCopied] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editContent, setEditContent] = useState(messageContent);
  const [isSaving, setIsSaving] = useState(false);
  const cleanEditContent = userMessageDisplayText(editContent).trim();

  const handleCopy = async () => {
    if (await copyText(messageContent)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  const handleEdit = async () => {
    if (!isUser || !cleanEditContent || !onEditAndRegenerate || isSaving) return;
    setIsSaving(true);
    try {
      const accepted = await onEditAndRegenerate(message.id, cleanEditContent);
      if (accepted !== false) setIsEditing(false);
    } catch {
      // The native controller reports the failure. Keep the edit available to retry.
    } finally {
      setIsSaving(false);
    }
  };

  const handleCancelEdit = () => {
    if (isSaving) return;
    setEditContent(messageContent);
    setIsEditing(false);
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (shouldSubmitMultilineInput(event)) {
      event.preventDefault();
      handleEdit();
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      handleCancelEdit();
    }
  };

  const decision = isUser ? userProposalDecision(rawMessageContent) : null;
  if (decision)
    return hideProposalDecision ? null : (
      <ProposalDecisionPill decision={decision} language={language}>
        {showActions && (
          <button
            type="button"
            onClick={handleCopy}
            aria-label={copied ? t.copied : t.copy}
            title={copied ? t.copied : t.copy}
          >
            {copied ? (
              <Check size={13} strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Copy size={13} strokeWidth={1.75} aria-hidden="true" />
            )}
          </button>
        )}
      </ProposalDecisionPill>
    );

  if (isEditing) {
    return (
      <article
        aria-busy={isSaving}
        className="group mx-auto w-full max-w-[var(--thread-content-max-width)]"
      >
        <div className="min-w-0">
          <div
            className={`w-full max-w-[680px] rounded-3xl bg-control px-4 py-3 ${
              isUser ? 'ml-auto' : ''
            }`}
          >
            <textarea
              value={editContent}
              onChange={(event) => setEditContent(event.target.value)}
              onKeyDown={handleKeyDown}
              disabled={isSaving || !onEditAndRegenerate}
              className="w-full resize-none bg-transparent text-[14px] leading-6 text-text-100 outline-none"
              rows={Math.max(2, editContent.split('\n').length)}
              autoFocus
            />
            <div className="mt-3 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={handleCancelEdit}
                disabled={isSaving}
                className="flex items-center gap-1 rounded-md px-3 py-1.5 text-xs text-text-400 transition-colors hover:bg-control-hover"
              >
                <X size={14} />
                {t.cancel}
              </button>
              {isUser && (
                <button
                  type="button"
                  onClick={handleEdit}
                  disabled={!cleanEditContent || isSaving || !onEditAndRegenerate}
                  className="flex items-center gap-1 rounded-md bg-accent px-3 py-1.5 text-xs text-accent-fg transition-colors hover:bg-accent-hover disabled:opacity-50"
                >
                  <Check size={14} />
                  {t.resend}
                </button>
              )}
            </div>
          </div>
        </div>
      </article>
    );
  }

  const relativeTime = hideTimestamp ? '' : formatRelativeTime(message.timestamp, locale);
  const timeText = relativeTime ? formatTime(message.timestamp, 'en-GB') : undefined;

  return (
    <article
      data-task-canvas-turn={isUser ? 'user' : 'assistant'}
      className="group mx-auto w-full max-w-[var(--thread-content-max-width)]"
      title={timeText}
    >
      <div className="min-w-0 px-1 py-1 text-text-200">
        <div
          className={`task-canvas-turn ${
            isUser
              ? `task-canvas-user-turn ml-auto w-fit max-w-[77%] min-w-0 overflow-hidden break-words rounded-2xl px-3 py-2 ${message.midTurnSteer ? 'border-l-2 border-amber-400' : ''}`
              : 'task-canvas-assistant-turn'
          }`}
        >
          {isUser && message.midTurnSteer && (
            <div
              data-testid="mid-turn-steer-badge"
              className="mb-1 text-[10px] font-medium tracking-wide text-amber-600"
            >
              ↪ {language === 'zh' ? '中途无感引导' : 'MID-TURN GENTLE STEER'}
            </div>
          )}
          {isUser ? (
            <UserMessageContent
              content={messageContent || tLang(language, 'thread.userMessageNavigation.noContent')}
              language={language}
              onOpenFile={(path) => openFileInEditor(path, onNavigateWorkspace, onOpenPreview)}
              onOpenSession={onOpenSession}
            />
          ) : (
            <MessageRenderBoundary content={messageContent} language={language}>
              <CollapsibleResponse
                content={messageContent}
                language={language}
                expanded={expandedItemState[`response:${message.id}`] ?? true}
                onExpandedChange={(expanded) =>
                  onExpandedItemChange?.(`response:${message.id}`, expanded)
                }
              >
                <MarkdownRenderer
                  content={messageContent}
                  hoistProposals={hoistProposals}
                  language={language}
                  onOpenFile={(path) => openFileInEditor(path, onNavigateWorkspace, onOpenPreview)}
                  onNavigateWorkspace={onNavigateWorkspace}
                  onOpenSession={onOpenSession}
                  fileArtifacts={fileArtifacts}
                  sessionId={sessionId}
                  onOpenArtifact={onOpenArtifact}
                  onRunInTerminal={(command, targetSessionId, language) => {
                    dispatchTerminalCommand({ sessionId: targetSessionId, command, language });
                  }}
                />
              </CollapsibleResponse>
            </MessageRenderBoundary>
          )}

          {!hidePlanSteps && message.planSteps && (
            <PlanSteps
              steps={message.planSteps}
              language={language}
              expanded={expandedItemState[`plan:${message.id}`]}
              isExecuting={isExecutingPlan}
              onApply={onApplyPlan ? () => onApplyPlan(message.id) : undefined}
              onExpandedChange={(expanded) =>
                onExpandedItemChange?.(`plan:${message.id}`, expanded)
              }
            />
          )}

          {message.reactions?.length ? (
            <div
              data-oria-core-message-reactions
              className="mt-1.5 flex flex-wrap items-center gap-1"
              aria-label={language === 'zh' ? 'Oria Core 消息反应' : 'Oria Core message reactions'}
            >
              {message.reactions.map((reaction, index) => (
                <span
                  key={`${reaction.author}:${reaction.at}:${reaction.emoji}:${index}`}
                  className="inline-flex min-h-5 items-center rounded-full border border-border-subtle bg-control px-1.5 text-[11px] leading-4 text-text-300"
                  title={reaction.author}
                >
                  {reaction.emoji}
                </span>
              ))}
            </div>
          ) : null}
        </div>
        {footerBeforeMeta}
        <div
          data-message-actions={
            showActions && !message.interim ? (isUser ? 'user' : 'assistant') : undefined
          }
          className={`task-canvas-message-meta mt-2.5 flex items-center gap-2 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 ${
            isUser
              ? 'pointer-events-none ml-auto w-fit opacity-0 group-hover:pointer-events-auto group-focus-within:pointer-events-auto'
              : 'opacity-100'
          }`}
        >
          {showActions && !message.interim && (
            <button
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-text-400 transition-colors hover:bg-control-hover hover:text-text-100"
              onClick={handleCopy}
              type="button"
              aria-label={copied ? t.copied : t.copy}
              title={copied ? t.copied : t.copy}
            >
              {copied ? (
                <Check size={13} strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <Copy size={13} strokeWidth={1.75} aria-hidden="true" />
              )}
            </button>
          )}
          {showActions && !isUser && !message.interim && onBranchToNewChat && (
            <button
              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-text-400 transition-colors hover:bg-control-hover hover:text-text-100"
              onClick={() => onBranchToNewChat(message.id)}
              type="button"
              aria-label={branchLabel}
              title={branchLabel}
            >
              <GitFork size={13} strokeWidth={1.75} aria-hidden="true" />
            </button>
          )}
          {relativeTime && (
            <time
              data-message-timestamp
              dateTime={new Date(message.timestamp).toISOString()}
              title={timeText}
              className="shrink-0 whitespace-nowrap text-xs tabular-nums text-text-300"
            >
              {relativeTime}
            </time>
          )}
          {!isUser && !message.interim && showActions && (
            <PromptCacheProofBadge usage={message} language={locale} />
          )}
          {message.source && message.source !== 'newcc-native' && sourceLabels[message.source] && (
            <span
              className={`rounded-full border px-1.5 py-0.5 text-[10px] ${sourceLabels[message.source].className}`}
            >
              {t[sourceLabels[message.source].key]}
            </span>
          )}
          {showActions && isUser && !message.midTurnSteer && onEditAndRegenerate && (
            <button
              className="opacity-70 transition-opacity hover:text-text-200 hover:opacity-100 focus-visible:opacity-100"
              onClick={() => {
                setIsEditing(true);
                setEditContent(messageContent);
              }}
              type="button"
              aria-label={t.edit}
              title={t.edit}
            >
              <Pencil size={13} strokeWidth={1.75} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </article>
  );
}

export const MessageBubble = memo(MessageBubbleComponent);
