// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FilePreview } from '../../src/modules/oria-shell/components/FilePreview';
import { COMPOSER_DIAGNOSTIC_EVENT } from '../../src/shared/events/workbenchEvents';

type Props = Parameters<typeof FilePreview>[0];
const target: Props['target'] = {
  kind: 'file',
  source: '/repo/proposal.md',
  label: 'proposal.md',
  path: '/repo/proposal.md',
  previewKind: 'text',
  language: 'markdown',
  content: '# Delivery plan\n\nShip the **smaller** release first.\n\nKeep the rollback path.',
  byteSize: 80,
  truncated: false,
};
function preview(overrides: Partial<Props> = {}) {
  return <FilePreview language="en" target={target} {...overrides} />;
}
function saveComment(context: string, comment: string) {
  fireEvent.click(screen.getByRole('button', { name: `Add comment: ${context}` }));
  const form = screen.getByRole('form', { name: 'Add document comment' });
  expect(within(form).queryByText(context)).toBeNull();
  fireEvent.change(within(form).getByRole('textbox', { name: 'Comment' }), {
    target: { value: comment },
  });
  fireEvent.click(within(form).getByRole('button', { name: 'Save comment' }));
}
afterEach(async () => {
  await act(async () => {});
  cleanup();
  vi.unstubAllGlobals();
});

