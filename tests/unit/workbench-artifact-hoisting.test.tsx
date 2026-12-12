import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProposalDecisionContext } from '../../src/modules/chat-shell/components/ProposalDecisionContext';
import { MessageRows } from '../../src/modules/chat-shell/components/MessageRows';
import {
  extractPreviewPaths,
  MarkdownRenderer,
} from '../../src/modules/chat-shell/components/MarkdownRenderer';
import type { ChatMessage } from '../../src/entities/session';
import { buildOriaCoreTurnOutcomeIndex } from '../../src/modules/oria-shell/model/oriaCoreTurnOutcomes';
import { SessionTurnArtifactsPanel } from '../../src/modules/oria-shell/components/SessionTurnArtifactsPanel';
import type { AgentRunEvent, TurnOutcome } from '../../src/entities/run';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const message = (id: string, role: ChatMessage['role'], content: string): ChatMessage => ({
  id,
  role,
  content,
  timestamp: new Date(0),
});
const base = {
  sessionId: 'artifacts',
  isResponding: false,
  isStreaming: false,
  streamingText: '',
  language: 'zh' as const,
  runBlocks: [],
  expandedItemState: {},
  highlightedMessageId: '',
  windowingEnabled: false,
  windowedRows: [],
  totalHeight: 0,
  copy: { sourceNewccNative: '', sourceFallback: '', sourcePreview: '' },
  onAssignMessageNode: () => undefined,
};
const outcome: TurnOutcome = {
  id: 'turn',
  anchorMessageId: 'u',
  sessionId: 'artifacts',
  status: 'complete',
  startedAt: new Date(0),
  updatedAt: new Date(0),
  outputs: [
    {
      id: 'summary',
      kind: 'file',
      value: '/workspace/summary.html',
      title: 'summary.html',
      source: 'structured',
    },
    {
      id: 'report',
      kind: 'file',
      value: '/workspace/report.html',
      title: 'report.html',
      source: 'structured',
    },
    {
      id: 'dashboard',
      kind: 'file',
      value: '/workspace/dashboard.html',
      title: 'dashboard.html',
      source: 'structured',
    },
  ],
};
const index = { all: [outcome], byRunId: {}, latest: outcome };

function stack(container: HTMLElement) {
  const cards = container.querySelectorAll<HTMLElement>('[data-output-outcome-card]');
  expect(cards).toHaveLength(1);
  return cards[0];
}

