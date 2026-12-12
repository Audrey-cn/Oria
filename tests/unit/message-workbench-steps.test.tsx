import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkbenchStepsCard } from '../../src/modules/chat-shell/components/WorkbenchStepsCard';
import { MessageRows } from '../../src/modules/chat-shell/components/MessageRows';
import { resolveWorkbenchSteps } from '../../src/modules/chat-shell/model/workbenchSteps';
import {
  projectOriaCoreHistory,
  projectOriaCoreProductMessages,
} from '../../src/modules/oria-shell/model/projectOriaCoreProductShell';
import type { ChatMessage } from '../../src/entities/session';
import type { RunBlock } from '../../src/entities/run';

vi.mock('../../src/modules/chat-shell/components/MarkdownRenderer', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../src/modules/chat-shell/components/MarkdownRenderer')
  >()),
  MarkdownRenderer: ({ content }: { content: string }) => <p>{content}</p>,
}));
vi.mock('../../src/modules/chat-shell/components/StreamingText', () => ({
  StreamingText: ({ text }: { text: string }) => <p>{text}</p>,
}));
vi.mock('../../src/modules/chat-shell/components/OutputArtifacts', () => ({
  OutputArtifacts: () => null,
  extractOutputArtifacts: () => [],
}));
afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

const pending = [
  { id: 'read', description: 'Read source', completed: true },
  { id: 'fix', description: 'Implement change', completed: false, inProgress: true },
  { id: 'test', description: 'Verify behavior', completed: false },
];
const user: ChatMessage = { id: 'u1', role: 'user', content: 'Fix this', timestamp: new Date(0) };
const planBlock: RunBlock = {
  id: 'plan',
  kind: 'plan',
  title: 'Plan',
  status: 'running',
  steps: pending,
};
function rows(messages: ChatMessage[], blocks: RunBlock[], isResponding = false) {
  return (
    <MessageRows
      sessionId="steps"
      messages={messages}
      runBlocks={blocks}
      isResponding={isResponding}
      isStreaming={isResponding}
      streamingText="Working"
      language="en"
      oriaCoreTurnPresentation
      expandedItemState={{}}
      highlightedMessageId=""
      windowingEnabled={false}
      windowedRows={[]}
      totalHeight={0}
      copy={{ sourceNewccNative: '', sourceFallback: '', sourcePreview: '' }}
      onAssignMessageNode={() => undefined}
    />
  );
}

