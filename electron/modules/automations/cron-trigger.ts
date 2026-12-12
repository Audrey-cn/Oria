/**
 * Cron expression parser and next-run computation.
 *
 * Supports standard 5-field cron expressions:
 *   minute hour day-of-month month day-of-week
 *
 * Features:
 *   - Wildcards (*), Ranges (1-5), Lists (1,3,5)
 *   - Steps: star/5, 1-10/2
 *   - Day-of-week: 0-6 (0=Sun, 7=Sun alias)
 *
 * No external dependencies. Pure, deterministic, unit-testable.
 */

// ── Types ──────────────────────────────────────────────────────────────────

export interface CronFields {
  minutes: number[];
  hours: number[];
  daysOfMonth: number[];
  months: number[];
  daysOfWeek: number[]; // 0=Sun .. 6=Sat
}

export interface CronParseResult {
  valid: boolean;
  error?: string;
  fields?: CronFields;
  expression?: string;
}

// ── Parsing ────────────────────────────────────────────────────────────────

const FIELD_RANGES: Array<{ min: number; max: number; name: string }> = [
  { min: 0, max: 59, name: 'minute' },
  { min: 0, max: 23, name: 'hour' },
  { min: 1, max: 31, name: 'day-of-month' },
  { min: 1, max: 12, name: 'month' },
  { min: 0, max: 7, name: 'day-of-week' }, // 7 = 0 (Sun)
];

function expandField(raw: string, min: number, max: number): number[] {
  const values = new Set<number>();

  for (const part of raw.split(',')) {
    const trimmed = part.trim();

    // Step: */2 or 1-5/2
    const stepMatch = trimmed.match(/^(.+)\/(\d+)$/);
    const step = stepMatch ? parseInt(stepMatch[2], 10) : 1;
    const rangePart = stepMatch ? stepMatch[1] : trimmed;

    if (rangePart === '*') {
      for (let i = min; i <= max; i += step) {
        values.add(i);
      }
    } else if (rangePart.includes('-')) {
      const [startStr, endStr] = rangePart.split('-');
      const start = parseInt(startStr, 10);
      const end = parseInt(endStr, 10);
      if (isNaN(start) || isNaN(end) || start < min || end > max || start > end) {
        continue;
      }
      for (let i = start; i <= end; i += step) {
        values.add(i);
      }
    } else {
      const val = parseInt(rangePart, 10);
      if (!isNaN(val) && val >= min && val <= max) {
        values.add(val);
      }
    }
  }

  return [...values].sort((a, b) => a - b);
}

/**
 * Parse a 5-field cron expression into its component fields.
 * Returns a result with valid=true and fields, or valid=false with an error message.
 */
export function parseCronExpression(expression: string): CronParseResult {
  const trimmed = expression.trim().replace(/^CRON:/i, '');
  const parts = trimmed.split(/\s+/);

  if (parts.length !== 5) {
    return {
      valid: false,
      error: `Expected 5 fields (minute hour day-of-month month day-of-week), got ${parts.length}.`,
    };
  }

  const fields: Partial<CronFields> = {};

  for (let i = 0; i < 5; i++) {
    const { min, max, name } = FIELD_RANGES[i];
    const expanded = expandField(parts[i], min, max);
    if (expanded.length === 0) {
      return { valid: false, error: `Invalid ${name} field: "${parts[i]}".` };
    }
    const key = (['minutes', 'hours', 'daysOfMonth', 'months', 'daysOfWeek'] as const)[i];
    fields[key] = expanded;
  }

  // Normalize day-of-week 7 → 0
  if (fields.daysOfWeek!.includes(7)) {
    const normalized = new Set(fields.daysOfWeek!);
    normalized.delete(7);
    normalized.add(0);
    fields.daysOfWeek = [...normalized].sort((a, b) => a - b);
  }

  return { valid: true, fields: fields as CronFields, expression: trimmed };
}

// ── Validation ─────────────────────────────────────────────────────────────

/**
 * Returns true if the expression is a valid 5-field cron expression.
 */
export function isValidCron(expression: string): boolean {
  return parseCronExpression(expression).valid;
}

// ── Matching ───────────────────────────────────────────────────────────────

/**
 * Check whether a cron expression matches a specific Date (minute-level).
 * Useful for testing and for the scheduler tick to verify a match.
 */
