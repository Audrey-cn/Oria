import { useId } from 'react';

import {
  cronDeliverOptions,
  cronScheduleCopy as copy,
  resolveCronDeliver,
  type CronDeliveryTargetLike,
  type CronScheduleLanguage,
} from '../lib/cronScheduleDraft';

/**
 * Delivery picker shared by Bot routines and Cron jobs. Only lists targets the
 * runtime reports as usable, keeps a saved-but-unlisted value selectable, and
 * says plainly that local-only delivery is the default, or that the unlisted
 * saved value is kept unless replaced.
 */
export function CronDeliverySelect({
  value,
  targets,
  language,
  loading,
  failed,
  onRetry,
  disabled,
  className,
  onChange,
}: {
  value: string;
  targets: ReadonlyArray<CronDeliveryTargetLike> | null;
  language: CronScheduleLanguage;
  loading?: boolean;
  failed?: boolean;
  onRetry?(): void;
  disabled?: boolean;
  className?: string;
  onChange(next: string): void;
}) {
  const id = useId();
  const text = copy;
  const options = cronDeliverOptions(targets, value, language);
  const current = resolveCronDeliver(value, targets);
  const hintId = id + '-hint';

  return (
    <>
      <select
        id={id}
        aria-label={text.delivery[language]}
        data-oria-core-cron-field-deliver
        value={current}
        disabled={disabled || loading}
        aria-describedby={hintId}
        onChange={(event) => onChange(event.target.value)}
        className={className}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value} data-cron-deliver-kind={option.kind}>
            {typeof option.label === 'string' ? option.label : option.label[language]}
          </option>
        ))}
      </select>
      {loading ? (
        <span className="mt-0.5 block text-[10px] text-text-500">
          {text.deliveryLoading[language]}
        </span>
      ) : (
        <>
          {failed ? (
            <span role="alert" className="mt-0.5 block text-[10px] text-danger">
              {text.deliveryFailed[language]}{' '}
              {onRetry ? (
                <button type="button" className="text-accent hover:underline" onClick={onRetry}>
                  {text.retry[language]}
                </button>
              ) : null}
            </span>
          ) : null}
          <span id={hintId} className="mt-0.5 block text-[10px] text-text-500">
            {options.some((option) => option.kind === 'legacy')
              ? text.deliveryLegacy[language]
              : current === 'local'
                ? text.deliveryDefault[language]
                : language === 'zh'
                  ? '运行后发到所选目标。'
                  : 'Results go to the selected destination.'}
          </span>
        </>
      )}
    </>
  );
}
