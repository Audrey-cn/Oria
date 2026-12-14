import { formatBotUserError } from '../model/botErrorFormatting';
import { CardErrorBoundary } from '@/shared/ui/CardErrorBoundary';
import { VaultSecretCard } from '../../../shared/ui/VaultSecretCard';
import { SudoPrivilegeCard } from '../../../shared/ui/SudoPrivilegeCard';
import type { SecretVaultEntrySummary } from '../../../types/secret-vault';
import { CompactChangesCard } from './CompactChangesCard';
import { collectBotFileChanges } from '../model/botFileChanges';
import { HumanTakeoverCard, isTakeoverResumeReply, takeoverStopReplies } from './HumanTakeoverCard';

import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, Copy, ArrowUpRight, Forward, Sparkles } from 'lucide-react';
import { botMessageIdentity } from '../model/botChatEdits';

import {
  type BotInteractiveSegment,
  type BotPendingPrompt,
  parseBotInteractiveCards,
} from '../model/botInteractiveCards';
import { BotDraftCard, GroupDraftCard } from './BotInteractiveCards';
import type { BotLanguage, BotMessage } from '../model/types';

import { extractPreviewPaths } from '../../../shared/lib/previewDirectives';
import {
  artifactPathIdentity,
  findLocalFileReferences,
  artifactPathIdentities,
} from '../../../shared/lib/localArtifacts';
import { BotMarkdown } from './BotMarkdown';
import { parseConnectorActionJson } from '../../../shared/ui/ConnectorActionCard';
import { extractProposalArtifactPaths, parseProposalJson } from '../../../shared/lib/proposal';
import { BotArtifactCards } from './BotArtifactCards';

import { copyText, formatRelativeTime } from '../../../shared/utils';
import { botAssistantDisplayParts } from '../model/botProjection';

import { type BotPromptAnswer } from '../hooks/botComposerStores';
import type { BotConversationPaneProps } from './BotConversationPane';

export type BotMessageIdentity = Pick<BotMessage, 'id' | 'messageUid' | 'turnId' | 'segment'>;

export function ContextArchiveDivider({ language }: { language: BotLanguage }) {
  const label =
    language === 'zh' ? '已自动压缩早期上下文' : 'Earlier context compacted automatically';
  return (
    <p
      className="bot-context-divider"
      role="separator"
      aria-orientation="horizontal"
      aria-label={label}
    >
      <span aria-hidden="true">✓</span>
      <span>{label}</span>
    </p>
  );
}

export function BotTurnTail({
  children,
  changes,
  paths = [],
  inlinePaths = [],
  streaming = false,
  text,
  language,
  sessionId,
  workspace,
}: {
  children?: ReactNode;
  changes?: BotMessage['toolSteps'];
  paths?: readonly string[];
  inlinePaths?: readonly string[];
  streaming?: boolean;
  text?: string;
  language: BotLanguage;
  sessionId?: string;
  workspace?: string | null;
}) {
  const claimed = artifactPathIdentities(inlinePaths, workspace);
  const outputs = paths.filter((path) => !claimed.has(artifactPathIdentity(path, workspace)));
  const changesToShow = streaming ? [] : collectBotFileChanges(changes, workspace);
  const represented = artifactPathIdentities(
    [...inlinePaths, ...outputs, ...findLocalFileReferences(text ?? '').map((ref) => ref.path)],
    workspace
  );
  const files = changesToShow.filter(
    (file) => !represented.has(artifactPathIdentity(file.path, workspace))
  );
  if (!children && !files.length && !outputs.length) return null;
  return (
    <div className="bot-turn-tail" data-bot-turn-tail>
      {!!outputs.length && (
        <CardErrorBoundary language={language}>
          <BotArtifactCards
            paths={outputs}
            language={language}
            sessionId={sessionId}
            workspace={workspace}
          />
        </CardErrorBoundary>
      )}
      {files.length > 0 && (
        <CardErrorBoundary language={language}>
          <CompactChangesCard
            files={files}
            sessionId={sessionId}
            workspace={workspace}
            language={language}
          />
        </CardErrorBoundary>
      )}
      {children}
    </div>
  );
}

