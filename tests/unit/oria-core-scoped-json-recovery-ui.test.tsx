import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ScopedJsonRecoveryCard } from '../../src/modules/oria-shell/components/ScopedJsonRecoveryCard';
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function fixture() {
  const offer = {
    sessionId: 'chat',
    recoveryId: 'ticket',
    originalPrompt: 'preview input.json',
    expiresAt: Date.now() + 120000,
    plan: { kind: 'read', source: 'input.json' },
  };
  const resume = vi.fn(async () => ({ kind: 'preview', text: '<img src=x>' }));
  const discard = vi.fn(async () => true);
  let emit: (e: { type: string; session_id: string }) => void = () => undefined;
  const get = vi.fn(async (id: string) => (id === 'chat' ? offer : null));
  vi.stubGlobal('electronAPI', {
    oriaCore: {
      getScopedJsonRecovery: get,
      continueScopedJsonRecovery: resume,
      discardScopedJsonRecovery: discard,
      onEvent: (cb: typeof emit) => {
        emit = cb;
        return () => undefined;
      },
    },
  });
  return {
    offer,
    resume,
    discard,
    get,
    send: (type: string) => act(() => emit({ type, session_id: 'chat' })),
  };
}
it('uses only an owner ticket, renders untrusted JSON as text, and never retries', async () => {
  const { resume } = fixture();
  const { container } = render(<ScopedJsonRecoveryCard sessionId="chat" language="en" />);
  const button = await screen.findByText('Read-only preview');
  fireEvent.click(button);
  fireEvent.click(button);
  expect(await screen.findByText('<img src=x>')).toBeTruthy();
  expect(container.querySelector('img')).toBeNull();
  expect(resume.mock.calls).toEqual([[{ sessionId: 'chat', recoveryId: 'ticket' }]]);
});
it('invalidates a pending receipt when the user changes sessions', async () => {
  const { resume, discard } = fixture();
  let finish!: () => void;
  resume.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ kind: 'preview', text: 'old receipt' });
      })
  );
  const view = render(<ScopedJsonRecoveryCard sessionId="chat" language="en" />);
  fireEvent.click(await screen.findByText('Read-only preview'));
  view.rerender(<ScopedJsonRecoveryCard sessionId="other" language="en" />);
  await act(async () => finish());
  expect(view.container.textContent).toBe('');
  expect(discard).toHaveBeenCalledWith({ sessionId: 'chat', recoveryId: 'ticket' });
});
it('fetches a proposal on notification and can discard without invoking the tool', async () => {
  const { get, offer, resume, discard, send } = fixture();
  get.mockResolvedValueOnce(null);
  Object.assign(offer, {
    originalPrompt: 'format input.json as copy.json',
    plan: { kind: 'copy', source: 'input.json', target: 'copy.json', style: 'pretty' },
  });
  render(<ScopedJsonRecoveryCard sessionId="chat" language="zh" />);
  send('rpe.scoped-json-recovery-offered');
  expect(await screen.findByText('仅创建待审核提案')).toBeTruthy();
  fireEvent.click(screen.getByText('放弃'));
  await waitFor(() => expect(screen.queryByText('放弃')).toBeNull());
  expect(discard).toHaveBeenCalledTimes(1);
  expect(resume).not.toHaveBeenCalled();
});
