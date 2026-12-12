import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ProposalCard,
  ProposalPreviewContext,
  type OpenProposalPreview,
} from '../../src/shared/ui/ProposalCard';

const proposal = {
  title: 'Release safely',
  content: 'Base release plan',
  authorBot: 'Builder',
  options: [
    { id: 'a', label: 'Direct', content: 'Deploy all' },
    { id: 'b', label: 'Canary', format: 'html' as const, content: '<h1>Canary</h1>' },
  ],
};
beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  delete window.electronAPI;
});

function ledgerApi() {
  const item = {
    ...proposal,
    sessionId: 'session',
    kind: 'plan' as const,
    id: 'ledger-1',
    status: 'pending' as const,
    createdAt: '',
    updatedAt: '',
  };
  const api = {
    list: vi.fn(async () => [item]),
    record: vi.fn(async () => item),
    decide: vi.fn(async () => ({ ...item, status: 'approved' as const })),
    apply: vi.fn(),
  };
  window.electronAPI = { proposalLedger: api } as unknown as ElectronAPI;
  return api;
}

describe('ProposalCard', () => {
  it('renders a compact 28px approval button and replaces it with a quiet skipped row', () => {
    const open = vi.fn();
    const view = (superseded: boolean) => (
      <ProposalCard
        proposal={proposal}
        language="zh"
        onSubmitDecision={vi.fn()}
        onOpenPreview={open}
        superseded={superseded}
      />
    );
    const { rerender } = render(view(false));
    expect(screen.getByRole('button', { name: '批准执行' }).className).toBe('ncc-proposal-primary');
    const css = readFileSync(
      resolve(import.meta.dirname, '../../src/shared/ui/proposal-card.css'),
      'utf8'
    );
    const primary = css.match(/\.ncc-proposal-card \.ncc-proposal-primary\s*\{([^}]+)}/)?.[1];
    expect(primary).toMatch(/\bheight: 28px;/);
    expect(primary).toContain('padding: 0 10px;');
    expect(primary).toContain('border-radius: 6px;');
    expect(primary).toContain('background: var(--oria-accent);');
    expect(primary).toContain('color: var(--oria-accent-fg);');

    rerender(view(true));
    expect(screen.queryByRole('button', { name: '批准执行' })).toBeNull();
    const skipped = screen.getByRole('button', { name: '审阅方案：Release safely' });
    expect(skipped.textContent).toBe('Release safely');
    expect(screen.getByRole('status').textContent).toContain('已跳过');
    expect(document.getElementById(skipped.getAttribute('aria-describedby')!)?.textContent).toBe(
      '已跳过'
    );
    fireEvent.click(skipped);
    expect(open).toHaveBeenCalledOnce();
  });

  it('previews selected HTML safely, submits one decision, and restores its receipt after remount', async () => {
    const ledger = ledgerApi();
    const callback = vi.fn();
    const view = render(
      <ProposalCard
        proposal={proposal}
        sessionId="session"
        language="en"
        onSubmitDecision={callback}
      />
    );
    const preview = screen.getByRole('button', { name: 'Review proposal: Release safely' });
    preview.focus();
    fireEvent.click(preview);
    fireEvent.click(screen.getByRole('radio', { name: /Canary/ }));
    const frame = screen.getByTitle('Release safely preview');
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame.getAttribute('srcdoc')).toContain('<h1>Canary</h1>');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(preview);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Proceed' }).hasAttribute('disabled')).toBe(false)
    );
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Request changes' })).toBeNull();
    fireEvent.click(preview);
    const proceed = screen.getByRole('button', { name: 'Proceed (Canary)' });
    fireEvent.click(proceed);
    fireEvent.click(proceed);
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Proceeded with'));
    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback.mock.calls[0][0]).toContain('Canary');
    expect(ledger.decide).toHaveBeenCalledWith('ledger-1', 'approved', {
      selectedOptionId: 'b',
      comments: '',
    });
    view.unmount();
    render(
      <ProposalCard
        proposal={proposal}
        sessionId="session"
        language="en"
        onSubmitDecision={callback}
      />
    );
    expect(screen.queryByRole('button', { name: 'Proceed' })).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('Proceeded with');
  });

  it('decides an existing ledger item without recording another item', async () => {
    const ledger = ledgerApi();
    const callback = vi.fn();
    render(
      <ProposalCard
        proposal={{ ...proposal, id: 'ledger-1' }}
        language="en"
        onSubmitDecision={callback}
      />
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Proceed' }).hasAttribute('disabled')).toBe(false)
    );
    fireEvent.click(screen.getByRole('button', { name: 'Review proposal: Release safely' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add comment: Deploy all' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Comment' }), {
      target: { value: 'Please add rollback steps' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save comment' }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit Review (1)' }));
    await waitFor(() => expect(callback).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(ledger.decide).toHaveBeenCalledWith('ledger-1', 'rejected', expect.anything())
    );
    expect(ledger.record).not.toHaveBeenCalled();
  });

  it('restores a ledger receipt before enabling actions', async () => {
    const ledger = ledgerApi();
    ledger.list.mockResolvedValue([{ ...(await ledger.record()), status: 'approved' } as never]);
    render(
      <ProposalCard
        proposal={{ ...proposal, id: 'ledger-1' }}
        language="en"
        onSubmitDecision={vi.fn()}
      />
    );
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Proceeded with'));
    expect(screen.queryByRole('button', { name: 'Proceed' })).toBeNull();
  });

  it('shows callback errors and retries the same decision without prematurely resolving the ledger', async () => {
    const ledger = ledgerApi();
    const callback = vi
      .fn()
      .mockRejectedValueOnce(new Error('Thread busy'))
      .mockResolvedValue(undefined);
    render(
      <ProposalCard
        proposal={proposal}
        sessionId="session"
        language="en"
        onSubmitDecision={callback}
      />
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Proceed' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Thread busy'));
    expect(ledger.decide).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Proceeded with'));
    expect(callback.mock.calls[0][0]).toBe(callback.mock.calls[1][0]);
    expect(ledger.decide).toHaveBeenCalledTimes(1);
  });

  it('still forwards a review when ledger IPC is unavailable', async () => {
    const ledger = ledgerApi();
    ledger.record.mockRejectedValue(new Error('Offline'));
    const callback = vi.fn();
    render(
      <ProposalCard
        proposal={proposal}
        sessionId="session"
        language="en"
        onSubmitDecision={callback}
      />
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Proceed' }).hasAttribute('disabled')).toBe(false)
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Proceed' }));
    });
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Proceeded with'));
    expect(callback).toHaveBeenCalledTimes(1);
  });
});

