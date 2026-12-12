import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useComposerRewrite } from '../../src/widgets/composer/hooks/useComposerRewrite';

const rewritePrompt = vi.fn();
const cancelRewrite = vi.fn();
function Harness({
  input = 'fix issue',
  enabled = true,
  sessionId = 'session-1',
  apply = vi.fn(),
}: {
  input?: string;
  enabled?: boolean;
  sessionId?: string;
  apply?: (value: string) => void;
}) {
  const rewrite = useComposerRewrite({
    input,
    enabled,
    sessionId,
    language: 'en',
    onApply: apply,
    workspaceName: 'Oria',
    gitBranch: 'main',
    botRole: 'Researcher',
    recentTurns: [
      { role: 'assistant', summary: 'Earlier turn' },
      { role: 'user', summary: ' ' + 'a'.repeat(210) + ' ' },
      { role: 'assistant', summary: '  Found the issue. ' },
    ],
    attachments: ['trace.png'],
  });
  return (
    <>
      <button onClick={rewrite.request}>{rewrite.pending ? 'Rewriting' : 'Rewrite'}</button>
      {rewrite.notice && <p role="status">{rewrite.notice}</p>}
      {rewrite.preview && <button onClick={rewrite.acceptPreview}>Accept rewrite</button>}
    </>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  rewritePrompt.mockReset().mockResolvedValue({ suggestion: 'Please fix the reported issue.' });
  cancelRewrite.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal('electronAPI', undefined);
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      oriaCore: { rewriteComposerPrompt: rewritePrompt, cancelComposerRewrite: cancelRewrite },
    },
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('LLM composer rewrite', () => {
  it('starts explicit requests immediately and applies only on acceptance', async () => {
    const apply = vi.fn();
    render(<Harness apply={apply} />);
    expect(rewritePrompt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button'));
    expect(rewritePrompt).toHaveBeenCalledTimes(1);
    await act(async () => {});
    expect(rewritePrompt).toHaveBeenCalledTimes(1);
    expect(rewritePrompt).toHaveBeenCalledWith(
      expect.objectContaining({
        input: 'fix issue',
        sessionId: 'session-1',
        language: 'en',
        workspaceName: 'Oria',
        gitBranch: 'main',
        botRole: 'Researcher',
        attachments: ['trace.png'],
        recentTurns: [
          { role: 'user', summary: 'a'.repeat(200) },
          { role: 'assistant', summary: 'Found the issue.' },
        ],
      })
    );
    expect(apply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Accept rewrite' }));
    expect(apply).toHaveBeenCalledWith('Please fix the reported issue.');
  });
  it('uses Profile draft authority for the first prompt instead of a synthetic session', async () => {
    render(<Harness sessionId="oria-core-draft" />);
    fireEvent.click(screen.getByRole('button'));
    await act(() => vi.advanceTimersByTimeAsync(450));
    expect(rewritePrompt).toHaveBeenCalledWith(
      expect.objectContaining({ profile: null, input: 'fix issue' })
    );
    expect(rewritePrompt.mock.calls[0][0]).not.toHaveProperty('sessionId');
  });
  it('cancels in-flight work and ignores late responses on input or session changes', async () => {
    let resolve!: (value: { suggestion: string }) => void;
    rewritePrompt.mockReturnValue(
      new Promise((r) => {
        resolve = r;
      })
    );
    const apply = vi.fn();
    const { rerender } = render(<Harness apply={apply} />);
    fireEvent.click(screen.getByRole('button'));
    await act(() => vi.advanceTimersByTimeAsync(450));
    rerender(<Harness input="different" sessionId="session-2" apply={apply} />);
    expect(cancelRewrite).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'session-1' }));
    await act(async () => resolve({ suggestion: 'stale' }));
    expect(apply).not.toHaveBeenCalled();
  });
  it.each([
    ['no_model', 'Configure a model to use Tab rewrite'],
    ['request_failed', 'Rewrite unavailable; draft preserved'],
    [undefined, 'Draft is already clear'],
  ])('shows a 2.5-second notice for %s', async (error, notice) => {
    rewritePrompt.mockResolvedValue({ suggestion: '  ', error });
    render(<Harness />);
    fireEvent.click(screen.getByRole('button'));
    await act(async () => {});
    expect(screen.getByRole('status').textContent).toBe(notice);
    act(() => vi.advanceTimersByTime(2499));
    expect(screen.getByRole('status').textContent).toBe(notice);
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it.each([
    ['a b c', false],
    ['改', false],
    ['改 写', true],
    ['a b c d', true],
  ])('checks the draft length for %s', async (input, allowed) => {
    render(<Harness input={input} />);
    fireEvent.click(screen.getByRole('button'));
    await act(async () => {});
    expect(rewritePrompt).toHaveBeenCalledTimes(allowed ? 1 : 0);
    if (!allowed)
      expect(screen.getByRole('status').textContent).toBe('Draft is too short to rewrite');
  });

  it('stays idle when disabled and reports provider failure', async () => {
    const apply = vi.fn();
    const { rerender } = render(<Harness enabled={false} apply={apply} />);
    fireEvent.click(screen.getByRole('button'));
    await act(() => vi.advanceTimersByTimeAsync(450));
    expect(rewritePrompt).not.toHaveBeenCalled();
    rewritePrompt.mockRejectedValue(new Error('offline'));
    rerender(<Harness apply={apply} />);
    fireEvent.click(screen.getByRole('button'));
    await act(() => vi.advanceTimersByTimeAsync(450));
    expect(apply).not.toHaveBeenCalled();
    expect(screen.getByRole('button').textContent).toBe('Rewrite');
    expect(screen.getByRole('status').textContent).toBe('Rewrite unavailable; draft preserved');
  });
});
