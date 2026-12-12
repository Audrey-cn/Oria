import { cleanup, render, renderHook } from '@testing-library/react';
import { cloneElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '../../src/entities/session';
import {
  MessageRows,
  computeSuppressedOriaCoreMessageIds,
} from '../../src/modules/chat-shell/components/MessageRows';
import { useMessageWindowing } from '../../src/modules/chat-shell/components/useMessageWindowing';
import { MessageList } from '../../src/modules/chat-shell/components/MessageList';
import {
  projectOriaCoreHistory,
  projectOriaCoreProductMessages,
} from '../../src/modules/oria-shell/model/projectOriaCoreProductShell';
import type { OriaCoreHistoryMessageView } from '../../src/modules/oria-shell/model/types';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const user: ChatMessage = {
  id: 'user',
  role: 'user',
  content: 'Please finish the report',
  timestamp: new Date(0),
};
const answer: ChatMessage = {
  id: 'answer',
  role: 'assistant',
  content: 'The report is ready.',
  timestamp: new Date(0),
};
const callback = (
  content: string,
  metadata: { displayKind?: string; display_kind?: string } = {}
): ChatMessage => ({ ...user, id: 'callback', content, ...metadata });

function rows(messages: ChatMessage[], oriaCoreTurnPresentation = true) {
  return (
    <MessageRows
      sessionId="workbench"
      messages={messages}
      oriaCoreTurnPresentation={oriaCoreTurnPresentation}
      isResponding={false}
      isStreaming={false}
      streamingText=""
      language="en"
      runBlocks={[]}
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

describe('Workbench internal Hermes callbacks', () => {
  it.each([
    callback('[ASYNC DELEGATION BATCH COMPLETE — deleg_42660108]'),
    callback('[ASYNC DELEGATION TASK FAILED — deleg_42660108]'),
    callback('[ASYNC DELEGATION COMPLETE — deleg_42660108]'),
    callback('[Background process proc_42 heartbeat #7 — still running]'),
    callback('  [IMPORTANT: Background process 42 completed]\nExit code: 0'),
    callback('[BACKGROUND TASK COMPLETE — task_1]'),
    callback('[BACKGROUND PROCESS COMPLETE — process_1]'),
    callback('[DELEGATION RESULT — deleg_1]'),
    callback('[DELEGATION COMPLETE — deleg_1]'),
    callback('[MESSAGE_AGENT REPLY — agent_1]'),
    callback(' \n[async delegation batch complete — deleg_42660108]'),
    callback('Opaque completion receipt', { display_kind: 'async_delegation_complete' }),
    callback('Opaque process receipt', { display_kind: 'process_complete' }),
    callback('Opaque internal receipt', { displayKind: 'internal:callback' }),
    callback('Opaque callback receipt', { display_kind: 'async_callback:complete' }),
  ])('does not render a user bubble for $content', (internal) => {
    const { container } = render(rows([user, internal, answer]));

    expect(container.querySelector('[data-message-id="callback"]')).toBeNull();
    expect(container.querySelectorAll('[data-task-canvas-turn="user"]')).toHaveLength(1);
    expect(container.querySelector('[data-message-id="user"]')).toBeTruthy();
    expect(container.querySelector('[data-message-id="answer"]')).toBeTruthy();
  });

  it.each([
    'Please explain [ASYNC DELEGATION BATCH COMPLETE — deleg_42660108]',
    '[ASYNC DELEGATION BATCH COMPLETED] is a title I wrote',
    '[IMPORTANT: Background processor] is a topic',
    '[ASYNC DELEGATION TASK FAILURE] needs a better label',
  ])('preserves authored user content: %s', (content) => {
    const { container } = render(rows([callback(content)]));

    expect(container.querySelector('[data-message-id="callback"]')).toBeTruthy();
    expect(container.querySelector('[data-task-canvas-turn="user"]')?.textContent).toContain(
      content
    );
  });

  it('preserves assistant documentation quoting a callback envelope', () => {
    const { container } = render(
      rows([{ ...answer, content: '[ASYNC DELEGATION BATCH COMPLETE — deleg_42660108]' }])
    );
    expect(container.querySelector('[data-message-id="answer"]')).toBeTruthy();
  });

  it.each(['async_delegation_completed', 'process_completed', 'internality', 'callbackish'])(
    'preserves user messages with unrelated display kind %s',
    (display_kind) => {
      const { container } = render(rows([callback('A genuine request', { display_kind })]));
      expect(container.querySelector('[data-message-id="callback"]')).toBeTruthy();
    }
  );

  it('excludes internal callbacks from user message navigation', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      const left = this.hasAttribute('data-message-list-content') ? 220 : 0;
      return { left, top: 0, right: left + 800, bottom: 800, width: 800, height: 800 } as DOMRect;
    });
    const { container } = render(
      <MessageList
        sessionId="workbench"
        messages={[user, callback('[ASYNC DELEGATION BATCH COMPLETE — deleg_42660108]'), answer]}
        isResponding={false}
        isStreaming={false}
        streamingText=""
        language="en"
        showUserMessageNavigationRail
      />
    );

    expect(
      container.querySelectorAll('[data-thread-user-message-navigation-item-id]')
    ).toHaveLength(1);
    expect(
      container.querySelector('[data-thread-user-message-navigation-item-id="callback"]')
    ).toBeNull();
  });

  it('also suppresses callback rows without Hermes timeline presentation', () => {
    const { container } = render(
      rows([user, callback('[ASYNC DELEGATION BATCH COMPLETE — deleg_42660108]')], false)
    );
    expect(container.querySelector('[data-message-id="callback"]')).toBeNull();
  });

  it.each([true, false])('allocates no callback height or gap with windowing=%s', (enabled) => {
    const messages = [
      callback('[ASYNC DELEGATION BATCH COMPLETE — deleg_42660108]'),
      user,
      { ...callback('Opaque receipt', { display_kind: 'async_delegation_complete' }), id: 'mid' },
      answer,
      { ...callback('[IMPORTANT: Background process finished]'), id: 'trailing' },
    ];
    const { result } = renderHook(() =>
      useMessageWindowing({
        enabled,
        measurementVersion: 0,
        messages,
        rowHeights: { user: 100, answer: 70, callback: 500, mid: 500, trailing: 500 },
        scrollTop: 0,
        viewportHeight: 600,
        suppressedMessageIds: computeSuppressedOriaCoreMessageIds(messages, true, false),
      })
    );

    expect(result.current.totalHeight).toBe(194);
    expect(result.current.getOffsetForMessage('user')).toBe(0);
    expect(result.current.getOffsetForMessage('answer')).toBe(124);
    const { container } = render(
      cloneElement(rows(messages), {
        windowingEnabled: enabled,
        windowedRows: result.current.rows,
        totalHeight: result.current.totalHeight,
      })
    );
    expect(container.querySelectorAll('[data-message-id]')).toHaveLength(2);
    if (enabled) {
      expect(result.current.rows.map((row) => row.message.id)).toEqual(['user', 'answer']);
      expect(
        (container.querySelector('[data-message-windowing="true"]') as HTMLElement).style.height
      ).toBe('194px');
      expect(
        (container.querySelector('[data-message-id="answer"]')?.parentElement as HTMLElement).style
          .transform
      ).toBe('translateY(124px)');
    }
  });

  it('allocates zero height for a transcript containing only internal callbacks', () => {
    const messages = [callback('[ASYNC DELEGATION BATCH COMPLETE — deleg_42660108]')];
    const { result } = renderHook(() =>
      useMessageWindowing({
        enabled: true,
        measurementVersion: 0,
        messages,
        rowHeights: { callback: 500 },
        scrollTop: 0,
        viewportHeight: 600,
        suppressedMessageIds: computeSuppressedOriaCoreMessageIds(messages, false, false),
      })
    );
    expect(result.current.rows).toEqual([]);
    expect(result.current.totalHeight).toBe(0);
  });

  it('suppresses internal callbacks passed through live product projection', () => {
    const messages = projectOriaCoreProductMessages(
      [
        { id: user.id, role: 'user', content: user.content },
        {
          id: 'callback',
          role: 'user',
          content: '[ASYNC DELEGATION TASK FAILED — deleg_42660108]',
        },
        { id: answer.id, role: 'assistant', content: answer.content },
      ],
      new Date(0)
    );
    expect(messages.map((message) => message.id)).toEqual(['user', 'answer']);
  });

  it('suppresses callbacks in multipart history content', () => {
    const projected = projectOriaCoreHistory([
      {
        role: 'user',
        content: [{ type: 'text', text: '[ASYNC DELEGATION BATCH COMPLETE — deleg_42660108]' }],
      },
    ]);
    expect(projected.messages).toEqual([]);
  });

  it.each(['async_delegation_complete', 'process_complete'])(
    'suppresses %s history before metadata is lost in product normalization',
    (display_kind) => {
      const history: OriaCoreHistoryMessageView[] = [
        { rowId: 1, role: 'user', content: user.content },
        { rowId: 2, role: 'user', content: 'Opaque receipt', display_kind },
        { rowId: 3, role: 'assistant', content: answer.content },
      ];
      const projected = projectOriaCoreHistory(history, 'workbench');
      const messages = projectOriaCoreProductMessages(projected.messages, new Date(0));
      const { container } = render(rows(messages));

      expect(container.querySelectorAll('[data-task-canvas-turn="user"]')).toHaveLength(1);
      expect(container.textContent).not.toContain('Opaque receipt');
      expect(messages.map((message) => message.oriaCoreRowId)).toEqual([1, 3]);
    }
  );

  it('does not split a completed tool timeline at an internal callback', () => {
    const projected = projectOriaCoreHistory([
      { rowId: 1, role: 'user', content: user.content },
      { rowId: 2, role: 'assistant', content: 'I am checking the report.' },
      { rowId: 3, role: 'tool', content: 'done', tool_call_id: 'tool-1', toolName: 'read_file' },
      { rowId: 4, role: 'user', content: '[ASYNC DELEGATION BATCH COMPLETE — deleg_42660108]' },
      { rowId: 5, role: 'assistant', content: answer.content },
    ]);

    expect(projected.messages.map((message) => message.rowId)).toEqual([1, 2, 5]);
    expect(projected.messages.at(-1)?.turnSegments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'text',
          messageId: 'history-history-row-2',
          interim: true,
        }),
        expect.objectContaining({ kind: 'tools', toolIds: ['tool-1'] }),
      ])
    );
  });
});
