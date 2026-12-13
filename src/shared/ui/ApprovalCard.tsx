import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';

import Button from './Button';

export type ApprovalDecision = 'once' | 'session' | 'always' | 'deny';
export type ApprovalStatus =
  | 'pending'
  | 'approved_once'
  | 'approved_session'
  | 'approved_always'
  | 'denied'
  | 'expired'
  | 'cancelled'
  | 'resolved';

export interface ApprovalCardProps {
  language?: 'zh' | 'en';
  title?: string;
  command: string;
  /** Keep the actions reachable in a height-constrained approval dock. */
  scrollExpandedCommand?: boolean;
  reason?: string;
  status?: ApprovalStatus;
  busy?: boolean;
  error?: string;
  onDecision?: (decision: ApprovalDecision) => void;
  decisions?: ApprovalDecision[];
  receiptLabel?: string;
  /** Stable request identity for preserving the receipt's explicit fold state. */
  receiptKey?: string;
  confirmation?: {
    decision: ApprovalDecision;
    description: string;
    confirmLabel: string;
    cancelLabel: string;
    onConfirm: () => void;
    onCancel: () => void;
  };
}

const copy = {
  zh: {
    required: '需要确认',
    waiting: '等待确认',
    working: '正在提交…',
    once: '批准一次',
    session: '本次会话允许',
    always: '始终允许',
    deny: '拒绝',
    expand: '显示完整命令',
    collapse: '收起命令',
    approved_once: '已批准一次',
    approved_session: '已允许本次会话',
    approved_always: '已始终允许',
    denied: '已拒绝',
    expired: '已过期，未获批准',
    cancelled: '已取消，未获批准',
    resolved: '已处理',
    details: '确认详情',
    decision: '决定',
    command: '命令',
  },
  en: {
    required: 'Approval required',
    waiting: 'Waiting for approval',
    working: 'Submitting…',
    once: 'Allow once',
    session: 'Allow for session',
    always: 'Always allow',
    deny: 'Deny',
    expand: 'Show full command',
    collapse: 'Collapse command',
    approved_once: 'Allowed once',
    approved_session: 'Allowed for session',
    approved_always: 'Always allowed',
    denied: 'Denied',
    expired: 'Expired without consent',
    cancelled: 'Cancelled without consent',
    resolved: 'Resolved',
    details: 'Approval details',
    decision: 'Decision',
    command: 'Command',
  },
} as const;

const defaultDecisions: ApprovalDecision[] = ['once', 'session', 'always', 'deny'];

const approvalSurface =
  'rounded-lg border border-border-subtle bg-[var(--oria-surface-card)] p-3 transition-colors [border-color:var(--oria-border-subtle)] [border-radius:10px] [padding-inline:14px] hover:[border-color:color-mix(in_srgb,var(--oria-border),var(--oria-text-primary)_8%)]';

const policyReasons: Record<string, string> = {
  'Read/search is outside the workspace.': '读取或搜索范围在工作区外。',
  'Execution policy requires approval for this command.': '执行策略要求确认此命令。',
  'Execution policy requires approval for this file write.': '执行策略要求确认此次文件写入。',
  'Strict mode requires approval for effectful actions.': '严格模式要求确认会产生变更的操作。',
};

function localizePolicyReason(value: string | undefined, language: 'zh' | 'en') {
  return language === 'zh' && value && Object.hasOwn(policyReasons, value.trim())
    ? policyReasons[value.trim()]
    : value;
}

function readReceiptExpanded(key: string | undefined): boolean {
  if (!key || typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(`new-cc:approval-receipt-expanded:${key}`) === 'true';
  } catch {
    return false;
  }
}