describe('Workbench unified turn artifacts', () => {
  it('renders a proposal copied into the process history once, after prose, artifacts and diff', () => {
    const proposal = '```oria-proposal\n{"id":"ship","title":"Ship the report"}\n```';
    const completed = {
      ...outcome,
      changes: {
        fileCount: 1,
        additions: 2,
        deletions: 0,
        hasChanges: true,
        files: [{ path: 'src/report.ts', kind: 'added' as const, additions: 2, deletions: 0 }],
      },
    };
    const { container } = render(
      <ProposalDecisionContext.Provider value={{ onSubmitDecision: vi.fn() }}>
        <MessageRows
          {...base}
          oriaCoreTurnPresentation
          language="en"
          turnOutcomeIndex={{ all: [completed], byRunId: {}, latest: completed }}
          messages={[
            message('u', 'user', 'Build a report'),
            { ...message('interim', 'assistant', proposal), interim: true },
            {
              ...message('a', 'assistant', 'The report is ready.'),
              turnSegments: [
                {
                  kind: 'text',
                  id: 'process',
                  text: proposal,
                  interim: true,
                  messageId: 'interim',
                },
              ],
            },
          ]}
        />
      </ProposalDecisionContext.Provider>
    );
    const nodes = [
      screen.getByText('The report is ready.'),
      container.querySelector('[data-deliverable-pill]')!,
      container.querySelector('[data-turn-diff-summary-card]')!,
      container.querySelector('[data-turn-proposals]')!,
    ];
    for (let i = 1; i < nodes.length; i += 1) {
      expect(
        nodes[i - 1].compareDocumentPosition(nodes[i]) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
    }
    expect(screen.getAllByRole('button', { name: 'Proceed', exact: true })).toHaveLength(1);
    expect(container.textContent).not.toContain('{"id":"ship"');
  });

  it('keeps historical, structured-only and unassigned outputs accessible after replay and paging', () => {
    const messages = [
      message('older', 'user', 'Prior'),
      message('answer', 'assistant', 'First result'),
      message('current', 'user', 'Render chart'),
      { ...message('steer', 'user', 'Use blue'), midTurnSteer: true },
    ];
    const write = (owner: string, file: string, sessionId = 'artifacts'): AgentRunEvent => ({
      id: file,
      sessionId,
      anchorMessageId: owner,
      kind: 'tool',
      title: 'write_file',
      status: 'complete',
      timestamp: new Date(0),
      turnItem: { itemId: file, type: 'artifact', target: { type: 'file', value: '/tmp/' + file } },
    });
    const events = [
      write('older', 'first.pdf'),
      write('current', 'plot.png'),
      write('off-page', 'orphan.csv'),
      write('current', 'foreign.html', 'another-session'),
    ];
    const view = (loaded: ChatMessage[]) => {
      const index = buildOriaCoreTurnOutcomeIndex({
        sessionId: 'artifacts',
        messages: loaded,
        events: [...events, events[1]!],
        streamingText: '',
        registeredArtifacts: [],
        turnStatus: 'interrupted',
      });
      return (
        <>
          <MessageRows
            {...base}
            messages={loaded}
            turnOutcomeIndex={index}
            oriaCoreTurnPresentation
          />
          <SessionTurnArtifactsPanel language="en" turnOutcomeIndex={index} onOpenFile={open} />
        </>
      );
    };
    const open = vi.fn();
    const { container, rerender } = render(view(messages));
    expect(
      container.querySelector('[data-message-id="answer"] [data-deliverable-pill]')?.textContent
    ).toContain('first.pdf');
    const partial = container.querySelector(
      '[data-message-id="current"] [data-output-outcome-card]'
    )!;
    expect(partial.textContent).toContain('plot.png');
    expect(partial.textContent).toContain('已保存');
    expect(partial.querySelectorAll('[data-deliverable-pill]')).toHaveLength(1);
    expect(container.querySelector('[data-session-turn-file*="foreign"]')).toBeNull();
    const section = within(container.querySelector('[data-session-turn-artifacts]') as HTMLElement)
      .getByText('Session files · turn unknown')
      .closest('section')!;
    fireEvent.click(within(section).getByRole('button', { name: /orphan.csv/ }));
    expect(open).toHaveBeenCalledWith('/tmp/orphan.csv');
    rerender(
      view([
        message('off-page', 'user', 'Older work'),
        message('old-answer', 'assistant', 'Saved'),
        ...messages,
      ])
    );
    expect(
      container.querySelector('[data-message-id="old-answer"] [data-deliverable-pill]')?.textContent
    ).toContain('orphan.csv');
    expect(screen.queryByText('Session files · turn unknown')).toBeNull();
    expect(container.querySelectorAll('[data-deliverable-pill]')).toHaveLength(3);
  });

  it('does not borrow a session-only or foreign outcome for an unrelated preview', () => {
    for (const result of [
      { ...outcome, anchorMessageId: undefined },
      { ...outcome, sessionId: 'other' },
    ]) {
      const app = render(
        <MessageRows
          {...base}
          messages={[
            message('u', 'user', 'New work'),
            message('a', 'assistant', '::preview{file="/tmp/new.html"}'),
          ]}
          turnOutcomeIndex={{ all: [result], byRunId: {}, latest: result }}
        />
      );
      expect(stack(app.container).querySelectorAll('[data-deliverable-pill]')).toHaveLength(1);
      expect(app.container.textContent).not.toContain('summary.html');
      app.unmount();
    }
  });

  it('deduplicates bare and absolute directives without a canonical outcome', () => {
    const { container } = render(
      <MessageRows
        {...base}
        messages={[
          message('u', 'user', 'Preview'),
          message(
            'a',
            'assistant',
            '::preview dashboard.html\n\n::preview{file="file:///tmp/dashboard.html"}\n\n::preview{file="/tmp/dashboard.html"}'
          ),
        ]}
      />
    );
    expect(stack(container).querySelectorAll('[data-deliverable-pill]')).toHaveLength(1);
  });

  it('keeps a workspace-root preview and a nested structured output with the same basename', () => {
    const result = {
      ...outcome,
      outputs: [
        {
          id: 'nested',
          kind: 'file' as const,
          value: '/workspace/archive/guide.html',
          title: 'guide.html',
        },
      ],
    };
    const open = vi.fn();
    const { container } = render(
      <MessageRows
        {...base}
        proposalApplyWorkspaceRoot="/workspace"
        onOpenPreview={open}
        messages={[
          message('u', 'user', 'Guides'),
          message('a', 'assistant', '::preview{file="guide.html"}'),
        ]}
        turnOutcomeIndex={{ all: [result], byRunId: {}, latest: result }}
      />
    );
    const files = [...container.querySelectorAll<HTMLElement>('[data-deliverable-pill]')];
    expect(files.map((file) => file.title).sort()).toEqual([
      '/workspace/archive/guide.html',
      '/workspace/guide.html',
    ]);
    files.forEach((file) => fireEvent.click(file));
    expect(open.mock.calls.map(([path]) => path).sort()).toEqual([
      '/workspace/archive/guide.html',
      '/workspace/guide.html',
    ]);
  });

  it('deduplicates repeated legacy file receipts across the same turn', () => {
    const { container } = render(
      <MessageRows
        {...base}
        messages={[
          message('u', 'user', 'Reports'),
          message('i', 'assistant', 'Saved: /tmp/report.html'),
          message(
            'a',
            'assistant',
            'Saved: /tmp/report.html\n\n::preview{file="/tmp/dashboard.html"}'
          ),
        ]}
      />
    );
    const bottom = stack(container);
    // report.html is already linked in the answer body, so only the explicit
    // dashboard preview keeps a pill.
    expect(bottom.querySelectorAll('[data-deliverable-pill]')).toHaveLength(1);
    expect(within(bottom).queryByText('report.html')).toBeNull();
    expect(within(bottom).getByText('dashboard.html')).toBeTruthy();
  });

  it('hoists the live streaming tail and moves the same output to the completed footer', () => {
    const messages = [message('u', 'user', 'Preview')];
    const { container, rerender } = render(
      <MessageRows
        {...base}
        messages={messages}
        oriaCoreTurnPresentation
        isResponding
        isStreaming
        streamingText={'::preview{file="/tmp/live.html"}'}
      />
    );
    expect(stack(container).querySelectorAll('[data-deliverable-pill]')).toHaveLength(1);
    rerender(
      <MessageRows
        {...base}
        oriaCoreTurnPresentation
        messages={[...messages, message('a', 'assistant', '::preview{file="/tmp/live.html"}')]}
      />
    );
    expect(stack(container).querySelectorAll('[data-deliverable-pill]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-deliverable-pill]')).toHaveLength(1);
  });

  it('does not merge a stale terminal outcome into a new live preview-only turn', () => {
    const { container } = render(
      <MessageRows
        {...base}
        turnOutcomeIndex={index}
        messages={[message('u', 'user', 'New preview')]}
        oriaCoreTurnPresentation
        isResponding
        isStreaming
        streamingText={'::preview{file="/tmp/new.html"}'}
      />
    );
    const bottom = stack(container);
    expect(bottom.querySelectorAll('[data-deliverable-pill]')).toHaveLength(1);
    expect(within(bottom).queryByText('summary.html')).toBeNull();
    expect(within(bottom).getByText('new.html')).toBeTruthy();
  });

  it.each([
    ['file', '/tmp/raw.bin'],
    ['file', '/tmp/report.md'],
    ['url', 'https://example.test/report.html'],
  ] as const)('retains an explicitly referenced %s output exactly once (%s)', (kind, value) => {
    const text = {
      ...outcome,
      outputs: [
        {
          id: 'report',
          kind,
          value,
          title: value.split('/').at(-1)!,
          source: 'structured' as const,
        },
      ],
    };
    const { container } = render(
      <MessageRows
        {...base}
        turnOutcomeIndex={{ all: [text], byRunId: {}, latest: text }}
        messages={[
          message('u', 'user', 'Preview'),
          message('a', 'assistant', `::preview{file="${value}"}`),
        ]}
      />
    );
    const bottom = stack(container);
    expect(bottom.querySelectorAll('[data-deliverable-pill]')).toHaveLength(1);
    expect(within(bottom).getByTitle(value).getAttribute('data-artifact-open-mode')).toBe(
      kind === 'url' ? 'preview' : 'file'
    );
  });

  it('hoists bare and attributed preview directives into one deduplicated bottom stack', async () => {
    const open = vi.fn();
    const { container } = render(
      <MessageRows
        {...base}
        onOpenPreview={open}
        turnOutcomeIndex={index}
        messages={[
          message('u', 'user', 'Make reports'),
          message(
            'a',
            'assistant',
            'Before\n\n::preview dashboard.html\n\n::preview{file="/workspace/dashboard.html"}\n\nAfter'
          ),
        ]}
      />
    );
    const bottom = stack(container);
    expect(bottom.querySelectorAll('[data-deliverable-pill]')).toHaveLength(3);
    expect(container.querySelectorAll('[data-deliverable-pill]')).toHaveLength(3);
    expect(within(bottom).getByText('summary.html')).toBeTruthy();
    expect(within(bottom).getByText('report.html')).toBeTruthy();
    expect(within(bottom).getByText('dashboard.html')).toBeTruthy();
    expect(container.textContent).not.toContain('::preview');
    expect(screen.getByText('Before')).toBeTruthy();
    expect(screen.getByText('After')).toBeTruthy();
    fireEvent.click(within(bottom).getByRole('button', { name: /^已生成文件.*dashboard\.html/ }));
    expect(open).toHaveBeenCalledWith('/workspace/dashboard.html');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(open).toHaveBeenCalledTimes(1);
    // Rendering must not mutate the persisted canonical outcome.
    expect(outcome.outputs).toHaveLength(3);
  });

  it('merges preview-only output with existing HTML files across assistant segments', () => {
    const partial = { ...outcome, outputs: outcome.outputs.slice(0, 2) };
    const { container } = render(
      <MessageRows
        {...base}
        oriaCoreTurnPresentation
        turnOutcomeIndex={{ all: [partial], byRunId: {}, latest: partial }}
        messages={[
          message('u', 'user', 'Make reports'),
          {
            ...message('i', 'assistant', '::preview{file="/workspace/dashboard.html"}'),
            interim: true,
          },
          message('a', 'assistant', 'All reports are ready.'),
        ]}
      />
    );
    const bottom = stack(container);
    expect(bottom.querySelectorAll('[data-deliverable-pill]')).toHaveLength(3);
    expect(container.querySelectorAll('[data-deliverable-pill]')).toHaveLength(3);
    expect(within(bottom).getByText('dashboard.html')).toBeTruthy();
    expect(partial.outputs).toHaveLength(2);
    expect(bottom.closest('[data-message-id]')?.getAttribute('data-message-id')).toBe('a');
  });

  it('preserves canonical files when an empty assistant row follows the visible answer', () => {
    const partial = { ...outcome, outputs: outcome.outputs.slice(0, 2) };
    const { container } = render(
      <MessageRows
        {...base}
        turnOutcomeIndex={{ all: [partial], byRunId: {}, latest: partial }}
        messages={[
          message('u', 'user', 'Reports'),
          message('a', 'assistant', '::preview{file="/workspace/dashboard.html"}'),
          message('empty', 'assistant', ''),
        ]}
      />
    );
    const bottom = stack(container);
    expect(bottom.querySelectorAll('[data-deliverable-pill]')).toHaveLength(3);
    expect(within(bottom).getByText('summary.html')).toBeTruthy();
    expect(within(bottom).getByText('report.html')).toBeTruthy();
    expect(within(bottom).getByText('dashboard.html')).toBeTruthy();
    expect(bottom.closest('[data-message-id]')?.getAttribute('data-message-id')).toBe('a');
  });

  it('creates a bottom stack for preview-only historical messages even with an empty outcome index', () => {
    const open = vi.fn();
    const { container } = render(
      <MessageRows
        {...base}
        onOpenPreview={open}
        turnOutcomeIndex={{ all: [], byRunId: {} }}
        messages={[
          message('u', 'user', 'Preview'),
          message('a', 'assistant', '::preview dashboard.html'),
        ]}
      />
    );
    const bottom = stack(container);
    fireEvent.click(within(bottom).getByRole('button', { name: /^已生成文件.*dashboard\.html/ }));
    expect(open).toHaveBeenCalledWith('dashboard.html');
  });

  it('keeps prior-turn previews in their own footer and does not consume code or escaped examples', () => {
    const second = { ...outcome, anchorMessageId: 'u2' };
    const { container } = render(
      <MessageRows
        {...base}
        turnOutcomeIndex={{ all: [second], byRunId: {}, latest: second }}
        messages={[
          message('u1', 'user', 'First'),
          message('a1', 'assistant', '::preview{file="/tmp/first.html"}'),
          message('u2', 'user', 'Next'),
          message(
            'a2',
            'assistant',
            'Example `::preview dashboard.html`\n\n```text\n::preview{file="/tmp/code.html"}\n```\n\n\\::preview dashboard.html\n\n::preview{file="/tmp/unfinished.html'
          ),
        ]}
      />
    );
    const rows = container.querySelectorAll<HTMLElement>('[data-output-outcome-card]');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText('first.html')).toBeTruthy();
    expect(rows[0].closest('[data-message-id]')?.getAttribute('data-message-id')).toBe('a1');
    expect(rows[1].closest('[data-message-id]')?.getAttribute('data-message-id')).toBe('a2');
    expect(within(rows[1]).queryByText('code.html')).toBeNull();
    expect(container.textContent).toContain('::preview dashboard.html');
    expect(container.querySelectorAll('[data-deliverable-pill]')).toHaveLength(4);
  });

  it('suppresses proposal and option artifacts while retaining unrelated reports in the footer', () => {
    const plan = {
      title: 'Repair plan',
      artifactPath: 'plans/repair.md',
      options: [{ id: 'patch', label: 'Patch', artifactPath: 'plans/patch.md' }],
    };
    const outputs: TurnOutcome['outputs'] = [
      '/workspace/plans/repair.md',
      '/workspace/plans/patch.md',
      '/workspace/elsewhere/patch.md',
      '/workspace/results.html',
    ].map((path) => ({ id: path, kind: 'file', value: path, title: path.split('/').at(-1)! }));
    const result = { ...outcome, outputs };
    const { container } = render(
      <ProposalDecisionContext.Provider value={{ onSubmitDecision: vi.fn() }}>
        <MessageRows
          {...base}
          proposalApplyWorkspaceRoot="/workspace"
          turnOutcomeIndex={{ all: [result], byRunId: {}, latest: result }}
          messages={[
            message('u', 'user', 'Repair it'),
            message(
              'a',
              'assistant',
              '```newcc-proposal\n' +
                JSON.stringify(plan) +
                '\n```\n\n::preview{file="results.html"}'
            ),
          ]}
        />
      </ProposalDecisionContext.Provider>
    );
    expect(screen.getByRole('button', { name: '审阅方案：Repair plan' })).toBeTruthy();
    const bottom = stack(container);
    const previews = bottom.querySelectorAll('[data-deliverable-pill]');
    expect(previews).toHaveLength(2);
    expect(within(bottom).getByText('patch.md')).toBeTruthy();
    expect(within(bottom).getByText('results.html')).toBeTruthy();
    expect(within(bottom).queryByText('repair.md')).toBeNull();
    expect(result.outputs).toHaveLength(4);
  });

  it('keeps standalone Markdown previews and can explicitly suppress the inline card', () => {
    const { container, rerender } = render(
      <MarkdownRenderer language="en" content="Before ::preview dashboard.html after." />
    );
    expect(container.querySelectorAll('[data-preview-card]')).toHaveLength(1);
    rerender(
      <MarkdownRenderer
        language="en"
        content="Before ::preview dashboard.html after."
        hoistPreviewCards
      />
    );
    expect(container.querySelector('[data-preview-card]')).toBeNull();
    expect(container.textContent).toContain('Before');
    expect(container.textContent).toContain('after.');
    expect(container.textContent).not.toContain('::preview');
  });

  it('extracts only executable directives while preserving URL queries and Windows paths', () => {
    expect(
      extractPreviewPaths(
        '::preview https://example.test/dashboard.html?mode=dark\n\n::preview{file="C:\\work\\dashboard.html"}\n\n`::preview ignored.html`\n\n\\::preview escaped.html\n\n::preview{file="/tmp/unfinished.html'
      )
    ).toEqual(['https://example.test/dashboard.html?mode=dark', 'C:\\work\\dashboard.html']);
  });
});
