import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MessageBubble } from '../../src/modules/chat-shell/components/MessageBubble';
import { MessageList } from '../../src/modules/chat-shell/components/MessageList';
import { OriaCoreConversationMessageList } from '../../src/modules/oria-shell/components/OriaCoreConversationMessageList';
import type { ChatMessage } from '../../src/entities/session';

const firstContext =
  '<oria-bot-delegation-context>\n{"version":1,"bots":[{"slug":"alpha"}]}\n</oria-bot-delegation-context>';
const secondContext =
  '<oria-bot-delegation-context>\ninternal routing\nsecond line\n</oria-bot-delegation-context>';

function message(content: string, role: ChatMessage['role'] = 'user'): ChatMessage {
  return Object.freeze({ id: 'message-1', role, content, timestamp: new Date(0) });
}

afterEach(cleanup);

describe('user message display', () => {
  it('hides every multiline delegation block while preserving literal user formatting and input', () => {
    const original = message(
      `  **Read** this\n    keep indentation\n\n${firstContext}\n\n${secondContext}`
    );
    const before = original.content;
    const { container } = render(<MessageBubble message={original} language="en" />);
    const bubble = container.querySelector('[data-task-canvas-turn="user"] .whitespace-pre-wrap');

    expect(bubble?.textContent).toBe('  **Read** this\n    keep indentation');
    expect(container.textContent).not.toContain('oria-bot-delegation-context');
    expect(container.textContent).not.toContain('internal routing');
    expect(original.content).toBe(before);
  });

  it.each([
    ['en', '(no content)'],
    ['zh', '（无内容）'],
  ] as const)('uses a clean %s fallback for metadata-only user content', (language, fallback) => {
    const { container } = render(
      <MessageBubble message={message(`${firstContext}\n\n${secondContext}`)} language={language} />
    );
    const bubble = container.querySelector('[data-task-canvas-turn="user"] .whitespace-pre-wrap');
    expect(bubble?.textContent).toBe(fallback);
    expect(container.textContent).not.toContain('oria-bot-delegation-context');
    expect(container.textContent).not.toContain('internal routing');
  });

  it.each(['Workbench', 'Hermes'] as const)(
    'hides user context through the %s message-list surface',
    async (surface) => {
      const original = message(`Visible request\n\n${firstContext}\n\n${secondContext}`);
      const originalContent = original.content;
      const props = {
        sessionId: 'display-only',
        messages: [original],
        isResponding: false,
        isStreaming: false,
        streamingText: '',
        language: 'en' as const,
      };
      const { container } = render(
        <Suspense fallback={null}>
          {surface === 'Workbench' ? (
            <MessageList {...props} />
          ) : (
            <OriaCoreConversationMessageList
              {...props}
              workspaceAvailable={false}
              onReportError={() => undefined}
              onOpenPreview={() => undefined}
              onNavigateWorkspace={() => undefined}
            />
          )}
        </Suspense>
      );
      await waitFor(() => {
        const bubble = container.querySelector(
          '[data-task-canvas-turn="user"] .whitespace-pre-wrap'
        );
        expect(bubble?.textContent).toBe('Visible request');
      });
      expect(container.textContent).not.toContain('oria-bot-delegation-context');
      expect(container.textContent).not.toContain('internal routing');
      expect(original.content).toBe(originalContent);
    }
  );

  it('opens a clean inline editor and resends clean edited text without changing the stored payload', async () => {
    const original = message(
      `Visible request\n\n${firstContext}\n\n<system-reminder>private reminder</system-reminder>\n\n<hermes-system-context>private Hermes context</hermes-system-context>`
    );
    const before = original.content;
    const onEditAndRegenerate = vi.fn();
    const { container } = render(
      <MessageBubble message={original} language="en" onEditAndRegenerate={onEditAndRegenerate} />
    );
    expect(container.textContent).not.toContain('private');
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Visible request');
    fireEvent.change(screen.getByRole('textbox'), {
      target: {
        value: 'Edited request\n\n<system-reminder>pasted internal block</system-reminder>',
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Resend' }));
    expect(onEditAndRegenerate).toHaveBeenCalledWith('message-1', 'Edited request');
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
    expect(original.content).toBe(before);
  });

  it('copies only clean user text', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const original = message(
      `Visible request\n\n${firstContext}\n\n<system-reminder>private reminder</system-reminder>\n\n<hermes-system-context>private Hermes context</hermes-system-context>`
    );
    render(<MessageBubble message={original} language="en" />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('Visible request'));
  });

  it('cancels inline edits and restores the clean original text', () => {
    const onEditAndRegenerate = vi.fn();
    render(
      <MessageBubble
        message={message(`Visible request\n\n${firstContext}`)}
        language="en"
        onEditAndRegenerate={onEditAndRegenerate}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Discard me' } });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText('Visible request')).toBeTruthy();
    expect(onEditAndRegenerate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Visible request');
  });

  it('keeps edited text available when the native resend fails and closes it after a successful retry', async () => {
    let finish!: (accepted: boolean) => void;
    const onEditAndRegenerate = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            finish = resolve;
          })
      )
      .mockResolvedValueOnce(true);
    render(
      <MessageBubble
        message={message('Visible request')}
        language="en"
        onEditAndRegenerate={onEditAndRegenerate}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Edited request' } });
    fireEvent.click(screen.getByRole('button', { name: 'Resend' }));
    expect((screen.getByRole('button', { name: 'Resend' }) as HTMLButtonElement).disabled).toBe(
      true
    );
    finish(false);
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Resend' }) as HTMLButtonElement).disabled).toBe(
        false
      )
    );
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Edited request');
    fireEvent.click(screen.getByRole('button', { name: 'Resend' }));
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
    expect(onEditAndRegenerate).toHaveBeenNthCalledWith(2, 'message-1', 'Edited request');
  });

  it('keeps inline edits when native resend rejects', async () => {
    const onEditAndRegenerate = vi.fn().mockRejectedValue(new Error('Native resend failed'));
    render(
      <MessageBubble
        message={message('Visible request')}
        language="en"
        onEditAndRegenerate={onEditAndRegenerate}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Retry this edit' } });
    fireEvent.click(screen.getByRole('button', { name: 'Resend' }));
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Resend' }) as HTMLButtonElement).disabled).toBe(
        false
      )
    );
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('Retry this edit');
  });

  it('does not resend a metadata-only edit', () => {
    const onEditAndRegenerate = vi.fn();
    render(
      <MessageBubble
        message={message('Visible request')}
        language="en"
        onEditAndRegenerate={onEditAndRegenerate}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: '<hermes-system-context>private context</hermes-system-context>' },
    });
    expect((screen.getByRole('button', { name: 'Resend' }) as HTMLButtonElement).disabled).toBe(
      true
    );
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter', ctrlKey: true });
    expect(onEditAndRegenerate).not.toHaveBeenCalled();
  });

  it('places user actions below and outside the bubble and reveals them on hover or keyboard focus', () => {
    const { container } = render(
      <MessageBubble
        message={message('Visible request')}
        language="en"
        onEditAndRegenerate={() => undefined}
      />
    );
    const bubble = container.querySelector('.task-canvas-user-turn')!;
    const toolbar = screen.getByRole('button', { name: 'Edit' }).parentElement!;
    expect(bubble.contains(toolbar)).toBe(false);
    expect(bubble.compareDocumentPosition(toolbar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(toolbar.classList.contains('opacity-0')).toBe(true);
    expect(toolbar.classList.contains('group-hover:opacity-100')).toBe(true);
    expect(toolbar.classList.contains('group-focus-within:opacity-100')).toBe(true);
  });

  it('preserves assistant documentation that quotes delegation context tags', () => {
    const content = `Example:\n\n\`\`\`xml\n${secondContext}\n<system-reminder>Documented reminder</system-reminder>\n<hermes-system-context>Documented context</hermes-system-context>\n\`\`\``;
    const original = message(content, 'assistant');
    const { container } = render(<MessageBubble message={original} language="en" />);
    expect(container.textContent).toContain('<oria-bot-delegation-context>');
    expect(container.textContent).toContain('internal routing');
    expect(container.textContent).toContain('second line');
    expect(container.textContent).toContain('</oria-bot-delegation-context>');
    expect(container.textContent).toContain(
      '<system-reminder>Documented reminder</system-reminder>'
    );
    expect(container.textContent).toContain(
      '<hermes-system-context>Documented context</hermes-system-context>'
    );
    expect(original.content).toBe(content);
  });

  it('hides legacy newcc-bot-delegation-context blocks and truncated previews from historical messages', () => {
    const legacyBlock =
      '<newcc-bot-delegation-context>\n{"version":1,"rules":["dual identity"]}\n</newcc-bot-delegation-context>';
    const original = message(`Approved plan A\n\n${legacyBlock}`);
    const { container } = render(<MessageBubble message={original} language="zh" />);
    const bubble = container.querySelector('[data-task-canvas-turn="user"] .whitespace-pre-wrap');

    expect(bubble?.textContent).toBe('Approved plan A');
    expect(container.textContent).not.toContain('newcc-bot-delegation-context');
    expect(container.textContent).not.toContain('dual identity');

    cleanup();
    const truncated = message('Historical preview\n\n<newcc-bot-delegat…');
    const { container: previewContainer } = render(
      <MessageBubble message={truncated} language="zh" />
    );
    const previewBubble = previewContainer.querySelector(
      '[data-task-canvas-turn="user"] .whitespace-pre-wrap'
    );
    expect(previewBubble?.textContent).toBe('Historical preview');
    expect(previewContainer.textContent).not.toContain('newcc-bot');
  });
});
