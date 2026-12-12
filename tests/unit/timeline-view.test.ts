import { describe, expect, it } from 'vitest';
import type { AgentRunEvent } from '../../src/entities/run';
import {
  buildTimelineView,
  resolveTimelineSelection,
  timelineEventKey,
} from '../../src/features/run-activity/model/timeline-view';

function event(id: string, order: number, overrides: Partial<AgentRunEvent> = {}): AgentRunEvent {
  return {
    id,
    sessionId: 'session-1',
    runId: 'run-1',
    kind: 'tool',
    title: `Event ${id}`,
    detail: `detail ${id}`,
    status: 'running',
    timestamp: new Date(1_722_333_600_000 + order * 1_000),
    order,
    ...overrides,
  };
}

describe('timeline explorer model', () => {
  it('keeps every retained logical event and folds start/update/complete by stable key', () => {
    const events = Array.from({ length: 18 }, (_, index) =>
      event(`event-${index}`, index + 1, { stepId: `step-${index}` })
    );
    events.splice(
      2,
      0,
      event('step-1-complete', 2, {
        stepId: 'step-1',
        eventType: 'run:step:complete',
        status: 'complete',
        title: 'Step 1 complete',
      })
    );

    const view = buildTimelineView(events);

    expect(view.events).toHaveLength(18);
    expect(view.events.map((item) => item.key)).toContain('step:step-17');
    expect(view.events.find((item) => item.key === 'step:step-1')).toMatchObject({
      eventId: 'step-1-complete',
      title: 'Step 1 complete',
      status: 'complete',
    });
  });

  it('keeps the first event order anchor when a later phase updates its display payload', () => {
    const view = buildTimelineView([
      event('a-start', 1, {
        stepId: 'step-a',
        eventType: 'run:step:start',
        title: 'A started',
      }),
      event('b-start', 2, {
        stepId: 'step-b',
        eventType: 'run:step:start',
        title: 'B started',
      }),
      event('a-complete', 3, {
        stepId: 'step-a',
        eventType: 'run:step:complete',
        status: 'complete',
        title: 'A complete',
      }),
    ]);

    expect(view.events.map((item) => item.key)).toEqual(['step:step-a', 'step:step-b']);
    expect(view.events[0]).toMatchObject({
      eventId: 'a-complete',
      order: 3,
      title: 'A complete',
    });
  });

  it('uses turn item, step, tool, then event identity in that order', () => {
    expect(
      timelineEventKey(
        event('event', 1, {
          stepId: 'step',
          toolUseId: 'tool',
          turnItem: { itemId: 'item', type: 'tool' },
        })
      )
    ).toBe('item:item');
    expect(timelineEventKey(event('event', 1, { stepId: 'step', toolUseId: 'tool' }))).toBe(
      'step:step'
    );
    expect(timelineEventKey(event('event', 1, { toolUseId: 'tool' }))).toBe('tool:tool');
    expect(timelineEventKey(event('event', 1))).toBe('event:event');
  });

  it('resolves deep links to the stable logical event key', () => {
    const events = [
      event('event-a', 1, { stepId: 'step-a' }),
      event('event-b', 2, { turnItem: { itemId: 'item-b', type: 'artifact' } }),
    ];

    expect(resolveTimelineSelection(events, { eventId: 'event-b' })).toBe('item:item-b');
    expect(resolveTimelineSelection(events, { stepIds: ['step-a'] })).toBe('step:step-a');
    expect(resolveTimelineSelection(events, { eventId: 'missing' })).toBeUndefined();
  });

  it('creates navigation only from structured artifacts and redacts event details', () => {
    const view = buildTimelineView([
      event('artifact', 1, {
        title: 'Authorization: Bearer top-secret-token',
        detail: 'token=sk-test-123456789',
        turnItem: {
          itemId: 'artifact-item',
          type: 'artifact',
          target: { type: 'file', value: 'src/app.ts', title: 'App source' },
          artifacts: [
            {
              id: 'preview',
              type: 'preview',
              title: 'Preview',
              target: { type: 'preview', value: 'http://127.0.0.1:4188' },
            },
          ],
        },
        diffSummary: {
          fileCount: 1,
          additions: 2,
          deletions: 1,
          hasChanges: true,
          files: [{ path: 'src/app.ts', kind: 'modified' }],
        },
      }),
    ]);

    expect(view.events[0]).toMatchObject({
      title: 'Authorization: Bearer [REDACTED]',
      detail: 'token=[REDACTED]',
    });
    expect(view.events[0].artifacts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'target:file:src/app.ts', kind: 'file' }),
        expect.objectContaining({ id: 'preview', kind: 'preview' }),
        expect.objectContaining({ id: 'diff:src/app.ts', kind: 'review' }),
      ])
    );
  });
});
