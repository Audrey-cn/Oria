import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { JsonReviewDraft } from '../../src/widgets/composer/ui/JsonReviewDraft';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('requires explicit re-selection and a fresh preflight before unlocking the same command', async () => {
  vi.useFakeTimers();
  const text = 'minify stock.json as small.json';
  const draft = { action: 'copy', source: 'stock.json', target: 'small.json', style: 'minify' };
  const ready = { kind: 'ready', draft, previous: false, expiresInMs: 120000, ticket: 'first' };
  const reviewJsonDraft = vi
    .fn()
    .mockResolvedValueOnce({ ...ready, expiresInMs: 1000 })
    .mockResolvedValueOnce({ ...ready, kind: 'reselect', ticket: 'second' })
    .mockResolvedValueOnce({ kind: 'applied', text })
    .mockResolvedValueOnce({ ...ready, ticket: 'third' });
  vi.stubGlobal('electronAPI', { oriaCore: { reviewJsonDraft } });
  const verified = vi.fn();
  const fill = vi.fn();
  render(
    <JsonReviewDraft
      sessionId="session"
      input={text}
      identity="same"
      zh
      enabled
      verified={verified}
      fill={fill}
    />
  );
  const advance = async (ms: number) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  };
  await advance(350);
  expect(verified).toHaveBeenLastCalledWith('same');
  await advance(1000);
  expect(verified).toHaveBeenLastCalledWith(null);
  fireEvent.click(screen.getByRole('button', { name: '重新核对' }));
  await advance(350);
  expect(verified).toHaveBeenLastCalledWith(null);
  expect(screen.getByText('stock.json')).toBeTruthy();
  expect(screen.getByText('small.json')).toBeTruthy();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '重新选择，不发送' }));
  });
  expect(reviewJsonDraft).toHaveBeenLastCalledWith({
    action: 'apply',
    sessionId: 'session',
    ticket: 'second',
  });
  expect(fill).not.toHaveBeenCalled();
  expect(verified).toHaveBeenLastCalledWith(null);
  await advance(350);
  expect(reviewJsonDraft).toHaveBeenLastCalledWith({
    action: 'inspect',
    sessionId: 'session',
    original: text,
  });
  expect(verified).toHaveBeenLastCalledWith('same');
});
