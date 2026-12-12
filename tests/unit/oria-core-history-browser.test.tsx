import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { HistoryBrowser } from '../../src/modules/oria-shell/components/HistoryBrowser';

afterEach(cleanup);

it.each([
  ['en', 'Conversation history'],
  ['zh', '会话历史'],
])('opens the %s modal when mounted for a sidebar selection', async (language, title) => {
  const readTimeline = vi.fn().mockResolvedValue({ entries: [], nextCursor: null });
  const onClose = vi.fn();
  render(
    <HistoryBrowser
      sessionId="session-selected"
      language={language}
      readTimeline={readTimeline}
      readAnchor={vi.fn()}
      onClose={onClose}
    />
  );
  const dialog = await screen.findByRole('dialog', { name: title });
  expect(screen.queryByRole('button', { name: title })).toBeNull();
  expect(readTimeline).toHaveBeenCalledWith({ sessionId: 'session-selected', afterRowId: 0 });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
  expect(onClose).toHaveBeenCalledOnce();
});

it('retries a failed cursor and shows an overlapping prompt once', async () => {
  const first = { rowId: 7, preview: 'Saved question', timestamp: '2026-11-20T12:00:00Z' };
  const readTimeline = vi
    .fn()
    .mockResolvedValueOnce({ entries: [first], nextCursor: 4 })
    .mockRejectedValueOnce(new Error('sidecar temporarily unavailable'))
    .mockResolvedValueOnce({
      entries: [first, { rowId: 8, preview: 'Another question', timestamp: first.timestamp }],
      nextCursor: null,
    });
  const readAnchor = vi.fn().mockResolvedValue({
    messages: [{ rowId: 8, role: 'user', content: 'Another question' }],
    hasOlder: true,
    hasNewer: false,
  });
  render(
    <HistoryBrowser
      sessionId="session-a"
      onClose={vi.fn()}
      language="en"
      readTimeline={readTimeline}
      readAnchor={readAnchor}
    />
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Load more prompts' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  const another = await screen.findByRole('button', { name: 'Another question' });
  expect(screen.getAllByRole('button', { name: 'Saved question' })).toHaveLength(1);
  expect(readTimeline.mock.calls.map(([request]) => request)).toEqual([
    { sessionId: 'session-a', afterRowId: 0 },
    { sessionId: 'session-a', afterRowId: 4 },
    { sessionId: 'session-a', afterRowId: 4 },
  ]);
  fireEvent.click(another);
  expect(await screen.findByRole('button', { name: 'Back to prompts' })).toBeTruthy();
  expect(readAnchor).toHaveBeenCalledWith({ sessionId: 'session-a', rowId: 8 });
  expect(screen.getByText('This preview shows one page of the conversation.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Back to prompts' }));
  expect(screen.getByRole('button', { name: 'Another question' })).toBeTruthy();
});

it('hides user delegation context in history previews without changing the history page', async () => {
  const context = '<oria-bot-delegation-context>\nprivate routing\n</oria-bot-delegation-context>';
  const page = {
    messages: [
      { rowId: 10, role: 'user', content: `Visible question\n\n${context}` },
      { rowId: 11, role: 'assistant', content: context },
      { rowId: 12, role: 'user', content: context },
    ],
    hasOlder: false,
    hasNewer: false,
  };
  const original = structuredClone(page);
  render(
    <HistoryBrowser
      sessionId="session-context"
      onClose={vi.fn()}
      language="en"
      readTimeline={vi.fn().mockResolvedValue({
        entries: [{ rowId: 10, preview: 'Visible question', timestamp: '2026-11-29T12:00:00Z' }],
        nextCursor: null,
      })}
      readAnchor={vi.fn().mockResolvedValue(page)}
    />
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Visible question' }));
  await screen.findByRole('button', { name: 'Back to prompts' });
  const preview = document.querySelector('[data-oria-core-history-preview]')!;
  const messages = preview.querySelectorAll('article p');
  expect(messages[0].textContent).toBe('Visible question');
  expect(messages[1].textContent).toBe(context);
  expect(messages[2].textContent).toBe('(no content)');
  expect(page).toEqual(original);
});

it('hides truncated delegation context from timeline prompt previews', async () => {
  const entries = [
    {
      rowId: 20,
      preview: 'Visible prompt <oria-bot-delegation-context> private routing',
      timestamp: '2026-11-29T12:00:00Z',
    },
    {
      rowId: 21,
      preview: '<oria-bot-delegation-context> private routing',
      timestamp: '2026-11-29T12:00:00Z',
    },
  ];
  const original = structuredClone(entries);
  render(
    <HistoryBrowser
      sessionId="session-timeline-context"
      onClose={vi.fn()}
      language="en"
      readTimeline={vi.fn().mockResolvedValue({ entries, nextCursor: null })}
      readAnchor={vi.fn()}
    />
  );
  expect(await screen.findByRole('button', { name: 'Visible prompt' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '(no content)' })).toBeTruthy();
  expect(screen.queryByText(/private routing/)).toBeNull();
  expect(entries).toEqual(original);
});

it('renders compact attachment and assistant previews while preserving literal XML examples', async () => {
  const user = 'What do you see in this image?\n\n[Image attached at: /cache/images/oria-1.png]';
  const example = '```xml\n<think>Example</think>\n```';
  const assistant =
    'MEDIA:/tmp/private.png\n<think>Private reasoning</think>\nAnswer\n' +
    example +
    '\n\n```oria-proposal\n{"private":"payload"}\n```\n\n::preview{file="/tmp/demo.html"}\nNO_REPLY';
  render(
    <HistoryBrowser
      sessionId="session-attachments"
      onClose={vi.fn()}
      language="en"
      readTimeline={vi
        .fn()
        .mockResolvedValue({ entries: [{ rowId: 1, preview: user }], nextCursor: null })}
      readAnchor={vi.fn().mockResolvedValue({
        messages: [
          { role: 'user', content: user },
          { role: 'assistant', content: assistant },
        ],
        hasOlder: false,
        hasNewer: false,
      })}
    />
  );
  fireEvent.click(await screen.findByRole('button', { name: '📎 Screenshot' }));
  await screen.findByRole('button', { name: 'Back to prompts' });
  const messages = document.querySelectorAll('[data-oria-core-history-preview] article p');
  expect(messages[0].textContent).toBe('📎 Screenshot');
  expect(messages[1].textContent).toBe(`Answer\n${example}\n\n[Proposal]\n\n[Interactive card]`);
});
