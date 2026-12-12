import { useEffect, useRef, useState } from 'react';
import { RefreshCw, Send } from 'lucide-react';
import './CronRedelivery.css';

export type CronRedeliveryLanguage = 'zh' | 'en';

export type CronRedeliveryState = 'available' | 'pending' | 'delivered' | 'failed' | 'unknown';

export interface CronRedeliveryInfo {
  executionId: string;
  state: CronRedeliveryState;
}

export interface CronRedeliveryProps {
  language: CronRedeliveryLanguage;
  profile: string | null;
  jobId: string;
  /** Display name of the job's saved delivery target. */
  deliveryName: string;
  redelivery?: CronRedeliveryInfo | null;
  disabled?: boolean;
  onRefresh?: () => void;
}

const COPY = {
  zh: {
    title: '补发原结果',
    savedTarget: '已保存的投递目标',
    confirmOnly: '只补发原结果，不重新运行',
    confirm: '确认补发',
    cancel: '取消',
    sending: '正在补发…',
    refresh: '刷新状态',
    state: '补发状态',
    states: {
      available: '可补发',
      pending: '补发排队中',
      delivered: '已交给投递渠道，尚未确认对方收到',
      failed: '补发失败',
      unknown: '补发状态未知',
    } satisfies Record<CronRedeliveryState, string>,
    none: '没有可补发的原结果。',
    lost: '暂时不能确认是否送达。请刷新状态，不会自动重发。',
    notRerun: '补发不会重新运行任务。',
  },
  en: {
    title: 'Resend the original result',
    savedTarget: 'Saved delivery target',
    confirmOnly: 'Resend the original result only — the job will not re-run',
    confirm: 'Confirm resend',
    cancel: 'Cancel',
    sending: 'Resending…',
    refresh: 'Refresh status',
    state: 'Resend status',
    states: {
      available: 'Ready to resend',
      pending: 'Resend queued',
      delivered: 'Resend registered for delivery (not a confirmed arrival)',
      failed: 'Resend failed',
      unknown: 'Resend status unknown',
    } satisfies Record<CronRedeliveryState, string>,
    none: 'No saved result to resend.',
    lost: 'The resend status could not be confirmed. Refresh to check. Nothing is resent automatically.',
    notRerun: 'Resending never re-runs the job.',
  },
} as const;

/**
 * Saved-result redelivery control for a cron job detail. Resends the stored
 * original result to its saved target only — it never triggers a job run, and
 * it only sends after an explicit confirmation while state is `available`.
 */
export function CronRedelivery({
  language,
  profile,
  jobId,
  deliveryName,
  redelivery = null,
  disabled = false,
  onRefresh,
}: CronRedeliveryProps) {
  const copy = COPY[language === 'zh' ? 'zh' : 'en'];
  const [confirming, setConfirming] = useState(false);
  const sendingRef = useRef(false);
  const [sending, setSending] = useState(false);
  const [receipt, setReceipt] = useState<CronRedeliveryState | null>(null);
  const state = receipt ?? redelivery?.state ?? null;
  const canResend = !disabled && state === 'available' && !!redelivery;

  // A changed execution (or refreshed state) invalidates an open confirmation.
  useEffect(() => {
    setConfirming(false);
    setReceipt(null);
  }, [jobId, profile, deliveryName, redelivery?.executionId, redelivery?.state]);

  const beginConfirm = () => {
    if (!canResend || sendingRef.current) return;
    setConfirming(true);
  };

  const cancelConfirm = () => {
    if (sendingRef.current) return;
    setConfirming(false);
  };

  const confirmResend = async () => {
    if (!canResend || sendingRef.current || !redelivery) return;
    sendingRef.current = true;
    setSending(true);
    try {
      const result = await window.electronAPI.oriaCore.redeliverHubCronJob({
        profile,
        id: jobId,
        executionId: redelivery.executionId,
      });
      setReceipt(
        result.id === jobId &&
          result.redelivery?.executionId === redelivery.executionId &&
          result.redelivery.state !== 'available'
          ? result.redelivery.state
          : 'unknown'
      );
    } catch {
      setReceipt('unknown');
    } finally {
      sendingRef.current = false;
      setSending(false);
      setConfirming(false);
      onRefresh?.();
    }
  };

  return (
    <section className="cron-redelivery" data-testid="cron-redelivery">
      <div className="cron-redelivery-header">
        <span className="cron-redelivery-title">{copy.title}</span>
        <button
          type="button"
          className="cron-redelivery-refresh"
          data-testid="cron-redelivery-refresh"
          disabled={disabled || sending || !onRefresh}
          onClick={onRefresh}
        >
          <RefreshCw size={12} strokeWidth={1.75} aria-hidden="true" />
          {copy.refresh}
        </button>
      </div>
      <p className="cron-redelivery-target">
        {copy.savedTarget}: <strong>{deliveryName}</strong>
      </p>
      {redelivery ? (
        <>
          <p
            className="cron-redelivery-state"
            data-testid="cron-redelivery-state"
            data-state={state}
          >
            {copy.state}: {state ? copy.states[state] : copy.states.unknown}
          </p>
          {state === 'available' ? (
            confirming ? (
              <div className="cron-redelivery-confirm" data-testid="cron-redelivery-confirm">
                <p className="cron-redelivery-check">
                  <span>{copy.confirmOnly}</span>
                </p>
                <p className="cron-redelivery-note">{copy.notRerun}</p>
                <div className="cron-redelivery-actions">
                  <button
                    type="button"
                    className="cron-redelivery-cancel"
                    data-testid="cron-redelivery-cancel"
                    disabled={sending}
                    onClick={cancelConfirm}
                  >
                    {copy.cancel}
                  </button>
                  <button
                    type="button"
                    className="cron-redelivery-send"
                    data-testid="cron-redelivery-send"
                    disabled={disabled || sending}
                    onClick={() => void confirmResend()}
                  >
                    <Send size={12} strokeWidth={1.75} aria-hidden="true" />
                    {sending ? copy.sending : copy.confirm}
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                className="cron-redelivery-start"
                data-testid="cron-redelivery-start"
                disabled={!canResend}
                onClick={beginConfirm}
              >
                {copy.confirm}
              </button>
            )
          ) : (
            <p className="cron-redelivery-note" data-testid="cron-redelivery-blocked">
              {state === 'unknown' || state === 'pending' ? copy.lost : copy.notRerun}
            </p>
          )}
        </>
      ) : (
        <p className="cron-redelivery-none" data-testid="cron-redelivery-none">
          {copy.none}
        </p>
      )}
    </section>
  );
}
