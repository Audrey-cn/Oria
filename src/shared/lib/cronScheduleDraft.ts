import { useEffect, useState } from 'react';

export type CronScheduleLanguage = 'zh' | 'en';

/** Quick choices shared by the Bot routine modal and the Cron panel. Every entry except `custom` is a plain cron expression. */
export const CRON_SCHEDULE_PRESETS = [
  { expression: '0 9 * * *', en: 'Daily at 09:00', zh: '每天 09:00' },
  { expression: '30 9 * * 1-5', en: 'Weekdays at 09:30', zh: '工作日 09:30' },
  { expression: '0 9 * * 1-5', en: 'Weekdays at 09:00', zh: '工作日 09:00' },
  { expression: '0 9 * * 1', en: 'Mondays at 09:00', zh: '每周一 09:00' },
  { expression: '0 * * * *', en: 'Hourly', zh: '每小时' },
] as const;

export const CRON_SCHEDULE_CUSTOM = 'custom';

export const CRON_WEEKDAYS = [
  { value: 1, en: 'Monday', zh: '周一' },
  { value: 2, en: 'Tuesday', zh: '周二' },
  { value: 3, en: 'Wednesday', zh: '周三' },
  { value: 4, en: 'Thursday', zh: '周四' },
  { value: 5, en: 'Friday', zh: '周五' },
  { value: 6, en: 'Saturday', zh: '周六' },
  { value: 0, en: 'Sunday', zh: '周日' },
] as const;

export type CronScheduleMode = 'daily' | 'weekly' | 'custom';

export interface CronScheduleDraft {
  /** Cron weekdays are 0=Sunday … 6=Saturday. */
  weekday?: number;
  mode: CronScheduleMode;
  /** 24h HH:MM for daily/weekly. */
  time: string;
  showAdvanced: boolean;
  custom: string;
}

/** 15 8 * * 1 — 08:15 every Monday. */
export function buildWeeklyCron(weekday: number, time: string): string {
  const [hour = '8', minute = '15'] = time.split(':');
  return `${Number(minute)} ${Number(hour)} * * ${weekday}`;
}

export function buildDailyCron(time: string): string {
  const [hour = '8', minute = '15'] = time.split(':');
  return `${Number(minute)} ${Number(hour)} * * *`;
}

/** Reads a plain five-field daily/weekly expression; anything else is left to the custom editor. */
export function parseSimpleCron(
  expression: string
): { time: string; weekday: number | null } | null {
  const match = /^(0|[1-9]\d*)\s+(0|[1-9]\d*)\s+\*\s+\*\s+(\*|[0-7])$/.exec(expression.trim());
  if (!match) return null;
  const minute = Number(match[1]);
  const hour = Number(match[2]);
  if (minute > 59 || hour > 23) return null;
  const weekday = match[3] === '*' ? null : Number(match[3]);
  return { time: `${pad2(hour)}:${pad2(minute)}`, weekday };
}

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

export function defaultCronScheduleDraft(expression: string): CronScheduleDraft {
  if (!expression.trim()) return DEFAULT_CRON_SCHEDULE;
  const parsed = parseSimpleCron(expression);
  if (parsed) {
    return {
      ...(parsed.weekday === null ? {} : { weekday: parsed.weekday }),
      mode: parsed.weekday === null ? 'daily' : 'weekly',
      time: parsed.time,
      showAdvanced: false,
      custom: expression.trim(),
    };
  }
  return { mode: 'custom', time: '08:15', showAdvanced: true, custom: expression.trim() };
}

/** Empty creates start with the documented default: every Monday at 08:15. */
export const DEFAULT_CRON_SCHEDULE: CronScheduleDraft = {
  mode: 'weekly',
  time: '08:15',
  showAdvanced: false,
  custom: buildWeeklyCron(1, '08:15'),
};

export function resolveCronScheduleDraft(draft: CronScheduleDraft, weekday: number): string {
  if (draft.mode === 'custom') return draft.custom.trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(draft.time)) return '';
  if (draft.mode === 'daily') return buildDailyCron(draft.time);
  return buildWeeklyCron(draft.weekday ?? weekday, draft.time);
}

