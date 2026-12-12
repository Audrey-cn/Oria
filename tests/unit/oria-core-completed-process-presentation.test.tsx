import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MessageRows } from '../../src/modules/chat-shell/components/MessageRows';
import type { ChatMessage } from '../../src/entities/session';
import type { RunBlock } from '../../src/entities/run';
import type { OriaCoreTurnSegment } from '../../src/shared/lib/oria-core/oriaCoreTurnSegments';
import {
  projectOriaCoreHistory,
  projectOriaCoreProductMessages,
} from '../../src/modules/oria-shell/model/projectOriaCoreProductShell';
import type { OriaCoreHistoryMessageView } from '../../src/modules/oria-shell/model/types';

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

const base = {
  sessionId: 'process',
  isResponding: false,
  isStreaming: false,
  streamingText: '',
  language: 'en' as const,
  runBlocks: [],
  expandedItemState: {},
  highlightedMessageId: '',
  windowingEnabled: false,
  windowedRows: [],
  totalHeight: 0,
  copy: { sourceNewccNative: '', sourceFallback: '', sourcePreview: '' },
  onAssignMessageNode: () => undefined,
  oriaCoreTurnPresentation: true,
};
const tools: RunBlock[] = ['read', 'search', 'write'].map((id) => ({
  id,
  kind: 'tool',
  title: id,
  toolName: id,
  status: 'complete',
  result: `${id} evidence`,
}));
const thought = (id: string, elapsedMs: number): OriaCoreTurnSegment => ({
  id,
  kind: 'thinking',
  text: id,
  elapsedMs,
});
const tool = (id: string): OriaCoreTurnSegment => ({
  id: `tools-${id}`,
  kind: 'tools',
  toolIds: [id],
});
const user: ChatMessage = { id: 'user', role: 'user', content: 'Inspect', timestamp: new Date(0) };
const finalMessage = (segments: OriaCoreTurnSegment[], runBlocks = tools): ChatMessage => ({
  id: 'final',
  role: 'assistant',
  content: 'Final answer',
  timestamp: new Date(0),
  runBlocks,
  turnSegments: [...segments, { id: 'final-text', kind: 'text', text: 'Final answer' }],
});

