import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApprovalCard } from '../../src/shared/ui/ApprovalCard';

afterEach(cleanup);
beforeEach(() => window.localStorage.clear());

describe('ApprovalCard', () => {
  it('keeps resolved command details folded across refreshes and preserves explicit toggles', async () => {
    const props = {
      language: 'en' as const,
      command: 'pwd\nls -la /workspace',
      status: 'approved_always' as const,
      receiptKey: 'session-1:approval-1',
    };
    const view = render(<ApprovalCard {...props} />);
    const receipt = view.container.querySelector('details')!;
    expect(receipt).toBeInTheDocument();
    expect(receipt).not.toHaveAttribute('open');
    expect(screen.queryByRole('region', { name: 'Approval details' })).toBeNull();
    fireEvent.click(view.container.querySelector('summary')!);
    await waitFor(() =>
      expect(screen.getByRole('region', { name: 'Approval details' })).toHaveTextContent('pwd')
    );
    expect(screen.getByRole('region', { name: 'Approval details' })).toHaveTextContent(
      'Always allowed'
    );
    view.rerender(<ApprovalCard {...props} command={'pwd\nls -la /workspace\n'} />);
    expect(view.container.querySelector('details')).toHaveAttribute('open');
    view.unmount();
    const refreshed = render(<ApprovalCard {...props} />);
    expect(refreshed.container.querySelector('details')).toHaveAttribute('open');
    fireEvent.click(refreshed.container.querySelector('summary')!);
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Approval details' })).toBeNull()
    );
    refreshed.unmount();
    render(<ApprovalCard {...props} />);
    expect(screen.queryByRole('region', { name: 'Approval details' })).toBeNull();
  });

  it('clears a previous expansion when the request enters a fresh pending cycle', async () => {
    const props = { command: 'pwd', receiptKey: 'session-1:reused-request' };
    const view = render(<ApprovalCard {...props} status="approved_once" />);
    fireEvent.click(view.container.querySelector('summary')!);
    await waitFor(() =>
      expect(screen.getByRole('region', { name: 'Approval details' })).toBeVisible()
    );
    view.rerender(<ApprovalCard {...props} status="pending" />);
    view.rerender(<ApprovalCard {...props} status="approved_always" />);
    expect(screen.queryByRole('region', { name: 'Approval details' })).toBeNull();
    view.unmount();
    render(<ApprovalCard {...props} status="approved_always" />);
    expect(screen.queryByRole('region', { name: 'Approval details' })).toBeNull();
  });

  it.each(['pending', 'approved_always'] as const)(
    'keeps %s cards within the centered chat column',
    (status) => {
      const view = render(<ApprovalCard command="pwd" status={status} />);
      expect(view.container.querySelector('[data-approval-card]')).toHaveClass(
        'mx-auto',
        'max-w-[var(--thread-content-max-width)]',
        'min-w-0'
      );
      if (status === 'pending') {
        expect(screen.getByRole('region')).toHaveClass('rounded-lg', 'border-border-subtle');
      }
    }
  );

  it.each([
    ['zh', 'Execution policy requires approval for this command.', '执行策略要求确认此命令。'],
    [
      'zh',
      'Execution policy requires approval for this file write.',
      '执行策略要求确认此次文件写入。',
    ],
    [
      'zh',
      'Strict mode requires approval for effectful actions.',
      '严格模式要求确认会产生变更的操作。',
    ],
    [
      'en',
      'Execution policy requires approval for this command.',
      'Execution policy requires approval for this command.',
    ],
    ['zh', 'Custom policy: ask the workspace owner.', 'Custom policy: ask the workspace owner.'],
    ['zh', 'constructor', 'constructor'],
  ] as const)('preserves or localizes policy reasons in %s', (language, reason, expected) => {
    render(<ApprovalCard command="pwd" language={language} reason={reason} />);
    expect(screen.getByRole('region')).toHaveAccessibleDescription(expected);
  });

  it('localizes known policy descriptions supplied as the card title', () => {
    render(
      <ApprovalCard
        language="zh"
        command="pwd"
        title="Execution policy requires approval for this command."
      />
    );
    expect(screen.getByRole('region', { name: '执行策略要求确认此命令。' })).toBeTruthy();
  });

  it.each([
    ['zh', '需要确认', ['批准一次', '本次会话允许', '始终允许', '拒绝']],
    ['en', 'Approval required', ['Allow once', 'Allow for session', 'Always allow', 'Deny']],
  ] as const)(
    'offers all localized decisions in %s and dispatches their exact choices',
    (language, title, names) => {
      const onDecision = vi.fn();
      render(<ApprovalCard language={language} command="npm run build" onDecision={onDecision} />);
      expect(screen.getByRole('region', { name: title })).toBeTruthy();
      names.forEach((name) => fireEvent.click(screen.getByRole('button', { name })));
      expect(onDecision.mock.calls).toEqual([['once'], ['session'], ['always'], ['deny']]);
    }
  );

  it('defaults to English and keeps a display-only pending card noninteractive', () => {
    render(<ApprovalCard command="npm run build" />);
    expect(screen.getByRole('region', { name: 'Approval required' })).toBeTruthy();
    expect(
      screen.getAllByRole('button').every((button) => (button as HTMLButtonElement).disabled)
    ).toBe(true);
  });

  it.each([
    ['zh', 'approved_once', '已批准一次'],
    ['zh', 'approved_session', '已允许本次会话'],
    ['zh', 'approved_always', '已始终允许'],
    ['zh', 'denied', '已拒绝'],
    ['zh', 'expired', '已过期，未获批准'],
    ['zh', 'cancelled', '已取消，未获批准'],
    ['zh', 'resolved', '已处理'],
    ['en', 'approved_once', 'Allowed once'],
    ['en', 'denied', 'Denied'],
  ] as const)(
    'renders %s %s as a command receipt with no active decisions',
    (language, status, label) => {
      render(
        <ApprovalCard
          language={language}
          command="npm run build"
          status={status}
          onDecision={vi.fn()}
        />
      );
      const receipt = screen.getByRole('status');
      expect(receipt).toHaveTextContent(label);
      expect(receipt).toHaveTextContent('npm run build');
      expect(receipt.title).toBe('npm run build');
      expect(screen.queryByRole('button')).toBeNull();
      expect(screen.queryByRole('region')).toBeNull();
    }
  );

  it('supports a custom receipt label while keeping terminal errors visible', () => {
    render(
      <ApprovalCard
        command="npm run build"
        status="resolved"
        receiptLabel="Reviewed by owner"
        error="Session disconnected"
      />
    );
    expect(screen.getByRole('status')).toHaveTextContent('Reviewed by owner');
    expect(screen.getByRole('alert')).toHaveTextContent('Session disconnected');
  });

  it('only runs shortcuts for the focused card and excludes buttons and editable fields', () => {
    const onDecision = vi.fn();
    render(<ApprovalCard command="npm run build" onDecision={onDecision} />);
    const card = screen.getByRole('region');
    fireEvent.keyDown(document.body, { key: 'Enter', metaKey: true });
    expect(onDecision).not.toHaveBeenCalled();
    card.focus();
    fireEvent.keyDown(card, { key: 'Enter', metaKey: true });
    fireEvent.keyDown(card, { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(card, { key: 'Escape' });
    expect(onDecision.mock.calls).toEqual([['once'], ['once'], ['deny']]);
    onDecision.mockClear();
    for (const tag of ['input', 'textarea', 'select', 'button', 'a', 'div']) {
      const field = document.createElement(tag);
      if (tag === 'div') field.setAttribute('contenteditable', 'true');
      card.append(field);
      fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true });
      fireEvent.keyDown(field, { key: 'Escape' });
    }
    fireEvent.keyDown(card, { key: 'Enter', ctrlKey: true, repeat: true });
    fireEvent.keyDown(card, { key: 'Enter', ctrlKey: true, isComposing: true });
    expect(onDecision).not.toHaveBeenCalled();
  });

  it('honors restricted decisions in both click and keyboard paths', () => {
    const onDecision = vi.fn();
    render(
      <ApprovalCard
        command="npm run build"
        decisions={['session', 'deny']}
        onDecision={onDecision}
      />
    );
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Always allow' })).toBeNull();
    const card = screen.getByRole('region');
    card.focus();
    fireEvent.keyDown(card, { key: 'Enter', ctrlKey: true });
    expect(onDecision).not.toHaveBeenCalled();
    fireEvent.keyDown(card, { key: 'Escape' });
    expect(onDecision).toHaveBeenCalledExactlyOnceWith('deny');
  });

  it('prevents clicks and shortcuts while busy and exposes the submitting state', () => {
    const onDecision = vi.fn();
    render(<ApprovalCard command="npm run build" busy onDecision={onDecision} />);
    const card = screen.getByRole('region');
    expect(card).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }));
    fireEvent.keyDown(card, { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(card, { key: 'Escape' });
    expect(onDecision).not.toHaveBeenCalled();
  });

  it('folds long commands, expands on demand and resets when the command changes', () => {
    const view = render(<ApprovalCard language="zh" command={'x'.repeat(200)} />);
    const expand = screen.getByRole('button', { name: '显示完整命令' });
    expect(expand).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(expand);
    expect(screen.getByRole('button', { name: '收起命令' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    view.rerender(<ApprovalCard language="zh" command="npm test" />);
    expect(screen.queryByRole('button', { name: '收起命令' })).toBeNull();
    expect(screen.getByText('npm test')).toBeTruthy();
  });
});
