import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { submitWithReceipt } from '../../src/shared/lib/oria-core/prompt-receipt';
import { InterruptedPromptNotice } from '../../src/shared/ui/InterruptedPromptNotice';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const receipt = {
  status: 'unknown',
  submissionId: 'request',
  admissionId: 'admission',
  canResolve: true,
};
function mount() {
  const getPromptReceipt = vi.fn().mockResolvedValue(receipt);
  const resolveUnknownPrompt = vi.fn().mockResolvedValue({ outcome: 'interrupted' });
  const onResolved = vi.fn();
  vi.stubGlobal('electronAPI', { oriaCore: { getPromptReceipt, resolveUnknownPrompt } });
  const show = (sessionId: string) => (
    <InterruptedPromptNotice
      key={sessionId}
      language="zh"
      sessionId={sessionId}
      onResolved={onResolved}
    />
  );
  return {
    getPromptReceipt,
    resolveUnknownPrompt,
    onResolved,
    show,
  };
}
it.each([
  null,
  { ...receipt, canResolve: false },
  { ...receipt, status: 'started' },
  { ...receipt, status: 'terminal' },
  { ...receipt, admissionId: undefined },
  { ...receipt, submissionId: '' },
  { ...receipt, outcome: 'completed' },
])('does not offer queue recovery without a confirmed blocked receipt (%o)', async (value) => {
  const x = mount();
  x.getPromptReceipt.mockResolvedValue(value);
  await act(async () => {
    render(x.show('one'));
  });
  expect(screen.queryByRole('button')).toBeNull();
  expect(x.resolveUnknownPrompt).not.toHaveBeenCalled();
});
it('does not resolve without a user gesture or apply a late result to another session', async () => {
  const x = mount();
  let finish!: () => void;
  x.resolveUnknownPrompt.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ outcome: 'interrupted' });
      })
  );
  const view = render(x.show('one'));
  const button = await screen.findByRole('button', { name: '确认中断并继续队列' });
  expect(x.resolveUnknownPrompt).not.toHaveBeenCalled();
  fireEvent.click(button);
  fireEvent.click(button);
  expect(x.resolveUnknownPrompt).toHaveBeenCalledExactlyOnceWith({
    sessionId: 'one',
    submissionId: 'request',
    admissionId: 'admission',
  });
  x.getPromptReceipt.mockResolvedValue(null);
  view.rerender(x.show('two'));
  await act(async () => finish());
  expect(x.onResolved).not.toHaveBeenCalled();
  expect(screen.queryByRole('button')).toBeNull();
});
it('rechecks on reconnect, hides stale controls while offline and only refreshes upon confirmation', async () => {
  const x = mount();
  const view = render(x.show('one'));
  await screen.findByRole('button');
  view.rerender(<></>);
  expect(screen.queryByRole('button')).toBeNull();
  view.rerender(x.show('one'));
  fireEvent.click(await screen.findByRole('button'));
  await waitFor(() => expect(x.onResolved).toHaveBeenCalledOnce());
  expect(x.getPromptReceipt).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('button')).toBeNull();
});
it('handles a failed control request without leaking the raw diagnostic or retrying it', async () => {
  const x = mount();
  x.resolveUnknownPrompt.mockRejectedValueOnce(new Error('internal profile data'));
  render(x.show('one'));
  fireEvent.click(await screen.findByRole('button'));
  expect(await screen.findByText(/重新打开此对话/)).toBeTruthy();
  expect(screen.queryByText(/internal profile/)).toBeNull();
  expect(x.resolveUnknownPrompt).toHaveBeenCalledOnce();
  expect(x.onResolved).not.toHaveBeenCalled();
});

it('honors the main process capabilities after a preload refresh and retries a failed handshake', async () => {
  const x = mount();
  const getIpcProtocol = vi
    .fn()
    .mockRejectedValueOnce(new Error('connection lost'))
    .mockResolvedValue({ version: 1, capabilities: { promptReceipt: true } });
  Object.assign(window.electronAPI.oriaCore, { getIpcProtocol });
  const view = render(x.show('one'));
  await waitFor(() => expect(getIpcProtocol).toHaveBeenCalledOnce());
  view.rerender(<></>);
  await act(async () => view.rerender(x.show('one')));
  expect(getIpcProtocol).toHaveBeenCalledTimes(2);
  expect(x.getPromptReceipt).not.toHaveBeenCalled();
  expect(screen.queryByRole('button')).toBeNull();
});

it.each(['transport', 'unconfirmed'])(
  'rechecks an inconclusive %s read once without granting control early',
  async (cause) => {
    vi.useFakeTimers();
    try {
      const x = mount();
      if (cause === 'transport') x.getPromptReceipt.mockRejectedValueOnce(new Error('ECONNRESET'));
      else x.getPromptReceipt.mockResolvedValueOnce({ ...receipt, canResolve: undefined });
      await act(async () => {
        render(x.show('one'));
      });
      expect(screen.queryByRole('button')).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(x.getPromptReceipt).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('button', { name: '确认中断并继续队列' })).toBeTruthy();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(x.getPromptReceipt).toHaveBeenCalledTimes(2);
      expect(x.resolveUnknownPrompt).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  }
);