describe('rendered Markdown paragraph feedback', () => {
  it('anchors heading and paragraph comments and submits their quoted context as one batch', async () => {
    const onSendToAI = vi.fn();
    await act(async () => {
      render(preview({ onSendToAI }));
    });
    expect(screen.getByRole('heading', { name: 'Delivery plan' })).toBeTruthy();
    saveComment('Delivery plan', 'Add a deadline.');
    saveComment('Ship the smaller release first.', 'Explain the scope.');
    fireEvent.click(screen.getByRole('button', { name: 'Submit Feedback (2)' }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /Submit Feedback/ })).toBeNull()
    );
    expect(onSendToAI).toHaveBeenCalledTimes(1);
    expect(onSendToAI.mock.calls[0][0]).toContain('/repo/proposal.md');
    expect(onSendToAI.mock.calls[0][0]).toContain('> Delivery plan');
    expect(onSendToAI.mock.calls[0][0]).toContain('> Ship the smaller release first.');
    expect(onSendToAI.mock.calls[0][0]).toContain('Add a deadline.');
    expect(onSendToAI.mock.calls[0][0]).toContain('Explain the scope.');
  });

  it('clears pending comments without sending and keeps source mode free of comment controls', async () => {
    const onSendToAI = vi.fn();
    await act(async () => {
      render(preview({ onSendToAI }));
    });
    saveComment('Keep the rollback path.', 'Include a command.');
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.queryByRole('button', { name: /Submit Feedback/ })).toBeNull();
    expect(onSendToAI).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Source' }));
    expect(screen.queryByRole('button', { name: /^Add comment:/ })).toBeNull();
  });

  it('anchors list and quote comments independently and lets readers edit and delete them', async () => {
    await act(async () => {
      render(
        preview({ target: { ...target, content: '- Check the logs.\n\n> Report the result.' } })
      );
    });
    saveComment('Check the logs.', 'Name the log file.');
    saveComment('Report the result.', 'Cite the run.');
    const listComment = screen
      .getByText('Name the log file.')
      .closest<HTMLElement>('[data-anchored-comment]')!;
    const quoteComment = screen
      .getByText('Cite the run.')
      .closest<HTMLElement>('[data-anchored-comment]')!;
    expect(listComment.closest('[data-comment-block]')?.firstElementChild?.tagName).toBe('UL');
    expect(quoteComment.previousElementSibling).toBeTruthy();
    fireEvent.click(within(listComment).getByRole('button', { name: 'Edit' }));
    const edit = screen.getByRole('textbox', { name: 'Comment' });
    fireEvent.change(edit, { target: { value: 'Name both log files.' } });
    fireEvent.keyDown(edit, { key: 'Enter', metaKey: true });
    expect(screen.getByText('Name both log files.')).toBeTruthy();
    fireEvent.click(within(quoteComment).getByRole('button', { name: 'Delete' }));
    expect(screen.queryByText('Cite the run.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Submit Feedback (1)' })).toBeTruthy();
  });

  it('keeps pending comments isolated by file and conversation when switching documents', async () => {
    const onSendToAI = vi.fn();
    const { rerender } = render(preview({ sessionId: 's1', onSendToAI }));
    saveComment('Delivery plan', 'First document only.');
    const other = { ...target, source: '/repo/other.md', path: '/repo/other.md' };
    rerender(preview({ sessionId: 's1', target: other, onSendToAI }));
    expect(screen.queryByRole('button', { name: /Submit Feedback/ })).toBeNull();
    saveComment('Delivery plan', 'Second document only.');
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    rerender(preview({ sessionId: 's2', onSendToAI }));
    expect(screen.queryByRole('button', { name: /Submit Feedback/ })).toBeNull();
    rerender(preview({ sessionId: 's1', onSendToAI }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit Feedback (1)' }));
    await waitFor(() => expect(onSendToAI).toHaveBeenCalledTimes(1));
    expect(onSendToAI.mock.calls[0][0]).toContain('First document only.');
    expect(onSendToAI.mock.calls[0][0]).not.toContain('Second document only.');
  });

  it('uses the session-scoped composer bridge and localized controls when no callback is supplied', async () => {
    const received: CustomEvent[] = [];
    const listener = (event: Event) => received.push(event as CustomEvent);
    window.addEventListener(COMPOSER_DIAGNOSTIC_EVENT, listener);
    try {
      render(preview({ language: 'zh', sessionId: 'feedback-session' }));
      fireEvent.click(screen.getByRole('button', { name: '添加批注：Delivery plan' }));
      fireEvent.change(screen.getByRole('textbox', { name: '批注' }), {
        target: { value: '补充时间安排。' },
      });
      fireEvent.click(screen.getByRole('button', { name: '添加批注' }));
      fireEvent.click(screen.getByRole('button', { name: '提交修改意见 (1)' }));
      // The bridge dispatches synchronously, but comments clear after send resolves.
      await waitFor(() => {
        expect(received).toHaveLength(1);
        expect(screen.queryByRole('button', { name: /提交修改意见/ })).toBeNull();
      });
      expect(received[0].detail.sessionId).toBe('feedback-session');
      expect(received[0].detail.summary).toContain('补充时间安排。');
      expect(received[0].detail.summary).toContain('> Delivery plan');
    } finally {
      window.removeEventListener(COMPOSER_DIAGNOSTIC_EVENT, listener);
    }
  });

  it('allows keyboard entry and cancel while rejecting blank comments', async () => {
    await act(async () => {
      render(preview({ onSendToAI: vi.fn() }));
    });
    const trigger = screen.getByRole('button', { name: 'Add comment: Delivery plan' });
    trigger.focus();
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(trigger);
    const field = screen.getByRole('textbox', { name: 'Comment' });
    expect(document.activeElement).toBe(field);
    expect(
      (screen.getByRole('button', { name: 'Save comment' }) as HTMLButtonElement).disabled
    ).toBe(true);
    fireEvent.change(field, { target: { value: '   ' } });
    expect(
      (screen.getByRole('button', { name: 'Save comment' }) as HTMLButtonElement).disabled
    ).toBe(true);
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.queryByRole('form', { name: 'Add document comment' })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('retains comments if the composer callback rejects the submission', async () => {
    render(
      preview({
        onSendToAI: async () => {
          throw new Error('Composer unavailable');
        },
      })
    );
    saveComment('Delivery plan', 'Keep this feedback.');
    fireEvent.click(screen.getByRole('button', { name: 'Submit Feedback (1)' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Composer unavailable');
    expect(screen.getByRole('button', { name: 'Submit Feedback (1)' })).toBeTruthy();
  });

  it('keeps virtual proposal documents read-only and submits feedback with their readable title', async () => {
    const watchPreviewFile = vi.fn(async () => ({ ok: true, id: 'watch' }));
    vi.stubGlobal('electronAPI', {
      watchPreviewFile,
      stopPreviewFileWatch: vi.fn(async () => ({ ok: true })),
      onPreviewFileChanged: vi.fn(() => () => {}),
    });
    const onSendToAI = vi.fn();
    const virtualTarget = { ...target, virtual: true, label: 'Delivery proposal' };
    await act(async () => {
      render(
        preview({
          target: virtualTarget,
          sessionId: 's1',
          workspaceRoot: '/repo',
          onReload: vi.fn(),
          onSendToAI,
        })
      );
    });
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy path' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open in default app' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reveal in Finder' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Copy content' })).toBeTruthy();
    expect(watchPreviewFile).not.toHaveBeenCalled();
    saveComment('Delivery plan', 'Add the date.');
    fireEvent.click(screen.getByRole('button', { name: 'Submit Feedback (1)' }));
    await waitFor(() => expect(onSendToAI).toHaveBeenCalledTimes(1));
    expect(onSendToAI.mock.calls[0][0]).toContain('Delivery proposal');
    expect(onSendToAI.mock.calls[0][0]).not.toContain('/repo/proposal.md');
  });

  it('preserves Markdown hard breaks in quoted paragraph context', async () => {
    const onSendToAI = vi.fn();
    await act(async () => {
      render(
        preview({ target: { ...target, content: 'First line.  \nSecond line.' }, onSendToAI })
      );
    });
    fireEvent.click(
      screen.getByRole('button', { name: /Add comment: First line\.\s+Second line\./ })
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Comment' }), {
      target: { value: 'Keep both lines.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save comment' }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit Feedback (1)' }));
    await waitFor(() => expect(onSendToAI).toHaveBeenCalledTimes(1));
    expect(onSendToAI.mock.calls[0][0]).toContain('> First line.\n> Second line.');
  });
});
