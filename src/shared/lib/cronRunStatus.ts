export type CronLanguage = 'zh' | 'en';

export type CronRunKind =
  'never' | 'generated' | 'delivery_failed' | 'failed' | 'cancelled' | 'unknown';

export type CronActivityStatus =
  'running' | 'delivery_failed' | 'failed' | 'unknown' | 'paused' | 'generated' | 'monitoring';

export interface CronRunInput {
  enabled?: boolean | null;
  state?: string | null;
  lastRunAt?: string | null;
  lastStatus?: string | null;
  lastError?: string | null;
  lastDeliveryError?: string | null;
  nextRunAt?: string | null;
  deliver?: string | null;
}

/** Language-free interpretation: the bot activity feed projects without a locale. */
export interface CronRunFacts {
  kind: CronRunKind;
  activityStatus: CronActivityStatus;
  /** A delivery error is recorded for this job, whatever the run itself did. */
  deliveryFailed: boolean;
  /** Every recorded run/delivery message; never claims anything was generated. */
  errorText: string | null;
}

export interface CronRunView extends CronRunFacts {
  /** What happened to this run, never a delivery promise. */
  runLabel: string;
  /** Delivery can only be called failed, local, or unknown without a receipt. */
  deliveryLabel: string | null;
  nextLabel: string | null;
}

const localDeliveryId = 'local';

function displayTime(value: string | null | undefined, language: CronLanguage): string {
  if (!value) return '';
  const ms = Date.parse(value);
  return Number.isFinite(ms)
    ? new Date(ms).toLocaleString(language === 'zh' ? 'zh-CN' : 'en', {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '';
}

/**
 * One read-only interpretation shared by the bot activity feed and the cron
 * panel. Channel acceptance is not proof of delivery, so a healthy run with a
 * remote target stays explicitly "unknown" until the runtime records otherwise.
 *
 * Generation outcome wins over delivery noise: `last_status: 'error'` means the
 * run produced nothing, so it must never be folded into "generated, delivery
 * failed" just because a delivery error is also on the record (the runtime
 * stamps both when a failed run still left a delivery attempt behind).
 */
export function cronRunFacts(input: CronRunInput): CronRunFacts {
  const lastStatus = input.lastStatus ?? null;
  const runError = input.lastError?.trim() || '';
  const deliveryError = input.lastDeliveryError?.trim() || '';
  // `last_status` is authoritative for the run's own outcome (the runtime
  // clears `last_error` on success); a leftover message alone still counts as
  // a generation failure unless the status already says the run completed.
  const failed =
    lastStatus === 'error' ||
    (Boolean(runError) && lastStatus !== 'ok' && lastStatus !== 'delivery_failed');
  const deliveryFailed = Boolean(deliveryError) || lastStatus === 'delivery_failed';
  const cancelled = !failed && lastStatus === 'cancelled';
  const generated = !failed && !deliveryFailed && lastStatus === 'ok';
  const unknown =
    !failed && !deliveryFailed && !cancelled && !generated && Boolean(input.lastRunAt);
  const kind: CronRunKind = failed
    ? 'failed'
    : deliveryFailed
      ? 'delivery_failed'
      : cancelled
        ? 'cancelled'
        : generated
          ? 'generated'
          : unknown
            ? 'unknown'
            : 'never';
  // Keep every recorded message: a failed run can carry a delivery error too.
  const errorText = failed
    ? (deliveryFailed ? [runError, deliveryError] : [runError]).filter(Boolean).join('\n') || null
    : deliveryFailed
      ? deliveryError || runError || null
      : null;
  const activityStatus: CronActivityStatus =
    input.state === 'running'
      ? 'running'
      : kind === 'delivery_failed'
        ? 'delivery_failed'
        : kind === 'failed'
          ? 'failed'
          : kind === 'unknown'
            ? 'unknown'
            : input.enabled === false
              ? 'paused'
              : kind === 'generated'
                ? 'generated'
                : 'monitoring';
  return { kind, activityStatus, deliveryFailed, errorText };
}

export function cronRunView(input: CronRunInput, language: CronLanguage): CronRunView {
  const zh = language === 'zh';
  const facts = cronRunFacts(input);
  const { kind, deliveryFailed } = facts;
  const runLabel = {
    never: zh ? '尚未运行' : 'Never run',
    generated: zh ? '本次已生成' : 'Generated this run',
    delivery_failed: zh ? '本次已生成，投递失败' : 'Generated, delivery failed',
    failed: zh ? '本次运行失败' : 'This run failed',
    cancelled: zh ? '本次运行已取消' : 'This run was cancelled',
    unknown: zh ? '本次结果不明' : 'This run is unresolved',
  }[kind];
  const deliver = input.deliver?.trim() || '';
  let deliveryLabel: string | null = null;
  // Pure delivery failures already include the outcome in the run label.
  if (deliveryFailed && kind !== 'delivery_failed') {
    deliveryLabel = zh ? '投递失败' : 'Delivery failed';
  } else if (kind === 'generated' || kind === 'unknown') {
    if (!deliver || deliver === localDeliveryId) {
      deliveryLabel = zh ? '仅保存在本地' : 'Saved locally';
    } else {
      deliveryLabel = zh
        ? '投递状态不明（尚未收到送达回执）'
        : 'Delivery unknown (no delivery receipt yet)';
    }
  }
  const nextTime = displayTime(input.nextRunAt, language);
  const nextLabel =
    input.enabled === false
      ? zh
        ? '已暂停，恢复定时后重新排期'
        : 'Paused; the schedule resumes when re-enabled'
      : nextTime
        ? zh
          ? `下次：${nextTime}`
          : `Next: ${nextTime}`
        : null;
  return { ...facts, runLabel, deliveryLabel, nextLabel };
}

export function cronRunAction(
  input: { enabled?: boolean | null },
  dirty: boolean,
  language: CronLanguage
): {
  blocked: boolean;
  label: string;
  confirmLabel: string;
  consequence: string;
} {
  const zh = language === 'zh';
  if (dirty) {
    return {
      blocked: true,
      label: zh ? '先保存或放弃修改' : 'Save or discard changes first',
      confirmLabel: '',
      consequence: zh
        ? '有未保存的修改，不能直接运行。请先保存或撤销这些修改。'
        : 'Unsaved changes cannot be run. Save or discard them first.',
    };
  }
  if (input.enabled === false) {
    return {
      blocked: false,
      label: zh ? '恢复定时并立即运行' : 'Resume schedule and run now',
      confirmLabel: zh ? '恢复并运行' : 'Resume and run',
      consequence: zh
        ? '任务已暂停。现在运行会恢复定时计划，并立即执行一次。'
        : 'This routine is paused. Running now resumes its schedule and runs it once.',
    };
  }
  return {
    blocked: false,
    label: zh ? '立即运行' : 'Run now',
    confirmLabel: zh ? '确认运行' : 'Run now',
    consequence: zh
      ? '立即运行一次，现有定时计划不变。'
      : 'Runs once now; the existing schedule is unchanged.',
  };
}
