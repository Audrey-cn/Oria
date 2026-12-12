import { describe, it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { ApprovalCard } from '../../src/modules/oria-shell/components/ApprovalCard';
import type { OriaCoreApprovalView } from '../../src/modules/oria-shell/model/types';

describe('Wave 6B: Approval Card Queue', () => {
  const mockApproval: OriaCoreApprovalView = {
    approvalId: 'test-1',
    status: 'pending',
    command: 'test.command',
    description: 'Test approval',
    toolName: 'testTool',
    cwd: '/home/test',
    choices: ['once', 'always'],
    sessionId: 'session-1',
    submittingChoice: null,
    error: undefined,
  };

  it('submits permanent approval on a single click of "始终允许"', async () => {
    const onRespond = vi.fn().mockResolvedValue(undefined);

    render(<ApprovalCard approval={mockApproval} onRespond={onRespond} language="zh" />);

    const alwaysButton = screen.getByRole('button', {
      name: /始终允许|always/i,
    });
    await act(async () => {
      fireEvent.click(alwaysButton);
    });
    expect(onRespond).toHaveBeenCalledWith(mockApproval, 'always');
  });

  it('shows queue counter badge when queueTotal > 1', () => {
    const onRespond = vi.fn().mockResolvedValue(undefined);

    render(
      <ApprovalCard approval={mockApproval} onRespond={onRespond} queueIndex={1} queueTotal={3} />
    );

    const badge = screen.getByText('1 / 3');
    expect(badge).toBeTruthy();
  });

  it('shows "全部批准" button when queueTotal > 1 and onApproveAll provided', () => {
    const onRespond = vi.fn().mockResolvedValue(undefined);
    const onApproveAll = vi.fn().mockResolvedValue(undefined);

    render(
      <ApprovalCard
        approval={mockApproval}
        onRespond={onRespond}
        queueIndex={1}
        queueTotal={3}
        onApproveAll={onApproveAll}
        language="zh"
      />
    );

    const approveAllBtn = screen.getByRole('button', {
      name: /全部批准 \(3\)/,
    });
    expect(approveAllBtn).toBeTruthy();
  });

  it('calls onApproveAll when "全部批准" button clicked', async () => {
    const onRespond = vi.fn().mockResolvedValue(undefined);
    const onApproveAll = vi.fn().mockResolvedValue(undefined);

    render(
      <ApprovalCard
        approval={mockApproval}
        onRespond={onRespond}
        queueIndex={1}
        queueTotal={2}
        onApproveAll={onApproveAll}
        language="zh"
      />
    );

    const approveAllBtn = screen.getByRole('button', {
      name: /全部批准 \(2\)/,
    });
    fireEvent.click(approveAllBtn);

    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(onApproveAll).toHaveBeenCalled();
  });

  it('does not show queue counter or approve-all button when queueTotal === 1', () => {
    const onRespond = vi.fn().mockResolvedValue(undefined);
    const onApproveAll = vi.fn().mockResolvedValue(undefined);

    render(
      <ApprovalCard
        approval={mockApproval}
        onRespond={onRespond}
        queueIndex={1}
        queueTotal={1}
        onApproveAll={onApproveAll}
      />
    );

    expect(screen.queryByText('1 / 1')).toBeFalsy();
    expect(screen.queryByRole('button', { name: /全部批准|Approve all/ })).toBeFalsy();
  });

  it('applies correct CSS classes for width alignment with composer', () => {
    const onRespond = vi.fn().mockResolvedValue(undefined);

    const { container } = render(<ApprovalCard approval={mockApproval} onRespond={onRespond} />);

    const cardContainer = container.querySelector('[data-oria-core-approval-card]');
    expect(cardContainer?.className).toContain('mx-auto');
    expect(cardContainer?.className).toContain('w-full');
    expect(cardContainer?.className).toContain('max-w-[var(--thread-content-max-width)]');
    expect(cardContainer?.className).toContain('px-5');
  });

  it('disables approve-all button when card is busy', () => {
    const onRespond = vi.fn().mockResolvedValue(undefined);
    const onApproveAll = vi.fn().mockResolvedValue(undefined);
    const busyApproval = { ...mockApproval, submittingChoice: 'once' };

    render(
      <ApprovalCard
        approval={busyApproval}
        onRespond={onRespond}
        queueIndex={1}
        queueTotal={2}
        onApproveAll={onApproveAll}
        language="zh"
      />
    );

    const approveAllBtn = screen.getByRole('button', {
      name: /全部批准 \(2\)/,
    });
    expect(approveAllBtn.hasAttribute('disabled')).toBe(true);
  });

  it('renders with English locale when language="en"', () => {
    const onRespond = vi.fn().mockResolvedValue(undefined);
    const onApproveAll = vi.fn().mockResolvedValue(undefined);

    render(
      <ApprovalCard
        approval={mockApproval}
        onRespond={onRespond}
        queueIndex={1}
        queueTotal={2}
        onApproveAll={onApproveAll}
        language="en"
      />
    );

    expect(screen.getByRole('button', { name: /Approve all \(2\)/ })).toBeTruthy();
  });
});
