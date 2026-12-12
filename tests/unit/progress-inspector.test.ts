import { describe, expect, it } from 'vitest';
import type { AgentRunEvent, RunState, RunStep } from '../../src/entities/run';
import {
  buildProgressItems,
  compactSummary,
  formatTime,
  getStepTime,
  resolveCurrentStep,
  statusDot,
  statusLabel,
  statusTone,
} from '../../src/widgets/progress-inspector/utils';

/* ------------------------------------------------------------------ */
/*  Helper factories                                                   */
/* ------------------------------------------------------------------ */

function makeStep(overrides: Partial<RunStep> = {}): RunStep {
  const now = new Date('2026-01-15T10:30:00Z');
  return {
    id: 'step-1',
    type: 'tool',
    status: 'complete',
    title: 'Read file',
    titleKey: 'tool.read.complete',
    summary: 'src/app.ts was read',
    summaryKey: undefined,
    detail: 'Read 120 lines',
    startedAt: now,
    updatedAt: new Date(now.getTime() + 1000),
    endedAt: new Date(now.getTime() + 2000),
    ...overrides,
  };
}

function makeEvent(overrides: Partial<AgentRunEvent> = {}): AgentRunEvent {
  return {
    id: 'evt-1',
    sessionId: 'sess-1',
    kind: 'tool_result',
    title: 'File search',
    summary: 'Found 3 matches',
    status: 'complete',
    timestamp: new Date('2026-01-15T10:31:00Z'),
    ...overrides,
  };
}

function makeState(overrides: Partial<RunState> = {}): RunState {
  return {
    id: 'run-1',
    status: 'running',
    steps: [],
    completedCount: 1,
    failedCount: 0,
    totalCount: 3,
    startedAt: new Date('2026-01-15T10:30:00Z'),
    ...overrides,
  };
}

/* ------------------------------------------------------------------ */
/*  statusTone                                                         */
/* ------------------------------------------------------------------ */

describe('statusTone', () => {
  it('returns warning classes for running status', () => {
    const result = statusTone('running');
    expect(result).toContain('warning');
    expect(result).not.toContain('danger');
    expect(result).not.toContain('success');
  });

  it('returns danger classes for error status', () => {
    const result = statusTone('error');
    expect(result).toContain('danger');
    expect(result).not.toContain('warning');
    expect(result).not.toContain('success');
  });

  it('returns success classes for complete status', () => {
    const result = statusTone('complete');
    expect(result).toContain('success');
    expect(result).not.toContain('warning');
    expect(result).not.toContain('danger');
  });

  it('returns neutral classes for idle / pending status', () => {
    const idle = statusTone('idle');
    expect(idle).toContain('border-border-subtle');
    expect(idle).toContain('bg-control');

    const pending = statusTone('pending');
    expect(pending).toContain('border-border-subtle');
  });
});

/* ------------------------------------------------------------------ */
/*  statusDot                                                          */
/* ------------------------------------------------------------------ */

describe('statusDot', () => {
  it('returns animated warning classes for running', () => {
    const result = statusDot('running');
    expect(result).toContain('warning');
    expect(result).toContain('animate-pulse');
  });

  it('returns danger ring for error', () => {
    const result = statusDot('error');
    expect(result).toContain('danger');
  });

  it('returns success ring for complete', () => {
    const result = statusDot('complete');
    expect(result).toContain('success');
  });

  it('returns neutral for idle', () => {
    expect(statusDot('idle')).toBe('bg-text-500');
    expect(statusDot('pending')).toBe('bg-text-500');
  });
});

/* ------------------------------------------------------------------ */
/*  statusLabel                                                        */
/* ------------------------------------------------------------------ */

describe('statusLabel', () => {
  const t = {
    running: 'Running',
    trouble: 'Trouble',
    complete: 'Complete',
    idle: 'Idle',
  };

  it('returns running label', () => {
    expect(statusLabel('running', t)).toBe('Running');
  });

  it('returns trouble label for error', () => {
    expect(statusLabel('error', t)).toBe('Trouble');
  });

  it('returns complete label', () => {
    expect(statusLabel('complete', t)).toBe('Complete');
  });

  it('returns idle label for idle status', () => {
    expect(statusLabel('idle', t)).toBe('Idle');
  });

  it('works with Chinese copy', () => {
    const zh = {
      running: '正在执行',
      trouble: '需要处理',
      complete: '已完成',
      idle: '暂无运行进度',
    };
    expect(statusLabel('running', zh)).toBe('正在执行');
    expect(statusLabel('error', zh)).toBe('需要处理');
  });
});

