import { describe, expect, it } from 'vitest';
import {
  doesFinalAnswerReferenceAdviserReport,
  normalizeAdviserDogfoodEvent,
  summarizeAdviserDogfood,
} from '../../electron/modules/agent-bridge/advisory/dogfood-metrics';

describe('advisory dogfood metrics', () => {
  it('normalizes only privacy-safe dogfood fields', () => {
    const event = normalizeAdviserDogfoodEvent({
      at: '2026-07-28T10:00:00.000Z',
      status: 'completed',
      durationMs: 42_000,
      finalAnswerReferencedReport: true,
      prompt: 'inspect private workspace',
      report: 'full adviser report',
      path: '/Users/example/private-project/src/main.ts',
      workspaceName: 'private-project',
    } as Parameters<typeof normalizeAdviserDogfoodEvent>[0] & Record<string, unknown>);

    expect(event).toEqual({
      day: '2026-07-28',
      status: 'completed',
      durationBucket: '30s-2m',
      finalAnswerReferencedReport: true,
    });
    expect(JSON.stringify(event)).not.toMatch(/private|workspace|report|path|prompt|Users/);
  });

  it('detects explicit final-answer references to an adviser report without storing content', () => {
    expect(
      doesFinalAnswerReferenceAdviserReport({
        answer: 'I used the Codex second opinion to confirm the race condition risk.',
        agentId: 'codex',
      })
    ).toBe(true);
    expect(
      doesFinalAnswerReferenceAdviserReport({
        answer: '最终回答采纳了外部顾问报告里关于并发写入的提醒。',
        agentId: 'claude-code',
      })
    ).toBe(true);
    expect(
      doesFinalAnswerReferenceAdviserReport({
        answer: 'The final fix addresses Shared update directly.',
        agentId: 'codex',
        findingTitles: ['Shared update'],
      })
    ).toBe(true);
    expect(
      doesFinalAnswerReferenceAdviserReport({
        answer: 'I inspected the race condition directly and found no blocker.',
        agentId: 'codex',
        findingTitles: ['Unrelated finding'],
      })
    ).toBe(false);
  });

  it('marks the manual action eligible only when dogfood clears reuse and answer-impact gates', () => {
    const events = [
      normalizeAdviserDogfoodEvent({
        at: '2026-07-28T10:00:00.000Z',
        status: 'completed',
        durationMs: 10_000,
        finalAnswerReferencedReport: true,
      }),
      normalizeAdviserDogfoodEvent({
        at: '2026-07-27T10:00:00.000Z',
        status: 'completed',
        durationMs: 64_000,
      }),
      normalizeAdviserDogfoodEvent({
        at: '2026-07-26T10:00:00.000Z',
        status: 'completed',
        durationMs: 121_000,
      }),
      normalizeAdviserDogfoodEvent({
        at: '2026-07-25T10:00:00.000Z',
        status: 'completed',
      }),
    ];

    expect(
      summarizeAdviserDogfood(events, {
        eligibleTurns: 20,
        now: '2026-07-28T12:00:00.000Z',
      })
    ).toMatchObject({
      invocations: 4,
      reuseRate: 0.2,
      answerImpactRate: 0.25,
      decision: 'continue-depromoted-mentions',
      durationBuckets: {
        'under-30s': 1,
        '30s-2m': 1,
        'over-2m': 1,
        unknown: 1,
      },
    });

    const eligible = summarizeAdviserDogfood(
      [
        ...events,
        normalizeAdviserDogfoodEvent({
          at: '2026-07-24T10:00:00.000Z',
          status: 'completed',
          durationMs: 12_000,
          finalAnswerReferencedReport: true,
        }),
      ],
      { eligibleTurns: 20, now: '2026-07-28T12:00:00.000Z' }
    );

    expect(eligible.answerImpactRate).toBe(0.4);
    expect(eligible.decision).toBe('eligible-for-provider-neutral-action');
  });

  it('keeps the action hidden when reuse is low or failure and timeout rate is high', () => {
    const lowReuse = summarizeAdviserDogfood(
      [
        normalizeAdviserDogfoodEvent({
          at: '2026-07-28T10:00:00.000Z',
          status: 'completed',
          finalAnswerReferencedReport: true,
        }),
      ],
      { eligibleTurns: 20, now: '2026-07-28T12:00:00.000Z' }
    );
    expect(lowReuse.reuseRate).toBe(0.05);
    expect(lowReuse.decision).toBe('remove-or-keep-hidden');

    const highFailure = summarizeAdviserDogfood(
      [
        normalizeAdviserDogfoodEvent({ at: '2026-07-28T10:00:00.000Z', status: 'completed' }),
        normalizeAdviserDogfoodEvent({ at: '2026-07-27T10:00:00.000Z', status: 'failed' }),
        normalizeAdviserDogfoodEvent({ at: '2026-07-26T10:00:00.000Z', status: 'timed-out' }),
      ],
      { eligibleTurns: 10, now: '2026-07-28T12:00:00.000Z' }
    );

    expect(highFailure.failureOrTimeoutRate).toBeCloseTo(2 / 3);
    expect(highFailure.decision).toBe('remove-or-keep-hidden');
  });

  it('ignores events outside the 30-day dogfood window', () => {
    const summary = summarizeAdviserDogfood(
      [
        normalizeAdviserDogfoodEvent({
          at: '2026-06-01T10:00:00.000Z',
          status: 'completed',
          finalAnswerReferencedReport: true,
        }),
      ],
      { eligibleTurns: 10, now: '2026-07-28T12:00:00.000Z' }
    );

    expect(summary.invocations).toBe(0);
    expect(summary.decision).toBe('insufficient-data');
  });
});
