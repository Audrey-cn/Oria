import { mkdir, readFile, rename, writeFile } from 'fs/promises';
import { dirname } from 'path';
import {
  dayForAdviserDogfood,
  isAdviserDogfoodDayInsideWindow,
  normalizeAdviserDogfoodEvent,
  summarizeAdviserDogfood,
  type AdviserDogfoodEvent,
  type AdviserDogfoodEventInput,
  type AdviserDogfoodSummary,
} from './dogfood-metrics';

export interface AdviserDogfoodState {
  eligibleTurnsByDay: Record<string, number>;
  events: AdviserDogfoodEvent[];
}

const EMPTY_STATE: AdviserDogfoodState = { eligibleTurnsByDay: {}, events: [] };

const VALID_STATUSES = new Set(['completed', 'cancelled', 'timed-out', 'failed']);
const VALID_DURATION_BUCKETS = new Set(['under-30s', '30s-2m', 'over-2m', 'unknown']);
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function sanitizeCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function sanitizeState(value: unknown): AdviserDogfoodState {
  if (!value || typeof value !== 'object') return structuredClone(EMPTY_STATE);
  const record = value as Record<string, unknown>;
  const eligibleTurnsByDay: Record<string, number> = {};
  const rawEligible = record.eligibleTurnsByDay;
  if (rawEligible && typeof rawEligible === 'object' && !Array.isArray(rawEligible)) {
    for (const [day, count] of Object.entries(rawEligible)) {
      if (!DAY_PATTERN.test(day)) continue;
      const safeCount = sanitizeCount(count);
      if (safeCount > 0) eligibleTurnsByDay[day] = safeCount;
    }
  }

  const events = Array.isArray(record.events)
    ? record.events.flatMap((item) => {
        if (!item || typeof item !== 'object') return [];
        const event = item as Record<string, unknown>;
        if (
          typeof event.day !== 'string' ||
          !DAY_PATTERN.test(event.day) ||
          typeof event.status !== 'string' ||
          !VALID_STATUSES.has(event.status) ||
          typeof event.durationBucket !== 'string' ||
          !VALID_DURATION_BUCKETS.has(event.durationBucket) ||
          typeof event.finalAnswerReferencedReport !== 'boolean'
        ) {
          return [];
        }
        return [
          {
            day: event.day,
            status: event.status as AdviserDogfoodEvent['status'],
            durationBucket: event.durationBucket as AdviserDogfoodEvent['durationBucket'],
            finalAnswerReferencedReport: event.finalAnswerReferencedReport,
          },
        ];
      })
    : [];

  return { eligibleTurnsByDay, events };
}

function pruneState(state: AdviserDogfoodState, now: Date | string): AdviserDogfoodState {
  const eligibleTurnsByDay: Record<string, number> = {};
  for (const [day, count] of Object.entries(state.eligibleTurnsByDay)) {
    if (isAdviserDogfoodDayInsideWindow(day, now)) {
      eligibleTurnsByDay[day] = count;
    }
  }
  return {
    eligibleTurnsByDay,
    events: state.events.filter((event) => isAdviserDogfoodDayInsideWindow(event.day, now)),
  };
}

function eligibleTurnsInWindow(state: AdviserDogfoodState, now: Date | string): number {
  return Object.entries(state.eligibleTurnsByDay).reduce(
    (total, [day, count]) => (isAdviserDogfoodDayInsideWindow(day, now) ? total + count : total),
    0
  );
}

export class AdvisoryDogfoodStore {
  constructor(
    private readonly filePath: string,
    private readonly now: () => Date = () => new Date()
  ) {}

  async read(): Promise<AdviserDogfoodState> {
    try {
      return pruneState(
        sanitizeState(JSON.parse(await readFile(this.filePath, 'utf8'))),
        this.now()
      );
      // Corrupt local dogfood state resets to empty; metrics are best-effort.
    } catch {
      return structuredClone(EMPTY_STATE);
    }
  }

  async recordEligibleTurn(at: Date | string = this.now()): Promise<void> {
    const state = await this.read();
    const day = dayForAdviserDogfood(at);
    state.eligibleTurnsByDay[day] = (state.eligibleTurnsByDay[day] ?? 0) + 1;
    await this.write(state);
  }

  async recordInvocation(input: AdviserDogfoodEventInput): Promise<void> {
    const state = await this.read();
    state.events.push(normalizeAdviserDogfoodEvent(input));
    await this.write(state);
  }

  async recordAnswerImpact(now: Date | string = this.now()): Promise<boolean> {
    const state = await this.read();
    for (let index = state.events.length - 1; index >= 0; index -= 1) {
      const event = state.events[index];
      if (
        event.status === 'completed' &&
        !event.finalAnswerReferencedReport &&
        isAdviserDogfoodDayInsideWindow(event.day, now)
      ) {
        state.events[index] = { ...event, finalAnswerReferencedReport: true };
        await this.write(state);
        return true;
      }
    }
    return false;
  }

  async summarize(now: Date | string = this.now()): Promise<AdviserDogfoodSummary> {
    const state = await this.read();
    return summarizeAdviserDogfood(state.events, {
      eligibleTurns: eligibleTurnsInWindow(state, now),
      now,
    });
  }

  private async write(state: AdviserDogfoodState): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const safeState = pruneState(sanitizeState(state), this.now());
    const tempPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tempPath, `${JSON.stringify(safeState, null, 2)}\n`, 'utf8');
    await rename(tempPath, this.filePath);
  }
}
