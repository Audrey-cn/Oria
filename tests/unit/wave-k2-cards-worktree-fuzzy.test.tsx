import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { RunBlock, TurnOutcome, TurnOutcomeIndex } from '../../src/entities/run';
import { OutputArtifacts } from '../../src/modules/chat-shell/components/OutputArtifacts';
import { MessageRows } from '../../src/modules/chat-shell/components/MessageRows';
import { artifactPathIdentity } from '../../src/shared/lib/localArtifacts';
import { rankWorkspaceFilePaths } from '../../electron/ipc/workspace-file-search';

function diffBlock(id: string, path: string): RunBlock {
  return {
    id,
    kind: 'diff',
    status: 'complete',
    title: 'File changes',
    diffSummary: {
      fileCount: 1,
      additions: 4,
      deletions: 1,
      hasChanges: true,
      files: [{ path, kind: 'modified', additions: 4, deletions: 1 }],
    },
  };
}

function outcome(id: string, path: string): TurnOutcome {
  const diff = diffBlock(`${id}-diff`, path);
  return {
    id,
    sessionId: 'session-1',
    runId: id,
    anchorMessageId: 'user-2',
    status: 'complete',
    startedAt: new Date('2026-08-22T00:00:00Z'),
    updatedAt: new Date('2026-08-22T00:00:01Z'),
    outputs: [],
    changes: { ...diff.diffSummary!, stepIds: [diff.id] },
  };
}

function indexOf(latest: TurnOutcome): TurnOutcomeIndex {
  return { all: [latest], byRunId: { [latest.runId!]: latest }, latest };
}

function renderRows(input: {
  messages: Array<{
    id: string;
    role: 'user' | 'assistant';
    content: string;
    timestamp: Date;
    runBlocks?: RunBlock[];
  }>;
  outcomeIndex: TurnOutcomeIndex;
}) {
  return renderToStaticMarkup(
    <MessageRows
      sessionId="session-1"
      messages={input.messages}
      isResponding={false}
      isStreaming={false}
      streamingText=""
      language="en"
      runBlocks={[]}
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

describe('Wave K2 cards', () => {
  it('renders compact deliverable pills instead of the tall miniature stack', () => {
    const html = renderToStaticMarkup(
      <OutputArtifacts
        taskSessionId="session-1"
        language="en"
        outcome={{
          id: 'run-1',
          sessionId: 'session-1',
          runId: 'run-1',
          status: 'complete',
          startedAt: new Date('2026-08-22T00:00:00Z'),
          updatedAt: new Date('2026-08-22T00:00:01Z'),
          outputs: [
            {
              id: 'report',
              kind: 'file',
              value: '/tmp/docs/report.html',
              title: '/tmp/docs/report.html',
              source: 'structured',
            },
          ],
        }}
      />
    );

    expect(html).toContain('data-deliverable-pill');
    expect(html).toContain('report.html');
    expect(html).toContain('HTML');
    // The 160px snippet viewport belonged to the legacy rich card.
    expect(html).not.toContain('data-preview-card');
    expect(html).not.toContain('artifact-preview-card');
  });

  it('drops a pill when the assistant message text already links the same file', () => {
    const outcomeValue = {
      id: 'run-2',
      sessionId: 'session-1',
      runId: 'run-2',
      status: 'complete' as const,
      startedAt: new Date('2026-08-22T00:00:00Z'),
      updatedAt: new Date('2026-08-22T00:00:01Z'),
      outputs: [
        {
          id: 'report',
          kind: 'file' as const,
          value: '/tmp/docs/report.html',
          title: 'report.html',
          source: 'structured' as const,
        },
      ],
    };
    const html = renderToStaticMarkup(
      <OutputArtifacts
        taskSessionId="session-1"
        language="en"
        outcome={outcomeValue}
        inlinePaths={new Set([artifactPathIdentity('/tmp/docs/report.html')])}
      />
    );
    expect(html).toBe('');
  });

  it('keeps historical turn diff cards when a newer turn exists', () => {
    const html = renderRows({
      messages: [
        {
          id: 'user-1',
          role: 'user',
          content: 'First task',
          timestamp: new Date('2026-08-22T00:00:00Z'),
        },
        {
          id: 'assistant-1',
          role: 'assistant',
          content: 'First task complete.',
          timestamp: new Date('2026-08-22T00:00:01Z'),
          runBlocks: [diffBlock('diff-1', 'src/first.ts')],
        },
        {
          id: 'user-2',
          role: 'user',
          content: 'Second task',
          timestamp: new Date('2026-08-22T00:00:02Z'),
        },
        {
          id: 'assistant-2',
          role: 'assistant',
          content: 'Second task complete.',
          timestamp: new Date('2026-08-22T00:00:03Z'),
        },
      ],
      outcomeIndex: indexOf(outcome('run-2', 'src/second.ts')),
    });

    expect(html.match(/data-turn-diff-summary-card/g)).toHaveLength(2);
    expect(html).toContain('first.ts');
    expect(html).toContain('second.ts');
  });
});

describe('Wave K2 fuzzy workspace file search', () => {
  const paths = [
    'src/modules/bot-shell/components/BotComposer.tsx',
    'src/modules/chat-shell/components/MessageRows.tsx',
    'docs/guide.md',
    'node_modules/left-pad/index.js',
    '.git/config',
    'dist/app.js',
    'out/bundle.js',
    '.next/cache.json',
    'build/output.js',
    '__pycache__/cache.pyc',
  ];

  it('skips node_modules, VCS and build directories', () => {
    const ranked = rankWorkspaceFilePaths(paths, '', 50);
    expect(ranked).not.toContain('node_modules/left-pad/index.js');
    expect(ranked).not.toContain('.git/config');
    expect(ranked).not.toContain('dist/app.js');
    expect(ranked).not.toContain('out/bundle.js');
    expect(ranked).not.toContain('.next/cache.json');
    expect(ranked).not.toContain('build/output.js');
    expect(ranked).not.toContain('__pycache__/cache.pyc');
    expect(ranked).toContain('src/modules/bot-shell/components/BotComposer.tsx');
  });

  it('ranks nested path matches without folder-by-folder typing', () => {
    expect(rankWorkspaceFilePaths(paths, 'bot', 10)[0]).toBe(
      'src/modules/bot-shell/components/BotComposer.tsx'
    );
    const nested = rankWorkspaceFilePaths(paths, 'src/mess', 10);
    expect(nested).toContain('src/modules/chat-shell/components/MessageRows.tsx');
  });

  it('honors the limit', () => {
    expect(rankWorkspaceFilePaths(paths, '', 2)).toHaveLength(2);
  });
});