it('records an unknown producer id in its source thread without passing runtime ledger fields', async () => {
  const ledger = ledgerApi();
  ledger.list.mockResolvedValue([]);
  const callback = vi.fn();
  render(
    <ProposalCard
      proposal={{ ...proposal, id: 'producer-42', status: 'pending' }}
      sessionId="source-thread"
      language="en"
      onSubmitDecision={callback}
    />
  );
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Proceed' }).hasAttribute('disabled')).toBe(false)
  );
  fireEvent.click(screen.getByRole('button', { name: 'Proceed' }));
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Proceeded with'));
  expect(ledger.record).toHaveBeenCalledWith(
    expect.objectContaining({
      sessionId: 'source-thread',
      stepId: 'producer-42',
      title: 'Release safely',
    })
  );
  expect(ledger.record.mock.calls[0][0]).not.toHaveProperty('id');
  expect(ledger.record.mock.calls[0][0]).not.toHaveProperty('status');
  expect(ledger.decide).toHaveBeenCalledWith('ledger-1', 'approved', expect.anything());
});

it('finds a source ledger item globally when displayed in a Chief thread', async () => {
  const ledger = ledgerApi();
  render(
    <ProposalCard
      proposal={{ ...proposal, id: 'ledger-1' }}
      sessionId="chief-thread"
      language="en"
      onSubmitDecision={vi.fn()}
    />
  );
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Proceed' }).hasAttribute('disabled')).toBe(false)
  );
  expect(ledger.list).toHaveBeenCalledWith();
  expect(ledger.record).not.toHaveBeenCalled();
});