/** Keep proposal fences beside draft cards, while fenced examples remain prose. */
export function botAssistantSegments(text: string) {
  return parseBotInteractiveCards(text).flatMap((segment) => {
    if (segment.type !== 'text') return [segment];
    const parts: (
      | BotInteractiveSegment
      | { type: 'proposal'; text: string }
      | { type: 'connector-action'; text: string }
    )[] = [];
    const fences = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)\r?$/gm;
    let cursor = 0;
    let match: RegExpExecArray | null;
    while ((match = fences.exec(segment.text))) {
      const delimiter = match[1];
      if (delimiter[0] === '`' && match[2].includes('`')) continue;
      const closing = new RegExp(`^ {0,3}${delimiter[0]}{${delimiter.length},}[ \\t]*\\r?$`, 'gm');
      closing.lastIndex = fences.lastIndex;
      const end = closing.exec(segment.text);
      if (!end) break;
      fences.lastIndex = closing.lastIndex;
      const fenceKind = match[2].trim();
      const body = segment.text.slice(match.index + match[0].length, end.index).trim();
      const isProposal =
        (fenceKind === 'oria-proposal' || fenceKind === 'newcc-proposal') &&
        Boolean(parseProposalJson(body));
      const isConnectorAction =
        fenceKind === 'oria-connector-action' && Boolean(parseConnectorActionJson(body));
      if (!isProposal && !isConnectorAction) continue;
      if (match.index > cursor)
        parts.push({ type: 'text', text: segment.text.slice(cursor, match.index) });
      parts.push({
        type: isProposal ? 'proposal' : 'connector-action',
        text: segment.text.slice(match.index, closing.lastIndex),
      });
      cursor = closing.lastIndex;
    }
    if (cursor < segment.text.length)
      parts.push({ type: 'text', text: segment.text.slice(cursor) });
    return parts;
  });
}

