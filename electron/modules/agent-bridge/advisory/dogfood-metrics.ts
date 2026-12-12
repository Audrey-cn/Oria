export const ADVISER_DOGFOOD_WINDOW_DAYS = 30;

export type AdviserDogfoodStatus = 'completed' | 'cancelled' | 'timed-out' | 'failed';

export type AdviserDogfoodDurationBucket = 'under-30s' | '30s-2m' | 'over-2m' | 'unknown';

export type AdviserDogfoodDecision =
  | 'eligible-for-provider-neutral-action'
  | 'continue-depromoted-mentions'
  | 'remove-or-keep-hidden'
  | 'insufficient-data';

export type AdviserDogfoodAgentId = 'codex' | 'claude-code';

export interface AdviserDogfoodEventInput {
  at: Date | string;
  status: AdviserDogfoodStatus;
  durationMs?: number;
  finalAnswerReferencedReport?: boolean;
}

export interface AdviserDogfoodEvent {
  day: string;
  status: AdviserDogfoodStatus;
  durationBucket: AdviserDogfoodDurationBucket;
  finalAnswerReferencedReport: boolean;
}

export interface AdviserDogfoodSummary {
  windowDays: number;
  eligibleTurns: number;
  invocations: number;
  completed: number;
  cancelled: number;
  failedOrTimedOut: number;
  reuseRate: number;
  completionRate: number;
  failureOrTimeoutRate: number;
  answerImpactRate: number;
  durationBuckets: Record<AdviserDogfoodDurationBucket, number>;
  decision: AdviserDogfoodDecision;
}

export interface AdviserDogfoodAnswerReferenceInput {
  answer: string;
  agentId: AdviserDogfoodAgentId;
  summary?: string;
  findingTitles?: readonly string[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function parseAdviserDogfoodDate(value: Date | string): Date {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new Error('Invalid adviser dogfood timestamp.');
  }
  return date;
}

export function dayForAdviserDogfood(value: Date | string): string {
  return parseAdviserDogfoodDate(value).toISOString().slice(0, 10);
}

export function bucketAdviserDogfoodDuration(
  durationMs: number | undefined
): AdviserDogfoodDurationBucket {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) {
    return 'unknown';
  }
  if (durationMs < 30_000) return 'under-30s';
  if (durationMs <= 120_000) return '30s-2m';
  return 'over-2m';
}

export function normalizeAdviserDogfoodEvent(input: AdviserDogfoodEventInput): AdviserDogfoodEvent {
  return {
    day: dayForAdviserDogfood(input.at),
    status: input.status,
    durationBucket: bucketAdviserDogfoodDuration(input.durationMs),
    finalAnswerReferencedReport:
      input.status === 'completed' && input.finalAnswerReferencedReport === true,
  };
}

function normalizeReferenceText(value: string): string {
  return value.toLowerCase().replace(/\s+/g, ' ').trim();
}

function includesReference(answer: string, candidate: string, minLength = 8): boolean {
  const normalized = normalizeReferenceText(candidate);
  return normalized.length >= minLength && answer.includes(normalized);
}

export function doesFinalAnswerReferenceAdviserReport(
  input: AdviserDogfoodAnswerReferenceInput
): boolean {
  const answer = normalizeReferenceText(input.answer);
  if (!answer) return false;

  const explicitMarkers = [
    'adviser',
    'advisor',
    'advisory report',
    'read-only investigation',
    'second opinion',
    'external reviewer',
    '外部顾问',
    '顾问报告',
    '第二意见',
    '只读调查',
  ];
  if (explicitMarkers.some((marker) => answer.includes(marker))) return true;
  if (input.agentId === 'codex' && /\bcodex\b/.test(answer)) return true;
  if (input.agentId === 'claude-code' && /\bclaude\b/.test(answer)) return true;

  for (const title of input.findingTitles ?? []) {
    if (includesReference(answer, title)) return true;
  }
  return includesReference(answer, input.summary ?? '', 24);
}

function emptyDurationBuckets(): Record<AdviserDogfoodDurationBucket, number> {
  return {
    'under-30s': 0,
    '30s-2m': 0,
    'over-2m': 0,
    unknown: 0,
  };
}

function ratio(numerator: number, denominator: number): number {
  return denominator > 0 ? numerator / denominator : 0;
}

function isInsideWindow(event: AdviserDogfoodEvent, now: Date): boolean {
  const day = parseAdviserDogfoodDate(`${event.day}T00:00:00.000Z`);
  const windowStart = new Date(now.getTime() - ADVISER_DOGFOOD_WINDOW_DAYS * DAY_MS);
  return day.getTime() >= windowStart.getTime() && day.getTime() <= now.getTime();
}

export function isAdviserDogfoodDayInsideWindow(day: string, now: Date | string): boolean {
  return isInsideWindow(
    {
      day,
      status: 'completed',
      durationBucket: 'unknown',
      finalAnswerReferencedReport: false,
    },
    parseAdviserDogfoodDate(now)
  );
}

function chooseDecision(summary: Omit<AdviserDogfoodSummary, 'decision'>): AdviserDogfoodDecision {
  if (summary.eligibleTurns < 1 || summary.invocations < 1) return 'insufficient-data';
  if (summary.reuseRate < 0.1 || summary.failureOrTimeoutRate > 0.2) {
    return 'remove-or-keep-hidden';
  }
  if (
    summary.reuseRate >= 0.2 &&
    summary.answerImpactRate >= 0.3 &&
    summary.failureOrTimeoutRate <= 0.2
  ) {
    return 'eligible-for-provider-neutral-action';
  }
  return 'continue-depromoted-mentions';
}

export function summarizeAdviserDogfood(
  events: readonly AdviserDogfoodEvent[],
  options: { eligibleTurns: number; now?: Date | string }
): AdviserDogfoodSummary {
  const now = parseAdviserDogfoodDate(options.now ?? new Date());
  const recent = events.filter((event) => isInsideWindow(event, now));
  const durationBuckets = emptyDurationBuckets();
  for (const event of recent) {
    durationBuckets[event.durationBucket] += 1;
  }

  const completed = recent.filter((event) => event.status === 'completed').length;
  const cancelled = recent.filter((event) => event.status === 'cancelled').length;
  const failedOrTimedOut = recent.filter(
    (event) => event.status === 'failed' || event.status === 'timed-out'
  ).length;
  const referenced = recent.filter((event) => event.finalAnswerReferencedReport).length;

  const base = {
    windowDays: ADVISER_DOGFOOD_WINDOW_DAYS,
    eligibleTurns: Math.max(0, Math.floor(options.eligibleTurns)),
    invocations: recent.length,
    completed,
    cancelled,
    failedOrTimedOut,
    reuseRate: ratio(recent.length, Math.max(0, Math.floor(options.eligibleTurns))),
    completionRate: ratio(completed, recent.length),
    failureOrTimeoutRate: ratio(failedOrTimedOut, recent.length),
    answerImpactRate: ratio(referenced, completed),
    durationBuckets,
  };

  return {
    ...base,
    decision: chooseDecision(base),
  };
}
