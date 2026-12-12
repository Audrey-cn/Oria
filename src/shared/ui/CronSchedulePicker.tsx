import { useId } from 'react';

import {
  CRON_SCHEDULE_CUSTOM,
  CRON_SCHEDULE_PRESETS,
  CRON_WEEKDAYS,
  cronScheduleCopy as copy,
  defaultCronScheduleDraft,
  hostTimeZoneLabel,
  resolveCronScheduleDraft,
  type CronScheduleDraft,
  type CronScheduleLanguage,
} from '../lib/cronScheduleDraft';

export interface CronSchedulePickerProps {
  value: number | undefined;
  schedule: CronScheduleDraft;
  language: CronScheduleLanguage;
  original?: string;
  invalid?: boolean;
  disabled?: boolean;
  onChange(next: CronScheduleDraft): void;
  /** Shared styling for hosts that use the settings-form look. */
  fieldClassName?: string;
  buttonClassName?: string;
}

/**
 * Single schedule editor for Bot routines and Cron jobs: daily/weekly with a
 * time, the shared quick choices, then an explicit advanced cron expression.
 */
export function CronSchedulePicker({
  value,
  schedule,
  language,
  original,
  invalid,
  disabled,
  onChange,
  fieldClassName,
  buttonClassName,
}: CronSchedulePickerProps) {
  const id = useId();
  const text = copy;
  const l = language;
  const patch = (next: Partial<CronScheduleDraft>) => onChange({ ...schedule, ...next });
  const expression = resolveCronScheduleDraft(schedule, value ?? 1);
  const hintId = id + '-hint';
  const field = fieldClassName ?? 'bot-modal-input';
  const button =
    buttonClassName ??
    'rounded-full border border-border-subtle bg-control px-2 py-1 text-xs text-text-300 hover:bg-control-hover aria-pressed:border-accent aria-pressed:text-accent disabled:opacity-50';
  const quickExpression = expression;

  const next = new Date();
  const now = next.getTime();
  const [hour, minute] = schedule.time.split(':').map(Number);
  next.setHours(hour, minute, 0, 0);
  if (schedule.mode === 'weekly')
    next.setDate(next.getDate() + ((((schedule.weekday ?? 1) % 7) - next.getDay() + 7) % 7));
  if (next.getTime() <= now) next.setDate(next.getDate() + (schedule.mode === 'weekly' ? 7 : 1));
  return (
    <div data-cron-schedule-picker className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {(['daily', 'weekly', CRON_SCHEDULE_CUSTOM] as const).map((mode) => (
          <button
            key={mode}
            type="button"
            data-cron-schedule-mode={mode}
            aria-pressed={schedule.mode === mode}
            disabled={disabled}
            className={button}
            onClick={() =>
              patch({
                mode,
                custom: mode === 'custom' ? expression : schedule.custom,
                showAdvanced: mode === 'custom',
              })
            }
          >
            {text[mode][l]}
          </button>
        ))}
      </div>
      {schedule.mode !== 'custom' ? (
        <div className="flex flex-wrap items-end gap-2">
          {schedule.mode === 'weekly' && (
            <label className="text-[11px] text-text-500">
              <span className="block">{text.weekday[l]}</span>
              <select
                data-cron-schedule-weekday
                value={schedule.weekday ?? 1}
                disabled={disabled}
                onChange={(event) => patch({ weekday: Number(event.target.value) })}
                className={field}
              >
                {CRON_WEEKDAYS.map((day) => (
                  <option key={day.value} value={day.value}>
                    {day[l]}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="text-[11px] text-text-500">
            <span className="block">{text.time[l]}</span>
            <input
              type="time"
              data-cron-schedule-time
              value={schedule.time}
              disabled={disabled}
              onChange={(event) => patch({ time: event.target.value })}
              className={field}
            />
          </label>
        </div>
      ) : null}
      {
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={text.quick[l]}>
          {CRON_SCHEDULE_PRESETS.map((preset) => (
            <button
              key={preset.expression}
              type="button"
              aria-pressed={quickExpression === preset.expression}
              disabled={disabled}
              className={button}
              onClick={() => onChange(defaultCronScheduleDraft(preset.expression))}
            >
              {preset[l]}
            </button>
          ))}
        </div>
      }
      {(schedule.mode === 'custom' || schedule.showAdvanced) && (
        <label className="block text-[11px] text-text-500">
          <span className="block">
            {schedule.mode === 'custom' ? text.customExpression[l] : text.expression[l]}
          </span>
          <input
            data-oria-core-cron-field-schedule
            aria-label={language === 'zh' ? '自定义运行计划' : 'Custom schedule'}
            data-cron-schedule-expression
            value={schedule.custom}
            disabled={disabled}
            maxLength={512}
            placeholder="0 9 * * 1-5"
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? hintId : undefined}
            onChange={(event) => patch({ custom: event.target.value })}
            className={field}
          />
        </label>
      )}
      {schedule.mode !== 'custom' &&
      !schedule.showAdvanced &&
      original === expression &&
      expression !== '' ? (
        <p className="text-[10px] text-text-500" data-cron-schedule-saved>
          {text.saved[l]}
        </p>
      ) : null}
      {schedule.mode !== 'custom' && !schedule.showAdvanced ? (
        <button
          type="button"
          className="text-[11px] text-text-500 underline-offset-2 hover:underline"
          disabled={disabled}
          onClick={() => patch({ mode: 'custom', showAdvanced: true, custom: expression })}
        >
          {text.advanced[l]}
        </button>
      ) : null}
      {invalid ? (
        <p id={hintId} className="text-[11px] text-danger">
          {text.scheduleInvalid[l]}
        </p>
      ) : null}
      <p className="text-[10px] text-text-500" data-cron-schedule-timezone>
        {schedule.mode !== 'custom' && expression && Number.isFinite(next.getTime()) && (
          <>
            {language === 'zh' ? '预计下次 ' : 'Next estimate '}
            {next.toLocaleString(language === 'zh' ? 'zh-CN' : 'en', {
              month: 'short',
              day: 'numeric',
              weekday: 'short',
              hour: '2-digit',
              minute: '2-digit',
            })}{' '}
            ·{' '}
          </>
        )}
        {`${text.timeZone[l]} · ${hostTimeZoneLabel()}`}
      </p>
    </div>
  );
}