export function ApprovalCard({
  language = 'en',
  title,
  command,
  scrollExpandedCommand = false,
  reason,
  status = 'pending',
  busy = false,
  error,
  onDecision,
  decisions = defaultDecisions,
  receiptLabel,
  receiptKey,
  confirmation,
}: ApprovalCardProps) {
  const labels = copy[language];
  const id = useId();
  const longCommand = command.length > 160 || command.split('\n').length > 3;
  const [expanded, setExpanded] = useState(!longCommand);
  const scrollable = scrollExpandedCommand && longCommand && expanded;
  const [receiptFold, setReceiptFold] = useState(() => ({
    key: receiptKey,
    expanded: status !== 'pending' && readReceiptExpanded(receiptKey),
  }));
  const receiptExpanded =
    receiptFold.key === receiptKey
      ? receiptFold.expanded
      : status !== 'pending' && readReceiptExpanded(receiptKey);
  const cardRef = useRef<HTMLElement>(null);
  const enabled = !busy && Boolean(onDecision);
  const confirming = Boolean(confirmation);
  const localizedReason = localizePolicyReason(reason, language);
  const localizedTitle = localizePolicyReason(title, language);

  useEffect(() => setExpanded(!longCommand), [command, longCommand]);
  useEffect(() => {
    if (status !== 'pending') return;
    setReceiptFold({ key: receiptKey, expanded: false });
    if (receiptKey) {
      try {
        window.localStorage.removeItem(`new-cc:approval-receipt-expanded:${receiptKey}`);
      } catch {
        // A pending request still resets locally when storage is unavailable.
      }
    }
  }, [receiptKey, status]);
  useEffect(() => {
    if (confirming)
      cardRef.current?.querySelector<HTMLButtonElement>('[data-approval-confirm]')?.focus();
  }, [confirming]);

  const decide = (decision: ApprovalDecision) => {
    if (enabled && status === 'pending' && decisions.includes(decision)) onDecision?.(decision);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (confirmation) {
      if (
        event.key === 'Escape' &&
        !busy &&
        !event.defaultPrevented &&
        !event.nativeEvent?.isComposing
      ) {
        event.preventDefault();
        event.stopPropagation();
        confirmation.onCancel();
      }
      return;
    }
    if (!enabled || event.defaultPrevented || event.repeat || event.nativeEvent?.isComposing)
      return;
    const target = event.target;
    if (
      target instanceof Element &&
      target.closest(
        'input, textarea, select, button, a, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"]'
      )
    )
      return;
    const decision =
      event.key === 'Enter' && (event.metaKey || event.ctrlKey)
        ? 'once'
        : event.key === 'Escape'
          ? 'deny'
          : undefined;
    if (!decision || !decisions.includes(decision)) return;
    event.preventDefault();
    event.stopPropagation();
    decide(decision);
  };

  if (status !== 'pending') {
    const approved = status.startsWith('approved_');
    const symbol = approved ? '✓' : status === 'denied' ? '✕' : '−';
    return (
      <div
        data-approval-card
        data-approval-status={status}
        className="mx-auto min-w-0 w-full max-w-[var(--thread-content-max-width)]"
      >
        <details
          open={receiptExpanded}
          onToggle={(event) => {
            const next = event.currentTarget.open;
            if (next === receiptExpanded) return;
            setReceiptFold({ key: receiptKey, expanded: next });
            if (receiptKey) {
              try {
                const key = `new-cc:approval-receipt-expanded:${receiptKey}`;
                if (next) window.localStorage.setItem(key, 'true');
                else window.localStorage.removeItem(key);
              } catch {
                // Receipt disclosure remains usable when persistence is unavailable.
              }
            }
          }}
        >
          <summary
            aria-expanded={receiptExpanded}
            className="cursor-pointer list-none rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oria-accent)] focus-visible:outline-offset-2 [&::-webkit-details-marker]:hidden"
          >
            <span
              role="status"
              className="flex min-w-0 items-center gap-2 py-1 text-xs text-text-muted"
              title={command}
            >
              <span
                aria-hidden="true"
                className={
                  approved
                    ? 'shrink-0 text-success'
                    : status === 'denied'
                      ? 'shrink-0 text-danger'
                      : 'shrink-0'
                }
              >
                {symbol}
              </span>
              <span className="shrink-0">{receiptLabel ?? labels[status]}</span>
              <span aria-hidden="true">·</span>
              <span className="min-w-0 truncate font-mono">{command}</span>
              <span aria-hidden="true" className="ml-auto shrink-0">
                {receiptExpanded ? '⌃' : '⌄'}
              </span>
            </span>
          </summary>
          {receiptExpanded && (
            <div
              role="region"
              aria-label={labels.details}
              className={`${approvalSurface} mt-1 text-xs text-text-secondary`}
            >
              <p>
                <span className="text-text-muted">{labels.decision}: </span>
                {receiptLabel ?? labels[status]}
              </p>
              <p className="mt-2 text-text-muted">{labels.command}</p>
              <pre className="mt-1 whitespace-pre-wrap break-words font-mono [overflow-wrap:anywhere]">
                {command}
              </pre>
            </div>
          )}
        </details>
        {error && (
          <p role="alert" className="mt-2 break-words text-xs text-danger">
            {error}
          </p>
        )}
      </div>
    );
  }

  return (
    <section
      ref={cardRef}
      data-approval-card
      data-approval-status="pending"
      className={`${approvalSurface} mx-auto min-w-0 w-full max-w-[var(--thread-content-max-width)] text-sm text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oria-accent)] focus-visible:outline-offset-2`}
      tabIndex={0}
      aria-labelledby={`${id}-title`}
      aria-describedby={localizedReason ? `${id}-reason` : undefined}
      aria-busy={busy}
      onKeyDown={handleKeyDown}
    >
      <div className="flex items-center justify-between gap-2">
        <h4
          id={`${id}-title`}
          title={localizedTitle || labels.required}
          className="min-w-0 truncate text-[13px] font-medium leading-[1.4]"
        >
          {localizedTitle || labels.required}
        </h4>
        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[var(--oria-control-bg)] px-2 py-0.5 text-[11px] leading-[1.4] text-[color:var(--oria-text-secondary)]">
          <span aria-hidden="true" className="size-1.5 rounded-full bg-[var(--oria-yellow)]" />
          {busy ? labels.working : labels.waiting}
        </span>
      </div>
      {localizedReason && (
        <p
          id={`${id}-reason`}
          className="mt-1 break-words text-xs text-[color:var(--oria-text-secondary)]"
        >
          {localizedReason}
        </p>
      )}
      <div className="mt-2 overflow-hidden rounded-md bg-app">
        <pre
          key={scrollable ? 'scrollable' : 'preview'}
          id={`${id}-command`}
          data-approval-command
          role={scrollable ? 'region' : undefined}
          aria-label={scrollable ? labels.command : undefined}
          tabIndex={scrollable ? 0 : undefined}
          className={`whitespace-pre-wrap break-words px-2.5 py-1.5 font-mono text-[11.5px] leading-snug text-text-secondary [overflow-wrap:anywhere] ${
            scrollable
              ? 'max-h-[min(32vh,280px)] overflow-y-auto focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oria-accent)] focus-visible:-outline-offset-2'
              : expanded
                ? ''
                : 'max-h-14 overflow-hidden'
          }`}
        >
          {command}
        </pre>
        {longCommand && (
          <button
            type="button"
            className="h-7 px-3 text-xs text-text-muted hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oria-accent)] focus-visible:outline-offset-2 disabled:opacity-50"
            aria-expanded={expanded}
            aria-controls={`${id}-command`}
            disabled={busy || confirming}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? labels.collapse : labels.expand}
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-2 break-words text-xs text-danger">
          {error}
        </p>
      )}
      <div
        className="mt-2.5"
        role={confirmation ? 'group' : undefined}
        aria-label={confirmation?.confirmLabel}
        aria-describedby={confirmation ? `${id}-confirmation` : undefined}
      >
        {confirmation && (
          <p
            id={`${id}-confirmation`}
            className="mb-2 truncate text-xs text-text-secondary"
            title={confirmation.description}
          >
            {confirmation.description}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {defaultDecisions
            .filter((decision) => decisions.includes(decision))
            .map((decision) => {
              const isConfirm = confirmation?.decision === decision;
              const primary = isConfirm || (!confirming && decision === 'once');
              const label = isConfirm ? confirmation.confirmLabel : labels[decision];
              return (
                <Button
                  key={decision}
                  data-approval-confirm={isConfirm || undefined}
                  variant={primary ? 'primary' : decision === 'deny' ? 'danger' : 'subtle'}
                  className={
                    primary
                      ? '[&]:border-transparent [&]:bg-[var(--oria-accent)] [&]:text-[color:var(--oria-accent-fg)] [&]:shadow-none [&:enabled:hover]:bg-[var(--oria-accent-hover)]'
                      : undefined
                  }
                  size="sm"
                  data-approval-decision={decision}
                  aria-label={label}
                  title={
                    !confirming && decision === 'once'
                      ? `${label} (⌘/Ctrl ↵)`
                      : !confirming && decision === 'deny'
                        ? `${label} (Esc)`
                        : label
                  }
                  aria-keyshortcuts={
                    confirming
                      ? undefined
                      : decision === 'once'
                        ? 'Meta+Enter Control+Enter'
                        : decision === 'deny'
                          ? 'Escape'
                          : undefined
                  }
                  disabled={!enabled || (confirming && !isConfirm)}
                  onClick={() => (isConfirm ? confirmation.onConfirm() : decide(decision))}
                >
                  {label}
                </Button>
              );
            })}
          {confirmation && (
            <Button variant="ghost" size="sm" disabled={busy} onClick={confirmation.onCancel}>
              {confirmation.cancelLabel}
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}

export default ApprovalCard;