export function BotAssistantContent({
  text,
  language,
  controller,
  groupsController,
  onOpenGroup,
  streaming = false,
  message,
  stableKey,
  parts,
  changes,
  proseBubbles = false,
  grouped = false,
  superseded = false,
  artifactPaths,
  bubbleAddon,
  children,
}: Pick<
  BotConversationPaneProps,
  'language' | 'controller' | 'groupsController' | 'onOpenGroup'
> & {
  text: string;
  streaming?: boolean;
  message: BotMessageIdentity;
  stableKey?: string;
  parts?: readonly BotMessage[];
  changes?: BotMessage['toolSteps'];
  proseBubbles?: boolean;
  grouped?: boolean;
  superseded?: boolean;
  artifactPaths?: BotMessage['artifactPaths'];
  bubbleAddon?: ReactNode;
  children?: ReactNode;
}) {
  const stableMessageKey = stableKey ?? botMessageIdentity(message);
  const activeSession = useRef(controller.activeSessionId);
  activeSession.current = controller.activeSessionId;
  useEffect(() => {
    activeSession.current = controller.activeSessionId;
    return () => {
      activeSession.current = null;
    };
  }, [controller.activeSessionId]);
  const rawParts = parts ?? [{ ...message, text }];
  const displayParts = botAssistantDisplayParts(rawParts, language);
  const segments = rawParts.flatMap((part, partIndex) => {
    const owner = parts ? botMessageIdentity(part) : stableMessageKey;
    const live = streaming && (!parts || part === parts.at(-1));
    return botAssistantSegments(displayParts[partIndex]).map((segment, index) => ({
      segment,
      index,
      owner,
      live,
    }));
  });
  const prose = segments
    .flatMap(({ segment }) => (segment.type === 'text' ? [segment.text] : []))
    .join('\n\n');
  const prosePreviewPaths = extractPreviewPaths(prose);
  const proposalPaths = segments.flatMap(({ segment }) =>
    segment.type === 'proposal' ? extractProposalArtifactPaths(segment.text) : []
  );
  const seenPreviewPaths = artifactPathIdentities(proposalPaths, controller.workspace);
  const markdown = (content: string, excludedPreviewPaths?: ReadonlySet<string>) => (
    <BotMarkdown
      text={content}
      isStreaming={streaming}
      language={language}
      profile={controller.selectedProfile ?? null}
      sessionId={controller.activeSessionId ?? undefined}
      workspace={controller.workspace}
      allowProposals
      disabled={streaming || controller.running || controller.loading}
      superseded={superseded}
      excludedPreviewPaths={excludedPreviewPaths}
      onSubmitDecision={async (reply) => {
        if (activeSession.current !== controller.activeSessionId)
          throw new Error(language === 'zh' ? '会话已切换。' : 'Conversation changed.');
        if (!(await controller.sendPrompt(reply)))
          throw new Error(language === 'zh' ? '发送失败，请重试。' : 'Could not send. Try again.');
      }}
    />
  );
  const actions = segments.flatMap(({ segment, index, owner, live }) => {
    if (segment.type === 'text') return [];
    if (segment.type === 'proposal' || segment.type === 'connector-action') {
      return (
        <fieldset
          key={`${owner}:${index}:${segment.type}`}
          className="bot-streaming-card"
          disabled={live}
        >
          {markdown(segment.text)}
        </fieldset>
      );
    }
    if (segment.type === 'takeover') {
      const messages = controller.thread.messages;
      const position = messages.findIndex((item) => botMessageIdentity(item) === owner);
      const nextReply =
        position >= 0
          ? messages.slice(position + 1).find((item) => item.role === 'user' && !item.pending)
          : undefined;
      const hasResumed = !!nextReply && isTakeoverResumeReply(nextReply.text);
      const hasStopped = !!nextReply && Object.values(takeoverStopReplies).includes(nextReply.text);
      return (
        <CardErrorBoundary
          language={language}
          key={`${controller.activeSessionId}:${owner}:${index}:takeover`}
        >
          <HumanTakeoverCard
            language={language}
            profile={controller.selectedProfile}
            reason={segment.reason}
            status={hasStopped ? 'stopped' : hasResumed ? 'resumed' : segment.status}
            superseded={superseded && !hasResumed && !hasStopped}
            openDisabled={live || controller.loading}
            resumeDisabled={live || controller.running || controller.loading}
            onResume={(reply) =>
              activeSession.current === controller.activeSessionId
                ? controller.sendPrompt(reply)
                : Promise.resolve(false)
            }
          />
        </CardErrorBoundary>
      );
    }
    if (controller.selectedProfile !== null) return [];
    const durableSessionId =
      controller.activeDurableSessionId ?? controller.activeSessionId ?? undefined;
    const cardId = durableSessionId ? `${durableSessionId}:${owner}:${index}` : `${owner}:${index}`;
    const card =
      segment.type === 'bot-draft' ? (
        <CardErrorBoundary language={language}>
          <BotDraftCard
            cardId={cardId}
            sessionId={durableSessionId}
            language={language}
            draft={segment.draft}
            controller={controller}
          />
        </CardErrorBoundary>
      ) : groupsController ? (
        <CardErrorBoundary language={language}>
          <GroupDraftCard
            language={language}
            draft={segment.draft}
            controller={groupsController}
            cards={controller.allCards}
            onOpenGroup={onOpenGroup}
            cardId={cardId}
            sessionId={durableSessionId}
          />
        </CardErrorBoundary>
      ) : (
        <BotMarkdown
          text={`\`\`\`oria-group-draft\n${JSON.stringify(segment.draft, null, 2)}\n\`\`\``}
        />
      );
    return (
      <fieldset
        key={`${owner}:${index}:${segment.type}`}
        className="bot-streaming-card"
        disabled={live}
      >
        {card}
      </fieldset>
    );
  });
  const content = prose.trim() ? markdown(prose, seenPreviewPaths) : null;
  return (
    <>
      {(content || bubbleAddon) &&
        (proseBubbles ? (
          <article
            aria-label={controller.selectedBot?.displayName}
            className="bot-message bot-message--assistant bot-turn-bubble"
            data-grouped={grouped ? 'true' : 'false'}
            data-has-addon={bubbleAddon ? 'true' : undefined}
          >
            {content}
            {bubbleAddon}
          </article>
        ) : (
          <>
            {content}
            {bubbleAddon}
          </>
        ))}
      <BotTurnTail
        paths={artifactPaths}
        inlinePaths={[...proposalPaths, ...prosePreviewPaths]}
        changes={changes}
        streaming={streaming}
        text={prose}
        language={language}
        sessionId={controller.activeSessionId ?? undefined}
        workspace={controller.workspace}
      >
        {actions.length > 0 || children ? (
          <>
            {actions}
            {children}
          </>
        ) : null}
      </BotTurnTail>
    </>
  );
}