const CRON_FIELD_RANGES = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
  [0, 59],
  [1970, 2099],
] as const;
const CRON_MONTHS = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
];
const CRON_DAY_NAMES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** Five- to seven-field cron syntax check; legacy natural-language expressions are kept valid by hosts. */
export function isValidCronExpression(value: string): boolean {
  const schedule = value.trim().toLowerCase();
  const fields = schedule.split(/\s+/);
  if (fields.length < 5 || fields.length > CRON_FIELD_RANGES.length) return false;
  return fields.every((field, index) => {
    const [min, max] = CRON_FIELD_RANGES[index];
    const names = index === 3 ? CRON_MONTHS : index === 4 ? CRON_DAY_NAMES : [];
    const numbers = field.replace(/[a-z]{3}/g, (name) =>
      names.includes(name) ? String(names.indexOf(name) + min) : name
    );
    return numbers.split(',').every((part) => {
      if (index === 2 && part === 'l') return true;
      const match = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(part);
      if (!match) return false;
      const [, start, end, step] = match;
      const inRange = (number: string) => Number(number) >= min && Number(number) <= max;
      return (
        (start === '*' ? end === undefined : inRange(start)) &&
        (end === undefined || inRange(end)) &&
        (step === undefined || Number(step) > 0)
      );
    });
  });
}

// Older jobs may still carry natural-language schedules; keep accepting them.
export function validSchedule(value: string): boolean {
  const schedule = value.trim().toLowerCase();
  if (
    /^(?:(?:in|every)\s+)?(?:[1-9]\d*|0+[1-9]\d*)?\s*(?:m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)$/.test(
      schedule
    )
  )
    return true;
  if (/^\d{4}-\d{2}-\d{2}(?:$|[t ])/.test(schedule)) return Number.isFinite(Date.parse(schedule));
  const natural =
    /^(?:every\s+)?(.+?)\s+(?:at\s+)?(noon|midday|midnight|\d{1,2}(?::[0-5]\d)?(?:\s*[ap]m)?)$/.exec(
      schedule
    );
  if (natural) {
    const days = natural[1].split(/[\s,]+/);
    const dayList = days.filter((day) => day !== 'and');
    const hour = Number.parseInt(natural[2], 10);
    const validTime =
      Number.isNaN(hour) || (/[ap]m$/.test(natural[2]) ? hour >= 1 && hour <= 12 : hour <= 23);
    const validDays =
      (days.length === 1 && /^(day|daily|weekday|weekdays|weekend|weekends)$/.test(days[0])) ||
      (dayList.length > 0 &&
        dayList.every((day) =>
          /^(sun(day)?|mon(day)?|tue(sday)?|wed(nesday)?|thu(rsday)?|fri(day)?|sat(urday)?)$/.test(
            day
          )
        ));
    if (validTime && validDays) return true;
  }
  return isValidCronExpression(schedule);
}

export const CRON_DEFAULT_DELIVER = 'local';

export interface CronDeliveryTargetLike {
  id: string;
  name: string;
  homeTargetSet?: boolean;
}

export type CronDeliverOption = {
  value: string;
  label: string;
  kind: 'default' | 'target' | 'legacy';
};

export function cronDeliverLabel(
  target: CronDeliveryTargetLike,
  language: CronScheduleLanguage
): string {
  if (target.id === CRON_DEFAULT_DELIVER) {
    return language === 'zh' ? '本地（默认）' : 'Local (default)';
  }
  return target.name || target.id;
}

/**
 * Exactly the targets `getCronDeliveryTargets` reports — the same source every
 * cron surface already uses. A saved value that is no longer listed stays
 * selectable so edits never drop it.
 */
export function cronDeliverOptions(
  targets: ReadonlyArray<CronDeliveryTargetLike> | null | undefined,
  current: string,
  language: CronScheduleLanguage
): CronDeliverOption[] {
  const list = [
    { id: CRON_DEFAULT_DELIVER, name: 'Local' },
    ...(targets ?? []).filter(
      (target) => target.id !== CRON_DEFAULT_DELIVER && target.homeTargetSet !== false
    ),
  ];
  const options: CronDeliverOption[] = list.map((target) => ({
    value: target.id,
    label:
      target.id === CRON_DEFAULT_DELIVER
        ? cronDeliverLabel(target, language)
        : target.name || target.id,
    kind: target.id === CRON_DEFAULT_DELIVER ? 'default' : 'target',
  }));
  if (current && !options.some((option) => option.value === current)) {
    options.push({
      value: current,
      label: language === 'zh' ? `${current}（当前不可用）` : `${current} (currently unavailable)`,
      kind: 'legacy',
    });
  }
  return options;
}

/** Effective delivery for a draft: an untouched draft follows the runtime default, never a silent rewrite of saved values. */
export function resolveCronDeliver(
  draft: string,
  _targets: ReadonlyArray<CronDeliveryTargetLike> | null | undefined
): string {
  // A missing choice must never select an external recipient.
  return draft || CRON_DEFAULT_DELIVER;
}

/**
 * Best available source for a saved job's delivery, loaded or not. `runtime`
 * means it is part of the target list; `local-default` means the runtime has no
 * explicit deliver target.
 */