/* ------------------------------------------------------------------ */
/*  formatTime                                                         */
/* ------------------------------------------------------------------ */

describe('formatTime', () => {
  it('formats a date to HH:MM', () => {
    const d = new Date('2026-01-15T14:05:30Z');
    const result = formatTime(d);
    expect(result).toMatch(/^\d{2}:\d{2}$/);
  });

  it('returns empty string for undefined', () => {
    expect(formatTime(undefined)).toBe('');
  });

  it('returns empty string for null', () => {
    expect(formatTime(null as unknown as Date)).toBe('');
  });
});

/* ------------------------------------------------------------------ */
/*  compactSummary                                                     */
/* ------------------------------------------------------------------ */

describe('compactSummary', () => {
  it('collapses multiple spaces into one', () => {
    expect(compactSummary('hello   world')).toBe('hello world');
  });

  it('trims leading and trailing whitespace', () => {
    expect(compactSummary('  foo bar  ')).toBe('foo bar');
  });

  it('replaces newlines with spaces', () => {
    expect(compactSummary('line1\nline2\nline3')).toBe('line1 line2 line3');
  });

  it('returns empty string for undefined', () => {
    expect(compactSummary(undefined)).toBe('');
  });

  it('returns empty string for empty input', () => {
    expect(compactSummary('')).toBe('');
  });
});

/* ------------------------------------------------------------------ */
/*  getStepTime                                                        */
/* ------------------------------------------------------------------ */

describe('getStepTime', () => {
  it('prefers updatedAt over endedAt and startedAt', () => {
    const step = makeStep({
      startedAt: new Date('2026-01-15T10:00:00Z'),
      updatedAt: new Date('2026-01-15T10:01:00Z'),
      endedAt: new Date('2026-01-15T10:02:00Z'),
    });
    expect(getStepTime(step)?.toISOString()).toContain('10:01:00');
  });

  it('falls back to endedAt when updatedAt is missing', () => {
    const step = makeStep({
      updatedAt: undefined,
      endedAt: new Date('2026-01-15T10:02:00Z'),
      startedAt: new Date('2026-01-15T10:00:00Z'),
    });
    expect(getStepTime(step)?.toISOString()).toContain('10:02:00');
  });

  it('falls back to startedAt when both updatedAt and endedAt are missing', () => {
    const step = makeStep({
      updatedAt: undefined,
      endedAt: undefined,
      startedAt: new Date('2026-01-15T10:00:00Z'),
    });
    expect(getStepTime(step)?.toISOString()).toContain('10:00:00');
  });

  it('returns undefined when no time fields are set', () => {
    const step = makeStep({
      startedAt: undefined,
      updatedAt: undefined,
      endedAt: undefined,
    });
    expect(getStepTime(step)).toBeUndefined();
  });
});

/* ------------------------------------------------------------------ */
/*  resolveCurrentStep                                                 */
/* ------------------------------------------------------------------ */

describe('resolveCurrentStep', () => {
  it('returns currentStep when set', () => {
    const step = makeStep({ id: 'cs', status: 'running' });
    const state = makeState({ currentStep: step, steps: [step] });
    expect(resolveCurrentStep(state)?.id).toBe('cs');
  });

  it('finds the first running step when currentStep is missing', () => {
    const running = makeStep({ id: 'running-step', status: 'running' });
    const complete = makeStep({ id: 'done', status: 'complete' });
    const state = makeState({ currentStep: undefined, steps: [complete, running] });
    expect(resolveCurrentStep(state)?.id).toBe('running-step');
  });

  it('falls back to the last step when nothing is running', () => {
    const s1 = makeStep({ id: 's1', status: 'complete' });
    const s2 = makeStep({ id: 's2', status: 'complete' });
    const state = makeState({ currentStep: undefined, steps: [s1, s2] });
    expect(resolveCurrentStep(state)?.id).toBe('s2');
  });

  it('returns undefined when there are no steps', () => {
    const state = makeState({ currentStep: undefined, steps: [] });
    expect(resolveCurrentStep(state)).toBeUndefined();
  });
});

/* ------------------------------------------------------------------ */
/*  buildProgressItems                                                 */
/* ------------------------------------------------------------------ */

