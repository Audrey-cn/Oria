import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApprovalCard } from '../../src/modules/oria-shell/components/ApprovalCard';
import type { OriaCoreApprovalView } from '../../src/modules/oria-shell/model/types';

function approval(override: Partial<OriaCoreApprovalView> = {}): OriaCoreApprovalView {
  return {
    approvalId: 'approval-1',
    sessionId: 'session-1',
    command: 'rm /tmp/hermes-test-artifact',
    description: 'Delete a test artifact',
    choices: ['once', 'session', 'always', 'deny'],
    createdAt: 1,
    expiresAt: 2,
    status: 'pending',
    toolName: 'terminal',
    cwd: '/workspace',
    ...override,
  };
}

afterEach(cleanup);

describe('ApprovalCard', () => {
  it('localizes pending decisions and folds the resolved command into a quiet receipt', () => {
    const onRespond = vi.fn(async () => undefined);
    const view = render(<ApprovalCard language="zh" approval={approval()} onRespond={onRespond} />);
    expect(screen.getByRole('button', { name: '批准一次' })).toBeTruthy();
    expect(screen.getByText('等待确认')).toBeTruthy();
    view.rerender(
      <ApprovalCard
        language="zh"
        approval={approval({ status: 'approved_once' })}
        onRespond={onRespond}
      />
    );
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('已批准一次');
    expect(screen.getByRole('status').textContent).toContain('rm /tmp/hermes-test-artifact');
    expect(screen.getByRole('status').title).toBe('rm /tmp/hermes-test-artifact');
  });

  it('ignores shortcuts originating in interactive command fields', () => {
    const onRespond = vi.fn(async () => undefined);
    render(<ApprovalCard approval={approval()} onRespond={onRespond} />);
    const input = document.createElement('input');
    screen.getByRole('region').append(input);
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onRespond).not.toHaveBeenCalled();
  });

  it('uses the exact approval record and confirms permanent approval before responding', async () => {
    const onRespond = vi.fn(async () => undefined);
    const record = approval();
    const view = render(<ApprovalCard approval={record} onRespond={onRespond} />);
    expect(view.container.querySelector('[data-approval-command]')?.textContent).toBe(
      record.command
    );
    fireEvent.click(screen.getByRole('button', { name: 'Allow for session' }));
    await waitFor(() => expect(onRespond).toHaveBeenCalledWith(record, 'session'));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Always allow' })).not.toBeDisabled()
    );
    fireEvent.click(screen.getByRole('button', { name: 'Always allow' }));
    await waitFor(() => expect(onRespond).toHaveBeenLastCalledWith(record, 'always'));
    expect(screen.queryByRole('group', { name: 'Confirm always allow' })).toBeNull();
  });

  it('submits permanent approval in one click in zh mode without opening a second confirmation', async () => {
    const onRespond = vi.fn(async () => undefined);
    render(<ApprovalCard language="zh" approval={approval()} onRespond={onRespond} />);
    const always = screen.getByRole('button', { name: '始终允许' });
    fireEvent.click(always);
    expect(screen.queryByRole('group', { name: '确认始终允许' })).toBeNull();
    await waitFor(() => expect(onRespond).toHaveBeenCalledWith(approval(), 'always'));
  });

  it('re-enables decisions cleanly when the card receives a different approval', () => {
    const onRespond = vi.fn(async () => undefined);
    const view = render(<ApprovalCard approval={approval()} onRespond={onRespond} />);
    view.rerender(
      <ApprovalCard
        approval={approval({ approvalId: 'approval-2', command: 'pwd' })}
        onRespond={onRespond}
      />
    );
    expect(screen.queryByRole('button', { name: 'Confirm always allow' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Always allow' })).not.toBeDisabled();
    expect(onRespond).not.toHaveBeenCalled();
  });

  it('constrains the Hermes wrapper to the chat column and localizes policy descriptions', () => {
    const view = render(
      <ApprovalCard
        language="zh"
        approval={approval({ description: 'Execution policy requires approval for this command.' })}
        onRespond={vi.fn()}
      />
    );
    expect(view.container.firstElementChild).toHaveClass(
      'mx-auto',
      'max-w-[var(--thread-content-max-width)]'
    );
    expect(screen.getByRole('region', { name: '执行策略要求确认此命令。' })).toBeTruthy();
  });

  it('follows authoritative choices and disables submitting cards', () => {
    const onRespond = vi.fn(async () => undefined);
    render(
      <ApprovalCard
        approval={approval({ choices: ['once', 'deny'], submittingChoice: 'once' })}
        onRespond={onRespond}
      />
    );
    expect(screen.queryByRole('button', { name: 'Allow for session' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Always allow' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Allow once' })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole('region'), { key: 'Enter', ctrlKey: true });
    expect(onRespond).not.toHaveBeenCalled();
  });

  it.each([
    ['approved_once', 'Allowed once'],
    ['approved_session', 'Allowed for session'],
    ['approved_always', 'Always allowed'],
    ['denied', 'Denied'],
    ['timed_out', 'Timed out without consent'],
    ['interrupted', 'Interrupted without consent'],
    ['cancelled', 'Cancelled without consent'],
    ['stale', 'Approval expired or was already resolved'],
  ] as const)('renders %s as a noninteractive receipt', (status, label) => {
    render(<ApprovalCard approval={approval({ status })} onRespond={vi.fn()} />);
    expect(screen.getByRole('status').textContent).toContain(label);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('retains and localizes stale errors without restoring decision buttons', () => {
    render(
      <ApprovalCard
        language="zh"
        approval={approval({ status: 'stale', error: 'Approval expired or was already resolved.' })}
        onRespond={vi.fn()}
      />
    );
    expect(screen.getByRole('alert').textContent).toBe('确认已过期或已处理。');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('disables command expansion while submitting an approval decision', () => {
    const pendingRespond = vi.fn(() => new Promise<void>(() => undefined));
    render(
      <ApprovalCard approval={approval({ command: 'x'.repeat(200) })} onRespond={pendingRespond} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Always allow' }));
    expect(screen.getByRole('button', { name: 'Show full command' })).toBeDisabled();
  });

  it('owns shortcuts only through the focused card and prevents duplicate in-flight responses', async () => {
    let finish!: () => void;
    const onRespond = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        })
    );
    render(<ApprovalCard approval={approval()} onRespond={onRespond} />);
    fireEvent.keyDown(document.body, { key: 'Enter', ctrlKey: true });
    expect(onRespond).not.toHaveBeenCalled();
    const card = screen.getByRole('region');
    card.focus();
    fireEvent.keyDown(card, { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(card, { key: 'Escape' });
    expect(onRespond).toHaveBeenCalledTimes(1);
    expect(onRespond).toHaveBeenLastCalledWith(approval(), 'once');
    await act(async () => finish());
    fireEvent.keyDown(card, { key: 'Escape' });
    expect(onRespond).toHaveBeenLastCalledWith(approval(), 'deny');
    await act(async () => finish());
  });

  it('keeps a failed response retryable and shows the response error', async () => {
    const onRespond = vi
      .fn()
      .mockRejectedValueOnce(new Error('Connection lost'))
      .mockResolvedValue(undefined);
    render(<ApprovalCard approval={approval()} onRespond={onRespond} />);
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Connection lost');
    expect(screen.getByRole('button', { name: 'Allow once' })).not.toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(onRespond).toHaveBeenCalledTimes(2);
  });

  it('keeps one-shot approvals at a single click without a confirmation step', async () => {
    const onRespond = vi.fn(async () => undefined);
    render(<ApprovalCard approval={approval()} onRespond={onRespond} />);
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
    await waitFor(() => expect(onRespond).toHaveBeenCalledWith(approval(), 'once'));
    expect(screen.queryByRole('group', { name: 'Confirm always allow' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(onRespond).toHaveBeenLastCalledWith(approval(), 'deny'));
    expect(screen.queryByRole('group', { name: 'Confirm always allow' })).toBeNull();
    expect(onRespond).toHaveBeenCalledTimes(2);
  });

  it('switches to a receipt when authoritative state resolves the request', () => {
    const onRespond = vi.fn(async () => undefined);
    const view = render(<ApprovalCard approval={approval()} onRespond={onRespond} />);
    view.rerender(<ApprovalCard approval={approval({ status: 'denied' })} onRespond={onRespond} />);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Confirm always allow' })).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('Denied');
    expect(onRespond).not.toHaveBeenCalled();
  });
});
