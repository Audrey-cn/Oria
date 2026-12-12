import { describe, expect, it } from 'vitest';
import type { RunBlock } from '../../src/entities/run';
import type { AgentRunEvent } from '../../src/entities/run';
import { buildRunActivity, normalizeRawRunEvent } from '../../src/features/run-activity';
import {
  collapseCompletedRunBlocks,
  shouldShowRunBlockInMainOutput,
} from '../../src/modules/chat-shell/components/runActivityPresentation';

function block(overrides: Partial<RunBlock>): RunBlock {
  return {
    id: overrides.id ?? 'block',
    kind: overrides.kind ?? 'tool',
    status: overrides.status ?? 'complete',
    title: overrides.title ?? 'Block',
    ...overrides,
  };
}

describe('shouldShowRunBlockInMainOutput', () => {
  it('preserves structured artifact events as artifact run blocks', () => {
    const event: AgentRunEvent = {
      id: 'artifact-final',
      sessionId: 'session-1',
      runId: 'run-1',
      stepId: 'artifact-final',
      eventType: 'run:tool-result',
      order: 1,
      kind: 'artifact',
      title: 'final.txt',
      result: '/tmp/final.txt',
      status: 'complete',
      timestamp: new Date('2026-07-23T00:00:00.000Z'),
    };

    expect(buildRunActivity('session-1', [event]).runBlocks).toEqual([
      expect.objectContaining({ kind: 'artifact', title: 'final.txt', result: '/tmp/final.txt' }),
    ]);
  });

  it('keeps durable artifact blocks outside the recent activity window', () => {
    const events: AgentRunEvent[] = Array.from({ length: 25 }, (_, index) => ({
      id: `step-${index}`,
      sessionId: 'session-1',
      runId: 'run-1',
      stepId: `step-${index}`,
      eventType: 'run:step:complete',
      order: index,
      kind: index === 0 ? 'artifact' : 'tool',
      title: index === 0 ? 'report.txt' : `Tool ${index}`,
      result: index === 0 ? '/tmp/report.txt' : undefined,
      status: 'complete',
      timestamp: new Date(Date.UTC(2026, 6, 23, 0, 0, index)),
    }));

    const blocks = buildRunActivity('session-1', events).runBlocks;
    expect(
      blocks.some((block) => block.kind === 'artifact' && block.result === '/tmp/report.txt')
    ).toBe(true);
  });

  it('uses reasoning turn-item content when the event has no top-level detail', () => {
    const event = normalizeRawRunEvent({
      id: 'reasoning-complete',
      sessionId: 'session-1',
      runId: 'run-1',
      stepId: 'reasoning-1',
      eventType: 'run:step:complete',
      kind: 'thinking',
      title: 'Reasoning',
      status: 'complete',
      timestamp: '2026-07-23T00:00:00.000Z',
      turnItem: {
        itemId: 'reasoning-1',
        type: 'reasoning',
        phase: 'complete',
        content: 'I inspected the document and identified the requested section.',
        status: 'complete',
      },
    });

    expect(buildRunActivity('session-1', [event]).runBlocks).toEqual([
      expect.objectContaining({
        kind: 'thinking',
        detail: 'I inspected the document and identified the requested section.',
      }),
    ]);
  });

  it('uses a reasoning summary as expanded content when no detail is available', () => {
    const event = normalizeRawRunEvent({
      id: 'reasoning-summary',
      sessionId: 'session-1',
      runId: 'run-1',
      stepId: 'reasoning-2',
      eventType: 'run:step:complete',
      kind: 'thinking',
      title: 'Reasoning',
      summary: 'I compared the existing sections before editing.',
      status: 'complete',
      timestamp: '2026-07-23T00:00:01.000Z',
    });

    expect(buildRunActivity('session-1', [event]).runBlocks[0]).toEqual(
      expect.objectContaining({ detail: 'I compared the existing sections before editing.' })
    );
  });

  it('keeps reasoning delta content when the completion event has no body', () => {
    const events = [
      normalizeRawRunEvent({
        id: 'reasoning-start',
        sessionId: 'session-1',
        runId: 'run-1',
        stepId: 'reasoning-3',
        eventType: 'run:step:start',
        kind: 'thinking',
        title: 'Reasoning',
        status: 'running',
        timestamp: '2026-07-23T00:00:02.000Z',
        turnItem: { itemId: 'reasoning-3', type: 'reasoning', phase: 'start' },
      }),
      normalizeRawRunEvent({
        id: 'reasoning-delta',
        sessionId: 'session-1',
        runId: 'run-1',
        stepId: 'reasoning-3',
        eventType: 'run:step:update',
        kind: 'thinking',
        title: 'Reasoning',
        status: 'running',
        timestamp: '2026-07-23T00:00:03.000Z',
        turnItem: {
          itemId: 'reasoning-3',
          type: 'reasoning',
          phase: 'delta',
          contentDelta: 'The document needs a targeted update.',
        },
      }),
      normalizeRawRunEvent({
        id: 'reasoning-complete-no-body',
        sessionId: 'session-1',
        runId: 'run-1',
        stepId: 'reasoning-3',
        eventType: 'run:step:complete',
        kind: 'thinking',
        title: 'Reasoning',
        status: 'complete',
        timestamp: '2026-07-23T00:00:04.000Z',
        turnItem: { itemId: 'reasoning-3', type: 'reasoning', phase: 'complete' },
      }),
    ];

    expect(buildRunActivity('session-1', events).runBlocks[0]).toEqual(
      expect.objectContaining({ detail: 'The document needs a targeted update.' })
    );
  });

  it('keeps one tool block terminal when a late running update arrives', () => {
    const timestamp = new Date('2026-07-22T12:00:00.000Z');
    const events: AgentRunEvent[] = [
      {
        id: 'start',
        sessionId: 'session-1',
        runId: 'run-1',
        stepId: 'tool-1',
        eventType: 'run:step:start',
        order: 1,
        kind: 'tool',
        title: 'Read file',
        status: 'running',
        timestamp,
      },
      {
        id: 'complete',
        sessionId: 'session-1',
        runId: 'run-1',
        stepId: 'tool-1',
        eventType: 'run:step:complete',
        order: 2,
        kind: 'tool',
        title: 'Read file',
        status: 'complete',
        timestamp: new Date(timestamp.getTime() + 10),
      },
      {
        id: 'late-running',
        sessionId: 'session-1',
        runId: 'run-1',
        stepId: 'tool-1',
        eventType: 'run:step:update',
        order: 3,
        kind: 'tool',
        title: 'Read file',
        status: 'running',
        timestamp: new Date(timestamp.getTime() + 20),
      },
    ];

    expect(buildRunActivity('session-1', events).runBlocks).toEqual([
      expect.objectContaining({ id: 'tool-1', status: 'complete' }),
    ]);
  });

  it.each([
    ['complete', 'error'],
    ['error', 'complete'],
  ] as const)('keeps the first terminal status when %s is followed by %s', (first, late) => {
    const timestamp = new Date('2026-07-22T12:00:00.000Z');
    const events: AgentRunEvent[] = [
      {
        id: 'first-terminal',
        sessionId: 'session-1',
        runId: 'run-1',
        stepId: 'tool-1',
        eventType: first === 'error' ? 'run:step:error' : 'run:step:complete',
        order: 1,
        kind: 'tool',
        title: 'Read file',
        status: first,
        timestamp,
      },
      {
        id: 'late-terminal',
        sessionId: 'session-1',
        runId: 'run-1',
        stepId: 'tool-1',
        eventType: late === 'error' ? 'run:step:error' : 'run:step:complete',
        order: 2,
        kind: 'tool',
        title: 'Read file',
        status: late,
        timestamp: new Date(timestamp.getTime() + 10),
      },
    ];

    expect(buildRunActivity('session-1', events).runBlocks[0]?.status).toBe(first);
  });

  it('keeps request preparation statuses out of the durable output stream', () => {
    expect(
      shouldShowRunBlockInMainOutput(
        block({
          kind: 'thinking',
          title: 'Request prepared',
          titleKey: 'thinking.complete',
          summary: 'Context is ready for the model.',
          summaryKey: 'thinking.completeSummary',
        })
      )
    ).toBe(false);
  });

  it('keeps model and successful done narration out of the durable output stream', () => {
    expect(
      shouldShowRunBlockInMainOutput(
        block({ kind: 'model', title: 'Response generated', titleKey: 'model.complete' })
      )
    ).toBe(false);
    expect(
      shouldShowRunBlockInMainOutput(
        block({ kind: 'summary', title: 'Final response ready', titleKey: 'done.complete' })
      )
    ).toBe(false);
  });

  it('shows reasoning blocks only when they carry readable content', () => {
    expect(
      shouldShowRunBlockInMainOutput(
        block({
          kind: 'thinking',
          title: 'Thinking',
          titleKey: 'thinking.reasoning.complete',
          detail: 'I inspected the workspace and found the UI rendering issue.',
        })
      )
    ).toBe(true);
    expect(
      shouldShowRunBlockInMainOutput(
        block({
          kind: 'thinking',
          title: 'Thinking',
          titleKey: 'thinking.reasoning.running',
        })
      )
    ).toBe(false);
  });

  it('keeps tool and error blocks visible', () => {
    expect(
      shouldShowRunBlockInMainOutput(
        block({
          kind: 'tool',
          title: 'Command complete',
          titleKey: 'tool.command.complete',
          input: { command: 'npm run typecheck' },
          result: '0 errors',
        })
      )
    ).toBe(true);
    expect(
      shouldShowRunBlockInMainOutput(
        block({
          kind: 'summary',
          status: 'error',
          title: 'Run failed',
          titleKey: 'error.title',
          error: 'Tool failed',
        })
      )
    ).toBe(true);
  });
});