it('keeps a successful follow-up resolved in Chief when ledger decision persistence fails', async () => {
  const ledger = ledgerApi();
  ledger.decide.mockRejectedValue(new Error('IPC unavailable'));
  const submit = vi.fn();
  const view = render(
    <ProposalCard proposal={proposal} sessionId="source" language="en" onSubmitDecision={submit} />
  );
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Proceed' }).hasAttribute('disabled')).toBe(false)
  );
  fireEvent.click(screen.getByRole('button', { name: 'Proceed' }));
  await waitFor(() => expect(ledger.decide).toHaveBeenCalledOnce());
  expect(submit).toHaveBeenCalledOnce();
  view.unmount();
  render(
    <ProposalCard
      proposal={{ ...proposal, id: 'ledger-1', status: 'pending' }}
      sessionId="chief"
      language="en"
      onSubmitDecision={submit}
    />
  );
  expect(screen.getByRole('status').textContent).toContain('Proceeded with');
  expect(screen.queryByRole('button', { name: 'Proceed' })).toBeNull();
  expect(submit).toHaveBeenCalledOnce();
});

it('reconciles canonical ledger receipts after a different card identity is hydrated', async () => {
  const ledger = ledgerApi();
  localStorage.setItem('newcc:proposal-receipt:ledger:ledger-1', 'rejected');
  render(
    <ProposalCard
      proposal={proposal}
      sessionId="different-thread"
      language="en"
      onSubmitDecision={vi.fn()}
    />
  );
  await waitFor(() =>
    expect(screen.getByRole('status').textContent).toContain('Changes requested')
  );
  expect(ledger.record).toHaveBeenCalledOnce();
  expect(screen.queryByRole('button', { name: 'Proceed' })).toBeNull();
});

it('records a hosted group proposal with a durable conversation identity and no invented native session', async () => {
  const ledger = ledgerApi();
  render(
    <ProposalCard
      proposal={proposal}
      conversationId="bot-group:room-1"
      language="en"
      onSubmitDecision={vi.fn()}
    />
  );
  await waitFor(() =>
    expect(ledger.record).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'bot-group:room-1', kind: 'plan' })
    )
  );
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Proceed' }).hasAttribute('disabled')).toBe(false)
  );
});

it('does not redeliver an already open card after another surface stores its canonical receipt', async () => {
  ledgerApi();
  const submit = vi.fn();
  render(
    <ProposalCard
      proposal={{ ...proposal, id: 'ledger-1' }}
      sessionId="chief"
      language="en"
      onSubmitDecision={submit}
    />
  );
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Proceed' }).hasAttribute('disabled')).toBe(false)
  );
  localStorage.setItem('newcc:proposal-receipt:ledger:ledger-1', 'approved');
  fireEvent.click(screen.getByRole('button', { name: 'Proceed' }));
  expect(screen.getByRole('status').textContent).toContain('Proceeded with');
  expect(submit).not.toHaveBeenCalled();
});

it('removes stream actions and invalidates existing preview controls when superseded', async () => {
  const submit = vi.fn();
  const open = vi.fn<OpenProposalPreview>();
  const view = (superseded: boolean) => (
    <ProposalPreviewContext.Provider value={open}>
      <ProposalCard
        proposal={proposal}
        language="en"
        onSubmitDecision={submit}
        superseded={superseded}
      />
    </ProposalPreviewContext.Provider>
  );
  const { rerender } = render(view(false));
  fireEvent.click(screen.getByRole('region', { name: proposal.title }));
  const controls = open.mock.calls[0][2]!;
  expect(controls.disabled).toBe(false);
  rerender(view(true));
  expect(controls.disabled).toBe(true);
  expect(screen.queryByRole('button', { name: 'Proceed' })).toBeNull();
  expect(screen.queryByRole('textbox')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Review proposal: Release safely' }));
  expect(open).toHaveBeenCalledTimes(2);
  await controls.submitDecision('approved');
  expect(submit).not.toHaveBeenCalled();
});

it('keeps the approved receipt title clickable for workspace preview without a form', async () => {
  const openPreview = vi.fn();
  render(
    <ProposalCard
      proposal={{ ...proposal, status: 'approved' }}
      language="en"
      onSubmitDecision={vi.fn()}
      onOpenPreview={openPreview}
    />
  );
  const receipt = screen.getByRole('status');
  expect(receipt.textContent).toContain('Proceeded with');
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Proceed' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Release safely' }));
  expect(openPreview).toHaveBeenCalledWith(
    expect.objectContaining({ title: 'Release safely' }),
    'a'
  );
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('opens the complete pending proposal in workspace preview and falls back when unavailable', async () => {
  const openPreview = vi.fn().mockResolvedValue(false);
  render(
    <ProposalCard
      proposal={proposal}
      language="en"
      onSubmitDecision={vi.fn()}
      onOpenPreview={openPreview}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Review proposal: Release safely' }));
  await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy());
  expect(openPreview).toHaveBeenCalledWith(
    expect.objectContaining({ content: 'Base release plan' }),
    'a'
  );
});

