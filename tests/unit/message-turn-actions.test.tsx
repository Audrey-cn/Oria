import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MessageRows } from '../../src/modules/chat-shell/components/MessageRows';
import type { ChatMessage } from '../../src/entities/session';
import {
  projectOriaCoreHistory,
  projectOriaCoreProductMessages,
} from '../../src/modules/oria-shell/model/projectOriaCoreProductShell';
import type { OriaCoreHistoryMessageView } from '../../src/modules/oria-shell/model/types';

afterEach(cleanup);

const message = (id: string, role: ChatMessage['role'], content: string): ChatMessage => ({
  id,
  role,
  content,
  timestamp: new Date(0),
});
const props = {
  sessionId: 'actions',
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
};
const chain = [
  message('user-1', 'user', 'Question'),
  message('assistant-1', 'assistant', 'First segment'),
  {
    ...message('tool-1', 'assistant', ''),
    toolCall: {
      toolName: 'read_file',
      status: 'complete' as const,
      input: { path: 'README.md' },
      result: 'File contents',
    },
  },
  message('assistant-2', 'assistant', 'Final answer'),
];
const assistantRow = (container: HTMLElement, id: string) =>
  within(container.querySelector(`[data-message-id="${id}"]`)! as HTMLElement);

describe('assistant turn actions', () => {
  it('keeps the Hermes final timestamp in the same horizontal row as Branch and Copy', () => {
    const { container } = render(
      <MessageRows
        {...props}
        messages={chain}
        oriaCoreTurnPresentation
        onBranchToNewChat={() => undefined}
      />
    );
    const finalRow = container.querySelector('[data-message-id="assistant-2"]')!;
    const actions = finalRow.querySelector('[data-message-actions="assistant"]')!;
    const timestamp = actions.querySelector('[data-message-timestamp]');

    expect(timestamp).not.toBeNull();
    expect(timestamp!.parentElement).toBe(actions);
    expect(within(actions as HTMLElement).getByRole('button', { name: 'Copy' }).parentElement).toBe(
      actions
    );
    expect(
      within(actions as HTMLElement).getByRole('button', { name: 'Branch to new chat' })
        .parentElement
    ).toBe(actions);
    expect(actions.classList.contains('flex')).toBe(true);
    expect(actions.classList.contains('items-center')).toBe(true);
    expect(finalRow.querySelector('[data-turn-timestamp]')).toBeNull();
    expect(
      container.querySelector('[data-message-id="assistant-1"] [data-message-timestamp]')
    ).toBeNull();
  });

  it('keeps the regular user timestamp beside its edit and copy controls', () => {
    const { container } = render(
      <MessageRows {...props} messages={chain} onEditAndRegenerate={() => undefined} />
    );
    const actions = container.querySelector(
      '[data-message-id="user-1"] [data-message-actions="user"]'
    )!;
    expect(actions.querySelector('[data-message-timestamp]')).not.toBeNull();
    expect(within(actions as HTMLElement).getByRole('button', { name: 'Edit' })).toBeTruthy();
    expect(within(actions as HTMLElement).getByRole('button', { name: 'Copy' })).toBeTruthy();
  });

  it('keeps the reopened plain latest answer and its actions after an earlier process-bearing turn', () => {
    const history: OriaCoreHistoryMessageView[] = [
      { rowId: 1, role: 'user', content: 'Inspect a file' },
      { rowId: 2, role: 'assistant', content: 'Inspecting now', reasoning: 'Read the file first' },
      { rowId: 3, role: 'tool', toolId: 'read-1', toolName: 'read_file', content: 'File contents' },
      { rowId: 4, role: 'assistant', content: 'Earlier final answer' },
      { rowId: 5, role: 'user', content: 'Next question' },
      { rowId: 6, role: 'assistant', content: 'Plain latest answer' },
    ];
    const projected = projectOriaCoreHistory(history, 'actions');
    const messages = projectOriaCoreProductMessages(projected.messages, new Date(0));
    expect(messages.find((row) => row.oriaCoreRowId === 4)?.turnSegments?.length).toBeGreaterThan(
      0
    );
    expect(messages.at(-1)?.turnSegments).toBeUndefined();
    const onEditAndRegenerate = vi.fn();
    const { container } = render(
      <MessageRows
        {...props}
        messages={messages}
        oriaCoreTurnPresentation
        onEditAndRegenerate={onEditAndRegenerate}
      />
    );
    expect(screen.getByText('Plain latest answer')).toBeTruthy();
    const latest = assistantRow(container, 'history-actions-row-6');
    expect(latest.getByRole('button', { name: 'Copy' })).toBeTruthy();
    expect(latest.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(onEditAndRegenerate).not.toHaveBeenCalled();
    expect(container.querySelector('[data-message-id="history-actions-row-2"]')).toBeNull();
  });

  it('allows inline editing of earlier user turns and hides all edit actions during a response', () => {
    const onEditAndRegenerate = vi.fn();
    const messages = [...chain, message('user-2', 'user', 'Next question')];
    const { container, rerender } = render(
      <MessageRows {...props} messages={messages} onEditAndRegenerate={onEditAndRegenerate} />
    );
    fireEvent.click(
      within(container.querySelector('[data-message-id="user-1"]')! as HTMLElement).getByRole(
        'button',
        { name: 'Edit' }
      )
    );
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Question');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    rerender(
      <MessageRows
        {...props}
        messages={messages}
        isResponding
        onEditAndRegenerate={onEditAndRegenerate}
      />
    );
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  });

  it('shows actions only on the final assistant across text and tool messages', () => {
    const onBranchToNewChat = vi.fn();
    const onEditAndRegenerate = vi.fn();
    const { container } = render(
      <MessageRows
        {...props}
        messages={chain}
        onBranchToNewChat={onBranchToNewChat}
        onEditAndRegenerate={onEditAndRegenerate}
      />
    );
    expect(
      assistantRow(container, 'assistant-1').queryByRole('button', { name: 'Copy' })
    ).toBeNull();
    expect(
      assistantRow(container, 'assistant-1').queryByRole('button', { name: 'Branch to new chat' })
    ).toBeNull();
    const final = assistantRow(container, 'assistant-2');
    expect(final.getByRole('button', { name: 'Copy' })).toBeTruthy();
    fireEvent.click(final.getByRole('button', { name: 'Branch to new chat' }));
    expect(onBranchToNewChat).toHaveBeenCalledWith('assistant-2');
    expect(final.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(onEditAndRegenerate).not.toHaveBeenCalled();
  });

  it('omits Retry from every completed assistant footer while retaining Copy', () => {
    const onEditAndRegenerate = vi.fn();
    const user = Object.freeze(
      message(
        'user-2',
        'user',
        'Retry this request\n\n<oria-bot-delegation-context>routing</oria-bot-delegation-context>\n\n<system-reminder>private reminder</system-reminder>\n\n<hermes-system-context>private context</hermes-system-context>'
      )
    );
    const { container } = render(
      <MessageRows
        {...props}
        messages={[
          ...chain,
          user,
          message('assistant-3', 'assistant', 'Never resend this assistant answer'),
        ]}
        onEditAndRegenerate={onEditAndRegenerate}
      />
    );
    expect(
      assistantRow(container, 'assistant-2').queryByRole('button', { name: 'Retry' })
    ).toBeNull();
    const latest = assistantRow(container, 'assistant-3');
    expect(latest.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(latest.getByRole('button', { name: 'Copy' })).toBeTruthy();
    expect(onEditAndRegenerate).not.toHaveBeenCalled();
    expect(user.content).toContain('private context');
  });

  it.each(['tool', 'system'])(
    'does not let a trailing %s history row consume the final assistant actions',
    (role) => {
      const trailingRow = {
        ...message('trailing-row', 'assistant', 'Internal history row'),
        role,
      } as unknown as ChatMessage;
      const { container } = render(
        <MessageRows
          {...props}
          messages={[...chain, trailingRow]}
          onBranchToNewChat={() => undefined}
        />
      );
      expect(
        assistantRow(container, 'assistant-2').getByRole('button', { name: 'Copy' })
      ).toBeTruthy();
      expect(
        assistantRow(container, 'trailing-row').queryByRole('button', { name: 'Copy' })
      ).toBeNull();
    }
  );

  it('keeps one action bar per completed user turn while the newest turn responds', () => {
    const { container } = render(
      <MessageRows
        {...props}
        messages={[
          ...chain,
          message('user-2', 'user', 'Next question'),
          message('assistant-3', 'assistant', 'Working segment'),
        ]}
        isResponding
        isStreaming
        streamingText="Live tail"
        onBranchToNewChat={() => undefined}
      />
    );
    expect(
      assistantRow(container, 'assistant-1').queryByRole('button', { name: 'Copy' })
    ).toBeNull();
    expect(
      assistantRow(container, 'assistant-2').getByRole('button', { name: 'Copy' })
    ).toBeTruthy();
    expect(
      assistantRow(container, 'assistant-3').queryByRole('button', { name: 'Copy' })
    ).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Branch to new chat' })).toHaveLength(1);
  });

  it('hides provisional actions during live continuation and moves them to the sealed final answer', () => {
    const onBranchToNewChat = vi.fn();
    const { container, rerender } = render(
      <MessageRows {...props} messages={chain.slice(0, 2)} onBranchToNewChat={onBranchToNewChat} />
    );
    expect(
      assistantRow(container, 'assistant-1').getByRole('button', { name: 'Copy' })
    ).toBeTruthy();
    rerender(
      <MessageRows
        {...props}
        messages={chain.slice(0, 3)}
        isResponding
        isStreaming
        streamingText="Live continuation"
        onBranchToNewChat={onBranchToNewChat}
      />
    );
    expect(
      assistantRow(container, 'assistant-1').queryByRole('button', { name: 'Copy' })
    ).toBeNull();
    expect(screen.queryByRole('button', { name: 'Branch to new chat' })).toBeNull();
    rerender(<MessageRows {...props} messages={chain} onBranchToNewChat={onBranchToNewChat} />);
    expect(
      assistantRow(container, 'assistant-1').queryByRole('button', { name: 'Copy' })
    ).toBeNull();
    expect(
      assistantRow(container, 'assistant-2').getByRole('button', { name: 'Copy' })
    ).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Branch to new chat' })).toHaveLength(1);
  });

  it('keeps current-turn actions hidden while streaming survives the responding-state handoff', () => {
    const { container } = render(
      <MessageRows
        {...props}
        messages={chain}
        isStreaming
        streamingText="Final streamed tail"
        onBranchToNewChat={() => undefined}
        onEditAndRegenerate={() => undefined}
      />
    );
    expect(
      assistantRow(container, 'assistant-2').queryByRole('button', { name: 'Copy' })
    ).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  });
});