export function cronMatchesDate(expression: string, date: Date): boolean {
  const result = parseCronExpression(expression);
  if (!result.valid || !result.fields) return false;

  const { minutes, hours, daysOfMonth, months, daysOfWeek } = result.fields;

  const minute = date.getMinutes();
  const hour = date.getHours();
  const dayOfMonth = date.getDate();
  const month = date.getMonth() + 1; // JS months are 0-indexed
  const dayOfWeek = date.getDay(); // 0=Sun

  if (!minutes.includes(minute)) return false;
  if (!hours.includes(hour)) return false;
  if (!months.includes(month)) return false;

  // For day-of-month and day-of-week: if both are restricted (not wildcards),
  // then a match on EITHER is sufficient (standard cron behavior).
  const isDomWildcard = daysOfMonth.length === 31 && daysOfMonth[0] === 1;
  const isDowWildcard = daysOfWeek.length === 7 && daysOfWeek[0] === 0;

  if (!isDomWildcard && !isDowWildcard) {
    return daysOfMonth.includes(dayOfMonth) || daysOfWeek.includes(dayOfWeek);
  }
  if (!isDomWildcard) {
    return daysOfMonth.includes(dayOfMonth);
  }
  if (!isDowWildcard) {
    return daysOfWeek.includes(dayOfWeek);
  }

  return true;
}

// ── Next-run computation ───────────────────────────────────────────────────

const MS_PER_MINUTE = 60_000;
const MAX_ITERATIONS = 366 * 24 * 60; // safety: ~1 year of minutes

/**
 * Compute the next time a cron expression will fire after the given date.
 * Returns a Date, or null if the expression is invalid.
 *
 * Algorithm: start from (from + 1 minute, seconds zeroed), advance minute-by-minute
 * until a match is found. Uses field-level skip optimization to avoid iterating
 * through every minute.
 */
export function nextCronRun(expression: string, from = new Date()): Date | null {
  const result = parseCronExpression(expression);
  if (!result.valid || !result.fields) return null;

  const { minutes, hours, daysOfMonth, months, daysOfWeek } = result.fields;

  // Build sorted lookup sets for fast membership check
  const minuteSet = new Set(minutes);
  const hourSet = new Set(hours);
  const domSet = new Set(daysOfMonth);
  const monthSet = new Set(months);
  const dowSet = new Set(daysOfWeek);

  const isDomWildcard = daysOfMonth.length === 31 && daysOfMonth[0] === 1;
  const isDowWildcard = daysOfWeek.length === 7 && daysOfWeek[0] === 0;

  // Start from the next whole minute after `from`
  const candidate = new Date(from.getTime() + MS_PER_MINUTE);
  candidate.setSeconds(0, 0);

  for (let i = 0; i < MAX_ITERATIONS; i++) {
    const minute = candidate.getMinutes();
    const hour = candidate.getHours();
    const dom = candidate.getDate();
    const month = candidate.getMonth() + 1;
    const dow = candidate.getDay();

    // Quick month skip
    if (!monthSet.has(month)) {
      candidate.setMonth(candidate.getMonth() + 1, 1);
      candidate.setHours(0, 0, 0, 0);
      continue;
    }

    // Day match
    let dayMatch = false;
    if (isDomWildcard && isDowWildcard) {
      dayMatch = true;
    } else if (!isDomWildcard && !isDowWildcard) {
      dayMatch = domSet.has(dom) || dowSet.has(dow);
    } else if (!isDomWildcard) {
      dayMatch = domSet.has(dom);
    } else {
      dayMatch = dowSet.has(dow);
    }

    if (!dayMatch) {
      // Advance to next day
      candidate.setDate(candidate.getDate() + 1);
      candidate.setHours(0, 0, 0, 0);
      continue;
    }

    // Hour skip
    if (!hourSet.has(hour)) {
      const nextHour = hours.find((h) => h > hour);
      if (nextHour !== undefined) {
        candidate.setHours(nextHour, 0, 0, 0);
      } else {
        candidate.setDate(candidate.getDate() + 1);
        candidate.setHours(hours[0], 0, 0, 0);
      }
      continue;
    }

    // Minute skip
    if (!minuteSet.has(minute)) {
      const nextMinute = minutes.find((m) => m > minute);
      if (nextMinute !== undefined) {
        candidate.setMinutes(nextMinute, 0, 0);
      } else {
        // Advance to next hour
        const nextHour = hours.find((h) => h > hour);
        if (nextHour !== undefined) {
          candidate.setHours(nextHour, minutes[0], 0, 0);
        } else {
          candidate.setDate(candidate.getDate() + 1);
          candidate.setHours(hours[0], minutes[0], 0, 0);
        }
      }
      continue;
    }

    // All fields match
    return candidate;
  }

  return null;
}