it('opens an approved receipt in the fallback modal without allowing approval again', () => {
  const submit = vi.fn();
  render(
    <ProposalCard
      proposal={{ ...proposal, status: 'approved' }}
      language="zh"
      onSubmitDecision={submit}
    />
  );
  expect(screen.getByRole('status').textContent).toContain('已批准执行');
  fireEvent.click(screen.getByRole('button', { name: 'Release safely' }));
  expect(screen.getByRole('dialog')).toBeTruthy();
  const proceed = screen.getByRole('button', { name: '批准执行（Direct）' });
  expect(proceed.hasAttribute('disabled')).toBe(true);
  fireEvent.click(proceed);
  expect(submit).not.toHaveBeenCalled();
});

it('lets a workspace preview select a file option before approval', async () => {
  const submit = vi.fn();
  const open = vi.fn<OpenProposalPreview>();
  render(
    <ProposalPreviewContext.Provider value={open}>
      <ProposalCard proposal={proposal} language="en" onSubmitDecision={submit} />
    </ProposalPreviewContext.Provider>
  );
  fireEvent.click(screen.getByRole('button', { name: 'Review proposal: Release safely' }));
  const [opened, selectedOption, controls] = open.mock.calls[0];
  expect(opened).toBe(proposal);
  expect(selectedOption).toBe('a');
  act(() => controls?.selectOption('b'));
  await act(async () => controls?.submitDecision('approved', '', 'b'));
  await waitFor(() => expect(screen.getByRole('status')).toBeTruthy());
  const payload = JSON.parse(submit.mock.calls[0][0].split('\n\n').slice(1).join('\n\n'));
  expect(payload.selectedOptionId).toBe('b');
  expect(payload.selectedOption.content).toBe('<h1>Canary</h1>');
});

it.each(['en', 'zh'] as const)(
  'shows and sends the recommended stream option (%s)',
  async (language) => {
    const submit = vi.fn();
    const option = {
      ...proposal.options[1],
      summary: language === 'zh' ? '推荐方案' : 'Recommended for this release',
    };
    render(
      <ProposalCard
        proposal={{ ...proposal, options: [proposal.options[0], option] }}
        language={language}
        onSubmitDecision={submit}
      />
    );
    expect(
      screen.getByText(
        language === 'zh'
          ? '默认执行：Canary · 点击展开审阅或切换'
          : 'Default: Canary · Click to review or switch'
      )
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole('button', {
        name: language === 'zh' ? '审阅方案：Release safely' : 'Review proposal: Release safely',
      })
    );
    expect(screen.getByRole<HTMLInputElement>('radio', { name: /^Canary/ }).checked).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: 'Direct' }));
    fireEvent.click(
      screen.getByRole('button', { name: language === 'zh' ? '关闭预览' : 'Close preview' })
    );
    fireEvent.click(
      screen.getByRole('button', { name: language === 'zh' ? '批准执行' : 'Proceed' })
    );
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    expect(JSON.parse(submit.mock.calls[0][0].split('\n\n')[1]).selectedOptionId).toBe('b');
  }
);