describe('completed Hermes process presentation', () => {
  it('distinguishes a queued command from an approval request and an active command', () => {
    const block: RunBlock = {
      id: 'queued',
      kind: 'tool',
      title: 'terminal',
      toolName: 'terminal',
      status: 'pending',
      input: { command: 'queued command' },
    };
    const { container } = render(
      <MessageRows {...base} messages={[user, finalMessage([tool(block.id)], [block])]} />
    );
    expect(container.querySelector('[data-process-attention]')?.textContent).toBe('Pending');
    expect(container.querySelector('[data-tool-activity-summary]')?.textContent).toBe(
      'Pending · queued command'
    );
    expect(container.querySelector('[data-approval-gate]')).toBeNull();
  });
  it('shows the file edit and plan on the first expansion while keeping repeated reads compact', () => {
    const reads: RunBlock[] = Array.from({ length: 8 }, (_, index) => ({
      ...tools[0]!,
      id: 'read' + index,
      input: { path: `source${index}.md` },
    }));
    const blocks: RunBlock[] = [
      ...reads,
      {
        id: 'checklist',
        kind: 'tool',
        title: 'todo',
        toolName: 'todo',
        status: 'complete',
        input: {
          todos: ['review', 'publish'].map((content) => ({ content, status: 'completed' })),
        },
      },
      { ...tools[2]!, toolName: 'write_file', input: { path: '/project/report.md' } },
    ];
    const group: OriaCoreTurnSegment = {
      id: 'all',
      kind: 'tools',
      toolIds: blocks.map((block) => block.id),
    };
    const { container } = render(
      <MessageRows {...base} language="zh" messages={[user, finalMessage([group], blocks)]} />
    );
    const process = container.querySelector<HTMLDetailsElement>('[data-oria-core-process-block]')!;
    expect(process.open).toBe(false);
    expect(
      screen.getByText('Final answer').compareDocumentPosition(process) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    fireEvent.click(within(process).getByText('执行记录 · 10 次操作'));
    expect(within(process).getByText('阅读了 8 个文件').closest('details')?.open).toBe(false);
    expect(within(process).getByText('编辑了 report.md').closest('details')).toBe(process);
    expect(within(process).getByText('更新了计划').closest('details')).toBe(process);
    expect(process.querySelector('[data-workbench-steps-card] button')?.textContent).toContain(
      '计划 2/2'
    );
  });

  it('shows the approval pause only for the guarded call, then resumes without duplicating decisions', () => {
    const terminal: RunBlock = {
      id: 'guarded',
      kind: 'tool',
      toolName: 'terminal',
      title: 'terminal',
      status: 'running',
      input: { command: 'guarded command' },
    };
    const live = (waiting: boolean) => (
      <MessageRows
        {...base}
        messages={[user]}
        isResponding
        isStreaming
        isPendingApproval={waiting}
        activeToolCall={{ sessionId: 'process', toolName: 'terminal', input: terminal.input }}
        approvalPlacements={{}}
        runBlocks={[
          { ...terminal, approvalGate: waiting ? 'pending' : undefined },
          { ...terminal, id: 'other', input: { command: 'independent command' } },
        ]}
        liveTurnSegments={[{ id: 'both', kind: 'tools', toolIds: ['guarded', 'other'] }]}
      />
    );
    const app = render(live(true));
    expect(screen.getByText('Awaiting approval · Not yet run · guarded command')).toBeTruthy();
    expect(screen.getByText('Running independent command')).toBeTruthy();
    expect(screen.queryByText('Running guarded command')).toBeNull();
    expect(app.container.querySelectorAll('[data-approval-gate="pending"]')).toHaveLength(1);
    app.rerender(live(false));
    expect(screen.getByText('Running guarded command')).toBeTruthy();
    expect(app.container.querySelector('[data-approval-gate]')).toBeNull();
  });

  it.each([
    ['denied', '已拒绝，未执行'],
    ['timed_out', '审批超时，未执行'],
  ] as const)(
    'retains the %s decision above the closed log and keeps the evidence available',
    (gate, label) => {
      const block: RunBlock = {
        id: 'guarded',
        kind: 'tool',
        toolName: 'terminal',
        title: 'terminal',
        status: 'complete',
        input: { command: 'guarded command' },
        result: 'Guard evidence',
        approvalGate: gate,
      };
      const { container } = render(
        <MessageRows
          {...base}
          language="zh"
          messages={[user, finalMessage([tool(block.id)], [block])]}
          approvalPlacements={{ decision: { toolId: block.id } }}
          renderApprovalCard={() => <span>Decision receipt</span>}
        />
      );
      const process = container.querySelector<HTMLDetailsElement>(
        '[data-oria-core-process-block]'
      )!;
      expect(process.open).toBe(true);
      expect(process.querySelector('summary [data-process-attention]')?.textContent).toBe(label);
      expect(process.querySelector('[data-sandbox-protected-icon]')).toBeNull();
      expect(process.textContent).not.toContain('执行了');
      fireEvent.click(process.querySelector('summary')!);
      expect(screen.getAllByText('Decision receipt')).toHaveLength(1);
      fireEvent.click(screen.getByText(label + ' · guarded command'));
      expect(screen.getByText('Guard evidence')).toBeTruthy();
    }
  );

  it('keeps a completed thinking-only trace when no final body was saved', () => {
    const { container } = render(
      <MessageRows
        {...base}
        messages={[
          user,
          {
            id: 'thinking-only',
            role: 'assistant',
            content: '',
            timestamp: new Date(0),
            turnSegments: [thought('Inspect evidence', 2000)],
          },
        ]}
      />
    );
    expect(container.querySelector('[data-process-title]')?.textContent).toBe('Thought for 2s');
  });

  it.each([
    ['read_file', true, false],
    ['terminal', true, true],
    ['read_file', false, false],
    ['terminal', false, true],
  ] as const)(
    'uses execution evidence from %s (timeline=%s)',
    (toolName, timeline, protectedRun) => {
      const runBlock: RunBlock = {
        id: 'observed-tool',
        kind: 'tool',
        title: toolName,
        toolName,
        status: 'complete',
        result: 'done',
      };
      const message = finalMessage(
        [thought('Trace', 2000), tool(runBlock.id)],
        timeline ? [] : [runBlock]
      );
      if (!timeline) {
        delete message.turnSegments;
        message.thinking = { text: 'Trace', elapsedMs: 2000 };
      }
      const { container } = render(
        <MessageRows {...base} messages={[user, message]} runBlocks={timeline ? [runBlock] : []} />
      );
      expect(container.querySelectorAll('[data-sandbox-protected-icon]')).toHaveLength(
        protectedRun ? 1 : 0
      );
    }
  );

  it('uses one closed process row for older messages without stamped segments', () => {
    const message: ChatMessage = {
      id: 'legacy-final',
      role: 'assistant',
      content: 'Final answer',
      timestamp: new Date(0),
      thinking: { text: 'Plan before tools', elapsedMs: 2000 },
      runBlocks: tools,
    };
    const { container } = render(<MessageRows {...base} messages={[user, message]} />);
    const process = container.querySelector<HTMLDetailsElement>('[data-oria-core-process-block]')!;
    expect(process).not.toBeNull();
    expect(process.open).toBe(false);
    expect(process.querySelector('[data-process-title]')?.textContent).toBe(
      'Worked for 2s · 3 steps'
    );
    expect(process.contains(screen.getByText('Final answer'))).toBe(false);
  });

  it('keeps an earlier failure visible in a recovered turn', () => {
    const { container } = render(
      <MessageRows
        {...base}
        messages={[
          user,
          finalMessage(
            [thought('Retry the failed read', 2000), tool('read')],
            [{ ...tools[0]!, status: 'error', error: 'Earlier failed attempt' }]
          ),
        ]}
        turnOutcomeIndex={{
          all: [],
          byRunId: {},
          latest: {
            id: 'outcome',
            anchorMessageId: user.id,
            sessionId: 'process',
            status: 'complete',
            startedAt: new Date(0),
            updatedAt: new Date(0),
            outputs: [],
          },
        }}
      />
    );
    const process = container.querySelector<HTMLDetailsElement>('[data-oria-core-process-block]')!;
    expect(process.open).toBe(true);
    expect(process.querySelector('[data-process-attention]')?.textContent).toBe('1 failed');
    expect(process.querySelector('[data-process-title]')?.textContent).toBe(
      'Worked for 2s · 1 step'
    );
    fireEvent.click(process.querySelector('summary')!);
    expect(process.textContent).not.toContain('Earlier failed attempt');
    fireEvent.click(within(process).getByRole('button', { name: 'Failed · read' }));
    expect(process.textContent).toContain('Earlier failed attempt');
  });
  it.each([
    [
      thought('First thought', 1000),
      tool('read'),
      thought('Second thought', 2000),
      tool('search'),
      thought('Third thought', 3000),
      tool('write'),
    ],
    [
      tool('read'),
      thought('First thought', 1000),
      { id: 'note', kind: 'text', text: 'Intermediate note', interim: true },
      tool('search'),
      thought('Second thought', 2000),
      tool('write'),
      thought('Third thought', 3000),
    ],
  ] satisfies OriaCoreTurnSegment[][])(
    'starts with one closed summary and expands the original interleaving: %j',
    (...segments) => {
      const { container } = render(
        <MessageRows {...base} messages={[user, finalMessage(segments)]} />
      );
      const process = container.querySelector<HTMLDetailsElement>(
        '[data-oria-core-process-block]'
      )!;
      expect(process.open).toBe(false);
      expect(process.querySelector('[data-process-title]')?.textContent).toBe(
        'Worked for 6s · 3 steps'
      );
      expect(process.className).not.toMatch(/(?:^|\s)border(?:\s|$)/);
      const final = screen.getByText('Final answer');
      expect(process.contains(final)).toBe(false);
      fireEvent.click(process.querySelector('summary')!);
      expect(process.open).toBe(true);
      expect(
        [...process.querySelectorAll('[data-segment-kind]')].map((node) =>
          node.getAttribute('data-segment-kind')
        )
      ).toEqual(segments.map((segment) => segment.kind));
      expect(
        [...process.querySelectorAll('[data-thinking-raw-len]')].map(
          (node) => node.querySelector('[data-thinking-body]')?.textContent
        )
      ).toEqual(
        segments.filter((segment) => segment.kind === 'thinking').map((segment) => segment.text)
      );
      expect(process.querySelectorAll('[data-collapsed-tool-group]')).toHaveLength(0);
      expect(
        process.querySelectorAll('[data-tool-activity-card] button[aria-expanded="false"]')
      ).toHaveLength(3);
    }
  );

  it('opens a grouped I/O preview directly and gives a single tool its own row', () => {
    const segments: OriaCoreTurnSegment[] = [
      { id: 'group', kind: 'tools', toolIds: ['read', 'search'] },
      { id: 'note', kind: 'text', text: 'Next, edit the file.', interim: true },
      tool('write'),
    ];
    const { container } = render(
      <MessageRows {...base} messages={[user, finalMessage(segments)]} />
    );
    const process = container.querySelector<HTMLDetailsElement>('[data-oria-core-process-block]')!;
    fireEvent.click(within(process).getByText('Execution log · 3 actions'));

    const groupSummary = within(process).getByText('Read 1 file · Ran 1 search');
    const group = groupSummary.closest('details')!;
    expect(group.open).toBe(false);
    fireEvent.click(groupSummary);
    expect(group.open).toBe(true);
    expect(group.querySelectorAll('details, button[aria-expanded]')).toHaveLength(0);
    expect(within(group).getByText('read evidence')).toBeTruthy();
    expect(within(group).getByText('search evidence')).toBeTruthy();

    const singleTool = within(process).getByRole('button', { name: 'Edited 1 file' });
    expect(singleTool.closest('details')).toBe(process);
    expect(within(process).queryByText('write evidence')).toBeNull();
    fireEvent.click(singleTool);
    expect(within(process).getByText('write evidence')).toBeTruthy();
  });

  it('keeps active thinking open outside the sealed process fold', () => {
    const { container } = render(
      <MessageRows
        {...base}
        messages={[user]}
        isResponding
        isStreaming
        liveTurnSegments={[
          thought('First thought', 1000),
          tool('read'),
          { id: 'live-thought', kind: 'thinking', text: 'Still checking', running: true },
        ]}
        runBlocks={tools}
      />
    );
    expect(
      container.querySelector('details[data-oria-core-process-block]:not([open])')
    ).toBeTruthy();
    const live = container.querySelector('[data-thinking-status="running"]')!;
    expect(live.closest('[data-oria-core-process-block]')).toBeNull();
    expect(live.getAttribute('data-thinking-expanded')).toBe('true');
  });

  it('preserves manual disclosures through streaming, terminal history, session switches and profile boundaries', () => {
    const plan = { id: 'check', description: 'Verify chart', completed: false, inProgress: true };
    const planBlock: RunBlock = {
      id: 'plan',
      kind: 'plan',
      status: 'running',
      title: 'Plan',
      steps: [plan],
    };
    const liveSegments: OriaCoreTurnSegment[] = [
      { id: 'live-thought', kind: 'thinking', text: 'Looking', running: true },
      tool('read'),
    ];
    const live = (
      <MessageRows
        {...base}
        messages={[user]}
        isResponding
        isStreaming
        liveTurnSegments={liveSegments}
        runBlocks={[planBlock, tools[0]!]}
      />
    );
    const app = render(live);
    const button = (selector: string) => app.container.querySelector<HTMLButtonElement>(selector)!;
    fireEvent.click(button('[data-workbench-steps-card] button'));
    fireEvent.click(button('[data-thinking-block] button'));
    fireEvent.click(button('[data-thinking-block] button'));
    fireEvent.click(button('[data-tool-activity-card] button'));
    const final = finalMessage(
      [thought('history-thought', 1000), tool('read')],
      [
        {
          ...planBlock,
          status: 'complete',
          steps: [{ ...plan, completed: true, inProgress: false }],
        },
        tools[0]!,
      ]
    );
    const history = (session: string, profile = 'default') => (
      <MessageRows
        {...base}
        oriaCoreProfile={profile}
        sessionId={session}
        messages={[user, final]}
      />
    );
    // Profile is part of the lifetime, so return to the same implicit profile as the live turn.
    const home = <MessageRows {...base} messages={[user, final]} />;
    app.rerender(home);
    const checkOpen = () => {
      expect(
        app.container.querySelector('details[data-oria-core-process-block][open]')
      ).toBeTruthy();
      expect(button('[data-workbench-steps-card] button').getAttribute('aria-expanded')).toBe(
        'true'
      );
      expect(button('[data-thinking-block] button').getAttribute('aria-expanded')).toBe('true');
      expect(button('[data-tool-activity-card] button').getAttribute('aria-expanded')).toBe('true');
    };
    checkOpen();
    for (const other of [history('other-session'), history('process', 'other-profile')]) {
      app.rerender(other);
      expect(app.container.querySelector('details[data-oria-core-process-block][open]')).toBeNull();
      app.rerender(home);
      checkOpen();
    }
  });
  it('keeps an open tool when the local prompt is acknowledged and then restored from disk', () => {
    const prompt = { ...user, id: 'user-123' };
    const final = finalMessage([tool('read')], [tools[0]!]);
    const app = render(
      <MessageRows
        {...base}
        messages={[prompt]}
        isResponding
        isStreaming
        runBlocks={[tools[0]!]}
        liveTurnSegments={[tool('read')]}
      />
    );
    const disclosure = () =>
      app.container.querySelector<HTMLButtonElement>('[data-tool-activity-card] button')!;
    fireEvent.click(disclosure());
    expect(disclosure().getAttribute('aria-expanded')).toBe('true');
    const saved = { ...prompt, id: 'history-process-row-19', oriaCoreRowId: 19 };
    app.rerender(
      <MessageRows {...base} messages={[{ ...saved, optimisticUserId: prompt.id }, final]} />
    );
    expect(disclosure().getAttribute('aria-expanded')).toBe('true');
    app.rerender(<MessageRows {...base} sessionId="other" messages={[saved, final]} />);
    expect(disclosure().getAttribute('aria-expanded')).toBe('false');
    app.rerender(<MessageRows {...base} messages={[saved, final]} />);
    expect(disclosure().getAttribute('aria-expanded')).toBe('true');
  });
  it('keeps the sibling tool while waiting and stops the current thinking clock', () => {
    const app = render(
      <MessageRows
        {...base}
        messages={[user]}
        isResponding
        isStreaming
        isPendingApproval
        liveTurnSegments={[
          { id: 'th', kind: 'thinking', text: 'Checking', running: true },
          tool('read'),
        ]}
        runBlocks={tools}
      />
    );
    expect(app.container.querySelector('[data-thinking-status="running"]')).toBeNull();
    expect(app.container.querySelector('[data-thinking-status="waiting"]')).toBeTruthy();
    expect(app.container.querySelector('[data-run-step-id="read"]')).toBeTruthy();
    app.rerender(<MessageRows {...base} messages={[user]} isResponding isPendingApproval />);
    expect(app.container.querySelector('[data-thinking-block]')).toBeNull();
  });

  it.each([
    { ...tools[0]!, status: 'error' as const, error: 'Read failed' },
    { ...tools[0]!, status: 'error' as const, result: 'Read failed' },
  ])('shows the unresolved failure above the answer and keeps the logs collapsed: %j', (failed) => {
    const { container } = render(
      <MessageRows
        {...base}
        messages={[user, finalMessage([thought('Inspect failure', 1000), tool('read')], [failed])]}
      />
    );
    const process = container.querySelector<HTMLDetailsElement>('[data-oria-core-process-block]')!;
    expect(process.open).toBe(true);
    const notice = container.querySelector('[data-turn-status="error"]')!;
    expect(notice.textContent).toContain('Needs attention · Read failed');
    expect(
      notice.compareDocumentPosition(screen.getByText('Final answer')) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(process.textContent).not.toContain('Read failed');
    // Tool groups default to collapsed — a non-zero probe must not pop them open.
    expect(
      [...process.querySelectorAll<HTMLDetailsElement>('[data-collapsed-tool-group]')].every(
        (group) => !group.open
      )
    ).toBe(true);
  });

  it('folds finished subagent chips into the completed process, keeping live ones visible', () => {
    const { container } = render(
      <MessageRows
        {...base}
        messages={[user, finalMessage([thought('Plan the work', 1000), tool('read')])]}
        subagentActivityGroups={[
          {
            anchorMessageId: 'final',
            items: [{ id: 'sub-done', displayName: 'Finished worker', status: 'done' }],
          },
          {
            anchorMessageId: 'final',
            items: [{ id: 'sub-live', displayName: 'Live worker', status: 'active' }],
          },
          {
            anchorMessageId: 'final',
            items: [{ id: 'sub-error', displayName: 'Failed worker', status: 'error' }],
          },
        ]}
      />
    );
    expect(container.querySelector('[data-oria-core-process-block]')).not.toBeNull();
    expect(container.querySelector('[data-subagent-activity-chip="sub-done"]')).toBeNull();
    expect(container.querySelector('[data-subagent-activity-chip="sub-live"]')).not.toBeNull();
    expect(container.querySelector('[data-subagent-activity-chip="sub-error"]')).not.toBeNull();
  });

  it('keeps finished chips visible when the turn has no process fold', () => {
    const plain: ChatMessage = {
      id: 'plain',
      role: 'assistant',
      content: 'All done',
      timestamp: new Date(0),
    };
    const { container } = render(
      <MessageRows
        {...base}
        messages={[user, plain]}
        subagentActivityGroups={[
          { anchorMessageId: 'plain', items: [{ id: 's', displayName: 'Worker', status: 'done' }] },
        ]}
      />
    );
    expect(container.querySelector('[data-oria-core-process-block]')).toBeNull();
    expect(container.querySelector('[data-subagent-activity-chip="s"]')).not.toBeNull();
  });
});

// Real hydrate pipeline: 6 intermediate assistant rows (5 thinking-only + 1 with
// interim narration), each with a tool call, then one final answer. sealTurn folds
// them into the final's turnSegments and marks them interim — none may render as
// a standalone top-level row (the「已完成思考 >」orphan duplication bug).
const multiStepHistory = (): OriaCoreHistoryMessageView[] => {
  const rows: OriaCoreHistoryMessageView[] = [
    { role: 'user', content: 'Inspect the repo', rowId: 1 },
  ];
  for (let step = 1; step <= 6; step += 1) {
    rows.push({
      role: 'assistant',
      content: step === 3 ? 'Intermediate narration' : '',
      rowId: step + 1,
      thinking: { text: `Plan step ${step}`, elapsedMs: 1000 },
      tool_calls: [
        { id: `c${step}`, function: { name: 'terminal', arguments: '{"command":"ls"}' } },
      ],
    });
    rows.push({
      role: 'tool',
      content: `result ${step}`,
      tool_call_id: `c${step}`,
      toolName: 'terminal',
    });
  }
  rows.push({ role: 'assistant', content: 'Final answer', rowId: 8 });
  return rows;
};

const projectedMultiStep = () => {
  const projected = projectOriaCoreHistory(multiStepHistory(), 's');
  return {
    projected,
    messages: projectOriaCoreProductMessages(projected.messages, new Date(0)),
  };
};

describe('completed multi-step history turn (hydrate pipeline)', () => {
  it('renders exactly one process fold and zero orphan thinking rows', () => {
    const { projected, messages } = projectedMultiStep();
    expect(projected.messages.filter((message) => message.interim)).toHaveLength(6);
    const { container } = render(<MessageRows {...base} language="zh" messages={messages} />);
    const folds = container.querySelectorAll('[data-oria-core-process-block]');
    expect(folds).toHaveLength(1);
    const fold = folds[0]!;
    expect(fold.querySelector('[data-process-title]')?.textContent).toBe('已执行 6s · 6 步操作');
    const thinkingBlocks = [...container.querySelectorAll('[data-thinking-block]')];
    expect(thinkingBlocks).toHaveLength(6);
    expect(thinkingBlocks.every((node) => fold.contains(node))).toBe(true);
    // Only the user prompt and the final answer remain as top-level rows.
    expect(
      [...container.querySelectorAll('[data-message-id]')].map((node) =>
        node.getAttribute('data-message-id')
      )
    ).toEqual(['history-s-row-1', 'history-s-row-8']);
    expect(fold.contains(screen.getByText('Final answer'))).toBe(false);
  });

  it('keeps exact thinking → narration → tool chronology inside the expanded fold', () => {
    const { messages } = projectedMultiStep();
    const { container } = render(<MessageRows {...base} messages={messages} />);
    const fold = container.querySelector<HTMLDetailsElement>('[data-oria-core-process-block]')!;
    fireEvent.click(fold.querySelector('summary')!);
    expect(
      [...fold.querySelectorAll('[data-segment-kind]')].map((node) =>
        node.getAttribute('data-segment-kind')
      )
    ).toEqual([
      'thinking',
      'tools',
      'thinking',
      'tools',
      'thinking',
      'text',
      'tools',
      'thinking',
      'tools',
      'thinking',
      'tools',
      'thinking',
      'tools',
    ]);
    expect(
      [...fold.querySelectorAll('[data-thinking-body]')].map((node) => node.textContent)
    ).toEqual([1, 2, 3, 4, 5, 6].map((step) => `Plan step ${step}`));
    expect(fold.textContent).toContain('Intermediate narration');
  });

  it('suppresses absorbed history interims while the next turn streams live', () => {
    const { messages } = projectedMultiStep();
    const { container } = render(
      <MessageRows
        {...base}
        messages={[
          ...messages,
          { id: 'u2', role: 'user', content: 'Next question', timestamp: new Date(0) },
          {
            id: 'live-interim',
            role: 'assistant',
            content: 'Live sealed note',
            interim: true,
            timestamp: new Date(0),
          },
        ]}
        isResponding
        isStreaming
        streamingText="working…"
        liveTurnSegments={[
          { id: 'live-th', kind: 'thinking', text: 'Checking next', running: true },
          { id: 'live-to', kind: 'tools', toolIds: ['live-tool'] },
        ]}
        runBlocks={[
          { id: 'live-tool', kind: 'tool', title: 'read', toolName: 'read', status: 'running' },
        ]}
      />
    );
    // Prior completed turn keeps its single fold; no orphan rows above the live tail.
    expect(container.querySelectorAll('[data-oria-core-process-block]')).toHaveLength(1);
    expect(container.querySelector('[data-message-id="history-s-row-2"]')).toBeNull();
    expect(container.querySelector('[data-message-id="live-interim"]')).toBeNull();
    const live = container.querySelector('[data-live-assistant-turn]')!;
    expect(live.querySelectorAll('[data-thinking-status="running"]')).toHaveLength(1);
    const fold = container.querySelector('[data-oria-core-process-block]')!;
    const outside = [...container.querySelectorAll('[data-thinking-block]')].filter(
      (node) => !fold.contains(node)
    );
    expect(outside).toHaveLength(1);
    expect(live.contains(outside[0]!)).toBe(true);
  });

  it('keeps interim rows renderable when no final timeline owns their turn', () => {
    const { container } = render(
      <MessageRows
        {...base}
        messages={[
          user,
          {
            id: 'no-owner',
            role: 'assistant',
            content: '',
            interim: true,
            timestamp: new Date(0),
            thinking: { text: 'unabsorbed' },
          },
        ]}
      />
    );
    expect(container.querySelector('[data-message-id="no-owner"]')).not.toBeNull();
    expect(container.querySelectorAll('[data-thinking-block]')).toHaveLength(1);
  });
});