// ── Human-readable label ───────────────────────────────────────────────────

const DOW_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function isFullRange(values: number[], min: number, max: number): boolean {
  if (values.length !== max - min + 1) return false;
  for (let i = min; i <= max; i++) {
    if (!values.includes(i)) return false;
  }
  return true;
}

/**
 * Produce a short human-readable description of a cron expression.
 * Examples:
 *   "0 9 * * *"       -> "Daily at 09:00"
 *   "0 9 * * 1-5"     -> "Weekdays at 09:00"
 *   "0 9 * * 1"       -> "Mondays at 09:00"
 *   "0 * * * *"       -> "Hourly at :00"
 *   "star/15 * * * *" -> "Every 15 min"   (star = *)
 *   "0 9 1 * *"       -> "1st of month at 09:00"
 */
export function cronLabel(expression: string): string {
  const result = parseCronExpression(expression);
  if (!result.valid || !result.fields) return `CRON ${expression}`;

  const { minutes, hours, daysOfMonth, months, daysOfWeek } = result.fields;
  const time = `${pad2(hours[0])}:${pad2(minutes[0])}`;

  const isAllMinutes = isFullRange(minutes, 0, 59);
  const isAllHours = isFullRange(hours, 0, 23);
  const isAllMonths = isFullRange(months, 1, 12);
  const isAllDom = isFullRange(daysOfMonth, 1, 31);
  const isAllDow = isFullRange(daysOfWeek, 0, 6);
  const isWeekdays =
    daysOfWeek.length === 5 && [1, 2, 3, 4, 5].every((d) => daysOfWeek.includes(d));

  const singleMinute = minutes.length === 1;
  const singleHour = hours.length === 1;

  // Specific day + time (e.g. "0 9 * * *")
  if (singleMinute && singleHour && isAllMonths && isAllDom && isAllDow) {
    return `Daily at ${time}`;
  }

  // Weekdays at time (e.g. "0 9 * * 1-5")
  if (singleMinute && singleHour && isAllMonths && isAllDom && isWeekdays) {
    return `Weekdays at ${time}`;
  }

  // Specific DOW at time (e.g. "0 9 * * 1")
  if (singleMinute && singleHour && isAllMonths && isAllDom && daysOfWeek.length === 1) {
    return `${DOW_NAMES[daysOfWeek[0]]}s at ${time}`;
  }

  // Every hour at :MM (e.g. "0 * * * *")
  if (singleMinute && isAllHours && isAllMonths && isAllDom && isAllDow) {
    return `Hourly at :${pad2(minutes[0])}`;
  }

  // Every N minutes (e.g. "*/15 * * * *")
  if (!isAllMinutes && isAllHours && isAllMonths && isAllDom && isAllDow) {
    if (minutes.length === 1) return `Hourly at :${pad2(minutes[0])}`;
    const step = minutes.length > 1 ? minutes[1] - minutes[0] : 60;
    return `Every ${step} min`;
  }

  // Specific hours list (e.g. "0 9,12,18 * * *")
  if (singleMinute && !isAllHours && isAllMonths && isAllDom && isAllDow) {
    if (hours.length === 1) return `Daily at ${time}`;
    return `At hours ${hours.map(pad2).join(',')} :${pad2(minutes[0])}`;
  }

  // 1st of month
  if (singleMinute && singleHour && isAllMonths && daysOfMonth.length === 1 && isAllDow) {
    return `${daysOfMonth[0]}${ordinalSuffix(daysOfMonth[0])} of month at ${time}`;
  }

  // Fallback
  return `CRON ${expression}`;
}

function ordinalSuffix(n: number): string {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return s[(v - 20) % 10] || s[v] || s[0];
}