describe('buildProgressItems', () => {
  it('returns an empty array when nothing is provided', () => {
    const state = makeState({ steps: [] });
    expect(buildProgressItems(state, [], 'en')).toEqual([]);
  });

  it('includes steps and events, sorted newest-first, capped at 5', () => {
    const t1 = new Date('2026-01-15T10:00:00Z');
    const t2 = new Date('2026-01-15T10:01:00Z');
    const t3 = new Date('2026-01-15T10:02:00Z');

    const state = makeState({
      steps: [
        makeStep({ id: 's1', startedAt: t1, updatedAt: t1, endedAt: undefined }),
        makeStep({ id: 's2', startedAt: t2, updatedAt: t2, endedAt: undefined }),
      ],
    });
    const events = [makeEvent({ id: 'e1', timestamp: t3 }), makeEvent({ id: 'e2', timestamp: t1 })];

    const items = buildProgressItems(state, events, 'en');
    expect(items).toHaveLength(4);
    expect(items[0].id).toBe('event:e1');
    expect(items[1].id).toBe('step:s2');
    expect(items[2].id).toBe('step:s1');
    expect(items[3].id).toBe('event:e2');
  });

  it('caps at 5 items when there are more', () => {
    const state = makeState({
      steps: Array.from({ length: 6 }, (_, i) =>
        makeStep({
          id: `s${i}`,
          startedAt: new Date(2026, 0, 15, 10, 0, i),
          updatedAt: new Date(2026, 0, 15, 10, 0, i),
        })
      ),
    });

    const items = buildProgressItems(state, [], 'en');
    expect(items).toHaveLength(5);
  });

  it('uses translated title / summary for steps', () => {
    const step = makeStep({
      titleKey: 'tool.read.complete',
      summary: undefined,
      summaryKey: undefined,
      detail: 'Read 120 lines',
    });
    const state = makeState({ steps: [step] });
    const items = buildProgressItems(state, [], 'en');
    expect(items[0].title).toBe('File read complete');
    expect(items[0].summary).toBe('Read 120 lines');
  });

  it('uses Chinese translations when language is zh', () => {
    const step = makeStep({
      titleKey: 'tool.read.complete',
      summary: undefined,
      summaryKey: undefined,
      detail: '读取了 120 行',
    });
    const state = makeState({ steps: [step] });
    const items = buildProgressItems(state, [], 'zh');
    expect(items[0].title).toBe('文件读取完成');
    expect(items[0].summary).toBe('读取了 120 行');
  });

  it('falls back to error text for event summary when summary is missing', () => {
    const event = makeEvent({
      summary: undefined,
      error: 'Connection refused',
      detail: undefined,
    });
    const state = makeState({ steps: [] });
    const items = buildProgressItems(state, [event], 'en');
    expect(items[0].summary).toBe('Connection refused');
  });

  it('falls back to detail for event summary when both summary and error are missing', () => {
    const event = makeEvent({
      summary: undefined,
      error: undefined,
      detail: 'No results found',
    });
    const state = makeState({ steps: [] });
    const items = buildProgressItems(state, [event], 'en');
    expect(items[0].summary).toBe('No results found');
  });
});

/* ------------------------------------------------------------------ */
/*  Integration: status helpers with real-world data                   */
/* ------------------------------------------------------------------ */

describe('integration – status helpers with state data', () => {
  it('statusDot and statusTone are consistent for all statuses', () => {
    const statuses: Array<RunStep['status']> = ['pending', 'running', 'complete', 'error'];
    for (const s of statuses) {
      expect(() => statusTone(s)).not.toThrow();
      expect(() => statusDot(s)).not.toThrow();
    }
  });

  it('run event statuses are handled consistently', () => {
    const st: Array<AgentRunEvent['status']> = ['running', 'complete', 'error'];
    for (const s of st) {
      expect(() => statusTone(s)).not.toThrow();
      expect(() => statusDot(s)).not.toThrow();
    }
  });

  it('resolveCurrentStep + buildProgressItems compose correctly', () => {
    const step = makeStep({ id: 'active', status: 'running' });
    const state = makeState({ currentStep: step, steps: [step] });

    const current = resolveCurrentStep(state);
    expect(current?.id).toBe('active');

    const items = buildProgressItems(state, [], 'en');
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe('step:active');
  });
});
