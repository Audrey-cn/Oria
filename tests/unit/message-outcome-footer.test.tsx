import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { RunBlock } from '../../src/entities/run';
import { MessageRows } from '../../src/modules/chat-shell/components/MessageRows';
import type { TurnOutcome, TurnOutcomeIndex } from '../../src/entities/run';

function outcome(status: TurnOutcome['status']): TurnOutcome {
  return {
    id: 'run-1',
    anchorMessageId: 'assistant-1',
    sessionId: 'session-1',
    runId: 'run-1',
    status,
    startedAt: new Date('2026-08-22T00:00:00Z'),
    updatedAt: new Date('2026-08-22T00:00:01Z'),
    outputs: [
      {
        id: 'report',
        kind: 'file',
        value: '/tmp/report.html',
        title: 'Report',
        source: 'structured',
      },
    ],
  };
}

function index(latest: TurnOutcome): TurnOutcomeIndex {
  return { all: [latest], byRunId: { 'run-1': latest }, latest };
}

function renderRows(input: {
  isResponding: boolean;
  messages: Array<{ id: string; role: 'user' | 'assistant'; content: string; timestamp: Date }>;
  runBlocks?: RunBlock[];
  outcomeIndex: TurnOutcomeIndex;
}) {
  return renderToStaticMarkup(
    <MessageRows
      sessionId="session-1"
      messages={input.messages}
      isResponding={input.isResponding}
      isStreaming={input.isResponding}
      streamingText={input.isResponding ? 'Working' : ''}
      language="zh"
      runBlocks={input.runBlocks ?? []}
      turnOutcomeIndex={input.outcomeIndex}
      expandedItemState={{}}
      highlightedMessageId=""
      windowingEnabled={false}
      windowedRows={[]}
      totalHeight={0}
      copy={{ sourceNewccNative: '', sourceFallback: '', sourcePreview: '' }}
      onAssignMessageNode={() => {}}
    />
  );
}

describe('message outcome footer', () => {
  it('does not render an outcome card while the run is responding', () => {
    const diffBlock: RunBlock = {
      id: 'diff-live',
      kind: 'diff',
      status: 'complete',
      title: 'File changes',
      diffSummary: {
        fileCount: 1,
        additions: 3,
        deletions: 1,
        hasChanges: true,
        files: [{ path: 'src/App.tsx', kind: 'modified', additions: 3, deletions: 1 }],
      },
    };
    const html = renderRows({
      isResponding: true,
      messages: [
        { id: 'user-1', role: 'user', content: 'Build it', timestamp: new Date('2026-08-22') },
      ],
      runBlocks: [diffBlock],
      outcomeIndex: index(outcome('running')),
    });

    expect(html).not.toContain('data-output-outcome-card');
  });

  it('renders one outcome card before the completed assistant timestamp and actions', () => {
    const html = renderRows({
      isResponding: false,
      messages: [
        {
          id: 'assistant-1',
          role: 'assistant',
          content: 'Completed.',
          timestamp: new Date('2026-08-22'),
        },
      ],
      outcomeIndex: index(outcome('complete')),
    });

    expect(html.match(/data-output-outcome-card/g)).toHaveLength(1);
    expect(html).toContain('/tmp/report.html');
    const artifact = html.indexOf('data-output-outcome-card');
    const actions = html.indexOf('data-message-actions="assistant"');
    const timestamp = html.indexOf('data-message-timestamp');
    expect(actions).toBeGreaterThan(artifact);
    expect(timestamp).toBeGreaterThan(actions);
  });
});
