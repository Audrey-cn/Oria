import { randomUUID } from 'crypto';
import { nextCronRun } from './cron-trigger';
import { nowIso } from './registry';
import type { AutomationItem, AutomationRecoveryPolicy } from './types';

export function defaultAutomationItem(overrides: {
  id?: string;
  name: string;
  description?: string;
  command: string;
  agentPrompt?: string;
  modelProvider?: string;
  modelName?: string;
  modelIntelligence?: 'standard' | 'high';
  modelSpeed?: 'standard' | 'fast';
  modelThinkingMode?: 'auto' | 'on';
  enabled?: boolean;
  schedule?: AutomationItem['schedule'];
  intervalMinutes?: number;
  cronExpression?: string;
  rrule?: string;
  heartbeat?: number;
  triggers?: AutomationItem['triggers'];
  recoveryPolicy?: AutomationRecoveryPolicy;
}): AutomationItem {
  const createdAt = nowIso();
  const schedule = overrides.schedule ?? 'manual';
  const interval =
    schedule === 'interval' ? normalizeIntervalMinutes(overrides.intervalMinutes) : undefined;
  const cronExpr = schedule === 'cron' ? overrides.cronExpression?.trim() || undefined : undefined;
  const rruleStr = schedule === 'rrule' ? overrides.rrule?.trim() || undefined : undefined;
  const heartbeatVal =
    overrides.heartbeat && overrides.heartbeat > 0 ? overrides.heartbeat : undefined;
  let nextRun: string | undefined;
  if (interval) {
    nextRun = nextRunAt(interval).toISOString();
  } else if (cronExpr) {
    nextRun = nextCronRunAt(cronExpr).toISOString();
  } else if (rruleStr) {
    const computed = computeNextRun(rruleStr, new Date());
    nextRun = computed ? computed.toISOString() : undefined;
  }
  return {
    id: overrides.id || randomUUID(),
    name: overrides.name.trim(),
    description: overrides.description?.trim() || '',
    command: overrides.command.trim(),
    agentPrompt: overrides.agentPrompt?.trim() || undefined,
    modelProvider: overrides.modelProvider?.trim() || undefined,
    modelName: overrides.modelName?.trim() || undefined,
    modelIntelligence: overrides.modelIntelligence,
    modelSpeed: overrides.modelSpeed,
    modelThinkingMode: overrides.modelThinkingMode,
    enabled: overrides.enabled ?? true,
    schedule,
    intervalMinutes: interval,
    cronExpression: cronExpr,
    rrule: rruleStr,
    heartbeat: heartbeatVal,
    lastHeartbeatAt: undefined,
    createdAt,
    updatedAt: createdAt,
    nextRunAt: nextRun,
    status: 'pending',
    recoveryPolicy: overrides.recoveryPolicy ?? 'needs-review',
    triggers: overrides.triggers && overrides.triggers.length > 0 ? overrides.triggers : undefined,
  };
}

export function normalizeIntervalMinutes(value?: number): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined;
  return Math.min(Math.max(Math.floor(value), 1), 60 * 24 * 30);
}

export function nextRunAt(intervalMinutes: number, from = new Date()): Date {
  const clone = new Date(from.getTime());
  clone.setMinutes(clone.getMinutes() + intervalMinutes);
  return clone;
}

export function nextCronRunAt(expression: string, from = new Date()): Date {
  const computed = nextCronRun(expression, from);
  if (computed) return computed;
  // Fallback: 1 minute from now (keeps legacy behaviour for unparseable expressions)
  return new Date(from.getTime() + 60_000);
}

const DAY_MAP: Record<string, number> = {
  SU: 0,
  MO: 1,
  TU: 2,
  WE: 3,
  TH: 4,
  FR: 5,
  SA: 6,
};

export function computeNextRun(rrule: string, after: Date): Date | null {
  const parts = rrule.split(';').reduce<Record<string, string>>((acc, part) => {
    const [key, val] = part.split('=');
    if (key && val) acc[key] = val;
    return acc;
  }, {});

  const freq = parts['FREQ'];
  if (!freq) return null;

  const interval = parseInt(parts['INTERVAL'] ?? '1', 10) || 1;
  const byHour = parts['BYHOUR']
    ? parts['BYHOUR']
        .split(',')
        .map((h) => parseInt(h, 10))
        .filter((h) => !isNaN(h) && h >= 0 && h <= 23)
    : [];
  const byDay = parts['BYDAY']
    ? parts['BYDAY']
        .split(',')
        .map((d) => DAY_MAP[d.trim().toUpperCase()])
        .filter((d) => d !== undefined)
    : [];

  const candidate = new Date(after.getTime());
  candidate.setSeconds(0, 0);

  switch (freq) {
    case 'HOURLY': {
      candidate.setMinutes(0);
      candidate.setHours(candidate.getHours() + interval);
      if (byHour.length > 0) {
        const nextHour = byHour.find((h) => h > after.getHours());
        if (nextHour !== undefined) {
          candidate.setHours(nextHour);
        } else {
          candidate.setDate(candidate.getDate() + 1);
          candidate.setHours(byHour[0]);
        }
      }
      break;
    }
    case 'DAILY': {
      candidate.setHours(byHour.length > 0 ? byHour[0] : 0, 0, 0, 0);
      if (candidate.getTime() <= after.getTime()) {
        candidate.setDate(candidate.getDate() + interval);
      }
      break;
    }
    case 'WEEKLY': {
      candidate.setHours(byHour.length > 0 ? byHour[0] : 0, 0, 0, 0);
      if (byDay.length > 0) {
        const currentDay = after.getDay();
        const sortedDays = [...byDay].sort((a, b) => a - b);
        const nextDay = sortedDays.find((d) => d > currentDay);
        if (nextDay !== undefined && candidate.getTime() > after.getTime()) {
          candidate.setDate(candidate.getDate() + (nextDay - currentDay));
        } else {
          const firstDay = sortedDays[0];
          const daysUntil = (7 - currentDay + firstDay) % 7 || 7;
          candidate.setDate(candidate.getDate() + daysUntil * interval);
        }
      } else {
        if (candidate.getTime() <= after.getTime()) {
          candidate.setDate(candidate.getDate() + 7 * interval);
        }
      }
      break;
    }
    case 'MONTHLY': {
      candidate.setHours(byHour.length > 0 ? byHour[0] : 0, 0, 0, 0);
      if (candidate.getTime() <= after.getTime()) {
        candidate.setMonth(candidate.getMonth() + interval);
      }
      break;
    }
    case 'YEARLY': {
      candidate.setHours(byHour.length > 0 ? byHour[0] : 0, 0, 0, 0);
      if (candidate.getTime() <= after.getTime()) {
        candidate.setFullYear(candidate.getFullYear() + interval);
      }
      break;
    }
    default:
      return null;
  }

  return candidate.getTime() > after.getTime() ? candidate : null;
}