export function messageDate(timestamp?: string): Date | null {
  if (!timestamp) return null;
  const date = new Date(timestamp);
  return Number.isFinite(date.getTime()) ? date : null;
}

export function botCalendarDay(timestamp?: string): string {
  const date = messageDate(timestamp);
  return date ? `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}` : '';
}

export function botMessageTime(timestamp?: string): string {
  const date = messageDate(timestamp);
  return date
    ? `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
    : '';
}

export function botTimestampGrouped(
  timestamp: string | undefined,
  previous: string | undefined,
  sameSender: boolean
): boolean {
  const date = messageDate(timestamp);
  const before = messageDate(previous);
  if (!sameSender || !date || !before || botCalendarDay(timestamp) !== botCalendarDay(previous))
    return false;
  const gap = date.getTime() - before.getTime();
  return gap >= 0 && gap < 300_000;
}

export function BotDateSeparator({
  timestamp,
  language,
}: {
  timestamp?: string;
  language: BotLanguage;
}) {
  const date = messageDate(timestamp);
  if (!date) return null;
  const today = new Date(Date.now());
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const day = botCalendarDay(timestamp);
  const label =
    day === botCalendarDay(today.toISOString())
      ? language === 'zh'
        ? '今天'
        : 'Today'
      : day === botCalendarDay(yesterday.toISOString()) &&
          date.getFullYear() === today.getFullYear()
        ? language === 'zh'
          ? '昨天'
          : 'Yesterday'
        : language === 'zh'
          ? `${date.getFullYear() !== today.getFullYear() ? `${date.getFullYear()}年` : ''}${date.getMonth() + 1}月${date.getDate()}日`
          : date.toLocaleDateString('en-US', {
              month: 'short',
              day: 'numeric',
              ...(date.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}),
            });
  return (
    <div className="bot-date-separator" data-bot-date-separator>
      <span>{label}</span>
    </div>
  );
}

const botDmEnvelopeRe = /^Message from\s+(?:🤖\s*)?([^\s(:]+)(?:\s*\(@[^)]+\))?\s*:\s*([\s\S]*)$/i;

/** Parse incoming inter-Bot DM envelope into a clean sender badge + readable body. */
export function parseBotDmEnvelope(
  text: string,
  language: BotLanguage
): { senderLabel: string; senderSlug: string | null; body: string } | null {
  const match = text.trim().match(botDmEnvelopeRe);
  if (!match) return null;
  const rawSender = match[1].trim();
  const normalized = rawSender.toLowerCase();
  const displaySender = ['hermes', 'oriacore', 'oria-core', 'default'].includes(normalized)
    ? 'Chief'
    : rawSender;
  const senderLabel = language === 'zh' ? `来自 ${displaySender}` : `From ${displaySender}`;
  return {
    senderLabel,
    senderSlug: displaySender === 'Chief' ? null : rawSender,
    body: match[2].trim(),
  };
}

export function BotTurnFooter({
  timestamp,
  groupTail,
  language,
  text,
  onForward,
}: {
  timestamp?: string;
  groupTail: boolean;
  language: BotLanguage;
  text?: string;
  onForward?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const display = formatRelativeTime(timestamp, language);
  const copyLabel = copied
    ? language === 'zh'
      ? '已复制'
      : 'Copied'
    : language === 'zh'
      ? '复制'
      : 'Copy';
  const forwardLabel = language === 'zh' ? '转发给伙伴' : 'Forward';
  if (!display && !text && !onForward) return null;
  return (
    <div className="bot-turn-footer" data-group-tail={groupTail}>
      {display && (
        <time
          className="bot-turn-time"
          data-message-time-outside
          data-group-tail={groupTail}
          dateTime={timestamp}
          title={botMessageTime(timestamp)}
        >
          {display}
        </time>
      )}
      {text && (
        <button
          type="button"
          className="bot-turn-copy"
          title={copyLabel}
          aria-label={copyLabel}
          onClick={async () => {
            if (await copyText(text)) setCopied(true);
          }}
        >
          {copied ? (
            <Check size={13} strokeWidth={1.75} aria-hidden="true" />
          ) : (
            <Copy size={13} strokeWidth={1.75} aria-hidden="true" />
          )}
        </button>
      )}
      {onForward && (
        <button
          type="button"
          className="bot-turn-action"
          title={forwardLabel}
          aria-label={forwardLabel}
          onMouseDown={(event) => {
            // Preserve any highlighted text selection inside the bubble until click captures it.
            event.preventDefault();
          }}
          onClick={onForward}
        >
          <Forward size={13} strokeWidth={1.75} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export function BotPendingPromptCard({
  prompt,
  language,
  onRespond,
  onAnswer,
  onChoiceAnswer,
  profile,
  projectPath,
  onSealed,
  embeddedInBubble = false,
  precedingProse = '',
}: {
  prompt: BotPendingPrompt;
  language: BotLanguage;
  onRespond?: () => void;
  onAnswer?: (answer: BotPromptAnswer) => Promise<void>;
  onChoiceAnswer?: (answer: string) => Promise<void>;
  profile?: string | null;
  projectPath?: string | null;
  onSealed: (summary: SecretVaultEntrySummary) => void;
  embeddedInBubble?: boolean;
  precedingProse?: string;
}) {
  const [selected, setSelected] = useState<Record<number, string[]>>({});
  const [custom, setCustom] = useState<Record<number, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef(false);
  const titles = {
    clarify: language === 'zh' ? '需要补充信息' : 'Clarification needed',
    sudo: language === 'zh' ? '需要 sudo 授权' : 'Sudo access needed',
    secret: language === 'zh' ? '需要密钥' : 'Secret needed',
  };
  const { payload } = prompt;
  const nested = Array.isArray(payload.questions) ? payload.questions : [];
  const batch = nested.length > 0;
  const fields = (batch ? nested : [payload]).map((entry, index) => {
    const data =
      typeof entry === 'string'
        ? { question: entry }
        : entry && typeof entry === 'object'
          ? (entry as Record<string, unknown>)
          : {};
    return {
      qid: typeof data.qid === 'string' ? data.qid : `q${index}`,
      question: typeof data.question === 'string' ? data.question : titles.clarify,
      choices: Array.isArray(data.choices)
        ? [
            ...new Set(
              data.choices.filter(
                (choice): choice is string => typeof choice === 'string' && !!choice.trim()
              )
            ),
          ]
        : [],
      multiple: data.multi_select === true,
    };
  });
  const hasChoices = prompt.kind === 'clarify' && fields.some((field) => field.choices.length > 0);
  const canSubmit = fields.every((_, index) => selected[index]?.length || custom[index]?.trim());
  const submitAnswer = onAnswer ?? (hasChoices ? onChoiceAnswer : undefined);
  async function answer(skip = false) {
    if (!submitAnswer || inFlight.current || (!skip && !canSubmit)) return;
    inFlight.current = true;
    setSubmitting(true);
    setError('');
    try {
      const answers = fields.map((field, index) => {
        const values = field.choices.filter((choice) => selected[index]?.includes(choice));
        const text = custom[index]?.trim() || '';
        if (text) values.push(text);
        return [field.qid, field.multiple ? JSON.stringify(values) : text || values[0]] as const;
      });
      await submitAnswer(
        skip ? '' : batch ? JSON.stringify({ answers: Object.fromEntries(answers) }) : answers[0][1]
      );
    } catch (failure) {
      setError(
        formatBotUserError(failure, language) ||
          (language === 'zh' ? '发送失败，请重试。' : 'Could not send. Try again.')
      );
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }
  if (onAnswer && prompt.kind === 'secret')
    return (
      <CardErrorBoundary language={language}>
        <VaultSecretCard
          envVar={typeof payload.env_var === 'string' ? payload.env_var : ''}
          vaultSupported={payload.vaultSupported !== false}
          language={language}
          profile={profile}
          projectPath={projectPath}
          onRespond={onAnswer}
          onSealed={onSealed}
        />
      </CardErrorBoundary>
    );
  if (onAnswer && prompt.kind === 'sudo')
    return (
      <CardErrorBoundary language={language}>
        <SudoPrivilegeCard
          command={typeof payload.command === 'string' ? payload.command : ''}
          language={language}
          onRespond={onAnswer}
        />
      </CardErrorBoundary>
    );
  const questions: string[] = [];
  if (typeof payload.question === 'string' && payload.question.trim())
    questions.push(payload.question);
  if (Array.isArray(payload.questions)) {
    for (const entry of payload.questions) {
      const question =
        typeof entry === 'string'
          ? entry
          : entry && typeof entry === 'object' && 'question' in entry
            ? entry.question
            : undefined;
      if (typeof question === 'string' && question.trim()) questions.push(question);
    }
  }
  const description =
    questions.join('\n') ||
    (typeof payload.prompt === 'string' && payload.prompt) ||
    (typeof payload.command === 'string' && payload.command) ||
    titles[prompt.kind];
  const inlineClarify = embeddedInBubble && prompt.kind === 'clarify';
  const statusBadge =
    prompt.kind === 'clarify'
      ? fields.some((field) => field.multiple)
        ? language === 'zh'
          ? '多选'
          : 'Multi-select'
        : language === 'zh'
          ? '待答复'
          : 'Pending'
      : language === 'zh'
        ? '待处理'
        : 'Pending';
  return (
    <section
      role="region"
      aria-label={titles[prompt.kind]}
      aria-live="polite"
      className={
        inlineClarify
          ? precedingProse
            ? 'bot-clarify-embedded bot-clarify-embedded--continued'
            : 'bot-clarify-embedded'
          : 'bot-interactive-card bot-clarify-card'
      }
      data-bot-prompt={prompt.kind}
    >
      {inlineClarify ? (
        !precedingProse.includes(description) &&
        description !== titles[prompt.kind] && (
          <p className="bot-clarify-embedded-question">{description}</p>
        )
      ) : (
        <>
          <header className="bot-interactive-heading bot-clarify-header">
            <span className="ncc-card-icon-badge bot-clarify-icon-badge" aria-hidden="true">
              <Sparkles size={14} strokeWidth={1.75} />
            </span>
            <div className="bot-clarify-header-copy">
              <h3>{titles[prompt.kind]}</h3>
              {fields.length === 1 && description !== titles[prompt.kind] && (
                <p className="bot-clarify-subtitle">{description}</p>
              )}
            </div>
            <span className="bot-clarify-status-pill">{statusBadge}</span>
          </header>
          {fields.length !== 1 && description !== titles[prompt.kind] && (
            <p className="bot-message-text">{description}</p>
          )}
        </>
      )}
      {typeof payload.env_var === 'string' && <p>{payload.env_var}</p>}
      {submitAnswer && prompt.kind === 'clarify' ? (
        <form
          className="bot-clarify-options"
          onSubmit={(event) => {
            event.preventDefault();
            void answer();
          }}
        >
          <fieldset disabled={submitting}>
            <legend className="sr-only">{titles.clarify}</legend>
            {fields.map((field, fieldIndex) => (
              <fieldset key={field.qid} className="bot-clarify-question">
                <legend className={fields.length === 1 ? 'sr-only' : undefined}>
                  {field.question}
                </legend>
                {field.choices.map((choice, index) => {
                  const isSelected = selected[fieldIndex]?.includes(choice) ?? false;
                  return (
                    <label className="bot-clarify-option" key={choice} data-selected={isSelected}>
                      <span className="bot-clarify-badge" aria-hidden="true">
                        {String.fromCharCode(65 + index)}
                      </span>
                      <span className="bot-clarify-option-text">{choice}</span>
                      <span className="bot-clarify-check" aria-hidden="true">
                        {isSelected && <Check size={13} strokeWidth={2.2} />}
                      </span>
                      <input
                        className="sr-only"
                        type={field.multiple ? 'checkbox' : 'radio'}
                        name={`${prompt.sessionId}:${prompt.requestId}:${field.qid}`}
                        checked={isSelected}
                        onChange={(event) => {
                          const checked = event.target.checked;
                          setSelected((previous) => ({
                            ...previous,
                            [fieldIndex]: field.multiple
                              ? checked
                                ? [...(previous[fieldIndex] ?? []), choice]
                                : (previous[fieldIndex] ?? []).filter((item) => item !== choice)
                              : [choice],
                          }));
                          if (!field.multiple)
                            setCustom((previous) => ({ ...previous, [fieldIndex]: '' }));
                        }}
                      />
                    </label>
                  );
                })}
                <input
                  type="text"
                  className="bot-clarify-custom"
                  aria-label={
                    (field.choices.length
                      ? language === 'zh'
                        ? '自定义答复（可选）'
                        : 'Custom answer (optional)'
                      : language === 'zh'
                        ? '你的答复'
                        : 'Your answer') + (fields.length > 1 ? `: ${field.question}` : '')
                  }
                  placeholder={
                    field.choices.length
                      ? language === 'zh'
                        ? '或输入自己的答复…'
                        : 'Or write your own answer…'
                      : language === 'zh'
                        ? '输入答复…'
                        : 'Write your answer…'
                  }
                  value={custom[fieldIndex] ?? ''}
                  onChange={(event) => {
                    const value = event.target.value;
                    setCustom((previous) => ({ ...previous, [fieldIndex]: value }));
                    if (!field.multiple)
                      setSelected((previous) => ({ ...previous, [fieldIndex]: [] }));
                  }}
                />
              </fieldset>
            ))}
            <div className="bot-interactive-actions">
              {!hasChoices && (
                <button
                  type="button"
                  className="bot-interactive-secondary"
                  onClick={() => void answer(true)}
                >
                  {language === 'zh' ? '跳过' : 'Skip'}
                </button>
              )}
              <button type="submit" className="bot-interactive-primary" disabled={!canSubmit}>
                {submitting
                  ? language === 'zh'
                    ? '正在发送…'
                    : 'Sending…'
                  : language === 'zh'
                    ? '确认答复'
                    : 'Confirm answer'}
              </button>
            </div>
          </fieldset>
          {error && (
            <p role="alert" className="bot-error">
              {error}
            </p>
          )}
        </form>
      ) : (
        <>
          <p className="bot-interactive-hint">
            {language === 'zh'
              ? 'Bot 正在等待你的答复，请前往工作台继续。'
              : 'This Bot is waiting for your response. Continue in Workbench to answer.'}
          </p>
          {onRespond && (
            <div className="bot-interactive-actions">
              <button type="button" className="bot-interactive-primary" onClick={onRespond}>
                {language === 'zh' ? '前往工作台答复' : 'Respond in Workbench'}
                <ArrowUpRight size={14} aria-hidden="true" />
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
