import { useEffect, useRef, useState } from 'react';

import {
  ApprovalCard as SharedApprovalCard,
  type ApprovalStatus,
} from '../../../shared/ui/ApprovalCard';
import type { OriaCoreApprovalChoice, OriaCoreApprovalView } from '../model/types';

const terminalStatuses: Record<OriaCoreApprovalView['status'], ApprovalStatus> = {
  pending: 'pending',
  approved_once: 'approved_once',
  approved_session: 'approved_session',
  approved_always: 'approved_always',
  denied: 'denied',
  timed_out: 'expired',
  interrupted: 'cancelled',
  cancelled: 'cancelled',
  stale: 'expired',
};

const copy = {
  zh: {
    fallback: 'Oria Core 需要许可才能继续。',
    timed_out: '已超时，未获批准',
    interrupted: '已中断，未获批准',
    stale: '确认已过期或已处理',
    staleError: '确认已过期或已处理。',
  },
  en: {
    fallback: 'Oria Core needs permission to continue.',
    timed_out: 'Timed out without consent',
    interrupted: 'Interrupted without consent',
    stale: 'Approval expired or was already resolved',
    staleError: 'Approval expired or was already resolved.',
  },
} as const;

export function ApprovalCard({
  approval,
  onRespond,
  language = 'en',
  queueIndex,
  queueTotal,
  queueBusy,
  onQueueStep,
  onApproveAll,
}: {
  approval: OriaCoreApprovalView;
  onRespond: (approval: OriaCoreApprovalView, choice: OriaCoreApprovalChoice) => Promise<void>;
  language?: 'zh' | 'en';
  queueIndex?: number;
  queueTotal?: number;
  queueBusy?: boolean;
  onQueueStep?: (direction: -1 | 1) => void;
  onApproveAll?: () => Promise<void>;
}) {
  const labels = copy[language];
  const cardRef = useRef<HTMLDivElement>(null);
  const submittingRef = useRef(false);
  const [localChoice, setLocalChoice] = useState<OriaCoreApprovalChoice | null>(null);
  const [localError, setLocalError] = useState<string>();
  const pending = approval.status === 'pending';
  const busy = Boolean(queueBusy || approval.submittingChoice || localChoice);
  useEffect(() => setLocalError(undefined), [approval.approvalId]);

  const respond = async (choice: OriaCoreApprovalChoice) => {
    if (!pending || busy || submittingRef.current || !approval.choices.includes(choice)) return;
    submittingRef.current = true;
    setLocalChoice(choice);
    setLocalError(undefined);
    try {
      await onRespond(approval, choice);
    } catch (cause) {
      setLocalError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      submittingRef.current = false;
      setLocalChoice(null);
    }
  };

  const receiptLabel =
    approval.status === 'timed_out' ||
    approval.status === 'interrupted' ||
    approval.status === 'stale'
      ? labels[approval.status]
      : undefined;
  const error =
    approval.error === 'Approval expired or was already resolved.'
      ? labels.staleError
      : approval.error || localError;

  return (
    <div
      ref={cardRef}
      data-oria-core-approval-card={approval.approvalId}
      data-oria-core-approval-status={approval.status}
      className="mx-auto min-w-0 w-full max-w-[var(--thread-content-max-width)] px-5"
      onKeyDown={(event) => {
        if (
          !queueTotal ||
          !pending ||
          busy ||
          event.defaultPrevented ||
          event.repeat ||
          event.nativeEvent.isComposing
        )
          return;
        const choice =
          event.key === 'Escape'
            ? 'deny'
            : event.key === 'Enter' && (event.metaKey || event.ctrlKey)
              ? 'once'
              : undefined;
        if (!choice || !approval.choices.includes(choice)) return;
        event.preventDefault();
        event.stopPropagation();
        void respond(choice);
      }}
    >
      <div className="relative">
        {queueTotal ? (
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11px] leading-4 text-text-300">
            {queueTotal > 1 && (
              <div
                role="group"
                aria-label={language === 'zh' ? '待处理审批' : 'Pending approvals'}
                className="flex items-center gap-1.5 font-medium"
              >
                {onQueueStep && (
                  <button
                    type="button"
                    aria-label={language === 'zh' ? '上一条审批' : 'Previous approval'}
                    className="rounded px-1.5 hover:bg-control-hover disabled:opacity-50"
                    disabled={busy}
                    onClick={() => onQueueStep(-1)}
                  >
                    ←
                  </button>
                )}
                <span aria-live="polite" className="tabular-nums">
                  {queueIndex} / {queueTotal}
                </span>
                {onQueueStep && (
                  <button
                    type="button"
                    aria-label={language === 'zh' ? '下一条审批' : 'Next approval'}
                    className="rounded px-1.5 hover:bg-control-hover disabled:opacity-50"
                    disabled={busy}
                    onClick={() => onQueueStep(1)}
                  >
                    →
                  </button>
                )}
              </div>
            )}
            <span className="ms-auto">
              {[
                approval.choices.includes('once') && (language === 'zh' ? '⌘↵ 批准' : '⌘↵ Approve'),
                approval.choices.includes('deny') && (language === 'zh' ? 'Esc 拒绝' : 'Esc Deny'),
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
            {queueTotal > 1 ? (
              <button
                onClick={() => void onApproveAll?.()}
                disabled={busy || !onApproveAll}
                type="button"
                className="rounded-full border border-border-subtle bg-control/60 px-2.5 py-0.5 text-[11px] font-medium text-text-200 transition-colors hover:bg-control-hover hover:text-text-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oria-accent)] focus-visible:outline-offset-2 disabled:opacity-50"
                title={language === 'zh' ? '批准所有排队的操作' : 'Approve all queued operations'}
              >
                {language === 'zh' ? `全部批准 (${queueTotal})` : `Approve all (${queueTotal})`}
              </button>
            ) : null}
          </div>
        ) : null}
        <SharedApprovalCard
          key={approval.approvalId}
          language={language}
          title={approval.description || labels.fallback}
          command={approval.command}
          reason={[approval.toolName, approval.cwd].filter(Boolean).join(' · ')}
          status={terminalStatuses[approval.status]}
          busy={busy}
          error={error}
          decisions={approval.choices}
          receiptLabel={receiptLabel}
          receiptKey={`${approval.sessionId}:${approval.approvalId}`}
          onDecision={(choice) => void respond(choice)}
        />
      </div>
    </div>
  );
}