it('refreshes an already mounted notice after the same session discovers a blocked send', async () => {
  const x = mount();
  const api = window.electronAPI.oriaCore;
  const submitPrompt = vi.fn().mockRejectedValue(new Error('acknowledgement lost'));
  Object.assign(api, { submitPrompt });
  const initial = Promise.withResolvers<null>();
  x.getPromptReceipt.mockReturnValueOnce(initial.promise);
  render(x.show('one'));
  await waitFor(() => expect(x.getPromptReceipt).toHaveBeenCalledOnce());
  const submit = (sessionId: string) =>
    submitWithReceipt(
      api,
      { sessionId, submissionId: 'request', text: 'hello' },
      false,
      () => true
    );
  await act(async () => {
    await expect(submit('two')).rejects.toThrow('ORIA_CORE_ADMISSION_UNKNOWN');
  });
  expect(x.getPromptReceipt).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('button')).toBeNull();
  await act(async () => {
    await expect(submit('one')).rejects.toThrow('ORIA_CORE_ADMISSION_UNKNOWN');
    initial.resolve(null);
  });
  expect(x.getPromptReceipt).toHaveBeenLastCalledWith({ sessionId: 'one' });
  expect(screen.getByRole('button', { name: '确认中断并继续队列' })).toBeTruthy();
  expect(submitPrompt).toHaveBeenCalledTimes(2);
  expect(x.resolveUnknownPrompt).not.toHaveBeenCalled();
});

it('checks the exact receipt after a lost control ACK and never repeats an already settled action', async () => {
  const x = mount();
  x.resolveUnknownPrompt.mockRejectedValueOnce(new Error('ECONNRESET'));
  const recheck = Promise.withResolvers<typeof receipt & { outcome: string }>();
  x.getPromptReceipt.mockResolvedValueOnce(receipt).mockReturnValueOnce(recheck.promise);
  render(x.show('one'));
  const button = await screen.findByRole('button');
  await act(async () => {
    fireEvent.click(button);
  });
  expect(x.getPromptReceipt).toHaveBeenLastCalledWith({
    sessionId: 'one',
    submissionId: 'request',
  });
  fireEvent.click(button);
  fireEvent.focus(window);
  expect(x.resolveUnknownPrompt).toHaveBeenCalledOnce();
  await act(async () =>
    recheck.resolve({ ...receipt, canResolve: false, status: 'terminal', outcome: 'interrupted' })
  );
  expect(x.onResolved).toHaveBeenCalledOnce();
  expect(screen.queryByRole('button')).toBeNull();
});

it('requires a new grant after a failed acknowledgement, even if the exact recheck is unavailable', async () => {
  const x = mount();
  x.resolveUnknownPrompt.mockRejectedValueOnce(new Error('ECONNRESET'));
  x.getPromptReceipt.mockResolvedValueOnce(receipt).mockRejectedValueOnce(new Error('ETIMEDOUT'));
  render(x.show('one'));
  const button = await screen.findByRole('button');
  await act(async () => {
    fireEvent.click(button);
  });
  expect(screen.queryByRole('button', { name: '确认中断并继续队列' })).toBeNull();
  expect(x.onResolved).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '重新核对' }));
  });
  expect(x.resolveUnknownPrompt).toHaveBeenCalledOnce();
  expect(screen.getByRole('button', { name: '确认中断并继续队列' })).toBeTruthy();
});

it('drops an obsolete grant when returning from background after recovery elsewhere', async () => {
  const x = mount();
  render(x.show('one'));
  await screen.findByRole('button');
  x.getPromptReceipt.mockResolvedValue({ ...receipt, status: 'terminal', outcome: 'completed' });
  await act(async () => {
    fireEvent.focus(window);
  });
  expect(screen.queryByRole('button')).toBeNull();
  expect(x.resolveUnknownPrompt).not.toHaveBeenCalled();
});

it('cancels the old retry and discards a late read across repeated claims of the same session', async () => {
  vi.useFakeTimers();
  try {
    const x = mount();
    const late = Promise.withResolvers<typeof receipt>();
    x.getPromptReceipt
      .mockRejectedValueOnce(new Error('ECONNRESET'))
      .mockReturnValueOnce(late.promise)
      .mockResolvedValue(null);
    const view = render(x.show('one'));
    await act(async () => {});
    await act(async () => {
      view.rerender(x.show('two'));
    });
    view.rerender(<></>);
    await act(async () => {
      view.rerender(x.show('one'));
    });
    await act(async () => {
      late.resolve(receipt);
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(x.getPromptReceipt.mock.calls).toEqual([
      [{ sessionId: 'one' }],
      [{ sessionId: 'two' }],
      [{ sessionId: 'one' }],
    ]);
    expect(screen.queryByRole('button')).toBeNull();
    expect(x.resolveUnknownPrompt).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  { ...receipt, submissionId: 'different' },
  { ...receipt, admissionId: 'different', status: 'terminal', outcome: 'completed' },
  { ...receipt, canResolve: undefined },
  null,
])('does not confirm from a mismatched or inconclusive control recheck (%o)', async (result) => {
  const x = mount();
  x.resolveUnknownPrompt.mockRejectedValueOnce(new Error('ECONNRESET'));
  x.getPromptReceipt.mockResolvedValueOnce(receipt).mockResolvedValueOnce(result);
  render(x.show('one'));
  const button = await screen.findByRole('button');
  await act(async () => {
    fireEvent.click(button);
  });
  expect(x.onResolved).not.toHaveBeenCalled();
  expect(x.resolveUnknownPrompt).toHaveBeenCalledOnce();
  expect(screen.getByRole('button', { name: '重新核对' })).toBeTruthy();
});

it('bounds recovery attempts during a prolonged interruption and accepts a later focus signal', async () => {
  vi.useFakeTimers();
  try {
    const x = mount();
    x.getPromptReceipt.mockRejectedValue(new Error('ECONNRESET'));
    await act(async () => {
      render(x.show('one'));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(x.getPromptReceipt).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('button')).toBeNull();
    x.getPromptReceipt.mockResolvedValue(receipt);
    await act(async () => {
      fireEvent.focus(window);
    });
    expect(screen.getByRole('button', { name: '确认中断并继续队列' })).toBeTruthy();
    expect(x.resolveUnknownPrompt).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