export function cronDeliverSource(
  deliver: string | null | undefined,
  targets: ReadonlyArray<CronDeliveryTargetLike> | null | undefined
): 'runtime' | 'local-default' | 'unknown' {
  if (!deliver || deliver === 'local') return 'local-default';
  if (!targets) return 'unknown';
  return targets.some((target) => target.id === deliver) ? 'runtime' : 'unknown';
}

/**
 * A pending delivery edit blocks "run now" exactly like a schedule/text edit:
 * the run must not execute against a delivery the user has not yet saved.
 */
export function cronDeliveryDirty(
  original: string,
  draft: string,
  targets: ReadonlyArray<CronDeliveryTargetLike> | null | undefined
): boolean {
  return resolveCronDeliver(draft, targets) !== (original || CRON_DEFAULT_DELIVER);
}

/** `Intl.DateTimeFormat` names the host time zone the runtime schedules in. */
export function hostTimeZoneLabel(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'local';
  } catch {
    return 'local';
  }
}

/** Loads usable delivery targets once while a form is open; failures keep the draft and allow retry. */
export function useCronDeliveryTargets(
  load: (() => Promise<CronDeliveryTargetLike[]>) | undefined,
  enabled: boolean
) {
  const [targets, setTargets] = useState<CronDeliveryTargetLike[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!enabled || !load) return;
    let current = true;
    setLoading(true);
    setFailed(false);
    void load().then(
      (next) => {
        if (!current) return;
        setTargets(next);
        setLoading(false);
      },
      () => {
        if (!current) return;
        setFailed(true);
        setLoading(false);
      }
    );
    return () => {
      current = false;
    };
  }, [load, enabled, attempt]);
  return {
    targets,
    loading,
    failed,
    // The last good list survives a failed attempt so the draft is never reset.
    stale: Boolean(failed && targets),
    retry: () => setAttempt((value) => value + 1),
  };
}

export const cronScheduleCopy = {
  schedule: { en: 'Schedule', zh: '运行时间' },
  daily: { en: 'Daily', zh: '每天' },
  weekly: { en: 'Weekly', zh: '每周' },
  time: { en: 'At', zh: '时间' },
  weekday: { en: 'Day', zh: '星期' },
  custom: { en: 'Custom', zh: '自定义' },
  customExpression: { en: 'Cron expression', zh: 'cron 表达式' },
  quick: { en: 'Quick choices', zh: '常用时间' },
  advanced: { en: 'Advanced (cron expression)', zh: '高级（自定义 cron）' },
  saved: {
    en: 'Matches the saved schedule; it stays unchanged.',
    zh: '与已保存的运行计划一致，不会改动。',
  },
  expression: { en: 'Cron expression', zh: 'cron 表达式' },
  scheduleInvalid: {
    en: 'This schedule could not be read. Choose a time above, or enter 0 9 * * * for daily at 09:00.',
    zh: '无法识别这个时间设置。请选择上方的常用时间，或输入 0 9 * * *（每天 09:00）。',
  },
  summarize(expression: string, language: CronScheduleLanguage): string {
    const parsed = parseSimpleCron(expression);
    if (!parsed) return expression;
    const weekday =
      parsed.weekday === null ? null : CRON_WEEKDAYS.find((day) => day.value === parsed.weekday);
    if (weekday) {
      return language === 'zh'
        ? `每${weekday.zh} ${parsed.time}`
        : `Every ${weekday.en.toLowerCase()} at ${parsed.time}`;
    }
    return language === 'zh' ? `每天 ${parsed.time}` : `Every day at ${parsed.time}`;
  },
  timeZone: {
    en: 'Estimated in the local time zone',
    zh: '按本机时区预估',
  },
  delivery: { en: 'Delivery', zh: '投递目标' },
  deliverySourceDefault: {
    en: 'Saved as local-only (no delivery target)',
    zh: '已保存为仅本地（无投递目标）',
  },
  deliverySourceRuntime: { en: 'Saved delivery target', zh: '已保存的投递目标' },
  deliverySourceUnknown: {
    en: 'Saved value (target list not loaded)',
    zh: '已保存的目标（当前无法核对）',
  },
  deliveryLoading: { en: 'Loading delivery targets…', zh: '正在加载投递目标…' },
  deliveryFailed: {
    en: 'Could not load delivery targets. Your current choice is kept.',
    zh: '暂时无法加载投递目标，已保留当前选择。',
  },
  retry: { en: 'Retry', zh: '重试' },
  deliveryDefault: {
    en: 'Local only (default): results stay on this device.',
    zh: '仅保存在本地（默认）：结果只留在本机。',
  },
  deliveryLegacy: {
    en: 'This target is no longer available. It will be kept unless you pick another.',
    zh: '这个目标当前不可用，除非你选择其他目标，否则会保留原值。',
  },
} as const;