describe('collapseCompletedRunBlocks', () => {
  it('never folds an adviser report into a generic completed tool group', () => {
    const adviser = block({
      id: 'adviser',
      kind: 'tool',
      status: 'complete',
      title: 'Codex read-only investigation',
      input: { advisoryAgentId: 'codex', mode: 'read-only-advisory' },
      result: JSON.stringify({ status: 'completed', summary: 'One issue found.' }),
    });
    const tool = block({ id: 'read', kind: 'tool', status: 'complete', title: 'filesystem.read' });

    const collapsed = collapseCompletedRunBlocks([adviser, tool], 'en');
    expect(collapsed[0]).toEqual(adviser);
    expect(collapsed[1]).toMatchObject({ kind: 'collapsed', id: 'collapsed-read' });
  });

  it('folds consecutive low-value tools into an inspectable group', () => {
    const first = block({ id: 'read-1', title: 'filesystem.read' });
    const second = block({ id: 'read-2', title: 'filesystem.search' });
    const [group] = collapseCompletedRunBlocks([first, second], 'en');

    expect(group).toMatchObject({
      kind: 'collapsed',
      blocks: [first, second],
      summary: 'Read 1 file · Ran 1 search',
    });
  });

  it('keeps previews top-level even when they are complete', () => {
    const preview = block({ id: 'preview', kind: 'preview', title: 'Browser preview' });
    const read = block({ id: 'read', title: 'filesystem.read' });

    const collapsed = collapseCompletedRunBlocks([preview, read], 'en');
    expect(collapsed[0]).toEqual(preview);
    expect(collapsed[1]).toMatchObject({ kind: 'collapsed', id: 'collapsed-read' });
  });
});