describe('WorkbenchStepsCard', () => {
  it('renders live statuses, compact progress, and accessible smooth collapse', () => {
    const { container } = render(
      <WorkbenchStepsCard
        steps={[
          ...pending,
          { id: 'fail', description: 'Failed action', completed: false, failed: true },
          { id: 'skip', description: 'Optional action', completed: false, skipped: true },
        ]}
        language="en"
        isLive
        elapsedSeconds={65}
      />
    );
    expect(screen.getByText('1/5')).toBeTruthy();
    expect(
      [...container.querySelectorAll('[data-workbench-step-status]')].map((row) =>
        row.getAttribute('data-workbench-step-status')
      )
    ).toEqual(['done', 'running', 'pending', 'failed', 'skipped']);
    const toggle = screen.getByRole('button', { name: /Implement change.*1\/5/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(
      document.getElementById(toggle.getAttribute('aria-controls')!)?.getAttribute('aria-hidden')
    ).toBe('true');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  });

  it('auto-collapses at completion and can reopen to inspect the individual steps', () => {
    const finished = pending.map((step) => ({ ...step, inProgress: false, completed: true }));
    const app = render(<WorkbenchStepsCard steps={pending} language="en" />);
    expect(screen.getAllByRole('listitem')).toHaveLength(pending.length);
    app.rerender(<WorkbenchStepsCard steps={finished} language="en" />);
    const toggle = screen.getByRole('button', { name: /Completed/ });
    expect(toggle.closest('.ncc-proposal-receipt')).toBeTruthy();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('list')).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getAllByRole('listitem')).toHaveLength(pending.length);
  });

  it('stays completely absent without steps', () => {
    const { container } = render(<WorkbenchStepsCard steps={[]} language="en" />);
    expect(container.innerHTML).toBe('');
  });

  it('updates from a live run block to a persisted completed turn and stays outside the process fold', () => {
    const { container, rerender } = render(rows([user], [planBlock], true));
    expect(container.querySelectorAll('[data-workbench-steps-card]')).toHaveLength(1);
    expect(screen.getByText('1/3')).toBeTruthy();
    const completed = pending.map((step) => ({ ...step, completed: true, inProgress: false }));
    const final: ChatMessage = {
      id: 'a1',
      role: 'assistant',
      content: 'Done',
      timestamp: new Date(1),
      runBlocks: [{ ...planBlock, status: 'complete', steps: completed }],
      turnSegments: [
        { id: 'tools', kind: 'tools', toolIds: ['plan'] },
        { id: 'text', kind: 'text', text: 'Done' },
      ],
    };
    rerender(rows([user, final], []));
    expect(screen.getByText('3/3')).toBeTruthy();
    expect(
      container
        .querySelector('[data-workbench-steps-card]')
        ?.closest('[data-oria-core-turn-process]')
    ).toBeNull();
    rerender(rows([user, final, { ...user, id: 'u2' }], [], true));
    expect(container.querySelectorAll('[data-workbench-steps-card]')).toHaveLength(1);
    expect(screen.getByText('3/3')).toBeTruthy();
  });

  it('anchors an earlier planSteps snapshot once on the final assistant row', () => {
    const { container } = render(
      rows(
        [
          user,
          {
            id: 'plan-message',
            role: 'assistant',
            content: 'A plan',
            planSteps: pending,
            timestamp: new Date(1),
          },
          { id: 'answer', role: 'assistant', content: 'Result', timestamp: new Date(2) },
        ],
        []
      )
    );
    expect(container.querySelectorAll('[data-workbench-steps-card]')).toHaveLength(1);
    expect(
      within(container.querySelector('[data-message-id="answer"]') as HTMLElement).getByText('1/3')
    ).toBeTruthy();
    expect(container.querySelector('[data-plan-steps-state]')).toBeNull();
  });

  it('reconstructs todo tool updates after reopening history without live state', () => {
    const todos = [
      { content: 'Inspect', status: 'completed' },
      { content: 'Ship', status: 'skipped' },
    ];
    const history = projectOriaCoreHistory(
      [
        { role: 'user', content: 'Work', rowId: 1 },
        { role: 'assistant', content: 'Planning', rowId: 2 },
        {
          role: 'tool',
          toolName: 'todo',
          tool_call_id: 'todo1',
          args: { todos },
          result: { todos },
          content: JSON.stringify({ todos }),
        },
        { role: 'assistant', content: 'Finished', rowId: 4 },
      ],
      'steps'
    );
    const messages = projectOriaCoreProductMessages(history.messages, new Date(0));
    const { container } = render(rows(messages, []));
    const card = container.querySelector('[data-workbench-steps-card]') as HTMLElement;
    expect(card).toBeTruthy();
    expect(within(card).getByText('Inspect')).toBeTruthy();
    expect(within(card).getByText('1/2')).toBeTruthy();
    expect(card.querySelector('[data-workbench-step-status="skipped"]')).toBeTruthy();
  });

  it('uses the latest successful todo snapshot and preserves state when a later update fails', () => {
    expect(
      resolveWorkbenchSteps(pending, [
        {
          id: 'todo',
          kind: 'tool',
          toolName: 'TodoWrite',
          title: 'Write todos',
          status: 'complete',
          input: { todos: [{ content: 'Latest', status: 'in_progress' }] },
        },
        {
          id: 'failed',
          kind: 'tool',
          toolName: 'todo',
          title: 'todo',
          status: 'error',
          input: { todos: [{ content: 'Rejected', status: 'completed' }] },
        },
      ])
    ).toMatchObject([{ description: 'Latest', inProgress: true, completed: false }]);
  });

  it('does not copy an earlier checklist onto a later turn with no steps after history hydration', () => {
    const first: ChatMessage = {
      id: 'first',
      role: 'assistant',
      content: 'First result',
      timestamp: new Date(1),
      runBlocks: [planBlock],
    };
    const final: ChatMessage = {
      id: 'second',
      role: 'assistant',
      content: 'Hello',
      timestamp: new Date(3),
    };
    const { container } = render(rows([user, first, { ...user, id: 'u2' }, final], [planBlock]));
    expect(container.querySelectorAll('[data-workbench-steps-card]')).toHaveLength(1);
    expect(
      container.querySelector('[data-message-id="second"] [data-workbench-steps-card]')
    ).toBeNull();
  });
});
